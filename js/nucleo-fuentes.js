/**
 * nucleo-fuentes.js — lo que los módulos del núcleo (tablero-nucleo) leen de este tablero.
 *
 * El núcleo no conoce a Tierra Films: pide fuentes por nombre y aquí se dice de dónde sale cada una.
 * Con estas, el módulo GA4 entra en modo Cruce (tráfico × Google Ads × CRM); sin ellas mostraría solo el
 * tráfico del sitio. build/incrustar.cjs del núcleo incrusta este archivo; no va en index.html.
 */
(function () {
  'use strict';
  const R = window.LRModulos;
  if (!R) return;
  const gasto = () => window.TierraFilmsGasto;
  R.declarar('adsMeses', () => (gasto() ? gasto().months() : undefined))
    .declarar('adsPalabras', key => {
      const G = gasto();
      const period = G && G.period(key);
      const scope = period ? G.keywords(period) : null;
      return scope ? scope.rows : [];
    })
    .declarar('crmFilas', () => window.TierraFilmsLeads?.results?.())
    .declarar('crmCargar', () => window.TierraFilmsLeads?.load?.())
    .declarar('crmResumen', () => window.TIERRA_FILMS_CRM_RESUMEN || null)
    .declarar('crmNombre', 'CRM de Tierra Films')
    .declarar('eventoDatos', 'tierra-films:data-ready');
})();
