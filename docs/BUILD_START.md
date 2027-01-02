# Build start: Clinic first, shared platform

**Decision:** Build the new Clinic workflow first. The finished platform must also support POS-only and Clinic + POS installations. Clinic and POS are both full products; neither may require the other for its own core transactions.

## Installation profiles

| Profile | Installed capabilities | First-run setup |
| --- | --- | --- |
| Clinic | Clinic workflows and shared platform services | Branch, administrator, staff, clinical settings |
| POS | POS workflows and shared platform services | Business, branch, administrator, products, register and invoice settings |
| Clinic + POS | Both products and the optional medical-billing connector | Both setup flows, then branch mapping and handoff credentials |

The installer should select modules before creating their schema and services. Turning a module off later must preserve its data. Removing stored clinical data is a separate explicit operation.

## Boundary that guides the code

**Shared platform:** branch identity, authentication, roles, audit, local server health, backup, updates, sync transport and installation setup.

**Clinic:** patients, appointments, reception, vitals, consultations, prescriptions and clinical reports. Clinic owns its clinical records.

**POS:** products, prices, stock, customers/suppliers, purchases, sales, payments, registers, returns, receipts and financial reports. POS owns its financial and inventory records.

POS supports multiple cashier/reception stations on one branch LAN and a remote POS system for central operations. The [POS branch and remote model](POS_BRANCH_AND_REMOTE_MODEL.md) defines station/register identity, concurrent sales and remote branch commands.

**Connector:** an optional, versioned contract that sends a clinical bill/prescription to POS and returns the confirmed POS outcome. Direct POS sales must work without it. Clinic must have an explicit state for a bill awaiting POS completion.

These are **target boundaries**, not a claim that the current Next.js Clinic and Laravel Billing code already follow them. Their current behavior is mapped in the existing Atlantic workspace under `docs/clinicOS/`. These source-based maps will be migrated with source evidence when the new implementation begins.

## First Clinic build slice

Build one end-to-end branch workflow in this order:

1. Install and bind one branch server; create an administrator and staff roles.
2. Register or find a patient with the existing required fields, matching rules and duplicate handling documented.
3. Move the patient through reception and vitals into a doctor consultation.
4. Save consultation and prescription locally in one consistent operation.
5. Show the visit as **awaiting billing** when a charge must go to POS; confirm completion only after a POS outcome. For a Clinic-only profile, define the no-POS completion path explicitly.
6. Write the clinical change and its branch-to-remote sync event atomically; show pending, delivered and blocked status.
7. Reconnect after an internet outage and prove the remote copy matches the local source without duplicate patients or visits.

Start with a **workflow/validation catalogue** for these actions before changing forms. Each row must include actor, input, validation, permission, record changes, status transition, external message, failure behavior and acceptance example. Verify the catalogue against the running application and staff practice.

## Remote Clinic rule

The branch server is the writer for branch-owned clinical work. The remote system receives authenticated, versioned branch events and acknowledges only after committing them. Remote dashboards show source branch, last received time and pending/conflict state. Remote attempts to change branch-owned work require a command and branch confirmation; the current remote interface must not silently become a second independent writer.

## Milestone gates

| Gate | Evidence required |
| --- | --- |
| C1: Workflow contract | Clinic fields, validations, permissions and state transitions reviewed against current forms and sample cases |
| C2: Local branch flow | Two LAN clients can complete registration → vitals → consultation while WAN is disconnected |
| C3: Remote sync | Duplicate, delayed and reordered events are safe; outage/restart/reconnect reconciles; errors are visible |
| C4: Clinic + POS | Prescription reaches POS and confirmed sale outcome closes the correct visit once |
| P1: POS-only separation | Clean POS installation completes sale, payment, receipt and return with no Clinic schema/service/configuration |
| P2: Multi-station branch POS | Multiple checkout clients share one branch server; simultaneous sales, invoice numbering, stock and register reconciliation are correct |
| P3: Remote POS | Central views show sync freshness; shared changes reach branches; any branch-owned remote write stays pending until branch confirmation |

Do not use visual similarity to the old screens as a gate. Preserve verified business behavior while designing a clearer interface.

## Current progress

- **C1: Workflow contract — in progress.** The first workflow and validation catalogue is recorded in `CLINIC_WORKFLOW_CATALOGUE.md`; it still needs clinic staff review and sample-case sign-off.
- **C2: Local branch flow — in progress.** `npm run branch:lan` builds the renderer and serves it with the branch API from one LAN address. The launcher detects the server computer's LAN address, waits for the server and interface to respond, and prints the client URL. `npm run desktop:dev` now reuses or starts the configured local branch API and stops only a server process it started. The UI derives its API endpoint from that address, and additional clients can configure the same branch server from sign-in. The active visit queue, patient list, Vitals history, and POS handoff queue refresh from the branch server every five seconds. A local synthetic API run with separate receptionist and doctor sessions completed registration → vitals → free consultation while the remote receiver was stopped; reception saw the doctor queue update, and the four outbox events caught up after the receiver restarted. It also found and fixed a missing UUID validator that caused patient registration to return HTTP 500. Separate physical LAN clients and a router-level WAN disconnect still need to pass the [C2 LAN/offline acceptance runbook](C2_LAN_OFFLINE_ACCEPTANCE.md) before C2 passes.
- **Branch setup — local database provisioning, LAN discovery, and installer resource inclusion implemented.** `npm run branch:setup` collects branch details and a local database administrator URL, creates a fresh branch database and a dedicated local app account with a generated password, writes a private config, applies migrations, and runs preflight. It refuses a non-local administrator URL and existing database/account names. Migration and preflight scripts now export reusable functions while preserving their CLI commands, so a desktop setup flow can call the same checks without spawning a command shell. The migration runner tracks checksums, adopts a complete manually migrated schema, and stops on partial migrations. `branch:doctor` checks Node version, branch ID, MySQL, required tables/columns, and first administrator setup. The branch server advertises its branch identity over UDP discovery and the desktop sign-in screen can find and select servers on the LAN, with manual address entry as fallback. Windows packaging contains the branch API, setup scripts, and migration SQL. Starting the local server from the installed app and end-to-end branch pairing acceptance remain pending.
- **Clinic reports — first slice implemented.** Patient encounter, consultation, and Vitals reports support date-range filtering, search, and CSV export (latest 200 rows). Admin Activity Log records successful clinical/POS and selected staff/settings actions without storing clinical note contents; failed actions and page views remain outside the audit trail. Branch admins can customize receptionist and doctor group permissions; the API enforces changes and the admin role stays fixed.
- **Consultation history — implemented.** The Consultations workspace retains the active doctor queue and adds a searchable, branch-local date-filtered history grid. The API returns visit outcome and diagnosis summary to staff with consultation-view permission; future date ranges are rejected.
- **Consultation form improvements — in progress.** The visit-reason field caps input at the same 2,000 characters enforced by the branch API. Doctor form sections also include quick-add suggestions for common visit reasons, history, examination, and plan text, matching the existing Clinic workflow while keeping all fields editable. Full field comparison and staff acceptance remain part of the consultation milestone.
- **Patient directory filters — implemented.** Patients can be searched and filtered by inclusive branch-local registration dates. Future and reversed date ranges are rejected by the API; the directory refresh keeps the selected range.
- **Personal account settings — implemented.** Every signed-in staff member can update their display name and optionally change their password after verifying the current password. A changed password revokes the user’s other active branch sessions and is recorded in the activity log; the current device stays signed in.
- **Branch service catalogue — first slice implemented.** Admins maintain named, coded, priced services per branch. Doctors can add an active catalogue service to a consultation; the server resolves the current active service and price when saving, then keeps that price on the consultation and POS handoff. Deactivation keeps historical prescription lines.
- **Medicine catalogue freshness — implemented.** Doctors can see the branch snapshot item count and last successful sync time in the consultation form. A failed sync is shown while the last saved local snapshot remains available for offline prescribing.
- **POS service charge visibility — implemented.** The Clinic handoff shows the saved service unit price, quantity, and extended line total together so reception can enter the configured charge in POS without recalculating it.
- **Laboratory settings — first slice implemented.** Branch administrators can add, edit, activate and deactivate laboratories. Names are unique per branch; name and contact person are required (191 characters max); phone validation uses the existing system's Sri Lankan normalization and `0XXXXXXXXX` rule. Deactivation preserves data, and the settings screen offers no delete action because registrations may depend on a lab. Stored branch-locally with version-checked edits and activity entries.
- **Lab-only patient registration — branch and remote read-only slice implemented.** Reception can register a requested test with an active lab without creating a Clinic patient or consultation visit. The local list is searchable; newly registered requests are added to the branch outbox and projected to the remote console. Remote projection omits ID card number and street address. Existing registrations created before this outbox event was added are not backfilled yet. The branch report now supports date, search and laboratory filters plus CSV export.
- **Appointments — branch workflow slice implemented.** Branch-local scheduling, booking, patient/doctor overlap validation, confirm/cancel/no-show transitions, locally queued reminders and appointment-linked check-in are available. An appointment advances to completed when its linked consultation is saved. SMS/WhatsApp provider dispatch is not connected; appointments still work locally without internet. The [appointment branch and remote acceptance runbook](APPOINTMENTS_SYNC_ACCEPTANCE.md) is ready; staff workflow and WAN outage/reconnect acceptance remain to be demonstrated.
- **C3: Remote sync — engineering in progress, acceptance not started.** The receiver checks patient, visit, and appointment IDs, versions, dates, and status transitions before updating read models. Appointment events update a branch-scoped remote schedule, and the remote console exposes that schedule read-only. Local synthetic smoke runs confirmed booking/status projection, catch-up after receiver restart, exact retry deduplication, changed-payload rejection, version-gap rejection, and ordered catch-up after both branch and remote server processes restarted (`BOOKED v1 → CANCELLED v2`). They also found and fixed MySQL date serialization that could delay retries across UTC/local timezone boundaries. Admins can reprocess a stored unsupported event after fixing a projection rule. Cloud sync status refreshes automatically every ten seconds while open, and branch delivery retries cap at about one minute. Real WAN outage and two-client branch acceptance still need evidence.
- **C4–P3 — not started for acceptance.** Some Clinic-to-POS slices exist, but the gates above remain the required evidence.
