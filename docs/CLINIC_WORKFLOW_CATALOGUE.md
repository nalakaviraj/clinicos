# Clinic workflow and validation catalogue — milestone C1

**Status:** source-verified first pass, 10 December 2026. **Scope:** registration → reception queue → vitals → consultation → POS handoff. This records current behavior from the existing Atlantic Clinic code. Proposed clinicOS rules are called out separately. Staff review and form/API tests remain required before C1 is approved.

**Evidence location:** sibling Atlantic workspace, `apps/web/src/app/(app)/reception/page.tsx`, `vitals/page.tsx`, `consultations/page.tsx`; the as-is integration map is `docs/clinicOS/ATLANTIC_AS_IS_BUSINESS_AND_INTEGRATION_MAP.md`. Source line numbers below refer to that workspace and may move.

## Workflow at a glance

| Step | Actor / permission | Input and current checks | Committed records / status | Next action and failure behavior |
| --- | --- | --- | --- | --- |
| Find or register | Reception; `RECEPTION_VIEW`; acting location required | Name, phone, address; optional ID/DOB and clinical profile. Existing patient by ID; possible phone/clergy duplicate requires confirmation. Assigned doctor must be active and consultation-capable. | New/updated `Patient`; walk-in `Visit`; chart number; Vitals or Doctor queue token; local visit outbox capture. | Active visit in same branch blocks another. ID uniqueness is checked again by database. |
| Queue an existing patient | Reception; `RECEPTION_VIEW` | Patient and branch must be valid; optional skip Vitals/free check-in/follow-up choice. | New `Visit` and token; normally `WAITING_VITALS`, or `WAITING_DOCTOR` when Vitals skipped. | Existing blocking visit prevents duplicate check-in. Older downstream visits may be auto-completed first; this needs review. |
| Record Vitals | Vitals staff; `VITALS_VIEW`; acting location | Visit ID and seven core measurements required. Visit must belong to branch and be waiting for Vitals/Doctor; editing limited by status. | `Vital` upsert; when waiting for Vitals, Vitals token closes and Doctor token opens; visit becomes `WAITING_DOCTOR`. | Missing core measurement or wrong state/branch raises an error. |
| Save consultation | Doctor; `CONSULTATIONS_VIEW`; acting location | Visit must be in branch and `WAITING_DOCTOR` for create. Optional history/exam/diagnosis/plan, vital update, prescription, follow-up and documents. Each structured prescription item needs frequency; medicine ID must resolve to active medicine; at most one custom dressing charge. | Patient history, Vital if supplied, Consultation, Prescription/items and documents; local Billing handoff event and clinical outbox capture. | Current code also marks visit `COMPLETED` immediately, before POS confirms. This is a defect against target workflow. |
| Complete financial handoff | POS cashier and Clinic callback | Handoff has visit/patient/branch identity plus item/charge data; POS final sale must be confirmed. | POS owns sale/payment/stock; Clinic records linked outcome and then closes billable visit. | Target rule; existing callback does not persist POS transaction ID and lacks a proven durable retry. |

## Registration rules — current code

| Field or decision | Rule found | Evidence |
| --- | --- | --- |
| Name, phone, address | First and last name, phone and address required. Names and phone normalized. Sri Lankan phone validator used. | Reception `createWalkIn`, lines ~380–460 |
| ID | Optional. NIC uses NIC parser and derives DOB. Other ID formats are validated; without an ID, the system generates `NOID-...` and MRN. | Reception lines ~465–520 |
| DOB | Optional except where ID type requires it; senior ID requires age at least 60. | Reception ID/DOB validation and `src/lib/patientId.ts` |
| Doctor assignment | Clinic patient requires an assigned doctor. Selected doctor must be active and hold consultation permission. | Reception lines ~450–470 |
| Duplicate identity | Exact ID match may update the existing patient. Conflicting ID is rejected; phone/clergy match prompts possible duplicate confirmation. Same-branch active visit blocks another. | Reception lines ~520–650; `createReceptionVisit` ~160–245 |
| Reception date | Optional date accepted on the normal path only if valid and not future in Colombo time; beta mode ignores it. | Reception lines ~424–444 |
| Queue choice | Normal registration starts in Vitals; skip Vitals starts in Doctor. Free check-in has a marker and admin notification. | Reception `createWalkIn` and `createReceptionVisit` |
| Atomicity | Patient update/create, visit and queue token are created inside one Prisma transaction; local visit capture is called in that transaction. | Reception lines ~594–650 and ~160–245 |

## Vitals rules — current code

| Field or decision | Rule found | Evidence |
| --- | --- | --- |
| Required measurements | Height, weight, temperature (F), pulse, SpO2, systolic and diastolic BP must be present and nonzero. | Vitals `recordVitals`, lines ~125–174 |
| Optional measurements | Respiratory rate, blood sugar, chief complaint and notes. BMI is calculated; temperature converted to Celsius for storage. | Vitals lines ~130–215 |
| State | New Vital allowed in `WAITING_VITALS` or `WAITING_DOCTOR`; edits depend on `isVitalsEditableStatus`, which includes completed visits. | Vitals lines ~175–205; status helper near top |
| Branch | Visit query includes acting `locationId`. | Vitals lines ~175–195 |
| Handoff to Doctor | Saving from `WAITING_VITALS` closes active queue tokens, stamps completion/entry times and issues a Doctor token. | Vitals lines ~235 onward |

## Consultation rules — current code

| Field or decision | Rule found | Evidence |
| --- | --- | --- |
| Actor and visit | Consultation permission and acting location required. Create requires `WAITING_DOCTOR`; edits use a separate allowed-status helper. | Consultation `saveConsultation`, lines ~255–390 |
| Clinical inputs | Reason, conditions, medications, hospitalizations, allergies, history, exam, diagnosis, plan; optional vital updates, follow-up date, medical-for-work document and referral. | Consultation lines ~260–310 |
| Prescription | Active medicine lookup; custom medicine and treatment options can be created; frequency required per structured item; custom dressing has a required service price and only one such item. | Consultation lines ~396–530 |
| Financial choice | Consultation may be marked free; charge and prescribed services/items determine Billing payload. | Consultation lines ~396 and ~830–880; `src/lib/billingSync.ts` |
| Current completion | Visit is set to `COMPLETED` with Billing/Pharmacy completion timestamps during consultation save. Local mode queues Billing delivery; nonlocal mode calls Billing after save and logs failure. | Consultation lines ~839–880 |

## Proposed clinicOS acceptance decisions

These are **target rules to implement**, not statements about current code:

1. A billable consultation moves to `AWAITING_POS`, records its handoff ID and remains visibly pending until POS confirms the final sale. Store the POS sale ID and completion time once. A repeated confirmation must not complete it twice.
2. A free or no-charge visit has an explicit completion path that does not invent a POS sale. Decide whether prescribed items still require pharmacy/dispensing confirmation.
3. An unreachable POS must not erase the clinical save. The handoff stays durable with an observable pending/error state and a safe retry.
4. Registration and visit creation remain atomic. Two simultaneous check-ins for one patient at one branch produce one active visit, with a clear response to the other operator.
5. Remote sync records origin branch, event identity and version. Retries and duplicate delivery never create another patient, visit or consultation.

## Sample acceptance cases for the first implementation

| Case | Expected result |
| --- | --- |
| New patient, valid phone, no ID | Generated MRN/placeholder ID; one patient, one visit, one Vitals token. |
| Existing ID or phone match | Exact identity reuses the patient under reviewed rules; possible duplicate requires staff decision; no silent merge. |
| Two check-ins at once | One active visit; the other receives a conflict/active-visit message. |
| Wrong-branch Vitals submission | Rejected without changing a record or queue. |
| Missing BP value | Rejected with a field-specific error; existing Vital remains unchanged. |
| Doctor saves prescription while POS is unreachable | Consultation remains saved; visit awaits POS; handoff retries without duplicating it. |
| POS finalizes the sale twice or repeats callback | One linked sale outcome and one visit completion. |
| Internet lost then restored | Local work continues; remote receives each committed clinical change once and reports any blocked conflict. |

## Staff review still needed

- Confirm which registration fields are truly mandatory by branch and whether the current phone and ID formats fit all patients.
- Decide who may override a possible duplicate and how a temporary emergency identity is reconciled.
- Decide whether Vitals may be edited after consultation or completion, and whether corrections need an audit reason.
- Confirm when a free consultation, prescription-only visit, skipped Doctor visit and abandoned POS queue should close.
- Confirm which clinical documents, attachments and appointments must synchronize in the first release.

Milestone C1 is **in progress**. The next pass should inspect rendered forms and APIs with sample data, add exact field limits and transitions, and obtain staff approval of the proposed rules.
