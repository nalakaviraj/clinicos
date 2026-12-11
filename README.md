# clinicOS

A new application platform for branch clinics and point-of-sale operations.

## Product direction

- Clinic and POS are complete products within one platform.
- Install profiles: Clinic, POS, or Clinic + POS.
- POS must complete ordinary sales without Clinic.
- A branch may have multiple checkout stations sharing one local POS server; authorized users also have a [remote POS](docs/POS_BRANCH_AND_REMOTE_MODEL.md).
- Branches work on a local server during internet outages and synchronize with a remote server when connected.
- Clinic is the first implementation milestone.

See [the build start](docs/BUILD_START.md) for boundaries, the first Clinic workflow and acceptance gates.

Milestone C1 is underway in the [Clinic workflow and validation catalogue](docs/CLINIC_WORKFLOW_CATALOGUE.md).

## Current state

This repository contains the starting product contract, Clinic domain/persistence rules in `packages/clinic-domain`, a React desktop renderer, and the first branch API in `apps/branch-server`. The existing Clinic and Billing applications, along with their as-is maps, remain in the separate Atlantic workspace and serve as behavioral references.

## Branch interface preview

Run `npm install` and `npm run dev`, then open the local address printed by Vite (normally `http://127.0.0.1:5173/`). Staff must sign in through the branch server before the dashboard or Clinic APIs can be used. The renderer keeps the session token in per-tab `sessionStorage`; the server stores only its hash. Continue using synthetic records while workflows and security are being validated.

## Desktop client shell

Run `npm install` and then `npm run desktop:dev` to launch the same interface in a native Electron window. The shell keeps Node access out of the renderer and enables context isolation and sandboxing. It loads the built local interface when `npm run desktop` is used.

## Remote oversight console

With the remote receiver configured, run `npm run remote:ui` and open `http://127.0.0.1:5174`. The console connects to `http://127.0.0.1:3002` by default; sign in with the operator credentials configured on the remote server. The server issues an eight-hour HttpOnly session cookie. Overview and visit views filter by branch and clinical date; the overview defaults to the current month. The Sync activity view shows event receipt and projection status without returning clinical payloads. Branch health can enroll a branch and generate its sync key; the key is shown once and must be installed in the branch server environment. Branch sync health is labelled current (within 5 minutes), delayed (5–60 minutes), stale (over 60 minutes), never synced, or inactive. Configure `VITE_REMOTE_API_URL` at build time for another remote API address, and `CLINICOS_REMOTE_WEB_ORIGIN` on the receiver to allow the deployed console origin. Use HTTPS for hosted deployments.

## Branch API development setup

Create an empty MySQL database, then apply `db/001_clinic_visit_outbox.sql` through `db/011_outbox_delivery_retry.sql` in order, followed by the branch-only `db/014_clinic_patient_identity.sql`. Migrations 012–013 are for the remote database, not the branch database. For the first start only, set `CLINICOS_ADMIN_EMAIL`, `CLINICOS_ADMIN_PASSWORD` (12 or more characters), and optionally `CLINICOS_ADMIN_NAME`; the server creates the initial branch administrator only when the branch has no accounts. Remove the bootstrap credentials from the process environment after that first account is created. Start the API with `CLINICOS_BRANCH_ID=<uuid> CLINICOS_MYSQL_URL=<mysql-url> npm run branch:dev`; it binds to `127.0.0.1:3001` unless configured otherwise. Start `npm run dev` in another terminal and open the renderer. Sign-in sessions expire after eight hours. Receptionist, doctor, and admin actions are role-gated. Admins can add and manage staff accounts and set the branch name and time zone from Settings. Patient registration assigns from the branch's active doctor/admin accounts; create or activate a suitable staff account in Settings before registering. The server rechecks that selection while saving. Patient search, visit charts, existing-patient check-in, version-checked profile updates, and previous-date visit registration are available. Existing check-in creates a new visit for the selected patient and blocks another open visit. Registration captures optional patient identity and date of birth, validates Sri Lankan NIC-derived date and gender, and requires a valid date and age 60+ for Senior IDs. Identity number, birth date and gender remain branch-local and are excluded from remote sync payloads. The Vitals view reads saved measurements with search and date filters; the Consultations view opens on visits waiting for a doctor. Reception and admin also have a shared Billing handoff queue where they can open consultation details and link a sale completed in POS. Consultation entry captures visit reason and history, examination, diagnosis, treatment plan, follow-up, vitals review/update, structured prescription and optional work certificate/referral details. Prescription and service lines can be handed to POS, and free consultations are recorded explicitly. A visit's clinical date is separate from the server's record-entry time; future dates are rejected using the branch time zone. Set `EXTERNAL_BILLING_BASE_URL` (the Billing origin without `/api`) and `EXTERNAL_BILLING_SYNC_TOKEN` on the branch server to the authenticated Billing API source. For cloud delivery, set `CLINICOS_REMOTE_SYNC_URL` (the remote origin without `/api`) and `CLINICOS_REMOTE_SYNC_TOKEN`; the branch sends ordered events to `POST /api/branch-sync/events`. Set up the central receiver using the [remote sync protocol](docs/REMOTE_SYNC_PROTOCOL.md), applying both receiver and read-model migrations. The remote receiver exposes authenticated branch summaries and searchable patient and visit APIs for oversight. For the POS integration, set the same random 32+ character `CLINICOS_POS_CALLBACK_TOKEN` on the branch server and trusted POS server; keep it server-side and never place it in the desktop client. An administrator can sync its sellable product snapshot from Settings → Medicine sync; doctors can search the branch-local snapshot while prescribing. Empty, invalid, or unavailable feeds do not replace the last good catalogue. Admins can monitor pending, delivered, and blocked outbox events from Settings → Cloud sync and retry blocked events after fixing a receiver issue. The remote receiver must deduplicate by `eventId` and acknowledge with `{ "eventId": "...", "accepted": true }` (or `duplicate: true`). POS can read the `/api/pos/handoffs` queue and confirm a committed external sale at `POST /api/visits/:visitId/pos-sale` with `saleId` or `transactionId`; the confirmation is idempotent for the same sale ID and atomically closes the visit with an outbox event. The API is still a development service: keep it loopback-only and use synthetic records.

To create the Windows x64 preview installer on Windows, run `npm install` then `npm run package:win`. The NSIS setup wizard installs per-user and creates Start Menu and desktop shortcuts. The output is written to `release/`. This installer is for the UI preview only: it still has demo data and does not install or connect to a branch server. Do not distribute it as a clinic production installer.

The `packages/clinic-domain` visit transitions and first branch API workflows persist outbox events with the state changes. The branch outbox sender retries unacknowledged events with backoff and preserves ordering per record. The remote receiver stores idempotent events and projects supported patient and visit changes into branch-scoped read models; the remote console provides branch summaries and searchable patient and visit views. Staff authorization is an initial slice; account recovery, audit history, LAN transport security, and production deployment hardening remain open work.
