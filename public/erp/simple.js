/* Elie & Sons — simpler screens, for the testing instance (server variable SIMPLE_UI=1). Nothing here runs on the live site
   until that variable is set there.
   - "My work" home page: what needs this person today, by what their role can do (/api/mywork).
   - Case page: a progress bar and one next-step button; costs, vehicle runs and history fold away.
   - Menus: Funeral Operations keeps Cases, First call, Fiche technique and Flower shop; the day sheet, dispatch board and transfer
     requests move to Planning; older fleet screens are for administrators; Fleet, Staff, Costing, Reports and Settings sit
     under "More modules". */
'use strict';
(() => {
  const enc = encodeURIComponent;
  let navDone = false;
  window.simpleNav = () => {
    if (navDone || typeof NAV === 'undefined') return; navDone = true;
    NAV.dashboard = { t: 'Home', pages: [['mywork', 'My work', 'dashboard.read'], ['directors', 'Case board', 'dashboard.read'], ['home', 'Figures', 'dashboard.read']] };
    NAV.operations = { t: 'Funerals', pages: [['cases', 'Cases', 'case.read'], ['intake', 'First call', 'intake.write'], ['fiches', 'Fiche technique', 'fiche.write|case.read'], ['flowers', 'Flower shop', 'flowers.order|flowers.shop'],
      ['sales', 'Sales list (old)', 'settings.admin'], ['status', 'Funeral status (old)', 'settings.admin'], ['wizard', 'Create funeral operation (old)', 'settings.admin'], ['runs', 'Vehicle runs', 'settings.admin'], ['sync', 'Mobile sync exceptions', 'settings.admin']] };
    NAV.planning = { t: 'Planning', pages: [['dayboard', 'Funeral day sheet', 'case.read'], ['board', 'Dispatch board', 'case.read'], ['transfers', 'Transfer requests', 'transfer.allocate'], ['calendar', 'Resource calendar', 'case.read'], ['tracking', 'Live tracking', 'tracking.read']] };
    if (typeof PLANNER_LINK !== 'undefined') delete PLANNER_LINK.planning; // Planning now holds the ERP's own day sheet and boards
    if (S.me && can('case.read') && !S.me.nav.includes('planning')) { const i = S.me.nav.indexOf('operations'); S.me.nav.splice(i < 0 ? S.me.nav.length : i + 1, 0, 'planning'); }
  };
  const SECONDARY = /(^|[#/])(fleet|staff|finance|reports|settings)([/]|$)/;
  window.simpleNavDom = (nav, g) => {
    const links = [...nav.querySelectorAll('a')].filter(a => !a.classList.contains('allmods'));
    const sec = links.filter(a => SECONDARY.test((a.getAttribute('href') || '').replace(/^\/planner\//, '/')));
    if (!sec.length) return;
    const d = document.createElement('details'); d.className = 'nav-more'; if (/^(fleet|staff|finance|reports|settings)$/.test(g)) d.open = true;
    d.innerHTML = `<summary>${E(T('More modules'))}</summary>`; sec.forEach(a => d.appendChild(a)); nav.appendChild(d);
  };

  /* ---------- My work ---------- */
  PAGES.mywork = async v => {
    const d = await api('GET', '/api/mywork');
    const row = i => `<a class="mw-item" href="#/operations/cases/${enc(i.id)}"><b>${E(i.id)}</b><span>${E(i.deceased)}</span><span class="note">${E(T(i.note || ''))}</span></a>`;
    const card = s => `<div class="panel mw-card"><div class="bar" style="margin-bottom:6px"><h3 style="margin:0">${E(T(s.title))}</h3><span class="b ${s.count ? 'warn' : ''}">${s.count}</span><span class="sp"></span>${s.act ? `<a class="btn sm ${s.key === 'calls' ? 'pri' : ''}" href="${E(s.act.href)}">${s.key === 'calls' ? '+ ' : ''}${E(T(s.act.label))}</a>` : ''}</div>
      ${s.items.length ? `<div class="mw-list">${s.items.map(row).join('')}</div>${s.count > s.items.length ? `<p class="note">${E(T('and'))} ${s.count - s.items.length} ${E(T('more'))}</p>` : ''}` : `<p class="note">${E(T(s.empty))}</p>`}</div>`;
    const busy = d.sections.filter(s => s.count || s.key === 'calls'), quiet = d.sections.filter(s => !s.count && s.key !== 'calls');
    v.innerHTML = `<p class="note">${E(T('What needs you now, updated'))} ${E(fdt(d.now))}.</p>
      ${d.sections.length ? `<div class="mw-grid">${busy.map(card).join('')}</div>${quiet.length ? `<details class="mw-quiet"><summary>${E(T('Nothing waiting'))}: ${quiet.map(s => E(T(s.title))).join(', ')}</summary><div class="mw-grid">${quiet.map(card).join('')}</div></details>` : ''}`
        : `<p class="note">${E(T('Nothing is assigned to your role here. Use the menu on the left.'))}</p>`}`;
  };

  /* ---------- case page: progress and the next step ---------- */
  const NOT_YET = ['Quotation', 'Not yet deceased'];
  function nextStep(p, id) {
    const f = p.facts, ct = f.client_type;
    if (f.closed) return { text: 'This case is closed.' };
    if (!ct) return { text: 'Sort the case: choose the client type.', who: 'Sales', act: 'inSort', perm: 'sales.write', label: 'Sort the case' };
    if (!f.has_sfr && !NOT_YET.includes(ct)) return { text: 'Give the case to a funeral representative (SFR).', who: 'the coordinator', act: 'inAssignSfr', perm: 'sfr.assign', label: 'Assign the SFR' };
    if (ct === 'Scheme' && f.scheme && f.scheme !== 'Clear') return { text: f.scheme === 'On hold' ? 'The scheme system has put the case on hold: arrears to settle there.' : 'Waiting for the scheme system to confirm the contract and plan.', who: 'the coordinator', act: 'slAnswer', perm: 'sfr.assign|sales.write', label: "Record the scheme's answer" };
    if (NOT_YET.includes(ct)) return { text: 'When the family confirms, change the client type, then activate the case.', who: 'Sales', act: 'inSort', perm: 'sales.write', label: 'Change the client type' };
    if (f.intake_status !== 'Active') return { text: 'The family has confirmed? Activate the case so the SFR goes to the place of death.', who: 'Sales', act: 'inActivate', perm: 'sales.write', label: 'Activate the case' };
    if (!f.transfer && p.stage <= 4) return { text: 'Ask the QC Officer for the transfer vehicle.', who: 'Sales', act: 'inTransfer', perm: 'sales.write', label: 'Request the transfer' };
    if (!f.fiche) return { text: 'Open the fiche technique with the family.', who: 'Sales or the SFR', act: 'nxFiche', perm: 'fiche.write', label: 'Open the fiche technique' };
    if (f.fiche !== 'Completed') return { text: 'Complete the fiche technique: services, planner and signature.', who: 'Sales or the SFR', href: '#/operations/fiches/' + enc(id), perm: 'fiche.write|case.read', label: 'Open the fiche technique' };
    const byStage = { 7: ['Bookings confirmed. Next: the morgue entry (QC 1).', 'the QC team'], 8: ['In the morgue. Next: preparation.', 'the QC team'], 9: ['In preparation. Next: QC 2.', 'the QC team'], 10: ['QC 2 passed. Next: the cold room.', 'the QC team'],
      11: ['In the cold room. Next: store and flowers ready.', 'the store and the florist'], 12: ['Ready. Next: the payment check before release.', 'Finance', '#/billing/clearance', 'Payment clearance'], 13: ['The payment must be cleared before release.', 'Finance', '#/billing/clearance', 'Payment clearance'],
      14: ['Funeral. Follow it on the day sheet.', 'Operations', '#/planning/dayboard', 'Funeral day sheet'], 15: ['Returns and rental checks.', 'the QC Officer'], 16: ['Closing: invoices settled and the case closed.', 'Finance'] }[p.stage] || ['', ''];
    return { text: byStage[0], who: byStage[1], href: byStage[2], label: byStage[3], perm: 'case.read' };
  }
  window.caseNextPanel = async (id, el) => {
    if (!el) return; let p; try { p = await api('GET', '/api/cases/' + enc(id) + '/progress'); } catch (e) { el.innerHTML = ''; return; }
    const n = nextStep(p, id), mine = n.perm && can(n.perm) && !ro();
    const btn = !mine || !n.label ? '' : n.act ? `<button class="btn pri" data-act="${E(n.act)}">${E(T(n.label))}</button>` : n.href ? `<a class="btn pri" href="${E(n.href)}">${E(T(n.label))}</a>` : '';
    el.innerHTML = `<div class="panel nx"><div class="nx-bar">${p.columns.map(c => `<div class="nx-seg ${c.state}"><span>${E(T(c.label))}</span></div>`).join('')}</div>
      <div class="nx-now"><div><div class="small muted">${E(T('Now'))} · ${E(T('step'))} ${p.stage} ${E(T('of'))} ${p.stages}</div><b>${E(T(p.label))}</b></div>
        <div class="nx-next"><div class="small muted">${E(T('Next step'))}${n.who ? ' · ' + E(T(n.who)) : ''}</div><div>${E(T(n.text))}</div></div>${btn}</div></div>`;
  };
  ACT.nxFiche = async () => { const id = S.case && S.case.id; if (!id) return; try { await api('POST', '/api/fiches', { case_id: id }); } catch (e) { if (!/exist|already/i.test(e.message + ' ' + (e.code || ''))) { toast(errText(e)); return; } } location.hash = '#/operations/fiches/' + enc(id); };
})();
