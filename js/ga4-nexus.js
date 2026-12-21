/* GA4 cruzado con Google Ads y el CRM lo calcula y lo muestra Nexus: aquí solo se enmarca su vista de solo lectura. */
(function () {
  'use strict';
  const frame = document.getElementById('ga4-nexus-frame');
  if (!frame) return;
  const ORIGIN = 'https://nexus.limaretail.com';
  window.TierraFilmsGa4 = {
    // El marco se carga la primera vez que se abre la pestaña, no al abrir el tablero.
    init() {
      if (!frame.getAttribute('src')) frame.src = frame.dataset.src;
      const status = document.getElementById('status-view');
      if (status) status.textContent = 'GA4 cruzado por Nexus · solo lectura';
    },
  };
  window.addEventListener('message', event => {
    if (event.origin !== ORIGIN || event.source !== frame.contentWindow
        || event.data?.type !== 'nexus-crm-height' || !Number.isFinite(event.data.height)) return;
    frame.style.height = Math.min(5000, Math.max(300, event.data.height + 24)) + 'px';
  });
})();
