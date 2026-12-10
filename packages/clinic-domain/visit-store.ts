import { randomUUID } from "node:crypto";
import type { Pool, RowDataPacket } from "mysql2/promise";
import {
  completeVitals,
  confirmPosSale,
  finishConsultation,
  VisitTransitionError,
  type Visit,
} from "./visit.ts";

type StoredVisit = RowDataPacket & Visit & { version: number };
export type VisitCommand =
  | { kind: "complete-vitals" }
  | { kind: "finish-consultation"; requiresPosConfirmation: boolean }
  | { kind: "confirm-pos-sale"; saleId: string };

/** One row lock serializes competing commands for a visit; state and outbox commit together. */
export async function applyVisitCommand(
  pool: Pool,
  branchId: string,
  visitId: string,
  command: VisitCommand,
): Promise<Visit> {
  if (!branchId || !visitId) throw new VisitTransitionError("Branch and visit are required.");
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query<StoredVisit[]>(
      "SELECT id, branch_id AS branchId, patient_id AS patientId, status, pos_sale_id AS posSaleId, completed_at AS completedAt, version FROM clinic_visits WHERE id = ? AND branch_id = ? FOR UPDATE",
      [visitId, branchId],
    );
    const current = rows[0];
    if (!current) throw new VisitTransitionError("Visit not found in this branch.");

    const now = new Date().toISOString();
    const next = command.kind === "complete-vitals"
      ? completeVitals(current)
      : command.kind === "finish-consultation"
        ? finishConsultation(current, command.requiresPosConfirmation, now)
        : confirmPosSale(current, command.saleId, now);

    if (next === current) {
      await connection.commit();
      return current;
    }

    const nextVersion = Number(current.version) + 1;
    await connection.execute(
      "UPDATE clinic_visits SET status = ?, pos_sale_id = ?, completed_at = ?, version = ? WHERE id = ? AND branch_id = ?",
      [next.status, next.posSaleId, next.completedAt, nextVersion, visitId, branchId],
    );
    const event = {
      visitId,
      branchId,
      version: nextVersion,
      status: next.status,
      posSaleId: next.posSaleId,
      completedAt: next.completedAt,
    };
    await connection.execute(
      "INSERT INTO clinic_outbox (event_id, branch_id, aggregate_type, aggregate_id, aggregate_version, event_type, payload) VALUES (?, ?, 'clinic_visit', ?, ?, 'clinic.visit.changed', ?)",
      [randomUUID(), branchId, visitId, nextVersion, JSON.stringify(event)],
    );
    await connection.commit();
    return next;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
