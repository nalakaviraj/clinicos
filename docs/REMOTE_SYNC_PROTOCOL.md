# Remote Clinic event receiver

The branch server owns clinical writes. It sends each committed outbox event to a separate remote server over HTTPS. The receiver stores events idempotently and exposes branch/event inventory for oversight. It does not apply incoming events to a clinical read model yet.

## Start the remote receiver

Create a separate MySQL database for the remote receiver and apply `db/012_remote_sync_receiver.sql`. Set these server-side values and start `npm run remote:dev`:

- `CLINICOS_REMOTE_MYSQL_URL`: remote receiver database URL.
- `CLINICOS_REMOTE_ADMIN_TOKEN`: a random secret of at least 32 characters. Use it only for enrolling branches and reading oversight APIs.
- Optionally set `CLINICOS_REMOTE_SERVER_HOST` and `CLINICOS_REMOTE_SERVER_PORT`. Defaults are `127.0.0.1:3002`; deploy behind a TLS reverse proxy for branch access.

## Enroll a branch

Generate a separate random sync token of at least 32 characters. Call `PUT /api/remote/branches/{branchId}` using the remote admin token and a JSON body with `branchName` and `token`. The receiver stores only the token's SHA-256 hash. The response never returns the token.

Set the same branch sync token on the branch server as `CLINICOS_REMOTE_SYNC_TOKEN`, with `CLINICOS_REMOTE_SYNC_URL` set to the remote HTTPS origin without `/api`. The branch sends to `POST /api/branch-sync/events`.

## Event and acknowledgement rules

The event envelope contains `eventId`, `branchId`, `aggregateType`, `aggregateId`, `aggregateVersion`, `eventType`, `occurredAt`, and `payload`. The receiver authenticates the bearer token against the enrolled branch, verifies the payload branch identity when present, and requires the next aggregate version. It commits the event before returning `{ "eventId": "…", "accepted": true }`. An identical retry returns `{ "eventId": "…", "duplicate": true }`. A version gap returns HTTP 409 for branch retry; reused IDs with different content return 422.

Remote admin APIs:

- `GET /api/remote/branches`: enrolled branches and last received time/count.
- `GET /api/remote/events?branchId={uuid}&limit=50`: recent raw events, limited to 200 per request.

Both require the remote admin bearer token. These APIs provide an event inbox view; branch patient/visit projections, dashboard filters and operator controls remain future work.
