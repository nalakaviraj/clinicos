import Fastify from "fastify";
import cors from "@fastify/cors";
import mysql from "mysql2/promise";
import { randomUUID } from "node:crypto";

const branchId = process.env.CLINICOS_BRANCH_ID;
const mysqlUrl = process.env.CLINICOS_MYSQL_URL;
if (!branchId || !mysqlUrl) {
  throw new Error("Set CLINICOS_BRANCH_ID and CLINICOS_MYSQL_URL for the development branch server.");
}

const pool = mysql.createPool(mysqlUrl);
const app = Fastify({ logger: true, bodyLimit: 32 * 1024 });
await app.register(cors, {
  origin: (origin, callback) => callback(null, !origin || origin === "null" || /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)),
});

app.get("/api/health", async () => ({ ok: true, branchId, mode: "development" }));

app.get("/api/visits", async () => {
  const [rows] = await pool.execute(
    `SELECT v.id AS visitId, v.patient_id AS patientId, p.mrn, p.first_name AS firstName,
      p.last_name AS lastName, p.phone, p.assigned_doctor AS doctor, v.chart_number AS chartNumber,
      v.queue_token AS queueToken, v.doctor_token AS doctorToken, v.status, v.created_at AS createdAt
     FROM clinic_visits v JOIN clinic_patients p ON p.id = v.patient_id
     WHERE v.branch_id = ? AND p.branch_id = ? ORDER BY v.created_at DESC LIMIT 200`,
    [branchId, branchId],
  );
  return rows;
});

app.post("/api/visits/:visitId/vitals", async (request, reply) => {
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

app.post("/api/patients", async (request, reply) => {
  const body = request.body ?? {};
  const firstName = String(body.firstName ?? "").trim().replace(/\s+/g, " ");
  const lastName = String(body.lastName ?? "").trim().replace(/\s+/g, " ");
  const phone = String(body.phone ?? "").replace(/[\s()-]/g, "");
  const address = String(body.address ?? "").trim();
  const doctor = String(body.doctor ?? "").trim();

  if (!firstName || firstName.length > 100 || !lastName || lastName.length > 100 || !address || address.length > 500 || !doctor || doctor.length > 160) {
    return reply.code(400).send({ error: "Enter a first name, last name, address and assigned doctor within the allowed lengths." });
  }
  if (!/^0[1-9]\d{8}$/.test(phone)) return reply.code(400).send({ error: "Enter a valid Sri Lankan phone number in 0XXXXXXXXX format." });

  const connection = await pool.getConnection();
  const patientId = randomUUID();
  const visitId = randomUUID();
  const eventId = randomUUID();
  const suffix = randomUUID().split("-")[0].toUpperCase();
  const mrn = `MRN-${suffix}`;
  const chartNumber = `CH-${suffix}`;
  const queueToken = `V-${suffix.slice(0, 6)}`;
  const patient = { id: patientId, branchId, mrn, firstName, lastName, phone, address, doctor };
  const visit = { id: visitId, patientId, branchId, chartNumber, queueToken, status: "WAITING_VITALS" };

  try {
    await connection.beginTransaction();
    await connection.execute(
      "INSERT INTO clinic_patients (id, branch_id, mrn, first_name, last_name, phone, address, assigned_doctor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [patientId, branchId, mrn, firstName, lastName, phone, address, doctor],
    );
    await connection.execute(
      "INSERT INTO clinic_visits (id, branch_id, patient_id, status, chart_number, queue_token, version) VALUES (?, ?, ?, 'WAITING_VITALS', ?, ?, 1)",
      [visitId, branchId, patientId, chartNumber, queueToken],
    );
    const payload = { type: "clinic.patient-registered", branchId, patient, visit };
    await connection.execute(
      "INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload) VALUES (?, ?, 'clinic_visit', ?, 1, 'clinic.patient-registered', ?)",
      [eventId, branchId, visitId, JSON.stringify(payload)],
    );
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
await app.listen({ host: address, port });
app.addHook("onClose", async () => pool.end());
