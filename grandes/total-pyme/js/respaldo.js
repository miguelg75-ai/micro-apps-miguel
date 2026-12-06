/* ============================================================
   TotalPyME — js/respaldo.js
   Botones de respaldo en Configuración: descargar y restaurar el
   JSON. Usa TotalPyME.datos.exportarRespaldo / importarRespaldo
   (que validan y reparan). Antes de restaurar guarda una copia de
   lo actual en este navegador y pide confirmación.
   ============================================================ */
(function (global) {
  'use strict';
  var CLAVE_ULTIMO = 'totalpyme_ultimo_respaldo';
  var CLAVE_PREVIO = 'totalpyme_antes_de_restaurar';

  function el(id) { return document.getElementById(id); }
  function msg(texto, error) {
    var m = el('respaldo-mensaje');
    if (!m) return;
    m.textContent = texto;
    m.style.color = error ? 'var(--rojo, #9b1c1c)' : 'var(--verde, #1d6b3a)';
  }
  function pintarUltimo() {
    var p = el('respaldo-ultimo');
    if (!p) return;
    var f = null;
    try { f = localStorage.getItem(CLAVE_ULTIMO); } catch (e) { f = null; }
    p.textContent = f ? 'Último respaldo descargado: ' + f + '.' : 'Todavía no has descargado ningún respaldo desde este navegador.';
  }
  function descargar() {
    try {
      var json = global.TotalPyME.datos.exportarRespaldo(global.TotalPyME.app.db);
      var blob = new Blob([json], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      var hoy = global.TotalPyME.datos.hoyISO();
      a.href = url;
      a.download = 'totalpyme-respaldo-' + hoy + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      try { localStorage.setItem(CLAVE_ULTIMO, hoy + ' ' + new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })); } catch (e) { /* sin almacenamiento */ }
      pintarUltimo();
      msg('Respaldo descargado. Guárdalo fuera de este dispositivo.', false);
    } catch (e) {
      msg('No se pudo generar el respaldo: ' + (e && e.message ? e.message : e), true);
    }
  }
  function restaurar(texto) {
    var datos;
    try { datos = JSON.parse(texto); } catch (e) { msg('El archivo no es un JSON válido. No se cambió nada.', true); return; }
    if (!datos || datos.app !== 'TotalPyME' || !datos.datos) { msg('El archivo no es un respaldo de TotalPyME. No se cambió nada.', true); return; }
    var d = datos.datos;
    var resumen = (Array.isArray(d.productos) ? d.productos.length : 0) + ' productos, ' +
      (Array.isArray(d.clientes) ? d.clientes.length : 0) + ' clientes, ' +
      (Array.isArray(d.ventas) ? d.ventas.length : 0) + ' ventas';
    if (!confirm('Vas a REEMPLAZAR los datos actuales por el respaldo (' + resumen + '). Antes se guardará una copia de lo actual en este navegador. ¿Continuar?')) {
      msg('Restauración cancelada. No se cambió nada.', false);
      return;
    }
    try {
      localStorage.setItem(CLAVE_PREVIO, global.TotalPyME.datos.exportarRespaldo(global.TotalPyME.app.db));
    } catch (e) {
      msg('No se pudo guardar la copia previa; no se restauró nada.', true);
      return;
    }
    try {
      global.TotalPyME.datos.importarRespaldo(texto);
    } catch (e) {
      msg('No se restauró nada: ' + (e && e.message ? e.message : e), true);
      return;
    }
    msg('Respaldo restaurado. Recargando…', false);
    setTimeout(function () { global.location.reload(); }, 600);
  }
  function conectar() {
    var b1 = el('btn-exportar-respaldo'), b2 = el('btn-importar-respaldo'), f = el('archivo-respaldo');
    if (!b1 || !b2 || !f) return;
    b1.addEventListener('click', descargar);
    b2.addEventListener('click', function () { f.click(); });
    f.addEventListener('change', function (ev) {
      var arch = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!arch) return;
      if (arch.size > 20 * 1024 * 1024) { msg('El archivo es demasiado grande para ser un respaldo.', true); return; }
      var lector = new FileReader();
      lector.onload = function () { restaurar(String(lector.result)); };
      lector.onerror = function () { msg('No se pudo leer el archivo.', true); };
      lector.readAsText(arch);
    });
    pintarUltimo();
  }
  global.TotalPyME = global.TotalPyME || {};
  global.TotalPyME.respaldo = { conectar: conectar };
  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', conectar);
})(typeof window !== 'undefined' ? window : globalThis);
