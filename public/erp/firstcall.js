/* Elie & Sons — First call (the Platform or myT takes the call). Starts the case the way ERP 001 laid it out:
   1 scheme client? → 2 find the client and who passed away → 3 the deceased → 4 the caller → 5 case created.
   Everything is saved on the server through POST /api/intake; Sales and the heads of Operations, Fleet and QC are alerted at once.
   The call sheet stays editable afterwards from the case (Amend call sheet). */
'use strict';
(() => {
  const STEPS = ['Scheme client', 'Find client', 'The deceased', 'Caller', 'Case created'];
  const blank = () => ({ step: 1, scheme: null, member: null, results: [], q: '', at: Date.now(), d: { death_place: 'Mauritius' }, created: null });
  let F = blank(), opts = {}, timer = null;
  const val = k => F.d[k] == null ? '' : F.d[k];
  const set = (k, v) => { if (v === '' || v == null || v === false) delete F.d[k]; else F.d[k] = v; };
  const seg = (k, list, help) => `<div class="fc-seg" data-seg="${E(k)}">${list.map(o => { const v = Array.isArray(o) ? o[0] : o, l = Array.isArray(o) ? o[1] : o; return `<button type="button" class="${String(val(k)) === String(v) ? 'on' : ''}" data-v="${E(v)}">${E(T(l))}</button>`; }).join('')}</div>${help ? `<span class="note">${E(help)}</span>` : ''}`;
  const inp = (k, l, o) => { o = o || {}; return `<label class="f ${o.w || ''}">${E(T(l))}${o.req ? ' *' : ''}${o.badge ? ` <span class="b info">${E(T(o.badge))}</span>` : ''}<input data-k="${E(k)}" type="${o.t || 'text'}" value="${E(val(k))}"${o.ph ? ` placeholder="${E(o.ph)}"` : ''}${o.max ? ` max="${E(o.max)}"` : ''}></label>`; };
  const sel = (k, l, list, o) => { o = o || {}; return `<label class="f ${o.w || ''}">${E(T(l))}<select data-k="${E(k)}"><option value="">—</option>${list.map(x => Array.isArray(x) ? opt(x[0], x[1], val(k)) : opt(x, x, val(k))).join('')}</select>${o.help ? `<span class="note">${E(o.help)}</span>` : ''}</label>`; };
  /* place of death: only the kind chosen (hospital, clinic or home of rest), grouped by district, with a search on name and town */
  const PLACE_TYPES = { Hospital: ['Hospital'], Clinic: ['Private clinic'], 'Home of rest': ['Home of rest', 'Nursing home'] };
  const fold = v => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const placesFor = kind => (S.ref.locations || []).filter(l => (PLACE_TYPES[kind] || [].concat(...Object.values(PLACE_TYPES))).includes(l.type) && !l.retired)
    .sort((a, b) => (a.district || '~').localeCompare(b.district || '~') || a.name.localeCompare(b.name));
  function placeOptions(list, query) {
    const qq = fold(query).trim(), hit = l => !qq || fold(l.name + ' ' + (l.locality || '') + ' ' + (l.district || '')).includes(qq), groups = new Map();
    list.filter(hit).forEach(l => { const g = l.district || T('Other'); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(l); });
    return `<option value="">${E(qq ? T('Choose from the matches') : '—')}</option>` + [...groups].map(([g, ls]) => `<optgroup label="${E(g)}">${ls.map(l => opt(l.id, l.name + (l.locality && !fold(l.name).includes(fold(l.locality)) ? ' — ' + l.locality : ''), val('loc_deceased'))).join('')}</optgroup>`).join('')
      + (groups.size ? '' : `<option value="" disabled>${E(T('No match — leave it empty and write it under details'))}</option>`);
  }
  function placePicker(kind) {
    const list = placesFor(kind), label = { Hospital: 'Hospital', Clinic: 'Private clinic', 'Home of rest': 'Home of rest' }[kind] || 'Hospital, clinic or home of rest';
    return `<label class="f w2">${E(T(label))} <span class="note">(${list.length})</span><input id="fcPlaceQ" type="search" autocomplete="off" placeholder="${E(T('Type a name or a town to search'))}" value="${E(F.placeQ || '')}">
      <select data-k="loc_deceased">${placeOptions(list, F.placeQ)}</select><span class="note">${E(T('Not in the list? Leave it empty and write it under details.'))}</span></label>`;
  }
  const q = (label, body) => `<div class="fc-q"><div class="fc-ql">${E(T(label))}</div>${body}</div>`;
  const today = () => new Date().toISOString().slice(0, 10);
  const owing = s => s && s.months_outstanding > 0;
  // the scheme is administered in a separate system: the first call only notes the FS number and hands the case over
  // simpler screens (testing): fields that are not needed on most calls fold under "More details"
  const SIMPLE = () => !!(S.me && S.me.simpleUi);
  const more = (html, open) => SIMPLE() ? `<details class="fc-more"${open ? ' open' : ''}><summary>${E(T('More details'))}</summary><div class="fg">${html}</div></details>` : `<div class="fg">${html}</div>`;
  const EXT = () => !!(opts.scheme_system && opts.scheme_system.external), SYS = () => (opts.scheme_system && opts.scheme_system.name) || T('the scheme system');

  function steps() {
    return `<ol class="fc-steps">${STEPS.map((s, i) => { const n = i + 1, skip = n === 2 && F.scheme === false; return `<li class="${n === F.step ? 'on' : n < F.step ? 'done' : ''}${skip ? ' skip' : ''}"><span class="dot">${n < F.step && !skip ? '✓' : n}</span><span>${E(T(n === 2 && EXT() ? 'Scheme details' : s))}</span></li>`; }).join('')}</ol>`;
  }
  function head() {
    return `<div class="bar fc-head"><h3 style="margin:0">${E(T('First call'))}</h3><div class="fc-pills">${F.created ? `<span class="fc-pill"><small>${E(T('Case'))}</small>${E(F.created.id)}</span>` : ''}<span class="fc-pill"><small>${E(T('Call received'))}</small>${E(fdt(F.at))}</span><span class="fc-pill"><small>${E(T('Taken by'))}</small>${E(S.me.employee ? S.me.employee.name : S.me.username)}</span>
      <label class="fc-pill"><small>${E(T('Received by'))}</small><select data-k="call_source">${(opts.call_source || []).map(x => opt(x, T(x), val('call_source'))).join('')}</select></label></div></div>`;
  }
  /* 1 — scheme client? */
  function step1() {
    return `<h3>${E(T('Is the deceased a Funeral Scheme client?'))}</h3><div class="fc-choice">
      <button type="button" class="fc-opt" data-fc="yes"><b>${E(T('Yes'))}</b><span>${E(EXT() ? T('Handed to') + ' ' + SYS() + ' ' + T('after the call') : T('Find the client in the scheme'))}</span></button>
      <button type="button" class="fc-opt" data-fc="no"><b>${E(T('No'))}</b><span>${E(T('Continue without the scheme'))}</span></button></div>`;
  }
  /* 2 — find the scheme client, then who passed away */
  function tile(k, v, d, bad) { return `<div class="fc-tile${bad ? ' bad' : ''}"><div class="k">${E(T(k))}</div><div class="v">${E(v || '—')}</div>${d ? `<div class="d">${E(d)}</div>` : ''}</div>`; }
  function record(s) {
    const m = s.months_outstanding;
    return `<div class="fc-banner ${s.status === 'Active' && !owing(s) ? 'ok' : 'warn'}"><div><b>${E(s.holder)}</b><span>${E(s.plan || '')} · ${E(T(s.status || ''))}</span></div><b>${E(s.no)}</b></div>
      <div class="fc-tiles">${tile('Date of entry', s.entry_date && fd(s.entry_date))}${tile('Effective date', s.effective_date && fd(s.effective_date))}${tile('Plan', s.plan)}
        ${tile('Paid up to', s.paid_to ? new Date(s.paid_to + '-01T00:00').toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : null, m == null ? T('Not in the scheme mirror') : m ? m + ' ' + T(m === 1 ? 'month outstanding' : 'months outstanding') : T('No arrears'), owing(s))}
        ${tile('Payment mode', s.payment_mode)}</div>
      ${owing(s) ? `<div class="iss warn"><b>${E(T('Arrears'))}</b> · ${E(T('Sales must check the outstanding contributions before the funeral process starts.'))}</div>` : ''}
      ${q('Who passed away?', `<div class="fc-members">${s.members.map((x, i) => `<label class="fc-mem${F.member === i ? ' on' : ''}"><input type="radio" name="fcMem" value="${i}"${F.member === i ? ' checked' : ''}> <b>${E(x.name)}</b> <span class="note">${E([T(x.rel || ''), x.nic].filter(Boolean).join(' · '))}</span></label>`).join('')}
        <label class="fc-mem${F.member === -1 ? ' on' : ''}"><input type="radio" name="fcMem" value="-1"${F.member === -1 ? ' checked' : ''}> ${E(T('Someone not listed on this contract'))}</label></div>`)}`;
  }
  function step2() {
    if (EXT()) return `<h3>${E(T('Scheme client'))}</h3>
      <div class="iss">${E(T('The contract, arrears and plan are checked in'))} <b>${E(SYS())}</b>. ${E(T('Note what the family can tell you; the case is sent there when you register the call.'))}</div>
      <div class="fg">${inp('fs_number', 'FS number (if the family has it)', { ph: 'FS-000123' })}${inp('scheme_holder', 'Contract holder', { w: 'w2' })}${inp('scheme_member', 'Covered member who passed away', { w: 'w2' })}</div>
      <div class="bar fc-act"><button type="button" class="btn" data-fc="back">${E(T('Back'))}</button><button type="button" class="btn pri" data-fc="next2">${E(T('Next'))}</button></div>`;
    return `<h3>${E(T('Find the scheme client'))}</h3>
      <label class="f">${E(T('Search'))}<input id="fcQ" type="search" placeholder="${E(T('Name, NIC or FS number'))}" value="${E(F.q)}" autocomplete="off"></label>
      <div id="fcRes">${results()}</div>
      ${F.scheme ? record(F.scheme) : ''}
      <div class="bar fc-act"><button type="button" class="btn" data-fc="back">${E(T('Back'))}</button><button type="button" class="btn pri" data-fc="next2"${F.scheme && F.member != null ? '' : ' disabled'}>${E(T('Next'))}</button></div>`;
  }
  function results() {
    if (F.scheme || F.q.trim().length < 2) return '';
    if (!F.results.length) return `<p class="note">${E(T('No scheme client found.'))} <button type="button" class="btn sm" data-fc="no">${E(T('Continue without the scheme'))}</button></p>`;
    return `<div class="fc-results">${F.results.map((r, i) => `<button type="button" data-fc="pick" data-i="${i}"><b>${E(r.holder)}</b><span>${E(r.no)} · ${E(r.plan || '')} · ${E(r.members.map(m => m.name).join(', '))}</span></button>`).join('')}</div>`;
  }
  /* 3 — the deceased */
  function step3() {
    const abroad = val('death_place') === 'Outside Mauritius', kind = val('place_kind');
    const fromScheme = F.scheme && F.member >= 0;
    return `<h3>${E(T('The deceased'))}</h3>
      <div class="fg">${inp('deceased', 'Name of deceased', { req: true, w: 'w2', badge: fromScheme ? 'From scheme' : '' })}${inp('nic', 'NIC number', { ph: 'A0101601234567', badge: fromScheme && val('nic') ? 'From scheme' : '' })}${inp('dod', 'Date of death', { t: 'date', max: today() })}</div>
      ${more(inp('maiden_name', 'Maiden name') + inp('deceased_address', 'Address of deceased', { w: 'w2' }), val('maiden_name') || val('deceased_address'))}
      ${q('Cause of death', seg('cause', opts.cause || []))}
      ${q('Place of death', seg('death_place', opts.death_place || []) + (abroad
        ? `<div class="iss warn"><b>${E(T('Repatriation required'))}</b></div><div class="fg">${inp('death_country', 'Country')}${inp('place_detail', 'Location', { ph: T('City, hospital or address'), w: 'w2' })}${inp('repatriation_detail', 'Repatriation details', { w: 'w3' })}</div>`
        : `${seg('place_kind', opts.place_kind || [])}<div class="fg">${kind && kind !== 'Residence' ? placePicker(kind) : ''}${inp('place_detail', kind === 'Residence' ? 'Address and directions' : 'Details (ward, room, directions)', { w: kind && kind !== 'Residence' ? '' : 'w3' })}</div>`))}
      ${q('Doctor to certify the death?', seg('doc', [['Yes', 'Yes'], ['No', 'No']]) + (val('doc') === 'Yes' ? `<div class="fg">${inp('doctor_name', 'Name of doctor', { w: 'w2' })}</div>` : val('doc') === 'No'
        ? `<div class="fc-ql sub">${E(T('Elie & Sons doctor to certify?'))}</div>${seg('esdoc', [['Yes', 'Yes'], ['No', 'No']])}${val('esdoc') === 'Yes' ? `<p class="note">${E(T('The Elie & Sons doctor will certify.'))}</p>` : val('esdoc') === 'No' ? `<div class="iss warn">${E(T('No doctor arranged — follow up.'))}</div>` : ''}` : ''))}
      <p class="err" id="fcErr3"></p>
      <div class="bar fc-act"><button type="button" class="btn" data-fc="back">${E(T('Back'))}</button><button type="button" class="btn pri" data-fc="next3">${E(T('Next'))}</button></div>`;
  }
  /* 4 — the caller */
  function step4() {
    const types = [['Invoice', 'Invoice client'], ['Quotation', 'Quotation'], ['Repatriation', 'Repatriation'], ['Not yet deceased', 'Not yet deceased']];
    return `<h3>${E(T('Caller'))}</h3>
      <div class="fg">${inp('contact_name', 'Contact person', { w: 'w2' })}${inp('tel1', 'Telephone 1', { t: 'tel' })}${SIMPLE() ? '' : inp('tel2', 'Telephone 2', { t: 'tel' }) + inp('tel_more', 'Other numbers', { ph: T('separate with commas'), w: 'w2' })}</div>
      <label class="f" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" data-k="no_caller"${val('no_caller') ? ' checked' : ''}> ${E(T('Caller did not give a name or number (explain in the notes)'))}</label>
      ${q('Relationship to the deceased', seg('relationship', opts.relationship || []))}
      ${SIMPLE() ? '' : `<div class="fg">${inp('contact_address', 'Address of contact', { w: 'w3' })}</div>`}
      ${F.scheme ? '' : q('Client type', seg('client_type', types, T('Leave empty if not known yet: Sales will sort the case.')))}
      ${SIMPLE() ? more(inp('tel2', 'Telephone 2', { t: 'tel' }) + inp('tel_more', 'Other numbers', { ph: T('separate with commas'), w: 'w2' }) + inp('contact_address', 'Address of contact', { w: 'w3' }) + sel('coordinator', 'Coordinator', opts.coordinators || []) + inp('coordinator_at', 'Time coordinator informed', { t: 'time' }) + sel('branch_id', 'Branch', (S.ref.branches || []).map(b => [b.id, b.name])), val('tel2') || val('tel_more') || val('contact_address') || val('coordinator'))
        : `<div class="fg">${sel('coordinator', 'Coordinator', opts.coordinators || [])}${inp('coordinator_at', 'Time coordinator informed', { t: 'time' })}${sel('branch_id', 'Branch', (S.ref.branches || []).map(b => [b.id, b.name]))}</div>`}
      <label class="f">${E(T('Notes for Sales'))}<textarea data-k="notes" rows="3">${E(val('notes'))}</textarea></label>
      <p class="err" id="fcErr4"></p>
      <div class="bar fc-act"><button type="button" class="btn" data-fc="back">${E(T('Back'))}</button><button type="button" class="btn pri" data-fc="create">${E(T('Create case'))}</button></div>`;
  }
  /* 5 — created */
  function step5() {
    const c = F.created, d = c.body;
    const row = (k, v) => v ? tile(k, v) : '';
    return `<div class="bar" style="justify-content:flex-start;gap:10px"><span class="fc-okdot">✓</span><h3 style="margin:0">${E(T('Case created'))} — ${E(c.id)}</h3></div>
      <p class="note">${E(T('Sales, the coordinator and the heads of Operations, Fleet and QC have been alerted. The coordinator assigns the SFR.'))}${d.client_type === 'Scheme' && EXT() ? ' ' + E(T('The case has been sent to')) + ' ' + E(SYS()) + ' ' + E(T('for the contract, arrears and plan.')) : ''}</p>
      <div class="fc-sum"><h4>${E(T('Scheme'))}</h4><div class="fc-tiles">${d.client_type === 'Scheme' && EXT() ? row('FS number', d.fs_number || T('Not given')) + row('Contract holder', d.scheme_holder) + row('Checked in', SYS()) : d.fs_number ? row('FS number', d.fs_number) + row('Plan', d.scheme_plan) + row('Arrears', d.scheme_arrears || T('None')) : row('Scheme client', T('No')) + row('Client type', T(d.client_type || 'To sort'))}</div>
        <h4>${E(T('The deceased'))}</h4><div class="fc-tiles">${row('Name', d.deceased)}${row('Cause of death', T(d.cause || ''))}${row('Place of death', [d.death_place === 'Outside Mauritius' ? d.death_country : d.place_kind, d.place_detail].filter(Boolean).join(' · '))}${row('Doctor', [T(d.doctor_kind || ''), d.doctor_name].filter(Boolean).join(' · '))}</div>
        <h4>${E(T('Caller'))}</h4><div class="fc-tiles">${row('Contact person', d.contact_name)}${row('Telephone', [d.tel1, d.tel2, d.tel_more].filter(Boolean).join(' · '))}${row('Relationship', T(d.relationship || ''))}</div></div>
      <div class="bar fc-act"><button type="button" class="btn" data-fc="again">${E(T('New call'))}</button><a class="btn pri" href="#/operations/cases/${encodeURIComponent(c.id)}">${E(T('Open the case'))}</a></div>`;
  }

  function body() {
    const html = F.step === 1 ? step1() : F.step === 2 ? step2() : F.step === 3 ? step3() : F.step === 4 ? step4() : step5();
    return `<div class="panel fc">${head()}${steps()}<div class="fc-card">${html}</div></div>`;
  }
  async function recent() {
    const mine = await api('GET', '/api/sales').catch(() => ({ cases: [] }));
    return `<div class="panel" style="margin-top:12px"><h3>${E(T('Recent calls'))}</h3>${tbl([['Case', x => `<b>${E(x.id)}</b>`], ['Received', x => fdt(x.registered)], ['Contact', 'caller'], ['Place', x => E(x.place || '—')], ['Sorted as', x => x.client_type ? E(x.client_type) : badge('Pending')], ['SFR', x => E(x.sfr || '—')]], (mine.cases || []).slice(0, 15), { go: x => '#/operations/cases/' + x.id, empty: 'No recent call.' })}</div>`;
  }
  let V = null;
  function draw() { if (!V) return; const box = V.querySelector('#fcBox'); if (box) box.innerHTML = body(); }

  /* the body sent to the server: the same fields as the telephonist's paper sheet */
  function payload() {
    const d = Object.assign({}, F.d), b = {};
    ['deceased', 'dod', 'maiden_name', 'nic', 'deceased_address', 'cause', 'death_place', 'death_country', 'repatriation_detail', 'place_kind', 'loc_deceased', 'place_detail', 'doctor_name', 'contact_name', 'tel1', 'tel2', 'tel_more', 'relationship', 'contact_address', 'coordinator', 'coordinator_at', 'call_source', 'branch_id', 'notes'].forEach(k => { if (d[k]) b[k] = String(d[k]).trim(); });
    if (d.death_place === 'Outside Mauritius') { delete b.place_kind; delete b.loc_deceased; }
    b.doctor_kind = d.doc === 'Yes' ? 'Family doctor' : d.doc === 'No' ? (d.esdoc === 'Yes' ? 'Elie & Sons doctor' : d.esdoc === 'No' ? 'None arranged yet' : undefined) : undefined; if (!b.doctor_kind) delete b.doctor_kind;
    if (d.doc !== 'Yes') delete b.doctor_name;
    if (d.no_caller) b.no_caller = true;
    if (!b.branch_id && S.ref.branches && S.ref.branches[0]) b.branch_id = S.ref.branches[0].id;
    b.call_at = F.at; // milliseconds: the server keeps Mauritius time
    if (F.scheme === 'ext') {
      b.client_type = 'Scheme'; ['fs_number', 'scheme_holder', 'scheme_member'].forEach(k => { if (d[k]) b[k] = String(d[k]).trim(); });
    } else if (F.scheme) {
      const s = F.scheme; b.fs_number = s.no; if (s.plan) b.scheme_plan = s.plan; if (s.entry_date) b.scheme_entry = s.entry_date; if (s.effective_date) b.scheme_effective = s.effective_date; if (s.payment_mode && (opts.scheme_payment_mode || []).includes(s.payment_mode)) b.scheme_payment_mode = s.payment_mode;
      if (s.months_outstanding != null) b.scheme_arrears = s.months_outstanding ? s.months_outstanding + ' month(s)' : 'None';
      if (F.member >= 0 && s.members[F.member]) b.scheme_member = s.members[F.member].name.slice(0, 120); else b.scheme_comment = 'The deceased is not listed on this contract — Sales to check cover.';
    } else if (d.client_type) { if (d.client_type === 'Not yet deceased') b.not_yet_deceased = true; else b.client_type = d.client_type; }
    return b;
  }
  async function create() {
    const err = V.querySelector('#fcErr4'), btn = V.querySelector('[data-fc=create]'); err.textContent = ''; btn.disabled = true;
    const b = payload();
    try { const r = await api('POST', '/api/intake', b); F.created = { id: r.id, body: Object.assign({}, b, { client_type: b.client_type || (b.not_yet_deceased ? 'Not yet deceased' : b.fs_number ? 'Scheme' : b.death_place === 'Outside Mauritius' ? 'Repatriation' : null) }) }; F.step = 5; FC.dirty = false; draw(); toast(T('Call registered') + ': ' + r.id); }
    catch (e) { err.textContent = errText(e); btn.disabled = false; }
  }
  function check3() {
    const d = F.d, err = V.querySelector('#fcErr3'); let m = '';
    if (!String(d.deceased || '').trim() && d.client_type !== 'Not yet deceased') m = T('Enter the name of the deceased.');
    else if (d.nic && !/^[A-Z][0-9A-Z]{13}$/.test(String(d.nic).toUpperCase().replace(/\s/g, ''))) m = T('The NIC number must have 14 characters and start with a letter.');
    else if (d.dod && d.dod > today()) m = T('The date of death cannot be in the future.');
    else if (d.death_place === 'Outside Mauritius' && !String(d.death_country || '').trim()) m = T('Enter the country where the death occurred.');
    err.textContent = m; return !m;
  }
  function search() {
    clearTimeout(timer); const t = F.q.trim(); if (t.length < 2) { F.results = []; const r = V.querySelector('#fcRes'); if (r) r.innerHTML = ''; return; }
    timer = setTimeout(async () => { try { F.results = await api('GET', '/api/intake/scheme-search?q=' + encodeURIComponent(t)); } catch (e) { F.results = []; } const r = V.querySelector('#fcRes'); if (r && F.q.trim() === t) r.innerHTML = results(); }, 250);
  }
  function wire(V) {
    V.addEventListener('click', ev => {
      const s = ev.target.closest('.fc-seg button'); if (s) { const k = s.parentNode.dataset.seg, v = s.dataset.v; set(k, val(k) === v ? '' : v); if (k === 'death_place' || k === 'place_kind') { set('loc_deceased', ''); F.placeQ = ''; } if (k === 'doc') set('esdoc', ''); FC.dirty = true; draw(); return; }
      const b = ev.target.closest('[data-fc]'); if (!b) return; const a = b.dataset.fc;
      if (a === 'yes' && EXT()) { F.scheme = 'ext'; F.member = null; F.step = 2; draw(); setTimeout(() => { const i = V.querySelector('[data-k=fs_number]'); if (i) i.focus(); }); }
      else if (a === 'yes') { F.scheme = null; F.member = null; F.step = 2; draw(); setTimeout(() => { const i = V.querySelector('#fcQ'); if (i) i.focus(); }); }
      else if (a === 'no') { F.scheme = false; F.member = null; F.step = 3; draw(); }
      else if (a === 'pick') { F.scheme = F.results[+b.dataset.i]; F.member = F.scheme.members.length === 1 ? 0 : null; if (F.member === 0) fillMember(); FC.dirty = true; draw(); }
      else if (a === 'next2') { F.step = 3; draw(); }
      else if (a === 'next3') { if (check3()) { F.step = 4; draw(); } }
      else if (a === 'back') { F.step = F.step === 3 && F.scheme === false ? 1 : F.step === 2 ? 1 : F.step - 1; if (F.step === 1) F.scheme = null; draw(); }
      else if (a === 'create') create();
      else if (a === 'again') { F = blank(); F.d.call_source = defaultSource(); render(); }
    });
    V.addEventListener('input', ev => {
      const el = ev.target; if (el.id === 'fcQ') { F.q = el.value; if (F.scheme) { F.scheme = null; F.member = null; draw(); const i = V.querySelector('#fcQ'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); } search(); return; }
      if (el.id === 'fcPlaceQ') { F.placeQ = el.value; const s = V.querySelector('select[data-k=loc_deceased]'), list = placesFor(val('place_kind'));
        s.innerHTML = placeOptions(list, el.value); const m = [...s.options].filter(o => o.value); if (m.length === 1) { s.value = m[0].value; set('loc_deceased', m[0].value); } return; }
      if (el.dataset.k) { set(el.dataset.k, el.type === 'checkbox' ? el.checked : el.value); FC.dirty = true; }
    });
    V.addEventListener('change', ev => {
      const el = ev.target;
      if (el.name === 'fcMem') { F.member = +el.value; fillMember(); draw(); return; }
      if (el.dataset.k) { set(el.dataset.k, el.type === 'checkbox' ? el.checked : el.value); if (el.dataset.k === 'nic' && el.value) { set('nic', el.value.toUpperCase().replace(/\s/g, '')); } }
    });
  }
  function fillMember() {
    const m = F.scheme && F.member >= 0 && F.scheme.members[F.member];
    if (m) { set('deceased', m.name); if (m.nic) set('nic', m.nic); } else if (F.member === -1) { set('deceased', ''); set('nic', ''); }
  }
  function defaultSource() { const t = new Date().toLocaleTimeString('en-GB', { timeZone: 'Indian/Mauritius', hour: '2-digit', minute: '2-digit', hour12: false }), h = opts.platform_hours || ['08:30', '16:30']; return t >= h[0] && t < h[1] ? 'Platform' : 'myT (after hours)'; }

  const FC = { dirty: false };
  window.addEventListener('beforeunload', e => { if (FC.dirty && F.step < 5) { e.preventDefault(); e.returnValue = ''; } });
  PAGES.intake = async v => {
    opts = await callOptions(); V = v;
    if (F.step === 5 || !F.d.call_source) { if (F.step === 5) F = blank(); F.d.call_source = defaultSource(); }
    v.innerHTML = `<div id="fcBox">${body()}</div><div id="fcRecent"></div>`;
    wire(v.querySelector('#fcBox'));
    recent().then(h => { const r = v.querySelector('#fcRecent'); if (r) r.innerHTML = h; });
  };
})();
