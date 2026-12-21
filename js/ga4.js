/**
 * ga4.js - GA4: el tráfico del sitio cruzado con Google Ads y con el CRM.
 *
 * Tres fuentes, un embudo:
 *   Google Ads  inversión, clics, CTR y conversiones      (Gasto publicitario: TierraFilmsGasto)
 *   GA4         sesiones, permanencia y eventos clave      (data/ga4-tierra-films.json, scripts/sync-ga4.js)
 *   CRM         leads, respuesta, brief, cotización, ventas (la hoja del CRM: window.TIERRA_FILMS_CRM_RESUMEN, que lee
 *               scripts/fetch-crm-resumen.js al publicar) o, si la hoja del CRM no está, lo que el cliente completa en Leads
 * Clics → sesiones → eventos clave → leads reales → (respondidos → brief → cotizados) → ventas. Lo que se cae entre dos pasos es
 * lo que el módulo señala: clics que GA4 nunca vio (página lenta, cookies), contactos que no son leads, leads
 * que no califican.
 *
 * El cruce con Google Ads va por el nombre de la campaña. GA4 lo trae de dos maneras: el nombre que pone el
 * etiquetado automático (gclid) y el `utm_campaign` del sufijo de URL, que es el ID numérico (utm-tierra-films.md).
 * Si el mes tiene una sola campaña, todo el tráfico de pago de google / cpc es suyo; con varias, lo que no
 * se pueda emparejar por nombre queda aparte como «Sin cruzar» en vez de repartirse a ojo.
 *
 * El resumen del CRM agrega por mes y origen (hoy la hoja no trae utm_campaign). Se toma el origen «Google Ads». Con una sola
 * campaña en el mes sus cifras son de esa campaña; con varias quedan en una fila de total, sin repartirlas. Los
 * pasos del embudo salen de la cohorte (los leads que entraron en el mes y lo que pasó con ellos), nunca de
 * dividir eventos de meses distintos.
 *
 * La lógica del cruce (cruzaMes, fusiona) no toca el DOM: la prueba scripts/ga4.test.cjs.
 */
(function () {
  'use strict';

  const FILE = 'data/ga4-tierra-films.json';
  const MONTH_NAMES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const YEAR_SCOPE = 'year';
  const MIN_SESSIONS_TO_JUDGE = 30;

  const isNum = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const div = (a, b) => (isNum(a) && isNum(b) && Number(b) > 0 ? Number(a) / Number(b) : null);
  const escapeHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const normalize = t => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const fmtCount = v => (isNum(v) ? Number(v).toLocaleString('es-PE', { maximumFractionDigits: 0 }) : '—');
  const fmtDecimal = v => (isNum(v) ? Number(v).toLocaleString('es-PE', { maximumFractionDigits: 1 }) : '—');
  const fmtMoney = v => (isNum(v) ? `S/. ${Number(v).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
  const fmtPct = (v, d = 1) => (isNum(v) ? `${(Number(v) * 100).toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d })}%` : '—');
  const fmtDur = s => (!isNum(s) ? '—' : s >= 60 ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s` : `${Math.round(s)} s`);
  const monthLabel = id => (/^\d{4}-\d{2}$/.test(id) ? `${MONTH_NAMES[Number(id.slice(5, 7)) - 1]} ${id.slice(0, 4)}` : id);

  // ── Lógica del cruce (sin DOM) ──

  const isPaid = row => normalize(row.source) === 'google' && normalize(row.medium) === 'cpc';
  const SUMS = ['sessions', 'engaged', 'engSec', 'users', 'keyEvents'];

  function nameMatches(a, b) {
    const x = normalize(a).replace(/^lr /, '');
    const y = normalize(b).replace(/^lr /, '');
    if (!x || !y) return false;
    return x === y || x.includes(y) || y.includes(x);
  }

  const sumRows = rows => SUMS.reduce((acc, k) => { acc[k] = rows.reduce((s, r) => s + (Number(r[k]) || 0), 0); return acc; }, {});

  const CRM_KEYS = ['leads', 'calificados', 'ventas', 'monto', 'responses', 'briefs', 'quotes'];
  const emptyCrm = () => CRM_KEYS.reduce((a, k) => { a[k] = null; return a; }, {});

  /** Una entrada del resumen del CRM (mes y origen «Google Ads») con los nombres que usa el cruce. */
  function crmResumen(entry) {
    const c = entry.cohort || {};
    return {
      leads: c.leads ?? entry.leads ?? null, calificados: null, ventas: c.won ?? null, monto: entry.won_net ?? null,
      responses: c.responses ?? null, briefs: c.briefs ?? null, quotes: c.quotes ?? null,
    };
  }

  /**
   * Un mes: cada campaña de Google Ads con su tráfico de GA4 y lo que el CRM registró.
   * ads: [{name,label,cost,impressions,clicks,conversions}] · ga: mes de GA4 · crm: filas {mes,campana,leads,...}
   */
  function cruzaMes(monthId, ads, ga, crm, resumen) {
    const paid = (ga && ga.campaigns ? ga.campaigns : []).filter(isPaid);
    const used = new Set();
    const single = ads.length === 1;
    const rows = ads.map(campaign => {
      const mine = paid.filter((row, i) => {
        if (used.has(i)) return false;
        const hit = single || nameMatches(row.adsCampaign, campaign.name) || nameMatches(row.utmCampaign, campaign.name);
        if (hit) used.add(i);
        return hit;
      });
      const result = (crm || []).find(r => String(r.mes) === monthId && normalize(r.campana) === normalize(campaign.name)) || {};
      // La hoja aún no trae la campaña: solo con una campaña en el mes sus cifras son de ella.
      const fromResumen = resumen && single ? crmResumen(resumen) : null;
      return {
        key: normalize(campaign.name), name: campaign.name, label: campaign.label || campaign.name,
        inferred: single && mine.length > 0,
        ads: { cost: Number(campaign.cost) || 0, impressions: Number(campaign.impressions) || 0, clicks: Number(campaign.clicks) || 0, conversions: Number(campaign.conversions) || 0 },
        ga: mine.length ? sumRows(mine) : null,
        crm: fromResumen || { leads: result.leads ?? null, calificados: result.calificados ?? null, ventas: result.ventas ?? null, monto: result.monto ?? null, responses: null, briefs: null, quotes: null }
      };
    });
    const loose = paid.filter((_, i) => !used.has(i));
    return { month: monthId, rows, loose: loose.length ? sumRows(loose) : null, crmTotal: resumen && !single ? crmResumen(resumen) : null };
  }

  /** Suma varios meses (o uno) por campaña. */
  function fusiona(months) {
    const by = new Map();
    let loose = null;
    let crmTotal = null;
    months.forEach(m => {
      if (m.crmTotal) { crmTotal = crmTotal || {}; CRM_KEYS.forEach(k => { if (isNum(m.crmTotal[k])) crmTotal[k] = (crmTotal[k] || 0) + Number(m.crmTotal[k]); }); }
      if (m.loose) loose = loose ? SUMS.reduce((a, k) => { a[k] = (a[k] || 0) + m.loose[k]; return a; }, {}) : { ...m.loose };
      m.rows.forEach(r => {
        if (!by.has(r.key)) by.set(r.key, { key: r.key, name: r.name, label: r.label, inferred: false, ads: { cost: 0, impressions: 0, clicks: 0, conversions: 0 }, ga: null, crm: emptyCrm() });
        const t = by.get(r.key);
        t.inferred = t.inferred || r.inferred;
        Object.keys(t.ads).forEach(k => { t.ads[k] += r.ads[k]; });
        if (r.ga) { t.ga = t.ga || SUMS.reduce((a, k) => { a[k] = 0; return a; }, {}); SUMS.forEach(k => { t.ga[k] += r.ga[k]; }); }
        Object.keys(t.crm).forEach(k => { if (isNum(r.crm[k])) t.crm[k] = (t.crm[k] || 0) + Number(r.crm[k]); });
      });
    });
    return { rows: [...by.values()].map(derive), loose, crmTotal };
  }

  function derive(r) {
    const g = r.ga;
    const d = {
      ctr: div(r.ads.clicks, r.ads.impressions),
      cpc: div(r.ads.cost, r.ads.clicks),
      // De cada 100 clics de Google, cuántos aparecen como sesión en GA4. Por debajo de ~60 % algo se cae.
      reach: g ? div(g.sessions, r.ads.clicks) : null,
      avgTime: g ? div(g.engSec, g.sessions) : null,
      engRate: g ? div(g.engaged, g.sessions) : null,
      keyRate: g ? div(g.keyEvents, g.sessions) : null,
      costPerKey: g ? div(r.ads.cost, g.keyEvents) : null,
      cplReal: div(r.ads.cost, r.crm.leads),
      costPerSale: div(r.ads.cost, r.crm.ventas),
      leadsPerKey: g ? div(r.crm.leads, g.keyEvents) : null,
      // Con la hoja del CRM «califica» es llegar a cotización; con la hoja de Leads, lo que el cliente marcó como calificado.
      qualified: div(r.crm.quotes ?? r.crm.calificados, r.crm.leads),
      adsVsGa: g && r.ads.conversions ? div(g.keyEvents, r.ads.conversions) : null,
    };
    return Object.assign({}, r, { d });
  }

  /** Frases accionables a partir del cruce. Solo habla cuando hay base para juzgar. */
  function lectura(rows, loose) {
    const out = [];
    rows.forEach(r => {
      const g = r.ga;
      const name = r.label;
      if (!g) {
        if (r.ads.clicks >= MIN_SESSIONS_TO_JUDGE) out.push({ tone: 'err', html: `<b>${escapeHtml(name)}</b>: ${fmtCount(r.ads.clicks)} clics en Google Ads y ni una sesión en GA4. El etiquetado (sufijo de URL, GTM) no está llegando para esta campaña.` });
        return;
      }
      if (g.sessions >= MIN_SESSIONS_TO_JUDGE && r.d.reach !== null && r.d.reach < 0.6) {
        out.push({ tone: 'warn', html: `<b>${escapeHtml(name)}</b>: solo ${fmtPct(r.d.reach, 0)} de los clics aparecen como sesión en GA4 (${fmtCount(g.sessions)} de ${fmtCount(r.ads.clicks)}). Lo normal es 70–95 %. Revisar velocidad de la página, el banner de cookies y que el sufijo de URL no se pierda.` });
      }
      if (r.d.adsVsGa !== null && g.sessions >= MIN_SESSIONS_TO_JUDGE && (r.d.adsVsGa < 0.6 || r.d.adsVsGa > 1.6)) {
        out.push({ tone: 'warn', html: `<b>${escapeHtml(name)}</b>: Google Ads cuenta ${fmtDecimal(r.ads.conversions)} conversiones y GA4 ${fmtCount(g.keyEvents)} eventos clave. Las dos medidas no se parecen: confirmar que son los mismos eventos.` });
      }
      if (isNum(r.d.leadsPerKey) && g.keyEvents >= 10 && r.d.leadsPerKey < 0.5) {
        out.push({ tone: 'warn', html: `<b>${escapeHtml(name)}</b>: GA4 cuenta ${fmtCount(g.keyEvents)} eventos clave y el CRM solo ${fmtCount(r.crm.leads)} leads reales (${fmtPct(r.d.leadsPerKey, 0)}). Muchos «contactos» no llegan a ser leads: mirar qué evento se está contando como clave (clics a WhatsApp, por ejemplo).` });
      }
      if (isNum(r.d.qualified) && r.crm.leads >= 5 && r.d.qualified < 0.3) {
        out.push({ tone: 'info', html: `<b>${escapeHtml(name)}</b>: solo ${fmtPct(r.d.qualified, 0)} de los leads reales ${isNum(r.crm.quotes) ? 'llega a cotización' : 'califica'}. El tráfico llega, pero no es el cliente buscado: revisar palabras clave y negativas.` });
      }
      if (g.sessions >= MIN_SESSIONS_TO_JUDGE && g.keyEvents === 0) {
        out.push({ tone: 'err', html: `<b>${escapeHtml(name)}</b>: ${fmtCount(g.sessions)} sesiones y ningún evento clave. Si el sitio sí recibe contactos, el evento no está marcado como clave en GA4.` });
      }
    });
    if (loose && loose.sessions >= MIN_SESSIONS_TO_JUDGE) {
      out.push({ tone: 'info', html: `<b>${fmtCount(loose.sessions)} sesiones de google / cpc no se pudieron emparejar con una campaña</b> (el <code>utm_campaign</code> trae el ID, no el nombre, y hay más de una campaña ese mes). Se muestran aparte, sin repartirlas.` });
    }
    if (!out.length) out.push({ tone: 'ok', html: 'El cruce no muestra caídas ni descuadres en este periodo.' });
    return out;
  }

  const api = { cruzaMes, fusiona, derive, lectura, nameMatches, normalize };

  // En pruebas (vm) no hay DOM: el módulo termina aquí.
  if (typeof document === 'undefined') { window.TierraFilmsGa4 = api; return; }

  // ── Datos ──

  const state = { data: null, scope: null, ready: false, chart: null, kwSort: 'sessions' };
  let request = null;

  function loadData() {
    if (!request) {
      request = window.TIERRA_FILMS_GA4
        ? Promise.resolve(window.TIERRA_FILMS_GA4)
        : fetch(FILE, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    }
    return request;
  }

  const adsMonths = () => (window.TierraFilmsGasto ? window.TierraFilmsGasto.months() : []);
  const resumenData = () => window.TIERRA_FILMS_CRM_RESUMEN || null;
  const resumenMonth = id => {
    const n = resumenData();
    return n && n.connected !== false && n.months && n.months[id] ? (n.months[id]['Google Ads'] || null) : null;
  };
  const resumenKeywords = ids => {
    const out = new Map();
    ids.forEach(id => { const e = resumenMonth(id); if (e && e.keywords) Object.entries(e.keywords).forEach(([k, v]) => { if (!/ \(CRM\)$/.test(k) && k !== 'Sin término') out.set(normalize(k), (out.get(normalize(k)) || 0) + Number(v)); }); });
    return out;
  };
  const crmRows = () => (window.TierraFilmsLeads && window.TierraFilmsLeads.results ? window.TierraFilmsLeads.results() : []);
  const gaMonth = id => (state.data && state.data.months || []).find(m => m.id === id) || null;

  function availableMonths() {
    const ids = new Set((state.data && state.data.months || []).filter(m => m.campaigns.length).map(m => m.id));
    return adsMonths().map(m => m.key).filter(k => ids.has(k));
  }

  function scopeMonths() {
    const all = availableMonths();
    return state.scope === YEAR_SCOPE ? all : all.filter(id => id === state.scope);
  }

  function crossFor(ids) {
    const crm = crmRows();
    const months = ids.map(id => {
      const ads = (adsMonths().find(m => m.key === id) || { campaigns: [] }).campaigns;
      return cruzaMes(id, ads, gaMonth(id), crm, resumenMonth(id));
    });
    return fusiona(months);
  }

  function totals(rows, crmTotal) {
    const t = { ads: { cost: 0, impressions: 0, clicks: 0, conversions: 0 }, ga: sumRows([]), crm: emptyCrm(), hasGa: false };
    rows.forEach(r => {
      Object.keys(t.ads).forEach(k => { t.ads[k] += r.ads[k]; });
      if (r.ga) { t.hasGa = true; SUMS.forEach(k => { t.ga[k] += r.ga[k]; }); }
      Object.keys(t.crm).forEach(k => { if (isNum(r.crm[k])) t.crm[k] = (t.crm[k] || 0) + Number(r.crm[k]); });
    });
    if (crmTotal) Object.keys(t.crm).forEach(k => { if (isNum(crmTotal[k])) t.crm[k] = (t.crm[k] || 0) + Number(crmTotal[k]); });
    t.ga = t.hasGa ? t.ga : null;
    return derive(t);
  }

  // ── Vista ──

  const $ = id => document.getElementById(id);
  const set = (id, html) => { const el = $(id); if (el) el.innerHTML = html; };

  function kpi(label, value, sub) {
    return `<div class="kpi-pill"><span>${escapeHtml(label)}</span><strong>${value}</strong><small>${sub || ''}</small></div>`;
  }

  function renderKpis(t) {
    const g = t.ga;
    set('ga4-kpis', [
      kpi('Sesiones GA4 (google / cpc)', fmtCount(g && g.sessions), `${fmtPct(t.d.reach, 0)} de los clics de Google Ads`),
      kpi('Clics en Google Ads', fmtCount(t.ads.clicks), `CTR ${fmtPct(t.d.ctr, 2)} · CPC ${fmtMoney(t.d.cpc)}`),
      kpi('Permanencia por sesión', fmtDur(t.d.avgTime), `${fmtPct(t.d.engRate, 0)} de las sesiones con interacción`),
      kpi('Eventos clave GA4', fmtCount(g && g.keyEvents), `${fmtPct(t.d.keyRate, 1)} de las sesiones · ${fmtMoney(t.d.costPerKey)} c/u`),
      kpi('Conversiones Google Ads', fmtDecimal(t.ads.conversions), t.d.adsVsGa === null ? '' : `GA4 cuenta ${fmtPct(t.d.adsVsGa, 0)} de esa cifra`),
      kpi(isNum(t.crm.quotes) ? 'Leads reales (CRM)' : 'Leads reales (CRM)', fmtCount(t.crm.leads), `${fmtPct(t.d.leadsPerKey, 0)} de los eventos clave de GA4`),
      kpi('Costo por lead real', fmtMoney(t.d.cplReal), `${fmtPct(t.d.qualified, 0)} ${isNum(t.crm.quotes) ? 'llega a cotización' : 'califica'}`),
      kpi('Ventas (CRM)', fmtCount(t.crm.ventas), `${fmtMoney(t.d.costPerSale)} por venta · ${fmtMoney(t.crm.monto)} vendido`),
    ].join(''));
  }

  function renderFunnel(t) {
    const g = t.ga || {};
    // Con Nexus el embudo del CRM tiene cuatro pasos más (cohorte del mes); con la hoja de Leads, tres.
    const nexus = isNum(t.crm.responses) || isNum(t.crm.quotes);
    const steps = [
      ['Clics en Google Ads', t.ads.clicks],
      ['Sesiones en GA4', g.sessions],
      ['Sesiones con interacción', g.engaged],
      ['Eventos clave GA4', g.keyEvents],
      ['Leads reales (CRM)', t.crm.leads],
    ].concat(nexus ? [
      ['Respondidos', t.crm.responses],
      ['Brief logrado', t.crm.briefs],
      ['Cotizados', t.crm.quotes],
      ['Ganados', t.crm.ventas],
    ] : [
      ['Calificados', t.crm.calificados],
      ['Ventas', t.crm.ventas],
    ]);
    const max = Math.max(...steps.map(s => Number(s[1]) || 0), 1);
    let prev = null;
    set('ga4-funnel', steps.map(([label, value]) => {
      const step = isNum(value) && isNum(prev) && prev > 0 ? fmtPct(Number(value) / prev, 0) : '';
      const w = isNum(value) ? Math.max(1.5, (Number(value) / max) * 100) : 0;
      if (isNum(value)) prev = Number(value);
      return `<div class="ga4-step"><div class="ga4-step-lbl">${escapeHtml(label)}</div>
        <div class="ga4-step-bar"><i style="width:${w}%"></i></div>
        <div class="ga4-step-val">${isNum(value) ? fmtCount(value) : '<span class="no-data">sin dato</span>'}</div>
        <div class="ga4-step-rate">${step ? `${step} del paso anterior` : ''}</div></div>`;
    }).join(''));
  }

  function renderLectura(rows, loose) {
    set('ga4-lectura', lectura(rows, loose).map(m => `<div class="ga4-note ${m.tone}">${m.html}</div>`).join(''));
  }

  function renderCampaigns(rows, loose, crmTotal) {
    const body = rows.map(r => {
      const g = r.ga;
      const reach = r.d.reach;
      const tone = reach === null ? '' : reach < 0.6 ? ' ga4-bad' : reach < 0.7 ? ' ga4-mid' : ' ga4-ok';
      return `<tr>
        <td class="campaign-name"><span>${escapeHtml(r.label)}</span>${r.inferred ? '<small>Tráfico de pago asignado: es la única campaña del mes</small>' : ''}</td>
        <td class="num">${fmtMoney(r.ads.cost)}</td><td class="num">${fmtCount(r.ads.clicks)}</td><td class="num">${fmtPct(r.d.ctr, 2)}</td><td class="num">${fmtDecimal(r.ads.conversions)}</td>
        <td class="num ga4-ga">${g ? fmtCount(g.sessions) : '<span class="no-data">—</span>'}</td>
        <td class="num ga4-ga${tone}">${fmtPct(reach, 0)}</td>
        <td class="num ga4-ga">${fmtDur(r.d.avgTime)}</td>
        <td class="num ga4-ga">${fmtCount(g && g.keyEvents)}</td>
        <td class="num ga4-ga">${fmtPct(r.d.keyRate, 1)}</td>
        <td class="num ga4-ga">${fmtMoney(r.d.costPerKey)}</td>
        <td class="num ga4-crm">${fmtCount(r.crm.leads)}</td><td class="num ga4-crm">${fmtCount(r.crm.quotes ?? r.crm.calificados)}</td><td class="num ga4-crm">${fmtCount(r.crm.ventas)}</td>
        <td class="num ga4-crm">${fmtMoney(r.d.cplReal)}</td>
      </tr>`;
    }).join('');
    const sin = loose ? `<tr class="is-muted"><td class="campaign-name"><span>Sin cruzar</span><small>google / cpc sin campaña emparejable</small></td>
        <td class="num">—</td><td class="num">—</td><td class="num">—</td><td class="num">—</td>
        <td class="num ga4-ga">${fmtCount(loose.sessions)}</td><td class="num ga4-ga">—</td><td class="num ga4-ga">${fmtDur(div(loose.engSec, loose.sessions))}</td>
        <td class="num ga4-ga">${fmtCount(loose.keyEvents)}</td><td class="num ga4-ga">${fmtPct(div(loose.keyEvents, loose.sessions), 1)}</td><td class="num ga4-ga">—</td>
        <td class="num ga4-crm">—</td><td class="num ga4-crm">—</td><td class="num ga4-crm">—</td><td class="num ga4-crm">—</td></tr>` : '';
    // El CRM no trae la campaña (utm_campaign vacío): con varias en el mes va en una fila de total.
    const totalCrm = crmTotal ? `<tr class="is-muted"><td class="campaign-name"><span>Total Google Ads (CRM)</span><small>El CRM aún no trae la campaña</small></td>
        <td class="num">—</td><td class="num">—</td><td class="num">—</td><td class="num">—</td>
        <td class="num ga4-ga">—</td><td class="num ga4-ga">—</td><td class="num ga4-ga">—</td><td class="num ga4-ga">—</td><td class="num ga4-ga">—</td><td class="num ga4-ga">—</td>
        <td class="num ga4-crm">${fmtCount(crmTotal.leads)}</td><td class="num ga4-crm">${fmtCount(crmTotal.quotes)}</td><td class="num ga4-crm">${fmtCount(crmTotal.ventas)}</td><td class="num ga4-crm">—</td></tr>` : '';
    set('ga4-campaigns-body', body + sin + totalCrm || '<tr><td class="table-empty" colspan="15">Sin campañas en el periodo.</td></tr>');
  }

  // Palabras clave: el utm_term de GA4 ({keyword}) frente al informe de palabras clave de Google Ads.
  function renderTerms(ids) {
    const map = new Map();
    ids.forEach(id => (gaMonth(id) && gaMonth(id).terms || []).forEach(t => {
      const key = normalize(t.term);
      if (!key) return;
      if (!map.has(key)) map.set(key, { term: t.term, sessions: 0, engaged: 0, engSec: 0, users: 0, keyEvents: 0 });
      SUMS.forEach(k => { map.get(key)[k] += t[k]; });
    }));
    let adsKw = new Map();
    try {
      const G = window.TierraFilmsGasto;
      const months = adsMonths().filter(m => ids.includes(m.key));
      const period = months.length === 1 ? G.period(months[0].key) : null;
      const scope = period ? G.keywords(period) : null;
      if (scope) scope.rows.forEach(r => adsKw.set(normalize(r.keyword), r));
    } catch (e) { adsKw = new Map(); }
    const crmKw = resumenKeywords(ids);
    const rows = [...map.values()].map(r => {
      const ad = adsKw.get(normalize(r.term)) || null;
      return Object.assign(r, {
        avgTime: div(r.engSec, r.sessions), keyRate: div(r.keyEvents, r.sessions),
        clicks: ad && isNum(ad.clicks) ? Number(ad.clicks) : null, cost: ad && isNum(ad.cost) ? Number(ad.cost) : null,
        crmLeads: resumenData() ? (crmKw.get(normalize(r.term)) || 0) : null,
      });
    }).sort((a, b) => b[state.kwSort] - a[state.kwSort] || b.sessions - a.sessions).slice(0, 25);
    set('ga4-terms-body', rows.map(r => `<tr>
      <td class="campaign-name"><span>${escapeHtml(r.term)}</span></td>
      <td class="num">${fmtCount(r.sessions)}</td><td class="num">${fmtDur(r.avgTime)}</td><td class="num">${fmtCount(r.keyEvents)}</td><td class="num">${fmtPct(r.keyRate, 1)}</td>
      <td class="num">${fmtCount(r.crmLeads)}</td><td class="num">${fmtCount(r.clicks)}</td><td class="num">${fmtMoney(r.cost)}</td><td class="num">${fmtMoney(div(r.cost, r.keyEvents))}</td></tr>`).join('')
      || '<tr><td class="table-empty" colspan="9">GA4 no trae palabras clave (<code>utm_term</code>) en este periodo. El sufijo de URL de la cuenta debe llevar <code>utm_term={keyword}</code>.</td></tr>');
  }

  function renderLanding(ids) {
    const map = new Map();
    ids.forEach(id => (gaMonth(id) && gaMonth(id).landing || []).forEach(p => {
      if (!map.has(p.page)) map.set(p.page, { page: p.page, sessions: 0, engaged: 0, engSec: 0, users: 0, keyEvents: 0 });
      SUMS.forEach(k => { map.get(p.page)[k] += p[k]; });
    }));
    const rows = [...map.values()].sort((a, b) => b.sessions - a.sessions).slice(0, 15);
    set('ga4-landing-body', rows.map(r => `<tr>
      <td class="campaign-name"><span>${escapeHtml(r.page)}</span></td>
      <td class="num">${fmtCount(r.sessions)}</td><td class="num">${fmtDur(div(r.engSec, r.sessions))}</td><td class="num">${fmtPct(div(r.engaged, r.sessions), 0)}</td>
      <td class="num">${fmtCount(r.keyEvents)}</td><td class="num">${fmtPct(div(r.keyEvents, r.sessions), 1)}</td></tr>`).join('')
      || '<tr><td class="table-empty" colspan="6">Sin páginas de destino en este periodo.</td></tr>');
  }

  function renderEvents(ids) {
    const map = new Map();
    ids.forEach(id => (gaMonth(id) && gaMonth(id).events || []).forEach(e => map.set(e.name, (map.get(e.name) || 0) + e.count)));
    const rows = [...map.entries()].sort((a, b) => b[1] - a[1]);
    const total = rows.reduce((s, r) => s + r[1], 0);
    set('ga4-events', rows.length ? rows.map(([name, count]) => `<div class="ga4-ev"><code>${escapeHtml(name)}</code><b>${fmtCount(count)}</b><small>${fmtPct(div(count, total), 0)}</small></div>`).join('')
      : '<p class="panel-note">GA4 no registró eventos clave de google / cpc en el periodo.</p>');
  }

  function renderChart() {
    const canvas = $('chart-ga4-months');
    if (!canvas || !window.Chart) return;
    const ids = availableMonths();
    const rows = ids.map(id => { const c = crossFor([id]); return totals(c.rows, c.crmTotal); });
    if (state.chart) state.chart.destroy();
    state.chart = new window.Chart(canvas, {
      type: 'bar',
      data: {
        labels: ids.map(id => monthLabel(id).replace(/ \d{4}$/, '')),
        datasets: [
          { label: 'Clics Google Ads', data: rows.map(r => r.ads.clicks), backgroundColor: '#bfdbfe', borderRadius: 4 },
          { label: 'Sesiones GA4', data: rows.map(r => (r.ga ? r.ga.sessions : 0)), backgroundColor: '#2563eb', borderRadius: 4 },
          { type: 'line', label: 'Eventos clave GA4', data: rows.map(r => (r.ga ? r.ga.keyEvents : 0)), borderColor: '#0f9f6e', backgroundColor: '#0f9f6e', borderWidth: 2, tension: .3, yAxisID: 'y1' },
          { type: 'line', label: 'Leads reales (CRM)', data: rows.map(r => r.crm.leads), borderColor: '#d97706', backgroundColor: '#d97706', borderWidth: 2, tension: .3, yAxisID: 'y1', spanGaps: false },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } }, datalabels: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 11 } } },
          y: { beginAtZero: true, grid: { color: '#eef2f7' }, ticks: { font: { size: 11 } } },
          y1: { beginAtZero: true, position: 'right', grid: { display: false }, ticks: { font: { size: 11 }, precision: 0 } },
        },
      },
    });
  }

  function renderFilters() {
    const months = availableMonths();
    const opts = months.map(id => `<option value="${id}"${id === state.scope ? ' selected' : ''}>${escapeHtml(monthLabel(id))}</option>`).join('')
      + `<option value="${YEAR_SCOPE}"${state.scope === YEAR_SCOPE ? ' selected' : ''}>Todo ${escapeHtml(String(state.data.year || ''))}</option>`;
    const cfg = window.TIERRA_FILMS_CRM || {};
    const nx = resumenData();
    const crm = nx && nx.connected !== false ? 'CRM de Tierra Films' : !window.TierraFilmsLeads ? 'Sin CRM' : cfg.url && cfg.token ? 'Hoja privada del CRM' : 'Solo este navegador';
    const crmSub = nx && nx.connected !== false
      ? `Hoja del CRM (la que revisa Nexus) · origen Google Ads · leído el ${escapeHtml(String(nx.fetched_at || '').slice(0, 10))} · se renueva al publicar`
      : 'Lo que el cliente completa en Leads (la hoja del CRM no está conectada)';
    set('ga4-filters', `
      <label class="retail-filter" for="ga4-filter-month"><span>Periodo</span><select id="ga4-filter-month">${opts}</select><small>Mes de Google Ads, GA4 y CRM</small></label>
      <div class="retail-filter"><span>GA4</span><p class="crm-where">Leído el ${escapeHtml(String(state.data.generated || '').slice(0, 10))}</p><small>Propiedad ${escapeHtml(String(state.data.property || ''))} · solo google / cpc en el cruce</small></div>
      <div class="retail-filter"><span>CRM</span><p class="crm-where">${crm}</p><small>${crmSub}</small></div>`);
  }

  function empty(html) {
    $('ga4-content').hidden = true;
    const el = $('ga4-empty');
    el.hidden = false;
    el.innerHTML = html;
  }

  function render() {
    if (!state.data || !(state.data.months || []).length) {
      return empty('<strong>El módulo GA4 todavía no tiene datos.</strong> Falta la primera lectura de Google Analytics: crea los secrets <code>TF_GA4_PROPERTY_ID</code> y <code>TF_GA4_CREDENTIALS</code> (pasos en el README, sección GA4) y lanza el workflow <b>Sincronizar GA4</b>.');
    }
    const months = availableMonths();
    if (!months.length) {
      return empty('<strong>GA4 ya trae datos, pero ningún mes coincide con los de Gasto publicitario.</strong> Revisa que la propiedad sea la de tierrafilms.pe y que el filtro <code>google / cpc</code> tenga sesiones.');
    }
    $('ga4-empty').hidden = true;
    $('ga4-content').hidden = false;
    if (!state.scope || (state.scope !== YEAR_SCOPE && !months.includes(state.scope))) state.scope = months[months.length - 1];

    const ids = scopeMonths();
    const cross = crossFor(ids);
    const t = totals(cross.rows, cross.crmTotal);
    renderFilters();
    renderKpis(t);
    renderFunnel(t);
    renderLectura(cross.rows, cross.loose);
    renderCampaigns(cross.rows, cross.loose, cross.crmTotal);
    renderTerms(ids);
    renderLanding(ids);
    renderEvents(ids);
    renderChart();
    const status = $('status-view');
    if (status && $('view-ga4').classList.contains('visible')) status.textContent = `GA4 × Google Ads × CRM · ${state.scope === YEAR_SCOPE ? `Todo ${state.data.year}` : monthLabel(state.scope)}`;
  }

  function wire() {
    $('view-ga4').addEventListener('change', e => {
      if (e.target.id === 'ga4-filter-month') { state.scope = e.target.value; render(); }
    });
  }

  async function init() {
    if (!state.ready) {
      state.ready = true;
      wire();
      state.data = await loadData();
      // El CRM se lee al abrir Leads; aquí se pide la misma lectura para tener sus filas.
      try { if (window.TierraFilmsLeads && window.TierraFilmsLeads.load) await window.TierraFilmsLeads.load(); } catch (e) { /* sin CRM el cruce sigue */ }
    }
    render();
  }

  // Los datos de Google Ads llegan (o cambian con Sincronizar) después de abrir la vista.
  window.addEventListener('tierra-films:data-ready', () => { if (state.ready && state.data) render(); });

  window.TierraFilmsGa4 = Object.assign({ init, render }, api);
})();
