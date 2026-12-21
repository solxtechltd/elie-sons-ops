#!/usr/bin/env node
'use strict';
/* Places of death — every public hospital, private clinic and home of rest in Mauritius (server/reference/mu_places.json).
   Checks the list itself, the import (fresh database, existing database, run twice) and, when Playwright is available,
   the first-call picker: only the chosen kind, grouped by district, searchable by name or town.
   Usage: node --no-warnings tests/regression_places.js */
process.env.LOGIN_RATE_LIMIT = '1000';
const fs = require('fs'), path = require('path'), os = require('os');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-places-')), PW = 'ElieSons2026', results = [];
const FILE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'server', 'reference', 'mu_places.json'), 'utf8'));
async function test(ref, name, fn) {
  let pass = false, actual;
  try { const r = await fn(); pass = r.pass; actual = r.actual; } catch (e) { actual = 'ERROR ' + e.message.split('\n')[0]; if (process.env.DEBUG) console.error(e); }
  results.push({ ref, pass }); console.log((pass ? '✓ ' : '✗ ') + ref + ' ' + name + (pass ? '' : ' → ' + actual));
}
const inMauritius = p => (p.lat > -20.56 && p.lat < -19.95 && p.lng > 57.28 && p.lng < 57.83) || (p.lat > -19.80 && p.lat < -19.65 && p.lng > 63.30 && p.lng < 63.52) || (p.lat > -10.5 && p.lat < -10.3 && p.lng > 56.5 && p.lng < 56.7);
const fold = s => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

(async () => {
  await test('PL-01', 'The list: every entry has a unique id and name, a known type, a district, a source and a position in Mauritius', async () => {
    const P = FILE.places, bad = [], TYPES = ['Hospital', 'Private clinic', 'Home of rest'];
    const ids = new Set(), names = new Set();
    P.forEach(p => {
      if (ids.has(p.id)) bad.push('duplicate id ' + p.id); ids.add(p.id);
      const k = fold(p.name) + '|' + fold(p.locality || ''); if (names.has(k)) bad.push('duplicate ' + p.name); names.add(k);
      if (!TYPES.includes(p.type)) bad.push(p.id + ' type ' + p.type);
      if (!p.district) bad.push(p.id + ' no district');
      if (!p.source_url) bad.push(p.id + ' no source');
      if (!(typeof p.lat === 'number' && typeof p.lng === 'number' && inMauritius(p))) bad.push(p.id + ' position ' + p.lat + ',' + p.lng);
    });
    const n = t => P.filter(p => p.type === t).length;
    return { pass: !bad.length && n('Hospital') >= 10 && n('Private clinic') >= 10 && n('Home of rest') >= 10, actual: n('Hospital') + ' hospitals, ' + n('Private clinic') + ' clinics, ' + n('Home of rest') + ' homes · ' + bad.slice(0, 8).join('; ') };
  });

  const srv = require('../server/server').start({ dataDir: DATA, port: 0, quiet: true, scheduler: false });
  await new Promise(r => srv.once('listening', r)); const BASE = 'http://127.0.0.1:' + srv.address().port, D = require('../server/db');

  await test('PL-02', 'Fresh database: all places imported once, the demo hospitals are not duplicated, the placeholder clinic and nursing home are retired', async () => {
    const all = D.all('SELECT * FROM locations'), types = ['Hospital', 'Private clinic', 'Home of rest'], places = all.filter(l => types.includes(l.type));
    const dup = Object.entries(places.reduce((m, l) => { const k = fold(l.name); m[k] = (m[k] || 0) + 1; return m; }, {})).filter(([, n]) => n > 1).map(([k]) => k);
    const retired = D.all("SELECT id FROM locations WHERE retired=1").map(x => x.id).sort().join(',');
    const missing = FILE.places.filter(p => !all.some(l => fold(l.name) === fold(p.name) || l.id === p.same_as)).map(p => p.name);
    return { pass: !dup.length && !missing.length && retired === (FILE.retire || []).slice().sort().join(',') && D.setting('places_import') === FILE.version, actual: 'dup ' + dup.join(';') + ' missing ' + missing.slice(0, 5).join(';') + ' retired ' + retired };
  });

  await test('PL-03', 'Existing database: importing again (new version of the file) adds nothing twice and never overwrites a corrected pin', async () => {
    const one = D.one("SELECT id, lat, lng FROM locations WHERE type='Private clinic' AND retired=0 ORDER BY id LIMIT 1");
    D.update('locations', one.id, { lat: one.lat + 0.001 }); // an administrator corrected the pin
    const before = D.one('SELECT COUNT(*) n FROM locations').n;
    D.setSetting ? D.setSetting('places_import', 'older') : D.run("UPDATE settings SET v='\"older\"' WHERE k='places_import'");
    D.importPlaces(); D.importPlaces();
    const after = D.one('SELECT COUNT(*) n FROM locations').n, kept = D.one('SELECT lat FROM locations WHERE id=?', one.id).lat;
    return { pass: after === before && Math.abs(kept - (one.lat + 0.001)) < 1e-9 && D.setting('places_import') === FILE.version, actual: before + ' → ' + after + ' pin kept ' + (Math.abs(kept - (one.lat + 0.001)) < 1e-9) };
  });

  await test('PL-04', 'Reference data sent to the screens carries district and locality; retired places are flagged', async () => {
    const tok = (await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'platform', password: PW }) })).json()).token;
    const ref = await (await fetch(BASE + '/api/ref', { headers: { authorization: 'Bearer ' + tok } })).json();
    const hosp = ref.locations.filter(l => l.type === 'Hospital' && !l.retired), withDistrict = hosp.filter(l => l.district).length;
    const ret = ref.locations.filter(l => l.retired).map(l => l.id).sort().join(',');
    return { pass: hosp.length >= 10 && withDistrict === hosp.length && ret === (FILE.retire || []).slice().sort().join(','), actual: hosp.length + ' hospitals, ' + withDistrict + ' with district, retired ' + ret };
  });

  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { console.log('Playwright not available — picker check skipped.'); }
  if (chromium) await test('PL-05', 'First call: the picker shows only the chosen kind, grouped by district, and the search finds a place by town', async () => {
    const b = await chromium.launch(), p = await (await b.newContext({ viewport: { width: 1300, height: 900 } })).newPage(), errs = []; p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE + '/erp/'); await p.fill('input[name=username]', 'platform'); await p.fill('input[name=password]', PW); await p.click('#loginForm button'); await p.waitForSelector('#app:not([hidden])');
    await p.goto(BASE + '/erp/#/operations/intake'); await p.waitForSelector('[data-fc=no]'); await p.click('[data-fc=no]');
    await p.click('.fc-seg[data-seg=place_kind] button[data-v="Hospital"]'); await p.waitForSelector('select[data-k=loc_deceased]');
    const ids = await p.$$eval('select[data-k=loc_deceased] option', o => o.map(x => x.value).filter(Boolean)), groups = await p.$$eval('select[data-k=loc_deceased] optgroup', g => g.length);
    const ref = D.all("SELECT id, type FROM locations"), onlyHosp = ids.every(id => (ref.find(l => l.id === id) || {}).type === 'Hospital');
    await p.fill('#fcPlaceQ', 'candos'); await p.waitForTimeout(200);
    const picked = await p.$eval('select[data-k=loc_deceased]', s => s.options[s.selectedIndex] ? s.options[s.selectedIndex].text : '');
    await p.click('.fc-seg[data-seg=place_kind] button[data-v="Home of rest"]'); await p.waitForTimeout(300);
    const homes = await p.$$eval('select[data-k=loc_deceased] option', o => o.map(x => x.value).filter(Boolean)), onlyHomes = homes.length > 0 && homes.every(id => ['Home of rest', 'Nursing home'].includes((ref.find(l => l.id === id) || {}).type));
    await b.close();
    return { pass: ids.length >= 10 && onlyHosp && groups >= 3 && /Victoria/i.test(picked) && onlyHomes && !errs.length, actual: [ids.length, onlyHosp, groups, picked, homes.length, onlyHomes, errs.join(';')].join(' | ') };
  });

  srv.close(); const ok = results.filter(r => r.pass).length; console.log('\n' + ok + '/' + results.length + ' passed'); process.exit(ok === results.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
