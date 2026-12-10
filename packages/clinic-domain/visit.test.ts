import assert from "node:assert/strict";
import test from "node:test";
import {
  completeVitals,
  confirmPosSale,
  finishConsultation,
  VisitTransitionError,
  type Visit,
} from "./visit.ts";

const initial: Visit = {
  id: "visit-1",
  branchId: "branch-1",
  patientId: "patient-1",
  status: "WAITING_VITALS",
  posSaleId: null,
  completedAt: null,
};

test("billable consultation remains open until POS confirms a sale", () => {
  const afterVitals = completeVitals(initial);
  const afterConsultation = finishConsultation(afterVitals, true, "2026-12-10T10:00:00Z");
  assert.equal(afterConsultation.status, "AWAITING_POS");
  assert.equal(afterConsultation.completedAt, null);

  const completed = confirmPosSale(afterConsultation, "sale-1", "2026-12-10T10:05:00Z");
  assert.equal(completed.status, "COMPLETED");
  assert.equal(completed.posSaleId, "sale-1");
  assert.equal(confirmPosSale(completed, "sale-1", "2026-12-10T10:10:00Z"), completed);
  assert.throws(() => confirmPosSale(completed, "sale-2", "2026-12-10T10:10:00Z"), VisitTransitionError);
});

test("no-POS consultation can complete without inventing a sale", () => {
  const completed = finishConsultation(completeVitals(initial), false, "2026-12-10T10:00:00Z");
  assert.equal(completed.status, "COMPLETED");
  assert.equal(completed.posSaleId, null);
  assert.throws(() => confirmPosSale(completed, "sale-1", "2026-12-10T10:05:00Z"), VisitTransitionError);
});

test("wrong-stage actions cannot skip clinical steps", () => {
  assert.throws(() => finishConsultation(initial, true, "2026-12-10T10:00:00Z"), VisitTransitionError);
  assert.throws(() => confirmPosSale(initial, "sale-1", "2026-12-10T10:00:00Z"), VisitTransitionError);
  assert.throws(() => completeVitals(completeVitals(initial)), VisitTransitionError);
});
