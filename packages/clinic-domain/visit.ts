export type VisitStatus =
  | "WAITING_VITALS"
  | "WAITING_DOCTOR"
  | "AWAITING_POS"
  | "COMPLETED";

export type Visit = Readonly<{
  id: string;
  branchId: string;
  patientId: string;
  status: VisitStatus;
  posSaleId: string | null;
  completedAt: string | null;
}>;

export class VisitTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VisitTransitionError";
  }
}

/** Pure transition rules. Persistence, authorization and outbox writes belong to the application layer. */
export function completeVitals(visit: Visit): Visit {
  if (visit.status !== "WAITING_VITALS") {
    throw new VisitTransitionError("Visit is not waiting for vitals.");
  }
  return { ...visit, status: "WAITING_DOCTOR" };
}

export function finishConsultation(
  visit: Visit,
  requiresPosConfirmation: boolean,
  completedAt: string,
): Visit {
  if (visit.status !== "WAITING_DOCTOR") {
    throw new VisitTransitionError("Visit is not waiting for a consultation.");
  }
  return requiresPosConfirmation
    ? { ...visit, status: "AWAITING_POS" }
    : { ...visit, status: "COMPLETED", completedAt };
}

export function confirmPosSale(
  visit: Visit,
  saleId: string,
  completedAt: string,
): Visit {
  const id = saleId.trim();
  if (!id) throw new VisitTransitionError("POS sale ID is required.");

  if (visit.status === "COMPLETED" && visit.posSaleId === id) return visit;
  if (visit.status !== "AWAITING_POS") {
    throw new VisitTransitionError("Visit is not awaiting a POS sale.");
  }
  if (visit.posSaleId && visit.posSaleId !== id) {
    throw new VisitTransitionError("A different POS sale is already linked.");
  }
  return { ...visit, status: "COMPLETED", posSaleId: id, completedAt };
}
