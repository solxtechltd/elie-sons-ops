'use strict';
/* Database layer — SQLite (WAL) through node:sqlite. Business-critical invariants are enforced
   by the database itself (triggers), not only by application code:
   • no overlapping active bookings for the same vehicle or employee (concurrent booking control)
   • no overlapping time entries for the same employee
   • audit log is append-only (UPDATE/DELETE rejected) and hash-chained
   • export lines unique per source record (no duplicate payroll/accounting posting)
   For PostgreSQL deployments see db/schema.postgres.sql (same model, EXCLUDE constraints). */
const path = require('path'), fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { sha256, AppError } = require('./util');

const SCHEMA = `
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS counters(k TEXT PRIMARY KEY, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS entities(id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS branches(id TEXT PRIMARY KEY, name TEXT NOT NULL, entity_id TEXT NOT NULL REFERENCES entities(id), base_location TEXT);
CREATE TABLE IF NOT EXISTS departments(id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS employees(id TEXT PRIMARY KEY, name TEXT NOT NULL, position TEXT, dept_id TEXT, branch_id TEXT REFERENCES branches(id), roles TEXT NOT NULL DEFAULT '[]',
  licence_no TEXT, licence_cat TEXT, licence_exp TEXT, auth_cats TEXT NOT NULL DEFAULT '[]', phone TEXT, active INTEGER NOT NULL DEFAULT 1, training TEXT DEFAULT '[]');
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, role TEXT NOT NULL, employee_id TEXT REFERENCES employees(id),
  entity_scope TEXT NOT NULL DEFAULT '*', branch_scope TEXT NOT NULL DEFAULT '*', active INTEGER NOT NULL DEFAULT 1, failed INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0,
  mfa_secret TEXT, must_change INTEGER NOT NULL DEFAULT 0, created INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), device_id TEXT, kind TEXT, created INTEGER, last_seen INTEGER, expires INTEGER, revoked INTEGER NOT NULL DEFAULT 0, ip TEXT);
CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), label TEXT, platform TEXT, push_sub TEXT, created INTEGER, last_seen INTEGER, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS emp_rates(emp_id TEXT NOT NULL REFERENCES employees(id), from_date TEXT NOT NULL, rate REAL NOT NULL CHECK(rate>=0), PRIMARY KEY(emp_id, from_date));
CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT, daily_threshold_min INTEGER, weekly_threshold_min INTEGER NOT NULL DEFAULT 2700);
CREATE TABLE IF NOT EXISTS schedule_days(schedule_id TEXT NOT NULL REFERENCES schedules(id), dow INTEGER NOT NULL CHECK(dow BETWEEN 0 AND 6), start TEXT NOT NULL, end TEXT NOT NULL,
  break_start TEXT, break_end TEXT, break_paid INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(schedule_id, dow));
CREATE TABLE IF NOT EXISTS emp_schedules(emp_id TEXT NOT NULL REFERENCES employees(id), schedule_id TEXT NOT NULL REFERENCES schedules(id), from_date TEXT NOT NULL, PRIMARY KEY(emp_id, from_date));
CREATE TABLE IF NOT EXISTS roster_overrides(emp_id TEXT NOT NULL REFERENCES employees(id), date TEXT NOT NULL, start TEXT, end TEXT, break_start TEXT, break_end TEXT, off INTEGER NOT NULL DEFAULT 0, note TEXT, PRIMARY KEY(emp_id, date));
CREATE TABLE IF NOT EXISTS pay_rules(id TEXT PRIMARY KEY, from_date TEXT NOT NULL UNIQUE, ot_mult REAL NOT NULL, rest_mult REAL NOT NULL, rest_ot_mult REAL NOT NULL, ph_mult REAL NOT NULL, ph_ot_mult REAL NOT NULL,
  night_start TEXT NOT NULL, night_end TEXT NOT NULL, night_allow REAL NOT NULL, employer_pct REAL NOT NULL, max_day_min INTEGER NOT NULL DEFAULT 720, min_rest_min INTEGER NOT NULL DEFAULT 660, note TEXT, verified_by_hr INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS holidays(date TEXT PRIMARY KEY, name TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0, source TEXT);
CREATE TABLE IF NOT EXISTS leave(id TEXT PRIMARY KEY, emp_id TEXT NOT NULL REFERENCES employees(id), from_date TEXT NOT NULL, to_date TEXT NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vehicle_categories(name TEXT PRIMARY KEY, required_docs TEXT NOT NULL, min_staff INTEGER NOT NULL DEFAULT 1, needs_driver INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS vehicles(id TEXT PRIMARY KEY, reg TEXT NOT NULL UNIQUE, make TEXT, model TEXT, year INTEGER, category TEXT NOT NULL REFERENCES vehicle_categories(name), power TEXT NOT NULL,
  seats INTEGER NOT NULL, branch_id TEXT REFERENCES branches(id), dept_id TEXT, entity_id TEXT REFERENCES entities(id), ownership TEXT, status TEXT NOT NULL DEFAULT 'Active', status_reason TEXT,
  tank_l REAL, fuel_l100 REAL, ev_kwh REAL, ev_range_km REAL, ev_kwh100 REAL, phev_ev_share REAL, min_batt_pct REAL NOT NULL DEFAULT 20, acq_date TEXT, acq_cost REAL, useful_life_y REAL NOT NULL DEFAULT 8, residual_pct REAL NOT NULL DEFAULT 10,
  battery_pct REAL, battery_at INTEGER, battery_src TEXT, pos_lat REAL, pos_lng REAL, pos_at INTEGER, pos_kind TEXT, pos_src TEXT, pos_acc REAL, equipment TEXT);
CREATE TABLE IF NOT EXISTS std_rates(vehicle_id TEXT NOT NULL REFERENCES vehicles(id), from_date TEXT NOT NULL, rate REAL NOT NULL, components TEXT NOT NULL, PRIMARY KEY(vehicle_id, from_date));
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, name TEXT, uploaded_by TEXT, uploaded_at INTEGER, purpose TEXT);
CREATE TABLE IF NOT EXISTS compliance_docs(id TEXT PRIMARY KEY, vehicle_id TEXT NOT NULL REFERENCES vehicles(id), type TEXT NOT NULL, ref TEXT, authority TEXT, issue_date TEXT, expiry_date TEXT NOT NULL, cost REAL,
  file_id TEXT REFERENCES files(id), verified_by TEXT, verified_at INTEGER, status TEXT NOT NULL DEFAULT 'Active', created_by TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS locations(id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, address TEXT, access TEXT, geofence_m INTEGER NOT NULL DEFAULT 150, branch_id TEXT);
CREATE TABLE IF NOT EXISTS contracts(no TEXT PRIMARY KEY, holder TEXT, scheme TEXT, status TEXT, beneficiaries TEXT);
CREATE TABLE IF NOT EXISTS templates(id TEXT PRIMARY KEY, name TEXT NOT NULL, service_type TEXT, definition TEXT NOT NULL, budget REAL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS cases(id TEXT PRIMARY KEY, contract_no TEXT, contractual INTEGER NOT NULL DEFAULT 0, deceased TEXT NOT NULL, internal_ref TEXT NOT NULL UNIQUE, dod TEXT, registered INTEGER,
  contact TEXT, coordinator_id TEXT, branch_id TEXT NOT NULL REFERENCES branches(id), entity_id TEXT NOT NULL REFERENCES entities(id), service_type TEXT NOT NULL, loc_deceased TEXT, funeral_home TEXT, ceremony TEXT, cemetery TEXT,
  funeral_at INTEGER, instructions TEXT, status TEXT NOT NULL, template_id TEXT, budget REAL, revenue REAL, created_by TEXT);
CREATE TABLE IF NOT EXISTS missions(id TEXT PRIMARY KEY, case_id TEXT REFERENCES cases(id), kind TEXT NOT NULL, name TEXT, priority TEXT NOT NULL DEFAULT 'Normal', status TEXT NOT NULL,
  planned_start INTEGER, planned_end INTEGER, branch_id TEXT, entity_id TEXT, required_runs INTEGER, instructions TEXT, created_by TEXT, created_at INTEGER, closed_at INTEGER, closed_by TEXT);
CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, mission_id TEXT NOT NULL REFERENCES missions(id), seq INTEGER NOT NULL, role TEXT, vehicle_id TEXT REFERENCES vehicles(id), status TEXT NOT NULL,
  planned_start INTEGER NOT NULL, planned_end INTEGER NOT NULL, actual_start INTEGER, actual_end INTEGER, prep_min INTEGER NOT NULL DEFAULT 15, clean_min INTEGER NOT NULL DEFAULT 20,
  required_staff INTEGER NOT NULL DEFAULT 1, passengers INTEGER NOT NULL DEFAULT 0, required_categories TEXT, needs_collection INTEGER NOT NULL DEFAULT 0, needs_handover INTEGER NOT NULL DEFAULT 0,
  replaces_run TEXT, suspended_at INTEGER, suspend_reason TEXT, suspend_lat REAL, suspend_lng REAL, primary_device TEXT, odo_start_id TEXT, odo_end_id TEXT, gps_km REAL,
  flags TEXT NOT NULL DEFAULT '[]', supervisor_note TEXT, approved_by TEXT, approved_at INTEGER, overrun_notified INTEGER NOT NULL DEFAULT 0, cancel_reason TEXT);
CREATE TABLE IF NOT EXISTS legs(id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), seq INTEGER NOT NULL, from_loc TEXT NOT NULL REFERENCES locations(id), to_loc TEXT NOT NULL REFERENCES locations(id),
  planned_dep INTEGER, planned_arr INTEGER, km_est REAL, min_est INTEGER, wait_min INTEGER NOT NULL DEFAULT 0, actual_dep INTEGER, actual_arr INTEGER, arr_method TEXT, arr_gps_dist_m REAL,
  needs_collection INTEGER NOT NULL DEFAULT 0, needs_handover INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Planned', UNIQUE(run_id, seq));
CREATE TABLE IF NOT EXISTS run_staff(id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), emp_id TEXT NOT NULL REFERENCES employees(id), role TEXT NOT NULL,
  planned_from INTEGER NOT NULL, planned_to INTEGER NOT NULL, ack_at INTEGER, joined_at INTEGER, left_at INTEGER, released_at INTEGER, release_reason TEXT, status TEXT NOT NULL DEFAULT 'Assigned', time_confirmed_by TEXT);
CREATE TABLE IF NOT EXISTS bookings(id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('vehicle','employee')), resource TEXT NOT NULL, ref_type TEXT NOT NULL, ref_id TEXT NOT NULL,
  start INTEGER NOT NULL, end INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, note TEXT, actual INTEGER NOT NULL DEFAULT 0, CHECK(end > start));
CREATE INDEX IF NOT EXISTS bookings_res ON bookings(kind, resource, active, start);
-- Future commitments may never overlap each other (enforced here). Overlap with actual history is controlled by the application. Actual operational history (actual=1) is always recorded, even when a delay overlaps a
-- later booking: the overlap is then reported to dispatch as an affected booking instead of being refused.
CREATE TRIGGER IF NOT EXISTS bookings_no_overlap_ins2 BEFORE INSERT ON bookings WHEN NEW.active=1 AND NEW.actual=0 BEGIN
  SELECT RAISE(ABORT, 'BOOKING_CONFLICT') WHERE EXISTS (SELECT 1 FROM bookings b WHERE b.active=1 AND b.actual=0 AND b.kind=NEW.kind AND b.resource=NEW.resource AND b.start < NEW.end AND NEW.start < b.end);
END;
CREATE TRIGGER IF NOT EXISTS bookings_no_overlap_upd2 BEFORE UPDATE ON bookings WHEN NEW.active=1 AND NEW.actual=0 BEGIN
  SELECT RAISE(ABORT, 'BOOKING_CONFLICT') WHERE EXISTS (SELECT 1 FROM bookings b WHERE b.id<>NEW.id AND b.active=1 AND b.actual=0 AND b.kind=NEW.kind AND b.resource=NEW.resource AND b.start < NEW.end AND NEW.start < b.end);
END;
CREATE TABLE IF NOT EXISTS inspections(id TEXT PRIMARY KEY, vehicle_id TEXT NOT NULL REFERENCES vehicles(id), run_id TEXT, emp_id TEXT, kind TEXT NOT NULL, at INTEGER NOT NULL, items TEXT NOT NULL, result TEXT NOT NULL, remarks TEXT, file_id TEXT, device_id TEXT);
CREATE TABLE IF NOT EXISTS defects(id TEXT PRIMARY KEY, vehicle_id TEXT NOT NULL REFERENCES vehicles(id), inspection_id TEXT, item TEXT NOT NULL, severity TEXT NOT NULL CHECK(severity IN ('Defect','Critical')), status TEXT NOT NULL,
  reported_at INTEGER NOT NULL, reported_by TEXT, cleared_by TEXT, cleared_at INTEGER, clear_note TEXT, work_order_id TEXT);
CREATE TABLE IF NOT EXISTS maint_plans(id TEXT PRIMARY KEY, vehicle_id TEXT NOT NULL REFERENCES vehicles(id), item TEXT NOT NULL, every_km REAL, every_months INTEGER, last_km REAL, last_date TEXT, component TEXT);
CREATE TABLE IF NOT EXISTS work_orders(id TEXT PRIMARY KEY, vehicle_id TEXT NOT NULL REFERENCES vehicles(id), plan_id TEXT, kind TEXT NOT NULL, issue TEXT NOT NULL, priority TEXT, status TEXT NOT NULL, reported_by TEXT, reported_at INTEGER,
  provider TEXT, block_from INTEGER, block_to INTEGER, est REAL, approved REAL, approved_by TEXT, labour REAL, parts REAL, actual REAL, parts_desc TEXT, odo REAL, completed_date TEXT, file_id TEXT);
CREATE TABLE IF NOT EXISTS odometer(id TEXT PRIMARY KEY, vehicle_id TEXT NOT NULL REFERENCES vehicles(id), at INTEGER NOT NULL, km REAL NOT NULL CHECK(km>=0), source TEXT NOT NULL, emp_id TEXT, run_id TEXT, point TEXT,
  status TEXT NOT NULL CHECK(status IN ('Pending','Verified','Rejected')), flags TEXT NOT NULL DEFAULT '[]', note TEXT, reviewed_by TEXT, reviewed_at INTEGER, review_note TEXT, entered_by TEXT, file_id TEXT);
CREATE TABLE IF NOT EXISTS fuel_tx(id TEXT PRIMARY KEY, vehicle_id TEXT NOT NULL REFERENCES vehicles(id), emp_id TEXT, at INTEGER NOT NULL, supplier TEXT NOT NULL, fuel_type TEXT NOT NULL, litres REAL NOT NULL CHECK(litres>0),
  price REAL NOT NULL, amount REAL NOT NULL, vat REAL NOT NULL DEFAULT 0, pay_method TEXT NOT NULL, card_ref TEXT, receipt_ref TEXT NOT NULL, odo REAL, odo_id TEXT, full_tank INTEGER NOT NULL DEFAULT 0, file_id TEXT,
  status TEXT NOT NULL, flags TEXT NOT NULL DEFAULT '[]', dup_of TEXT, approved_by TEXT, created_by TEXT);
CREATE TABLE IF NOT EXISTS charging(id TEXT PRIMARY KEY, vehicle_id TEXT NOT NULL REFERENCES vehicles(id), emp_id TEXT, start INTEGER NOT NULL, end INTEGER NOT NULL, location_id TEXT, kind TEXT NOT NULL,
  kwh REAL NOT NULL CHECK(kwh>0), tariff REAL NOT NULL, fees REAL NOT NULL DEFAULT 0, total REAL NOT NULL, pct_before REAL, pct_after REAL, meter INTEGER NOT NULL DEFAULT 0, receipt_ref TEXT, file_id TEXT, status TEXT NOT NULL, approved_by TEXT, created_by TEXT);
CREATE TABLE IF NOT EXISTS expenses(id TEXT PRIMARY KEY, at INTEGER NOT NULL, category TEXT NOT NULL, supplier TEXT NOT NULL, supplier_vat_no TEXT, invoice_no TEXT NOT NULL, invoice_date TEXT, net REAL NOT NULL, vat REAL NOT NULL, gross REAL NOT NULL,
  vat_basis TEXT NOT NULL, pay_method TEXT NOT NULL, alloc_basis TEXT, alloc TEXT, entity_id TEXT, branch_id TEXT, dept_id TEXT, vehicle_id TEXT, emp_id TEXT, case_id TEXT, mission_id TEXT, run_id TEXT, leg_id TEXT, file_id TEXT,
  status TEXT NOT NULL, cost_policy TEXT NOT NULL, description TEXT, created_by TEXT, created_at INTEGER, approved_by TEXT, approved_at INTEGER, reject_reason TEXT);
CREATE TABLE IF NOT EXISTS attendance(id TEXT PRIMARY KEY, emp_id TEXT NOT NULL REFERENCES employees(id), clock_in INTEGER NOT NULL, clock_out INTEGER, source TEXT, device_id TEXT, status TEXT NOT NULL DEFAULT 'Open', note TEXT, CHECK(clock_out IS NULL OR clock_out > clock_in));
CREATE TRIGGER IF NOT EXISTS attendance_no_overlap BEFORE INSERT ON attendance BEGIN
  SELECT RAISE(ABORT, 'ATTENDANCE_OVERLAP') WHERE EXISTS (SELECT 1 FROM attendance a WHERE a.emp_id=NEW.emp_id AND a.clock_in < COALESCE(NEW.clock_out, 9e15) AND NEW.clock_in < COALESCE(a.clock_out, 9e15));
END;
CREATE TRIGGER IF NOT EXISTS attendance_no_overlap_u BEFORE UPDATE OF clock_in, clock_out ON attendance BEGIN
  SELECT RAISE(ABORT, 'ATTENDANCE_OVERLAP') WHERE EXISTS (SELECT 1 FROM attendance a WHERE a.id<>NEW.id AND a.emp_id=NEW.emp_id AND a.clock_in < COALESCE(NEW.clock_out, 9e15) AND NEW.clock_in < COALESCE(a.clock_out, 9e15));
END;
CREATE TABLE IF NOT EXISTS breaks(id TEXT PRIMARY KEY, attendance_id TEXT NOT NULL REFERENCES attendance(id), start INTEGER NOT NULL, end INTEGER, paid INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS time_entries(id TEXT PRIMARY KEY, emp_id TEXT NOT NULL REFERENCES employees(id), run_id TEXT, activity TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, source TEXT NOT NULL, CHECK(end > start));
CREATE TRIGGER IF NOT EXISTS time_entries_no_overlap BEFORE INSERT ON time_entries BEGIN
  SELECT RAISE(ABORT, 'TIME_ENTRY_OVERLAP') WHERE EXISTS (SELECT 1 FROM time_entries t WHERE t.emp_id=NEW.emp_id AND t.start < NEW.end AND NEW.start < t.end);
END;
CREATE TABLE IF NOT EXISTS timesheet_days(emp_id TEXT NOT NULL REFERENCES employees(id), date TEXT NOT NULL, status TEXT NOT NULL, submitted_at INTEGER, sup_by TEXT, sup_at INTEGER, hr_by TEXT, hr_at INTEGER, export_id TEXT, snapshot TEXT, PRIMARY KEY(emp_id, date));
CREATE TABLE IF NOT EXISTS cost_versions(id TEXT PRIMARY KEY, scope TEXT NOT NULL, ref_id TEXT NOT NULL, version INTEGER NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, reason TEXT, created_by TEXT, created_at INTEGER, period TEXT, UNIQUE(scope, ref_id, version));
CREATE TRIGGER IF NOT EXISTS cost_versions_locked BEFORE UPDATE OF data ON cost_versions BEGIN SELECT RAISE(ABORT, 'COST_VERSION_LOCKED'); END;
CREATE TABLE IF NOT EXISTS budgets(year INTEGER NOT NULL, month INTEGER NOT NULL, category TEXT NOT NULL, amount REAL NOT NULL, entity_id TEXT NOT NULL DEFAULT '*', branch_id TEXT NOT NULL DEFAULT '*', PRIMARY KEY(year, month, category, entity_id, branch_id));
CREATE TABLE IF NOT EXISTS financing(id TEXT PRIMARY KEY, vehicle_id TEXT REFERENCES vehicles(id), type TEXT NOT NULL, institution TEXT, ref TEXT NOT NULL UNIQUE, start_date TEXT NOT NULL, first_due TEXT NOT NULL,
  day_of_month INTEGER NOT NULL, eom INTEGER NOT NULL DEFAULT 0, freq_months INTEGER NOT NULL DEFAULT 1, n INTEGER NOT NULL, principal REAL NOT NULL, rate REAL NOT NULL, instalment REAL NOT NULL, balloon REAL NOT NULL DEFAULT 0,
  value REAL, deposit REAL, mileage_limit REAL, early_fee_pct REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'Active', file_id TEXT);
CREATE TABLE IF NOT EXISTS finance_payments(id TEXT PRIMARY KEY, agreement_id TEXT NOT NULL REFERENCES financing(id), date TEXT NOT NULL, amount REAL NOT NULL CHECK(amount>0), kind TEXT NOT NULL, ref TEXT, created_by TEXT, note TEXT, authorised_by TEXT);
CREATE TABLE IF NOT EXISTS handovers(id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), leg_id TEXT, case_id TEXT, kind TEXT NOT NULL CHECK(kind IN ('Collection','Handover')), at INTEGER NOT NULL, location_id TEXT,
  releasing_party TEXT NOT NULL, receiving_party TEXT NOT NULL, emp_id TEXT NOT NULL, witness_emp_id TEXT, doc_ref TEXT NOT NULL, id_method TEXT NOT NULL, scanned_code TEXT, id_verified INTEGER NOT NULL, exception TEXT,
  gps_lat REAL, gps_lng REAL, gps_acc REAL, device_id TEXT);
CREATE TABLE IF NOT EXISTS gps_points(id INTEGER PRIMARY KEY AUTOINCREMENT, cid TEXT, run_id TEXT NOT NULL, vehicle_id TEXT NOT NULL, device_id TEXT NOT NULL, emp_id TEXT, at INTEGER NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, acc REAL, speed REAL, recv_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS gps_run ON gps_points(run_id, at);
CREATE UNIQUE INDEX IF NOT EXISTS gps_once ON gps_points(run_id, device_id, at);
CREATE INDEX IF NOT EXISTS gps_cid ON gps_points(cid);
CREATE TABLE IF NOT EXISTS incidents(id TEXT PRIMARY KEY, at INTEGER NOT NULL, vehicle_id TEXT, emp_id TEXT, run_id TEXT, mission_id TEXT, category TEXT NOT NULL, description TEXT NOT NULL, lat REAL, lng REAL, location_note TEXT,
  third_party TEXT, insurer TEXT, police_ref TEXT, est REAL, actual REAL, downtime_h REAL, action TEXT, status TEXT NOT NULL, replacement_run_id TEXT, file_id TEXT, created_by TEXT);
CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY, user_id TEXT, role TEXT, title TEXT NOT NULL, body TEXT, prio TEXT NOT NULL DEFAULT 'Normal', link TEXT, created INTEGER NOT NULL, read_at INTEGER, acked_at INTEGER, delivery TEXT NOT NULL DEFAULT '[]', dedupe_key TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, device_id TEXT, user_id TEXT, emp_id TEXT, type TEXT NOT NULL, run_id TEXT, original_at INTEGER NOT NULL, received_at INTEGER NOT NULL, status TEXT NOT NULL, code TEXT, error TEXT, result TEXT, payload TEXT, attempts INTEGER NOT NULL DEFAULT 1, resolved_by TEXT, resolution TEXT);
CREATE TABLE IF NOT EXISTS exports(id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('payroll','accounting')), batch_ref TEXT NOT NULL UNIQUE, status TEXT NOT NULL, created_by TEXT, created_at INTEGER, lines INTEGER, total REAL, payload TEXT,
  sent_at INTEGER, confirmed_by TEXT, confirmed_at INTEGER, confirm_ref TEXT, confirm_method TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS export_lines(export_id TEXT NOT NULL REFERENCES exports(id), kind TEXT NOT NULL, ref_type TEXT NOT NULL, ref_id TEXT NOT NULL, amount REAL, active INTEGER NOT NULL DEFAULT 1);
CREATE UNIQUE INDEX IF NOT EXISTS export_lines_once ON export_lines(kind, ref_type, ref_id) WHERE active=1;
CREATE TABLE IF NOT EXISTS integration_log(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, system TEXT NOT NULL, direction TEXT NOT NULL, endpoint TEXT, status TEXT NOT NULL, message TEXT, ref TEXT);
CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, user_id TEXT, username TEXT, role TEXT, entity TEXT NOT NULL, ref TEXT, action TEXT NOT NULL,
  before TEXT, after TEXT, reason TEXT, ip TEXT, device TEXT, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'AUDIT_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'AUDIT_IMMUTABLE'); END;
CREATE TABLE IF NOT EXISTS period_locks(month TEXT PRIMARY KEY, status TEXT NOT NULL, locked_by TEXT, locked_at INTEGER, note TEXT, exceptions TEXT);
CREATE TABLE IF NOT EXISTS reminders_sent(key TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS job_runs(job TEXT NOT NULL, at INTEGER NOT NULL, ms INTEGER, result TEXT);
`;

let db = null, depth = 0, dataDir = null;
/** Upgrade databases created by earlier versions (columns added, booking triggers replaced). */
function migrate() {
  const cols = t => { try { return db.prepare('PRAGMA table_info(' + t + ')').all().map(c => c.name); } catch (e) { return []; } };
  const add = (t, c, def) => { const have = cols(t); if (have.length && !have.includes(c)) db.exec('ALTER TABLE ' + t + ' ADD COLUMN ' + c + ' ' + def); };
  add('expenses', 'alloc_basis', 'TEXT'); add('expenses', 'alloc', 'TEXT'); add('bookings', 'actual', 'INTEGER NOT NULL DEFAULT 0'); add('period_locks', 'exceptions', 'TEXT'); add('gps_points', 'cid', 'TEXT'); add('finance_payments', 'note', 'TEXT'); add('finance_payments', 'authorised_by', 'TEXT');
  add('users', 'mfa_last', 'INTEGER');
  [['district', 'TEXT'], ['locality', 'TEXT'], ['sector', 'TEXT'], ['source', 'TEXT'], ['coord_precision', 'TEXT'], ['retired', 'INTEGER NOT NULL DEFAULT 0']].forEach(([c, t]) => add('locations', c, t)); add('users', 'mfa_pending', 'TEXT');
  require('./modules').migrate(add);
  add('runs', 'expected_end', 'INTEGER');
  // funeral scheme mirror: what the Platform needs on the first call (search by NIC or name, arrears, who is covered)
  [['nic', 'TEXT'], ['entry_date', 'TEXT'], ['effective_date', 'TEXT'], ['paid_to', 'TEXT'], ['last_paid', 'TEXT'], ['payment_mode', 'TEXT'], ['members', 'TEXT']].forEach(([c, t]) => add('contracts', c, t)); // projected end of a run that overruns; the planned end itself never moves
  [['client_type', 'TEXT'], ['intake_status', 'TEXT'], ['sfr_id', 'TEXT'], ['sales_by', 'TEXT'], ['caller_name', 'TEXT'], ['caller_phone', 'TEXT'], ['caller_relation', 'TEXT'], ['death_address', 'TEXT'], ['activated_at', 'INTEGER'], ['activated_by', 'TEXT'], ['call_sheet', 'TEXT'], ['loc_token', 'TEXT'], ['loc_token_exp', 'INTEGER']].forEach(([c, t]) => add('cases', c, t));
  [['supplier', 'TEXT'], ['supplier_url', 'TEXT'], ['test_data', 'INTEGER'], ['photo_credit', 'TEXT'], ['photo_credit_url', 'TEXT']].forEach(([c, t]) => add('flower_products', c, t)); [['delivery', 'TEXT'], ['delivery_fee', 'REAL']].forEach(([c, t]) => add('flower_orders', c, t)); add('audit_log', 'hv', 'INTEGER'); add('events', 'received_at', 'INTEGER');
  db.exec('DROP TRIGGER IF EXISTS bookings_no_overlap_ins; DROP TRIGGER IF EXISTS bookings_no_overlap_upd;');
}
/* Places where a death can occur in Mauritius — every public hospital, private clinic and home of rest (server/reference/mu_places.json,
   researched from official lists). Imported once per version of the file: new places are added, existing ones are never
   overwritten (an administrator may have corrected a pin), and a place already on file under another ID only gets its
   district and locality filled in. The demo placeholders that stood for "a clinic" / "a nursing home" are retired from
   the pick lists (still readable on old cases). */
function importPlaces(fromSeed) {
  const f = path.join(__dirname, 'reference', 'mu_places.json'); if (!fs.existsSync(f)) return;
  if (!fromSeed && !db.prepare('SELECT COUNT(*) n FROM users').get().n) return; // database not set up yet: the seed creates its places first, then calls this
  const data = JSON.parse(fs.readFileSync(f, 'utf8')), ver = data.version, done = db.prepare("SELECT v FROM settings WHERE k='places_import'").get();
  if (done && JSON.parse(done.v) === ver) return;
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const existing = db.prepare('SELECT id, name, type FROM locations').all(), byName = new Map(existing.map(l => [norm(l.name), l]));
  const ins = db.prepare('INSERT OR IGNORE INTO locations(id, name, type, lat, lng, address, geofence_m, district, locality, sector, source, coord_precision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  const fill = db.prepare('UPDATE locations SET district=COALESCE(district, ?), locality=COALESCE(locality, ?), sector=COALESCE(sector, ?), source=COALESCE(source, ?) WHERE id=?');
  db.exec('SAVEPOINT places_import'); // works inside the seed's transaction too
  try {
    for (const p of data.places) {
      const same = byName.get(norm(p.name)) || (p.same_as && existing.find(l => l.id === p.same_as));
      if (same) { fill.run(p.district || null, p.locality || null, p.sector || null, p.source_url || null, same.id); continue; }
      ins.run(p.id, p.name, p.type, p.lat, p.lng, p.address || [p.locality, p.district].filter(Boolean).join(', '), p.type === 'Home of rest' ? 100 : 200, p.district || null, p.locality || null, p.sector || null, p.source_url || null, p.coord_precision || null);
    }
    (data.retire || []).forEach(id => db.prepare('UPDATE locations SET retired=1 WHERE id=?').run(id));
    db.prepare("INSERT INTO settings(k, v) VALUES('places_import', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify(ver));
    db.exec('RELEASE places_import');
  } catch (e) { db.exec('ROLLBACK TO places_import'); db.exec('RELEASE places_import'); throw e; }
}
function open(dir, file) {
  dataDir = dir; fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(path.join(dir, 'files'), { recursive: true }); fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  db = new DatabaseSync(path.join(dir, file || 'fleet.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;');
  migrate();
  db.exec(SCHEMA);
  const MOD = require('./modules'); db.exec(MOD.schema());
  db.exec('CREATE TABLE IF NOT EXISTS flower_products(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, description TEXT, price REAL NOT NULL, stock INTEGER, lead_hours REAL NOT NULL DEFAULT 0, visual TEXT, model_file_id TEXT, photo_file_id TEXT, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER)');
  db.exec('CREATE TABLE IF NOT EXISTS flower_orders(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), status TEXT NOT NULL, deliver_to TEXT, deliver_at INTEGER, card TEXT, note TEXT, total REAL, ordered_by TEXT, ordered_at INTEGER, ordered_for TEXT, cancel_reason TEXT, delivered_at INTEGER, delivered_by TEXT, received_by TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS flower_order_lines(id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES flower_orders(id), product_id TEXT, name TEXT, qty INTEGER NOT NULL, unit_price REAL NOT NULL, ribbon TEXT, reserved INTEGER NOT NULL DEFAULT 0)');
  db.exec('CREATE TABLE IF NOT EXISTS transfer_requests(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), from_loc TEXT, to_loc TEXT, wanted_at INTEGER, note TEXT, status TEXT NOT NULL, requested_by TEXT, requested_at INTEGER, allocated_by TEXT, allocated_at INTEGER, run_id TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS sfr_visits(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), emp_id TEXT NOT NULL, location_id TEXT, time_in INTEGER NOT NULL, time_out INTEGER, in_lat REAL, in_lng REAL, in_dist_m INTEGER, out_lat REAL, out_lng REAL, out_dist_m INTEGER, device_id TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS morgue_events(id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), kind TEXT NOT NULL, at INTEGER NOT NULL, user_id TEXT, username TEXT, data TEXT, note TEXT); CREATE INDEX IF NOT EXISTS morgue_case ON morgue_events(case_id)');
  db.exec('CREATE TABLE IF NOT EXISTS planner_state(key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT)'); // Fleet Planner: shared by every browser and user
  db.exec('CREATE TABLE IF NOT EXISTS login_failures(user_id TEXT NOT NULL, ip TEXT NOT NULL, failed INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, last_at INTEGER, PRIMARY KEY(user_id, ip))');
  migrate();
  // cases created before the intake process existed are treated as active cases sorted by contract
  db.exec("UPDATE cases SET intake_status='Active', client_type=COALESCE(client_type, CASE WHEN contract_no IS NOT NULL THEN 'Scheme' ELSE 'Invoice' END) WHERE intake_status IS NULL");
  // one transport base for every vehicle, not tied to any branch (the client's yard at Pointe aux Sables); the pin is approximate until set in Settings → Locations
  db.prepare("INSERT OR IGNORE INTO locations(id, name, type, lat, lng, address, geofence_m) VALUES('BASE-PAS', 'Elie & Sons base — Pointe aux Sables', 'Base', -20.1690, 57.4680, 'Pointe aux Sables (approximate position — set the exact pin)', 200)").run();
  db.prepare("INSERT OR IGNORE INTO settings(k, v) VALUES('transport_base', '\"BASE-PAS\"')").run();
  importPlaces();
  MOD.ensure(module.exports); // reference data of the operations modules (price list, chapels, store items…), idempotent
  return db;
}
const conv = p => p.map(v => v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : (v !== null && typeof v === 'object' ? JSON.stringify(v) : v));
const all = (sql, ...p) => db.prepare(sql).all(...conv(p)).map(r => Object.assign({}, r));
const one = (sql, ...p) => { const r = db.prepare(sql).get(...conv(p)); return r ? Object.assign({}, r) : null; };
const run = (sql, ...p) => db.prepare(sql).run(...conv(p));
function insert(table, obj) {
  const k = Object.keys(obj); run('INSERT INTO ' + table + '(' + k.join(',') + ') VALUES(' + k.map(() => '?').join(',') + ')', ...k.map(x => obj[x])); return obj;
}
function update(table, id, obj, key) {
  const k = Object.keys(obj); if (!k.length) return; run('UPDATE ' + table + ' SET ' + k.map(x => x + '=?').join(',') + ' WHERE ' + (key || 'id') + '=?', ...k.map(x => obj[x]), id);
}
/** Serialised write transaction (BEGIN IMMEDIATE takes the write lock; nested calls use savepoints). */
function tx(fn) {
  const sp = 'sp' + depth;
  if (depth === 0) db.exec('BEGIN IMMEDIATE'); else db.exec('SAVEPOINT ' + sp);
  depth++;
  try { const r = fn(); depth--; if (depth === 0) db.exec('COMMIT'); else db.exec('RELEASE ' + sp); flushAudit(); return r; }
  catch (e) { depth--; try { if (depth === 0) db.exec('ROLLBACK'); else db.exec('ROLLBACK TO ' + sp + '; RELEASE ' + sp); } catch (e2) { } flushAudit(); throw translate(e); }
}
function translate(e) {
  if (e instanceof AppError) return e;
  const m = String(e && e.message || e);
  if (m.includes('BOOKING_CONFLICT')) return new AppError(409, 'BOOKING_CONFLICT', 'The vehicle or employee is already booked for an overlapping period (database constraint).');
  if (m.includes('TIME_ENTRY_OVERLAP')) return new AppError(409, 'TIME_ENTRY_OVERLAP', 'Overlapping working-time records for the same employee are not permitted.');
  if (m.includes('ATTENDANCE_OVERLAP')) return new AppError(409, 'ATTENDANCE_OVERLAP', 'Overlapping attendance records for the same employee are not permitted.');
  if (m.includes('AUDIT_IMMUTABLE')) return new AppError(403, 'AUDIT_IMMUTABLE', 'Audit records cannot be changed or deleted.');
  if (m.includes('COST_VERSION_LOCKED')) return new AppError(409, 'COST_VERSION_LOCKED', 'Approved cost versions are locked.');
  if (m.includes('UNIQUE constraint failed: export_lines')) return new AppError(409, 'ALREADY_EXPORTED', 'One or more records have already been included in an active export batch.');
  if (m.includes('UNIQUE constraint')) return new AppError(409, 'DUPLICATE', 'Duplicate record: ' + m.replace(/^.*UNIQUE constraint failed: /, ''));
  if (m.includes('CHECK constraint')) return new AppError(400, 'INVALID', 'Invalid value: ' + m.replace(/^.*CHECK constraint failed: /, ''));
  if (m.includes('FOREIGN KEY')) return new AppError(400, 'INVALID_REFERENCE', 'Referenced record does not exist.');
  return e;
}
function nextNo(key, prefix, width) {
  const r = one('SELECT n FROM counters WHERE k=?', key); const n = (r ? r.n : 0) + 1;
  if (r) run('UPDATE counters SET n=? WHERE k=?', n, key); else run('INSERT INTO counters(k,n) VALUES(?,?)', key, n);
  return prefix + String(n).padStart(width || 4, '0');
}
function setting(k, dflt) { const r = one('SELECT v FROM settings WHERE k=?', k); return r ? JSON.parse(r.v) : dflt; }
function setSetting(k, v) { run('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, JSON.stringify(v)); }
/** Append-only, hash-chained audit entry. Version 2 rows cover every stored field (user name, role, IP address and device included).
   With AUDIT_KEY set (keep it outside the data folder and its backups) rows are version 3: an HMAC that cannot be recomputed by someone
   who can only edit the database. Version 1 rows from earlier releases are still verified with their original formula. */
const fieldsOf = (prev, r) => JSON.stringify([prev, r.at, r.user_id, r.username, r.role, r.entity, r.ref, r.action, r.before, r.after, r.reason, r.ip, r.device]);
const hashV1 = (prev, r) => sha256(prev + '|' + [r.at, r.user_id, r.entity, r.ref, r.action, r.before, r.after, r.reason].join('|'));
const hashV2 = (prev, r) => sha256(fieldsOf(prev, r));
const hashV3 = (prev, r) => require('crypto').createHmac('sha256', process.env.AUDIT_KEY || '').update(fieldsOf(prev, r)).digest('hex');
const hashOf = (prev, r) => r.hv === 3 ? hashV3(prev, r) : r.hv === 2 ? hashV2(prev, r) : hashV1(prev, r);
const pendingAudit = [];
function audit(ctx, entity, ref, action, before, after, reason) {
  const last = one('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1');
  const row = { at: (ctx && ctx.now) || Date.now(), user_id: ctx && ctx.user ? ctx.user.id : 'system', username: ctx && ctx.user ? ctx.user.username : 'system', role: ctx && ctx.user ? ctx.user.role : 'system', entity, ref: ref == null ? null : String(ref), action,
    before: before == null ? null : JSON.stringify(before), after: after == null ? null : JSON.stringify(after), reason: reason || null, ip: ctx && ctx.ip || null, device: ctx && ctx.device || null, prev_hash: last ? last.hash : 'GENESIS', hv: process.env.AUDIT_KEY ? 3 : 2 };
  row.hash = hashOf(row.prev_hash, row);
  insert('audit_log', row);
}
/** Audit entry that must survive a rolled-back transaction (refused attempts): written now outside a transaction, else after it ends. */
function auditAlways(ctx, entity, ref, action, before, after, reason) {
  if (depth === 0) return audit(ctx, entity, ref, action, before, after, reason);
  pendingAudit.push([Object.assign({}, ctx, { now: (ctx && ctx.now) || Date.now() }), entity, ref, action, before, after, reason]);
}
function flushAudit() { while (depth === 0 && pendingAudit.length) { const a = pendingAudit.shift(); try { audit(...a); } catch (e) { console.error('[audit]', e.message); } } }
function verifyAuditChain() {
  let prev = 'GENESIS', n = 0;
  for (const r of db.prepare('SELECT * FROM audit_log ORDER BY id').iterate()) {
    if (r.hv === 3 && !process.env.AUDIT_KEY) return { ok: false, brokenAt: r.id, checked: n, reason: 'AUDIT_KEY is required to verify keyed audit records' };
    const h = hashOf(prev, r);
    if (r.prev_hash !== prev || r.hash !== h) return { ok: false, brokenAt: r.id, checked: n };
    prev = r.hash; n++;
  }
  return { ok: true, checked: n };
}
const J = (s, d) => { try { return s == null ? d : JSON.parse(s); } catch (e) { return d; } };
module.exports = { importPlaces, open, all, one, run, insert, update, tx, nextNo, setting, setSetting, audit, auditAlways, verifyAuditChain, J, get db() { return db; }, get dataDir() { return dataDir; }, translate };
