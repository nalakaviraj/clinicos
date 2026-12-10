# POS: multiple checkout points and remote operation

**Product requirement:** POS works without Clinic for businesses such as groceries and supermarkets. A business can have multiple branches. Each branch can have several cashier or reception stations. Owners and authorized staff also need a remote POS system, not just a remote Clinic dashboard.

## Deployment shape

```text
Cashier 1 ─┐
Cashier 2 ─┼── branch LAN ── one branch POS server + branch database
Cashier N ─┘                         │
                                     │ authenticated sync when online
                                     ▼
                            remote POS / central server

Optional Clinic client ── same branch LAN ── Clinic service ── POS handoff
```

Each checkout point is a client. It does **not** get an independent copy of branch stock, invoice sequences, payments or customer balances. The branch server commits those changes and serves all checkouts. Internet loss does not stop LAN checkout; branch server or LAN failure is a separate outage requiring a recovery procedure.

## Core identities

| Concept | Meaning | Rule |
| --- | --- | --- |
| Business | Customer organization owning the installation | May operate one or many branches. |
| Branch | Physical stock and sales location | Each local server is bound to one branch; every transaction carries its branch ID. |
| Checkout station | Named device or counter within a branch | Multiple stations share the branch server. Pairing identifies the device, but a staff member still signs in. |
| Cash register / shift | Cash custody for one till or drawer | Opening float, tender movements, cash count and close belong to a register and shift. A station may be reassigned only by an audited action. |
| Staff session | The authenticated cashier/manager | Every sale, void, discount, refund and override records actor and permissions. |
| Sale | One committed checkout transaction | One branch, one station, one register/shift, one invoice identity; retries cannot create a second sale. |

## Concurrent checkout rules

1. Two cashiers may sell at the same time against the **same branch stock**. The branch server validates and commits stock and payment atomically; stale carts are recalculated or rejected with a clear reason.
2. Each sale has a client-generated request ID for safe retry and a server-issued sale/invoice ID. A repeated Save or network retry returns the same committed result.
3. Invoice numbering is allocated by the branch server so two stations cannot print the same number. Receipts identify branch, station, register, cashier, and sale.
4. A cashier sees only the active register/shift they are permitted to use. Register close reconciles expected versus counted cash; exceptions require an audited reason and permission.
5. Prices, tax, discount, credit limits and stock rules come from the branch server. A client cannot decide these values merely because its screen displayed an old value.
6. Returns reference the original sale and its remaining returnable quantities. Concurrent refunds cannot exceed the sold quantity or refund twice.

## What “remote POS” means

The remote server offers the same POS **business capabilities** where authorized, plus multi-branch oversight. It may use a different layout optimized for central staff.

| Remote task | Behavior |
| --- | --- |
| View branches | Consolidated sales, stock, cash, register state and reports with branch name and last sync time. Show when figures are stale. |
| Maintain shared data | Authorized product, price, tax, staff and configuration changes are versioned and delivered to branches. Ownership and conflict rules must be defined per record type. |
| Start a branch-owned transaction | Route a durable, uniquely identified command to the owning branch. Show **Pending branch confirmation** until that server commits and acknowledges it. A remote screen cannot claim a sale or stock movement happened while that branch is offline. |
| Sell centrally | If the business needs a genuinely remote checkout that is not tied to a physical branch, define a separate central/online branch with its own stock and register. It must not consume an offline physical branch's stock without confirmation. |

The first remote POS release can prioritize live views, reports and shared master data. Remote sales/refunds/stock commands need their own explicit acceptance gate because they change branch-owned balances.

## Installation profiles

| Profile | Local branch | Remote server |
| --- | --- | --- |
| POS only | POS server, one or more checkout clients, optional back-office clients | Remote POS oversight and approved shared data/commands |
| Clinic only | Clinic server and clients | Remote Clinic oversight |
| Clinic + POS | Both services and any number of POS/Clinic clients; connector enabled | Remote Clinic and remote POS capabilities |

No POS-only installation requires a patient, visit, prescription or Clinic schema to create a sale.

## Acceptance examples

| Case | Required result |
| --- | --- |
| Three checkouts sell the same low-stock item at once | Only available quantity commits, unless an explicit negative-stock policy is configured. Every response shows the true result. |
| Cashier double-clicks Save or loses the response | Exactly one sale, one stock movement, one payment set and one invoice number; retry retrieves that sale. |
| Internet disconnects for four hours | All LAN stations continue to share branch data. Remote view shows stale time; queued changes deliver after reconnection. |
| Branch server stops | Clients cannot claim a sale is saved. Recovery uses a tested backup/restart procedure before sales resume. |
| Two staff try to close the same register | One close is committed; the other receives the committed result or a clear conflict. |
| Remote manager submits a stock change while branch is offline | Command stays pending; branch applies it once after reconnecting or rejects it with a visible reason. |
| Fresh grocery installation | POS-only setup, multiple registers and sales work with no Clinic service or data. |

## Decisions to confirm with operators

- Does each cashier have a dedicated cash drawer, or do staff share a drawer by shift?
- Which payment methods and mixed/partial payments must work during an internet outage? Card authorization depends on the payment provider.
- Do branches allow negative stock, price overrides, suspended carts, barcode scales and offline receipt printing?
- Should remote staff create branch sales/refunds, or only oversee and configure branches in the first release?
- Which products/prices are centrally controlled, and which can a branch change locally?

**Status:** product and architecture requirement, not implemented in the new `clinicos` repository. Existing Billing behavior is evidence for transaction rules; it does not yet prove multi-station concurrency or remote-command safety.
