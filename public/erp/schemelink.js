/* Elie & Sons — link to the separate Funeral Scheme system.
   window.schemeLinkPanel(caseId, el): on a Scheme case, where the case stands with the scheme system (sent, waiting for its answer,
   clear or on hold, plan), with "Open in the scheme system" and, until the two systems are connected, "Record the answer" by hand.
   window.schemeLinkSettings(v): Settings → Scheme system link (name, link to open a case there, address that receives cases).
   The server decides everything (server/modules/schemelink.js); these screens only call the API. */
'use strict';
(() => {
  const enc = encodeURIComponent;
  const TONE = { 'Awaiting answer': 'warn', Clear: 'ok', 'On hold': 'bad' };
  const badge = s => `<span class="b ${TONE[s] || ''}">${E(T(s))}</span>`;
  const tile = (k, v, d) => `<div class="fc-tile"><div class="k">${E(T(k))}</div><div class="v">${v || '—'}</div>${d ? `<div class="d">${E(d)}</div>` : ''}</div>`;
  let cur = null;

  /* The scheme is administered in the separate system: the Funeral Scheme menu keeps only Repatriation & Tombscare and the plan
     contents (used by the fiche when the scheme system does not send the items a plan covers). */
  let navDone = false;
  window.schemeLinkNav = () => {
    if (navDone || typeof NAV === 'undefined' || !NAV.scheme) return; navDone = true;
    NAV.scheme = { t: 'Repatriation & Tombscare', pages: [['specialist', 'Repatriation & Tombscare', 'case.read|scheme.read'], ['contracts', 'Plan contents', 'scheme.read|settings.admin']] };
    const inner = PAGES.contracts; PAGES.contracts = (v, arg) => inner(v, arg && arg.startsWith('@plans') ? arg : '@plans');
  };

  window.schemeLinkPanel = async (caseId, el) => {
    if (!el) return; let s;
    try { s = await api('GET', '/api/cases/' + enc(caseId) + '/scheme-link'); } catch (e) { el.innerHTML = ''; return; }
    const h = s.handoff;
    if (!s.external || (!h && !(S.case && S.case.client_type === 'Scheme'))) { el.innerHTML = ''; return; }
    cur = { caseId, s };
    const canAnswer = (can('sfr.assign') || can('sales.write')) && !ro();
    const sent = !h ? T('Not sent yet') : h.pushed_at ? T('Received by the scheme system') + ' · ' + fdt(h.pushed_at) : s.connected ? (h.last_error ? T('Not delivered yet, trying again') : T('Waiting to be sent')) : T('The two systems are not connected yet');
    const ans = !h || h.status === 'Awaiting answer' ? T('No answer yet') : badge(h.status) + (h.answered_at ? `<div class="small">${E(fdt(h.answered_at))} · ${E(h.answered_by || '')}${h.answer_source === 'by hand' ? ' · ' + E(T('recorded by hand')) : ''}</div>` : '');
    el.innerHTML = `<div class="panel" style="margin-bottom:12px"><div class="bar" style="margin-bottom:6px"><h3 style="margin:0">${E(s.system)}</h3>${badge(h ? h.status : 'Awaiting answer')}<span class="note">${E(T('Contract, arrears and plan are handled in the scheme system.'))}</span><span class="sp"></span>
        ${s.open_url ? `<a class="btn sm" href="${E(s.open_url)}" target="_blank" rel="noopener noreferrer">${E(T('Open in'))} ${E(s.system)}</a>` : ''}
        ${canAnswer ? `<button class="btn sm ${h && h.status !== 'Awaiting answer' ? '' : 'pri'}" data-act="slAnswer">${E(T('Record the answer'))}</button>` : ''}
        ${canAnswer && s.connected ? `<button class="btn sm" data-act="slResend">${E(T('Send again'))}</button>` : ''}</div>
      <div class="fc-tiles">${tile('FS number', E((h && (h.contract_no || h.fs_number)) || ''))}${tile('Sent', E(sent))}${tile('Answer', ans)}${tile('Plan', E((h && h.plan) || ''))}${h && h.arrears_months ? tile('Arrears', E(h.arrears_months + ' ' + T(h.arrears_months === 1 ? 'month' : 'months'))) : ''}</div>
      ${h && h.note ? `<p class="note">${E(h.note)}</p>` : ''}
      ${h && h.entitlements && h.entitlements.length ? `<p class="small">${E(T('Items the plan covers'))}: ${E(h.entitlements.map(x => x.item_id + (x.qty > 1 ? ' ×' + x.qty : '')).join(', '))}</p>` : ''}</div>`;
  };
  ACT.slAnswer = () => {
    const h = cur.s.handoff || {};
    ask(T('Answer from') + ' ' + cur.s.system + ' — ' + cur.caseId, [
      { k: 'status', l: 'Answer', t: 'select', o: [['clear', 'Clear: the case can start'], ['on_hold', 'On hold: arrears to settle in the scheme system']], v: h.status === 'On hold' ? 'on_hold' : h.status === 'Clear' ? 'clear' : '', req: true, w: 'w3' },
      { k: 'contract_no', l: 'Contract (FS) number', v: h.contract_no || h.fs_number || '' }, { k: 'plan', l: 'Plan', v: h.plan || '' }, { k: 'arrears_months', l: 'Months in arrears', t: 'number', v: h.arrears_months || '' },
      { k: 'note', l: 'Note (who confirmed it, reference)', t: 'textarea', w: 'w3' }], 'Save',
      b => api('POST', '/api/cases/' + enc(cur.caseId) + '/scheme-link/answer', b), { intro: `<p class="note">${E(T('Use this until the two systems are connected: record what the scheme system shows for this case.'))}</p>`, ok: T('Answer recorded.') });
  };
  ACT.slResend = async () => { try { await api('POST', '/api/cases/' + enc(cur.caseId) + '/scheme-link/resend'); toast(T('The case will be sent again.')); refresh(); } catch (e) { toast(errText(e)); } };

  window.schemeLinkSettings = async v => {
    const c = await api('GET', '/api/settings/scheme-system');
    v.innerHTML = `<a href="#/operations/fiches">← ${E(T('Fiche technique'))}</a><div class="fi-head"><h2>${E(T('Scheme system link'))}</h2></div>
      <p class="note">${E(T('The funeral scheme (contracts, contributions, arrears, KYC, plans) is handled in a separate system. Scheme cases are handed to it after the first call, and its answer releases the start gate and sets the plan on the fiche.'))}</p>
      <form id="slForm" class="fg">
        <label class="f">${E(T('Name shown to staff'))}<input name="name" value="${E(c.name)}"></label>
        <label class="f w3">${E(T('Link to open a case in the scheme system'))} <span class="note">${E(T('https://…, with {case} for the case number and {fs} for the FS number'))}</span><input name="open_url" value="${E(c.open_url)}" placeholder="https://scheme.example/cases?ref={case}&amp;fs={fs}"></label>
        <label class="f w3">${E(T('Address that receives new Scheme cases (optional)'))} <span class="note">${E(T('The scheme system can also fetch them itself.'))}</span><input name="webhook_url" value="${E(c.webhook_url)}" placeholder="https://scheme.example/api/elie-cases"></label>
        <p class="note w3">${E(c.key_set ? T('The shared key is set on the server.') : T('The shared key (SCHEME_LINK_KEY) is not set on the server yet, so the scheme system cannot connect.'))}</p>
        <div class="w3"><button class="btn pri" type="submit">${E(T('Save'))}</button></div></form>`;
    v.querySelector('#slForm').onsubmit = async ev => { ev.preventDefault(); try { await api('PUT', '/api/settings/scheme-system', readForm(ev.target)); toast(T('Saved.')); } catch (e) { toast(errText(e)); } };
  };
})();
