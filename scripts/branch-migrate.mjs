import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import mysql from "mysql2/promise";

const migrationFiles = [
  "001_clinic_visit_outbox.sql", "002_clinic_patients.sql", "003_clinic_vitals.sql",
  "004_clinic_consultations.sql", "005_clinic_auth.sql", "006_clinic_branch_settings.sql",
  "007_clinic_patient_history.sql", "008_clinic_visit_date.sql", "009_consultation_assessment_fields.sql",
  "010_medicine_catalog_sync.sql", "011_outbox_delivery_retry.sql", "014_clinic_patient_identity.sql",
  "015_clinic_activity_log.sql", "016_clinic_role_permissions.sql", "017_clinic_appointments.sql",
  "019_clinic_laboratories.sql", "020_clinic_lab_registrations.sql", "022_clinic_services.sql",
];
const coreTables = [
  "clinic_visits", "clinic_outbox", "clinic_patients", "clinic_vitals", "clinic_consultations",
  "clinic_prescription_items", "clinic_branch_settings", "clinic_users", "clinic_sessions",
  "clinic_patient_changes", "clinic_medicines", "clinic_medicine_sync_state", "clinic_role_permissions",
  "clinic_activity_log", "clinic_appointments", "clinic_appointment_reminders", "clinic_laboratories",
  "clinic_lab_registrations", "clinic_services",
];
const coreColumns = {
  clinic_visits: ["visit_date", "status", "version"],
  clinic_outbox: ["aggregate_version", "delivery_status", "locked_until", "next_attempt_at", "last_error"],
  clinic_patients: ["version", "identity_type", "identity_number", "date_of_birth", "gender"],
  clinic_prescription_items: ["external_product_id", "service_price", "service_id"],
  clinic_appointments: ["start_at", "end_at", "status", "version"],
  clinic_medicine_sync_state: ["last_synced_at", "medication_count", "last_status", "last_error"],
};
const table = "clinic_schema_migrations";
const migrationsDirectory = fileURLToPath(new URL("../db/", import.meta.url));

async function listTables(connection) {
  const [rows] = await connection.query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'");
  return rows.map((row) => String(Object.values(row)[0]));
}

async function hasCompleteClinicSchema(connection, tables) {
  if (!coreTables.every((name) => tables.includes(name))) return false;
  for (const [name, required] of Object.entries(coreColumns)) {
    const [rows] = await connection.query(`SHOW COLUMNS FROM \`${name}\``);
    const present = new Set(rows.map((row) => row.Field));
    if (!required.every((column) => present.has(column))) return false;
  }
  return true;
}

export async function migrateBranchDatabase(mysqlUrl, onProgress = () => {}) {
  const url = String(mysqlUrl ?? "").trim();
  if (!/^mysql:\/\//i.test(url)) throw new Error("Set CLINICOS_MYSQL_URL to an existing, empty branch MySQL database before running migrations.");
  const migrations = await Promise.all(migrationFiles.map(async (name) => {
    const source = await readFile(join(migrationsDirectory, name), "utf8");
    return { id: name.replace(/\.sql$/, ""), source, checksum: createHash("sha256").update(source).digest("hex") };
  }));
  const connection = await mysql.createConnection({ uri: url, multipleStatements: true, connectTimeout: 5000, timezone: "Z" });

  try {
    await connection.query("SELECT 1");
    const tables = await listTables(connection);
    const existingTracker = tables.includes(table);
    const appTables = tables.filter((name) => name !== table);
    const [trackedMigrations] = existingTracker
      ? await connection.query(`SELECT migration_id FROM ${table} LIMIT 1`)
      : [[]];
    const adoptExistingSchema = trackedMigrations.length === 0 && appTables.length > 0;
    if (adoptExistingSchema && !(await hasCompleteClinicSchema(connection, appTables))) {
      throw new Error("This database already contains Clinic tables but the current schema is incomplete. Review the database before applying migrations; no migration tracking table or SQL migration was added.");
    }

    await connection.query(`CREATE TABLE IF NOT EXISTS ${table} (
      migration_id VARCHAR(80) PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      status ENUM('RUNNING', 'APPLIED', 'FAILED') NOT NULL,
      started_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      applied_at TIMESTAMP(3) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    if (adoptExistingSchema) {
      for (const migration of migrations) {
        await connection.execute(
          `INSERT INTO ${table} (migration_id, checksum, status, applied_at) VALUES (?, ?, 'APPLIED', CURRENT_TIMESTAMP(3))`,
          [migration.id, migration.checksum],
        );
      }
      onProgress(`Existing complete Clinic schema recorded; ${migrations.length} branch migrations were marked applied without changing Clinic data.`);
      return { count: migrations.length, adoptedExistingSchema: true };
    }

    for (const migration of migrations) {
      const [rows] = await connection.execute(`SELECT checksum, status FROM ${table} WHERE migration_id = ? LIMIT 1`, [migration.id]);
      if (rows[0]?.status === "APPLIED") {
        if (rows[0].checksum !== migration.checksum) throw new Error(`Applied migration ${migration.id} differs from its recorded checksum. Add a new migration instead of editing an applied one.`);
        continue;
      }
      if (rows[0]) throw new Error(`Migration ${migration.id} is recorded as ${rows[0].status}. Review that migration manually before continuing; it will not be rerun automatically.`);

      await connection.execute(`INSERT INTO ${table} (migration_id, checksum, status) VALUES (?, ?, 'RUNNING')`, [migration.id, migration.checksum]);
      try {
        await connection.query(migration.source);
        await connection.execute(`UPDATE ${table} SET status = 'APPLIED', applied_at = CURRENT_TIMESTAMP(3) WHERE migration_id = ?`, [migration.id]);
        onProgress(`Applied ${migration.id}.`);
      } catch (error) {
        await connection.execute(`UPDATE ${table} SET status = 'FAILED' WHERE migration_id = ?`, [migration.id]).catch(() => {});
        throw new Error(`Migration ${migration.id} failed. Review the database before retrying; it was not rerun. (${error instanceof Error ? error.message : "database error"})`);
      }
    }
    onProgress(`Branch schema is current (${migrations.length} migrations).`);
    return { count: migrations.length, adoptedExistingSchema: false };
  } finally {
    await connection.end().catch(() => {});
  }
}

const runningAsCli = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (runningAsCli) {
  try {
    await migrateBranchDatabase(process.env.CLINICOS_MYSQL_URL, (message) => console.log(message));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Branch migrations could not be applied.");
    process.exitCode = 1;
  }
}
