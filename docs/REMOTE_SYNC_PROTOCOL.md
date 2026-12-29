# Remote Clinic event receiver

The branch server owns branch writes. It sends each committed outbox event to a separate remote server over HTTPS. The receiver stores events idempotently and updates branch-scoped patient, visit, and appointment read models in the same transaction. Local branches remain the source of truth; remote data is an oversight copy.

## Start the remote receiver

Create a separate MySQL database for the remote receiver and apply `db/012_remote_sync_receiver.sql`, `db/013_remote_clinic_read_models.sql`, `db/018_remote_clinic_appointments.sql`, and `db/021_remote_clinic_lab_registrations.sql` in order. Set these server-side values and start `npm run remote:dev`:

- `CLINICOS_REMOTE_MYSQL_URL`: remote receiver database URL.
- `CLINICOS_REMOTE_ADMIN_TOKEN`: a random secret of at least 32 characters. Use it for enrolling branches and non-browser service clients.
- `CLINICOS_REMOTE_ADMIN_EMAIL` and `CLINICOS_REMOTE_ADMIN_PASSWORD`: operator sign-in credentials for the remote console. Keep these in the remote server environment. Sign-in is limited to five failed attempts per IP per 15-minute window.
- Optionally set `CLINICOS_REMOTE_SERVER_HOST` and `CLINICOS_REMOTE_SERVER_PORT`. Defaults are `127.0.0.1:3002`; deploy behind a TLS reverse proxy for branch access.
- Set `CLINICOS_REMOTE_WEB_ORIGIN` to the remote console origin (comma-separated if needed); local development defaults to `http://127.0.0.1:5174`.
- `CLINICOS_REMOTE_COOKIE_SECURE` defaults to true in production and false otherwise. Keep it enabled behind HTTPS.

Start the remote oversight interface in another terminal with `npm run remote:ui`, then open `http://127.0.0.1:5174`. Enter the remote API URL and operator email/password on the sign-in screen. The server issues an eight-hour HttpOnly session cookie; session records are held in memory and are invalidated when the receiver restarts. Use HTTPS for hosted deployments. The console provides branch summaries, searchable visits and patients, a read-only appointment schedule, and read-only clinical detail views.

## Enroll a branch

An operator can enroll a branch from the console's Branch health panel. Enter the branch ID from local Settings → Branch location and its name. The console generates a 32-byte random sync key and sends it to `PUT /api/remote/branches/{branchId}`. The receiver stores only the SHA-256 hash; the key is shown once, so copy it before closing the dialog. Set it as `CLINICOS_REMOTE_SYNC_TOKEN` on the branch server, alongside the remote origin in `CLINICOS_REMOTE_SYNC_URL`, then restart the branch server and verify Cloud sync status.

Re-enrolling an existing branch ID rotates its key. Update that branch server immediately, or it will stop syncing until the new key is installed. API users may still enroll through `PUT /api/remote/branches/{branchId}` with the remote admin bearer token and a JSON body containing `branchName` and `token`.

Set the same branch sync token on the branch server as `CLINICOS_REMOTE_SYNC_TOKEN`, with `CLINICOS_REMOTE_SYNC_URL` set to the remote HTTPS origin without `/api`. The branch sends to `POST /api/branch-sync/events`.

## Event and acknowledgement rules

The event envelope contains `eventId`, `branchId`, `aggregateType`, `aggregateId`, `aggregateVersion`, `eventType`, `occurredAt`, and `payload`. The receiver authenticates the bearer token against the enrolled branch, verifies the payload branch identity when present, and requires the next aggregate version. It commits the event before returning `{ "eventId": "…", "accepted": true }`. An identical retry returns `{ "eventId": "…", "duplicate": true }`. A version gap returns HTTP 409 for branch retry; reused IDs with different content return 422.

Serialize JavaScript `Date` parameters with the MySQL connection timezone set to UTC (`timezone: "Z"`). `TIMESTAMP` retry deadlines are compared by MySQL, and appointment `DATETIME` values represent UTC instants. A workstation's local timezone must not shift either value.

For supported Clinic projections, the receiver also checks that the visit, patient, or appointment ID, payload version, branch identity, date, and resulting status agree with the event envelope and transition type. Invalid supported-event payloads are durably recorded as `UNSUPPORTED` without changing their read model, so operators can see the projection problem while the branch continues syncing later events.

Remote admin APIs:

- `GET /api/remote/branches`: enrolled branches and last received time/count.
- `GET /api/remote/overview?fromDate={date}&toDate={date}`: per-branch patient totals and date-filtered visit totals, active visits, and visits awaiting POS. Dates use `YYYY-MM-DD`; either endpoint can be omitted.
- `GET /api/remote/patients?branchId={uuid}&q={text}&limit=100`: searchable, branch-scoped patient profiles. Omit branchId to search across branches.
- `GET /api/remote/visits?branchId={uuid}&status={status}&fromDate={date}&toDate={date}&q={text}&limit=100`: searchable and date-filtered visits with patient identity, vitals, and consultation data. Omit branchId to search across branches.
- `GET /api/remote/appointments?branchId={uuid}&fromDate={date}&toDate={date}&q={text}&limit=100`: searchable and date-filtered appointment schedule records. Omit branchId to search across branches. Appointment writes are accepted only from enrolled branch sync credentials.
- `GET /api/remote/lab-registrations?branchId={uuid}&fromDate={date}&toDate={date}&q={text}&limit=100`: read-only, searchable lab-patient registrations received from branch outboxes. ID card numbers are excluded from this remote projection.
- `GET /api/remote/events?branchId={uuid}&projectionStatus=UNSUPPORTED&fromDate={date}&toDate={date}&q={text}&limit=50`: recent event delivery and projection metadata, limited to 200 per request. Clinical payloads are not returned by this endpoint.
- `POST /api/remote/events/{branchId}/{eventId}/reproject`: retries a stored unsupported event against the current projector and updates its projection status. Already applied events are idempotent; the event payload is never returned to the console.

All remote admin APIs require the remote admin bearer token. Each event reports `projectionStatus` and `projectionError`; events without a supported read model are still durably accepted so one unsupported event does not block later branch sync. The graphical console filters by branch and clinical date, and includes a Sync activity view filtered by received date and projection status. It labels sync as current (last event within 5 minutes), delayed (5–60 minutes), stale (over 60 minutes), never synced, or inactive. These freshness labels are operator cues, not an alerting service.
