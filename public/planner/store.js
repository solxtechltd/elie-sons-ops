'use strict';
/* Fleet Planner — shared storage. The planner's data (bookings, vehicles, servicing, fuel, photos, benchmarks…) is kept in the
   system's database on the server, so every browser and every user sees the same planner. Loads everything before the
   planner starts, saves each change in the background, and merges with changes saved by someone else in the meantime.
   "Seen" marks stay in this browser (they are personal). Without a sign-in the planner can still run on sample data kept
   in this browser only, clearly marked. */
(function () {
  const LOCAL_ONLY = ['seen'], PFX = 'elie-fleet2-';
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  let tok = null; try { tok = sessionStorage.getItem('es-erp-token') || localStorage.getItem('es-erp-token'); } catch (e) { }
  const cache = {}, base = {}, rev = {}, timers = {}, busy = {}, again = {};
  let mode = 'local', canEdit = false, maxRev = 0, me = null;
  const lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(PFX + k)); return v == null ? d : v; } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(PFX + k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, tok ? { Authorization: 'Bearer ' + tok } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; e.code = j.code; e.details = j.details; throw e; } return j;
  }

  /* ---- three-way merge: keep the other person's changes and ours ---- */
  const idOf = x => x && typeof x === 'object' && !Array.isArray(x) && x.id != null ? 'id:' + x.id : 'j:' + JSON.stringify(x);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function merge(b, mine, theirs) {
    if (Array.isArray(mine) && Array.isArray(theirs)) {
      const bm = new Map((Array.isArray(b) ? b : []).map(x => [idOf(x), x])), mm = new Map(mine.map(x => [idOf(x), x])), out = new Map(theirs.map(x => [idOf(x), x]));
      for (const [k, x] of mm) if (!bm.has(k) || !same(bm.get(k), x)) out.set(k, x); // added or changed by us
      for (const k of bm.keys()) if (!mm.has(k)) out.delete(k); // removed by us
      return [...out.values()];
    }
    if (mine && theirs && typeof mine === 'object' && typeof theirs === 'object' && !Array.isArray(mine) && !Array.isArray(theirs)) {
      const bo = b && typeof b === 'object' && !Array.isArray(b) ? b : {}, out = Object.assign({}, theirs);
      for (const k of Object.keys(mine)) if (!(k in bo) || !same(bo[k], mine[k])) out[k] = k in theirs && k in bo && !same(bo[k], theirs[k]) ? merge(bo[k], mine[k], theirs[k]) : mine[k];
      for (const k of Object.keys(bo)) if (!(k in mine)) delete out[k];
      return out;
    }
    return mine;
  }

  /* ---- saving ---- */
  async function push(k) {
    if (busy[k]) { again[k] = true; return; }
    busy[k] = true; status('saving');
    try {
      for (let i = 0; i < 4; i++) {
        const value = clone(cache[k]);
        try { const r = await api('PUT', '/api/planner/state/' + encodeURIComponent(k), { value, rev: rev[k] || 0 }); rev[k] = r.rev; base[k] = value; maxRev = Math.max(maxRev, r.rev); break; }
        catch (e) {
          if (e.code !== 'STALE') throw e;
          const theirs = e.details.value; cache[k] = merge(base[k], cache[k], theirs); base[k] = clone(theirs); rev[k] = e.details.rev; merged = true;
        }
      }
      status(merged ? 'merged' : 'saved');
    } catch (e) { status('error', e.message); }
    finally { busy[k] = false; if (again[k]) { again[k] = false; push(k); } }
  }
  let merged = false;

  /* ---- the planner's storage interface (same as before: get / set) ---- */
  window.PlannerStore = {
    get canEdit() { return mode === 'local' || canEdit; },
    get(k, d) { if (mode === 'local' || LOCAL_ONLY.includes(k)) return lsGet(k, d); return k in cache ? cache[k] : d; },
    set(k, v) {
      if (mode === 'local' || LOCAL_ONLY.includes(k)) return lsSet(k, v);
      if (!canEdit) { status('readonly'); return true; }
      cache[k] = v; clearTimeout(timers[k]); timers[k] = setTimeout(() => push(k), k === 'tol' || k === 'bm' ? 900 : 250); return true;
    }
  };
  /* save before the page closes */
  addEventListener('pagehide', () => { for (const k in timers) { clearTimeout(timers[k]); } Object.keys(timers).forEach(k => { if (!busy[k] && !same(base[k], cache[k]) && tok) try { fetch('/api/planner/state/' + encodeURIComponent(k), { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify({ value: cache[k], rev: rev[k] || 0 }) }); } catch (e) { } }); });

  /* ---- view-only roles (auditor, executive…): every control that changes the planner is hidden and blocked here;
     the server refuses their saves in any case (READ_ONLY / FORBIDDEN) ---- */
  const RO_SEL = '[data-new],[data-edit],[data-assign],[data-addveh],[data-editveh],[data-renew],[data-editph],[data-editout],[data-sw],[data-addroute],[data-rmph],[data-mainph],[data-okcause],[data-astart],[data-apause],[data-aresume],[data-aend],[data-afuel],#mSave';
  const RO_INPUT = '[data-photo],[data-bmk],[data-bmm],[data-tol],[data-cause]';
  const viewOnly = () => mode === 'shared' && !canEdit;
  function lockInputs(root) { if (viewOnly()) (root || document).querySelectorAll(RO_INPUT).forEach(i => { i.disabled = true; i.title = 'View only'; }); }
  const block = e => { if (!viewOnly()) return; const t = e.target.closest && e.target.closest(e.type === 'click' ? RO_SEL : e.type === 'submit' ? 'form' : RO_INPUT); if (!t) return; e.preventDefault(); e.stopImmediatePropagation(); status('readonly-view'); };
  ['click', 'submit', 'change', 'input'].forEach(t => document.addEventListener(t, block, true));

  /* ---- status bar ---- */
  const bar = document.createElement('div'); bar.id = 'psbar'; bar.setAttribute('role', 'status');
  const css = document.createElement('style');
  css.textContent = `#psbar{position:fixed;right:12px;bottom:12px;z-index:3000;max-width:min(460px,calc(100vw - 24px));background:var(--card,#fff);color:var(--ink,#172033);border:1px solid var(--line,#e2e6ec);border-radius:8px;box-shadow:0 6px 24px rgba(16,38,74,.18);padding:8px 12px;font:14px/1.4 "Source Sans 3",system-ui,sans-serif;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
#psbar .dot{width:9px;height:9px;border-radius:50%;background:var(--ok,#1d7a46);flex:none}#psbar.warn .dot{background:var(--warn,#9a5b00)}#psbar.err .dot{background:var(--red,#b0261c)}
#psbar button,#psbar a{font:inherit;font-weight:600;border:1px solid var(--line,#e2e6ec);background:var(--sky,#eef2f8);color:var(--ink,#172033);border-radius:6px;padding:4px 10px;cursor:pointer;text-decoration:none}
body.ro [data-new],body.ro [data-edit],body.ro [data-assign],body.ro [data-addveh],body.ro [data-editveh],body.ro [data-renew],body.ro [data-editph],body.ro [data-editout],body.ro [data-sw],body.ro [data-addroute],body.ro [data-rmph],body.ro [data-mainph],body.ro [data-okcause],body.ro [data-astart],body.ro [data-apause],body.ro [data-aresume],body.ro [data-aend],body.ro [data-afuel],body.ro #mSave{display:none!important}
#pslog{position:fixed;inset:0;z-index:3100;background:rgba(16,38,74,.55);display:flex;align-items:center;justify-content:center;padding:16px}
#pslog form{background:var(--card,#fff);color:var(--ink,#172033);border-radius:10px;padding:22px;width:min(380px,100%);display:flex;flex-direction:column;gap:8px;font:15px "Source Sans 3",system-ui,sans-serif}
#pslog h2{margin:0;font:600 24px "Cormorant Garamond",Georgia,serif;color:var(--deep,#10264a)}#pslog input{min-height:42px;padding:6px 10px;border:1px solid var(--line,#e2e6ec);border-radius:6px;font:inherit}
#pslog .pri{min-height:44px;border:0;border-radius:6px;background:var(--blue,#1b3766);color:#fff;font-weight:600;cursor:pointer}#pslog .lnk{background:none;border:0;color:var(--mute,#5a6577);text-decoration:underline;cursor:pointer;font:inherit}#pslog .er{color:var(--red,#b0261c)}`;
  let hideT;
  function status(s, msg) {
    if (!bar.isConnected) document.body.appendChild(bar);
    clearTimeout(hideT); bar.className = ''; bar.hidden = false;
    const who = me ? ' · ' + esc(me.username) : '';
    if (s === 'local') { bar.className = 'warn'; bar.innerHTML = '<span class="dot"></span><span>Sample data in <b>this browser only</b> — others will not see your changes.</span><button type="button" data-ps="login">Sign in to share</button>'; return; }
    if (s === 'readonly-view') { bar.className = 'warn'; bar.innerHTML = '<span class="dot"></span><span>Shared planner · <b>view only</b> for your role' + (me ? ' (' + esc(me.role) + ')' : '') + '. Bookings and vehicles cannot be changed.</span>'; return; }
    if (s === 'readonly') { bar.className = 'warn'; bar.innerHTML = '<span class="dot"></span><span>Shared planner · your role can view but not change it' + who + '. This change was not saved.</span>'; return; }
    if (s === 'saving') { bar.innerHTML = '<span class="dot"></span><span>Saving to the shared database…</span>'; return; }
    if (s === 'error') { bar.className = 'err'; bar.innerHTML = '<span class="dot"></span><span>Not saved: ' + esc(msg) + '</span><button type="button" data-ps="retry">Try again</button>'; return; }
    if (s === 'other') { bar.className = 'warn'; bar.innerHTML = '<span class="dot"></span><span>' + esc(msg) + ' updated the planner.</span><button type="button" data-ps="reload">Refresh</button>'; return; }
    if (s === 'merged') { merged = false; bar.className = 'warn'; bar.innerHTML = '<span class="dot"></span><span>Saved together with changes made by someone else.</span><button type="button" data-ps="reload">Refresh to see them</button>'; return; }
    bar.innerHTML = '<span class="dot"></span><span>' + (s === 'saved' ? 'Saved · shared with everyone' : 'Shared planner · same data for every user') + who + '</span>';
    hideT = setTimeout(() => { bar.hidden = true; }, s === 'saved' ? 2500 : 5000);
  }
  bar.addEventListener('click', e => {
    const a = e.target.closest('[data-ps]'); if (!a) return;
    if (a.dataset.ps === 'reload') location.reload();
    else if (a.dataset.ps === 'login') login();
    else if (a.dataset.ps === 'retry') Object.keys(cache).forEach(k => { if (!same(base[k], cache[k])) push(k); });
  });

  /* ---- sign-in (same account as the Operations system) ---- */
  function login(err) {
    return new Promise(res => {
      const w = document.createElement('div'); w.id = 'pslog';
      w.innerHTML = `<form><h2>Fleet Planner</h2><p style="margin:0;color:var(--mute,#5a6577)">Sign in with your Elie &amp; Sons account to use the shared planner — the same bookings, vehicles and servicing for every user.</p>
        ${err ? `<p class="er">${esc(err)}</p>` : ''}<label>Username<br><input name="u" autocomplete="username" autocapitalize="none" required style="width:100%"></label><label>Password<br><input name="p" type="password" autocomplete="current-password" required style="width:100%"></label>
        <p class="er" id="psle" hidden></p><button class="pri">Sign in</button><button type="button" class="lnk" data-x>Continue without signing in (sample data, this browser only)</button></form>`;
      document.body.appendChild(w); w.querySelector('input').focus();
      w.querySelector('[data-x]').onclick = () => { w.remove(); res(false); };
      w.querySelector('form').onsubmit = async ev => {
        ev.preventDefault(); const f = ev.target, le = w.querySelector('#psle');
        try {
          const r = await api('POST', '/api/auth/login', { username: f.u.value.trim(), password: f.p.value, kind: 'erp' });
          tok = r.token; try { sessionStorage.setItem('es-erp-token', tok); } catch (e) { }
          if (mode === 'local' && window.__plannerStarted) location.reload(); else { w.remove(); res(true); }
        } catch (e) { le.textContent = e.code === 'MFA_REQUIRED' || e.code === 'MFA_ENROLMENT_REQUIRED' || e.code === 'MFA_ENROL' ? 'This account uses an authenticator code: sign in from the Operations system (/erp/) first, then open the Fleet Planner.' : e.message; le.hidden = false; }
      };
    });
  }

  /* ---- load, then start the planner ---- */
  async function load() {
    const s = await api('GET', '/api/planner/state'); canEdit = s.canEdit; maxRev = s.rev;
    for (const [k, x] of Object.entries(s.items)) { cache[k] = x.value; base[k] = clone(x.value); rev[k] = x.rev; }
    mode = 'shared';
  }
  function startPlanner() { window.__plannerStarted = true; const sc = document.createElement('script'); sc.src = 'planner.js'; document.body.appendChild(sc); }
  async function boot() {
    document.head.appendChild(css);
    for (let tries = 0; tries < 3; tries++) {
      if (!tok && !(await login())) break;
      try { me = await api('GET', '/api/me'); await load(); break; }
      catch (e) {
        if (e.status === 401) { tok = null; try { sessionStorage.removeItem('es-erp-token'); } catch (x) { } continue; }
        if (e.status === 403) return refused(e);
        alertLocal = 'Could not reach the shared database (' + e.message + ').'; break;
      }
    }
    startPlanner();
    if (mode === 'local') { status('local'); if (alertLocal) bar.querySelector('span:nth-child(2)').insertAdjacentHTML('afterbegin', esc(alertLocal) + ' '); return; }
    if (canEdit) status('ok'); else { document.body.classList.add('ro'); status('readonly-view'); lockInputs(); new MutationObserver(() => lockInputs()).observe(document.body, { childList: true, subtree: true }); }
    /* someone else's changes: offer a refresh */
    setInterval(async () => {
      if (document.hidden) return;
      try {
        const s = await api('GET', '/api/planner/state?since=' + maxRev);
        const others = Object.entries(s.items).filter(([k, x]) => x.rev > (rev[k] || 0));
        maxRev = Math.max(maxRev, s.rev); if (others.length) status('other', [...new Set(others.map(([, x]) => x.by))].join(', '));
      } catch (e) { }
    }, 20000);
  }
  let alertLocal = '';
  /* signed in but not allowed (e.g. an account limited to one branch: this preview covers the whole fleet) → the ERP's own pages */
  function refused(e) {
    const scoped = e.code === 'BRANCH_SCOPED', w = document.createElement('div'); w.id = 'pslog';
    w.innerHTML = `<form><h2>Fleet Planner</h2><p style="margin:0">${esc(e.message)}</p>${scoped ? '<p style="margin:0;color:var(--mute,#5a6577)">Opening the fleet and planning pages for your branch…</p>' : ''}<a class="pri" style="display:flex;align-items:center;justify-content:center;text-decoration:none" href="/erp/#/${scoped ? 'planning/calendar' : 'dashboard/home'}">${scoped ? 'Open Resource Planning' : 'Back to the ERP'}</a><a class="lnk" style="text-align:center" href="/erp/#/fleet/vehicles">${scoped ? 'Fleet Management (your branch)' : ''}</a></form>`;
    document.body.appendChild(w); if (scoped) setTimeout(() => { location.replace('/erp/#/planning/calendar'); }, 2500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
