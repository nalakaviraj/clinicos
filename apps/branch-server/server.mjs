import Fastify from "fastify";
import cors from "@fastify/cors";
import mysql from "mysql2/promise";
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createSocket } from "node:dgram";

const branchId = process.env.CLINICOS_BRANCH_ID;
const mysqlUrl = process.env.CLINICOS_MYSQL_URL;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const posCallbackToken = String(process.env.CLINICOS_POS_CALLBACK_TOKEN ?? "").trim();
if (!branchId || !mysqlUrl) {
  throw new Error("Set CLINICOS_BRANCH_ID and CLINICOS_MYSQL_URL for the development branch server.");
}
if (posCallbackToken && posCallbackToken.length < 32) throw new Error("CLINICOS_POS_CALLBACK_TOKEN must be at least 32 characters when configured.");

// Persist Date parameters in UTC. The database host may use UTC while the
// workstation uses a branch-local timezone; mysql2 otherwise serializes Date
// values using the workstation timezone and can postpone retry timestamps.
const pool = mysql.createPool({ uri: mysqlUrl, timezone: "Z" });
const app = Fastify({ logger: true, bodyLimit: 32 * 1024 });
const scryptAsync = promisify(scrypt);
const sessionHours = 8;
const loginAttempts = new Map();
let medicineSyncRunning = false;
let remoteSyncRunning = false;
let branchDiscoverySocket = null;
const discoveryRequests = new Map();
const branchWebOrigins = new Set(String(process.env.CLINICOS_BRANCH_WEB_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean));
app.register(cors, {
  origin: (origin, callback) => callback(null, !origin || origin === "null" || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin) || branchWebOrigins.has(origin)),
});

function publicUser(row) {
  return { id: row.id, branchId: row.branch_id, email: row.email, fullName: row.full_name, role: row.role };
}

async function writeActivity(connection, request, action, entityType, entityId = null) {
  const actor = request.auth ?? (request.posCallback
    ? { id: null, fullName: "POS integration", role: "service" }
    : { id: null, fullName: "System", role: "system" });
  await connection.execute(
    `INSERT INTO clinic_activity_log
      (id, branch_id, actor_user_id, actor_name, actor_role, action, entity_type, entity_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [randomUUID(), branchId, actor.id, actor.fullName, actor.role, action, entityType, entityId],
  );
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$16384$8$1$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

async function verifyPassword(password, encoded) {
  const [algorithm, n, r, p, saltText, hashText] = String(encoded ?? "").split("$");
  if (algorithm !== "scrypt" || n !== "16384" || r !== "8" || p !== "1" || !saltText || !hashText) return false;
  const expected = Buffer.from(hashText, "base64url");
  const actual = await scryptAsync(password, Buffer.from(saltText, "base64url"), expected.length, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const dummyPasswordHash = await hashPassword(randomBytes(32).toString("hex"));

function digestToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

async function getBranchTimezone() {
  const [rows] = await pool.execute("SELECT timezone FROM clinic_branch_settings WHERE branch_id = ? LIMIT 1", [branchId]);
  return rows[0]?.timezone ?? process.env.CLINICOS_TIMEZONE ?? "Asia/Colombo";
}

function todayInTimezone(timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function calendarDateInTimezone(date, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function branchLocalMidnightUtc(value, timezone) {
  const [year, month, day] = value.split("-").map(Number);
  const target = Date.UTC(year, month - 1, day);
  let instant = target;
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  for (let pass = 0; pass < 3; pass++) {
    const parts = formatter.formatToParts(new Date(instant));
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const renderedAsUtc = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute), Number(values.second));
    instant = target - (renderedAsUtc - instant);
  }
  return new Date(instant);
}

function nextCalendarDate(value) {
  return new Date(Date.parse(`${value}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

function isCalendarDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function parseSriLankanNic(value) {
  const normalized = value.trim().toUpperCase().replace(/[\s-]/g, "");
  const oldMatch = /^(\d{9})([VX])$/.exec(normalized);
  const newMatch = /^(\d{12})$/.exec(normalized);
  if (!oldMatch && !newMatch) return null;
  const digits = oldMatch?.[1] ?? newMatch?.[1];
  const year = oldMatch ? 1900 + Number(digits.slice(0, 2)) : Number(digits.slice(0, 4));
  const rawDay = oldMatch ? Number(digits.slice(2, 5)) : Number(digits.slice(4, 7));
  const female = rawDay > 500;
  const dayOfYear = female ? rawDay - 500 : rawDay;
  if (year < 1900 || year > new Date().getFullYear() || dayOfYear < 1 || dayOfYear > 366) return null;
  const leapReference = new Date(Date.UTC(2000, 0, dayOfYear));
  if (leapReference.getUTCFullYear() !== 2000) return null;
  const month = leapReference.getUTCMonth();
  const day = leapReference.getUTCDate();
  const birthDate = new Date(Date.UTC(year, month, day));
  if (month === 1 && day === 29 && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1) return null;
  if (birthDate.getUTCFullYear() !== year || birthDate > new Date()) return null;
  return { normalized, dateOfBirth: birthDate.toISOString().slice(0, 10), gender: female ? "FEMALE" : "MALE" };
}

function ageOnDate(dateOfBirth, today) {
  const [year, month, day] = dateOfBirth.split("-").map(Number);
  const [todayYear, todayMonth, todayDay] = today.split("-").map(Number);
  return todayYear - year - (todayMonth < month || (todayMonth === month && todayDay < day) ? 1 : 0);
}

function validatePatientIdentity(body, today) {
  let identityType = String(body.identityType ?? "NOID").trim().toUpperCase();
  let identityNumber = String(body.identityNumber ?? "").trim();
  let dateOfBirth = String(body.dateOfBirth ?? "").trim() || null;
  let gender = String(body.gender ?? "").trim().toUpperCase() || null;
  if (!identityNumber) {
    if (identityType !== "NOID") return { error: "Enter an ID number or choose No ID." };
    identityNumber = `NOID-${randomUUID().split("-")[0].toUpperCase()}`;
  } else if (identityType === "NOID") {
    if (!/^NOID-[A-F0-9]{8}$/.test(identityNumber.toUpperCase())) return { error: "Choose an ID type for the number provided." };
    identityNumber = identityNumber.toUpperCase();
  }
  if (!["NOID", "NIC", "CLERGY", "SENIOR", "OTHER"].includes(identityType)) return { error: "Choose a valid ID type." };
  if (identityType === "NIC") {
    const nic = parseSriLankanNic(identityNumber);
    if (!nic) return { error: "Enter a valid Sri Lankan National ID." };
    identityNumber = nic.normalized;
    dateOfBirth = nic.dateOfBirth;
    gender = nic.gender;
  } else if (identityType !== "NOID") {
    identityNumber = identityNumber.toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9/-]{3,31}$/.test(identityNumber)) return { error: "Use 4–32 characters: letters, numbers, slash, or hyphen." };
  }
  if (dateOfBirth && (!isCalendarDate(dateOfBirth) || dateOfBirth > today)) return { error: "Enter a valid date of birth that is not in the future." };
  if (identityType === "SENIOR" && !dateOfBirth) return { error: "Date of birth is required for Senior ID." };
  if (identityType === "SENIOR" && ageOnDate(dateOfBirth, today) < 60) return { error: "Senior ID patients must be at least 60 years old." };
  if (gender && !["MALE", "FEMALE", "UNKNOWN"].includes(gender)) return { error: "Choose a valid gender." };
  return { identityType, identityNumber, dateOfBirth, gender };
}

function remoteSyncConfig() {
  const baseUrl = String(process.env.CLINICOS_REMOTE_SYNC_URL ?? "").trim().replace(/\/+$/, "");
  const token = String(process.env.CLINICOS_REMOTE_SYNC_TOKEN ?? "").trim();
  if (!baseUrl || token.length < 32) return { configured: false, url: null, token: null, remoteHost: null };
  try {
    const parsed = new URL(baseUrl);
    const localHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
    if ((parsed.protocol !== "https:" && !localHttp) || parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username || parsed.password) return { configured: false, url: null, token: null, remoteHost: null };
    return { configured: true, url: `${baseUrl}/api/branch-sync/events`, token, remoteHost: parsed.host };
  } catch {
    return { configured: false, url: null, token: null, remoteHost: null };
  }
}

async function dispatchOutboxBatch() {
  const config = remoteSyncConfig();
  if (!config.configured || remoteSyncRunning) return;
  remoteSyncRunning = true;
  try {
  const connection = await pool.getConnection();
  let events = [];
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT queued.event_id AS eventId, queued.branch_id AS branchId, queued.aggregate_type AS aggregateType,
        queued.aggregate_id AS aggregateId, queued.aggregate_version AS aggregateVersion,
        queued.event_type AS eventType, queued.payload, queued.created_at AS createdAt,
        queued.attempt_count AS attemptCount
       FROM clinic_outbox queued
       WHERE queued.branch_id = ?
         AND ((queued.delivery_status = 'PENDING' AND (queued.next_attempt_at IS NULL OR queued.next_attempt_at <= CURRENT_TIMESTAMP(3)))
           OR (queued.delivery_status = 'IN_FLIGHT' AND queued.locked_until <= CURRENT_TIMESTAMP(3)))
         AND NOT EXISTS (
           SELECT 1 FROM clinic_outbox prior
           WHERE prior.branch_id = queued.branch_id AND prior.aggregate_type = queued.aggregate_type
             AND prior.aggregate_id = queued.aggregate_id AND prior.aggregate_version < queued.aggregate_version
             AND prior.delivery_status <> 'DELIVERED'
         )
       ORDER BY queued.created_at, queued.event_id LIMIT 3 FOR UPDATE SKIP LOCKED`,
      [branchId],
    );
    events = rows.map((row) => ({ ...row, attemptCount: Number(row.attemptCount) + 1 }));
    for (const event of events) {
      await connection.execute(
        "UPDATE clinic_outbox SET delivery_status = 'IN_FLIGHT', attempt_count = attempt_count + 1, locked_until = ?, last_error = NULL WHERE event_id = ? AND branch_id = ?",
        [new Date(Date.now() + 90_000), event.eventId, branchId],
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    app.log.error({ err: error }, "Could not claim remote sync events");
    return;
  } finally {
    connection.release();
  }

  for (const event of events) {
    let terminal = false;
    let failure = "Remote sync request failed.";
    try {
      const payload = typeof event.payload === "string" ? JSON.parse(event.payload) : event.payload;
      const response = await fetch(config.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}`, Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: event.eventId, branchId: event.branchId, aggregateType: event.aggregateType, aggregateId: event.aggregateId, aggregateVersion: Number(event.aggregateVersion), eventType: event.eventType, occurredAt: event.createdAt, payload }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        terminal = [400, 404, 422].includes(response.status);
        failure = `Remote sync endpoint returned HTTP ${response.status}.`;
      } else {
        let acknowledgement;
        try { acknowledgement = await response.json(); } catch { acknowledgement = null; }
        const accepted = acknowledgement?.eventId === event.eventId && (acknowledgement.accepted === true || acknowledgement.duplicate === true);
        if (accepted) {
          await pool.execute(
            "UPDATE clinic_outbox SET delivery_status = 'DELIVERED', delivered_at = CURRENT_TIMESTAMP(3), locked_until = NULL, next_attempt_at = NULL, last_error = NULL WHERE event_id = ? AND branch_id = ?",
            [event.eventId, branchId],
          );
          continue;
        }
        terminal = true;
        failure = "Remote server did not acknowledge this event ID.";
      }
    } catch (error) {
      failure = `Remote sync network error (${error instanceof Error ? error.name : "unknown"}).`;
    }
    const backoffSeconds = Math.min(60, 2 ** Math.min(event.attemptCount, 6)) + Math.floor(Math.random() * 5);
    const nextAttempt = new Date(Date.now() + backoffSeconds * 1000);
    await pool.execute(
      `UPDATE clinic_outbox SET delivery_status = ?, locked_until = NULL, next_attempt_at = ?, last_error = ?
       WHERE event_id = ? AND branch_id = ?`,
      [terminal ? "BLOCKED" : "PENDING", terminal ? null : nextAttempt, failure, event.eventId, branchId],
    );
    app.log.warn({ eventId: event.eventId, status: terminal ? "BLOCKED" : "PENDING", attempt: event.attemptCount }, "Remote sync delivery was not acknowledged");
  }
  } finally {
    remoteSyncRunning = false;
  }
}

async function provisionInitialAdmin() {
  const email = String(process.env.CLINICOS_ADMIN_EMAIL ?? "").trim().toLowerCase();
  const password = String(process.env.CLINICOS_ADMIN_PASSWORD ?? "");
  if (!email && !password) return;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 || password.length > 200) {
    throw new Error("Initial admin setup requires a valid CLINICOS_ADMIN_EMAIL and a 12–200 character CLINICOS_ADMIN_PASSWORD.");
  }
  const [rows] = await pool.execute("SELECT id FROM clinic_users WHERE branch_id = ? LIMIT 1", [branchId]);
  if (rows.length) return;
  const id = randomUUID();
  const fullName = String(process.env.CLINICOS_ADMIN_NAME ?? "Branch Administrator").trim().slice(0, 160) || "Branch Administrator";
  await pool.execute(
    "INSERT INTO clinic_users (id, branch_id, email, full_name, role, password_hash) VALUES (?, ?, ?, ?, 'admin', ?)",
    [id, branchId, email, fullName, await hashPassword(password)],
  );
  app.log.warn({ branchId }, "Initial ClinicOS administrator was provisioned; remove setup credentials from the server environment.");
}

await provisionInitialAdmin();

app.addHook("preHandler", async (request, reply) => {
  const path = request.url.split("?")[0];
  if (!path.startsWith("/api/") || path === "/api/health" || path === "/api/auth/login") return;
  if (request.method === "POST" && /^\/api\/visits\/[^/]+\/pos-sale$/.test(path) && posCallbackToken) {
    const serviceMatch = /^Bearer\s+(\S{32,200})$/.exec(String(request.headers.authorization ?? ""));
    if (serviceMatch) {
      const expectedHash = Buffer.from(digestToken(posCallbackToken), "hex");
      const providedHash = Buffer.from(digestToken(serviceMatch[1]), "hex");
      if (timingSafeEqual(expectedHash, providedHash)) {
        request.posCallback = true;
        return;
      }
    }
  }
  const match = /^Bearer\s+([A-Za-z0-9_-]{40,100})$/.exec(String(request.headers.authorization ?? ""));
  if (!match) return reply.code(401).send({ error: "Sign in to continue." });
  const tokenHash = digestToken(match[1]);
  const [rows] = await pool.execute(
    `SELECT u.id, u.branch_id, u.email, u.full_name, u.role
     FROM clinic_sessions s JOIN clinic_users u ON u.id = s.user_id AND u.branch_id = s.branch_id
     WHERE s.token_hash = ? AND s.branch_id = ? AND s.expires_at > CURRENT_TIMESTAMP(3) AND u.active = TRUE LIMIT 1`,
    [tokenHash, branchId],
  );
  if (!rows[0]) return reply.code(401).send({ error: "Your session has expired. Sign in again." });
  request.auth = publicUser(rows[0]);
  request.sessionTokenHash = tokenHash;
});

const transactionAuditedRoutes = new Set([
  "/api/visits/:visitId/vitals",
  "/api/visits/:visitId/consultation",
  "/api/visits/:visitId/pos-sale",
  "/api/patients/:patientId/check-in",
  "/api/patients/:patientId",
  "/api/patients",
]);
const auditedMutationRoutes = new Map([
  ["POST /api/auth/logout", ["SESSION_ENDED", "session"]],
  ["POST /api/auth/users", ["STAFF_ACCOUNT_CREATED", "staff"]],
  ["PATCH /api/auth/users/:userId", ["STAFF_ACCOUNT_UPDATED", "staff"]],
  ["PATCH /api/settings/branch", ["BRANCH_SETTINGS_UPDATED", "branch_settings"]],
  ["POST /api/settings/medicine-sync", ["MEDICINE_CATALOGUE_SYNCED", "medicine_catalogue"]],
  ["POST /api/settings/remote-sync/retry-blocked", ["BLOCKED_SYNC_EVENTS_RETRIED", "remote_sync"]],
]);
app.addHook("onResponse", async (request, reply) => {
  const route = request.routeOptions.url;
  if (reply.statusCode >= 400 || transactionAuditedRoutes.has(route)) return;
  const mapped = auditedMutationRoutes.get(`${request.method} ${route}`);
  if (!mapped) return;
  const entityId = request.params?.userId ?? (mapped[1] === "branch_settings" ? branchId : null);
  try { await writeActivity(pool, request, mapped[0], mapped[1], entityId); }
  catch (error) { request.log.error({ err: error, route }, "Activity log record failed"); }
});

const requireRoles = (...roles) => async (request, reply) => {
  if (!roles.includes(request.auth?.role)) return reply.code(403).send({ error: "You do not have permission to do this." });
};

const configurablePermissions = [
  { key: "appointments.view", label: "View appointment schedule" },
  { key: "appointments.manage", label: "Book and manage appointments" },
  { key: "visits.view", label: "View active visits and dashboard" },
  { key: "patients.view", label: "View patient records" },
  { key: "patients.manage", label: "Register and update patients" },
  { key: "labs.view", label: "View lab-patient registrations" },
  { key: "labs.register", label: "Register lab patients" },
  { key: "visits.checkin", label: "Check in existing patients" },
  { key: "vitals.view", label: "View Vitals records" },
  { key: "vitals.record", label: "Record Vitals" },
  { key: "consultations.view", label: "View doctor queue and consultation reports" },
  { key: "consultations.save", label: "Save consultations and prescriptions" },
  { key: "billing.view", label: "View Clinic billing handoffs" },
  { key: "billing.confirm", label: "Confirm POS sale handoffs" },
  { key: "reports.patients", label: "View patient reports" },
  { key: "reports.consultations", label: "View consultation reports" },
  { key: "reports.vitals", label: "View Vitals reports" },
  { key: "reports.labRegistrations", label: "View lab-patient reports" },
];
const permissionKeys = new Set(configurablePermissions.map((permission) => permission.key));
const rolePermissionDefaults = {
  receptionist: {
    "appointments.view": true, "appointments.manage": true,
    "visits.view": true,
    "patients.view": true, "patients.manage": true, "visits.checkin": true,
    "labs.view": true, "labs.register": true,
    "vitals.view": true, "vitals.record": true,
    "consultations.view": false, "consultations.save": false,
    "billing.view": true, "billing.confirm": true,
    "reports.patients": true, "reports.consultations": false, "reports.vitals": true, "reports.labRegistrations": true,
  },
  doctor: {
    "appointments.view": true, "appointments.manage": false,
    "visits.view": true,
    "patients.view": true, "patients.manage": false, "visits.checkin": false,
    "labs.view": false, "labs.register": false,
    "vitals.view": true, "vitals.record": true,
    "consultations.view": true, "consultations.save": true,
    "billing.view": false, "billing.confirm": false,
    "reports.patients": true, "reports.consultations": true, "reports.vitals": true, "reports.labRegistrations": false,
  },
};

async function effectivePermissions(role) {
  const defaults = role === "admin"
    ? Object.fromEntries(configurablePermissions.map(({ key }) => [key, true]))
    : { ...(rolePermissionDefaults[role] ?? {}) };
  if (role === "admin") return defaults;
  const [rows] = await pool.execute("SELECT permission_key AS permissionKey, enabled FROM clinic_role_permissions WHERE branch_id = ? AND role = ?", [branchId, role]);
  for (const row of rows) if (permissionKeys.has(row.permissionKey)) defaults[row.permissionKey] = Boolean(row.enabled);
  return defaults;
}

const requirePermission = (permissionKey) => async (request, reply) => {
  if (request.auth?.role === "admin") return;
  const permissions = await effectivePermissions(request.auth?.role);
  if (permissions[permissionKey] !== true) return reply.code(403).send({ error: "Your account group does not have permission to do this." });
};

const requireAnyPermission = (...permissionKeys) => async (request, reply) => {
  if (request.auth?.role === "admin") return;
  const permissions = await effectivePermissions(request.auth?.role);
  if (!permissionKeys.some((permissionKey) => permissions[permissionKey] === true)) {
    return reply.code(403).send({ error: "Your account group does not have permission to do this." });
  }
};

const requirePosOrStaff = async (request, reply) => {
  if (request.posCallback || request.auth?.role === "admin") return;
  if (request.auth?.role === "receptionist" && (await effectivePermissions("receptionist"))["billing.confirm"] === true) return;
  return reply.code(403).send({ error: "A POS callback token or authorized branch staff account is required." });
};

function startBranchDiscovery() {
  if (process.env.CLINICOS_LAN_DISCOVERY === "false") return;
  const discoveryPort = Number(process.env.CLINICOS_DISCOVERY_PORT ?? 3011);
  if (!Number.isInteger(discoveryPort) || discoveryPort < 1 || discoveryPort > 65535) {
    app.log.warn("LAN discovery port is invalid; automatic discovery is disabled.");
    return;
  }
  const socket = createSocket("udp4");
  branchDiscoverySocket = socket;
  socket.on("error", (error) => {
    app.log.warn({ err: error }, "LAN discovery is unavailable; clients can still connect by address.");
    try { socket.close(); } catch {}
    branchDiscoverySocket = null;
  });
  socket.on("message", async (message, remote) => {
    if (message.toString("utf8") !== "clinicos.discover.v1") return;
    const now = Date.now();
    const lastRequest = discoveryRequests.get(remote.address) ?? 0;
    if (now - lastRequest < 1000) return;
    if (discoveryRequests.size > 2000) {
      for (const [address, seenAt] of discoveryRequests) if (now - seenAt > 60_000) discoveryRequests.delete(address);
    }
    discoveryRequests.set(remote.address, now);
    try {
      const [settings] = await pool.execute("SELECT branch_name AS branchName FROM clinic_branch_settings WHERE branch_id = ? LIMIT 1", [branchId]);
      const payload = Buffer.from(JSON.stringify({
        protocol: "clinicos-branch-v1", branchId,
        branchName: String(settings[0]?.branchName ?? process.env.CLINICOS_BRANCH_NAME ?? "Clinic branch").slice(0, 160),
        port,
      }));
      socket.send(payload, remote.port, remote.address, (error) => {
        if (error) app.log.debug({ err: error }, "LAN discovery response was not sent.");
      });
    } catch (error) {
      app.log.warn({ err: error }, "LAN discovery could not read branch settings.");
    }
  });
  socket.bind(discoveryPort, "0.0.0.0", () => app.log.info({ discoveryPort }, "LAN branch discovery is ready"));
}

app.get("/api/health", async () => ({ ok: true, branchId, mode: "development" }));

app.get("/api/clinic/doctors", { preHandler: [requireAnyPermission("patients.manage", "appointments.manage")] }, async () => {
  const [rows] = await pool.execute(
    `SELECT id, full_name AS fullName FROM clinic_users
     WHERE branch_id = ? AND active = TRUE AND role IN ('doctor', 'admin')
     ORDER BY full_name, email`,
    [branchId],
  );
  return rows;
});

app.post("/api/auth/login", async (request, reply) => {
  const email = String(request.body?.email ?? "").trim().toLowerCase();
  const password = String(request.body?.password ?? "");
  if (email.length > 254 || !email || !password || password.length > 200) {
    return reply.code(400).send({ error: "Enter your email and password." });
  }
  const rateKey = `${request.ip}:${email}`;
  const now = Date.now();
  const attempt = loginAttempts.get(rateKey);
  if (attempt && attempt.resetAt > now && attempt.count >= 8) {
    return reply.code(429).send({ error: "Too many sign-in attempts. Wait 10 minutes and try again." });
  }
  const [rows] = await pool.execute(
    "SELECT id, branch_id, email, full_name, role, password_hash FROM clinic_users WHERE branch_id = ? AND email = ? AND active = TRUE LIMIT 1",
    [branchId, email],
  );
  const valid = await verifyPassword(password, rows[0]?.password_hash ?? dummyPasswordHash);
  if (!rows[0] || !valid) {
    if (!attempt || attempt.resetAt <= now) loginAttempts.set(rateKey, { count: 1, resetAt: now + 10 * 60 * 1000 });
    else attempt.count++;
    return reply.code(401).send({ error: "Email or password is incorrect." });
  }
  loginAttempts.delete(rateKey);
  const token = randomBytes(32).toString("base64url");
  await pool.execute(
    `INSERT INTO clinic_sessions (token_hash, user_id, branch_id, expires_at) VALUES (?, ?, ?, DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL ${sessionHours} HOUR))`,
    [digestToken(token), rows[0].id, branchId],
  );
  return { token, expiresInSeconds: sessionHours * 60 * 60, user: publicUser(rows[0]) };
});

app.get("/api/auth/me", async (request) => ({ user: request.auth }));

app.patch("/api/auth/me", async (request, reply) => {
  const fullName = String(request.body?.fullName ?? "").trim().replace(/\s+/g, " ");
  const currentPassword = String(request.body?.currentPassword ?? "");
  const newPassword = request.body?.newPassword === undefined ? "" : String(request.body.newPassword);
  if (!fullName || fullName.length > 160 || !currentPassword || currentPassword.length > 200 || newPassword && (newPassword.length < 12 || newPassword.length > 200)) {
    return reply.code(400).send({ error: "Enter your name and current password. A new password must be at least 12 characters." });
  }
  const [users] = await pool.execute("SELECT password_hash AS passwordHash FROM clinic_users WHERE id = ? AND branch_id = ? AND active = TRUE LIMIT 1", [request.auth.id, branchId]);
  if (!users[0] || !(await verifyPassword(currentPassword, users[0].passwordHash))) {
    return reply.code(401).send({ error: "Current password is incorrect." });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    if (newPassword) {
      await connection.execute("UPDATE clinic_users SET full_name = ?, password_hash = ? WHERE id = ? AND branch_id = ?", [fullName, await hashPassword(newPassword), request.auth.id, branchId]);
      await connection.execute("DELETE FROM clinic_sessions WHERE user_id = ? AND branch_id = ? AND token_hash <> ?", [request.auth.id, branchId, request.sessionTokenHash]);
    } else {
      await connection.execute("UPDATE clinic_users SET full_name = ? WHERE id = ? AND branch_id = ?", [fullName, request.auth.id, branchId]);
    }
    await writeActivity(connection, request, newPassword ? "ACCOUNT_PASSWORD_CHANGED" : "ACCOUNT_PROFILE_UPDATED", "staff", request.auth.id);
    await connection.commit();
    return { user: { ...request.auth, fullName } };
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error }, "Personal account settings update failed");
    return reply.code(500).send({ error: "Account settings could not be saved." });
  } finally { connection.release(); }
});

app.get("/api/auth/permissions", async (request) => ({ permissions: await effectivePermissions(request.auth.role) }));

app.get("/api/branch", async () => {
  const [rows] = await pool.execute("SELECT branch_id AS branchId, branch_name AS branchName, timezone FROM clinic_branch_settings WHERE branch_id = ? LIMIT 1", [branchId]);
  return rows[0] ?? { branchId, branchName: process.env.CLINICOS_BRANCH_NAME ?? "Branch", timezone: process.env.CLINICOS_TIMEZONE ?? "Asia/Colombo" };
});

app.post("/api/auth/logout", async (request, reply) => {
  await pool.execute("DELETE FROM clinic_sessions WHERE token_hash = ? AND branch_id = ?", [request.sessionTokenHash, branchId]);
  return reply.code(204).send();
});

app.get("/api/auth/users", { preHandler: [requireRoles("admin")] }, async () => {
  const [rows] = await pool.execute(
    "SELECT id, branch_id, email, full_name, role, active FROM clinic_users WHERE branch_id = ? ORDER BY full_name",
    [branchId],
  );
  return rows.map((row) => ({ ...publicUser(row), active: Boolean(row.active) }));
});

app.post("/api/auth/users", { preHandler: [requireRoles("admin")] }, async (request, reply) => {
  const email = String(request.body?.email ?? "").trim().toLowerCase();
  const fullName = String(request.body?.fullName ?? "").trim();
  const role = String(request.body?.role ?? "");
  const password = String(request.body?.password ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !fullName || fullName.length > 160 || !["receptionist", "doctor", "admin"].includes(role) || password.length < 12 || password.length > 200) {
    return reply.code(400).send({ error: "Enter a valid email, name, role, and password of at least 12 characters." });
  }
  const id = randomUUID();
  try {
    await pool.execute(
      "INSERT INTO clinic_users (id, branch_id, email, full_name, role, password_hash) VALUES (?, ?, ?, ?, ?, ?)",
      [id, branchId, email, fullName, role, await hashPassword(password)],
    );
    return reply.code(201).send({ id, branchId, email, fullName, role, active: true });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") return reply.code(409).send({ error: "A user with this email already exists at this branch." });
    request.log.error({ err: error }, "Staff account creation failed");
    return reply.code(500).send({ error: "Staff account could not be created." });
  }
});

app.patch("/api/auth/users/:userId", { preHandler: [requireRoles("admin")] }, async (request, reply) => {
  const role = request.body?.role === undefined ? null : String(request.body.role);
  const active = request.body?.active === undefined ? null : request.body.active === true;
  const password = request.body?.password === undefined ? null : String(request.body.password);
  if ((role !== null && !["receptionist", "doctor", "admin"].includes(role)) || (password !== null && (password.length < 12 || password.length > 200))) {
    return reply.code(400).send({ error: "Role is invalid or password must be at least 12 characters." });
  }
  const [rows] = await pool.execute("SELECT id, role, active FROM clinic_users WHERE id = ? AND branch_id = ? LIMIT 1", [request.params.userId, branchId]);
  if (!rows[0]) return reply.code(404).send({ error: "Staff account was not found at this branch." });
  if (request.body?.active !== undefined && typeof request.body.active !== "boolean") {
    return reply.code(400).send({ error: "Active state must be true or false." });
  }
  if (rows[0].role === "admin" && rows[0].active && (active === false || (role !== null && role !== "admin"))) {
    const [admins] = await pool.execute("SELECT COUNT(*) AS total FROM clinic_users WHERE branch_id = ? AND role = 'admin' AND active = TRUE", [branchId]);
    if (Number(admins[0].total) <= 1) return reply.code(409).send({ error: "The branch must keep at least one active administrator." });
  }
  const updates = [];
  const values = [];
  if (role !== null) { updates.push("role = ?"); values.push(role); }
  if (active !== null) { updates.push("active = ?"); values.push(active); }
  if (password !== null) { updates.push("password_hash = ?"); values.push(await hashPassword(password)); }
  if (!updates.length) return reply.code(400).send({ error: "Provide a role, active state, or new password." });
  values.push(request.params.userId, branchId);
  await pool.execute(`UPDATE clinic_users SET ${updates.join(", ")} WHERE id = ? AND branch_id = ?`, values);
  if (active === false || password !== null) await pool.execute("DELETE FROM clinic_sessions WHERE user_id = ? AND branch_id = ?", [request.params.userId, branchId]);
  return { id: request.params.userId, updated: true };
});

app.get("/api/settings/permissions", { preHandler: [requireRoles("admin")] }, async () => {
  const groups = await Promise.all(["receptionist", "doctor"].map(async (role) => ({
    role,
    permissions: await effectivePermissions(role),
  })));
  return { definitions: configurablePermissions, groups, adminFixed: true };
});

app.patch("/api/settings/permissions", { preHandler: [requireRoles("admin")] }, async (request, reply) => {
  const role = String(request.body?.role ?? "");
  const changes = request.body?.permissions;
  if (!["receptionist", "doctor"].includes(role) || !changes || typeof changes !== "object" || Array.isArray(changes)) {
    return reply.code(400).send({ error: "Choose the receptionist or doctor group and provide permission settings." });
  }
  const entries = Object.entries(changes);
  if (!entries.length || entries.some(([key, enabled]) => !permissionKeys.has(key) || typeof enabled !== "boolean")) {
    return reply.code(400).send({ error: "Permission settings contain an unknown permission or invalid value." });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    for (const [key, enabled] of entries) {
      await connection.execute(
        `INSERT INTO clinic_role_permissions (branch_id, role, permission_key, enabled, updated_by)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), updated_by = VALUES(updated_by)`,
        [branchId, role, key, enabled, request.auth.id],
      );
    }
    await writeActivity(connection, request, "ROLE_PERMISSIONS_UPDATED", "role_permission");
    await connection.commit();
    return { role, permissions: await effectivePermissions(role) };
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error }, "Role permissions update failed");
    return reply.code(500).send({ error: "Group permissions could not be saved." });
  } finally { connection.release(); }
});

app.get("/api/settings/branch", { preHandler: [requireRoles("admin")] }, async () => {
  const [rows] = await pool.execute("SELECT branch_id AS branchId, branch_name AS branchName, timezone FROM clinic_branch_settings WHERE branch_id = ? LIMIT 1", [branchId]);
  return rows[0] ?? { branchId, branchName: process.env.CLINICOS_BRANCH_NAME ?? "Branch", timezone: process.env.CLINICOS_TIMEZONE ?? "Asia/Colombo" };
});

app.patch("/api/settings/branch", { preHandler: [requireRoles("admin")] }, async (request, reply) => {
  const branchName = String(request.body?.branchName ?? "").trim();
  const timezone = String(request.body?.timezone ?? "").trim();
  if (!branchName || branchName.length > 160 || !timezone || timezone.length > 64) {
    return reply.code(400).send({ error: "Enter a branch name and a valid time zone." });
  }
  try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); }
  catch { return reply.code(400).send({ error: "Choose a supported time zone." }); }
  await pool.execute(
    `INSERT INTO clinic_branch_settings (branch_id, branch_name, timezone, updated_by) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE branch_name = VALUES(branch_name), timezone = VALUES(timezone), updated_by = VALUES(updated_by)`,
    [branchId, branchName, timezone, request.auth.id],
  );
  return { branchId, branchName, timezone };
});

function validLaboratoryDetails(body) {
  const name = String(body?.name ?? "").trim();
  const agentName = String(body?.agentName ?? "").trim();
  const phone = String(body?.phone ?? "").replace(/[\s()-]/g, "").trim();
  if (!name || name.length > 191 || !agentName || agentName.length > 191 || !/^0[1-9]\d{8}$/.test(phone)) return null;
  return { name, agentName, phone };
}

app.get("/api/settings/laboratories", { preHandler: [requireRoles("admin")] }, async () => {
  const [rows] = await pool.execute(
    `SELECT id, name, agent_name AS agentName, phone, is_active AS isActive, version
     FROM clinic_laboratories WHERE branch_id = ? ORDER BY is_active DESC, name`,
    [branchId],
  );
  return rows.map((row) => ({ ...row, isActive: Boolean(row.isActive), version: Number(row.version) }));
});

app.post("/api/settings/laboratories", { preHandler: [requireRoles("admin")] }, async (request, reply) => {
  const details = validLaboratoryDetails(request.body);
  if (!details) return reply.code(400).send({ error: "Enter a laboratory name, contact person, and valid Sri Lankan phone number in 0XXXXXXXXX format." });
  const id = randomUUID();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      "INSERT INTO clinic_laboratories (id, branch_id, name, agent_name, phone) VALUES (?, ?, ?, ?, ?)",
      [id, branchId, details.name, details.agentName, details.phone],
    );
    await writeActivity(connection, request, "LABORATORY_CREATED", "laboratory", id);
    await connection.commit();
    return reply.code(201).send({ id, ...details, isActive: true, version: 1 });
  } catch (error) {
    await connection.rollback();
    if (error?.code === "ER_DUP_ENTRY") return reply.code(409).send({ error: "A laboratory with this name already exists at this branch." });
    request.log.error({ err: error }, "Laboratory creation failed");
    return reply.code(500).send({ error: "Laboratory could not be created." });
  } finally { connection.release(); }
});

app.patch("/api/settings/laboratories/:laboratoryId", { preHandler: [requireRoles("admin")] }, async (request, reply) => {
  const details = validLaboratoryDetails(request.body);
  const isActive = request.body?.isActive;
  const expectedVersion = Number(request.body?.version);
  if (!details || typeof isActive !== "boolean" || !Number.isInteger(expectedVersion) || expectedVersion < 1 || !uuidPattern.test(request.params.laboratoryId)) {
    return reply.code(400).send({ error: "Enter valid laboratory details and active status." });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      "SELECT version FROM clinic_laboratories WHERE id = ? AND branch_id = ? FOR UPDATE",
      [request.params.laboratoryId, branchId],
    );
    if (!rows[0]) { await connection.rollback(); return reply.code(404).send({ error: "Laboratory was not found at this branch." }); }
    if (Number(rows[0].version) !== expectedVersion) { await connection.rollback(); return reply.code(409).send({ error: "This laboratory changed elsewhere. Refresh the list and try again." }); }
    const [result] = await connection.execute(
      `UPDATE clinic_laboratories SET name = ?, agent_name = ?, phone = ?, is_active = ?, version = version + 1
       WHERE id = ? AND branch_id = ? AND version = ?`,
      [details.name, details.agentName, details.phone, isActive, request.params.laboratoryId, branchId, expectedVersion],
    );
    if (!result.affectedRows) { await connection.rollback(); return reply.code(409).send({ error: "This laboratory changed elsewhere. Refresh the list and try again." }); }
    await writeActivity(connection, request, "LABORATORY_UPDATED", "laboratory", request.params.laboratoryId);
    await connection.commit();
    return { id: request.params.laboratoryId, ...details, isActive, version: expectedVersion + 1 };
  } catch (error) {
    await connection.rollback();
    if (error?.code === "ER_DUP_ENTRY") return reply.code(409).send({ error: "A laboratory with this name already exists at this branch." });
    request.log.error({ err: error }, "Laboratory update failed");
    return reply.code(500).send({ error: "Laboratory could not be updated." });
  } finally { connection.release(); }
});

app.get("/api/laboratories", { preHandler: [requireAnyPermission("labs.view", "reports.labRegistrations")] }, async (request) => {
  const includeInactive = request.query?.includeInactive === "true";
  const [rows] = await pool.execute(
    `SELECT id, name, is_active AS isActive FROM clinic_laboratories
     WHERE branch_id = ? AND (? = TRUE OR is_active = TRUE) ORDER BY is_active DESC, name`,
    [branchId, includeInactive],
  );
  return rows.map((row) => ({ ...row, isActive: Boolean(row.isActive) }));
});

function normalizeLabPatientName(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ").replace(/\S+/g, (word) => word.replace(/([A-Za-z])([A-Za-z]*)/g, (_match, first, rest) => first.toUpperCase() + rest.toLowerCase()));
}

function ageAtBranchToday(dateOfBirth, timezone) {
  if (!dateOfBirth) return null;
  const dob = String(dateOfBirth).slice(0, 10);
  const today = todayInTimezone(timezone);
  const [by, bm, bd] = dob.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}

app.get("/api/lab-registrations", { preHandler: [requirePermission("labs.view")] }, async (request, reply) => {
  const query = String(request.query?.q ?? "").trim().toLowerCase();
  if (query.length > 100) return reply.code(400).send({ error: "Search must be 100 characters or fewer." });
  const [rows] = await pool.execute(
    `SELECT r.id, r.patient_id AS patientId, r.full_name AS fullName, r.identity_number AS identityNumber,
       r.phone, r.age, r.address, r.test_name AS testName, r.registered_at AS registeredAt,
       l.id AS laboratoryId, l.name AS laboratoryName
     FROM clinic_lab_registrations r
     JOIN clinic_laboratories l ON l.id = r.laboratory_id AND l.branch_id = r.branch_id
     WHERE r.branch_id = ?
       AND (? = '' OR LOCATE(?, LOWER(CONCAT_WS(' ', r.full_name, r.identity_number, r.phone, r.test_name, l.name))) > 0)
     ORDER BY r.registered_at DESC LIMIT 200`,
    [branchId, query, query],
  );
  return rows;
});

app.get("/api/lab-registrations/match", { preHandler: [requirePermission("labs.register")] }, async (request, reply) => {
  const identityNumber = String(request.query?.identityNumber ?? "").trim().toUpperCase();
  const phoneInput = String(request.query?.phone ?? "").trim();
  const phone = phoneInput.replace(/[\s()-]/g, "");
  if (identityNumber.length > 191 || (phone && !/^0[1-9]\d{8}$/.test(phone))) {
    return reply.code(400).send({ error: "Enter a valid ID and Sri Lankan phone number before checking for a match." });
  }
  if (!identityNumber && !phone) return null;
  let [patients] = identityNumber ? await pool.execute(
    `SELECT id, mrn, first_name AS firstName, last_name AS lastName, identity_number AS identityNumber,
       phone, address, DATE_FORMAT(date_of_birth, '%Y-%m-%d') AS dateOfBirth
     FROM clinic_patients WHERE branch_id = ? AND identity_number = ? LIMIT 1`,
    [branchId, identityNumber],
  ) : [[]];
  if (!patients[0] && phone) [patients] = await pool.execute(
    `SELECT id, mrn, first_name AS firstName, last_name AS lastName, identity_number AS identityNumber,
       phone, address, DATE_FORMAT(date_of_birth, '%Y-%m-%d') AS dateOfBirth
     FROM clinic_patients WHERE branch_id = ? AND phone = ? ORDER BY updated_at DESC LIMIT 1`,
    [branchId, phone],
  );
  if (patients[0]) {
    const patient = patients[0];
    return { source: "clinic", patientId: patient.id, mrn: patient.mrn, fullName: `${patient.firstName} ${patient.lastName}`, identityNumber: patient.identityNumber ?? "", phone: patient.phone, address: patient.address, age: ageAtBranchToday(patient.dateOfBirth, await getBranchTimezone()), registeredAt: null };
  }
  const alternatives = [];
  if (identityNumber) alternatives.push("identity_number = ?");
  if (phone) alternatives.push("phone = ?");
  const params = [branchId, ...(identityNumber ? [identityNumber] : []), ...(phone ? [phone] : [])];
  const [previous] = await pool.execute(
    `SELECT id, patient_id AS patientId, full_name AS fullName, identity_number AS identityNumber,
       phone, age, address, registered_at AS registeredAt
     FROM clinic_lab_registrations WHERE branch_id = ? AND (${alternatives.join(" OR ")})
     ORDER BY registered_at DESC LIMIT 1`,
    params,
  );
  return previous[0] ? { source: "lab", patientId: previous[0].patientId, mrn: null, ...previous[0] } : null;
});

app.post("/api/lab-registrations", { preHandler: [requirePermission("labs.register")] }, async (request, reply) => {
  const fullName = normalizeLabPatientName(request.body?.fullName);
  const identityNumber = String(request.body?.identityNumber ?? "").trim().toUpperCase();
  const phone = String(request.body?.phone ?? "").replace(/[\s()-]/g, "").trim();
  const age = Number(request.body?.age);
  const address = String(request.body?.address ?? "").trim();
  const testName = String(request.body?.testName ?? "").trim();
  const laboratoryId = String(request.body?.laboratoryId ?? "");
  const requestedPatientId = String(request.body?.patientId ?? "").trim();
  if (!fullName || fullName.length > 191 || identityNumber.length > 191 || !/^0[1-9]\d{8}$/.test(phone) || !Number.isInteger(age) || age < 0 || age > 120 || !address || address.length > 191 || !testName || testName.length > 191 || !uuidPattern.test(laboratoryId) || (requestedPatientId && !uuidPattern.test(requestedPatientId))) {
    return reply.code(400).send({ error: "Complete the required fields. Age must be a whole number from 0 to 120, and phone must be a valid Sri Lankan number." });
  }
  const id = randomUUID();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [laboratories] = await connection.execute("SELECT id, name FROM clinic_laboratories WHERE id = ? AND branch_id = ? AND is_active = TRUE LIMIT 1 FOR UPDATE", [laboratoryId, branchId]);
    if (!laboratories[0]) { await connection.rollback(); return reply.code(409).send({ error: "Select an active laboratory. Refresh the list if its status changed." }); }
    let patientId = requestedPatientId || null;
    if (patientId) {
      const [patients] = await connection.execute("SELECT id FROM clinic_patients WHERE id = ? AND branch_id = ? LIMIT 1 FOR UPDATE", [patientId, branchId]);
      if (!patients[0]) { await connection.rollback(); return reply.code(409).send({ error: "The selected clinic patient is no longer available at this branch." }); }
    } else if (identityNumber) {
      const [patients] = await connection.execute("SELECT id FROM clinic_patients WHERE branch_id = ? AND identity_number = ? LIMIT 1 FOR UPDATE", [branchId, identityNumber]);
      if (patients[0]) patientId = patients[0].id;
    }
    await connection.execute(
      `INSERT INTO clinic_lab_registrations
       (id, branch_id, patient_id, laboratory_id, registered_by_id, full_name, identity_number, phone, age, address, test_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, branchId, patientId, laboratoryId, request.auth.id, fullName, identityNumber || null, phone, age, address, testName],
    );
    const payload = { branchId, registrationId: id, patientId, fullName, phone, age, testName, laboratoryName: laboratories[0].name };
    await connection.execute(
      `INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
       VALUES (?, ?, 'clinic_lab_registration', ?, 1, 'clinic.lab-registration-created', ?)`,
      [randomUUID(), branchId, id, JSON.stringify(payload)],
    );
    await writeActivity(connection, request, "LAB_PATIENT_REGISTERED", "lab_registration", id);
    await connection.commit();
    return reply.code(201).send({ id, patientId, fullName, identityNumber: identityNumber || null, phone, age, address, testName, laboratoryId, registeredAt: new Date().toISOString() });
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error }, "Lab patient registration failed");
    return reply.code(500).send({ error: "Lab patient registration could not be saved." });
  } finally { connection.release(); }
});

function medicineBillingConfig() {
  const baseUrl = String(process.env.EXTERNAL_BILLING_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const token = String(process.env.EXTERNAL_BILLING_SYNC_TOKEN ?? "").trim();
  if (!baseUrl || !token) return { configured: false, baseUrl: null, token: null, sourceHost: null };
  try {
    const parsed = new URL(baseUrl);
    const localHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
    if (parsed.protocol !== "https:" && !localHttp) return { configured: false, baseUrl: null, token: null, sourceHost: null };
    return { configured: true, baseUrl, token, sourceHost: parsed.host };
  } catch {
    return { configured: false, baseUrl: null, token: null, sourceHost: null };
  }
}

app.get("/api/medicines", { preHandler: [requirePermission("consultations.save")] }, async (request, reply) => {
  const query = String(request.query?.q ?? "").trim();
  if (query.length > 100) return reply.code(400).send({ error: "Medicine search must be 100 characters or fewer." });
  const escaped = query.replace(/[\\%_]/g, "\\$&");
  const [rows] = await pool.execute(
    `SELECT external_product_id AS externalProductId, sku, name, generic_name AS genericName,
       unit, category, selling_price AS sellingPrice, available_stock AS availableStock
     FROM clinic_medicines
     WHERE branch_id = ? AND is_active = TRUE
       AND (? = '' OR name LIKE ? OR COALESCE(generic_name, '') LIKE ? OR COALESCE(sku, '') LIKE ?)
     ORDER BY name LIMIT 50`,
    [branchId, query, `%${escaped}%`, `%${escaped}%`, `%${escaped}%`],
  );
  return rows.map((row) => ({ ...row, externalProductId: Number(row.externalProductId), sellingPrice: Number(row.sellingPrice), availableStock: Number(row.availableStock) }));
});

app.get("/api/medicines/status", { preHandler: [requirePermission("consultations.save")] }, async () => {
  const [rows] = await pool.execute(
    "SELECT last_synced_at AS lastSyncedAt, medication_count AS medicationCount, last_status AS lastStatus FROM clinic_medicine_sync_state WHERE branch_id = ? LIMIT 1",
    [branchId],
  );
  return rows[0] ?? { lastSyncedAt: null, medicationCount: 0, lastStatus: null };
});

app.get("/api/services", { preHandler: [requirePermission("consultations.save")] }, async (request, reply) => {
  const query = String(request.query?.q ?? "").trim();
  if (query.length > 100) return reply.code(400).send({ error: "Service search must be 100 characters or fewer." });
  const escaped = query.replace(/[\\%_]/g, "\\$&");
  const [rows] = await pool.execute(
    `SELECT id, name, code, price FROM clinic_services
     WHERE branch_id = ? AND is_active = TRUE
       AND (? = '' OR name LIKE ? OR COALESCE(code, '') LIKE ?)
     ORDER BY name LIMIT 100`,
    [branchId, query, `%${escaped}%`, `%${escaped}%`],
  );
  return rows.map((row) => ({ ...row, price: Number(row.price) }));
});

app.get("/api/settings/services", { preHandler: [requireRoles("admin")] }, async () => {
  const [rows] = await pool.execute(
    `SELECT id, name, code, price, is_active AS isActive, version FROM clinic_services
     WHERE branch_id = ? ORDER BY is_active DESC, name`, [branchId],
  );
  return rows.map((row) => ({ ...row, price: Number(row.price), isActive: Boolean(row.isActive), version: Number(row.version) }));
});

app.post("/api/settings/services", { preHandler: [requireRoles("admin")] }, async (request, reply) => {
  const name = String(request.body?.name ?? "").trim();
  const code = String(request.body?.code ?? "").trim().toUpperCase();
  const price = Number(request.body?.price);
  const isActive = request.body?.isActive !== false;
  if (!name || name.length > 191 || code.length > 64 || !Number.isFinite(price) || price < 0 || price > 1_000_000 || Math.round(price * 100) !== price * 100 || request.body?.isActive !== undefined && typeof request.body.isActive !== "boolean") {
    return reply.code(400).send({ error: "Enter a service name (191 characters max), optional code (64 max), and price from Rs 0 to Rs 1,000,000 with up to two decimals." });
  }
  const id = randomUUID();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute("INSERT INTO clinic_services (id, branch_id, name, code, price, is_active) VALUES (?, ?, ?, ?, ?, ?)", [id, branchId, name, code || null, price, isActive]);
    await writeActivity(connection, request, "SERVICE_CREATED", "service", id);
    await connection.commit();
    return reply.code(201).send({ id, name, code: code || null, price, isActive, version: 1 });
  } catch (error) {
    await connection.rollback();
    if (error?.code === "ER_DUP_ENTRY") return reply.code(409).send({ error: "A service with this code already exists at this branch." });
    request.log.error({ err: error }, "Service creation failed");
    return reply.code(500).send({ error: "Service could not be created." });
  } finally { connection.release(); }
});

app.patch("/api/settings/services/:serviceId", { preHandler: [requireRoles("admin")] }, async (request, reply) => {
  const name = String(request.body?.name ?? "").trim();
  const code = String(request.body?.code ?? "").trim().toUpperCase();
  const price = Number(request.body?.price);
  const isActive = request.body?.isActive;
  const version = Number(request.body?.version);
  if (!uuidPattern.test(request.params.serviceId) || !name || name.length > 191 || code.length > 64 || !Number.isFinite(price) || price < 0 || price > 1_000_000 || Math.round(price * 100) !== price * 100 || typeof isActive !== "boolean" || !Number.isInteger(version) || version < 1) {
    return reply.code(400).send({ error: "Enter valid service details and active status." });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute(
      `UPDATE clinic_services SET name = ?, code = ?, price = ?, is_active = ?, version = version + 1
       WHERE id = ? AND branch_id = ? AND version = ?`,
      [name, code || null, price, isActive, request.params.serviceId, branchId, version],
    );
    if (!result.affectedRows) {
      const [rows] = await connection.execute("SELECT id FROM clinic_services WHERE id = ? AND branch_id = ?", [request.params.serviceId, branchId]);
      await connection.rollback();
      return reply.code(rows[0] ? 409 : 404).send({ error: rows[0] ? "This service changed elsewhere. Refresh and try again." : "Service was not found at this branch." });
    }
    await writeActivity(connection, request, "SERVICE_UPDATED", "service", request.params.serviceId);
    await connection.commit();
    return { id: request.params.serviceId, name, code: code || null, price, isActive, version: version + 1 };
  } catch (error) {
    await connection.rollback();
    if (error?.code === "ER_DUP_ENTRY") return reply.code(409).send({ error: "A service with this code already exists at this branch." });
    request.log.error({ err: error }, "Service update failed");
    return reply.code(500).send({ error: "Service could not be updated." });
  } finally { connection.release(); }
});

app.get("/api/settings/medicine-sync", { preHandler: [requireRoles("admin")] }, async () => {
  const [rows] = await pool.execute(
    "SELECT last_synced_at AS lastSyncedAt, medication_count AS medicationCount, last_status AS lastStatus, last_error AS lastError FROM clinic_medicine_sync_state WHERE branch_id = ? LIMIT 1",
    [branchId],
  );
  const config = medicineBillingConfig();
  return { configured: config.configured, sourceHost: config.sourceHost, ...(rows[0] ?? { lastSyncedAt: null, medicationCount: 0, lastStatus: null, lastError: null }) };
});

app.post("/api/settings/medicine-sync", { preHandler: [requireRoles("admin")] }, async (request, reply) => {
  if (medicineSyncRunning) return reply.code(409).send({ error: "A medicine catalogue sync is already running." });
  medicineSyncRunning = true;
  let connection;
  try {
    const config = medicineBillingConfig();
    if (!config.configured) throw new Error("Configure a valid HTTPS Billing URL and sync token on the branch server before syncing.");
    const response = await fetch(`${config.baseUrl}/api/medical-prescription-queues/medications`, {
      headers: { Authorization: `Bearer ${config.token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(30000),
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Billing returned HTTP ${response.status} for the medicine catalogue request.`);
    const payload = await response.json();
    if (payload?.success !== true || !Array.isArray(payload?.medications) || payload.medications.length === 0 || payload.medications.length > 25000) {
      throw new Error("Billing returned an empty or oversized medicine catalogue. The current branch catalogue was kept.");
    }
    const medicines = [];
    const seen = new Set();
    for (const row of payload.medications) {
      const externalProductId = Number(row?.external_id);
      const name = String(row?.name ?? "").trim();
      const sellingPrice = Number(row?.selling_price);
      const availableStock = Number(row?.available_stock ?? 0);
      const text = (key, max) => {
        const value = row?.[key] == null ? null : String(row[key]).trim();
        if (value && value.length > max) throw new Error(`Billing medicine ${key} exceeds ${max} characters.`);
        return value || null;
      };
      if (!Number.isSafeInteger(externalProductId) || externalProductId <= 0 || !name || name.length > 191 || !Number.isFinite(sellingPrice) || sellingPrice < 0 || sellingPrice > 99999999.99 || Math.round(sellingPrice * 100) !== sellingPrice * 100 || !Number.isFinite(availableStock) || availableStock < 0 || availableStock > 9999999999.99) {
        throw new Error("Billing returned an invalid medicine record. The current branch catalogue was kept.");
      }
      if (seen.has(externalProductId)) throw new Error("Billing returned duplicate product IDs. The current branch catalogue was kept.");
      seen.add(externalProductId);
      medicines.push({ externalProductId, name, sku: text("sku", 191), genericName: text("generic_name", 191), unit: text("unit", 100), category: text("category", 191), sellingPrice: Math.round(sellingPrice * 100) / 100, availableStock: Math.round(availableStock * 100) / 100 });
    }
    const syncedAt = new Date();
    connection = await pool.getConnection();
    await connection.beginTransaction();
    await connection.execute("UPDATE clinic_medicines SET is_active = FALSE, synced_at = ? WHERE branch_id = ? AND is_active = TRUE", [syncedAt, branchId]);
    for (const medicine of medicines) {
      await connection.execute(
        `INSERT INTO clinic_medicines
         (id, branch_id, external_product_id, sku, name, generic_name, unit, category, selling_price, available_stock, is_active, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE, ?)
         ON DUPLICATE KEY UPDATE sku = VALUES(sku), name = VALUES(name), generic_name = VALUES(generic_name),
          unit = VALUES(unit), category = VALUES(category), selling_price = VALUES(selling_price),
          available_stock = VALUES(available_stock), is_active = TRUE, synced_at = VALUES(synced_at)`,
        [randomUUID(), branchId, medicine.externalProductId, medicine.sku, medicine.name, medicine.genericName, medicine.unit, medicine.category, medicine.sellingPrice, medicine.availableStock, syncedAt],
      );
    }
    await connection.execute(
      `INSERT INTO clinic_medicine_sync_state (branch_id, last_synced_at, medication_count, last_status, last_error)
       VALUES (?, ?, ?, 'success', NULL)
       ON DUPLICATE KEY UPDATE last_synced_at = VALUES(last_synced_at), medication_count = VALUES(medication_count), last_status = 'success', last_error = NULL`,
      [branchId, syncedAt, medicines.length],
    );
    await connection.commit();
    return { status: "success", lastSyncedAt: syncedAt.toISOString(), medicationCount: medicines.length, sourceHost: config.sourceHost };
  } catch (error) {
    if (connection) await connection.rollback();
    const message = error instanceof Error ? error.message.slice(0, 500) : "Medicine catalogue sync failed.";
    try {
      await pool.execute(
        `INSERT INTO clinic_medicine_sync_state (branch_id, medication_count, last_status, last_error)
         VALUES (?, 0, 'failed', ?)
         ON DUPLICATE KEY UPDATE last_status = 'failed', last_error = VALUES(last_error)`,
        [branchId, message],
      );
    } catch (stateError) { request.log.error({ err: stateError }, "Could not store medicine sync failure state"); }
    request.log.warn({ err: error }, "Medicine catalogue sync failed");
    return reply.code(502).send({ error: message });
  } finally {
    connection?.release();
    medicineSyncRunning = false;
  }
});

app.get("/api/settings/remote-sync", { preHandler: [requireRoles("admin")] }, async () => {
  const [counts] = await pool.execute(
    "SELECT delivery_status AS status, COUNT(*) AS eventCount FROM clinic_outbox WHERE branch_id = ? GROUP BY delivery_status",
    [branchId],
  );
  const [delivered] = await pool.execute(
    "SELECT MAX(delivered_at) AS lastDeliveredAt FROM clinic_outbox WHERE branch_id = ? AND delivery_status = 'DELIVERED'",
    [branchId],
  );
  const [failed] = await pool.execute(
    "SELECT last_error AS lastError FROM clinic_outbox WHERE branch_id = ? AND last_error IS NOT NULL ORDER BY created_at DESC LIMIT 1",
    [branchId],
  );
  const totals = Object.fromEntries(counts.map((row) => [row.status, Number(row.eventCount)]));
  const config = remoteSyncConfig();
  return { configured: config.configured, remoteHost: config.remoteHost, pending: totals.PENDING ?? 0, inFlight: totals.IN_FLIGHT ?? 0, delivered: totals.DELIVERED ?? 0, blocked: totals.BLOCKED ?? 0, lastDeliveredAt: delivered[0]?.lastDeliveredAt ?? null, lastError: failed[0]?.lastError ?? null };
});

app.post("/api/settings/remote-sync/retry-blocked", { preHandler: [requireRoles("admin")] }, async () => {
  const [result] = await pool.execute(
    `UPDATE clinic_outbox SET delivery_status = 'PENDING', next_attempt_at = CURRENT_TIMESTAMP(3), locked_until = NULL, last_error = NULL
     WHERE branch_id = ? AND delivery_status = 'BLOCKED'`,
    [branchId],
  );
  return { retried: result.affectedRows };
});

app.get("/api/visits", { preHandler: [requirePermission("visits.view")] }, async (request, reply) => {
  const visitDate = String(request.query?.visitDate ?? "").trim();
  if (visitDate && (!isCalendarDate(visitDate) || visitDate > todayInTimezone(await getBranchTimezone()))) {
    return reply.code(400).send({ error: "Visit filter date must be a valid branch-local date that is not in the future." });
  }
  const [rows] = await pool.execute(
    `SELECT v.id AS visitId, v.patient_id AS patientId, p.mrn, p.first_name AS firstName,
      p.last_name AS lastName, p.phone, p.assigned_doctor AS doctor, v.chart_number AS chartNumber,
      v.queue_token AS queueToken, v.doctor_token AS doctorToken, v.status,
      v.visit_date AS visitDate, v.created_at AS createdAt,
      vt.height_cm AS heightCm, vt.weight_kg AS weightKg, vt.bp_systolic AS bpSystolic,
      vt.bp_diastolic AS bpDiastolic, vt.pulse, vt.temperature_c AS temperatureC,
      vt.spo2, vt.respiratory_rate AS respiratoryRate, vt.blood_sugar AS bloodSugar,
      vt.notes AS vitalNotes
     FROM clinic_visits v JOIN clinic_patients p ON p.id = v.patient_id
     LEFT JOIN clinic_vitals vt ON vt.visit_id = v.id AND vt.branch_id = v.branch_id
     WHERE v.branch_id = ? AND p.branch_id = ? AND (? = '' OR v.visit_date = ?)
     ORDER BY v.visit_date DESC, v.created_at DESC LIMIT 200`,
    [branchId, branchId, visitDate, visitDate],
  );
  return rows;
});

app.get("/api/dashboard/summary", { preHandler: [requirePermission("visits.view")] }, async (request, reply) => {
  const timezone = await getBranchTimezone();
  const visitDate = String(request.query?.visitDate ?? todayInTimezone(timezone)).trim();
  if (!isCalendarDate(visitDate) || visitDate > todayInTimezone(timezone)) {
    return reply.code(400).send({ error: "Dashboard date must be a valid branch-local date that is not in the future." });
  }
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS visitCount,
       SUM(status IN ('WAITING_VITALS', 'WAITING_DOCTOR', 'AWAITING_POS')) AS activeVisits,
       SUM(status = 'WAITING_VITALS') AS waitingVitals,
       SUM(status = 'WAITING_DOCTOR') AS waitingDoctor,
       SUM(status = 'AWAITING_POS') AS awaitingPos,
       SUM(status = 'COMPLETED') AS completedVisits
     FROM clinic_visits WHERE branch_id = ? AND visit_date = ?`,
    [branchId, visitDate],
  );
  const result = rows[0] ?? {};
  return {
    visitDate, visitCount: Number(result.visitCount ?? 0), activeVisits: Number(result.activeVisits ?? 0),
    waitingVitals: Number(result.waitingVitals ?? 0), waitingDoctor: Number(result.waitingDoctor ?? 0),
    awaitingPos: Number(result.awaitingPos ?? 0), completedVisits: Number(result.completedVisits ?? 0),
  };
});

app.get("/api/appointments", { preHandler: [requirePermission("appointments.view")] }, async (request, reply) => {
  const timezone = await getBranchTimezone();
  const today = todayInTimezone(timezone);
  const date = String(request.query?.date ?? today).trim();
  const query = String(request.query?.q ?? "").trim().slice(0, 100).toLowerCase();
  if (!isCalendarDate(date)) return reply.code(400).send({ error: "Choose a valid appointment date." });
  const start = branchLocalMidnightUtc(date, timezone);
  const end = branchLocalMidnightUtc(nextCalendarDate(date), timezone);
  const todayEnd = branchLocalMidnightUtc(nextCalendarDate(today), timezone);
  const [appointments] = await pool.execute(
    `SELECT a.id AS appointmentId, a.patient_id AS patientId, a.doctor_id AS doctorId, a.visit_id AS visitId,
      a.start_at AS startAt, a.end_at AS endAt, a.status, a.reminder_channel AS reminderChannel,
      a.notes, a.version, p.mrn, p.first_name AS firstName, p.last_name AS lastName, p.phone,
      u.full_name AS doctor, r.status AS reminderStatus
     FROM clinic_appointments a
     JOIN clinic_patients p ON p.id = a.patient_id AND p.branch_id = a.branch_id
     JOIN clinic_users u ON u.id = a.doctor_id AND u.branch_id = a.branch_id
     LEFT JOIN clinic_appointment_reminders r ON r.appointment_id = a.id
     WHERE a.branch_id = ? AND a.start_at >= ? AND a.start_at < ?
       AND (? = '' OR LOCATE(?, LOWER(CONCAT_WS(' ', p.mrn, p.first_name, p.last_name, p.phone, u.full_name, a.notes))) > 0)
     ORDER BY a.start_at ASC LIMIT 300`,
    [branchId, start, end, query, query],
  );
  const [counts] = await pool.execute(
    `SELECT SUM(start_at >= ? AND start_at < ?) AS todayCount,
      SUM(start_at >= ? AND status IN ('BOOKED', 'CONFIRMED')) AS upcomingCount
     FROM clinic_appointments WHERE branch_id = ? AND status <> 'CANCELLED'`,
    [branchLocalMidnightUtc(today, timezone), todayEnd, todayEnd, branchId],
  );
  return { appointments, todayCount: Number(counts[0]?.todayCount ?? 0), upcomingCount: Number(counts[0]?.upcomingCount ?? 0), date };
});

app.post("/api/appointments", { preHandler: [requirePermission("appointments.manage")] }, async (request, reply) => {
  const patientId = String(request.body?.patientId ?? "");
  const doctorId = String(request.body?.doctorId ?? "");
  const startAt = new Date(String(request.body?.startAt ?? ""));
  const endAt = new Date(String(request.body?.endAt ?? ""));
  const notes = String(request.body?.notes ?? "").trim() || null;
  const reminderChannel = String(request.body?.reminderChannel ?? "SMS");
  const now = Date.now();
  const duration = endAt.getTime() - startAt.getTime();
  if (!uuidPattern.test(patientId) || !uuidPattern.test(doctorId) || Number.isNaN(startAt.getTime()) || Number.isNaN(endAt.getTime()) || startAt.getTime() < now - 60_000 || duration < 5 * 60_000 || duration > 8 * 60 * 60_000 || notes && notes.length > 2000 || !["SMS", "WHATSAPP"].includes(reminderChannel)) {
    return reply.code(400).send({ error: "Enter a future appointment time, an end time at least five minutes later, a valid patient and doctor, and a supported reminder channel." });
  }
  const connection = await pool.getConnection();
  const appointmentId = randomUUID();
  try {
    await connection.beginTransaction();
    const [patients] = await connection.execute(
      "SELECT id, phone FROM clinic_patients WHERE id = ? AND branch_id = ? FOR UPDATE",
      [patientId, branchId],
    );
    if (!patients[0]) { await connection.rollback(); return reply.code(404).send({ error: "Patient was not found at this branch." }); }
    const [doctors] = await connection.execute(
      "SELECT id, full_name AS fullName FROM clinic_users WHERE id = ? AND branch_id = ? AND active = TRUE AND role IN ('doctor', 'admin') FOR UPDATE",
      [doctorId, branchId],
    );
    if (!doctors[0]) { await connection.rollback(); return reply.code(409).send({ error: "Choose an active doctor or administrator at this branch." }); }
    const [overlaps] = await connection.execute(
      `SELECT id FROM clinic_appointments
       WHERE branch_id = ? AND status IN ('BOOKED', 'CONFIRMED')
         AND start_at < ? AND end_at > ? AND (doctor_id = ? OR patient_id = ?) LIMIT 1 FOR UPDATE`,
      [branchId, endAt, startAt, doctorId, patientId],
    );
    if (overlaps[0]) { await connection.rollback(); return reply.code(409).send({ error: "This patient or doctor already has an appointment during that time." }); }
    await connection.execute(
      `INSERT INTO clinic_appointments (id, branch_id, patient_id, doctor_id, start_at, end_at, reminder_channel, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [appointmentId, branchId, patientId, doctorId, startAt, endAt, reminderChannel, notes],
    );
    if (patients[0].phone) {
      await connection.execute(
        `INSERT INTO clinic_appointment_reminders (id, appointment_id, branch_id, channel, recipient, message)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [randomUUID(), appointmentId, branchId, reminderChannel, patients[0].phone, `Appointment scheduled for ${startAt.toISOString()}.`],
      );
    }
    const event = { appointmentId, branchId, patientId, doctorId, doctorName: doctors[0].fullName, startAt: startAt.toISOString(), endAt: endAt.toISOString(), status: "BOOKED", reminderChannel };
    await connection.execute(
      `INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
       VALUES (?, ?, 'clinic_appointment', ?, 1, 'clinic.appointment-booked', ?)`,
      [randomUUID(), branchId, appointmentId, JSON.stringify(event)],
    );
    await writeActivity(connection, request, "APPOINTMENT_BOOKED", "appointment", appointmentId);
    await connection.commit();
    return reply.code(201).send({ appointmentId, patientId, doctorId, startAt: startAt.toISOString(), endAt: endAt.toISOString(), status: "BOOKED", reminderStatus: patients[0].phone ? "PENDING" : null });
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error }, "Appointment booking failed");
    return reply.code(500).send({ error: "Appointment could not be saved." });
  } finally { connection.release(); }
});

app.patch("/api/appointments/:appointmentId/status", { preHandler: [requirePermission("appointments.manage")] }, async (request, reply) => {
  const status = String(request.body?.status ?? "");
  if (!["CONFIRMED", "CANCELLED", "NO_SHOW"].includes(status)) return reply.code(400).send({ error: "Choose Confirmed, Cancelled, or No show." });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      "SELECT id, patient_id AS patientId, status, start_at AS startAt, version FROM clinic_appointments WHERE id = ? AND branch_id = ? FOR UPDATE",
      [request.params.appointmentId, branchId],
    );
    const appointment = rows[0];
    if (!appointment) { await connection.rollback(); return reply.code(404).send({ error: "Appointment was not found at this branch." }); }
    const allowed = appointment.status === "BOOKED" && ["CONFIRMED", "CANCELLED", "NO_SHOW"].includes(status)
      || appointment.status === "CONFIRMED" && ["CANCELLED", "NO_SHOW"].includes(status);
    if (!allowed) { await connection.rollback(); return reply.code(409).send({ error: "This appointment can no longer move to that status." }); }
    if (status === "NO_SHOW" && new Date(appointment.startAt).getTime() > Date.now()) {
      await connection.rollback();
      return reply.code(409).send({ error: "An appointment can be marked no-show only after its scheduled start time." });
    }
    const version = Number(appointment.version) + 1;
    await connection.execute("UPDATE clinic_appointments SET status = ?, version = ? WHERE id = ? AND branch_id = ?", [status, version, appointment.id, branchId]);
    if (status === "CANCELLED") await connection.execute("UPDATE clinic_appointment_reminders SET status = 'CANCELLED' WHERE appointment_id = ? AND status = 'PENDING'", [appointment.id]);
    const event = { appointmentId: appointment.id, branchId, patientId: appointment.patientId, status, version };
    await connection.execute(
      `INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
       VALUES (?, ?, 'clinic_appointment', ?, ?, 'clinic.appointment-status-changed', ?)`,
      [randomUUID(), branchId, appointment.id, version, JSON.stringify(event)],
    );
    await writeActivity(connection, request, `APPOINTMENT_${status}`, "appointment", appointment.id);
    await connection.commit();
    return { appointmentId: appointment.id, status, version };
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error }, "Appointment status update failed");
    return reply.code(500).send({ error: "Appointment status could not be updated." });
  } finally { connection.release(); }
});

app.post("/api/visits/:visitId/vitals", { preHandler: [requirePermission("vitals.record")] }, async (request, reply) => {
  const body = request.body ?? {};
  const positive = (value) => Number.isFinite(Number(value)) && Number(value) > 0;
  const integer = (value) => Number.isInteger(Number(value)) && Number(value) > 0;
  const requiredDecimals = ["heightCm", "weightKg", "temperatureF"];
  const requiredIntegers = ["bpSystolic", "bpDiastolic", "pulse", "spo2"];
  if (!requiredDecimals.every((key) => positive(body[key])) || !requiredIntegers.every((key) => integer(body[key]))) {
    return reply.code(400).send({ error: "Enter positive values for height, weight, temperature, blood pressure, pulse and SpO2." });
  }
  for (const key of ["respRate", "bloodSugar"]) {
    if (body[key] !== null && body[key] !== "" && body[key] !== undefined && !positive(body[key])) {
      return reply.code(400).send({ error: `Enter a positive value for ${key}.` });
    }
  }

  const visitId = String(request.params.visitId);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      "SELECT id, status, version, doctor_token AS doctor_token FROM clinic_visits WHERE id = ? AND branch_id = ? FOR UPDATE",
      [visitId, branchId],
    );
    const visit = rows[0];
    if (!visit) {
      await connection.rollback();
      return reply.code(404).send({ error: "Visit was not found at this branch." });
    }
    if (visit.status === "WAITING_DOCTOR") {
      const [existing] = await connection.execute(
        "SELECT id FROM clinic_vitals WHERE visit_id = ? AND branch_id = ?",
        [visitId, branchId],
      );
      if (existing[0]) {
        await connection.commit();
        return reply.code(200).send({ visitId, vitalId: existing[0].id, doctorToken: visit.doctor_token, status: "WAITING_DOCTOR", version: visit.version });
      }
    }
    if (visit.status !== "WAITING_VITALS") {
      await connection.rollback();
      return reply.code(409).send({ error: "Visit is no longer waiting for vitals." });
    }

    const toCelsius = (Number(body.temperatureF) - 32) * 5 / 9;
    const doctorToken = `D-${randomUUID().split("-")[0].slice(0, 6).toUpperCase()}`;
    const vitalId = randomUUID();
    const nextVersion = Number(visit.version) + 1;
    await connection.execute(
      `INSERT INTO clinic_vitals (id, visit_id, branch_id, height_cm, weight_kg, bp_systolic, bp_diastolic, pulse, temperature_c, spo2, respiratory_rate, blood_sugar)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [vitalId, visitId, branchId, body.heightCm, body.weightKg, body.bpSystolic, body.bpDiastolic, body.pulse, toCelsius.toFixed(1), body.spo2, body.respRate || null, body.bloodSugar || null],
    );
    await connection.execute(
      "UPDATE clinic_visits SET status = 'WAITING_DOCTOR', doctor_token = ?, version = ? WHERE id = ? AND branch_id = ?",
      [doctorToken, nextVersion, visitId, branchId],
    );
    const event = { visitId, branchId, version: nextVersion, vitalId, doctorToken, status: "WAITING_DOCTOR", measurements: body };
    await connection.execute(
      "INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload) VALUES (?, ?, 'clinic_visit', ?, ?, 'clinic.vitals-recorded', ?)",
      [randomUUID(), branchId, visitId, nextVersion, JSON.stringify(event)],
    );
    await writeActivity(connection, request, "VITALS_RECORDED", "visit", visitId);
    await connection.commit();
    return reply.code(201).send({ visitId, vitalId, doctorToken, status: "WAITING_DOCTOR", version: nextVersion });
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error }, "Vitals save failed");
    return reply.code(500).send({ error: "Vitals could not be saved. Please retry." });
  } finally {
    connection.release();
  }
});

app.post("/api/visits/:visitId/consultation", { preHandler: [requirePermission("consultations.save")] }, async (request, reply) => {
  const body = request.body ?? {};
  const text = (key) => String(body[key] ?? "").trim() || null;
  const clinicalFields = {
    visitReason: text("visitReason"), pastConditions: text("pastConditions"), currentMedications: text("currentMedications"),
    previousHospitalizations: text("previousHospitalizations"), allergies: text("allergies"), history: text("history"),
    examination: text("examination"), diagnosis: text("diagnosis"), treatmentPlan: text("treatmentPlan"),
    prescriptionNotes: text("prescriptionNotes"), vitalNotes: String(body.vitalNotes ?? "").trim() || null,
  };
  const fieldLimits = { visitReason: 2000, pastConditions: 5000, currentMedications: 5000, previousHospitalizations: 5000, allergies: 5000, history: 5000, examination: 5000, diagnosis: 500, treatmentPlan: 5000, prescriptionNotes: 5000, vitalNotes: 5000 };
  const tooLongField = Object.entries(clinicalFields).find(([key, value]) => value && value.length > fieldLimits[key]);
  if (tooLongField) return reply.code(400).send({ error: `${tooLongField[0]} exceeds the allowed length of ${fieldLimits[tooLongField[0]]} characters.` });
  const followUpDate = body.followUpDate ? String(body.followUpDate) : null;
  if (followUpDate && !isCalendarDate(followUpDate)) return reply.code(400).send({ error: "Follow-up date must be a real calendar date in YYYY-MM-DD format." });
  const requiresPos = body.requiresPosConfirmation !== false && body.requiresPosConfirmation !== "false";
  const isFreeConsultation = body.isFreeConsultation === true || body.isFreeConsultation === "true";
  if (!isFreeConsultation && !requiresPos) return reply.code(400).send({ error: "A charged consultation must be sent to POS for billing confirmation." });
  const medicalForWork = body.medicalForWork && typeof body.medicalForWork === "object" ? body.medicalForWork : null;
  const referral = body.referral && typeof body.referral === "object" ? body.referral : null;
  const normalizeDocument = (document, keys) => {
    if (!document) return null;
    const result = { issued: document.issued === true || document.issued === "true" };
    for (const [key, max] of Object.entries(keys)) {
      const value = String(document[key] ?? "").trim();
      if (value.length > max) return { error: `${key} exceeds the allowed length of ${max} characters.` };
      result[key] = value || null;
    }
    return result;
  };
  const workDocument = normalizeDocument(medicalForWork, { notes: 5000, validFrom: 10, validTo: 10, recipient: 240, workplace: 240, patientPost: 160, personalAddress: 500, restDays: 5 });
  const referralDocument = normalizeDocument(referral, { referredTo: 240, notes: 5000 });
  if (workDocument?.error || referralDocument?.error) return reply.code(400).send({ error: workDocument?.error ?? referralDocument?.error });
  const restDays = workDocument?.restDays ? Number(workDocument.restDays) : null;
  if (restDays !== null && (!Number.isInteger(restDays) || restDays < 0 || restDays > 365)) return reply.code(400).send({ error: "Medical certificate rest days must be a whole number from 0 to 365." });
  if ((workDocument?.validFrom && !isCalendarDate(workDocument.validFrom)) || (workDocument?.validTo && !isCalendarDate(workDocument.validTo)) || (workDocument?.validFrom && workDocument?.validTo && workDocument.validTo < workDocument.validFrom)) {
    return reply.code(400).send({ error: "Medical certificate dates must be valid and the end date cannot be before the start date." });
  }
  if (workDocument) workDocument.restDays = restDays;
  const rawVitals = body.vitals && typeof body.vitals === "object" ? body.vitals : {};
  const parseVital = (key) => rawVitals[key] === null || rawVitals[key] === undefined || rawVitals[key] === "" ? null : Number(rawVitals[key]);
  const vitalValues = {
    heightCm: parseVital("heightCm"), weightKg: parseVital("weightKg"), bpSystolic: parseVital("bpSystolic"),
    bpDiastolic: parseVital("bpDiastolic"), pulse: parseVital("pulse"), temperatureF: parseVital("temperatureF"),
    spo2: parseVital("spo2"), respiratoryRate: parseVital("respiratoryRate"), bloodSugar: parseVital("bloodSugar"),
  };
  const hasVitals = Object.values(vitalValues).some((value) => value !== null) || Boolean(clinicalFields.vitalNotes);
  const requiredVitalNumbers = ["heightCm", "weightKg", "bpSystolic", "bpDiastolic", "pulse", "temperatureF", "spo2"];
  const vitalIntegers = ["bpSystolic", "bpDiastolic", "pulse", "spo2"];
  if (hasVitals && (requiredVitalNumbers.some((key) => !Number.isFinite(vitalValues[key]) || vitalValues[key] <= 0) || vitalIntegers.some((key) => !Number.isInteger(vitalValues[key])) || vitalValues.spo2 > 100 || (vitalValues.respiratoryRate !== null && (!Number.isInteger(vitalValues.respiratoryRate) || vitalValues.respiratoryRate <= 0)) || (vitalValues.bloodSugar !== null && (!Number.isFinite(vitalValues.bloodSugar) || vitalValues.bloodSugar <= 0)))) {
    return reply.code(400).send({ error: "When updating vitals, enter positive height, weight, temperature, blood pressure, pulse and SpO2 values; optional readings must also be positive." });
  }
  let items = body.prescriptionItems;
  if (typeof items === "string") {
    try { items = JSON.parse(items); } catch { return reply.code(400).send({ error: "Prescription items are invalid." }); }
  }
  if (!Array.isArray(items)) items = [];
  if (items.length > 50) return reply.code(400).send({ error: "A consultation can contain at most 50 prescription items." });
  const normalizedItems = items.map((item) => ({
    medicationName: String(item?.medicationName ?? "").trim(), dose: String(item?.dose ?? "").trim(),
    frequency: String(item?.frequency ?? "").trim(), durationDays: Number(item?.durationDays),
    quantity: Number(item?.quantity), instructions: String(item?.instructions ?? "").trim(),
    servicePrice: item?.servicePrice === null || item?.servicePrice === undefined || item?.servicePrice === "" ? null : Number(item.servicePrice),
    externalProductId: item?.externalProductId === null || item?.externalProductId === undefined || item?.externalProductId === "" ? null : Number(item.externalProductId),
    serviceId: item?.serviceId ? String(item.serviceId) : null,
  }));
  if (normalizedItems.some((item) => !item.medicationName || item.medicationName.length > 180 || !item.dose || item.dose.length > 120 || !item.frequency || item.frequency.length > 120 || !Number.isInteger(item.durationDays) || item.durationDays < 1 || !Number.isInteger(item.quantity) || item.quantity < 1 || item.instructions.length > 500 || item.externalProductId !== null && (!Number.isSafeInteger(item.externalProductId) || item.externalProductId <= 0) || item.servicePrice !== null && (!Number.isFinite(item.servicePrice) || item.servicePrice < 0 || item.servicePrice === 0 && !item.serviceId || item.servicePrice > 1_000_000 || Math.round(item.servicePrice * 100) !== item.servicePrice * 100))) {
    return reply.code(400).send({ error: "Each medicine needs a name, dose, frequency, positive whole-day duration and positive whole-number quantity." });
  }
  const linkedProductIds = [...new Set(normalizedItems.map((item) => item.externalProductId).filter((id) => id !== null))];
  if (linkedProductIds.length) {
    const placeholders = linkedProductIds.map(() => "?").join(",");
    const [linkedProducts] = await pool.execute(
      `SELECT external_product_id AS externalProductId, name FROM clinic_medicines WHERE branch_id = ? AND is_active = TRUE AND external_product_id IN (${placeholders})`,
      [branchId, ...linkedProductIds],
    );
    const activeProducts = new Map(linkedProducts.map((product) => [Number(product.externalProductId), product.name]));
    if (linkedProductIds.some((id) => !activeProducts.has(id))) return reply.code(409).send({ error: "A selected medicine is no longer active in the Billing catalogue. Refresh the catalogue and choose it again." });
    for (const item of normalizedItems) if (item.externalProductId !== null) item.medicationName = activeProducts.get(item.externalProductId);
  }
  const linkedServiceIds = [...new Set(normalizedItems.map((item) => item.serviceId).filter(Boolean))];
  if (normalizedItems.some((item) => item.serviceId && (!uuidPattern.test(item.serviceId) || item.externalProductId !== null))) {
    return reply.code(400).send({ error: "A service item cannot also be a Billing medicine." });
  }
  if (linkedServiceIds.length) {
    const placeholders = linkedServiceIds.map(() => "?").join(",");
    const [services] = await pool.execute(
      `SELECT id, name, price FROM clinic_services WHERE branch_id = ? AND is_active = TRUE AND id IN (${placeholders})`,
      [branchId, ...linkedServiceIds],
    );
    const activeServices = new Map(services.map((service) => [service.id, service]));
    if (linkedServiceIds.some((id) => !activeServices.has(id))) return reply.code(409).send({ error: "A selected service is no longer active. Refresh the service list and select it again." });
    for (const item of normalizedItems) if (item.serviceId) {
      const service = activeServices.get(item.serviceId);
      item.medicationName = service.name;
      item.servicePrice = Number(service.price);
      item.dose = "1 service";
      item.frequency = "once";
      item.durationDays = 1;
      item.quantity = 1;
    }
  }
  if (normalizedItems.filter((item) => item.serviceId === null && item.servicePrice !== null).length > 1) return reply.code(400).send({ error: "Only one custom treatment/service charge may be added per prescription." });
  if (normalizedItems.length > 0 && !requiresPos) {
    return reply.code(400).send({ error: "A visit with prescribed medicines must be sent to POS for billing confirmation." });
  }
  if (followUpDate && !isCalendarDate(followUpDate)) {
    return reply.code(400).send({ error: "Follow-up date must be a valid calendar date." });
  }

  const visitId = String(request.params.visitId);
  const connection = await pool.getConnection();
  const consultationId = randomUUID();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      "SELECT id, status, version FROM clinic_visits WHERE id = ? AND branch_id = ? FOR UPDATE",
      [visitId, branchId],
    );
    const visit = rows[0];
    if (!visit) {
      await connection.rollback();
      return reply.code(404).send({ error: "Visit was not found at this branch." });
    }
    if (visit.status !== "WAITING_DOCTOR") {
      const [existing] = await connection.execute("SELECT id FROM clinic_consultations WHERE visit_id = ? AND branch_id = ?", [visitId, branchId]);
      if (existing[0]) {
        await connection.commit();
        return reply.code(200).send({ consultationId: existing[0].id, visitId, status: visit.status, idempotent: true });
      }
      await connection.rollback();
      return reply.code(409).send({ error: "Visit is not waiting for a doctor." });
    }

    const status = requiresPos ? "AWAITING_POS" : "COMPLETED";
    const completedAt = requiresPos ? null : new Date().toISOString();
    const nextVersion = Number(visit.version) + 1;
    await connection.execute(
      `INSERT INTO clinic_consultations
       (id, visit_id, branch_id, visit_reason, past_conditions, current_medications, previous_hospitalizations, allergies,
        history, examination, diagnosis, treatment_plan, follow_up_date, prescription_notes, vital_notes,
        is_free_consultation, requires_pos_confirmation, medical_for_work, referral)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [consultationId, visitId, branchId, clinicalFields.visitReason, clinicalFields.pastConditions, clinicalFields.currentMedications,
        clinicalFields.previousHospitalizations, clinicalFields.allergies, clinicalFields.history, clinicalFields.examination,
        clinicalFields.diagnosis, clinicalFields.treatmentPlan, followUpDate, clinicalFields.prescriptionNotes,
        clinicalFields.vitalNotes, isFreeConsultation, requiresPos,
        workDocument ? JSON.stringify(workDocument) : null, referralDocument ? JSON.stringify(referralDocument) : null],
    );
    if (hasVitals) {
      const temperatureC = (vitalValues.temperatureF - 32) * 5 / 9;
      const [existingVitals] = await connection.execute("SELECT id FROM clinic_vitals WHERE visit_id = ? AND branch_id = ? FOR UPDATE", [visitId, branchId]);
      const measurements = [vitalValues.heightCm, vitalValues.weightKg, vitalValues.bpSystolic, vitalValues.bpDiastolic,
        vitalValues.pulse, temperatureC.toFixed(1), vitalValues.spo2, vitalValues.respiratoryRate, vitalValues.bloodSugar, clinicalFields.vitalNotes];
      if (existingVitals[0]) {
        await connection.execute(
          `UPDATE clinic_vitals SET height_cm = ?, weight_kg = ?, bp_systolic = ?, bp_diastolic = ?, pulse = ?, temperature_c = ?,
           spo2 = ?, respiratory_rate = ?, blood_sugar = ?, notes = ? WHERE id = ? AND branch_id = ?`,
          [...measurements, existingVitals[0].id, branchId],
        );
      } else {
        await connection.execute(
          `INSERT INTO clinic_vitals (id, visit_id, branch_id, height_cm, weight_kg, bp_systolic, bp_diastolic, pulse, temperature_c, spo2, respiratory_rate, blood_sugar, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [randomUUID(), visitId, branchId, ...measurements],
        );
      }
    }
    for (const item of normalizedItems) {
      await connection.execute(
        "INSERT INTO clinic_prescription_items (id, consultation_id, medication_name, dose, frequency, duration_days, quantity, instructions, service_price, external_product_id, service_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [randomUUID(), consultationId, item.medicationName, item.dose, item.frequency, item.durationDays, item.quantity, item.instructions || null, item.servicePrice, item.externalProductId, item.serviceId],
      );
    }
    await connection.execute(
      "UPDATE clinic_visits SET status = ?, completed_at = ?, version = ? WHERE id = ? AND branch_id = ?",
      [status, completedAt, nextVersion, visitId, branchId],
    );
    const event = { visitId, branchId, version: nextVersion, consultationId, status, requiresPosConfirmation: requiresPos, isFreeConsultation, consultation: { ...clinicalFields, followUpDate, prescriptionItems: normalizedItems, medicalForWork: workDocument, referral: referralDocument }, vitalsUpdated: hasVitals };
    await connection.execute(
      "INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload) VALUES (?, ?, 'clinic_visit', ?, ?, 'clinic.consultation-saved', ?)",
      [randomUUID(), branchId, visitId, nextVersion, JSON.stringify(event)],
    );
    const [linkedAppointments] = await connection.execute(
      "SELECT id, version FROM clinic_appointments WHERE visit_id = ? AND branch_id = ? AND status = 'ARRIVED' LIMIT 1 FOR UPDATE",
      [visitId, branchId],
    );
    if (linkedAppointments[0]) {
      const appointment = linkedAppointments[0];
      const appointmentVersion = Number(appointment.version) + 1;
      await connection.execute("UPDATE clinic_appointments SET status = 'COMPLETED', version = ? WHERE id = ? AND branch_id = ?", [appointmentVersion, appointment.id, branchId]);
      await connection.execute(
        `INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
         VALUES (?, ?, 'clinic_appointment', ?, ?, 'clinic.appointment-status-changed', ?)`,
        [randomUUID(), branchId, appointment.id, appointmentVersion, JSON.stringify({ appointmentId: appointment.id, branchId, status: "COMPLETED", version: appointmentVersion })],
      );
      await writeActivity(connection, request, "APPOINTMENT_COMPLETED", "appointment", appointment.id);
    }
    await writeActivity(connection, request, "CONSULTATION_SAVED", "visit", visitId);
    await connection.commit();
    return reply.code(201).send({ consultationId, visitId, status, version: nextVersion });
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error }, "Consultation save failed");
    return reply.code(500).send({ error: "Consultation could not be saved. Please retry." });
  } finally {
    connection.release();
  }
});

// POS reads this queue to create its own sale; no POS tables live in the Clinic schema.
app.get("/api/pos/handoffs", { preHandler: [requirePermission("billing.view")] }, async () => {
  const [handoffs] = await pool.execute(
    `SELECT v.id AS visitId, v.branch_id AS branchId, v.chart_number AS chartNumber,
      p.mrn, p.first_name AS firstName, p.last_name AS lastName, p.phone,
      p.assigned_doctor AS doctor, c.id AS consultationId, c.diagnosis,
      c.visit_reason AS visitReason, c.is_free_consultation AS isFreeConsultation,
      c.prescription_notes AS prescriptionNotes, c.created_at AS handedOffAt
     FROM clinic_visits v
     JOIN clinic_patients p ON p.id = v.patient_id AND p.branch_id = v.branch_id
     JOIN clinic_consultations c ON c.visit_id = v.id AND c.branch_id = v.branch_id
     WHERE v.branch_id = ? AND v.status = 'AWAITING_POS'
     ORDER BY c.created_at ASC LIMIT 200`,
    [branchId],
  );
  if (handoffs.length === 0) return [];
  const ids = handoffs.map((handoff) => handoff.consultationId);
  const placeholders = ids.map(() => "?").join(",");
  const [items] = await pool.execute(
    `SELECT consultation_id AS consultationId, external_product_id AS externalProductId, medication_name AS medicationName,
      dose, frequency, duration_days AS durationDays, quantity, instructions, service_price AS servicePrice,
      service_id AS serviceId
     FROM clinic_prescription_items WHERE consultation_id IN (${placeholders}) ORDER BY id`,
    ids,
  );
  const byConsultation = new Map();
  for (const item of items) {
    const collection = byConsultation.get(item.consultationId) ?? [];
    collection.push({ externalProductId: item.externalProductId, serviceId: item.serviceId, medicationName: item.medicationName, dose: item.dose, frequency: item.frequency, durationDays: item.durationDays, quantity: item.quantity, instructions: item.instructions, servicePrice: item.servicePrice });
    byConsultation.set(item.consultationId, collection);
  }
  return handoffs.map((handoff) => ({ ...handoff, isFreeConsultation: Boolean(handoff.isFreeConsultation), prescriptionItems: byConsultation.get(handoff.consultationId) ?? [] }));
});

// The POS service posts its committed sale ID here. Retries are safe for the same sale.
app.post("/api/visits/:visitId/pos-sale", { preHandler: [requirePosOrStaff] }, async (request, reply) => {
  const saleId = String(request.body?.saleId ?? request.body?.transactionId ?? "").trim();
  if (!saleId || saleId.length > 100) return reply.code(400).send({ error: "A POS sale ID of 1–100 characters is required." });
  const visitId = String(request.params.visitId);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      "SELECT id, status, version, pos_sale_id AS posSaleId FROM clinic_visits WHERE id = ? AND branch_id = ? FOR UPDATE",
      [visitId, branchId],
    );
    const visit = rows[0];
    if (!visit) {
      await connection.rollback();
      return reply.code(404).send({ error: "Visit was not found at this branch." });
    }
    if (visit.status === "COMPLETED" && visit.posSaleId === saleId) {
      await connection.commit();
      return reply.code(200).send({ visitId, saleId, status: "COMPLETED", idempotent: true });
    }
    if (visit.status !== "AWAITING_POS" || visit.posSaleId) {
      await connection.rollback();
      return reply.code(409).send({ error: "Visit is not awaiting a POS sale." });
    }
    const nextVersion = Number(visit.version) + 1;
    const completedAt = new Date().toISOString();
    await connection.execute(
      "UPDATE clinic_visits SET status = 'COMPLETED', pos_sale_id = ?, completed_at = ?, version = ? WHERE id = ? AND branch_id = ?",
      [saleId, completedAt, nextVersion, visitId, branchId],
    );
    const event = { visitId, branchId, version: nextVersion, saleId, status: "COMPLETED", completedAt, confirmedBy: request.posCallback ? "pos-service" : request.auth.id };
    await connection.execute(
      "INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload) VALUES (?, ?, 'clinic_visit', ?, ?, 'clinic.pos-sale-confirmed', ?)",
      [randomUUID(), branchId, visitId, nextVersion, JSON.stringify(event)],
    );
    await writeActivity(connection, request, "POS_SALE_CONFIRMED", "visit", visitId);
    await connection.commit();
    return reply.code(200).send({ visitId, saleId, status: "COMPLETED", version: nextVersion });
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error }, "POS sale confirmation failed");
    return reply.code(409).send({ error: "POS sale could not be linked. Check the sale ID and retry." });
  } finally {
    connection.release();
  }
});

app.get("/api/vitals", { preHandler: [requirePermission("vitals.view")] }, async (request, reply) => {
  const query = String(request.query?.q ?? "").trim().slice(0, 100).toLowerCase();
  const from = String(request.query?.from ?? "").trim();
  const to = String(request.query?.to ?? "").trim();
  if ((from && !isCalendarDate(from)) || (to && !isCalendarDate(to)) || (from && to && from > to)) {
    return reply.code(400).send({ error: "Choose a valid date range." });
  }
  const [rows] = await pool.execute(
    `SELECT vt.id AS vitalId, vt.created_at AS recordedAt, v.visit_date AS visitDate,
      v.id AS visitId, v.chart_number AS chartNumber, v.status,
      p.mrn, p.first_name AS firstName, p.last_name AS lastName, p.phone,
      p.assigned_doctor AS doctor, vt.height_cm AS heightCm, vt.weight_kg AS weightKg,
      vt.bp_systolic AS bpSystolic, vt.bp_diastolic AS bpDiastolic, vt.pulse,
      vt.temperature_c AS temperatureC, vt.spo2, vt.respiratory_rate AS respiratoryRate,
      vt.blood_sugar AS bloodSugar
     FROM clinic_vitals vt
     JOIN clinic_visits v ON v.id = vt.visit_id AND v.branch_id = vt.branch_id
     JOIN clinic_patients p ON p.id = v.patient_id AND p.branch_id = v.branch_id
     WHERE vt.branch_id = ? AND (? = '' OR v.visit_date >= ?) AND (? = '' OR v.visit_date <= ?)
       AND (? = '' OR LOCATE(?, LOWER(CONCAT_WS(' ', p.mrn, p.first_name, p.last_name, p.phone, v.chart_number))) > 0)
     ORDER BY v.visit_date DESC, vt.created_at DESC LIMIT 200`,
    [branchId, from, from, to, to, query, query],
  );
  return rows;
});

app.get("/api/reports/activity", { preHandler: [requireRoles("admin")] }, async (request, reply) => {
  const query = String(request.query?.q ?? "").trim().slice(0, 100).toLowerCase();
  const from = String(request.query?.from ?? "").trim();
  const to = String(request.query?.to ?? "").trim();
  const timezone = await getBranchTimezone();
  const today = todayInTimezone(timezone);
  if ((from && !isCalendarDate(from)) || (to && !isCalendarDate(to)) || (from && to && from > to) || from > today || to > today) {
    return reply.code(400).send({ error: "Choose a valid branch-local date range that is not in the future." });
  }
  const fromUtc = from ? branchLocalMidnightUtc(from, timezone) : null;
  const toUtc = to ? branchLocalMidnightUtc(nextCalendarDate(to), timezone) : null;
  const [rows] = await pool.execute(
    `SELECT id AS activityId, actor_name AS actorName, actor_role AS actorRole, action,
      entity_type AS entityType, entity_id AS entityId, occurred_at AS occurredAt
     FROM clinic_activity_log
     WHERE branch_id = ? AND (? IS NULL OR occurred_at >= ?) AND (? IS NULL OR occurred_at < ?)
       AND (? = '' OR LOCATE(?, LOWER(CONCAT_WS(' ', actor_name, actor_role, action, entity_type, entity_id))) > 0)
     ORDER BY occurred_at DESC, id DESC LIMIT 200`,
    [branchId, fromUtc, fromUtc, toUtc, toUtc, query, query],
  );
  return rows;
});

app.get("/api/reports/patients", { preHandler: [requirePermission("reports.patients")] }, async (request, reply) => {
  const query = String(request.query?.q ?? "").trim().slice(0, 100).toLowerCase();
  const from = String(request.query?.from ?? "").trim();
  const to = String(request.query?.to ?? "").trim();
  const today = todayInTimezone(await getBranchTimezone());
  if ((from && !isCalendarDate(from)) || (to && !isCalendarDate(to)) || (from && to && from > to) || from > today || to > today) {
    return reply.code(400).send({ error: "Choose a valid branch-local date range that is not in the future." });
  }
  const [rows] = await pool.execute(
    `SELECT p.id AS patientId, p.mrn, p.first_name AS firstName, p.last_name AS lastName, p.phone,
      p.assigned_doctor AS doctor,
      (SELECT COUNT(*) FROM clinic_visits all_visits WHERE all_visits.patient_id = p.id AND all_visits.branch_id = p.branch_id) AS visitCount,
      (SELECT MAX(all_visits.visit_date) FROM clinic_visits all_visits WHERE all_visits.patient_id = p.id AND all_visits.branch_id = p.branch_id) AS lastVisitDate
     FROM clinic_patients p
     WHERE p.branch_id = ? AND (? = '' OR LOCATE(?, LOWER(CONCAT_WS(' ', p.mrn, p.first_name, p.last_name, p.phone))) > 0)
       AND ((? = '' AND ? = '') OR EXISTS (
         SELECT 1 FROM clinic_visits filtered_visits WHERE filtered_visits.patient_id = p.id AND filtered_visits.branch_id = p.branch_id
           AND (? = '' OR filtered_visits.visit_date >= ?) AND (? = '' OR filtered_visits.visit_date <= ?)
       ))
     ORDER BY lastVisitDate DESC, p.updated_at DESC LIMIT 200`,
    [branchId, query, query, from, to, from, from, to, to],
  );
  return rows;
});

app.get("/api/reports/lab-registrations", { preHandler: [requirePermission("reports.labRegistrations")] }, async (request, reply) => {
  const query = String(request.query?.q ?? "").trim().slice(0, 100).toLowerCase();
  const from = String(request.query?.from ?? "").trim();
  const to = String(request.query?.to ?? "").trim();
  const laboratoryId = String(request.query?.laboratoryId ?? "").trim();
  const timezone = await getBranchTimezone();
  const today = todayInTimezone(timezone);
  if ((from && !isCalendarDate(from)) || (to && !isCalendarDate(to)) || (from && to && from > to) || from > today || to > today) {
    return reply.code(400).send({ error: "Choose a valid branch-local registration date range that is not in the future." });
  }
  if (laboratoryId && !uuidPattern.test(laboratoryId)) return reply.code(400).send({ error: "Laboratory selection is invalid." });
  const fromUtc = from ? branchLocalMidnightUtc(from, timezone) : null;
  const toUtc = to ? branchLocalMidnightUtc(nextCalendarDate(to), timezone) : null;
  const [rows] = await pool.execute(
    `SELECT r.id AS labRegistrationId, r.patient_id AS patientId, r.full_name AS fullName,
       r.identity_number AS identityNumber, r.phone, r.age, r.address, r.test_name AS testName,
       r.registered_at AS registeredAt, r.laboratory_id AS laboratoryId, l.name AS laboratoryName,
       COALESCE(u.full_name, '—') AS registeredBy
     FROM clinic_lab_registrations r
     JOIN clinic_laboratories l ON l.id = r.laboratory_id AND l.branch_id = r.branch_id
     LEFT JOIN clinic_users u ON u.id = r.registered_by_id AND u.branch_id = r.branch_id
     WHERE r.branch_id = ? AND (? IS NULL OR r.registered_at >= ?) AND (? IS NULL OR r.registered_at < ?)
       AND (? = '' OR r.laboratory_id = ?)
       AND (? = '' OR LOCATE(?, LOWER(CONCAT_WS(' ', r.full_name, r.identity_number, r.phone, r.test_name, r.address, l.name, u.full_name))) > 0)
     ORDER BY r.registered_at DESC LIMIT 500`,
    [branchId, fromUtc, fromUtc, toUtc, toUtc, laboratoryId, laboratoryId, query, query],
  );
  return rows;
});

app.get("/api/reports/consultations", { preHandler: [requirePermission("reports.consultations")] }, async (request, reply) => {
  const query = String(request.query?.q ?? "").trim().slice(0, 100).toLowerCase();
  const from = String(request.query?.from ?? "").trim();
  const to = String(request.query?.to ?? "").trim();
  const today = todayInTimezone(await getBranchTimezone());
  if ((from && !isCalendarDate(from)) || (to && !isCalendarDate(to)) || (from && to && from > to) || from > today || to > today) {
    return reply.code(400).send({ error: "Choose a valid branch-local date range that is not in the future." });
  }
  const [rows] = await pool.execute(
    `SELECT c.id AS consultationId, p.mrn, p.first_name AS firstName, p.last_name AS lastName,
      v.chart_number AS chartNumber, v.visit_date AS visitDate, v.status, p.assigned_doctor AS doctor,
      c.diagnosis, c.follow_up_date AS followUpDate, c.is_free_consultation AS isFreeConsultation
     FROM clinic_consultations c
     JOIN clinic_visits v ON v.id = c.visit_id AND v.branch_id = c.branch_id
     JOIN clinic_patients p ON p.id = v.patient_id AND p.branch_id = v.branch_id
     WHERE c.branch_id = ? AND (? = '' OR v.visit_date >= ?) AND (? = '' OR v.visit_date <= ?)
       AND (? = '' OR LOCATE(?, LOWER(CONCAT_WS(' ', p.mrn, p.first_name, p.last_name, v.chart_number, p.assigned_doctor, c.diagnosis))) > 0)
     ORDER BY v.visit_date DESC, c.created_at DESC LIMIT 200`,
    [branchId, from, from, to, to, query, query],
  );
  return rows;
});

app.get("/api/consultations", { preHandler: [requirePermission("consultations.view")] }, async (request, reply) => {
  const query = String(request.query?.q ?? "").trim().slice(0, 100).toLowerCase();
  const from = String(request.query?.from ?? "").trim();
  const to = String(request.query?.to ?? "").trim();
  const today = todayInTimezone(await getBranchTimezone());
  if ((from && !isCalendarDate(from)) || (to && !isCalendarDate(to)) || (from && to && from > to) || from > today || to > today) {
    return reply.code(400).send({ error: "Choose a valid branch-local consultation date range that is not in the future." });
  }
  const [rows] = await pool.execute(
    `SELECT c.id AS consultationId, v.id AS visitId, p.id AS patientId,
       p.first_name AS firstName, p.last_name AS lastName, p.mrn, v.chart_number AS chartNumber,
       v.visit_date AS visitDate, v.status, p.assigned_doctor AS doctor, c.diagnosis,
       c.follow_up_date AS followUpDate, c.is_free_consultation AS isFreeConsultation,
       c.requires_pos_confirmation AS requiresPosConfirmation, c.created_at AS createdAt
     FROM clinic_consultations c
     JOIN clinic_visits v ON v.id = c.visit_id AND v.branch_id = c.branch_id
     JOIN clinic_patients p ON p.id = v.patient_id AND p.branch_id = v.branch_id
     WHERE c.branch_id = ? AND (? = '' OR v.visit_date >= ?) AND (? = '' OR v.visit_date <= ?)
       AND (? = '' OR LOCATE(?, LOWER(CONCAT_WS(' ', p.first_name, p.last_name, p.mrn, v.chart_number, p.assigned_doctor, c.diagnosis))) > 0)
     ORDER BY v.visit_date DESC, c.created_at DESC LIMIT 200`,
    [branchId, from, from, to, to, query, query],
  );
  return rows;
});

app.get("/api/patients", { preHandler: [requireAnyPermission("patients.view", "appointments.manage")] }, async (request, reply) => {
  const query = String(request.query?.q ?? "").trim().slice(0, 100).toLowerCase();
  const from = String(request.query?.from ?? "").trim();
  const to = String(request.query?.to ?? "").trim();
  const timezone = await getBranchTimezone();
  const today = todayInTimezone(timezone);
  if ((from && !isCalendarDate(from)) || (to && !isCalendarDate(to)) || (from && to && from > to) || from > today || to > today) {
    return reply.code(400).send({ error: "Choose a valid registration date range in this branch time zone, not in the future." });
  }
  const fromUtc = from ? branchLocalMidnightUtc(from, timezone) : null;
  const toUtc = to ? branchLocalMidnightUtc(nextCalendarDate(to), timezone) : null;
  const [rows] = await pool.execute(
    `SELECT p.id, p.mrn, p.first_name AS firstName, p.last_name AS lastName, p.phone, p.address,
      p.assigned_doctor AS doctor, p.identity_type AS identityType, p.identity_number AS identityNumber,
      p.date_of_birth AS dateOfBirth, p.gender, p.version, p.created_at AS createdAt,
      (SELECT COUNT(*) FROM clinic_visits v WHERE v.patient_id = p.id AND v.branch_id = p.branch_id) AS visitCount,
      (SELECT MAX(v.visit_date) FROM clinic_visits v WHERE v.patient_id = p.id AND v.branch_id = p.branch_id) AS lastVisitAt
     FROM clinic_patients p
     WHERE p.branch_id = ?
       AND (? IS NULL OR p.created_at >= ?) AND (? IS NULL OR p.created_at < ?)
       AND (? = '' OR LOCATE(?, LOWER(CONCAT_WS(' ', p.mrn, p.first_name, p.last_name, p.phone, p.identity_number))) > 0)
     ORDER BY p.updated_at DESC LIMIT 200`,
    [branchId, fromUtc, fromUtc, toUtc, toUtc, query, query],
  );
  return rows;
});

app.get("/api/patients/:patientId/chart", { preHandler: [requirePermission("patients.view")] }, async (request, reply) => {
  const [patients] = await pool.execute(
    `SELECT id, branch_id AS branchId, mrn, first_name AS firstName, last_name AS lastName,
      phone, address, assigned_doctor AS doctor, identity_type AS identityType, identity_number AS identityNumber,
      date_of_birth AS dateOfBirth, gender, version, created_at AS createdAt
     FROM clinic_patients WHERE id = ? AND branch_id = ? LIMIT 1`,
    [request.params.patientId, branchId],
  );
  if (!patients[0]) return reply.code(404).send({ error: "Patient was not found at this branch." });
  const [visits] = await pool.execute(
    `SELECT v.id AS visitId, v.chart_number AS chartNumber, v.queue_token AS queueToken,
      v.status, v.visit_date AS visitDate, v.created_at AS createdAt, v.completed_at AS completedAt,
      vt.height_cm AS heightCm, vt.weight_kg AS weightKg, vt.bp_systolic AS bpSystolic,
      vt.bp_diastolic AS bpDiastolic, vt.pulse, vt.temperature_c AS temperatureC,
      vt.spo2, vt.respiratory_rate AS respiratoryRate, vt.blood_sugar AS bloodSugar, vt.notes AS vitalNotes,
      c.id AS consultationId, c.visit_reason AS visitReason, c.past_conditions AS pastConditions,
      c.current_medications AS currentMedications, c.previous_hospitalizations AS previousHospitalizations,
      c.allergies, c.history, c.examination, c.diagnosis, c.treatment_plan AS treatmentPlan,
      c.follow_up_date AS followUpDate, c.prescription_notes AS prescriptionNotes,
      c.is_free_consultation AS isFreeConsultation, c.medical_for_work AS medicalForWork, c.referral
     FROM clinic_visits v
     LEFT JOIN clinic_vitals vt ON vt.visit_id = v.id AND vt.branch_id = v.branch_id
     LEFT JOIN clinic_consultations c ON c.visit_id = v.id AND c.branch_id = v.branch_id
     WHERE v.patient_id = ? AND v.branch_id = ? ORDER BY v.visit_date DESC, v.created_at DESC LIMIT 100`,
    [request.params.patientId, branchId],
  );
  const consultationIds = visits.map((visit) => visit.consultationId).filter(Boolean);
  let prescriptions = [];
  if (consultationIds.length) {
    const placeholders = consultationIds.map(() => "?").join(",");
    const [items] = await pool.execute(
      `SELECT consultation_id AS consultationId, external_product_id AS externalProductId, medication_name AS medicationName, dose,
        frequency, duration_days AS durationDays, quantity, instructions, service_price AS servicePrice
       FROM clinic_prescription_items WHERE consultation_id IN (${placeholders}) ORDER BY id`,
      consultationIds,
    );
    prescriptions = items;
  }
  const prescriptionMap = new Map();
  for (const item of prescriptions) {
    const list = prescriptionMap.get(item.consultationId) ?? [];
    list.push(item); prescriptionMap.set(item.consultationId, list);
  }
  return { patient: patients[0], visits: visits.map((visit) => ({ ...visit, prescriptionItems: prescriptionMap.get(visit.consultationId) ?? [] })) };
});

app.post("/api/patients/:patientId/check-in", { preHandler: [requirePermission("visits.checkin")] }, async (request, reply) => {
  const timezone = await getBranchTimezone();
  const today = todayInTimezone(timezone);
  const visitDate = String(request.body?.visitDate ?? today).trim();
  const skipVitals = request.body?.skipVitals === true;
  const appointmentId = String(request.body?.appointmentId ?? "").trim();
  if (appointmentId && !uuidPattern.test(appointmentId)) return reply.code(400).send({ error: "Appointment ID is invalid." });
  if (!isCalendarDate(visitDate) || visitDate > today) {
    return reply.code(400).send({ error: "Visit date must be a valid branch-local date that is not in the future." });
  }
  const connection = await pool.getConnection();
  const visitId = randomUUID();
  const chartSuffix = randomUUID().split("-")[0].toUpperCase();
  const chartNumber = `CH-${chartSuffix}`;
  const queueToken = `V-${chartSuffix.slice(0, 6)}`;
  const doctorToken = skipVitals ? `D-${randomUUID().split("-")[0].slice(0, 6).toUpperCase()}` : null;
  const status = skipVitals ? "WAITING_DOCTOR" : "WAITING_VITALS";
  const eventId = randomUUID();
  try {
    await connection.beginTransaction();
    const [patients] = await connection.execute(
      `SELECT id, branch_id AS branchId, mrn, first_name AS firstName, last_name AS lastName,
        phone, address, assigned_doctor AS doctor, version
       FROM clinic_patients WHERE id = ? AND branch_id = ? FOR UPDATE`,
      [request.params.patientId, branchId],
    );
    const patient = patients[0];
    if (!patient) {
      await connection.rollback();
      return reply.code(404).send({ error: "Patient was not found at this branch." });
    }
    let appointment = null;
    if (appointmentId) {
      const [appointments] = await connection.execute(
        "SELECT id, status, start_at AS startAt, version FROM clinic_appointments WHERE id = ? AND branch_id = ? AND patient_id = ? LIMIT 1 FOR UPDATE",
        [appointmentId, branchId, patient.id],
      );
      appointment = appointments[0];
      if (!appointment || !["BOOKED", "CONFIRMED"].includes(appointment.status) || calendarDateInTimezone(new Date(appointment.startAt), timezone) !== visitDate) {
        await connection.rollback();
        return reply.code(409).send({ error: "This appointment is no longer available for check-in on the selected date." });
      }
    }
    const [activeVisits] = await connection.execute(
      `SELECT chart_number AS chartNumber, status FROM clinic_visits
       WHERE patient_id = ? AND branch_id = ? AND status IN ('WAITING_VITALS', 'WAITING_DOCTOR', 'AWAITING_POS')
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [patient.id, branchId],
    );
    if (activeVisits[0]) {
      await connection.rollback();
      return reply.code(409).send({ error: `This patient already has an active visit (${activeVisits[0].chartNumber}, ${activeVisits[0].status.replaceAll('_', ' ').toLowerCase()}).` });
    }
    await connection.execute(
      `INSERT INTO clinic_visits (id, branch_id, patient_id, status, chart_number, queue_token, doctor_token, visit_date, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [visitId, branchId, patient.id, status, chartNumber, queueToken, doctorToken, visitDate],
    );
    const visit = { id: visitId, patientId: patient.id, branchId, chartNumber, queueToken, doctorToken, visitDate, status };
    const eventPayload = { type: "clinic.visit-opened", branchId, patient, visit };
    await connection.execute(
      `INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
       VALUES (?, ?, 'clinic_visit', ?, 1, 'clinic.visit-opened', ?)`,
      [eventId, branchId, visitId, JSON.stringify(eventPayload)],
    );
    if (appointment) {
      const appointmentVersion = Number(appointment.version) + 1;
      await connection.execute("UPDATE clinic_appointments SET status = 'ARRIVED', visit_id = ?, version = ? WHERE id = ? AND branch_id = ?", [visitId, appointmentVersion, appointment.id, branchId]);
      await connection.execute(
        `INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload)
         VALUES (?, ?, 'clinic_appointment', ?, ?, 'clinic.appointment-status-changed', ?)`,
        [randomUUID(), branchId, appointment.id, appointmentVersion, JSON.stringify({ appointmentId: appointment.id, branchId, visitId, status: "ARRIVED", version: appointmentVersion })],
      );
      await writeActivity(connection, request, "APPOINTMENT_ARRIVED", "appointment", appointment.id);
    }
    await writeActivity(connection, request, "VISIT_CHECKED_IN", "visit", visitId);
    await connection.commit();
    return reply.code(201).send({ ...visit, patient, eventId });
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error, patientId: request.params.patientId }, "Existing-patient check-in failed");
    return reply.code(409).send({ error: "Patient could not be checked in. Reload the patient chart and try again." });
  } finally {
    connection.release();
  }
});

app.patch("/api/patients/:patientId", { preHandler: [requirePermission("patients.manage")] }, async (request, reply) => {
  const body = request.body ?? {};
  const firstName = String(body.firstName ?? "").trim().replace(/\s+/g, " ");
  const lastName = String(body.lastName ?? "").trim().replace(/\s+/g, " ");
  const phone = String(body.phone ?? "").replace(/[\s()-]/g, "");
  const address = String(body.address ?? "").trim();
  const doctorId = String(body.doctorId ?? "").trim();
  const identity = validatePatientIdentity(body, todayInTimezone(await getBranchTimezone()));
  const expectedVersion = Number(body.expectedVersion);
  if (!identity.error && (!firstName || firstName.length > 100 || !lastName || lastName.length > 100 || !address || address.length > 500 || !uuidPattern.test(doctorId) || !/^0[1-9]\d{8}$/.test(phone) || !Number.isInteger(expectedVersion) || expectedVersion < 1)) {
    return reply.code(400).send({ error: "Enter valid patient details and the current record version." });
  }
  if (identity.error) return reply.code(400).send({ error: identity.error });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      "SELECT id, branch_id, mrn, first_name AS firstName, last_name AS lastName, phone, address, assigned_doctor AS doctor, identity_type AS identityType, identity_number AS identityNumber, date_of_birth AS dateOfBirth, gender, version FROM clinic_patients WHERE id = ? AND branch_id = ? FOR UPDATE",
      [request.params.patientId, branchId],
    );
    const patient = rows[0];
    if (!patient) { await connection.rollback(); return reply.code(404).send({ error: "Patient was not found at this branch." }); }
    if (Number(patient.version) !== expectedVersion) {
      await connection.rollback();
      return reply.code(409).send({ error: "This patient record changed. Reload it before saving your update." });
    }
    const [clinicians] = await connection.execute(
      "SELECT full_name AS fullName FROM clinic_users WHERE id = ? AND branch_id = ? AND active = TRUE AND role IN ('doctor', 'admin') LIMIT 1 FOR UPDATE",
      [doctorId, branchId],
    );
    if (!clinicians[0]) { await connection.rollback(); return reply.code(409).send({ error: "Select an active doctor or administrator at this branch." }); }
    const doctor = clinicians[0].fullName;
    const [duplicates] = await connection.execute(
      "SELECT id, mrn FROM clinic_patients WHERE branch_id = ? AND id <> ? AND ((first_name = ? AND last_name = ? AND phone = ?) OR (identity_type = ? AND identity_number = ?)) LIMIT 1",
      [branchId, patient.id, firstName, lastName, phone, identity.identityType, identity.identityNumber],
    );
    if (duplicates[0]) { await connection.rollback(); return reply.code(409).send({ error: `These details match another patient (${duplicates[0].mrn}). Review the patient list before saving.` }); }
    const nextVersion = Number(patient.version) + 1;
    const after = { ...patient, firstName, lastName, phone, address, doctor, ...identity, version: nextVersion };
    await connection.execute(
      "UPDATE clinic_patients SET first_name = ?, last_name = ?, phone = ?, address = ?, assigned_doctor = ?, identity_type = ?, identity_number = ?, date_of_birth = ?, gender = ?, version = ? WHERE id = ? AND branch_id = ?",
      [firstName, lastName, phone, address, doctor, identity.identityType, identity.identityNumber, identity.dateOfBirth, identity.gender, nextVersion, patient.id, branchId],
    );
    await connection.execute(
      "INSERT INTO clinic_patient_changes (id, patient_id, branch_id, actor_id, action, before_record, after_record) VALUES (?, ?, ?, ?, 'UPDATED', ?, ?)",
      [randomUUID(), patient.id, branchId, request.auth.id, JSON.stringify(patient), JSON.stringify(after)],
    );
    await connection.execute(
      "INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload) VALUES (?, ?, 'clinic_patient', ?, ?, 'clinic.patient-updated', ?)",
      [randomUUID(), branchId, patient.id, nextVersion, JSON.stringify({ branchId, patient: { id: after.id, branchId, mrn: after.mrn, firstName, lastName, phone, address, doctor, version: nextVersion } })],
    );
    await writeActivity(connection, request, "PATIENT_PROFILE_UPDATED", "patient", patient.id);
    await connection.commit();
    return { patient: after };
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error }, "Patient update failed");
    return reply.code(500).send({ error: "Patient details could not be saved." });
  } finally { connection.release(); }
});

app.post("/api/patients", { preHandler: [requirePermission("patients.manage")] }, async (request, reply) => {
  const body = request.body ?? {};
  const firstName = String(body.firstName ?? "").trim().replace(/\s+/g, " ");
  const lastName = String(body.lastName ?? "").trim().replace(/\s+/g, " ");
  const phone = String(body.phone ?? "").replace(/[\s()-]/g, "");
  const address = String(body.address ?? "").trim();
  const doctorId = String(body.doctorId ?? "").trim();

  if (!firstName || firstName.length > 100 || !lastName || lastName.length > 100 || !address || address.length > 500 || !uuidPattern.test(doctorId)) {
    return reply.code(400).send({ error: "Enter a first name, last name, address, and select an active doctor." });
  }
  if (!/^0[1-9]\d{8}$/.test(phone)) return reply.code(400).send({ error: "Enter a valid Sri Lankan phone number in 0XXXXXXXXX format." });
  const timezone = await getBranchTimezone();
  const today = todayInTimezone(timezone);
  const identity = validatePatientIdentity(body, today);
  if (identity.error) return reply.code(400).send({ error: identity.error });
  const visitDate = String(body.visitDate ?? today).trim();
  if (!isCalendarDate(visitDate) || visitDate > today) {
    return reply.code(400).send({ error: "Visit date must be today or an earlier calendar date in this branch time zone." });
  }

  const connection = await pool.getConnection();
  const patientId = randomUUID();
  const visitId = randomUUID();
  const eventId = randomUUID();
  const suffix = randomUUID().split("-")[0].toUpperCase();
  const mrn = `MRN-${suffix}`;
  const chartNumber = `CH-${suffix}`;
  const queueToken = `V-${suffix.slice(0, 6)}`;
  const visit = { id: visitId, patientId, branchId, chartNumber, queueToken, visitDate, status: "WAITING_VITALS" };

  try {
    await connection.beginTransaction();
    const [doctorRows] = await connection.execute(
      "SELECT full_name AS fullName FROM clinic_users WHERE id = ? AND branch_id = ? AND active = TRUE AND role IN ('doctor', 'admin') LIMIT 1 FOR UPDATE",
      [doctorId, branchId],
    );
    if (!doctorRows[0]) {
      await connection.rollback();
      return reply.code(409).send({ error: "The selected doctor is no longer active. Refresh the list and choose an active doctor." });
    }
    const doctor = doctorRows[0].fullName;
    const patient = { id: patientId, branchId, mrn, firstName, lastName, phone, address, doctor, ...identity };
    async function patientAlreadyActive(existingPatientId, existingMrn) {
      const [activeVisits] = await connection.execute(
        `SELECT chart_number AS chartNumber, status FROM clinic_visits
         WHERE branch_id = ? AND patient_id = ? AND status IN ('WAITING_VITALS', 'WAITING_DOCTOR', 'AWAITING_POS')
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [branchId, existingPatientId],
      );
      if (activeVisits[0]) {
        return `Patient ${existingMrn} already has an active visit (${activeVisits[0].chartNumber}, ${activeVisits[0].status.replaceAll('_', ' ').toLowerCase()}). No duplicate visit was created; open Active chart to continue that visit.`;
      }
      return `Possible duplicate patient found (${existingMrn}). No new record was created. Search Patients and verify the existing record before registering.`;
    }
    const [identityMatches] = await connection.execute(
      "SELECT id, mrn FROM clinic_patients WHERE branch_id = ? AND identity_type = ? AND identity_number = ? LIMIT 1 FOR UPDATE",
      [branchId, identity.identityType, identity.identityNumber],
    );
    if (identityMatches[0]) {
      const message = await patientAlreadyActive(identityMatches[0].id, identityMatches[0].mrn);
      await connection.rollback();
      return reply.code(409).send({ error: message });
    }
    const [duplicates] = await connection.execute(
      "SELECT id, mrn FROM clinic_patients WHERE branch_id = ? AND first_name = ? AND last_name = ? AND phone = ? LIMIT 1 FOR UPDATE",
      [branchId, firstName, lastName, phone],
    );
    if (duplicates[0]) {
      const message = await patientAlreadyActive(duplicates[0].id, duplicates[0].mrn);
      await connection.rollback();
      return reply.code(409).send({ error: message });
    }
    await connection.execute(
      "INSERT INTO clinic_patients (id, branch_id, mrn, first_name, last_name, phone, address, assigned_doctor, identity_type, identity_number, date_of_birth, gender) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [patientId, branchId, mrn, firstName, lastName, phone, address, doctor, identity.identityType, identity.identityNumber, identity.dateOfBirth, identity.gender],
    );
    await connection.execute(
      "INSERT INTO clinic_visits (id, branch_id, patient_id, status, chart_number, queue_token, visit_date, version) VALUES (?, ?, ?, 'WAITING_VITALS', ?, ?, ?, 1)",
      [visitId, branchId, patientId, chartNumber, queueToken, visitDate],
    );
    const syncedPatient = { id: patient.id, branchId, mrn, firstName, lastName, phone, address, doctor };
    const payload = { type: "clinic.patient-registered", branchId, patient: syncedPatient, visit };
    await connection.execute(
      "INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload) VALUES (?, ?, 'clinic_visit', ?, 1, 'clinic.patient-registered', ?)",
      [eventId, branchId, visitId, JSON.stringify(payload)],
    );
    const patientEvent = { type: "clinic.patient-registered", branchId, patient: { ...syncedPatient, version: 1 } };
    await connection.execute(
      "INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload) VALUES (?, ?, 'clinic_patient', ?, 1, 'clinic.patient-registered', ?)",
      [randomUUID(), branchId, patientId, JSON.stringify(patientEvent)],
    );
    await writeActivity(connection, request, "PATIENT_REGISTERED", "patient", patientId);
    await writeActivity(connection, request, "VISIT_REGISTERED", "visit", visitId);
    await connection.commit();
    return reply.code(201).send({ ...patient, ...visit, eventId });
  } catch (error) {
    await connection.rollback();
    request.log.error({ err: error }, "Patient registration failed");
    return reply.code(409).send({ error: "Registration could not be saved. Check for an existing record and try again." });
  } finally {
    connection.release();
  }
});

const address = process.env.CLINICOS_SERVER_HOST ?? "127.0.0.1";
const port = Number(process.env.CLINICOS_SERVER_PORT ?? 3001);
if (process.env.CLINICOS_SERVE_WEB === "true") {
  const webRoot = resolve(fileURLToPath(new URL("../branch-web/dist/", import.meta.url)));
  const contentTypes = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".ico": "image/x-icon",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
  };
  const serveWeb = async (request, reply) => {
    const pathname = new URL(request.raw.url, "http://branch.local").pathname;
    if (pathname.startsWith("/api/")) return reply.code(404).send({ error: "Not found" });
    let relativePath;
    try {
      relativePath = decodeURIComponent(pathname).replace(/^\/+/, "");
    } catch {
      return reply.code(400).send({ error: "Invalid path" });
    }
    const candidate = resolve(webRoot, relativePath || "index.html");
    const relativeCandidate = relative(webRoot, candidate);
    if (relativeCandidate === ".." || relativeCandidate.startsWith(`..${sep}`) || isAbsolute(relativeCandidate)) {
      return reply.code(400).send({ error: "Invalid path" });
    }
    try {
      const body = await readFile(candidate);
      return reply.type(contentTypes[extname(candidate)] ?? "application/octet-stream").send(body);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "EISDIR") throw error;
      return reply.type("text/html; charset=utf-8").send(await readFile(resolve(webRoot, "index.html")));
    }
  };
  app.get("/", serveWeb);
  app.get("/*", serveWeb);
}
const remoteSyncTimer = setInterval(() => {
  void dispatchOutboxBatch().catch((error) => app.log.error({ err: error }, "Remote sync worker failed"));
}, 10_000);
remoteSyncTimer.unref();
app.addHook("onClose", async () => {
  clearInterval(remoteSyncTimer);
  if (branchDiscoverySocket) {
    try { branchDiscoverySocket.close(); } catch {}
    branchDiscoverySocket = null;
  }
  await pool.end();
});
await app.listen({ host: address, port });
startBranchDiscovery();
export { app };
