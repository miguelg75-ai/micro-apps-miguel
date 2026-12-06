/* ============================================================
   TotalPyME — js/app.js
   Enrutador de módulos, navegación, formato de moneda MXN
   y arranque de la aplicación.
   ============================================================ */
(function (global) {
  'use strict';

  /* ---------- Formato de moneda MXN ---------- */
  function formatoMXN(valor) {
    var n = Number(valor) || 0;
    return n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
  }

  function formatoNumero(valor) {
    return (Number(valor) || 0).toLocaleString('es-MX');
  }

  function fechaLarga(fechaISO) {
    var partes = String(fechaISO || '').split('-');
    if (partes.length !== 3) return fechaISO;
    var meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
      'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    var dias = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    var d = new Date(Number(partes[0]), Number(partes[1]) - 1, Number(partes[2]));
    return dias[d.getDay()] + ' ' + Number(partes[2]) + ' de ' + meses[d.getMonth()] +
      ' de ' + partes[0];
  }

  function fechaCorta(fechaISO) {
    var partes = String(fechaISO || '').split('-');
    if (partes.length !== 3) return fechaISO;
    var dias = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
    var d = new Date(Number(partes[0]), Number(partes[1]) - 1, Number(partes[2]));
    return dias[d.getDay()] + ' ' + Number(partes[2]);
  }

  /* ---------- Estado global ---------- */
  var MODULOS = ['panel', 'pos', 'inventario', 'compras', 'clientes',
    'cuentas', 'caja', 'facturacion', 'reportes', 'configuracion'];

  var db = null;

  /* ---------- Enrutador ---------- */
  function mostrarModulo(id) {
    if (MODULOS.indexOf(id) === -1) id = 'panel';

    document.querySelectorAll('.modulo').forEach(function (sec) {
      sec.classList.toggle('activo', sec.id === 'modulo-' + id);
    });
    document.querySelectorAll('.nav button').forEach(function (btn) {
      btn.classList.toggle('activo', btn.dataset.modulo === id);
    });

    // Pintar el módulo al entrar (solo los que tienen render)
    if (id === 'panel' && global.TotalPyME && global.TotalPyME.panel) {
      global.TotalPyME.panel.render(db);
    }
    if (id === 'inventario' && global.TotalPyME && global.TotalPyME.inventario) {
      global.TotalPyME.inventario.render(db);
    }
    if (id === 'pos' && global.TotalPyME && global.TotalPyME.pos) {
      global.TotalPyME.pos.render(db);
    }
    if (id === 'compras' && global.TotalPyME && global.TotalPyME.compras) {
      global.TotalPyME.compras.render(db);
    }
    if (id === 'clientes' && global.TotalPyME && global.TotalPyME.clientes) {
      global.TotalPyME.clientes.render(db);
    }
    if (global.history && global.history.replaceState) {
      global.history.replaceState(null, '', '#' + id);
    }
  }

  function irA(id) { mostrarModulo(id); }

  /* ---------- Arranque ---------- */
  function iniciar() {
    db = global.TotalPyME.datos.inicializar();

    // RC4: si al arrancar no se pudo leer la base guardada, las
    // operaciones quedan bloqueadas y los datos que se muestran NO
    // son los del negocio: avisar con un banner y ofrecer verificar
    // el estado guardado.
    var estadoArranque = global.TotalPyME.datos.estadoPersistencia();
    if (estadoArranque.estado === 'desconocido') {
      mostrarAvisoPersistencia(db, estadoArranque);
    }

    // Header: nombre del negocio y fecha
    var elNegocio = document.getElementById('nombre-negocio');
    if (elNegocio && db.config) elNegocio.textContent = db.config.nombreNegocio;
    var elFecha = document.getElementById('fecha-hoy');
    if (elFecha) elFecha.textContent = fechaLarga(global.TotalPyME.datos.hoyISO());

    // Navegación lateral
    document.querySelectorAll('.nav button').forEach(function (btn) {
      btn.addEventListener('click', function () { mostrarModulo(btn.dataset.modulo); });
    });

    // Módulo inicial: del hash o Panel
    var inicial = (global.location.hash || '#panel').replace('#', '');
    if (MODULOS.indexOf(inicial) === -1) inicial = 'panel';
    mostrarModulo(inicial);
  }

  /* RC4 — Banner de persistencia desconocida: la base guardada no
     se pudo leer al arrancar (o hay un guardado sin confirmar).
     Ofrece verificar el estado guardado (recuperarPersistencia):
     si la lectura ya funciona, reconcilia y recarga; si sigue
     fallando, muestra el error sin desbloquear nada. */
  function mostrarAvisoPersistencia(dbRef, estado) {
    var aviso = document.createElement('div');
    aviso.id = 'alerta-persistencia';
    aviso.className = 'alerta-persistencia';
    var pendientes = (estado.pendientes || []).length;
    aviso.innerHTML = '<strong>No se pudo leer la base guardada.</strong> ' +
      'Las operaciones están bloqueadas y los datos que se muestran NO son los de tu negocio. ' +
      (pendientes > 0 ? 'Hay ' + pendientes + ' operación(es) sin confirmar. ' : '') +
      'Pulsa «Verificar estado guardado» para comprobar si ya quedaron registradas. ' +
      '<button class="boton dorado" id="btn-verificar-persistencia" type="button">Verificar estado guardado</button> ' +
      '<span id="alerta-persistencia-mensaje" style="font-weight:600"></span>';
    var main = document.querySelector('main.contenido');
    if (main && main.parentNode) main.parentNode.insertBefore(aviso, main);
    else if (document.body) document.body.insertBefore(aviso, document.body.firstChild);
    var btn = document.getElementById('btn-verificar-persistencia');
    if (btn) btn.addEventListener('click', function () {
      var r = global.TotalPyME.datos.recuperarPersistencia(dbRef);
      var msg = document.getElementById('alerta-persistencia-mensaje');
      if (r.ok) {
        if (msg) msg.textContent = 'Estado verificado. Recargando…';
        global.location.reload();
      } else if (msg) {
        msg.textContent = (r.errores || []).join(' ');
      }
    });
  }

  /* API pública */
  global.TotalPyME = global.TotalPyME || {};
  global.TotalPyME.app = {
    MODULOS: MODULOS,
    formatoMXN: formatoMXN,
    formatoNumero: formatoNumero,
    fechaLarga: fechaLarga,
    fechaCorta: fechaCorta,
    mostrarModulo: mostrarModulo,
    irA: irA,
    iniciar: iniciar,
    get db() { return db; }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', iniciar);
  }
})(typeof window !== 'undefined' ? window : globalThis);
