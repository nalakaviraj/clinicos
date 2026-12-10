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

This repository contains the starting product contract and the first Clinic domain rules in `packages/clinic-domain`. Run `npm test` with Node.js 22 to check the visit transitions. The existing Clinic and Billing applications, along with their as-is maps, remain in the separate Atlantic workspace and serve as behavioral references.
