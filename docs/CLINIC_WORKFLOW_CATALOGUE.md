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

## ClinicOS implementation: patient identity

| Action | Actor | Validation and saved fields | Remote handling |
| --- | --- | --- | --- |
| Register without an ID | Reception; receptionist/admin | Generate a branch-local `NOID-...` identity and retain the MRN. | Generated ID is not included in cloud sync. |
| Register with NIC | Reception; receptionist/admin | Normalize spaces/hyphens and uppercase. Accept only source-validated old (`9 digits + V/X`) and new (12-digit) NIC formats with a real birth-day code; derive birth date and gender from the ID. | ID, birth date and gender stay on the branch. |
| Register with Clergy, Senior or Other ID | Reception; receptionist/admin | Normalize uppercase; accept 4–32 characters matching letters, digits, slash or hyphen. Senior ID requires a valid DOB and age of at least 60. All DOBs must be real and not in the future. | ID and DOB stay on the branch. |
| Assign doctor | Reception; receptionist/admin | Choose an active branch account with doctor or admin role. The server verifies that account again inside the patient-registration transaction. | Store the selected staff member's branch name; free-text or inactive assignments are rejected. |
| Change assigned clinician | Reception; receptionist/admin | Patient profile editor selects an active branch doctor/admin by account ID. The API rechecks the account inside the update transaction; free-text and inactive accounts are rejected. | Save the clinician's current branch name with the patient profile and audit/outbox records. |
| Dashboard date filter | Branch staff | Dashboard date defaults to the branch-local current date; future dates cannot be selected. Summary counts and visit rows are queried from the branch server by selected date, so older dates do not depend on the latest 200 loaded records. | Filter the branch's visits by clinical date. Location is the signed-in branch for this first slice. The visit table displays the latest 200 rows for a selected date and labels that cap when exceeded. |
| Prevent duplicate identity | Branch database | A unique branch/type/ID key is the final backstop. A matching ID returns the existing MRN and asks staff to find the patient instead of silently merging or creating another record. | Patient identity keys are not sent in event payloads. |
| Prevent duplicate registration during an active visit | Reception API; transaction lock | Before creating the patient/visit pair, check matched ID or name/phone records for a visit in `WAITING_VITALS`, `WAITING_DOCTOR`, or `AWAITING_POS`. | Return the existing chart number and status; create no extra patient or visit. |
| Check in an existing patient | Reception; receptionist/admin | Select a patient from the branch patient search. The check-in dialog defaults to the branch-local current date and permits a previous date, but not a future date. Revalidate patient branch and lock it, then reject if any visit remains in `WAITING_VITALS`, `WAITING_DOCTOR`, or `AWAITING_POS`. Reception chooses the normal Vitals route or explicitly skips Vitals. | Normal check-in creates one `WAITING_VITALS` visit and Vitals token; skip creates one `WAITING_DOCTOR` visit and Doctor token. Both save a version-1 `clinic.visit-opened` outbox event in the same transaction. | Duplicate active check-in returns its existing chart/status. A failed save creates no visit. Remote sync updates the visit and refreshes the patient projection without creating another patient. A reason for skipping Vitals remains a clinical policy decision. |

Existing source behavior was checked in `docs/clinicOS/ATLANTIC_AS_IS_BUSINESS_AND_INTEGRATION_MAP.md` and `apps/web/src/lib/patientId.ts`; see migration `db/014_clinic_patient_identity.sql`.

## ClinicOS implementation: personal account settings

| Action | Actor | Validation | Saved effect |
| --- | --- | --- | --- |
| Update own profile or password | Signed-in staff member | Name required, up to 160 characters. Current password required and verified. New password optional; if present, 12–200 characters. | Update own account only, write an activity entry, and revoke the user’s other active sessions after password change. Keep current session active.

## ClinicOS implementation: branch service catalogue

| Action | Actor / permission | Rule | Saved effect and POS handoff |
| --- | --- | --- | --- |
| Maintain service | Branch admin | Name required, up to 191 characters; optional branch-unique code up to 64; price Rs 0–1,000,000 with at most two decimals. Edit uses a version check. Deactivate rather than delete to retain history. | Store the branch service catalogue and audit entry. |
| Add service to consultation | Doctor with consultation-save permission | Choose an active local service. The API rechecks activity and ignores client-supplied price/name, resolving the catalogue values at save time. | Store service ID and price snapshot on the prescription item. Send the resolved item and price to POS; older saved items retain their original price after catalogue edits. The Clinic handoff displays unit price, quantity, and extended service total. |

## ClinicOS implementation: lab-only registration

| Action | Actor / permission | Input and matching rules | Saved effect and failure behavior |
| --- | --- | --- | --- |
| Register a lab patient | Receptionist/admin; `labs.register`; branch-local active laboratory required | Name, phone, age (whole number 0–120), address, requested test and laboratory are required; ID is optional. Name, ID, address and test are capped at 191 characters. Normalize the Sri Lankan phone using the existing whitespace/parenthesis/hyphen removal and `0XXXXXXXXX` rule. Match Clinic patient by ID first, then phone; if none, search previous lab registrations by ID or phone. Staff explicitly choose to use a found match; phone-only matches are not silently linked. | Create `clinic_lab_registrations`, optionally linked to an existing Clinic patient, and audit the action. Never create a Clinic patient, visit, consultation token, or POS bill from this form. New registrations project to remote oversight without ID card number or street address; the branch report can search and export locally. |

## ClinicOS implementation: medicine catalogue sync

| Action | Actor / permission | Input and validation | Saved effect | Failure and offline behavior |
| --- | --- | --- | --- | --- |
| Sync medicine catalogue | Branch admin; Clinic-to-Billing sync token | Billing must return a successful, nonempty list of sellable products with unique positive product IDs, valid names, prices and stock. Reject malformed/empty feeds without changing the branch snapshot. | Upsert branch-local medicine name, generic, SKU, unit, category, selling price and available stock. Mark products absent from a successful snapshot inactive. Preserve last successful sync time, item count and failure reason. | Billing `GET /api/medical-prescription-queues/medications`; admin triggers pull in Settings. The local snapshot remains available offline. |
| Select prescription medicine | Doctor; `CONSULTATIONS_VIEW`; active local catalogue | Free text remains available for a custom item. A selected Billing product ID must still exist and be active at save time; stale IDs are rejected. | Prescription line stores both the display name and Billing product ID; POS handoff receives the product ID to match the catalogue item. | Doctor search reads the branch-local snapshot, so prescribing remains available during WAN outages between syncs. The consultation form shows snapshot size and last successful sync time, or explains that a failed sync left the saved snapshot in use. |

## ClinicOS implementation: POS confirmation

| Action | Actor / permission | Input and validation | Saved effect | Retry and failure behavior |
| --- | --- | --- | --- | --- |
| Read POS handoffs | Branch receptionist/admin session; Billing view | Only visits in the branch with `AWAITING_POS`; response includes patient, consultation and prescription lines. | Read only; POS owns sale, payment and stock changes. | Repeating the read is safe. The UI supports queue search and refresh. |
| Confirm POS sale | POS service with `CLINICOS_POS_CALLBACK_TOKEN`, or authorized receptionist/admin session in Billing view | Complete the sale in POS first. Visit must still be awaiting POS; sale/transaction ID required. Callback bearer token is a server secret of at least 32 characters and is accepted only on the POS sale endpoint. | Store the unique branch sale ID, set visit `COMPLETED`, increment version, and append `clinic.pos-sale-confirmed` to the outbox in one transaction. | Same visit and sale ID returns the already completed result. A conflicting sale ID or visit state is rejected. If the response is lost, retry with the same ID. |

## ClinicOS implementation: branch outbox delivery

| Behavior | Contract |
| --- | --- |
| Delivery endpoint | Branch sends each event to the configured remote origin at `POST /api/branch-sync/events` over HTTPS with a bearer token. |
| Envelope | `eventId`, `branchId`, `aggregateType`, `aggregateId`, `aggregateVersion`, `eventType`, `occurredAt`, and `payload`. |
| Acknowledgement | Remote receiver commits idempotently by `eventId`, then returns `{ eventId, accepted: true }` or `{ eventId, duplicate: true }`. Other responses are not treated as delivered. |
| Retry and ordering | Branch records attempts, exponential backoff capped at about one minute, expired in-flight locks, and the latest error. Earlier versions of a record must be acknowledged before later versions are sent. Invalid payload responses become blocked for administrator review. Remote outages do not block committed branch work; queued events resume delivery when connectivity returns. |
| Operator view | Settings → Cloud sync shows pending, in-flight, delivered and blocked totals. An administrator may retry blocked events after resolving the receiver issue. |
| Receiver requirement | The remote receiver is a separate deployment responsibility. It must authenticate the branch/token mapping, enforce branch identity and versions, deduplicate `eventId`, and commit before acknowledgement. |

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

Milestone C1 is **in progress**. The form-versus-server review below is a source audit. Submit sample data through the running forms and actions, then obtain staff approval of the proposed rules before closing C1.

## Form-versus-server audit (10 December 2026)

This pass compared rendered input declarations with their server actions. HTML constraints help staff enter data but are not a substitute for server validation.

| Screen / field | Form behavior | Server behavior | New-system test or decision |
| --- | --- | --- | --- |
| Registration name, phone, address | First/last name, phone and address are required. Phone has a 10-character pattern. | Server requires all four values; phone accepts normalized punctuation/spaces before checking `0[1-9]` plus eight digits. | Submit through the UI and directly to the action; decide whether normalized phone variants should be accepted by both. |
| Registration ID and DOB | ID type select required; ID number optional; DOB required in UI for senior ID. | ID format depends on type; NIC derives DOB; other DOB is validated if supplied. | Check missing ID, NIC mismatch, senior age boundary, duplicate ID and generated placeholder. |
| Clinic patient / doctor | Doctor select appears and is required when “Clinic patient” is checked. | Server requires doctor in that case and verifies active user with consultation permission. | Test disabled doctor and a forged doctor ID. |
| Reception date | Optional date shown outside beta; UI max is today. | Server rejects invalid or future date using Colombo calendar day. | Test month boundary and past date; confirm backdating policy with operations. |
| Vitals core measurements | Seven inputs use `required`; no explicit clinical min/max values found in the reviewed input block. | Server converts to numbers and rejects missing/zero; no physiological range checks found in this action. | Define acceptable ranges and how to record exceptional values; test negative/implausible values. |
| Vitals optional values | Respiratory rate and blood sugar optional. | Numeric conversion uses `Number(...) || null`; malformed/zero values become null. | Define allowed range and whether zero should be rejected explicitly. |
| Consultation assessment | Diagnosis and plan are visible but not HTML-required in reviewed form block. | Action reads them as optional strings. | Clinical staff must decide minimum documentation for a completed consultation. |
| Prescription items | UI supplies structured item data. | Parser truncates text lengths; invalid/nonpositive quantity and duration become null; unresolvable medicine IDs are filtered out; frequency is required for retained items. | Reject or visibly report dropped/altered items instead of silently changing an intended prescription. |
| Custom dressing price | Price entered with prescription service item. | Server requires positive value up to Rs.1,000,000 with at most two decimal places; only one custom dressing line. | Test zero, excessive price, three decimals and duplicate dressing. |
| Follow-up date | Optional date input; current form suggests a date for new consultation. | API rejects non-calendar dates and malformed values; it does not impose a past/future rule. | Confirm past/future follow-up policy with clinical staff. |

### State-transition checks found

| Action | Allowed source state in current code | Target question |
| --- | --- | --- |
| New visit check-in | Blocks only `WAITING_VITALS` and `WAITING_DOCTOR` visits in the same branch; legacy `WAITING_BILLING`/`WAITING_PHARMACY` visits are completed automatically. | Should `IN_VITALS`, `IN_CONSULTATION`, `AWAITING_POS` and other active states also block a second check-in? |
| Save new Vitals | `WAITING_VITALS` or `WAITING_DOCTOR`. | Preserve late Vitals entry only if clinically approved. |
| Edit Vitals | `WAITING_VITALS`, `WAITING_DOCTOR`, or `COMPLETED`. | Require an audited correction for a completed visit? |
| Skip Vitals | `WAITING_VITALS`, `IN_VITALS`, or `WAITING_DOCTOR`; already waiting Doctor returns existing token. | Decide whether a reason is required. |
| Create consultation | `WAITING_DOCTOR`. | Define doctor start/in-progress state if needed. |
| Edit consultation | `WAITING_DOCTOR`, `WAITING_BILLING`, or `WAITING_PHARMACY`. | Replace with a controlled correction process after POS handoff. |
| Finish consultation | Currently changes to `COMPLETED` immediately. | For billable visits, move to `AWAITING_POS` and wait for confirmed sale. |

**Evidence:** `apps/web/src/components/ReceptionRegistrationForm.tsx` (~417–675), `src/lib/phone.ts`, `src/lib/prescription.ts`, `src/lib/treatmentOptions.ts`, and the Reception/Vitals/Consultations page actions and forms cited above. These findings are code observations, not approved clinicOS policy.
