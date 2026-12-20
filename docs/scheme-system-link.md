# Link between the Elie & Sons operations system and the Funeral Scheme system

The funeral scheme (contracts, contributions, arrears, KYC, plans) is run in a separate system. The operations system takes the
first call, hands Scheme cases over, and waits for the scheme system's answer before the funeral process starts.

## The flow

1. The telephonist registers the call and picks **Scheme**. The family's FS number, the contract holder and the covered member are
   noted if known.
2. The operations system creates the case (number `FC-YYYY-NNNN`) and marks it *Awaiting answer* from the scheme system.
3. The scheme system receives the case (push or pull, below), checks the contract, and answers: **clear** or **on hold**, with the
   contract number, the plan, the months in arrears and, if it has them, the items the plan covers.
4. *Clear* lets the case start; *on hold* keeps it blocked. The plan and covered items go onto the fiche technique (covered items at
   zero, upgrades at the difference).

Until the two systems are connected, the coordinator records the scheme system's answer by hand on the case.

## Authentication

Every call carries the shared key in the header `X-Scheme-Key`. The key is set on the operations server as `SCHEME_LINK_KEY` and
given to the scheme system's team privately (never by e-mail in clear text, never in code).

## Cases sent to the scheme system (push)

When the operations system has the scheme system's address (Settings → Scheme system link), it sends each new Scheme case once,
retrying every minute until it gets an HTTP 2xx answer:

```
POST <address set in Settings>
X-Scheme-Key: <shared key>
Content-Type: application/json

{ "event": "case.handed_off",
  "case": { "case_id": "FC-2026-0042", "registered": "2026-12-20T09:41:00.000Z", "branch_id": "B1",
            "fs_number": "FS-000123", "scheme_holder": "…", "scheme_member": "…",
            "deceased": { "name": "…", "maiden_name": null, "nic": "…", "date_of_death": "2026-12-20", "address": "…" },
            "caller": { "name": "…", "relation": "Child", "phone": "…", "phone2": null },
            "status": "Awaiting answer", "answer_url": "/api/ext/scheme/cases/FC-2026-0042/decision" } }
```

## Cases the scheme system fetches (pull)

```
GET /api/ext/scheme/handoffs                 cases waiting for an answer (?status=answered or ?status=all for the others)
GET /api/ext/scheme/cases/FC-2026-0042       one Scheme case, same shape as "case" above
```

## The answer

```
POST /api/ext/scheme/cases/FC-2026-0042/decision
X-Scheme-Key: <shared key>
Content-Type: application/json

{ "status": "clear",                 // or "on_hold"
  "contract_no": "FS-000123",
  "plan": "B",
  "arrears_months": 0,
  "note": "Contract active, paid to 2026-11",
  "entitlements": [ { "item_id": "c_loc_pine", "qty": 1 }, { "item_id": "chairs", "qty": 50 } ] }   // optional
```

Answer: `{ "ok": true, "status": "Clear" }`. The scheme system can answer again at any time (for example *on hold*, then *clear*
once the arrears are settled); the newest answer counts. `item_id` values are the service ids of the operations system's price list
(list available from the operations team).

Errors: `401 BAD_KEY` (wrong or missing key), `503 NOT_CONFIGURED` (no key on the operations server), `404 NOT_FOUND` (no Scheme
case with that number), `400 STATUS` (status not "clear" or "on_hold").

## Opening a case in the scheme system

Settings → Scheme system link takes the scheme system's page address with `{case}` and `{fs}`, e.g.
`https://scheme.example/cases?ref={case}&fs={fs}`. The case page then shows an *Open in scheme system* button.

## Bringing back the in-app scheme

`SCHEME_SYSTEM=internal` on the operations server switches back to the former in-app scheme module (kept in the code, dormant).
