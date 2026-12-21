#!/usr/bin/env node
/**
 * sync-ga4.js — lee Google Analytics 4 de tierrafilms.pe y escribe data/ga4-tierra-films.json,
 * que usa el módulo GA4 del tablero (js/ga4.js) para cruzar el tráfico del sitio con Google Ads y el CRM.
 *
 * Sin dependencias: firma el JWT de la cuenta de servicio con `crypto` y llama a la Data API con `fetch`.
 *
 * Qué lee, por mes del año en curso (hasta ayer):
 *   campaigns  sesiones, sesiones con interacción, tiempo de interacción, usuarios y eventos clave por
 *              fuente / medio / campaña. La campaña llega de dos maneras: el nombre que Google Ads pone con el
 *              etiquetado automático (gclid) y el `utm_campaign` del sufijo de URL (el id de la campaña,
 *              utm-tierra-films.md). Se guardan las dos y el tablero usa la que sirva para cruzar.
 *   terms      lo mismo por `utm_term` ({keyword}: la palabra que activó el anuncio), solo google / cpc.
 *   landing    lo mismo por página de destino, solo google / cpc.
 *   events     los eventos clave (formulario, clic a WhatsApp…) de google / cpc, uno por uno.
 *   channels   todo el sitio por canal, para dar contexto de cuánto pesa lo pagado.
 *
 * Variables de entorno:
 *   TF_GA4_PROPERTY_ID   id NUMÉRICO de la propiedad (Admin → Detalles de la propiedad), no el G-XXXX
 *   TF_GA4_CREDENTIALS   JSON de la cuenta de servicio (secret). Debe ser «Lector» de la propiedad
 *
 * Uso:
 *   node scripts/sync-ga4.js           # escribe data/ga4-tierra-films.json
 *   node scripts/sync-ga4.js --check   # informa sin escribir
 *
 * Si GA4 no responde no escribe nada y sale con código 1: el JSON anterior sigue sirviendo.
 * Si el contenido no cambió (salvo la hora de la corrida) tampoco escribe, para no encadenar un deploy.
 * Escribe `changed=true|false` en $GITHUB_OUTPUT.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const OUTPUT_PATH = path.join(__dirname, '..', 'data', 'ga4-tierra-films.json');
const MAX_ROWS_PER_MONTH = 400;
const PAID = { source: 'google', medium: 'cpc' };

// ── Utilidades puras (las prueba scripts/ga4.test.cjs) ──
const num = v => Number(v?.value ?? v ?? 0) || 0;
const clean = s => {
  const v = String(s ?? '').trim();
  return !v || v === '(not set)' || v === '(none)' ? '' : v;
};

function monthId(yyyymm) { return `${yyyymm.slice(0, 4)}-${yyyymm.slice(4, 6)}`; }

/** Agrupa las filas de la API por mes. `shape` convierte cada fila (dimensiones y métricas) en un objeto. */
function porMes(rows, shape) {
  const out = new Map();
  for (const r of rows) {
    const dims = r.dimensionValues.map(d => d.value);
    const mets = r.metricValues.map(m => num(m));
    const id = monthId(dims[0]);
    if (!out.has(id)) out.set(id, []);
    out.get(id).push(shape(dims.slice(1), mets));
  }
  for (const list of out.values()) list.sort((a, b) => b.sessions - a.sessions || (b.keyEvents || 0) - (a.keyEvents || 0));
  return out;
}

function armaMeses({ campaigns, terms, landing, events, channels }) {
  const ids = new Set([...campaigns.keys(), ...terms.keys(), ...landing.keys(), ...events.keys(), ...channels.keys()]);
  return [...ids].sort().map(id => ({
    id,
    campaigns: (campaigns.get(id) || []).slice(0, MAX_ROWS_PER_MONTH),
    terms: (terms.get(id) || []).slice(0, MAX_ROWS_PER_MONTH),
    landing: (landing.get(id) || []).slice(0, MAX_ROWS_PER_MONTH),
    events: events.get(id) || [],
    channels: channels.get(id) || [],
  }));
}

// ── Autenticación: cuenta de servicio → token (sin bibliotecas) ──
const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');

async function token(creds) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' });
  const body = b64({
    iss: creds.client_email,
    scope: 'https://www.googleapis.com/auth/analytics.readonly',
    aud: creds.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  });
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), creds.private_key).toString('base64url');
  const res = await fetch(creds.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }),
    signal: AbortSignal.timeout(30000),
  });
  const json = await res.json();
  if (!res.ok || !json.access_token) throw new Error(`no se pudo autenticar la cuenta de servicio: ${json.error_description || json.error || res.status}`);
  return json.access_token;
}

function cliente(property, accessToken) {
  return async function report(body) {
    const rows = [];
    for (let offset = 0; ; offset += 100000) {
      const res = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, limit: 100000, offset }),
        signal: AbortSignal.timeout(60000),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(`GA4 ${res.status}: ${json.error?.message || 'error'}`);
      rows.push(...(json.rows || []));
      if (rows.length >= (json.rowCount || 0)) break;
    }
    return rows;
  };
}

const metricas = names => names.map(name => ({ name }));
const paidFilter = {
  andGroup: {
    expressions: [
      { filter: { fieldName: 'sessionSource', stringFilter: { matchType: 'EXACT', value: PAID.source, caseSensitive: false } } },
      { filter: { fieldName: 'sessionMedium', stringFilter: { matchType: 'EXACT', value: PAID.medium, caseSensitive: false } } },
    ],
  },
};
const M = ['sessions', 'engagedSessions', 'userEngagementDuration', 'activeUsers', 'keyEvents'];
const trafico = m => ({ sessions: m[0], engaged: m[1], engSec: Math.round(m[2]), users: m[3], keyEvents: m[4] });

async function lee(report) {
  const year = new Date(Date.now() - 5 * 3600000).getUTCFullYear();
  const dateRanges = [{ startDate: `${year}-01-01`, endDate: 'yesterday' }];
  const ym = { name: 'yearMonth' };

  const campaigns = porMes(await report({
    dateRanges, dimensions: [ym, { name: 'sessionSource' }, { name: 'sessionMedium' }, { name: 'sessionCampaignName' }, { name: 'sessionGoogleAdsCampaignName' }],
    metrics: metricas(M),
  }), ([source, medium, utm, ads], m) => ({ source, medium, utmCampaign: clean(utm), adsCampaign: clean(ads), ...trafico(m) }));

  const terms = porMes(await report({
    dateRanges, dimensions: [ym, { name: 'sessionManualTerm' }], metrics: metricas(M), dimensionFilter: paidFilter,
  }), ([term], m) => ({ term: clean(term), ...trafico(m) }));

  const landing = porMes(await report({
    dateRanges, dimensions: [ym, { name: 'landingPage' }], metrics: metricas(M), dimensionFilter: paidFilter,
  }), ([page], m) => ({ page: clean(page) || '(sin página)', ...trafico(m) }));

  const events = porMes(await report({
    dateRanges, dimensions: [ym, { name: 'eventName' }], metrics: metricas(['keyEvents']), dimensionFilter: paidFilter,
  }), ([name], m) => ({ name, count: m[0], sessions: 0 }));
  for (const list of events.values()) {
    list.splice(0, list.length, ...list.filter(e => e.count > 0).sort((a, b) => b.count - a.count));
  }

  const channels = porMes(await report({
    dateRanges, dimensions: [ym, { name: 'sessionDefaultChannelGroup' }], metrics: metricas(M),
  }), ([channel], m) => ({ channel: clean(channel) || '(sin canal)', ...trafico(m) }));

  return { year, meses: armaMeses({ campaigns, terms, landing, events, channels }) };
}

async function main() {
  const CHECK = process.argv.includes('--check');
  const property = (process.env.TF_GA4_PROPERTY_ID || '').trim();
  const raw = (process.env.TF_GA4_CREDENTIALS || '').trim();
  if (!property || !raw) {
    // Sin conexion todavia no es un error: la publicacion diaria no debe fallar ni avisar cada dia.
    console.log('::notice::Sin TF_GA4_PROPERTY_ID/TF_GA4_CREDENTIALS: GA4 aun no esta conectado, no hay nada que leer.');
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'changed=false\n');
    return;
  }
  if (!/^\d+$/.test(property)) throw new Error('TF_GA4_PROPERTY_ID debe ser el id numérico de la propiedad, no el G-XXXX');

  const report = cliente(property, await token(JSON.parse(raw)));
  const { year, meses } = await lee(report);
  const out = {
    generated: new Date().toISOString().slice(0, 19),
    property,
    year,
    paid: PAID,
    months: meses,
  };
  const total = meses.reduce((s, m) => s + m.campaigns.reduce((a, c) => a + c.sessions, 0), 0);
  console.log(`GA4: ${meses.length} meses · ${total} sesiones · ${meses.reduce((s, m) => s + m.terms.length, 0)} términos · ${meses.reduce((s, m) => s + m.landing.length, 0)} páginas`);
  if (CHECK) return;

  let changed = true;
  try {
    const before = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'));
    before.generated = out.generated;
    changed = JSON.stringify(before) !== JSON.stringify(out);
  } catch { /* primer archivo */ }
  if (changed) {
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(out) + '\n');
    console.log(`  → ${path.relative(process.cwd(), OUTPUT_PATH)}`);
  } else {
    console.log('Sin cambios.');
  }
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}

module.exports = { clean, monthId, porMes, armaMeses };

if (require.main === module) {
  main().catch(err => {
    console.error(`✗ No se pudo leer GA4: ${err.message}`);
    process.exit(1);
  });
}
