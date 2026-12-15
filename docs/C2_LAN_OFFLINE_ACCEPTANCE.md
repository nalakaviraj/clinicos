# C2: Two-computer branch and offline acceptance

**Purpose:** confirm two LAN clients can complete a Clinic visit while the branch has no internet connection. This checks the branch server and local database, not remote sync acceptance.

**Estimated operator time:** 30–45 minutes, including setup. Use synthetic patient data only.

## Before the run

1. Connect the branch server and both client computers to the same LAN. Keep Wi-Fi or Ethernet connected throughout the run.
2. On the branch server, follow the [branch setup instructions](../README.md#branch-api-development-setup) and start `npm run branch:lan`.
3. Record the LAN address printed by the launcher. Open that exact URL from each client computer.
4. Before disconnecting the internet, use an admin account to create or confirm an active receptionist and doctor account in **Settings → Staff accounts**. Use distinct accounts on the two clients.
5. Sign in to client A as receptionist and client B as doctor. Confirm both show **Branch server connected**.
6. Agree how to disconnect WAN while keeping the LAN active. For example, disable the router's internet connection while leaving its Wi-Fi/LAN running. Do not turn off the branch server or LAN access point.

## Run the Clinic flow with WAN disconnected

1. Disconnect the WAN connection. Confirm both clients can still open the branch URL and show **Branch server connected**.
2. On client A, go to **Patients**, choose **New patient**, and register one synthetic patient for today's visit. Record the generated MRN and visit/chart number.
3. On client B, go to **Active chart**, open the new visit, choose **Record vitals**, enter all required measurements, and choose **Save & send to doctor**.
4. Confirm client A shows the same visit as **Waiting for doctor** within the normal queue refresh interval (up to five seconds).
5. On client B, go to **Consultations**, open the visit, complete the consultation with synthetic notes, and choose **Save consultation**. For a billable visit, **Awaiting POS** is an expected result until POS is connected; this C2 run ends at the saved consultation.
6. Confirm client A sees the consultation's updated visit state without reloading or re-entering the patient.

## Reconnect and record evidence

1. Restore the WAN connection while keeping all LAN devices connected.
2. Confirm Clinic queues remain available and the branch server still reports **Branch server connected**.
3. If remote sync is configured, open **Settings → Cloud sync** and confirm pending events eventually move to delivered. Record any blocked count or delivery error for C3 follow-up.
4. Save the run date, branch URL, both client computer names, synthetic MRN/chart number, each observed visit status, and screenshots of the queue on both clients. Do not include real patient data or passwords.

## Pass conditions

- Both clients stay connected to the local branch server while WAN is disconnected.
- Registration, Vitals, and consultation save successfully with no internet access.
- Both clients converge on the same patient, visit, and latest status within five seconds after each save.
- Restoring WAN does not create a duplicate patient, visit, or consultation. If remote sync is configured, its delivery status is visible and queued events are acknowledged.

## Fail conditions and notes

- If the LAN URL stops responding, note which computer lost access and whether the branch server process is still running.
- If a save fails, record the page, action, displayed error, and whether it was a local branch API/database issue. A WAN-only failure must not be recorded as a local save failure.
- A pass on this runbook is required before C2 can be marked accepted. Remote duplicate, reorder, restart, and reconciliation checks remain part of C3.
