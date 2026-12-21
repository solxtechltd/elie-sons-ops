# Elie & Sons Fleet Operations — test version 7.2

This package contains the **ERP** (opened in a web browser on office computers) and the **Fleet Connect mobile app** (opened in the browser of drivers' and assistants' phones). Both are HTML applications. They share live data through a small program that runs on **one office PC** during testing. That PC is only a local test machine, not the future production server. The production server and central database will be set up after testing is complete.

All names and figures in the sample data are synthetic.

---

## 1. Start the test system (once per testing session)

1. On the test PC, install **Node.js LTS** (version 22.13 or later) from https://nodejs.org. It is free. Nothing else needs to be installed, and no internet connection is needed to run the system.
2. Unzip this package into a folder, for example `C:\FleetTest`.
3. Start the system:
   - **Windows:** double-click `START-WINDOWS.bat`
   - **Mac:** double-click `START-MAC.command` (the first time: right-click → Open)
4. A black window opens and lists the addresses. **Keep it open while testing**; closing it stops the system. The ERP opens automatically at http://localhost:8080/erp/.

To start again with clean sample data: stop the system, then run `RESET-TEST-DATA-WINDOWS.bat` (Windows) or `node server/cli.js reset` (Mac).

## 1a. Module launcher and Fleet Planner

- **Launcher:** http://localhost:8080/ now opens the module launcher (`/home/`). Move between modules with the arrow buttons, the icon row or the ← → keys, then press **Enter**. If you are signed in to the ERP in the same browser, your name is shown and modules outside your role are greyed out.
- **Fleet Planner (preview)** at `/planner/`: vehicle gallery with photos, add/edit vehicles, insurance / road tax / fitness reminders, bookings calendar (day, week, month, no double booking), drivers on duty and availability, live tracking on a Mauritius road map, servicing & repairs (off-the-road switch), vehicle cost report, destination benchmark with reconciliation, and a driver-app preview.
- In the ERP sidebar, **Fleet Management** and **Resource Planning** now open the Fleet Planner (marked ↗). The ERP's own fleet pages are unchanged and still open from their addresses (for example `/erp/#/fleet/vehicles`) and from the Planner's sidebar, because dispatch, compliance checks and costing use those records.
- The Fleet Planner's data (bookings, vehicles, servicing, fuel, photos, benchmarks) is saved in the **server database**, so every browser and user sees the same planner (sign in with an ERP account; roles with fleet or dispatch rights can change it, other office roles can view it). Simultaneous changes are merged. Its vehicles and bookings are still the planner's own sample set, separate from the ERP's vehicle and run records; linking the two is the next step.
- Road map data in `public/planner/map.json` is © OpenStreetMap contributors (ODbL). The map library is Leaflet 1.9.4 (BSD-2-Clause), stored in `public/shared/vendor/leaflet/` so no internet is needed for it.

## 2. Sign in

All test accounts use the password **ElieSons2026**.

| Who | ERP username | Role |
|---|---|---|
| Administrator | `admin` | Super Administrator |
| Management | `exec` | Executive Management (read + cost approval) |
| Finance | `finance`, `finance2` | Finance Manager (two, for maker-checker tests) |
| Fleet | `fleet` / `fleet2` | Fleet Manager / Maintenance Officer |
| Operations | `ops` | Operations Manager (also employee E01, Jean-Marc) |
| Dispatch | `dispatcher`, `dispatcher2` | Dispatcher (two, for simultaneous-booking tests) |
| Coordinator | `coordinator` | Funeral Coordinator (assigns the SFR) |
| Telephonist | `platform` | Platform Agent (first call) |
| Sales | `sales` | Sales Officer |
| Planning | `planning` | Planning Officer |
| Quality control | `qc` | QC Officer (transfers, morgue, rental returns) |
| Store | `store` | Store Manager |
| Florist | `florist` | Florist |
| HR | `hr` | HR Officer |
| Audit | `auditor` | Read-only |
| Branch user | `rosehill` | Restricted to the Rose-Hill branch |

| Mobile app username | Employee | Role |
|---|---|---|
| `jeanmarc` | E01 Jean-Marc Labonne | Team leader / driver |
| `ravi` | E02 Ravi Ramdin | Driver |
| `kevin` | E04 Kevin Ah-Kong | Driver |
| `nadeem` | E06 Nadeem Joomun | Driver / assistant |
| `sfr`, `sfr2` | E13, E14 | Funeral representatives (SFR) |
| `yannick` | E10 Yannick Rose | Night driver |
| `anil` | E11 Anil Bhujun | Driver, **licence expired** (test case) |
| `fabrice`, `vikash`, `chris` | E05, E08, E12 | Funeral assistants (E12 is on leave) |

The sample data contains deliberate problems for testing. FL-005 has expired insurance and FL-008 is missing its fitness certificate. FL-006 has an insurance policy that has not been verified. E11's licence is expired and E12 is on leave.

## 3. Use the mobile app on phones

- **Same PC:** open http://localhost:8080/m/ in a narrow browser window, or press F12 and switch to phone view.
- **Real phones on the office Wi-Fi:** use the "On this network" address shown in the black window, for example `http://192.168.1.20:8080/m/`. If phones cannot connect, allow Node.js through the Windows firewall (Private networks).
- **GPS, camera (QR scanning), push notifications and installing to the home screen** only work over **HTTPS**; phone browsers enforce this. To test these on real phones, use either of these:
  - **Quick tunnel (easiest):** install Cloudflare's free `cloudflared`, then run `cloudflared tunnel --url http://localhost:8080`. It prints an `https://….trycloudflare.com` address; open `/m/` at that address on the phones. This needs internet access.
  - **Local certificate:** create a certificate with `mkcert` and start the system with the environment variables `TLS_CERT=cert.pem` and `TLS_KEY=key.pem`. The phones must trust the mkcert root certificate.

Without HTTPS, the app still works on phones and arrivals are recorded as manual confirmations. The app never invents a GPS position.

## 4. What to test

`tests/UAT_REPORT.md` lists the 40 scenarios of your testing comments (section 22), with input, expected result, actual result, evidence file and pass/fail. They were run automatically against this version. To re-run them on the test PC: `node --no-warnings tests/uat.js`. This uses its own temporary database and leaves your test data untouched.

Four scenarios need **people and phones** in addition to the automated part:

| Ref | What to do on real devices |
|---|---|
| UAT-27 | Two phones signed in as the same driver. Start a run on phone A and drive. Check that only phone A appears on Live tracking and that the position updates. |
| UAT-28 / 29 | Put a phone in airplane mode during a run, record arrival and custody, close and reopen the app, then reconnect. Nothing may be lost. The browser version of this test is `tests/mobile_offline.py`; its result is in `tests/evidence/mobile_offline.txt`. |
| UAT-32 | Install the app to the home screen (HTTPS needed), enable notifications, close the app, then assign a run in the ERP. The notification must arrive. |
| UAT-40 | Repeat the backup/restore on the production infrastructure when it exists. |

Please record defects in the "Defect ref / Corrective action / Retest" columns of the report.

## 5. A typical walk-through

1. **ERP, `dispatcher`:** Funeral Operations → Create funeral operation. Retrieve contract `CT-80455`, choose places and times, then generate the operation. Pick resources and check them. Ineligible vehicles and staff show the reason and cannot be chosen. Confirm to send the assignment to staff for acknowledgement.
2. **Phones (`ravi`, `fabrice`, …):** each person clocks in and acknowledges. The run becomes *Confirmed*.
3. **ERP:** open the run and click *Dispatch*. The server re-checks every control.
4. **Driver phone:** readiness inspection (every item answered explicitly) → starting odometer → start → for each stop: arrive, collection or handover with QR scan (or documentary check with a witness), then depart → ending odometer → post-trip check and complete. Assistants join and leave the run separately.
5. **ERP, `ops`:** review and approve the run. The cost is locked as a version. Then close the mission.
6. **ERP, `hr`:** Staff → Timesheets. Supervisor approval is done by `ops`, then HR approval by `hr`. Then generate the payroll export and confirm it as a different person.
7. **ERP, `finance`:** Costs, Monthly reconciliation, Reports, Period close.

## 6. Data and files

- Test data is stored in `data/development/` (`fleet.db`, uploaded files and backups). Delete that folder or run the reset file to start again.
- Backup: Settings → System → *Create backup now*, or `node server/cli.js backup`. Restore with `node server/cli.js restore <file>`, after stopping the system.
- Audit trail check: `node server/cli.js verify-audit`.

## 7. Before production (next phase, after sign-off)

- Install on the client's server with HTTPS and a domain name, scheduled off-site backups, monitoring and separate test and production environments.
- Configure push keys (generated automatically on first start) and e-mail (`SMTP_URL`) if e-mail notifications are wanted.
- HR must verify the pay rules (overtime multipliers, night allowance, employer contribution) against the Workers' Rights Act 2019, the applicable Remuneration Regulations and the employment contracts. They are marked *Unverified* until then. Confirm each year's public holidays from the official notice.
- Replace the contract-system mirror with the real integration to the funeral contract system, and connect the payroll and accounting systems.
- An optional PostgreSQL migration can be done at that stage.

## 7a. Running in production mode

- Set `APP_ENV=production` and point `DATA_DIR` at a new, empty folder. The first start creates a database with the reference data and one active account, `admin`. Its first password is `INITIAL_ADMIN_PASSWORD` if that variable is set; otherwise a random one is printed once in the start-up log.
- To set or reset the administrator's password without reading logs, set the server variable `ADMIN_PASSWORD_RESET` (10+ characters with upper and lower case and a digit). It is applied once at the next start; remove the variable afterwards.
- At the first sign-in, privileged accounts set up two-step sign-in themselves: the screen shows a key to add to an authenticator app, and the first 6-digit code confirms it. A new password is then required.
- The price list is confidential and is never kept in the code. Put it in the server variable `PRICE_LIST_CSV_B64` (base64 of a CSV with `item_id,price` lines); it is imported once for each new version of its content, and later changes made in Settings → Price list are kept.
- Production starts without sample cases and sample scheme contracts. Sample staff, vehicles and places from the reference data must be replaced with the real ones.

## 8. Folder overview

```
public/home/     module launcher (kiosk start page)
public/planner/  Fleet Planner module (preview, sample data)
public/erp/      ERP (HTML, CSS, JavaScript)
public/m/        Fleet Connect mobile app (HTML, CSS, JavaScript, service worker, manifest)
public/shared/   shared helpers (API client, formatting, French/English)
server/          test server: API, business rules (eligibility, time engine, costing, finance), database
tests/           automated UAT (uat.js), mobile offline browser test, report and evidence
```

---

## 9. HTML test edition (no installation)

`dist/ElieSons-Fleet-ERP.html` and `dist/ElieSons-Fleet-Connect.html` open by double-click in **Chrome or Edge**. The complete system, including all business rules, controls and costing, runs inside the browser. The database component (sql.js 1.10.3) is built into both files, so no internet connection is needed. The sample data is prepared on the first opening, which takes a few seconds.

- **ERP file:** includes a **Fleet Connect phone** panel (button bottom-right) running the real mobile app, linked live to the ERP. Tick *Phone offline* to test the offline queue.
- **Mobile file:** the mobile app alone. It shares data with the ERP file only when both are opened in the same browser on the same computer.
- Data is kept in that browser. A different computer or phone starts with its own sample data. Use *reset test data* (bottom of the ERP menu) to start again.
- Limits of this edition: passwords use a simpler hash than the server, push notifications are not sent, and CSV downloads and document viewing may be blocked when opened inside Claude. The PC server edition (sections 1–8) has none of these limits and is the one that links real phones.
- Rebuild after code changes: `node tools/build-standalone.js`.

### Places of death (hospitals, clinics, homes of rest)

`server/reference/mu_places.json` lists every public hospital, private clinic and home of rest in Mauritius (114 places), used by the
first call and the wizard. Sources: Ministry of Health open data (GPS positions of hospitals and clinics, data.govmu.org) and the
Ministry of Social Integration lists of private residential care homes, charitable institutions and the respite care centre
(27 May 2025), checked against current news for renamed or new clinics. Places without an official GPS position carry their town's
position (`coord_precision: "locality"`) until someone sets the exact pin in Settings → Locations. The file is imported once per
`version`: new places are added, existing ones are never overwritten.
