import Fastify from "fastify";
import cors from "@fastify/cors";
import mysql from "mysql2/promise";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const mysqlUrl = process.env.CLINICOS_REMOTE_MYSQL_URL;
const adminToken = String(process.env.CLINICOS_REMOTE_ADMIN_TOKEN ?? "").trim();
if (!mysqlUrl) throw new Error("Set CLINICOS_REMOTE_MYSQL_URL for the remote ClinicOS receiver.");
if (adminToken.length < 32) throw new Error("Set CLINICOS_REMOTE_ADMIN_TOKEN to a secret of at least 32 characters.");

// Keep branch event timestamps and appointment schedule datetimes in UTC even
// when the remote server process runs in a different local timezone.
const pool = mysql.createPool({ uri: mysqlUrl, timezone: "Z" });
const app = Fastify({ logger: true, bodyLimit: 1024 * 1024 });
const remoteAdminEmail = String(process.env.CLINICOS_REMOTE_ADMIN_EMAIL ?? "").trim().toLowerCase();
const remoteAdminPasswordHash = process.env.CLINICOS_REMOTE_ADMIN_PASSWORD
  ? createHash("sha256").update(process.env.CLINICOS_REMOTE_ADMIN_PASSWORD).digest()
  : null;
const remoteSessions = new Map();
const loginFailures = new Map();
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const sessionCookie = "clinicos_remote_session";
const cookieSecure = String(process.env.CLINICOS_REMOTE_COOKIE_SECURE ?? (process.env.NODE_ENV === "production")).toLowerCase() === "true";
const remoteWebOrigins = String(process.env.CLINICOS_REMOTE_WEB_ORIGIN ?? "http://127.0.0.1:5174")
  .split(",").map((origin) => origin.trim()).filter(Boolean);
app.register(cors, { origin: remoteWebOrigins, credentials: true, methods: ["GET", "POST", "PUT", "OPTIONS"], allowedHeaders: ["Authorization", "Content-Type"] });
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function hashToken(value) { return createHash("sha256").update(value).digest(); }
function safeEqualToken(provided, expected) {
  return typeof provided === "string" && provided.length >= 32 && provided.length <= 200
    && timingSafeEqual(hashToken(provided), hashToken(expected));
}
function bearer(request) {
  const match = /^Bearer\s+(\S{32,200})$/.exec(String(request.headers.authorization ?? ""));
  return match?.[1] ?? null;
}
function cookieValue(request, name) {
  const cookies = String(request.headers.cookie ?? "").split(";");
  for (const cookie of cookies) {
    const [key, ...parts] = cookie.trim().split("=");
    if (key === name) return parts.join("=");
  }
  return "";
}
function sessionCookieHeader(value, maxAge) {
  return `${sessionCookie}=${value}; Path=/api/remote; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${cookieSecure ? "; Secure" : ""}`;
}
function text(value, maxLength = 500) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}
function validDateFilter(value) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function projectionError(message) {
  return { status: "UNSUPPORTED", error: message.slice(0, 500) };
}
async function projectPatient(connection, branchId, patient, version) {
  const patientId = text(patient?.id, 36);
  const mrn = text(patient?.mrn, 40);
  const firstName = text(patient?.firstName, 100);
  const lastName = text(patient?.lastName, 100);
  const phone = text(patient?.phone, 30);
  const address = text(patient?.address, 500);
  const assignedDoctor = text(patient?.doctor ?? patient?.assignedDoctor, 160);
  if (!uuidPattern.test(patientId) || !mrn || !firstName || !lastName || !phone || !address || !assignedDoctor || !Number.isSafeInteger(Number(version)) || Number(version) < 1) {
    return projectionError("Patient event is missing required profile fields or a valid version.");
  }
  const [rows] = await connection.execute(
    "SELECT version FROM remote_clinic_patients WHERE branch_id = ? AND patient_id = ? FOR UPDATE",
    [branchId, patientId],
  );
  if (rows[0] && Number(rows[0].version) >= Number(version)) return { status: "APPLIED", error: null };
  if (rows[0]) {
    await connection.execute(
      `UPDATE remote_clinic_patients SET mrn = ?, first_name = ?, last_name = ?, phone = ?, address = ?, assigned_doctor = ?, version = ?
       WHERE branch_id = ? AND patient_id = ?`,
      [mrn, firstName, lastName, phone, address, assignedDoctor, version, branchId, patientId],
    );
  } else {
    await connection.execute(
      `INSERT INTO remote_clinic_patients
       (branch_id, patient_id, mrn, first_name, last_name, phone, address, assigned_doctor, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [branchId, patientId, mrn, firstName, lastName, phone, address, assignedDoctor, version],
    );
  }
  return { status: "APPLIED", error: null };
}
async function projectEvent(connection, event) {
  const { branchId, aggregateId, aggregateVersion, aggregateType, eventType } = event;
  const payload = event.payload;
  const payloadBranchId = text(payload?.branchId, 36);
  if (payloadBranchId && payloadBranchId !== branchId) return projectionError("Event payload branch does not match its envelope.");
  if (eventType === "clinic.patient-registered" && aggregateType === "clinic_patient") {
    if (payload.patient?.id !== aggregateId || (payload.patient?.branchId && payload.patient.branchId !== branchId)
      || Number(payload.patient?.version) !== Number(aggregateVersion)) return projectionError("Patient identity, branch, or version does not match its event envelope.");
    return projectPatient(connection, branchId, payload.patient, aggregateVersion);
  }
  if (["clinic.patient-registered", "clinic.visit-opened"].includes(eventType) && aggregateType === "clinic_visit") {
    const visit = payload.visit;
    const patientVersion = Number(payload.patient?.version ?? 1);
    const allowedStatuses = eventType === "clinic.visit-opened" ? ["WAITING_VITALS", "WAITING_DOCTOR"] : ["WAITING_VITALS"];
    if (!visit || visit.id !== aggregateId || visit.patientId !== payload.patient?.id || (visit.branchId && visit.branchId !== branchId)
      || (payload.patient?.branchId && payload.patient.branchId !== branchId) || !Number.isSafeInteger(patientVersion) || patientVersion < 1
      || !text(visit.chartNumber, 40) || !validDateFilter(text(visit.visitDate, 10)) || !allowedStatuses.includes(text(visit.status, 40))
      || (visit.status === "WAITING_DOCTOR" && !text(visit.doctorToken, 40))) {
      return projectionError("Visit registration event is missing its patient, chart number, or valid date.");
    }
    const patientResult = await projectPatient(connection, branchId, payload.patient, patientVersion);
    if (patientResult.status !== "APPLIED") return patientResult;
    await connection.execute(
      `INSERT INTO remote_clinic_visits
       (branch_id, visit_id, patient_id, chart_number, visit_date, status, queue_token, doctor_token, version, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE status = IF(version < VALUES(version), VALUES(status), status),
         queue_token = IF(version < VALUES(version), VALUES(queue_token), queue_token),
         doctor_token = IF(version < VALUES(version), VALUES(doctor_token), doctor_token),
         version = GREATEST(version, VALUES(version))`,
      [branchId, visit.id, visit.patientId, visit.chartNumber, visit.visitDate, text(visit.status, 40), text(visit.queueToken, 40) || null, text(visit.doctorToken, 40) || null, aggregateVersion, event.occurredAt],
    );
    return { status: "APPLIED", error: null };
  }
  if (eventType === "clinic.patient-updated" && aggregateType === "clinic_patient") {
    const patientVersion = Number(payload.patient?.version ?? aggregateVersion);
    if (payload.patient?.id !== aggregateId || (payload.patient?.branchId && payload.patient.branchId !== branchId)
      || patientVersion !== Number(aggregateVersion)) return projectionError("Patient identity, branch, or version does not match its event envelope.");
    return projectPatient(connection, branchId, payload.patient, patientVersion);
  }
  if (eventType === "clinic.appointment-booked" && aggregateType === "clinic_appointment") {
    const startAt = new Date(payload.startAt);
    const endAt = new Date(payload.endAt);
    if (payload.appointmentId !== aggregateId || payload.branchId !== branchId
      || !uuidPattern.test(text(payload.patientId, 36)) || !uuidPattern.test(text(payload.doctorId, 36)) || !text(payload.doctorName, 160)
      || !Number.isSafeInteger(Number(aggregateVersion)) || Number(aggregateVersion) !== 1
      || Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || endAt <= startAt
      || payload.status !== "BOOKED" || !["SMS", "WHATSAPP"].includes(text(payload.reminderChannel, 20))) {
      return projectionError("Appointment booking event is missing its branch, patient, doctor, schedule or valid initial status.");
    }
    await connection.execute(
      `INSERT INTO remote_clinic_appointments
       (branch_id, appointment_id, patient_id, doctor_id, doctor_name, start_at, end_at, status, reminder_channel, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'BOOKED', ?, ?)
       ON DUPLICATE KEY UPDATE appointment_id = appointment_id`,
      [branchId, aggregateId, payload.patientId, payload.doctorId, text(payload.doctorName, 160), startAt, endAt, payload.reminderChannel, aggregateVersion],
    );
    return { status: "APPLIED", error: null };
  }
  if (eventType === "clinic.appointment-status-changed" && aggregateType === "clinic_appointment") {
    const status = text(payload.status, 30);
    const appointmentId = text(payload.appointmentId, 36);
    const version = Number(payload.version);
    if (appointmentId !== aggregateId || payload.branchId !== branchId
      || !Number.isSafeInteger(version) || version !== Number(aggregateVersion)
      || !["CONFIRMED", "ARRIVED", "CANCELLED", "COMPLETED", "NO_SHOW"].includes(status)) {
      return projectionError("Appointment status event has an invalid identity, version or status.");
    }
    const [rows] = await connection.execute(
      "SELECT status, version FROM remote_clinic_appointments WHERE branch_id = ? AND appointment_id = ? FOR UPDATE",
      [branchId, appointmentId],
    );
    if (!rows[0]) return projectionError("Appointment must be booked before its status can be projected.");
    if (Number(rows[0].version) >= version) return { status: "APPLIED", error: null };
    const transitions = {
      BOOKED: ["CONFIRMED", "ARRIVED", "CANCELLED", "NO_SHOW"],
      CONFIRMED: ["ARRIVED", "CANCELLED", "NO_SHOW"],
      ARRIVED: ["COMPLETED"],
    };
    if (!transitions[rows[0].status]?.includes(status)) return projectionError(`Appointment transition from ${rows[0].status} to ${status} is invalid.`);
    const visitId = text(payload.visitId, 36);
    if (visitId && !uuidPattern.test(visitId)) return projectionError("Appointment event contains an invalid linked visit ID.");
    await connection.execute(
      `UPDATE remote_clinic_appointments SET status = ?, visit_id = COALESCE(?, visit_id), version = ?
       WHERE branch_id = ? AND appointment_id = ?`,
      [status, visitId || null, version, branchId, appointmentId],
    );
    return { status: "APPLIED", error: null };
  }
  if (eventType === "clinic.lab-registration-created" && aggregateType === "clinic_lab_registration") {
    const registrationId = text(payload.registrationId, 36);
    const patientId = text(payload.patientId, 36);
    const fullName = text(payload.fullName, 191);
    const phone = text(payload.phone, 10);
    const age = Number(payload.age);
    const testName = text(payload.testName, 191);
    const laboratoryName = text(payload.laboratoryName, 191);
    if (registrationId !== aggregateId || payload.branchId !== branchId || Number(aggregateVersion) !== 1
      || (patientId && !uuidPattern.test(patientId)) || !fullName || !/^0[1-9]\d{8}$/.test(phone)
      || !Number.isSafeInteger(age) || age < 0 || age > 120 || !testName || !laboratoryName) {
      return projectionError("Lab registration event is missing valid branch, registration, patient or test details.");
    }
    await connection.execute(
      `INSERT INTO remote_clinic_lab_registrations
       (branch_id, registration_id, patient_id, full_name, phone, age, test_name, laboratory_name, registered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE registration_id = registration_id`,
      [branchId, registrationId, patientId || null, fullName, phone, age, testName, laboratoryName, event.occurredAt],
    );
    return { status: "APPLIED", error: null };
  }
  if (!["clinic.vitals-recorded", "clinic.consultation-saved", "clinic.pos-sale-confirmed"].includes(eventType) || aggregateType !== "clinic_visit") {
    return projectionError(`No remote read model is defined for ${eventType}.`);
  }
  const expectedStatus = {
    "clinic.vitals-recorded": "WAITING_DOCTOR",
    "clinic.consultation-saved": ["AWAITING_POS", "COMPLETED"],
    "clinic.pos-sale-confirmed": "COMPLETED",
  }[eventType];
  const statusIsValid = Array.isArray(expectedStatus) ? expectedStatus.includes(text(payload.status, 40)) : text(payload.status, 40) === expectedStatus;
  if (payload.visitId !== aggregateId || Number(payload.version) !== Number(aggregateVersion) || !statusIsValid) {
    return projectionError("Visit update identity, version, or status does not match the event envelope.");
  }
  if (eventType === "clinic.vitals-recorded" && (!payload.measurements || typeof payload.measurements !== "object" || Array.isArray(payload.measurements) || !text(payload.doctorToken, 40))) {
    return projectionError("Vitals event is missing its measurements or doctor queue token.");
  }
  if (eventType === "clinic.consultation-saved" && (!payload.consultation || typeof payload.consultation !== "object" || Array.isArray(payload.consultation))) {
    return projectionError("Consultation event is missing its clinical summary.");
  }
  if (eventType === "clinic.pos-sale-confirmed" && !text(payload.saleId, 100)) {
    return projectionError("POS confirmation event is missing its sale ID.");
  }
  const [visitRows] = await connection.execute(
    "SELECT version FROM remote_clinic_visits WHERE branch_id = ? AND visit_id = ? FOR UPDATE",
    [branchId, aggregateId],
  );
  if (!visitRows[0]) return projectionError("Visit must be registered before its clinical updates can be projected.");
  if (Number(visitRows[0].version) >= aggregateVersion) return { status: "APPLIED", error: null };
  if (eventType === "clinic.vitals-recorded") {
    await connection.execute(
      `UPDATE remote_clinic_visits SET status = ?, doctor_token = ?, vitals = ?, version = ?
       WHERE branch_id = ? AND visit_id = ?`,
      [text(payload.status, 40), text(payload.doctorToken, 40) || null, JSON.stringify(payload.measurements ?? {}), aggregateVersion, branchId, aggregateId],
    );
  } else if (eventType === "clinic.consultation-saved") {
    await connection.execute(
      `UPDATE remote_clinic_visits SET status = ?, consultation = ?, version = ?
       WHERE branch_id = ? AND visit_id = ?`,
      [text(payload.status, 40), JSON.stringify(payload.consultation ?? {}), aggregateVersion, branchId, aggregateId],
    );
  } else {
    await connection.execute(
      `UPDATE remote_clinic_visits SET status = ?, pos_sale_id = ?, version = ?
       WHERE branch_id = ? AND visit_id = ?`,
      [text(payload.status, 40), text(payload.saleId, 100) || null, aggregateVersion, branchId, aggregateId],
    );
  }
  return { status: "APPLIED", error: null };
}
const requireRemoteAdmin = async (request, reply) => {
  if (safeEqualToken(bearer(request), adminToken)) return;
  const cookie = cookieValue(request, sessionCookie);
  if (/^[a-f0-9]{64}$/.test(cookie)) {
    const key = hashToken(cookie).toString("hex");
    const expiresAt = remoteSessions.get(key);
    if (expiresAt && expiresAt > Date.now()) return;
    if (expiresAt) remoteSessions.delete(key);
  }
  return reply.code(401).send({ error: "Remote administrator authentication is required." });
};

app.get("/api/health", async () => ({ ok: true, mode: "remote-receiver" }));

app.post("/api/remote/auth/login", async (request, reply) => {
  const email = String(request.body?.email ?? "").trim().toLowerCase();
  const password = String(request.body?.password ?? "");
  if (!remoteAdminEmail || !remoteAdminPasswordHash) {
    return reply.code(503).send({ error: "Configure CLINICOS_REMOTE_ADMIN_EMAIL and CLINICOS_REMOTE_ADMIN_PASSWORD on the remote server first." });
  }
  const loginKey = request.ip;
  const attempts = loginFailures.get(loginKey);
  if (attempts && attempts.resetAt > Date.now() && attempts.count >= 5) {
    return reply.code(429).send({ error: "Too many sign-in attempts. Wait 15 minutes and try again." });
  }
  const passwordHash = createHash("sha256").update(password).digest();
  const emailMatches = timingSafeEqual(createHash("sha256").update(email).digest(), createHash("sha256").update(remoteAdminEmail).digest());
  const passwordMatches = timingSafeEqual(passwordHash, remoteAdminPasswordHash);
  if (!emailMatches || !passwordMatches) {
    const current = attempts && attempts.resetAt > Date.now() ? attempts : { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
    current.count += 1;
    loginFailures.set(loginKey, current);
    return reply.code(401).send({ error: "Email or password is incorrect." });
  }
  loginFailures.delete(loginKey);
  const token = randomBytes(32).toString("hex");
  const key = hashToken(token).toString("hex");
  const expiresAt = Date.now() + sessionLifetimeMs;
  remoteSessions.set(key, expiresAt);
  for (const [sessionKey, expiry] of remoteSessions) if (expiry <= Date.now()) remoteSessions.delete(sessionKey);
  reply.header("Set-Cookie", sessionCookieHeader(token, Math.floor(sessionLifetimeMs / 1000)));
  return { authenticated: true, expiresAt: new Date(expiresAt).toISOString() };
});

app.get("/api/remote/auth/me", { preHandler: [requireRemoteAdmin] }, async () => ({ authenticated: true }));
app.post("/api/remote/auth/logout", { preHandler: [requireRemoteAdmin] }, async (request, reply) => {
  const cookie = cookieValue(request, sessionCookie);
  if (/^[a-f0-9]{64}$/.test(cookie)) remoteSessions.delete(hashToken(cookie).toString("hex"));
  reply.header("Set-Cookie", sessionCookieHeader("", 0));
  return { authenticated: false };
});

app.put("/api/remote/branches/:branchId", { preHandler: [requireRemoteAdmin] }, async (request, reply) => {
  const branchId = String(request.params.branchId ?? "");
  const branchName = String(request.body?.branchName ?? "").trim();
  const token = String(request.body?.token ?? "").trim();
  if (!uuidPattern.test(branchId) || !branchName || branchName.length > 160 || token.length < 32 || token.length > 200) {
    return reply.code(400).send({ error: "Provide a valid branch ID, branch name, and branch sync token of at least 32 characters." });
  }
  await pool.execute(
    `INSERT INTO remote_clinic_branches (branch_id, branch_name, token_hash, active)
     VALUES (?, ?, ?, TRUE)
     ON DUPLICATE KEY UPDATE branch_name = VALUES(branch_name), token_hash = VALUES(token_hash), active = TRUE`,
    [branchId, branchName, hashToken(token)],
  );
  return { branchId, branchName, active: true };
});

app.get("/api/remote/branches", { preHandler: [requireRemoteAdmin] }, async () => {
  const [rows] = await pool.execute(
    `SELECT b.branch_id AS branchId, b.branch_name AS branchName, b.active,
       b.last_received_at AS lastReceivedAt, COUNT(e.event_id) AS receivedEventCount
     FROM remote_clinic_branches b
     LEFT JOIN remote_clinic_events e ON e.branch_id = b.branch_id
     GROUP BY b.branch_id, b.branch_name, b.active, b.last_received_at
     ORDER BY b.branch_name`,
  );
  return rows.map((row) => ({ ...row, active: Boolean(row.active), receivedEventCount: Number(row.receivedEventCount) }));
});

app.get("/api/remote/overview", { preHandler: [requireRemoteAdmin] }, async (request, reply) => {
  const fromDate = text(String(request.query?.fromDate ?? ""), 10);
  const toDate = text(String(request.query?.toDate ?? ""), 10);
  if (!validDateFilter(fromDate) || !validDateFilter(toDate) || (fromDate && toDate && fromDate > toDate)) {
    return reply.code(400).send({ error: "Date range is invalid. Use YYYY-MM-DD and ensure the start is on or before the end." });
  }
  const [rows] = await pool.execute(
    `SELECT b.branch_id AS branchId, b.branch_name AS branchName, b.active, b.last_received_at AS lastReceivedAt,
       COALESCE(p.patient_count, 0) AS patientCount, COALESCE(v.visit_count, 0) AS visitCount,
       COALESCE(v.active_visit_count, 0) AS activeVisitCount, COALESCE(v.awaiting_pos_count, 0) AS awaitingPosCount
     FROM remote_clinic_branches b
     LEFT JOIN (SELECT branch_id, COUNT(*) AS patient_count FROM remote_clinic_patients GROUP BY branch_id) p ON p.branch_id = b.branch_id
     LEFT JOIN (SELECT branch_id, COUNT(*) AS visit_count,
       SUM(status NOT IN ('COMPLETED', 'CANCELLED')) AS active_visit_count,
       SUM(status = 'AWAITING_POS') AS awaiting_pos_count
       FROM remote_clinic_visits
       WHERE (? = '' OR visit_date >= ?) AND (? = '' OR visit_date <= ?)
       GROUP BY branch_id) v ON v.branch_id = b.branch_id
     ORDER BY b.branch_name`,
    [fromDate, fromDate, toDate, toDate],
  );
  return rows.map((row) => ({ ...row, active: Boolean(row.active), patientCount: Number(row.patientCount), visitCount: Number(row.visitCount), activeVisitCount: Number(row.activeVisitCount), awaitingPosCount: Number(row.awaitingPosCount) }));
});

app.get("/api/remote/patients", { preHandler: [requireRemoteAdmin] }, async (request, reply) => {
  const branchId = String(request.query?.branchId ?? "").trim();
  const q = text(String(request.query?.q ?? ""), 100);
  const limit = Number(request.query?.limit ?? 100);
  if (branchId && !uuidPattern.test(branchId)) return reply.code(400).send({ error: "Branch ID is invalid." });
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return reply.code(400).send({ error: "Limit must be from 1 to 200." });
  const term = `%${q}%`;
  const [rows] = await pool.execute(
    `SELECT branch_id AS branchId, patient_id AS patientId, mrn, first_name AS firstName, last_name AS lastName,
       phone, address, assigned_doctor AS assignedDoctor, version, updated_at AS updatedAt
     FROM remote_clinic_patients
     WHERE (? = '' OR branch_id = ?) AND (? = '' OR mrn LIKE ? OR first_name LIKE ? OR last_name LIKE ? OR phone LIKE ?)
     ORDER BY updated_at DESC LIMIT ?`,
    [branchId, branchId, q, term, term, term, term, limit],
  );
  return rows;
});

app.get("/api/remote/visits", { preHandler: [requireRemoteAdmin] }, async (request, reply) => {
  const branchId = String(request.query?.branchId ?? "").trim();
  const status = text(String(request.query?.status ?? ""), 40);
  const q = text(String(request.query?.q ?? ""), 100);
  const fromDate = text(String(request.query?.fromDate ?? ""), 10);
  const toDate = text(String(request.query?.toDate ?? ""), 10);
  const limit = Number(request.query?.limit ?? 100);
  if (branchId && !uuidPattern.test(branchId)) return reply.code(400).send({ error: "Branch ID is invalid." });
  if (!validDateFilter(fromDate) || !validDateFilter(toDate) || (fromDate && toDate && fromDate > toDate)) return reply.code(400).send({ error: "Date range is invalid. Use YYYY-MM-DD and ensure the start is on or before the end." });
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return reply.code(400).send({ error: "Limit must be from 1 to 200." });
  const term = `%${q}%`;
  const [rows] = await pool.execute(
    `SELECT v.branch_id AS branchId, v.visit_id AS visitId, v.patient_id AS patientId, v.chart_number AS chartNumber,
       v.visit_date AS visitDate, v.status, v.queue_token AS queueToken, v.doctor_token AS doctorToken,
       v.pos_sale_id AS posSaleId, v.version, v.vitals, v.consultation, v.created_at AS createdAt, v.updated_at AS updatedAt,
       p.mrn, p.first_name AS firstName, p.last_name AS lastName, p.phone, b.branch_name AS branchName
     FROM remote_clinic_visits v
     JOIN remote_clinic_patients p ON p.branch_id = v.branch_id AND p.patient_id = v.patient_id
     JOIN remote_clinic_branches b ON b.branch_id = v.branch_id
     WHERE (? = '' OR v.branch_id = ?) AND (? = '' OR v.status = ?)
       AND (? = '' OR v.visit_date >= ?) AND (? = '' OR v.visit_date <= ?)
       AND (? = '' OR v.chart_number LIKE ? OR p.mrn LIKE ? OR p.first_name LIKE ? OR p.last_name LIKE ? OR p.phone LIKE ?)
     ORDER BY v.visit_date DESC, v.created_at DESC LIMIT ?`,
    [branchId, branchId, status, status, fromDate, fromDate, toDate, toDate, q, term, term, term, term, term, limit],
  );
  return rows;
});

app.get("/api/remote/appointments", { preHandler: [requireRemoteAdmin] }, async (request, reply) => {
  const branchId = String(request.query?.branchId ?? "").trim();
  const q = text(String(request.query?.q ?? ""), 100);
  const fromDate = text(String(request.query?.fromDate ?? ""), 10);
  const toDate = text(String(request.query?.toDate ?? ""), 10);
  const limit = Number(request.query?.limit ?? 100);
  if (branchId && !uuidPattern.test(branchId)) return reply.code(400).send({ error: "Branch ID is invalid." });
  if (!validDateFilter(fromDate) || !validDateFilter(toDate) || (fromDate && toDate && fromDate > toDate)) return reply.code(400).send({ error: "Date range is invalid. Use YYYY-MM-DD and ensure the start is on or before the end." });
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return reply.code(400).send({ error: "Limit must be from 1 to 200." });
  const term = `%${q}%`;
  const [rows] = await pool.execute(
    `SELECT a.branch_id AS branchId, a.appointment_id AS appointmentId, a.patient_id AS patientId,
       a.doctor_id AS doctorId, a.doctor_name AS doctorName, a.visit_id AS visitId, a.start_at AS startAt, a.end_at AS endAt,
       a.status, a.reminder_channel AS reminderChannel, a.version,
       p.mrn, p.first_name AS firstName, p.last_name AS lastName, p.phone, b.branch_name AS branchName
     FROM remote_clinic_appointments a
     JOIN remote_clinic_branches b ON b.branch_id = a.branch_id
     LEFT JOIN remote_clinic_patients p ON p.branch_id = a.branch_id AND p.patient_id = a.patient_id
     WHERE (? = '' OR a.branch_id = ?) AND (? = '' OR DATE(a.start_at) >= ?) AND (? = '' OR DATE(a.start_at) <= ?)
       AND (? = '' OR a.appointment_id LIKE ? OR a.patient_id LIKE ? OR p.mrn LIKE ? OR p.first_name LIKE ? OR p.last_name LIKE ?)
     ORDER BY a.start_at DESC LIMIT ?`,
    [branchId, branchId, fromDate, fromDate, toDate, toDate, q, term, term, term, term, term, limit],
  );
  return rows;
});

app.get("/api/remote/lab-registrations", { preHandler: [requireRemoteAdmin] }, async (request, reply) => {
  const branchId = String(request.query?.branchId ?? "").trim();
  const q = text(String(request.query?.q ?? ""), 100);
  const fromDate = text(String(request.query?.fromDate ?? ""), 10);
  const toDate = text(String(request.query?.toDate ?? ""), 10);
  const limit = Number(request.query?.limit ?? 100);
  if (branchId && !uuidPattern.test(branchId)) return reply.code(400).send({ error: "Branch ID is invalid." });
  if (!validDateFilter(fromDate) || !validDateFilter(toDate) || (fromDate && toDate && fromDate > toDate)) return reply.code(400).send({ error: "Date range is invalid. Use YYYY-MM-DD and ensure the start is on or before the end." });
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return reply.code(400).send({ error: "Limit must be from 1 to 200." });
  const term = `%${q}%`;
  const [rows] = await pool.execute(
    `SELECT r.branch_id AS branchId, r.registration_id AS registrationId, r.patient_id AS patientId,
       r.full_name AS fullName, r.phone, r.age, r.address, r.test_name AS testName,
       r.laboratory_name AS laboratoryName, r.registered_at AS registeredAt, b.branch_name AS branchName
     FROM remote_clinic_lab_registrations r
     JOIN remote_clinic_branches b ON b.branch_id = r.branch_id
     WHERE (? = '' OR r.branch_id = ?) AND (? = '' OR DATE(r.registered_at) >= ?) AND (? = '' OR DATE(r.registered_at) <= ?)
       AND (? = '' OR r.registration_id LIKE ? OR r.full_name LIKE ? OR r.phone LIKE ? OR r.test_name LIKE ? OR r.laboratory_name LIKE ?)
     ORDER BY r.registered_at DESC LIMIT ?`,
    [branchId, branchId, fromDate, fromDate, toDate, toDate, q, term, term, term, term, term, limit],
  );
  return rows;
});

app.get("/api/remote/events", { preHandler: [requireRemoteAdmin] }, async (request, reply) => {
  const branchId = String(request.query?.branchId ?? "").trim();
  const projectionStatus = text(String(request.query?.projectionStatus ?? ""), 20).toUpperCase();
  const q = text(String(request.query?.q ?? ""), 100);
  const fromDate = text(String(request.query?.fromDate ?? ""), 10);
  const toDate = text(String(request.query?.toDate ?? ""), 10);
  const limit = Number(request.query?.limit ?? 50);
  if (branchId && !uuidPattern.test(branchId)) return reply.code(400).send({ error: "Branch ID is invalid." });
  if (projectionStatus && !["APPLIED", "UNSUPPORTED"].includes(projectionStatus)) return reply.code(400).send({ error: "Projection status must be APPLIED or UNSUPPORTED." });
  if (!validDateFilter(fromDate) || !validDateFilter(toDate) || (fromDate && toDate && fromDate > toDate)) return reply.code(400).send({ error: "Date range is invalid. Use YYYY-MM-DD and ensure the start is on or before the end." });
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return reply.code(400).send({ error: "Limit must be from 1 to 200." });
  const term = `%${q}%`;
  const [rows] = await pool.execute(
    `SELECT event_id AS eventId, branch_id AS branchId, aggregate_type AS aggregateType,
       aggregate_id AS aggregateId, aggregate_version AS aggregateVersion, event_type AS eventType,
       occurred_at AS occurredAt, received_at AS receivedAt, projection_status AS projectionStatus,
       projection_error AS projectionError
     FROM remote_clinic_events WHERE (? = '' OR branch_id = ?)
       AND (? = '' OR projection_status = ?)
       AND (? = '' OR event_type LIKE ? OR aggregate_type LIKE ? OR aggregate_id LIKE ?)
       AND (? = '' OR received_at >= ?) AND (? = '' OR received_at < DATE_ADD(?, INTERVAL 1 DAY))
     ORDER BY received_at DESC, event_id DESC LIMIT ?`,
    [branchId, branchId, projectionStatus, projectionStatus, q, term, term, term,
      fromDate, `${fromDate} 00:00:00`, toDate, `${toDate} 00:00:00`, limit],
  );
  return rows;
});

app.post("/api/remote/events/:branchId/:eventId/reproject", { preHandler: [requireRemoteAdmin] }, async (request, reply) => {
  const branchId = String(request.params.branchId ?? "");
  const eventId = String(request.params.eventId ?? "");
  if (!uuidPattern.test(branchId) || !uuidPattern.test(eventId)) return reply.code(400).send({ error: "Branch or event ID is invalid." });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT event_id AS eventId, branch_id AS branchId, aggregate_type AS aggregateType,
         aggregate_id AS aggregateId, aggregate_version AS aggregateVersion, event_type AS eventType,
         occurred_at AS occurredAt, payload, projection_status AS projectionStatus
       FROM remote_clinic_events WHERE branch_id = ? AND event_id = ? FOR UPDATE`,
      [branchId, eventId],
    );
    const stored = rows[0];
    if (!stored) {
      await connection.rollback();
      return reply.code(404).send({ error: "Remote event was not found." });
    }
    if (stored.projectionStatus === "APPLIED") {
      await connection.commit();
      return { eventId, projectionStatus: "APPLIED", alreadyApplied: true };
    }
    const payload = typeof stored.payload === "string" ? JSON.parse(stored.payload) : stored.payload;
    const result = await projectEvent(connection, { ...stored, aggregateVersion: Number(stored.aggregateVersion), payload, occurredAt: new Date(stored.occurredAt) });
    await connection.execute(
      "UPDATE remote_clinic_events SET projection_status = ?, projection_error = ? WHERE branch_id = ? AND event_id = ?",
      [result.status, result.error, branchId, eventId],
    );
    await connection.commit();
    return { eventId, projectionStatus: result.status, error: result.error };
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error, eventId, branchId }, "Remote event re-projection failed");
    return reply.code(500).send({ error: "Remote event could not be reprocessed. No partial projection was committed." });
  } finally {
    connection.release();
  }
});

app.post("/api/branch-sync/events", async (request, reply) => {
  const event = request.body;
  const eventId = String(event?.eventId ?? "");
  const branchId = String(event?.branchId ?? "");
  const aggregateType = String(event?.aggregateType ?? "");
  const aggregateId = String(event?.aggregateId ?? "");
  const aggregateVersion = Number(event?.aggregateVersion);
  const eventType = String(event?.eventType ?? "");
  const occurredAt = new Date(event?.occurredAt);
  const token = bearer(request);
  if (!uuidPattern.test(eventId) || !uuidPattern.test(branchId) || !aggregateType || aggregateType.length > 50 || !uuidPattern.test(aggregateId) || !Number.isSafeInteger(aggregateVersion) || aggregateVersion < 1 || !eventType || eventType.length > 100 || Number.isNaN(occurredAt.getTime()) || !event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) {
    return reply.code(400).send({ error: "Branch event envelope is invalid." });
  }
  if (event.payload.branchId && event.payload.branchId !== branchId) return reply.code(422).send({ error: "Event payload branch does not match its envelope." });
  if (!token) return reply.code(401).send({ error: "Branch sync authentication is required." });

  const connection = await pool.getConnection();
  const payloadHash = hashToken(JSON.stringify(event));
  try {
    await connection.beginTransaction();
    const [branchRows] = await connection.execute(
      "SELECT token_hash AS tokenHash, active FROM remote_clinic_branches WHERE branch_id = ? FOR UPDATE",
      [branchId],
    );
    const branch = branchRows[0];
    if (!branch || !branch.active || !timingSafeEqual(Buffer.from(branch.tokenHash), hashToken(token))) {
      await connection.rollback();
      return reply.code(401).send({ error: "Branch is not enrolled or its sync token is invalid." });
    }
    const [existingRows] = await connection.execute(
      "SELECT payload_hash AS payloadHash FROM remote_clinic_events WHERE branch_id = ? AND event_id = ? LIMIT 1",
      [branchId, eventId],
    );
    if (existingRows[0]) {
      const sameEvent = timingSafeEqual(Buffer.from(existingRows[0].payloadHash), payloadHash);
      await connection.commit();
      return sameEvent
        ? reply.code(200).send({ eventId, duplicate: true })
        : reply.code(422).send({ error: "Event ID was already used for a different payload." });
    }
    const [versionRows] = await connection.execute(
      `SELECT MAX(aggregate_version) AS latestVersion FROM remote_clinic_events
       WHERE branch_id = ? AND aggregate_type = ? AND aggregate_id = ?`,
      [branchId, aggregateType, aggregateId],
    );
    const expectedVersion = Number(versionRows[0]?.latestVersion ?? 0) + 1;
    const [versionConflict] = await connection.execute(
      `SELECT event_id FROM remote_clinic_events
       WHERE branch_id = ? AND aggregate_type = ? AND aggregate_id = ? AND aggregate_version = ? LIMIT 1`,
      [branchId, aggregateType, aggregateId, aggregateVersion],
    );
    if (versionConflict[0]) {
      await connection.rollback();
      return reply.code(422).send({ error: "Aggregate version was already stored with a different event ID." });
    }
    if (aggregateVersion !== expectedVersion) {
      await connection.rollback();
      return reply.code(409).send({ error: `Expected aggregate version ${expectedVersion}.` });
    }
    const projection = await projectEvent(connection, { ...event, branchId, aggregateId, aggregateVersion, aggregateType, eventType, occurredAt });
    await connection.execute(
      `INSERT INTO remote_clinic_events
       (branch_id, event_id, aggregate_type, aggregate_id, aggregate_version, event_type, occurred_at, payload, payload_hash, projection_status, projection_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [branchId, eventId, aggregateType, aggregateId, aggregateVersion, eventType, occurredAt, JSON.stringify(event.payload), payloadHash, projection.status, projection.error],
    );
    await connection.execute(
      "UPDATE remote_clinic_branches SET last_received_at = CURRENT_TIMESTAMP(3) WHERE branch_id = ?",
      [branchId],
    );
    await connection.commit();
    return reply.code(200).send({ eventId, accepted: true });
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error, eventId, branchId }, "Remote branch event could not be stored");
    return reply.code(500).send({ error: "Remote event was not committed. The branch may retry." });
  } finally {
    connection.release();
  }
});

const address = process.env.CLINICOS_REMOTE_SERVER_HOST ?? "127.0.0.1";
const port = Number(process.env.CLINICOS_REMOTE_SERVER_PORT ?? 3002);
app.addHook("onClose", async () => pool.end());
await app.listen({ host: address, port });
