/* Directors' case board (Dashboard → Case board) and the funeral day sheet (Funeral Operations → Funeral day sheet). */
'use strict';
(() => {
  const when = ms => ms ? fdt(ms) : '—';
  PAGES.directors = async v => {
    const d = await api('GET', '/api/directors/board');
    const tile = (k, n, warn) => `<div class="fc-tile${warn && n ? ' bad' : ''}"><div class="k">${E(T(k))}</div><div class="v" style="font-size:22px">${E(n)}</div></div>`;
    const card = c => `<a class="bd-card${c.flags.length ? ' flag' : ''}" href="#/operations/cases/${encodeURIComponent(c.id)}">
        <div class="bd-top"><b>${E(c.id)}</b><span class="bd-stage">${E(c.stage)}. ${E(T(c.label))}</span></div>
        <div class="bd-name">${E(c.deceased)}</div>
        <div class="bd-meta">${c.sfr ? `<span>${E(T('SFR'))} ${E(c.sfr)}</span>` : `<span class="bd-warn">${E(T('No SFR'))}</span>`}${c.funeral_at ? `<span>${E(T('Funeral'))} ${E(when(c.funeral_at))}</span>` : ''}${c.tag ? `<span>${E(T('Tag'))} ${E(c.tag)}</span>` : ''}</div>
        <div class="bd-chips">${c.fiche ? `<span class="b ${c.fiche === 'Completed' ? 'ok' : 'info'}">${E(T('Fiche'))}: ${E(T(c.fiche))}</span>` : ''}${c.cleared === true ? `<span class="b ok">${E(T('Payment cleared'))}</span>` : c.cleared === false ? `<span class="b warn">${E(T('Balance due'))}</span>` : ''}${c.client_type ? `<span class="b">${E(T(c.client_type))}</span>` : ''}</div>
        ${c.flags.map(f => `<div class="bd-flag">${E(T(f))}</div>`).join('')}</a>`;
    v.innerHTML = `<div class="fc-tiles" style="margin-bottom:14px">${tile('Open cases', d.counts.open)}${tile('Funerals today', d.counts.today)}${tile('Funerals tomorrow', d.counts.tomorrow)}${tile('In cold room', d.counts.cold_room)}${tile('Vehicles out', d.counts.vehicles_out)}${tile('Need attention', d.counts.flagged, true)}</div>
      <div class="bar" style="margin-bottom:8px"><span class="note">${E(T('Every open case, from the first call to closing. Click a case to open it. Updated'))} ${E(fdt(d.now))}.</span><button class="btn sm" data-act="bdLegend">${E(T('The 16 stages'))}</button><span class="sp"></span>${typeof newCallBtn === 'function' ? newCallBtn() : ''}</div>
      <div class="bd-cols">${d.columns.map(col => { const l = d.cards.filter(c => c.column === col.key); return `<div class="bd-col"><h3>${E(T(col.label))} <span class="b">${l.length}</span></h3>${l.map(card).join('') || `<p class="muted small">${E(T('None'))}</p>`}</div>`; }).join('')}</div>`;
    S.bdStages = d.stages;
  };
  ACT.bdLegend = () => openModal(T('The 16 stages of a case'), `<ol class="bd-legend">${(S.bdStages || []).map(s => `<li>${E(T(s.label))}</li>`).join('')}</ol><div class="bar"><button class="btn" data-act="closeModal">${E(T('Close'))}</button></div>`);

  PAGES.dayboard = async (v, arg) => {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(arg || '') ? arg : (S.dayboard || ES.localIso(Date.now()).slice(0, 10));
    S.dayboard = day; const d = await api('GET', '/api/dayboard?date=' + day);
    const shift = n => { const t = new Date(day + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
    const row = (k, val) => `<tr><th>${E(k)}</th><td>${val == null || val === '' || (Array.isArray(val) && !val.length) ? '—' : Array.isArray(val) ? val.map(E).join('<br>') : E(val)}</td></tr>`;
    const card = (c, i) => `<div class="ds-card"><div class="ds-head"><span class="ds-slot">${i + 1}</span><div><b>${E(c.deceased)}</b><div class="small">${E(c.id)} · ${E(c.funeral_at ? hm(c.funeral_at) : '')}${c.fiche ? ' · ' + E(T('Fiche')) + ' ' + E(T(c.fiche)) : ''}</div></div></div>
      <table class="ds-t">${row('VEH', c.vehicles.map(x => x.vehicle + (x.driver ? ' — ' + x.driver : '')))}${row('LIV', c.levee)}${row('EGL', c.church)}${row('CIM', c.cemetery)}${row(T('Type'), c.final && T(c.final))}${row('CER', c.coffin)}
        ${row('POR', c.vehicles.flatMap(x => x.bearers))}${row('FLE', c.flowers)}${row('BUS', [c.bus, c.cars].filter(Boolean))}${row('CHO', T(c.choir))}${row('EQP', c.equipment)}${row('S-C', T(c.coffee))}${row('DEM', T(c.formalities))}${row('FS', c.fs)}${row('CON', c.contact)}${c.note ? row('OTH', c.note) : ''}</table>
      <div class="bar"><a class="btn sm" href="#/operations/cases/${encodeURIComponent(c.id)}">${E(T('Case'))}</a><a class="btn sm" href="#/operations/fiches/${encodeURIComponent(c.id)}">${E(T('Fiche'))}</a></div></div>`;
    v.innerHTML = `<div class="bar noprint" style="margin-bottom:12px"><div style="display:flex;gap:6px;align-items:center"><a class="btn sm" href="#/operations/dayboard/${shift(-1)}">‹</a><input type="date" id="dsDay" value="${E(day)}" style="height:36px"><a class="btn sm" href="#/operations/dayboard/${shift(1)}">›</a></div>
        <span class="note">${E(T('LIV levée / wake · EGL church · CIM cemetery or crematorium · CER coffin · POR bearers · FLE flowers · CHO choir · EQP equipment · S-C coffee service · DEM formalities · CON contact'))}</span><button class="btn" onclick="window.print()">${E(T('Print'))}</button></div>
      <h3 class="ds-title">${E(T('Funerals on'))} ${E(fd(day))} <span class="b">${d.cases.length}</span></h3>
      ${d.cases.length ? `<div class="ds-grid">${d.cases.map(card).join('')}</div>` : `<p class="muted">${E(T('No funeral on this day.'))}</p>`}`;
    const inp = v.querySelector('#dsDay'); if (inp) inp.onchange = () => go('#/operations/dayboard/' + inp.value);
  };
})();
