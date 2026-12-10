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

Run `npm install` and `npm run dev`, then open the local address printed by Vite (normally `http://127.0.0.1:5173/`). The branch dashboard and queue show sample rows when the API is unavailable. With the development branch API and database running, registration is stored in MySQL and the queue loads from the server. Other sample rows and stage actions remain demo-only. The API is unauthenticated and loopback-only; use synthetic data. Staff login and authorization must be added before real patient data is used.

## Desktop client shell

Run `npm install` and then `npm run desktop:dev` to launch the same interface in a native Electron window. The shell keeps Node access out of the renderer and enables context isolation and sandboxing. It loads the built local interface when `npm run desktop` is used.

## Branch API development setup

Create an empty MySQL database, then apply `db/001_clinic_visit_outbox.sql`, `db/002_clinic_patients.sql`, `db/003_clinic_vitals.sql`, and `db/004_clinic_consultations.sql` in order. Start the API with `CLINICOS_BRANCH_ID=<uuid> CLINICOS_MYSQL_URL=<mysql-url> npm run branch:dev`; it binds to `127.0.0.1:3001` unless configured otherwise. Start `npm run dev` in another terminal and open the renderer. The API supports health, branch visit list, atomic patient registration, Vitals recording and doctor queue transition, consultation plus prescription capture, a pending Clinic-to-POS handoff feed, and idempotent POS sale confirmation. Every workflow step writes its pending outbox event in the same transaction. A consultation with POS handoff stays in `AWAITING_POS`; a no-charge visit can be marked complete directly. POS remains a separate service and owns its sale records; this Clinic endpoint only returns a handoff and stores the resulting sale ID.

To create the Windows x64 preview installer on Windows, run `npm install` then `npm run package:win`. The NSIS setup wizard installs per-user and creates Start Menu and desktop shortcuts. The output is written to `release/`. This installer is for the UI preview only: it still has demo data and does not install or connect to a branch server. Do not distribute it as a clinic production installer.

The first MySQL migration is [`db/001_clinic_visit_outbox.sql`](db/001_clinic_visit_outbox.sql). `applyVisitCommand` locks a branch visit and commits its state change with a pending outbox event in one database transaction. It supports Vitals completion, consultation completion, and a confirmed POS sale. A repeated confirmation for the same POS sale creates no second event. The integration test runs only when `CLINICOS_TEST_MYSQL_URL` points to a **fresh, disposable** MySQL database; it applies the migration itself.

This slice does not yet include patient registration, authorization, HTTP endpoints, a sync worker, or a user interface. The outbox has no sender until that worker is built.
