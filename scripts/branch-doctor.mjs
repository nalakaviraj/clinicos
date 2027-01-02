import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import mysql from "mysql2/promise";

const requiredTables = [
  "clinic_visits", "clinic_outbox", "clinic_patients", "clinic_vitals", "clinic_consultations",
  "clinic_prescription_items", "clinic_branch_settings", "clinic_users", "clinic_sessions",
  "clinic_patient_changes", "clinic_medicines", "clinic_medicine_sync_state", "clinic_role_permissions",
  "clinic_activity_log", "clinic_appointments", "clinic_appointment_reminders", "clinic_laboratories",
  "clinic_lab_registrations", "clinic_services",
];
const requiredColumns = {
  clinic_visits: ["visit_date", "status", "version"],
  clinic_outbox: ["aggregate_version", "delivery_status", "locked_until", "next_attempt_at", "last_error"],
  clinic_patients: ["version", "identity_type", "identity_number", "date_of_birth", "gender"],
  clinic_prescription_items: ["external_product_id", "service_price", "service_id"],
  clinic_appointments: ["start_at", "end_at", "status", "version"],
  clinic_medicine_sync_state: ["last_synced_at", "medication_count", "last_status", "last_error"],
};
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function checkBranchSetup({ branchId, mysqlUrl, adminEmail, adminPassword, remoteUrl, remoteToken, nodeVersion = process.versions.node }, emit = () => {}) {
  let healthy = true;
  const ok = (message) => emit(`OK  ${message}`);
  const warn = (message) => emit(`NOTE ${message}`);
  const fail = (message) => { emit(`FIX ${message}`); healthy = false; };
  const [nodeMajor, nodeMinor] = String(nodeVersion).split(".").map(Number);
  if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 10)) fail("Node.js 22.10 or newer is required for the branch server.");
  else ok(`Node.js ${nodeVersion}`);

  const id = String(branchId ?? "").trim();
  const url = String(mysqlUrl ?? "").trim();
  if (!uuidPattern.test(id)) fail("Set CLINICOS_BRANCH_ID to the branch UUID from branch setup.");
  else ok("Branch ID is present and valid.");
  if (!url || !/^mysql:\/\//i.test(url)) fail("Set CLINICOS_MYSQL_URL to the branch MySQL connection URL.");

  if (uuidPattern.test(id) && /^mysql:\/\//i.test(url)) {
    let connection;
    try {
      connection = await mysql.createConnection({ uri: url, connectTimeout: 5000, timezone: "Z" });
      await connection.query("SELECT 1");
      ok("MySQL connection works.");

      const [tableRows] = await connection.query("SHOW TABLES");
      const presentTables = new Set(tableRows.map((row) => Object.values(row)[0]));
      const missingTables = requiredTables.filter((table) => !presentTables.has(table));
      if (missingTables.length) fail(`Clinic schema is incomplete. Apply the missing branch migrations; tables not found: ${missingTables.join(", ")}.`);
      else ok(`Clinic schema is present (${requiredTables.length} required tables).`);

      if (missingTables.length === 0) {
        const missingColumns = [];
        for (const [table, required] of Object.entries(requiredColumns)) {
          const [columns] = await connection.query(`SHOW COLUMNS FROM \`${table}\``);
          const present = new Set(columns.map((column) => column.Field));
          for (const column of required) if (!present.has(column)) missingColumns.push(`${table}.${column}`);
        }
        if (missingColumns.length) fail(`Clinic schema migrations are incomplete. Required columns not found: ${missingColumns.join(", ")}.`);
        else ok("Required columns from the latest Clinic migrations are present.");
      }

      if (presentTables.has("clinic_users")) {
        const [users] = await connection.execute(
          "SELECT COUNT(*) AS activeAdmins FROM clinic_users WHERE branch_id = ? AND role = 'admin' AND active = TRUE",
          [id],
        );
        if (Number(users[0]?.activeAdmins ?? 0) > 0) ok("An active branch administrator exists.");
        else if (String(adminEmail ?? "").trim() && String(adminPassword ?? "").length >= 12) ok("First administrator credentials are configured for server bootstrap.");
        else fail("No active branch administrator exists. Set initial administrator credentials before the first server start.");
      }

      if (presentTables.has("clinic_branch_settings")) {
        const [settings] = await connection.execute("SELECT branch_name AS branchName FROM clinic_branch_settings WHERE branch_id = ? LIMIT 1", [id]);
        if (settings.length) ok("Branch settings exist for this branch ID.");
        else warn("No saved branch settings exist yet; the server will use its configured branch name and timezone until an admin saves Settings.");
      }
    } catch {
      fail("Could not connect to MySQL or inspect the Clinic schema. Check the database service, database name, and credentials; values are not printed here.");
    } finally {
      if (connection) await connection.end().catch(() => {});
    }
  }

  if (!remoteUrl || !remoteToken) warn("Remote oversight is not configured. The branch can still run locally; cloud delivery will wait for configuration.");
  emit(healthy ? "\nBranch preflight passed." : "\nBranch preflight found setup items to fix.");
  return { healthy };
}

const runningAsCli = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (runningAsCli) {
  const result = await checkBranchSetup({
    branchId: process.env.CLINICOS_BRANCH_ID,
    mysqlUrl: process.env.CLINICOS_MYSQL_URL,
    adminEmail: process.env.CLINICOS_ADMIN_EMAIL,
    adminPassword: process.env.CLINICOS_ADMIN_PASSWORD,
    remoteUrl: process.env.CLINICOS_REMOTE_SYNC_URL,
    remoteToken: process.env.CLINICOS_REMOTE_SYNC_TOKEN,
  }, (message) => console.log(message));
  process.exitCode = result.healthy ? 0 : 1;
}
