# Appointments: branch and remote sync acceptance

**Purpose:** verify appointment operations remain available at the branch without WAN access and that booked appointments and later status changes reach the remote read-only console after reconnect.

**Estimated operator time:** 20–30 minutes. Use synthetic patient data only. This run requires a branch server, one branch client, an enrolled remote receiver and remote console, and a working internet connection for the initial sync and reconnect phase.

## Before the run

1. Apply the branch migrations through `db/017_clinic_appointments.sql` and remote migrations `db/012_remote_sync_receiver.sql`, `db/013_remote_clinic_read_models.sql`, and `db/018_remote_clinic_appointments.sql`.
2. Start the branch server with its remote URL and branch sync key configured. Start the remote receiver and console.
3. Confirm **Settings → Cloud sync** shows the branch connected and no blocked events. In the remote console, confirm the enrolled branch appears.
4. Sign in to the branch workspace as receptionist or admin. Confirm there is an active doctor and a synthetic patient with a phone number.
5. Keep a second browser tab signed in to the remote console, filtered to this branch.

## Book and verify remote projection

1. In the branch workspace, open **Appointments → Book appointment**. Choose the synthetic patient, an active doctor, a future branch-local slot and SMS or WhatsApp. Save.
2. Confirm the appointment appears in the branch schedule as **Booked**. Confirm the reminder shows **Queued**; this only records a local queue item and does not send a message.
3. Wait for the outbox delivery cycle, then refresh the remote **Appointments** view. Confirm the same patient, branch, doctor, time and **Booked** status appear once.
4. Confirm the remote **Sync activity** view shows the booking event as **Applied**.
5. Confirm the branch schedule rejects a second appointment that overlaps the same patient or doctor.

## Confirm offline branch operation

1. Keep the branch server and client connected to the LAN. Disconnect only WAN access.
2. In the branch workspace, confirm the appointment list still loads. Confirm/cancel an eligible synthetic appointment, or book a separate future synthetic appointment.
3. Confirm the local schedule immediately reflects the saved status. The branch may show the remote event as pending while WAN access is unavailable.
4. Confirm the remote console remains available if it is hosted separately, but does not show the new branch event yet. Do not treat the remote stale copy as a local save failure.

## Reconnect and verify catch-up

1. Restore WAN while keeping the branch LAN and server running.
2. Watch **Settings → Cloud sync** until the pending count returns to zero or a blocked event appears. Record the elapsed time.
3. Refresh remote **Appointments** and **Sync activity**. Confirm the new booking and status changes appear once and are **Applied**.
4. Confirm no duplicate appointment was created and the remote appointment status is the latest branch status.

## Pass conditions

- Appointment reads and writes succeed against the branch server while WAN access is unavailable.
- Booking rejects overlapping patient or doctor slots.
- Booking and status events project as **Applied** after WAN reconnect.
- Remote records are read-only and branch-scoped; no remote action changes a branch appointment.
- Retries do not create duplicate remote appointments or regress the latest appointment version.
- Reminder status is described as queued, not sent, until an SMS/WhatsApp provider is connected.

## Record evidence

Record the run date, branch ID/name, app versions or commit, appointment IDs, branch-local times, status changes, WAN-down and reconnect times, event projection statuses, and screenshots with synthetic records. Do not include credentials or real patient information.

If an event is **Needs attention**, record its event type and projection error from Sync activity. Use the remote reprocess action only after the relevant schema or projection problem is corrected. A passing appointment run does not by itself pass C2's two-client clinic workflow or C3's duplicate, delayed, reordered and restart/reconnect acceptance.
