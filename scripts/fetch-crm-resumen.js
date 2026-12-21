#!/usr/bin/env node
/**
 * Lee el resumen del CRM de Tierra Films (apps-script/crm-resumen.gs, sobre la hoja que revisa Nexus) y lo deja en
 * data/crm-resumen.local.json para que scripts/build.js lo incruste en el HTML cifrado.
 *
 * Solo conteos y montos por mes: el Apps Script no entrega nombres, correos ni telefonos, y aqui se rechaza una
 * respuesta que los traiga. El archivo *.local.json esta ignorado por git: este repositorio es publico.
 *
 *   TF_CRM_RESUMEN_URL    URL /exec de la Web App
 *   TF_CRM_RESUMEN_TOKEN  token que dejo crearToken()
 *
 * Nunca hace fallar la publicacion: sin datos, el modulo GA4 cruza con la hoja de Leads.
 */
const fs = require('fs');
const path = require('path');

const OUTPUT_PATH = path.join(__dirname, '..', 'data', 'crm-resumen.local.json');
const PERSONALES = /correo|e-?mail|tel[eé]fono|phone|nombre|empresa|raw/i;

/** Comprueba la forma de la respuesta y que no traiga datos personales. Devuelve { months, updatedAt }. */
function valida(res) {
  if (!res || res.ok !== true) throw new Error(res && res.error ? `el Apps Script respondió «${res.error}»` : 'respuesta inesperada');
  if (!res.months || typeof res.months !== 'object') throw new Error('la respuesta no trae months');
  const claves = new Set();
  (function recorre(v, depth) {
    if (!v || typeof v !== 'object' || depth > 6) return;
    Object.keys(v).forEach(k => { claves.add(k); if (k !== 'keywords' && k !== 'campaigns') recorre(v[k], depth + 1); });
  })(res.months, 0);
  const malas = [...claves].filter(k => !/^\d{4}-\d{2}$/.test(k) && PERSONALES.test(k));
  if (malas.length) throw new Error(`la respuesta trae campos personales (${malas.join(', ')})`);
  return { months: res.months, updatedAt: res.updatedAt || null };
}

async function lee({ url, token }) {
  const res = await fetch(url, {
    method: 'POST', redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ token, action: 'resumen' }),
  });
  if (res.status !== 200) throw new Error(`el Apps Script respondió ${res.status}`);
  let json;
  try { json = await res.json(); } catch { throw new Error('el Apps Script no devolvió JSON (¿la URL es la /exec?)'); }
  return valida(json);
}

async function main() {
  const url = (process.env.TF_CRM_RESUMEN_URL || '').trim();
  const token = process.env.TF_CRM_RESUMEN_TOKEN || '';
  if (!url || !token) {
    console.log('::notice::Sin TF_CRM_RESUMEN_URL/TF_CRM_RESUMEN_TOKEN: el módulo GA4 cruza con la hoja de Leads del tablero.');
    return;
  }
  try {
    const crm = await lee({ url, token });
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify({ source: 'hoja', connected: true, fetched_at: new Date().toISOString().slice(0, 19), ...crm }));
    const months = Object.keys(crm.months);
    const leads = months.reduce((s, m) => s + Object.values(crm.months[m]).reduce((a, o) => a + (o.leads || 0), 0), 0);
    console.log(`CRM de la hoja: ${months.length} meses · ${leads} leads de Google Ads (solo agregados) → data/crm-resumen.local.json`);
  } catch (err) {
    try { fs.rmSync(OUTPUT_PATH, { force: true }); } catch { /* nada que borrar */ }
    console.log(`::warning::No se pudo leer el CRM (${err.message}${err.cause ? ': ' + (err.cause.code || err.cause.message) : ''}). El tablero se publica sin él.`);
  }
}

module.exports = { valida };

if (require.main === module) main();
