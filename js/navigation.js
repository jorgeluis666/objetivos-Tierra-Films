(function () {
  const VIEW_KEY = 'tierra-films-active-view';
  const VIEW_META = {
    'view-obj': {
      title: 'Gasto publicitario',
      caption: 'Google Ads semanal',
      status: 'Datos semanales de Google Ads',
      source: 'Fuente: data/tierra-films-lima-retail-2026.json',
      footer: 'Resultados de Google Ads',
    },
    'view-projection': {
      title: 'Proyecciones',
      caption: 'Cierre de mes y metas',
      status: 'Proyección sobre datos reales',
      source: 'Fuente: data/tierra-films-lima-retail-2026.json',
      footer: 'Proyección lineal según el ritmo del mes',
    },
    'view-keywords': {
      title: 'Palabras clave',
      caption: 'Cuota, ranking y calidad',
      status: 'Informe semanal de palabras clave',
      source: 'Fuente: informe de palabras clave de búsqueda',
      footer: 'Cuota de impresiones y Ad Rank',
    },
    'view-segmentation': {
      title: 'Segmentación',
      caption: 'Intención de búsqueda y zona',
      status: 'Informes de la carpeta Segmentación',
      source: 'Fuente: carpeta Google Ads TF Segmentación',
      footer: 'Términos de búsqueda y ubicaciones',
    },
    'view-week': {
      title: 'Generación de Reporte',
      caption: 'Reporte de Publicidad en PDF',
      status: 'Semana, acumulado o mes de los informes de Google Ads',
      source: 'Fuente: informes de Google Ads',
      footer: 'El período elegido, listo para descargar en PDF',
    },
    'view-leads': {
      title: 'Leads',
      caption: 'CRM conectado y feedback',
      status: 'Leads reales frente a las plataformas',
      source: 'Fuente: CRM de Nexus y feedback del cliente',
      footer: 'Los leads del cliente no se guardan en el repositorio',
    },
    'view-ga4': {
      title: 'GA4',
      caption: 'Tráfico × Ads × CRM',
      status: 'Tráfico del sitio frente a Google Ads y el CRM',
      source: 'Fuente: GA4, Google Ads y CRM, cruzados por Nexus',
      footer: 'Los datos de GA4 y del CRM no se guardan en el repositorio',
    },
    'view-utm': {
      title: 'Enlaces UTM',
      caption: 'Etiquetas para los anuncios',
      status: 'Se arma en el navegador, no consulta nada',
      source: 'Fuente: lo que escribes aquí',
      footer: 'Copia cada enlace al anuncio que le corresponde',
    },
  };
  // Vistas de los módulos del núcleo compartido (tablero-nucleo), como GA4.
  Object.assign(VIEW_META, window.LRModulos?.metas() || {});

  function storedView() {
    try {
      const value = window.localStorage.getItem(VIEW_KEY);
      // Un modulo oculto en la barra lateral (boton con hidden) no se reabre desde localStorage.
      const hidden = document.querySelector(`[data-view-target="${value}"][hidden]`);
      return VIEW_META[value] && !hidden ? value : 'view-obj';
    } catch {
      return 'view-obj';
    }
  }

  function saveView(viewId) {
    try {
      window.localStorage.setItem(VIEW_KEY, viewId);
    } catch {
      // La navegación sigue funcionando aunque localStorage no esté disponible.
    }
  }

  function showView(viewId) {
    const meta = VIEW_META[viewId] || VIEW_META['view-obj'];
    document.querySelectorAll('.view').forEach(view => {
      view.classList.toggle('visible', view.id === viewId);
    });
    document.querySelectorAll('[data-view-target]').forEach(button => {
      const active = button.dataset.viewTarget === viewId;
      button.classList.toggle('active', active);
      button.setAttribute('aria-current', active ? 'page' : 'false');
    });

    // La bajada repite la descripcion del modulo en la barra lateral, como en Royal Baby. La pildora sigue a la
    // sincronizacion (objectives.js) y lo propio de cada vista queda en su detalle ("En esta vista").
    const sideDesc = document.querySelector(`.s-item[data-view-target="${viewId}"] .s-desc-nav`);
    document.getElementById('topbar-title').textContent = meta.title;
    document.getElementById('topbar-caption').textContent = sideDesc ? sideDesc.textContent : meta.caption;
    const viewStatus = document.getElementById('status-view');
    if (viewStatus) viewStatus.textContent = meta.status;
    document.getElementById('footer-source').textContent = meta.source;
    document.getElementById('footer-status').textContent = meta.footer;
    saveView(viewId);
    window.LRModulos?.abrir(viewId);

    if (viewId === 'view-projection') window.TierraFilmsProjections?.init();
    if (viewId === 'view-keywords') window.TierraFilmsKeywords?.init();
    if (viewId === 'view-segmentation') window.TierraFilmsSegmentation?.render();
    if (viewId === 'view-week') window.TierraFilmsWeekReport?.init();
    if (viewId === 'view-leads') window.TierraFilmsLeads?.init();
    if (viewId === 'view-ga4') window.TierraFilmsGa4?.init();
    if (viewId === 'view-utm') window.TierraFilmsUtm?.init();
    if (viewId === 'view-obj') {
      window.TierraFilmsRefreshLabels?.();
      window.setTimeout(() => window.dispatchEvent(new Event('resize')), 0);
    }
  }

  // Un enlace con ancla abre su modulo directamente: es lo que usa el boton del correo semanal
  // (…/#view-week) para caer en Generacion de Reporte y no en la vista que el navegador recuerde.
  function hashView() {
    const id = (window.location.hash || '').replace(/^#/, '');
    return VIEW_META[id] ? id : null;
  }

  function initNavigation() {
    document.querySelectorAll('[data-view-target]').forEach(button => {
      button.addEventListener('click', () => showView(button.dataset.viewTarget));
    });
    showView(hashView() || storedView());
    window.addEventListener('hashchange', () => {
      const id = hashView();
      if (id) showView(id);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initNavigation);
  } else {
    initNavigation();
  }
})();
