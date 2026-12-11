import Fastify from "fastify";
import mysql from "mysql2/promise";
import { createHash, timingSafeEqual } from "node:crypto";

const mysqlUrl = process.env.CLINICOS_REMOTE_MYSQL_URL;
const adminToken = String(process.env.CLINICOS_REMOTE_ADMIN_TOKEN ?? "").trim();
if (!mysqlUrl) throw new Error("Set CLINICOS_REMOTE_MYSQL_URL for the remote ClinicOS receiver.");
if (adminToken.length < 32) throw new Error("Set CLINICOS_REMOTE_ADMIN_TOKEN to a secret of at least 32 characters.");

const pool = mysql.createPool(mysqlUrl);
const app = Fastify({ logger: true, bodyLimit: 1024 * 1024 });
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
const requireRemoteAdmin = async (request, reply) => {
  if (!safeEqualToken(bearer(request), adminToken)) return reply.code(401).send({ error: "Remote administrator authentication is required." });
};

app.get("/api/health", async () => ({ ok: true, mode: "remote-receiver" }));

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

app.get("/api/remote/events", { preHandler: [requireRemoteAdmin] }, async (request, reply) => {
  const branchId = String(request.query?.branchId ?? "").trim();
  const limit = Number(request.query?.limit ?? 50);
  if (branchId && !uuidPattern.test(branchId)) return reply.code(400).send({ error: "Branch ID is invalid." });
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return reply.code(400).send({ error: "Limit must be from 1 to 200." });
  const [rows] = await pool.execute(
    `SELECT event_id AS eventId, branch_id AS branchId, aggregate_type AS aggregateType,
       aggregate_id AS aggregateId, aggregate_version AS aggregateVersion, event_type AS eventType,
       occurred_at AS occurredAt, received_at AS receivedAt, payload
     FROM remote_clinic_events WHERE (? = '' OR branch_id = ?)
     ORDER BY received_at DESC, event_id DESC LIMIT ?`,
    [branchId, branchId, limit],
  );
  return rows;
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
    await connection.execute(
      `INSERT INTO remote_clinic_events
       (branch_id, event_id, aggregate_type, aggregate_id, aggregate_version, event_type, occurred_at, payload, payload_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [branchId, eventId, aggregateType, aggregateId, aggregateVersion, eventType, occurredAt, JSON.stringify(event.payload), payloadHash],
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
