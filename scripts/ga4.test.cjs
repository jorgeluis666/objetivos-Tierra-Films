const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// js/ga4.js sin DOM: expone la logica del cruce en window.TierraFilmsGa4.
const context = { window: {}, document: undefined };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/ga4.js'), 'utf8'), context);
const G = context.window.TierraFilmsGa4;
const sync = require('./sync-ga4.js');

const paid = (o) => Object.assign({ source: 'google', medium: 'cpc', utmCampaign: '', adsCampaign: '', sessions: 0, engaged: 0, engSec: 0, users: 0, keyEvents: 0 }, o);

test('una sola campana en el mes: todo el trafico de pago es suyo', () => {
  const ga = { campaigns: [paid({ utmCampaign: '12345', sessions: 100, keyEvents: 8, engSec: 6000 }), { ...paid({ sessions: 50 }), source: 'facebook', medium: 'paid_social' }] };
  const m = G.cruzaMes('2026-09', [{ name: 'VIDEOS CORPORATIVOS', cost: 500, clicks: 130, impressions: 2000, conversions: 9 }], ga, []);
  assert.equal(m.rows[0].ga.sessions, 100);          // la de facebook no cuenta
  assert.equal(m.rows[0].inferred, true);
  assert.equal(m.loose, null);
});

test('varias campanas: se empareja por nombre y lo demas queda sin cruzar', () => {
  const ga = { campaigns: [
    paid({ adsCampaign: 'Videos Corporativos', sessions: 80, keyEvents: 6 }),
    paid({ utmCampaign: 'lr_spots_tv', sessions: 20 }),
    paid({ utmCampaign: '99999', sessions: 40 }),
  ] };
  const ads = [{ name: 'VIDEOS CORPORATIVOS', cost: 300, clicks: 100 }, { name: 'SPOTS TV', cost: 100, clicks: 30 }];
  const m = G.cruzaMes('2026-09', ads, ga, []);
  assert.equal(m.rows[0].ga.sessions, 80);
  assert.equal(m.rows[1].ga.sessions, 20);
  assert.equal(m.rows[0].inferred, false);
  assert.equal(m.loose.sessions, 40);
});

test('el CRM se une por mes y campana, y salen los costos reales', () => {
  const ga = { campaigns: [paid({ adsCampaign: 'VIDEOS CORPORATIVOS', sessions: 90, keyEvents: 10 })] };
  const crm = [{ mes: '2026-09', campana: 'Videos Corporativos', leads: 5, calificados: 2, ventas: 1, monto: 4000 }, { mes: '2026-08', campana: 'VIDEOS CORPORATIVOS', leads: 99 }];
  const { rows } = G.fusiona([G.cruzaMes('2026-09', [{ name: 'VIDEOS CORPORATIVOS', cost: 500, clicks: 100, impressions: 1000, conversions: 10 }], ga, crm)]);
  assert.equal(rows[0].crm.leads, 5);
  assert.equal(rows[0].d.cplReal, 100);
  assert.equal(rows[0].d.costPerSale, 500);
  assert.equal(rows[0].d.reach, 0.9);
  assert.equal(rows[0].d.leadsPerKey, 0.5);
});

test('fusionar meses suma y recalcula los cocientes', () => {
  const mk = (id, sessions, clicks) => G.cruzaMes(id, [{ name: 'A', cost: 100, clicks, impressions: 1000, conversions: 1 }], { campaigns: [paid({ sessions, keyEvents: 1, engSec: sessions * 10 })] }, []);
  const { rows } = G.fusiona([mk('2026-08', 50, 100), mk('2026-09', 30, 100)]);
  assert.equal(rows[0].ga.sessions, 80);
  assert.equal(rows[0].ads.clicks, 200);
  assert.equal(rows[0].d.reach, 0.4);
  assert.equal(rows[0].d.avgTime, 10);
});

test('la lectura avisa cuando los clics no llegan a GA4 y calla con pocos datos', () => {
  const bajo = G.fusiona([G.cruzaMes('2026-09', [{ name: 'A', cost: 100, clicks: 200 }], { campaigns: [paid({ sessions: 60, keyEvents: 3 })] }, [])]);
  assert.match(G.lectura(bajo.rows, null)[0].html, /30%|30 %/);
  const poco = G.fusiona([G.cruzaMes('2026-09', [{ name: 'A', cost: 10, clicks: 5 }], { campaigns: [paid({ sessions: 2 })] }, [])]);
  assert.equal(G.lectura(poco.rows, null)[0].tone, 'ok');
  const sinGa = G.fusiona([G.cruzaMes('2026-09', [{ name: 'A', cost: 100, clicks: 80 }], { campaigns: [] }, [])]);
  assert.equal(G.lectura(sinGa.rows, null)[0].tone, 'err');
});

test('sync-ga4: agrupa por mes y limpia (not set)', () => {
  assert.equal(sync.clean('(not set)'), '');
  assert.equal(sync.monthId('202609'), '2026-09');
  const rows = [
    { dimensionValues: [{ value: '202609' }, { value: 'a' }], metricValues: [{ value: '5' }] },
    { dimensionValues: [{ value: '202609' }, { value: 'b' }], metricValues: [{ value: '9' }] },
  ];
  const m = sync.porMes(rows, ([x], [s]) => ({ x, sessions: s }));
  assert.deepEqual(m.get('2026-09').map(r => r.x), ['b', 'a']);
});

// ── CRM de Nexus ──
const fetchResumen = require('./fetch-crm-resumen.js');
const entry = (o) => Object.assign({ leads: 9, won_net: 5000, cohort: { leads: 8, responses: 6, briefs: 4, quotes: 3, won: 1, lost: 1 }, keywords: { 'videos corporativos lima': 5, 'spot (CRM)': 2 } }, o);

test('CRM con una sola campana: la cohorte del mes es de esa campana', () => {
  const m = G.cruzaMes('2026-09', [{ name: 'A', cost: 800, clicks: 100 }], { campaigns: [paid({ sessions: 80, keyEvents: 8 })] }, [], entry());
  const { rows, crmTotal } = G.fusiona([m]);
  assert.equal(rows[0].crm.leads, 8);        // cohorte, no los 9 eventos del mes
  assert.equal(rows[0].crm.quotes, 3);
  assert.equal(rows[0].crm.ventas, 1);
  assert.equal(rows[0].crm.monto, 5000);
  assert.equal(rows[0].d.cplReal, 100);
  assert.equal(rows[0].d.qualified, 3 / 8);
  assert.equal(crmTotal, null);
});

test('CRM con varias campanas: no se reparte, queda en un total', () => {
  const ads = [{ name: 'A', cost: 500, clicks: 100 }, { name: 'B', cost: 300, clicks: 60 }];
  const m = G.cruzaMes('2026-09', ads, { campaigns: [paid({ adsCampaign: 'A', sessions: 70 }), paid({ adsCampaign: 'B', sessions: 40 })] }, [], entry());
  const { rows, crmTotal } = G.fusiona([m]);
  assert.equal(rows[0].crm.leads, null);
  assert.equal(rows[1].crm.leads, null);
  assert.equal(crmTotal.leads, 8);
  assert.equal(crmTotal.ventas, 1);
});

test('El resumen del CRM tiene prioridad sobre la hoja de Leads, y sin el resumen manda la hoja', () => {
  const ga = { campaigns: [paid({ sessions: 50 })] };
  const sheet = [{ mes: '2026-09', campana: 'A', leads: 4, calificados: 2, ventas: 1, monto: 100 }];
  const sinNexus = G.fusiona([G.cruzaMes('2026-09', [{ name: 'A', cost: 100, clicks: 60 }], ga, sheet, null)]).rows[0];
  assert.equal(sinNexus.crm.leads, 4);
  assert.equal(sinNexus.crm.quotes, null);
  const conNexus = G.fusiona([G.cruzaMes('2026-09', [{ name: 'A', cost: 100, clicks: 60 }], ga, sheet, entry())]).rows[0];
  assert.equal(conNexus.crm.leads, 8);
});
