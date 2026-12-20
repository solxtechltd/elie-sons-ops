/* Elie & Sons — Fiche technique (ERP 001 layout): the SFR's form and the operational source of truth of a funeral.
   1 Personal information · 2 Death certificate (and the civil-status document register) · 3 Time planner (free slots of the chapels,
   choir, singer, priest and pandit; vehicle availability read-only, the wanted times go to Dispatch) · 4 Selection of services
   (bilingual, plan entitlements at zero, totals), the client's signature "Lu et approuvé", then Complete.
   Everything is saved on the server (/api/fiches); the server checks every rule and says why when it refuses.
   Routes: #/operations/fiches (list) · /new · /<case id> · /prices (price list) · /facilities (chapels and facilities). */
'use strict';
(() => {
  const TABS = ['Personal information', 'Death certificate', 'Time planner', 'Selection of services'];
  const UI = {
    title: ['Selection of services', 'Sélection des prestations'], sub: ['Choose the services with the family, step by step.', 'Choisissez les prestations avec la famille, étape par étape.'],
    step: ['Step', 'Étape'], prevStep: ['Previous step', 'Étape précédente'], nextStep: ['Next step', 'Étape suivante'],
    one: ['Choose one', 'Un seul choix'], many: ['Tick all that apply', 'Cochez tout ce qui s’applique'], other: ['Other', 'Autre'], otherPh: ['Add another service…', 'Ajouter une autre prestation…'],
    add: ['+ Add', '+ Ajouter'], notes: ['Notes for this step', 'Remarques pour cette étape'], notesPh: ['Family wishes, special instructions…', 'Souhaits de la famille, consignes particulières…'],
    summary: ['Summary', 'Récapitulatif'], nothing: ['Nothing selected', 'Aucune sélection'], selected: ['selected', 'choisi(s)'], required: ['Required', 'Obligatoire'],
    plan: ['Included in plan', 'Inclus dans le plan'], noPrice: ['No price yet', 'Pas encore de prix'], qty: ['Qty', 'Qté'], book: ['Book it in the Time planner', 'À réserver dans le planning'],
    booked: ['Booked', 'Réservé'], total: ['Total', 'Total'], cover: ['Covered by the plan', 'Pris en charge par le plan'], advance: ['Advance', 'Acompte'], due: ['Amount due', 'Montant dû'], upgrade: ['Upgrade', 'Surclassement'], price: ['Price', 'Prix']
  };
  const KIND = { chapel: 'Chapel', choir: 'Choir', singer: 'Singer', priest: 'Priest', pandit: 'Pandit', rack: 'Cold room bay', hearse: 'Hearse (fleet)', van: 'Transfer van (fleet)' };
  const MARITAL = ['Single', 'Married', 'Widowed', 'Divorced', 'Separated'];
  let F = null, PL = null, lang = 'en';
  try { lang = localStorage.getItem('es_svc_lang') === 'fr' ? 'fr' : 'en'; } catch (e) { }
  const t = k => UI[k][lang === 'fr' ? 1 : 0];
  const n = o => (lang === 'fr' ? o.fr : o.en) || o.en || o.fr || '';
  const enc = encodeURIComponent;
  const base = '#/operations/fiches';
  const data = () => F.d.fiche.data || {};
  const getP = p => { const [g, k] = p.split('.'); const x = (data()[g] || {})[k]; return x == null ? '' : x; };
  const locked = () => F.d.fiche.status === 'Completed';
  const canW = () => F.d.can.write && !ro();
  const dis = () => !canW() || locked() ? ' disabled' : '';
  const money = v => v == null ? '—' : rs(v);
  const tag = s => `<span class="fi-tag ${s === 'Completed' ? 'ok' : 'draft'}">${E(T(s))}</span>`;

  /* ================= list ================= */
  PAGES.fiches = async (v, arg) => {
    if (arg === 'new') return newFiche(v);
    if (arg === 'prices') return priceList(v);
    if (arg === 'facilities') return facilitiesPage(v);
    if (arg === 'scheme-system' && window.schemeLinkSettings) return window.schemeLinkSettings(v);
    if (arg) return openFiche(v, arg);
    const q = S.ficheQ || '', list = await api('GET', '/api/fiches' + (q ? '?status=' + enc(q) : ''));
    v.innerHTML = `<div class="fi-head"><h2>${E(T('Fiche technique'))}</h2><span class="sp"></span>
      ${can('settings.admin') ? `<a class="btn" href="${base}/prices">${E(T('Price list'))}</a><a class="btn" href="${base}/facilities">${E(T('Chapels and facilities'))}</a>${!((S.me && (S.me.nav || (S.me.user && S.me.user.nav))) || []).includes('scheme') ? `<a class="btn" href="${base}/scheme-system">${E(T('Scheme system link'))}</a>` : ''}` : ''}
      ${can('fiche.write') && !ro() ? `<a class="btn pri" href="${base}/new">+ ${E(T('New fiche'))}</a>` : ''}</div>
      <div class="fc-seg fi-filter">${[['', 'All'], ['Draft', 'Draft'], ['Completed', 'Completed']].map(([k, l]) => `<button type="button" data-act="ficheFilter" data-s="${k}" class="${q === k ? 'on' : ''}">${E(T(l))}</button>`).join('')}</div>
      ${tbl([['Funeral code', x => `<b>${E(x.case_id)}</b>`], ['Name of deceased', x => E(x.deceased)], ['Client', x => E(T(x.client_type || '—'))], ['Services', x => E(x.services), 'r'], ['Total', x => money(x.total), 'r'], ['Amount due', x => money(x.balance), 'r'],
        ['Last change', x => E(fdt(x.updated_at)) + (x.updated_by ? ' · ' + E(x.updated_by) : '')], ['Signed', x => x.signed ? '✓' : ''], ['Status', x => tag(x.status) + (x.rev > 1 ? ` <span class="note">rev. ${x.rev}</span>` : '')]], list, { go: x => base + '/' + enc(x.case_id), empty: 'No fiche technique yet.' })}`;
  };
  ACT.ficheFilter = d => { S.ficheQ = d.s; render(); };

  async function newFiche(v) {
    const list = await api('GET', '/api/fiches/candidates');
    v.innerHTML = `<a href="${base}">← ${E(T('Fiche technique'))}</a><div class="fc-card fi-narrow"><h3>${E(T('New fiche technique'))}</h3>
      ${list.length ? `<label class="f">${E(T('Funeral code | Name of deceased'))}<select id="fiNewCase">${list.map(c => opt(c.id, c.id + ' | ' + c.deceased + ' · ' + T(c.client_type || '') + ' · SFR ' + (c.sfr || '—'))).join('')}</select></label>
      <div class="bar"><span class="sp"></span><button class="btn pri" data-act="ficheCreate">${E(T('Open'))}</button></div>`
      : `<p class="note">${E(T('No case is waiting for a fiche. A fiche opens once Sales has assigned the funeral representative (SFR) on the case.'))}</p>`}</div>`;
  }
  ACT.ficheOpenCase = async d => { try { await api('POST', '/api/fiches', { case_id: d.id }); F = null; render(); } catch (e) { fail(e); } };
  ACT.ficheCreate = async () => { const id = $('#fiNewCase').value; try { await api('POST', '/api/fiches', { case_id: id }); toast(T('Fiche technique opened.')); go(base + '/' + enc(id)); } catch (e) { fail(e); } };

  /* ================= the form ================= */
  async function load(id) { const d = await api('GET', '/api/fiches/' + enc(id)); if (F && F.id === id) { F.d = d; } else F = { id, d, tab: 1, step: 0, day: null, zoom: 60, on: { chapel: true, choir: true, singer: false, priest: true, pandit: false, hearse: true, van: true }, pick: {}, grid: null, err: null }; return F; }
  async function openFiche(v, id) {
    try { await load(id); } catch (e) {
      if (e.code !== 'NO_FICHE') throw e;
      v.innerHTML = `<a href="${base}">← ${E(T('Fiche technique'))}</a><div class="fc-card fi-narrow"><h3>${E(id)}</h3><p>${E(e.message)}</p>${can('fiche.write') && !ro() ? `<div class="bar"><span class="sp"></span><button class="btn pri" data-act="ficheOpenCase" data-id="${E(id)}">${E(T('Open the fiche technique'))}</button></div>` : ''}</div>`;
      return;
    }
    if (!F.day) { const bk = F.d.bookings.find(b => b.status !== 'cancelled'), fin = getP('schedule.final_at'); F.day = bk ? ES.localIso(bk.start).slice(0, 10) : fin ? fin.slice(0, 10) : ES.localIso(Date.now() + 864e5).slice(0, 10); }
    v.innerHTML = `<div id="fiBox" class="fi"></div>`;
    const box = $('#fiBox'); F.box = box;
    box.addEventListener('click', onClick); box.addEventListener('change', onChange); box.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset && e.target.dataset.onew) { e.preventDefault(); addOther(e.target.dataset.onew); } });
    draw();
  }
  function draw() {
    const d = F.d, f = d.fiche, c = d.case;
    F.box.innerHTML = `<a href="${base}">← ${E(T('Fiche technique'))}</a>
      <div class="fi-top"><div><a class="fi-eyebrow" href="#/operations/cases/${enc(c.id)}">${E(c.id)}</a><h2>${E(getP('person.name') || c.deceased || '—')}</h2>
        <div class="note">${E(T(c.client_type || ''))}${d.plan ? ' · ' + E(T('Plan')) + ' ' + E(d.plan) : ''}${c.sfr ? ' · SFR ' + E(c.sfr) : ''}</div></div>
        <div class="fi-meta"><span class="fc-pill"><small>${E(T('Last change'))}</small>${E(fdt(f.updated_at))}${f.updated_by ? ' · ' + E(f.updated_by) : ''}</span>${tag(f.status)}${f.rev ? `<span class="fc-pill"><small>${E(T('Revision'))}</small>${f.rev}</span>` : ''}
          <button class="btn sm" type="button" data-fi="print">${E(T('Print'))}</button>${locked() && canW() ? `<button class="btn sm" type="button" data-fi="reopen">${E(T('Reopen as draft'))}</button>` : ''}</div></div>
      ${!d.can.deceased ? `<div class="iss warn">${E(T('Personal details of the deceased and the family are restricted for your role.'))}</div>` : ''}
      ${locked() ? `<div class="iss ok">${E(T('Completed — revision'))} ${f.rev} · ${E(fdt(f.completed_at))} · ${E(f.completed_by || '')}. ${E(T('Reopen as draft to change it.'))}</div>` : ''}
      <div class="fi-tabs">${TABS.map((x, i) => `<button type="button" class="fi-tab${F.tab === i + 1 ? ' on' : ''}" data-tab="${i + 1}"><span class="dot">${i + 1}</span><span>${E(T(x))}</span></button>`).join('')}</div>
      <div id="fiPanel">${panel()}</div>
      <div id="fiErr">${F.err ? `<div class="iss block">${E(F.err)}</div>` : ''}</div>
      <div class="bar fi-act"><button type="button" class="btn" data-fi="prev"${F.tab === 1 ? ' style="visibility:hidden"' : ''}>${E(T('Previous'))}</button><span class="sp"></span>
        ${F.tab < 4 ? `<button type="button" class="btn pri" data-fi="next">${E(T('Next'))}</button>` : !locked() && canW() ? `<button type="button" class="btn pri" data-fi="complete">${E(T('Complete'))}</button>` : ''}</div>
      ${history()}`;
    if (F.tab === 3) loadGrid();
    if (F.tab === 4) { initPad(); showSignature(); }
  }
  function panel() { return [tab1, tab2, tab3, tab4][F.tab - 1](); }
  const fld = (p, l, o) => { o = o || {}; const v = getP(p); const inp = o.t === 'select' ? `<select data-b="${p}"${dis()}><option value="">—</option>${o.o.map(x => opt(x, T(x), v)).join('')}</select>`
    : `<input data-b="${p}" type="${o.t || 'text'}" value="${E(v)}"${o.list ? ` list="${o.list}"` : ''}${o.min != null ? ` min="${o.min}"` : ''}${o.max != null ? ` max="${o.max}"` : ''}${o.ph ? ` placeholder="${E(o.ph)}"` : ''}${dis()}${o.ro ? ' readonly tabindex="-1"' : ''}>`;
    return `<label class="f ${o.w || ''}">${E(T(l))}${o.req ? ' <span class="fi-req">*</span>' : ''}${o.badge ? ` <span class="b info">${E(T(o.badge))}</span>` : ''}${inp}${o.help ? `<span class="note">${E(o.help)}</span>` : ''}</label>`; };
  const sec = s => `<div class="fi-sec">${E(T(s))}</div>`;

  /* 1 — personal information */
  function tab1() {
    const ni = F.d.nic_info, dob = getP('person.dob'), age = (data().person || {}).age;
    const amb = ni && ni.ambiguous && dob === ni.dob ? T('Check the year: the NIC can also mean born') + ' ' + ni.alt.slice(0, 4) : '';
    return `<div class="fc-card">${sec('The deceased')}
      <div class="fg">${fld('person.name', 'Name of deceased', { req: true, badge: 'From call sheet', w: 'w2' })}${fld('person.maiden_name', 'Maiden name (née)')}
        ${fld('person.nic', 'NIC number', { req: true, ph: 'A0101601234567' })}${fld('person.dob', 'Date of birth', { t: 'date', badge: 'From NIC number' })}
        <label class="f">${E(T('Age at death'))}<input value="${age == null ? '' : E(age)}" readonly tabindex="-1">${amb ? `<span class="note fi-warn">${E(amb)}</span>` : ''}</label></div>
      <datalist id="fiReligions">${(F.d.options.religions || []).map(x => `<option>${E(x)}</option>`).join('')}</datalist>
      <div class="fg">${fld('person.religion', 'Religion', { req: true, list: 'fiReligions' })}${fld('person.height', 'Height (cm)', { req: true, t: 'number', min: 30, max: 250 })}${fld('person.weight', 'Weight (kg)', { req: true, t: 'number', min: 1, max: 300 })}
        ${fld('person.marital', 'Marital status', { t: 'select', o: MARITAL })}${fld('person.spouse', 'Spouse', { t: 'select', o: ['Alive', 'Deceased', 'Not applicable'] })}${fld('person.children', 'Children')}
        ${fld('person.profession', 'Profession')}${fld('person.address', 'Address of the deceased', { w: 'w2' })}</div>
      ${sec('Responsible person')}
      <div class="fg">${fld('resp.relationship', 'Relationship with deceased', { badge: 'From call sheet' })}${fld('resp.phone', 'Phone number', { req: true, t: 'tel', badge: 'From call sheet' })}${fld('resp.nic', 'NIC number')}
        ${fld('resp.name', 'First and last name', { req: true })}${fld('resp.email', 'Email', { t: 'email' })}</div>
      <div class="fg">${fld('resp.address', 'Residential address', { w: 'w2' })}${fld('resp.city', 'City')}${fld('resp.country', 'Country')}</div>
      <p class="note">${E(T('The NIC copies of the deceased and of the responsible person are uploaded in the document register (tab 2).'))}</p></div>`;
  }
  /* 2 — death certificate, medical details, document register */
  function tab2() {
    const abroad = getP('death.where') === 'Outside Mauritius', med = data().medical || { checked: [], other: [] }, lk = !canW() || locked() || !F.d.can.deceased;
    return `<div class="fc-card">${sec('Place of death')}
      <div class="fc-seg" data-seg="death.where">${['Mauritius', 'Outside Mauritius'].map(x => `<button type="button" class="${(getP('death.where') || 'Mauritius') === x ? 'on' : ''}" data-v="${x}"${dis()}>${E(T(x))}</button>`).join('')}</div>
      <div class="fg">${abroad ? fld('death.country', 'Country') : ''}${fld('death.location', 'Location', { w: 'w2', ph: 'Home, hospital or address', badge: 'From call sheet' })}</div>
      ${abroad ? `<div class="iss warn">${E(T('Repatriation required'))}</div>` : ''}
      <div class="fg">${fld('death.date', 'Date of death', { t: 'date', req: true })}${fld('death.time', 'Time of death', { t: 'time', req: true })}${fld('death.cause', 'Cause of death', { badge: 'From call sheet' })}${fld('death.doctor', 'Doctor certifying death', { badge: 'From call sheet' })}</div>
      ${sec('Medical details')}
      ${F.d.can.deceased ? `<div class="fi-chk">${(F.d.options.medical || []).map(x => `<label><input type="checkbox" data-med="${E(x)}"${med.checked.includes(x) ? ' checked' : ''}${lk ? ' disabled' : ''}> ${E(T(x))}</label>`).join('')}
        ${med.other.map((x, i) => `<label class="fi-custom">${E(x)}${lk ? '' : ` <button type="button" class="fi-x" data-meddel="${i}" aria-label="Remove">×</button>`}</label>`).join('')}</div>
      ${lk ? '' : `<div class="fi-add"><input id="fiMedNew" placeholder="${E(T('Other'))}"><button type="button" class="btn sm" data-fi="medadd">${E(T('+ Add'))}</button></div>`}` : `<p class="note">${E(T('Restricted'))}</p>`}
      ${sec('Supporting documents')}${docs()}</div>`;
  }
  function docs() {
    const list = F.d.documents, w = canW() && F.d.can.deceased;
    return `<p class="note">${E(T('NIC, death, birth and marriage certificates: upload a scan or a photo, then someone other than the uploader verifies it against the original.'))}</p>
      ${tbl([['Document', x => E(T(x.doc_type))], ['Person concerned', x => E(T(x.person || '—'))], ['Status', x => `<span class="fi-doc ${x.status.replace(/\s/g, '').toLowerCase()}">${E(T(x.status))}</span>`],
        ['Uploaded', x => x.uploaded_at ? E(fdt(x.uploaded_at)) + ' · ' + E(x.uploaded_by) + (x.versions > 1 ? ` <span class="note">(${x.versions} ${E(T('versions'))})</span>` : '') : '—'], ['Verified', x => x.verified_at ? E(fdt(x.verified_at)) + ' · ' + E(x.verified_by) : '—'],
        ['', x => `<div class="fi-docact">${x.file_id && F.d.can.deceased ? `<button type="button" class="btn sm" data-docview="${E(x.id)}">${E(T('View'))}</button>` : ''}
          ${w ? `<label class="btn sm fi-upl">${E(T(x.file_id ? 'New version' : 'Upload'))}<input type="file" accept="image/*,application/pdf" data-docup="${E(x.id)}" hidden></label>` : ''}
          ${w && x.file_id && x.status === 'Uploaded' ? `<button type="button" class="btn sm" data-docverify="${E(x.id)}">${E(T('Verify'))}</button>` : ''}
          ${w && !x.file_id ? `<button type="button" class="btn sm" data-docna="${E(x.id)}" data-st="${x.status === 'Not applicable' ? 'Missing' : 'Not applicable'}">${E(T(x.status === 'Not applicable' ? 'Needed' : 'Not applicable'))}</button>` : ''}</div>`]], list, { empty: 'No documents.' })}
      ${w ? `<div class="fi-add"><select id="fiDocType">${(F.d.options.doc_types || []).map(x => opt(x, T(x))).join('')}</select><input id="fiDocPerson" placeholder="${E(T('Person concerned'))}" value="Deceased"><button type="button" class="btn sm" data-fi="docadd">${E(T('+ Add document'))}</button></div>` : ''}`;
  }
  /* 3 — time planner */
  function tab3() {
    const own = F.d.bookings.filter(b => b.status !== 'cancelled');
    const box = (k) => { const facs = k === 'hearse' || k === 'van' ? null : F.d.facilities.filter(x => x.kind === k); if (facs && !facs.length) return '';
      return `<div class="fi-fbox${F.on[k] ? ' on' : ''}"><label><input type="checkbox" data-on="${k}"${F.on[k] ? ' checked' : ''}> ${E(T(KIND[k]))}${k === 'hearse' || k === 'van' ? ` <span class="b">${E(T('Read only'))}</span>` : ''}</label>
        ${facs && facs.length > 1 ? `<select data-pick="${k}"${F.on[k] ? '' : ' disabled'}><option value="">${E(T('All'))}</option>${facs.map(x => opt(x.id, x.name, F.pick[k])).join('')}</select>` : ''}</div>`; };
    return `<div class="fc-card"><div class="fi-ch"><h3>${E(T('Free slots'))}</h3><span class="sp"></span>
        <div class="fc-seg fi-zoom">${[[60, '1 h'], [30, '30 min'], [15, '15 min']].map(([z, l]) => `<button type="button" data-zoom="${z}" class="${F.zoom === z ? 'on' : ''}">${l}</button>`).join('')}</div>
        <button type="button" class="btn sm" data-day="-1" aria-label="Previous day">‹</button><input type="date" id="fiDay" value="${E(F.day)}"><button type="button" class="btn sm" data-day="1" aria-label="Next day">›</button></div>
      <div class="fi-fwrap"><div class="fi-ffilter">${['chapel', 'choir', 'singer', 'priest', 'pandit', 'hearse', 'van'].map(box).join('')}
        <p class="note">${E(T('Chapels keep'))} ${F.d.options.buffer_min} ${E(T('min before and after each booking for setting up and cleaning.'))} ${E(T('Vehicles are planned by Dispatch from the wanted times below.'))}</p></div>
        <div class="fi-fbody"><div class="fi-legend"><span><i class="av"></i>${E(T('Free'))}</span><span><i class="bk"></i>${E(T('Booked'))}</span><span><i class="here"></i>${E(T('Booked for this deceased'))}</span><span><i class="none"></i>${E(T('Closed'))}</span></div>
          <div id="fiGrid"><p class="note">${E(T('Loading…'))}</p></div></div></div></div>
      <div class="fc-card">${sec('Bookings of this deceased')}
        ${own.length ? tbl([['Resource', b => E(b.facility)], ['From', b => E(fdt(b.start))], ['To', b => E(fdt(b.end))], ['Status', b => `<span class="fi-doc ${b.status === 'confirmed' ? 'verified' : 'uploaded'}">${E(T(b.status === 'confirmed' ? 'Confirmed' : 'Provisional'))}</span>`], ['Note', b => E(b.note || '')],
          ['', b => canW() && !locked() ? `<button type="button" class="btn sm" data-bkcancel="${E(b.id)}">${E(T('Cancel'))}</button>` : '']], own) : `<p class="note">${E(T('Nothing booked yet. Click a free slot in the grid to book it.'))}</p>`}</div>
      <div class="fc-card">${sec('Wanted times (ceremony and transport)')}
        <div class="fg">${fld('schedule.collection_at', 'Collection of the deceased', { t: 'datetime-local' })}${fld('schedule.collection_from', 'Collected from', { w: 'w2' })}</div>
        <div class="fg">${fld('schedule.wake_place', 'Place of the wake (veillée)', { w: 'w2' })}${fld('schedule.wake_at', 'Wake from', { t: 'datetime-local' })}</div>
        <div class="fg">${fld('schedule.church_place', 'Church, temple or mosque', { w: 'w2' })}${fld('schedule.church_at', 'Religious service', { t: 'datetime-local' })}${fld('schedule.ceremony_at', 'Ceremony', { t: 'datetime-local' })}</div>
        <div class="fg">${fld('schedule.cemetery_place', 'Cemetery or crematorium', { w: 'w2' })}${fld('schedule.final_at', 'Burial or cremation time', { t: 'datetime-local' })}</div>
        <div class="fg">${fld('schedule.hearse_at', 'Hearse wanted at', { t: 'datetime-local' })}${fld('schedule.hearse_from', 'Hearse from')}${fld('schedule.hearse_to', 'Hearse to')}</div>
        <div class="fg">${fld('schedule.van_at', 'Transfer van wanted at', { t: 'datetime-local' })}${fld('schedule.van_from', 'Van from')}${fld('schedule.van_to', 'Van to')}</div>
        <div class="fg">${fld('schedule.vehicles_note', 'Note for Dispatch (cars, coach, convoy)', { w: 'w3' })}</div></div>`;
  }
  const dayMs = () => ES.fromLocal(F.day + 'T00:00');
  async function loadGrid() {
    const day = F.day; try { const g = await api('GET', '/api/facilities?day=' + day + '&case_id=' + enc(F.id)); if (day !== F.day || F.tab !== 3) return; F.grid = g; paintGrid(); } catch (e) { const el = $('#fiGrid'); if (el) el.innerHTML = `<div class="iss block">${E(errText(e))}</div>`; }
  }
  function paintGrid() {
    const el = $('#fiGrid'), g = F.grid; if (!el || !g) return;
    const kinds = ['chapel', 'choir', 'singer', 'priest', 'pandit', 'hearse', 'van'].filter(k => F.on[k] && (k === 'hearse' || k === 'van' || g.facilities.some(x => x.kind === k)));
    if (!kinds.length) { el.innerHTML = `<p class="note">${E(T('Select at least one resource.'))}</p>`; return; }
    const d0 = dayMs(), z = F.zoom, buf = g.buffer_min * 6e4;
    const cands = k => k === 'hearse' || k === 'van' ? (g.vehicles[k] || []) : g.facilities.filter(x => x.kind === k && (!F.pick[k] || x.id === F.pick[k]));
    let h = `<div class="fi-grid" style="--cols:${kinds.length}"><div class="fi-row h"><div></div>${kinds.map(k => { const c = cands(k); return `<div><b>${E(T(KIND[k]))}</b><span>${c.length ? (F.pick[k] ? E(c[0].name) : T('All') + ' ' + c.length) : T('None active')}</span></div>`; }).join('')}</div>`;
    for (let m = 0; m < 1440; m += z) {
      const s = d0 + m * 6e4, e = s + z * 6e4, lab = ES.hm(s) + ' – ' + (m + z === 1440 ? '24:00' : ES.hm(e));
      h += `<div class="fi-row${m % 60 ? ' half' : ''}" data-min="${m}"><div class="fi-fh">${lab}</div>`;
      kinds.forEach(k => {
        const c = cands(k);
        if (!c.length) { h += '<div class="fi-cell none">—</div>'; return; }
        if (k === 'hearse' || k === 'van') { const free = c.filter(v => !v.busy.some(([a, b]) => a < e && b > s)).length; h += `<div class="fi-cell ro ${free ? 'av' : 'bk'}" title="${E(T('Vehicle availability — Dispatch makes the run'))}">${free}/${c.length}</div>`; return; }
        const here = g.bookings.find(b => b.own && c.some(x => x.id === b.facility_id) && b.start < e && b.end > s);
        let open = 0, free = 0;
        c.forEach(x => { if (x.open && x.close && (s < ES.fromLocal(F.day + 'T' + x.open) || e > (x.close === '24:00' ? d0 + 864e5 : ES.fromLocal(F.day + 'T' + x.close)))) return; open++; const pad = x.kind === 'chapel' ? buf : 0; if (!g.bookings.some(b => b.facility_id === x.id && b.start < e + pad && b.end > s - pad)) free++; });
        const label = F.pick[k] ? (free ? T('Free') : open ? T('Booked') : T('Closed')) : free + '/' + c.length;
        if (here) { const fac = g.facilities.find(x => x.id === here.facility_id); h += `<button type="button" class="fi-cell here" data-here="${E(here.id)}" title="${E(T('This deceased') + ': ' + (fac ? fac.name : '') + ' ' + ES.hm(here.start) + '–' + ES.hm(here.end))}"><b>${E(label)}</b><span>${E(fac ? fac.name : '')}</span></button>`; return; }
        if (!open) { h += `<div class="fi-cell none" title="${E(T('Closed'))}">—</div>`; return; }
        h += free && canW() && !locked() ? `<button type="button" class="fi-cell av" data-slot="${k}" data-min="${m}">${E(label)}</button>` : `<div class="fi-cell ${free ? 'av' : 'bk'}">${E(label)}</div>`;
      });
      h += '</div>';
    }
    el.innerHTML = h + '</div>';
    const gr = el.querySelector('.fi-grid'), r7 = gr && gr.querySelector('[data-min="420"]'); if (gr && r7 && !F.scrolled) { gr.scrollTop = r7.offsetTop - 50; F.scrolled = true; }
  }
  function bookSlot(k, m) {
    const g = F.grid, d0 = dayMs(), s = d0 + m * 6e4, facs = g.facilities.filter(x => x.kind === k && (!F.pick[k] || x.id === F.pick[k]));
    const dur = k === 'chapel' ? 4 * 60 : k === 'choir' ? 45 : 60; let e = s + dur * 6e4;
    const f0 = facs[0]; if (f0 && f0.close) { const cl = f0.close === '24:00' ? d0 + 864e5 : ES.fromLocal(F.day + 'T' + f0.close); if (e > cl) e = cl; }
    ask(T('Book') + ' — ' + T(KIND[k]), [{ k: 'facility_id', l: T(KIND[k]), t: 'select', o: facs.map(x => [x.id, x.name + (x.open ? ' (' + x.open + '–' + x.close + ')' : '')]), v: F.pick[k] || (facs[0] && facs[0].id), req: true, blank: false },
      { k: 'start', l: T('From'), t: 'datetime', v: ES.localIso(s), req: true }, { k: 'end', l: T('To'), t: 'datetime', v: ES.localIso(e), req: true }, { k: 'note', l: T('Note'), w: 'w3' }],
      T('Book'), vals => api('POST', '/api/fiches/' + enc(F.id) + '/bookings', vals), { done: async () => { toast(T('Booked (provisional until the fiche is completed).')); await reload(); } });
  }
  function bookingInfo(id) {
    if (!canW() || locked()) return toast(T('Completed — reopen as draft to change bookings.'), true);
    cancelBooking(id);
  }
  function cancelBooking(id) {
    const b = F.d.bookings.find(x => x.id === id);
    ask(T('Cancel booking'), [{ t: 'html', html: `<p>${E(b ? b.facility + ' · ' + fdt(b.start) + ' – ' + ES.hm(b.end) : '')}</p>` }, { k: 'reason', l: T('Reason'), w: 'w3' }], T('Cancel booking'),
      vals => api('DELETE', '/api/fiches/' + enc(F.id) + '/bookings/' + enc(id), vals), { done: async () => { toast(T('Booking cancelled.')); await reload(); } });
  }
  /* 4 — selection of services */
  function selection() {
    const m = new Map(), custom = [];
    F.d.lines.forEach(l => { if (l.item_id) { const p = m.get(l.item_id); m.set(l.item_id, { item_id: l.item_id, qty: (p ? p.qty : 0) + l.qty, note: p ? p.note : (l.note && !/Upgrade from/.test(l.note) ? l.note : null) }); } else custom.push({ label: l.label, qty: l.qty, unit_price: l.unit_price, section: l.section, note: l.note }); });
    return { m, custom };
  }
  function tab4() {
    const cat = F.d.catalogue, st = cat[Math.min(F.step, cat.length - 1)], { m, custom } = selection(), lk = !canW() || locked(), P2 = i => String(i + 1).padStart(2, '0');
    const ent = Object.fromEntries((F.d.entitlements || []).map(e => [e.item_id, e.qty]));
    const booked = new Set(F.d.bookings.filter(b => b.status !== 'cancelled').map(b => b.facility_id));
    const count = c => c.sections.reduce((a, s) => a + s.items.filter(i => m.has(i.id)).length + custom.filter(x => x.section === s.id).length, 0);
    const f = F.d.fiche, notes = data().notes || {};
    return `<div class="fc-card"><div class="fi-ch"><div><h3>${E(t('title'))}</h3><div class="note">${E(t('sub'))}</div></div><span class="sp"></span>
        <div class="fc-seg"><button type="button" data-lang="en" class="${lang === 'en' ? 'on' : ''}">English</button><button type="button" data-lang="fr" class="${lang === 'fr' ? 'on' : ''}">Français</button></div></div>
      <ol class="fi-svnav">${cat.map((c, i) => { const k = count(c); return `<li class="${i === F.step ? 'cur' : k ? 'done' : ''}"><button type="button" data-step="${i}">${P2(i)}</button><span class="nl">${E(n(c))}</span><span class="nc">${k ? k + ' ' + E(t('selected')) : ''}</span></li>`; }).join('')}</ol>
      <div class="fi-svgrid"><div class="fi-svmain">
        <div class="fi-svhead"><span class="fi-sec">${E(t('step'))} ${P2(F.step)} / ${P2(cat.length - 1)}</span><h3>${E(n(st))}</h3></div>
        ${st.sections.map(s => `<div class="fi-svsec"><div class="fi-svsh"><h4>${E(n(s))}</h4><span class="note">${E(s.one ? t('one') : t('many'))}</span>${s.required ? `<span class="b warn">${E(t('required'))}</span>` : ''}</div>
          <div class="fi-items">${s.items.filter(it => it.active || m.has(it.id)).map(it => { const x = m.get(it.id), on = !!x, inc = ent[it.id];
            const lns = F.d.lines.filter(l => l.item_id === it.id), upg = lns.some(l => l.upgrade);
            return `<div class="fi-it${on ? ' on' : ''}${inc ? ' plan' : ''}"><button type="button" class="fi-tg" data-item="${E(it.id)}" data-sec="${E(s.id)}"${lk ? ' disabled' : ''}><span class="fi-tick${s.one ? ' r' : ''}">${on ? '✓' : ''}</span><span>${E(n(it))}</span></button>
              <div class="fi-itf">${inc ? `<span class="fi-pl">${E(t('plan'))}${inc > 1 || it.qty ? ' × ' + inc : ''}</span>` : ''}${upg ? `<span class="fi-pl up">${E(t('upgrade'))}</span>` : ''}<span class="fi-pr${it.price == null ? ' none' : ''}">${it.price == null ? E(t('noPrice')) : E(rs(it.price)) + (it.qty ? ' / ' + E(it.unit) : '')}</span></div>
              ${on && it.qty ? `<div class="fi-q"><span>${E(t('qty'))}</span><div class="fi-stepper"><button type="button" data-dq="${E(it.id)}" data-d="-1"${lk ? ' disabled' : ''}>−</button><input type="number" min="1" value="${x.qty}" data-qty="${E(it.id)}"${lk ? ' disabled' : ''}><button type="button" data-dq="${E(it.id)}" data-d="1"${lk ? ' disabled' : ''}>+</button></div></div>` : ''}
              ${on && it.facility ? `<div class="fi-q">${booked.has(it.facility) ? `<span class="fi-pl">${E(t('booked'))} ✓</span>` : `<button type="button" class="fi-link" data-tab="3">${E(t('book'))} →</button>`}</div>` : ''}</div>`; }).join('')}
            ${custom.filter(c => c.section === s.id).map(c => `<div class="fi-it on"><div class="fi-tg"><span class="fi-tick">✓</span><span>${E(c.label)}</span>${lk ? '' : `<button type="button" class="fi-x" data-odel="${E(c.label)}" data-sec="${E(s.id)}" aria-label="Remove">×</button>`}</div><div class="fi-itf"><span class="fi-pr${c.unit_price == null ? ' none' : ''}">${c.unit_price == null ? E(t('noPrice')) : E(rs(c.unit_price))} × ${c.qty}</span></div></div>`).join('')}</div>
          ${lk ? '' : `<div class="fi-add"><span class="fi-ol">${E(t('other'))}</span><input data-onew="${E(s.id)}" placeholder="${E(t('otherPh'))}"><input type="number" min="1" value="1" data-oqty="${E(s.id)}" class="fi-n" aria-label="${E(t('qty'))}"><input type="number" min="0" step="any" data-oprice="${E(s.id)}" class="fi-n2" placeholder="${E(t('price'))}"><button type="button" class="btn sm" data-oadd="${E(s.id)}">${E(t('add'))}</button></div>`}</div>`).join('')}
        <label class="f">${E(t('notes'))}<textarea rows="3" data-note="${E(st.key)}" placeholder="${E(t('notesPh'))}"${lk ? ' disabled' : ''}>${E(notes[st.key] || '')}</textarea></label>
        <div class="bar fi-svfoot"><button type="button" class="btn" data-step="${F.step - 1}"${F.step === 0 ? ' style="visibility:hidden"' : ''}>← ${E(t('prevStep'))}</button><span class="sp"></span>${F.step < cat.length - 1 ? `<button type="button" class="btn" data-step="${F.step + 1}">${E(t('nextStep'))}: ${E(n(cat[F.step + 1]))} →</button>` : ''}</div>
      </div>
      <aside class="fi-sum"><h4>${E(t('summary'))}</h4>${F.d.lines.length ? `<div class="fi-sumlines">${F.d.lines.map(l => `<div class="fi-sl"><span>${E(l.label)}${l.qty !== 1 ? ' × ' + l.qty : ''}${l.included ? ` <em>${E(t('plan'))}</em>` : ''}${l.upgrade ? ` <em>${E(t('upgrade'))}</em>` : ''}</span><b class="${l.unit_price == null && !l.included ? 'fi-warn' : ''}">${l.included ? '0.00' : l.amount == null ? E(t('noPrice')) : E(rs(l.amount).replace('Rs ', ''))}</b></div>`).join('')}</div>` : `<p class="note">${E(t('nothing'))}</p>`}
        <div class="fi-tot"><span>${E(t('total'))}</span><b>${E(rs(f.total))}</b></div><div class="fi-tot sub"><span>${E(t('cover'))}</span><span>${E(rs(f.plan_cover))}</span></div>
        <label class="fi-tot sub"><span>${E(t('advance'))}</span><input type="number" min="0" step="any" id="fiAdvance" value="${E(f.advance || 0)}"${lk ? ' disabled' : ''}></label>
        <div class="fi-tot due"><span>${E(t('due'))}</span><b>${E(rs(f.balance))}</b></div></aside></div></div>
      ${signature()}${gapsBox()}`;
  }
  function gapsBox() { const g = F.d.gaps || []; if (locked() || !g.length) return ''; return `<div class="iss warn"><b>${E(T('Still needed before completing'))}</b> · ${E(g.join('; '))}</div>`; }
  /* client signature: "Lu et approuvé" */
  function signature() {
    const f = F.d.fiche, lk = !canW() || locked() || !F.d.can.deceased;
    if (f.signed_at) return `<div class="fc-card fi-signed">${sec('Client signature — Lu et approuvé')}<div class="fi-sigok"><div id="fiSigImg"></div><div><b>${E(f.signed_name)}</b><div class="note">${E(T('Signed on'))} ${E(fdt(f.signed_at))}</div><div class="note">${E(T('Any change to the services clears the signature.'))}</div></div></div></div>`;
    if (lk) return `<div class="fc-card">${sec('Client signature — Lu et approuvé')}<p class="note">${E(T('Not signed.'))}</p></div>`;
    return `<div class="fc-card">${sec('Client signature — Lu et approuvé')}
      <p class="note">${E(T('The responsible person reads the services and the amount due, then signs below.'))}</p>
      <div class="fg"><label class="f w2">${E(T('Name of the person signing'))}<input id="fiSigName" value="${E(getP('resp.name'))}"></label></div>
      <canvas id="fiPad" class="fi-pad" width="640" height="200" aria-label="Signature"></canvas>
      <div class="bar"><button type="button" class="btn sm" data-fi="sigclear">${E(T('Clear'))}</button><span class="sp"></span><button type="button" class="btn pri" data-fi="sign">${E(T('Sign — Lu et approuvé'))}</button></div></div>`;
  }
  function initPad() {
    const c = $('#fiPad'); if (!c) return; const x = c.getContext && c.getContext('2d'); if (!x) return;
    x.lineWidth = 2.4; x.lineCap = 'round'; x.strokeStyle = '#10264a'; let drawing = false; F.padInk = false;
    const pt = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
    c.addEventListener('pointerdown', e => { drawing = true; if (c.setPointerCapture) c.setPointerCapture(e.pointerId); const [a, b] = pt(e); x.beginPath(); x.moveTo(a, b); });
    c.addEventListener('pointermove', e => { if (!drawing) return; const [a, b] = pt(e); x.lineTo(a, b); x.stroke(); F.padInk = true; });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => c.addEventListener(ev, () => { drawing = false; }));
  }
  async function showSignature() {
    const el = $('#fiSigImg'); if (!el || !F.d.fiche.signature_file_id) return;
    try { const r = await api('GET', '/api/fiches/' + enc(F.id) + '/signature'); el.innerHTML = `<img alt="Signature" src="${URL.createObjectURL(r.blob)}">`; } catch (e) { }
  }
  async function sign() {
    const name = ($('#fiSigName').value || '').trim(); if (!name) return toast(T('Enter the name of the person signing.'), true);
    if (!F.padInk) return toast(T('Ask the client to sign in the box.'), true);
    const c = $('#fiPad');
    try {
      const blob = await new Promise(ok => c.toBlob(ok, 'image/png'));
      const fid = await ES.upload(api, new File([blob], 'signature.png', { type: 'image/png' }), 'signature');
      await api('POST', '/api/fiches/' + enc(F.id) + '/sign', { name, signature_file_id: fid }); toast(T('Signed — Lu et approuvé.')); await reload();
    } catch (e) { fail(e); }
  }

  /* history (revisions and changes) */
  function history() {
    const h = F.d.history || { revisions: [], log: [] };
    if (!h.revisions.length && !h.log.length) return '';
    return `<details class="fc-card fi-hist"><summary>${E(T('Change history'))}</summary>
      ${h.revisions.length ? `<div class="fi-sec">${E(T('Completed revisions'))}</div>${h.revisions.map(r => `<div class="fi-hl"><b>rev. ${r.rev}</b> · ${E(fdt(r.at))} · ${E(r.by || '')} · ${E(r.reason || '')} <button type="button" class="btn sm" data-rev="${r.rev}">${E(T('View'))}</button></div>`).join('')}` : ''}
      <div class="fi-sec">${E(T('Changes'))}</div>${h.log.map(l => `<div class="fi-hl">${E(fdt(l.at))} · ${E(l.by_user || '')} · ${E(T(l.action))}${l.reason ? ' — ' + E(l.reason) : ''}</div>`).join('')}</details>`;
  }
  async function showRevision(rev) {
    try {
      const r = await api('GET', '/api/fiches/' + enc(F.id) + '/revisions/' + rev), s = r.snapshot, f = s.fiche || {};
      openModal(T('Fiche technique') + ' — rev. ' + rev, `<p class="note">${E(fdt(r.at))} · ${E(r.by || '')}</p>
        ${tbl([['Service', l => E(l.label) + (l.included ? ' <span class="fi-pl">' + E(t('plan')) + '</span>' : '')], ['Qty', 'qty', 'r'], ['Price', l => l.included ? '0.00' : money(l.unit_price), 'r'], ['Amount', l => l.included ? '0.00' : money(l.amount), 'r']], s.lines || [])}
        ${kv([[T('Total'), E(rs(f.total))], [T('Advance'), E(rs(f.advance))], [T('Amount due'), E(rs(f.balance))], [T('Bookings'), E((s.bookings || []).map(b => b.facility_id + ' ' + fdt(b.start) + '–' + ES.hm(b.end)).join('; ') || '—')]])}`);
    } catch (e) { fail(e); }
  }

  /* ================= events ================= */
  async function reload() { await load(F.id); draw(); }
  async function savePath(path, value, rerender) {
    const [g, k] = path.split('.');
    try {
      const r = await api('PATCH', '/api/fiches/' + enc(F.id), { data: { [g]: { [k]: value } } });
      F.err = null; await load(F.id); F.d.gaps = r.gaps || F.d.gaps;
      if (rerender) draw(); else { const h = F.box.querySelector('.fi-meta .fc-pill'); if (h) h.innerHTML = `<small>${E(T('Last change'))}</small>${E(fdt(F.d.fiche.updated_at))} · ${E(F.d.fiche.updated_by || '')}`; }
      return true;
    } catch (e) { fail(e); const el = F.box.querySelector(`[data-b="${path}"]`); if (el) el.classList.add('fi-bad'); return false; }
  }
  async function putLines(m, custom) {
    const lines = [...m.values()].map(x => ({ item_id: x.item_id, qty: x.qty, note: x.note || undefined })).concat(custom);
    try { await api('PUT', '/api/fiches/' + enc(F.id) + '/lines', { lines }); await reload(); } catch (e) { fail(e); }
  }
  const itemOf = id => { for (const c of F.d.catalogue) for (const s of c.sections) { const it = s.items.find(i => i.id === id); if (it) return { c, s, it }; } return null; };
  function toggleItem(id) {
    const { m, custom } = selection(), x = itemOf(id); if (!x) return;
    if (m.has(id)) m.delete(id); else { if (x.s.one) x.s.items.forEach(i => m.delete(i.id)); m.set(id, { item_id: id, qty: x.it.qty ? x.it.def || 1 : 1 }); }
    putLines(m, custom);
  }
  function setQty(id, q) { const { m, custom } = selection(), x = m.get(id); if (!x) return; x.qty = Math.max(1, Math.floor(+q) || 1); putLines(m, custom); }
  function addOther(secId) {
    const el = F.box.querySelector(`[data-onew="${secId}"]`), name = (el.value || '').trim(); if (!name) return el.focus();
    const qty = +(F.box.querySelector(`[data-oqty="${secId}"]`) || {}).value || 1, pr = (F.box.querySelector(`[data-oprice="${secId}"]`) || {}).value;
    const { m, custom } = selection(); if (custom.some(c => c.label.toLowerCase() === name.toLowerCase())) return toast(name + ' ' + T('is already added'), true);
    custom.push({ label: name, qty, unit_price: pr === '' || pr == null ? null : +pr, section: secId }); putLines(m, custom);
  }
  async function onClick(e) {
    const b = e.target.closest('button,[data-tab]'); if (!b || b.disabled) return;
    const ds = b.dataset;
    if (ds.tab) { F.tab = +ds.tab; F.err = null; draw(); window.scrollTo(0, 0); return; }
    if (ds.lang) { lang = ds.lang; try { localStorage.setItem('es_svc_lang', lang); } catch (x) { } draw(); return; }
    if (ds.step != null && ds.step !== '') { F.step = Math.max(0, +ds.step); draw(); return; }
    if (ds.zoom) { F.zoom = +ds.zoom; F.scrolled = false; paintGrid(); F.box.querySelectorAll('[data-zoom]').forEach(x => x.classList.toggle('on', +x.dataset.zoom === F.zoom)); return; }
    if (ds.day) { F.day = ES.localIso(ES.fromLocal(F.day + 'T12:00') + (+ds.day) * 864e5).slice(0, 10); const i = $('#fiDay'); if (i) i.value = F.day; loadGrid(); return; }
    if (ds.slot) return bookSlot(ds.slot, +ds.min);
    if (ds.here) return bookingInfo(ds.here);
    if (ds.bkcancel) return cancelBooking(ds.bkcancel);
    if (ds.rev) return showRevision(ds.rev);
    if (ds.docview) { try { const r = await api('GET', '/api/fiches/' + enc(F.id) + '/documents/' + enc(ds.docview) + '/file'); window.open(URL.createObjectURL(r.blob), '_blank'); } catch (x) { fail(x); } return; }
    if (ds.docverify) return ask(T('Verify document'), [{ t: 'html', html: `<p>${E(T('Confirm that you have checked the uploaded copy against the original document.'))}</p>` }, { k: 'note', l: T('Note'), w: 'w3' }], T('Verified'), vals => api('POST', '/api/fiches/' + enc(F.id) + '/documents/' + enc(ds.docverify) + '/verify', vals), { done: async () => { toast(T('Document verified.')); await reload(); } });
    if (ds.docna) { try { await api('PATCH', '/api/fiches/' + enc(F.id) + '/documents/' + enc(ds.docna), { status: ds.st }); await reload(); } catch (x) { fail(x); } return; }
    const seg = e.target.closest('.fc-seg[data-seg] button'); if (seg && !locked()) { await savePath(seg.parentNode.dataset.seg, seg.dataset.v, true); return; }
    if (ds.meddel != null && ds.meddel !== '') { const md = JSON.parse(JSON.stringify(data().medical || { checked: [], other: [] })); md.other.splice(+ds.meddel, 1); return saveMedical(md); }
    if (ds.item) return toggleItem(ds.item);
    if (ds.dq) { const { m } = selection(), x = m.get(ds.dq); if (x) setQty(ds.dq, x.qty + (+ds.d)); return; }
    if (ds.oadd) return addOther(ds.oadd);
    if (ds.odel) { const { m, custom } = selection(); return putLines(m, custom.filter(c => !(c.label === ds.odel && c.section === ds.sec))); }
    const fi = ds.fi; if (!fi) return;
    if (fi === 'prev') { F.tab = Math.max(1, F.tab - 1); draw(); window.scrollTo(0, 0); }
    else if (fi === 'next') { F.tab = Math.min(4, F.tab + 1); draw(); window.scrollTo(0, 0); }
    else if (fi === 'complete') complete();
    else if (fi === 'reopen') ask(T('Reopen as draft'), [{ k: 'reason', l: T('Reason for reopening'), t: 'textarea', req: true, w: 'w3' }], T('Reopen as draft'), vals => api('POST', '/api/fiches/' + enc(F.id) + '/reopen', vals), { done: async () => { toast(T('Reopened as draft.')); await reload(); } });
    else if (fi === 'print') printFiche();
    else if (fi === 'medadd') { const v = ($('#fiMedNew').value || '').trim(); if (!v) return; const md = JSON.parse(JSON.stringify(data().medical || { checked: [], other: [] })); if (md.checked.concat(md.other, F.d.options.medical).some(x => x.toLowerCase() === v.toLowerCase())) return toast(v + ' ' + T('is already listed'), true); md.other.push(v); saveMedical(md); }
    else if (fi === 'docadd') { try { await api('POST', '/api/fiches/' + enc(F.id) + '/documents', { doc_type: $('#fiDocType').value, person: $('#fiDocPerson').value || 'Deceased' }); await reload(); } catch (x) { fail(x); } }
    else if (fi === 'sigclear') { const c = $('#fiPad'); c.getContext('2d').clearRect(0, 0, c.width, c.height); F.padInk = false; }
    else if (fi === 'sign') sign();
  }
  async function saveMedical(md) { try { await api('PATCH', '/api/fiches/' + enc(F.id), { data: { medical: md } }); await reload(); } catch (e) { fail(e); } }
  async function onChange(e) {
    const el = e.target, ds = el.dataset || {};
    if (ds.b) { el.classList.remove('fi-bad'); const v = el.value.trim(); return savePath(ds.b, v, /^(person\.(nic|dob|name)|death\.date)$/.test(ds.b)); }
    if (ds.med) { const md = JSON.parse(JSON.stringify(data().medical || { checked: [], other: [] })); md.checked = el.checked ? [...new Set(md.checked.concat([ds.med]))] : md.checked.filter(x => x !== ds.med); return saveMedical(md); }
    if (ds.qty) return setQty(ds.qty, el.value);
    if (ds.note != null && ds.note !== '') { try { await api('PATCH', '/api/fiches/' + enc(F.id), { data: { notes: { [ds.note]: el.value.trim() } } }); await load(F.id); toast(T('Saved.')); } catch (x) { fail(x); } return; }
    if (el.id === 'fiAdvance') { try { await api('PATCH', '/api/fiches/' + enc(F.id), { advance: el.value || 0 }); await reload(); } catch (x) { fail(x); } return; }
    if (el.id === 'fiDay') { if (el.value) { F.day = el.value; loadGrid(); } return; }
    if (ds.on) { F.on[ds.on] = el.checked; draw(); return; }
    if (ds.pick != null && ds.pick !== '') { F.pick[ds.pick] = el.value; paintGrid(); return; }
    if (ds.docup) {
      const file = el.files && el.files[0]; if (!file) return;
      try { const fid = await ES.upload(api, file, 'case-document'); await api('PATCH', '/api/fiches/' + enc(F.id) + '/documents/' + enc(ds.docup), { file_id: fid }); toast(T('Document uploaded.')); await reload(); } catch (x) { fail(x); }
    }
  }
  async function complete() {
    try {
      const r = await api('POST', '/api/fiches/' + enc(F.id) + '/complete'); F.err = null;
      toast(T('Fiche technique completed') + ' — rev. ' + r.rev + (r.warnings && r.warnings.length ? '. ' + r.warnings.join(' ') : ''));
      await reload();
    } catch (e) { F.err = errText(e); const el = $('#fiErr'); if (el) el.innerHTML = `<div class="iss block">${E(F.err)}</div>`; fail(e); }
  }

  /* ================= printable view ================= */
  function printFiche() {
    const d = F.d, f = d.fiche, p = data().person || {}, r = data().resp || {}, de = data().death || {}, sc = data().schedule || {}, c = d.case, md = data().medical || {};
    const row = (k, v) => v == null || v === '' ? '' : `<tr><th>${E(T(k))}</th><td>${E(v)}</td></tr>`;
    const when = v => v ? fdt(ES.fromLocal(v)) : '';
    const html = `<div class="fi-print"><header><div><b class="brand">Elie &amp; Sons</b><div>${E(T('Fiche technique'))}</div></div><div class="r"><b>${E(c.id)}</b><div>${E(T(f.status))}${f.rev ? ' · rev. ' + f.rev : ''}</div><div>${E(fdt(Date.now()))}</div></div></header>
      <h3>${E(T('The deceased'))}</h3><table>${row('Name', p.name)}${row('Maiden name (née)', p.maiden_name)}${row('NIC number', p.nic)}${row('Date of birth', p.dob)}${row('Age at death', p.age)}${row('Religion', p.religion)}${row('Height (cm)', p.height)}${row('Weight (kg)', p.weight)}${row('Marital status', p.marital)}${row('Profession', p.profession)}${row('Address', p.address)}</table>
      <h3>${E(T('Death'))}</h3><table>${row('Place of death', [de.where, de.country, de.location].filter(Boolean).join(' · '))}${row('Date and time of death', [de.date, de.time].filter(Boolean).join(' '))}${row('Cause of death', de.cause)}${row('Doctor certifying death', de.doctor)}${row('Medical details', (md.checked || []).concat(md.other || []).join(', '))}</table>
      <h3>${E(T('Responsible person'))}</h3><table>${row('Name', r.name)}${row('Relationship with deceased', r.relationship)}${row('Phone number', r.phone)}${row('NIC number', r.nic)}${row('Address', [r.address, r.city, r.country].filter(Boolean).join(', '))}</table>
      <h3>${E(T('Schedule'))}</h3><table>${row('Collection of the deceased', [when(sc.collection_at), sc.collection_from].filter(Boolean).join(' · '))}${row('Place of the wake (veillée)', [sc.wake_place, when(sc.wake_at)].filter(Boolean).join(' · '))}${row('Religious service', [sc.church_place, when(sc.church_at)].filter(Boolean).join(' · '))}${row('Ceremony', when(sc.ceremony_at))}${row('Burial or cremation', [sc.cemetery_place, when(sc.final_at)].filter(Boolean).join(' · '))}
        ${d.bookings.filter(b => b.status !== 'cancelled').map(b => row(b.facility, fdt(b.start) + ' – ' + ES.hm(b.end) + ' (' + b.status + ')')).join('')}</table>
      <h3>${E(T('Order (bon de commande)'))}</h3><table class="lines"><thead><tr><th>${E(T('Service'))}</th><th class="n">${E(T('Qty'))}</th><th class="n">${E(T('Price'))}</th><th class="n">${E(T('Amount'))}</th></tr></thead><tbody>
        ${d.lines.map(l => `<tr><td>${E(l.label)}${l.included ? ' — ' + E(t('plan')) : ''}${l.upgrade ? ' — ' + E(t('upgrade')) : ''}</td><td class="n">${E(l.qty)}</td><td class="n">${l.included ? '0.00' : E(money(l.unit_price))}</td><td class="n">${l.included ? '0.00' : E(money(l.amount))}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td colspan="3">${E(t('total'))}</td><td class="n">${E(rs(f.total))}</td></tr><tr><td colspan="3">${E(t('advance'))}</td><td class="n">${E(rs(f.advance))}</td></tr><tr><td colspan="3"><b>${E(t('due'))}</b></td><td class="n"><b>${E(rs(f.balance))}</b></td></tr></tfoot></table>
      <p class="note">${E(T('Payment of the amount due is required before the coffin leaves the funeral home.'))}</p>
      <div class="sig"><div>${E(T('Lu et approuvé'))}<br>${f.signed_at ? E(f.signed_name) + ' · ' + E(fdt(f.signed_at)) : '<br>_______________________________'}<div id="fiPrintSig"></div></div><div>${E(T('Funeral representative'))}<br>${E(c.sfr || '')}</div></div></div>`;
    const root = document.createElement('div'); root.className = 'fi-print-root'; root.innerHTML = html; document.body.appendChild(root); document.body.classList.add('fi-printing');
    const img = $('#fiSigImg img'); if (img) root.querySelector('#fiPrintSig').innerHTML = `<img alt="Signature" src="${img.src}">`;
    const done = () => { document.body.classList.remove('fi-printing'); root.remove(); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done); setTimeout(() => { window.print(); setTimeout(done, 1000); }, 50);
  }

  /* ================= Settings inside the fiche module: price list, chapels and facilities ================= */
  async function priceList(v) {
    PL = await api('GET', '/api/settings/price-list');
    const items = Object.fromEntries(PL.items.map(i => [i.id, i]));
    v.innerHTML = `<a href="${base}">← ${E(T('Fiche technique'))}</a><div class="fi-head"><h2>${E(T('Price list'))}</h2><span class="sp"></span><a class="btn" href="${base}/facilities">${E(T('Chapels and facilities'))}</a></div>
      ${PL.unpriced ? `<div class="iss warn">${PL.unpriced} ${E(T('active services have no price yet. A fiche that uses one cannot be completed.'))}</div>` : `<div class="iss ok">${E(T('Every active service has a price.'))}</div>`}
      <div class="fc-card"><h3>${E(T('Import from a spreadsheet (CSV)'))}</h3><p class="note">${E(T('One line per service: the service code or its name (English or French), a comma, then the price. Example: emb_art,4500'))}</p>
        <textarea id="plCsv" rows="5" placeholder="item_id,price"></textarea><div class="bar"><label class="btn sm">${E(T('Choose a CSV file'))}<input type="file" accept=".csv,text/csv,text/plain" id="plFile" hidden></label><span class="sp"></span><button class="btn pri" data-act="plImport">${E(T('Import'))}</button></div><div id="plRes"></div></div>
      <div class="fc-card"><div class="fi-ch"><h3>${E(T('Services'))}</h3><span class="sp"></span><button class="btn pri" data-act="plSave">${E(T('Save changes'))}</button></div>
        ${PL.catalogue.map(c => `<div class="fi-sec">${E(c.en)} · ${E(c.fr)}</div>${c.sections.map(s => `<div class="fi-plsec"><b>${E(s.en)}</b>${s.one ? ` <span class="note">${E(T('one choice'))}</span>` : ''}${s.required ? ` <span class="b warn">${E(T('Required'))}</span>` : ''}
          <div class="fi-plrow h"><span>${E(T('Code'))}</span><span>English</span><span>Français</span><span>${E(T('Price (Rs)'))}</span><span>${E(T('Active'))}</span></div>
          ${s.items.map(it => { const p = items[it.id] || {}; return `<div class="fi-plrow${p.active ? '' : ' off'}" data-pl="${E(it.id)}"><code>${E(it.id)}</code><input data-plk="en" value="${E(p.en || it.en)}"><input data-plk="fr" value="${E(p.fr || '')}"><input data-plk="price" type="number" min="0" step="any" value="${p.price == null ? '' : E(p.price)}" placeholder="${E(T('No price'))}"><label class="fi-switch"><input type="checkbox" data-plk="active"${p.active ? ' checked' : ''}><i></i></label></div>`; }).join('')}</div>`).join('')}`).join('')}
        <div class="bar"><span class="sp"></span><button class="btn pri" data-act="plSave">${E(T('Save changes'))}</button></div></div>`;
    const fileIn = $('#plFile'); if (fileIn) fileIn.onchange = async () => { const f0 = fileIn.files[0]; if (f0) $('#plCsv').value = await f0.text(); };
  }
  ACT.plSave = async () => {
    const changed = [];
    document.querySelectorAll('[data-pl]').forEach(row => {
      const id = row.dataset.pl, p = PL.items.find(i => i.id === id) || {}, g = k => row.querySelector(`[data-plk="${k}"]`);
      const o = { id }, price = g('price').value === '' ? null : +g('price').value, active = g('active').checked ? 1 : 0;
      if (price !== (p.price == null ? null : p.price)) o.price = price;
      if (active !== p.active) o.active = !!active;
      if (g('en').value.trim() && g('en').value.trim() !== p.en) o.en = g('en').value.trim();
      if (g('fr').value.trim() && g('fr').value.trim() !== (p.fr || '')) o.fr = g('fr').value.trim();
      if (Object.keys(o).length > 1) changed.push(o);
    });
    if (!changed.length) return toast(T('Nothing changed.'));
    try { const r = await api('PUT', '/api/settings/price-list', { items: changed }); toast(r.updated + ' ' + T('service(s) updated.')); refresh(); } catch (e) { fail(e); }
  };
  ACT.plImport = async () => {
    try {
      const r = await api('POST', '/api/settings/price-list/import', { csv: $('#plCsv').value });
      const html = `<div class="iss ${r.unmatched.length ? 'warn' : 'ok'}">${r.updated} ${E(T('price(s) updated'))}, ${r.unchanged} ${E(T('unchanged'))}${r.unmatched.length ? ', ' + r.unmatched.length + ' ' + E(T('line(s) not matched')) : ''}.</div>${r.unmatched.length ? tbl([['Line', 'line', 'r'], ['Text', 'text'], ['Why', x => E(T(x.why))]], r.unmatched) : ''}`;
      if (!r.unmatched.length) { toast(T('Price list imported.')); await priceList($('#view')); }
      $('#plRes').innerHTML = html;
    } catch (e) { fail(e); }
  };
  async function facilitiesPage(v) {
    const r = await api('GET', '/api/settings/facilities');
    v.innerHTML = `<a href="${base}">← ${E(T('Fiche technique'))}</a><div class="fi-head"><h2>${E(T('Chapels and facilities'))}</h2><span class="sp"></span><a class="btn" href="${base}/prices">${E(T('Price list'))}</a><button class="btn pri" data-act="facNew">+ ${E(T('Add'))}</button></div>
      <div class="fc-card"><div class="fg"><label class="f">${E(T('Set-up and cleaning time around each chapel booking (minutes)'))}<input type="number" min="0" max="240" id="facBuf" value="${E(r.buffer_min)}"></label></div><div class="bar"><button class="btn sm" data-act="facBuf">${E(T('Save'))}</button></div></div>
      <div class="fc-card"><p class="note">${E(T('Chapels can only be booked within their opening hours. Choir, singer, priest and pandit have no fixed hours. Leave the price empty until it is confirmed.'))}</p>
        <div class="fi-facrow h"><span>${E(T('Code'))}</span><span>${E(T('Kind'))}</span><span>${E(T('Name'))}</span><span>${E(T('Price (Rs)'))}</span><span>${E(T('Opens'))}</span><span>${E(T('Closes'))}</span><span>${E(T('Active'))}</span><span></span></div>
        ${r.facilities.map(f => `<div class="fi-facrow${f.active ? '' : ' off'}" data-fac="${E(f.id)}"><code>${E(f.id)}</code><span>${E(T(KIND[f.kind] || f.kind))}</span><input data-fk="name" value="${E(f.name)}"><input data-fk="price" type="number" min="0" step="any" value="${f.price == null ? '' : E(f.price)}"><input data-fk="open" type="time" value="${E(f.open || '')}"><input data-fk="close" type="time" value="${E(f.close || '')}"><label class="fi-switch"><input type="checkbox" data-fk="active"${f.active ? ' checked' : ''}><i></i></label><button class="btn sm" data-act="facSave" data-id="${E(f.id)}">${E(T('Save'))}</button></div>`).join('')}</div>`;
    PL = r;
  }
  ACT.facSave = async d => {
    const row = document.querySelector(`[data-fac="${d.id}"]`), g = k => row.querySelector(`[data-fk="${k}"]`);
    try { await api('PATCH', '/api/settings/facilities/' + enc(d.id), { name: g('name').value, price: g('price').value === '' ? null : +g('price').value, open: g('open').value || null, close: g('close').value || null, active: g('active').checked }); toast(T('Saved.')); refresh(); } catch (e) { fail(e); }
  };
  ACT.facBuf = async () => { try { await api('POST', '/api/settings/facilities', { buffer_min: +$('#facBuf').value }); toast(T('Saved.')); refresh(); } catch (e) { fail(e); } };
  ACT.facNew = () => ask(T('Add a chapel or facility'), [{ k: 'id', l: T('Code'), req: true, help: T('Short code, e.g. CH-NEW') }, { k: 'kind', l: T('Kind'), t: 'select', o: (PL && PL.kinds || []).map(k => [k, T(KIND[k] || k)]), req: true }, { k: 'name', l: T('Name'), req: true },
    { k: 'price', l: T('Price (Rs)'), t: 'number' }, { k: 'open', l: T('Opens'), t: 'time' }, { k: 'close', l: T('Closes'), t: 'time' }], T('Add'), vals => api('POST', '/api/settings/facilities', Object.assign(vals, { price: vals.price === '' ? null : vals.price, open: vals.open || null, close: vals.close || null })));
})();
