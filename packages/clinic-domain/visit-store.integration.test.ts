import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import mysql from "mysql2/promise";
import { applyVisitCommand } from "./visit-store.ts";

test("visit and outbox commit atomically; repeated POS callback is idempotent", {
  skip: !process.env.CLINICOS_TEST_MYSQL_URL,
}, async () => {
  const pool = mysql.createPool(process.env.CLINICOS_TEST_MYSQL_URL!);
  try {
    const migration = readFileSync(new URL("../../db/001_clinic_visit_outbox.sql", import.meta.url), "utf8");
    for (const statement of migration.split(";").map((part) => part.trim()).filter(Boolean)) {
      await pool.query(statement);
    }
    await pool.execute(
      "INSERT INTO clinic_visits (id, branch_id, patient_id, status) VALUES (?, ?, ?, 'WAITING_VITALS')",
      ["visit-1", "branch-1", "patient-1"],
    );

    await applyVisitCommand(pool, "branch-1", "visit-1", { kind: "complete-vitals" });
    const pending = await applyVisitCommand(pool, "branch-1", "visit-1", {
      kind: "finish-consultation", requiresPosConfirmation: true,
    });
    assert.equal(pending.status, "AWAITING_POS");

    const [first, repeated] = await Promise.all([
      applyVisitCommand(pool, "branch-1", "visit-1", { kind: "confirm-pos-sale", saleId: "sale-1" }),
      applyVisitCommand(pool, "branch-1", "visit-1", { kind: "confirm-pos-sale", saleId: "sale-1" }),
    ]);
    assert.equal(first.posSaleId, "sale-1");
    assert.equal(repeated.posSaleId, "sale-1");
    await assert.rejects(
      applyVisitCommand(pool, "branch-2", "visit-1", { kind: "confirm-pos-sale", saleId: "sale-1" }),
      /Visit not found/,
    );
    await assert.rejects(
      applyVisitCommand(pool, "branch-1", "visit-1", { kind: "confirm-pos-sale", saleId: "sale-2" }),
      /not awaiting a POS sale/,
    );

    const [visits] = await pool.query<mysql.RowDataPacket[]>("SELECT status, pos_sale_id, version FROM clinic_visits WHERE id = 'visit-1'");
    const [events] = await pool.query<mysql.RowDataPacket[]>("SELECT aggregate_version, delivery_status FROM clinic_outbox ORDER BY aggregate_version");
    assert.equal(visits[0].status, "COMPLETED");
    assert.equal(visits[0].version, 3);
    assert.deepEqual(events.map((event) => event.aggregate_version), [1, 2, 3]);
    assert.ok(events.every((event) => event.delivery_status === "PENDING"));
  } finally {
    await pool.end();
  }
});
