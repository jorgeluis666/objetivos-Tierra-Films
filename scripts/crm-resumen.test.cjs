const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
// El .gs es el archivo que se pega en Apps Script: se carga tal cual, sin copias.
const sandbox = { module: { exports: {} } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'crm-resumen.gs'), 'utf8'), sandbox);
const { numero, mesDe } = sandbox.module.exports;
const resumir = (h, r) => JSON.parse(JSON.stringify(sandbox.module.exports.resumir(h, r))); // mismo realm para deepEqual
const { valida } = require('./fetch-crm-resumen.js');

const H = ['ID Lead', 'Empresa', 'Fecha Ingreso Lead', 'Origen', 'Nombre', 'Correo', 'Fecha de Respuesta', '¿Se logró reunión de brief?',
  'Fecha Envío Cotización', 'Monto Cotización sin IGV', 'Estado del Lead', 'Termino de Busqueda', 'utm_campaign'];
const fila = (o) => H.map(h => o[h] || '');

test('numero y mesDe entienden el formato de la hoja', () => {
  assert.equal(numero('69.988,40'), 69988.4);
  assert.equal(numero('S/ 969,00'), 969);
  assert.equal(numero(''), 0);
  assert.equal(mesDe('21/11/2026'), '2026-11');
  assert.equal(mesDe('1/09/26'), '2026-09');
  assert.equal(mesDe('2026-11-21'), '');
  assert.equal(mesDe('31/13/2026'), '');
});

test('resumir cuenta la cohorte del mes y solo Google Ads', () => {
  const rows = [
    fila({ 'Fecha Ingreso Lead': '3/11/2026', Origen: 'Google Ads', 'Fecha de Respuesta': '4/11/2026', '¿Se logró reunión de brief?': 'Sí', 'Fecha Envío Cotización': '6/11/2026', 'Monto Cotización sin IGV': '2.000,00', 'Estado del Lead': 'Ganado', 'Termino de Busqueda': 'video institucional' }),
    fila({ 'Fecha Ingreso Lead': '5/11/2026', Origen: 'Google Ads ', 'Monto Cotización sin IGV': '3.000,50', 'Estado del Lead': 'Perdido' }),
    fila({ 'Fecha Ingreso Lead': '9/11/2026', Origen: 'Google Ads', 'Estado del Lead': 'No cotizado' }),
    fila({ 'Fecha Ingreso Lead': '9/11/2026', Origen: 'SEO', 'Estado del Lead': 'Ganado', 'Monto Cotización sin IGV': '9.999,00' }),
    fila({ 'Fecha Ingreso Lead': '2/12/2026', Origen: 'Google Ads', 'Estado del Lead': 'En espera', utm_campaign: '123' }),
  ];
  const m = resumir(H, rows);
  const nov = m['2026-11']['Google Ads'];
  assert.deepEqual(nov.cohort, { leads: 3, responses: 1, briefs: 1, quotes: 2, won: 1, lost: 1 });
  assert.equal(nov.won_net, 2000);
  assert.deepEqual(nov.keywords, { 'video institucional': 1 });
  assert.deepEqual(m['2026-12']['Google Ads'].campaigns['123'].leads, 1);
  assert.equal(JSON.stringify(m).includes('SEO'), false);
});

test('el resumen no lleva datos personales ni pasa la validacion con ellos', () => {
  const m = resumir(H, [fila({ 'Fecha Ingreso Lead': '3/11/2026', Origen: 'Google Ads', Nombre: 'Ana Perez', Correo: 'ana@x.pe', Empresa: 'ACME' })]);
  const txt = JSON.stringify(m);
  ['Ana', 'ana@x.pe', 'ACME'].forEach(p => assert.equal(txt.includes(p), false));
  assert.ok(valida({ ok: true, months: m }));
  assert.throws(() => valida({ ok: true, months: { '2026-11': { 'Google Ads': { correo: 'a@b.c' } } } }), /personales/);
  assert.throws(() => valida({ ok: false, error: 'No autorizado' }), /No autorizado/);
  assert.throws(() => valida({ ok: true }), /months/);
});
