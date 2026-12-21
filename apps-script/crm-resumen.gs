/**
 * Resumen del CRM de Tierra Films para el cruce del modulo GA4. Lee la hoja "CRM" (la que revisa Nexus, una fila
 * por lead) y devuelve SOLO conteos y montos por mes de ingreso del lead: sin nombres, correos ni telefonos.
 * Es de solo lectura: no escribe nada en la hoja.
 *
 * Instalacion (una sola vez):
 * 1. Abrir la hoja "Tierra Films - CRM revision Nexus - ID Lead": Extensiones > Apps Script.
 * 2. Pegar este archivo (en un archivo nuevo, sin tocar los que ya tenga) y guardar.
 * 3. Ejecutar crearToken() una vez (pide permiso para leer la hoja): el token queda en el registro de ejecucion.
 * 4. Implementar > Nueva implementacion > Aplicacion web: ejecutar como "Yo", acceso "Cualquier usuario".
 *    Copiar la URL /exec.
 * 5. Secrets de GitHub del repositorio del tablero: TF_CRM_RESUMEN_URL (la URL /exec) y TF_CRM_RESUMEN_TOKEN.
 * Si se cambia este codigo: Implementar > Gestionar implementaciones > editar > Version: Nueva version.
 *
 * Contrato (POST con cuerpo JSON en text/plain):
 *   { token, action: 'resumen' } -> { ok, months: { 'YYYY-MM': { 'Google Ads': {
 *       leads, won_net, cohort: { leads, responses, briefs, quotes, won, lost }, keywords: { termino: n },
 *       campaigns: { utm_campaign: { leads, responses, briefs, quotes, won, lost, won_net } } } } }, updatedAt }
 * Cada paso es de la cohorte: los leads que ENTRARON ese mes y lo que paso con ellos despues.
 */

const SHEET_CRM = 'CRM';
const ORIGEN_ADS = 'Google Ads';

function doPost(e) {
  return respond(() => {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    authorize(body.token);
    if (body.action !== 'resumen') throw new Error('Accion no valida');
    const sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_CRM);
    if (!sheet) throw new Error('No existe la pestana ' + SHEET_CRM);
    const values = sheet.getDataRange().getDisplayValues();
    return { months: resumir(values[0], values.slice(1)), updatedAt: new Date().toISOString() };
  });
}

// Una visita directa a la URL solo dice que el servicio esta arriba, sin datos.
function doGet() {
  return respond(() => ({ service: 'crm-resumen-tierra-films' }));
}

function respond(handler) {
  let payload;
  try {
    payload = Object.assign({ ok: true }, handler());
  } catch (error) {
    payload = { ok: false, error: String((error && error.message) || error) };
  }
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

function authorize(token) {
  const expected = PropertiesService.getScriptProperties().getProperty('CRM_RESUMEN_TOKEN');
  if (!expected || typeof token !== 'string' || token !== expected) throw new Error('No autorizado');
}

/** Se ejecuta una vez a mano: crea el token y lo deja en el registro de ejecucion. */
function crearToken() {
  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('CRM_RESUMEN_TOKEN', token);
  Logger.log('TF_CRM_RESUMEN_TOKEN = ' + token);
  SpreadsheetApp.getActive().getSheetByName(SHEET_CRM); // fuerza el permiso de lectura
}

// ── Logica pura (se prueba en node, ver scripts/crm-resumen.test.cjs) ──

const norm = (v) => String(v == null ? '' : v).normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

/** «69.988,40» → 69988.4 ; «S/ 969,00» → 969 ; vacio → 0. */
function numero(v) {
  const t = String(v == null ? '' : v).replace(/[^0-9.,-]/g, '');
  if (!t) return 0;
  const n = Number(t.indexOf(',') >= 0 ? t.replace(/\./g, '').replace(',', '.') : t.replace(/\.(?=\d{3}\b)/g, ''));
  return isFinite(n) ? n : 0;
}

/** «21/11/2026» o «01/11/26» → «2026-11». Cualquier otra cosa → ''. */
function mesDe(v) {
  const m = String(v == null ? '' : v).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return '';
  const mes = Number(m[2]);
  if (mes < 1 || mes > 12) return '';
  const anio = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return anio + '-' + String(mes).padStart(2, '0');
}

const cero = () => ({ leads: 0, responses: 0, briefs: 0, quotes: 0, won: 0, lost: 0, won_net: 0 });

function resumir(headers, rows) {
  const col = {};
  headers.forEach((h, i) => { col[norm(h)] = i; });
  const at = (row, name) => { const i = col[name]; return i === undefined ? '' : row[i]; };
  const months = {};

  rows.forEach(row => {
    if (norm(at(row, 'origen')) !== norm(ORIGEN_ADS)) return;
    const mes = mesDe(at(row, 'fecha ingreso lead'));
    if (!mes) return;
    const entry = (months[mes] = months[mes] || {})[ORIGEN_ADS] = months[mes][ORIGEN_ADS] || { acc: cero(), keywords: {}, campaigns: {} };

    const monto = numero(at(row, 'monto cotizacion sin igv'));
    const estado = norm(at(row, 'estado del lead'));
    const paso = {
      leads: 1,
      responses: String(at(row, 'fecha de respuesta')).trim() ? 1 : 0,
      briefs: norm(at(row, '¿se logro reunion de brief?')) === 'si' ? 1 : 0,
      quotes: monto > 0 || String(at(row, 'fecha envio cotizacion')).trim() ? 1 : 0,
      won: estado === 'ganado' ? 1 : 0,
      lost: estado === 'perdido' ? 1 : 0,
    };
    paso.won_net = paso.won ? monto : 0;
    Object.keys(paso).forEach(k => { entry.acc[k] += paso[k]; });

    const term = String(at(row, 'utm_term') || at(row, 'termino de busqueda')).trim();
    if (term) entry.keywords[term] = (entry.keywords[term] || 0) + 1;
    const camp = String(at(row, 'utm_campaign')).trim();
    if (camp) {
      const c = entry.campaigns[camp] = entry.campaigns[camp] || cero();
      Object.keys(paso).forEach(k => { c[k] += paso[k]; });
    }
  });

  const out = {};
  Object.keys(months).sort().forEach(mes => {
    const e = months[mes][ORIGEN_ADS];
    const { won_net, ...cohort } = e.acc;
    out[mes] = { [ORIGEN_ADS]: { leads: cohort.leads, won_net: Math.round(won_net * 100) / 100, cohort, keywords: e.keywords, campaigns: e.campaigns } };
  });
  return out;
}

if (typeof module !== 'undefined') module.exports = { resumir, numero, mesDe };
