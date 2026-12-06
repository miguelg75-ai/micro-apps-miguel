/* ============================================================
   TotalPyME — js/datos.js
   Capa de datos: TODA la base vive en UNA sola clave de
   localStorage ("totalpyme_db", un solo documento JSON).
   Guardar es una sola escritura verificada por relectura:
   si falla, no cambia nada y se reporta (RC2 — Atomic
   Persistence). RC3 — Transaction Recovery & Confirmation:
   cada operación financiera lleva un id único (idempotencia)
   y el guardado distingue CONFIRMADO / RECHAZADO /
   DESCONOCIDO; en estado DESCONOCIDO las operaciones se
   bloquean hasta recuperar la lectura del documento guardado.
   RC4 — Recovery Continuity & Safe Restart: el estado DESCONOCIDO
   y las operaciones pendientes de confirmar se PERSISTEN en su
   propia clave ("totalpyme_incierto"), así que el bloqueo sobrevive
   a recargar la página; al arrancar se distingue "no hay base"
   (primera vez: se siembra la de ejemplo) de "no se puede leer la
   base guardada" (NUNCA se siembra la de ejemplo encima: la base
   comercial podría sobrescribirse); y cada reintento operativo
   conserva el id de la operación pendiente hasta que se confirma
   o se rechaza definitivamente (consultarPendiente).
   RC5 — Write-Ahead Intent & Integrity Recovery: la intención de
   cada operación financiera (su id único, su contexto y sus
   parámetros) se guarda en su propia clave ("totalpyme_intencion")
   y se verifica POR RELECTURA ANTES de tocar ningún dato
   financiero; si la intención no se puede guardar, la operación
   NO se ejecuta. Así la recuperación ya no depende de poder
   escribir DESPUÉS de que el almacenamiento falló (la dependencia
   circular de RC4 variante B): la intención ya existe desde antes
   del fallo y al recargar se resuelve contra el documento guardado.
   Además, el documento se valida ESTRUCTURALMENTE antes de
   cualquier reparación automática: un JSON válido pero incompleto
   (p. ej. {} o {"productos":[]}) NUNCA se completa con la semilla
   ni se sobrescribe; se conserva intacto y el arranque queda
   bloqueado hasta restaurar un respaldo validado.
   Las claves viejas "totalpyme_<grupo>" solo
   existen para la migración de versiones anteriores.
   Datos de ejemplo de una ferretería/abarrotes,
   guardar/cargar, exportar/importar respaldo JSON.
   Sin dependencias externas.
   ============================================================ */
(function (global) {
  'use strict';

  var PREFIX = 'totalpyme_';

  /* Documento único: toda la base en una sola clave. */
  var DOC_CLAVE = 'totalpyme_db';
  /* Copia cruda de las claves viejas durante la migración
     (por si algo falla; se conserva hasta verificar el
     documento nuevo). */
  var RESPALDO_MIGRACION = 'totalpyme_respaldo_migracion';
  /* RC4 — marcador del estado DESCONOCIDO: una clave pequeña y
     separada del documento, para que el bloqueo y las operaciones
     pendientes de confirmar sobrevivan a recargar la página. Se
     escribe cada vez que cambia la lista de pendientes y se borra
     cuando ya no queda ninguna. */
  var MARCADOR_INCERTIDUMBRE = 'totalpyme_incierto';
  var MAX_PENDIENTES = 100;
  /* RC5 — intención previa verificable: su propia clave, separada
     del documento y del marcador. Se escribe y se verifica ANTES
     de ejecutar la operación financiera, así que ya existe cuando
     el almacenamiento falla después (variante B de RC4). */
  var INTENCION_CLAVE = 'totalpyme_intencion';
  /* SEGURIDAD (estándar de privacidad y seguridad 2026-12-06):
     topes anti-hacker para montos y cantidades. Ninguna entrada de
     la app (formulario, API o documento importado) puede guardar un
     monto mayor que MAX_MONTO ni una cantidad mayor que
     MAX_CANTIDAD; los valores gigantes (1e15, 999999999999) se
     rechazan en la entrada y se acotan al reparar un documento
     manipulado. */
  var MAX_MONTO = 99999999.99;
  var MAX_CANTIDAD = 999999;
  var MAX_DIAS_CREDITO = 3650;

  /* ---------- RC3: estados de persistencia e idempotencia ----------
     CONFIRMADO: la operación quedó guardada y verificada.
     RECHAZADO: no se guardó nada; el documento anterior sigue
       intacto (la escritura lanzó o la restauración se verificó).
     DESCONOCIDO: la escritura pudo haber quedado guardada pero la
       verificación por lectura falló Y la restauración tampoco se
       pudo verificar — no se sabe cuál de los dos estados completos
       quedó almacenado. En este estado NUNCA se afirma que "nada
       cambió" y NUNCA se repite la operación a ciegas: las
       operaciones financieras se bloquean hasta recuperar la
       lectura (recuperarPersistencia) o recargar la página.
     Cada operación financiera lleva un id único (OP-...) que queda
     registrado en el documento junto con sus efectos, en la misma
     escritura única: al recuperar la lectura se sabe si ya quedó
     aplicada, y un reintento con el mismo id no la duplica. */
  var MAX_OPERACIONES_REGISTRADAS = 500;
  var MSG_DESCONOCIDO = 'No se pudo confirmar si la operación quedó guardada. No la repitas todavía: revisa si ya aparece en la lista y, si no aparece, recarga la página para verificar el estado guardado o restaura la base desde un respaldo (Configuración → Respaldo) antes de seguir operando.';
  var MSG_BLOQUEADO = 'Las operaciones están bloqueadas porque el último guardado no se pudo confirmar. Recarga la página para verificar el estado guardado o restaura la base desde un respaldo (Configuración → Respaldo) antes de seguir operando.';
  var persistenciaDesconocida = false;
  var operacionesPendientes = [];
  /* RC4 — arranque bloqueado: al cargar, la base guardada no se
     pudo leer (lectura fallida o documento corrupto) o hay un
     guardado sin confirmar y no hay documento que leer. Mientras
     esté en true no se siembra la base de ejemplo, ningún guardado
     escribe (salvo restaurar un respaldo validado con forzar) y
     transaccion() bloquea las operaciones financieras.
     ultimaReconciliacion: último reporte de reconciliación
     (automática al arrancar o manual con recuperarPersistencia). */
  var arranqueBloqueado = false;
  var ultimaReconciliacion = null;
  var MSG_ARRANQUE_BLOQUEADO = 'No se pudo leer la base guardada al arrancar. Las operaciones están bloqueadas hasta verificar el estado guardado o restaurar un respaldo. Los datos que se muestran NO son los de tu negocio.';

  function generarIdOperacion() {
    return 'OP-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 8).toUpperCase();
  }

  /* ---------- RC4: marcador persistente de incertidumbre ----------
     El estado DESCONOCIDO y sus operaciones pendientes viven en el
     marcador (clave aparte), no solo en memoria: así el bloqueo
     sobrevive a recargar la página. Cada entrada: {id, tipo,
     contexto, estado, fecha}. contexto identifica la operación
     ("recepcion:OC001", "abono:CX001", "venta"); estado es
     'pendiente' (sin confirmar), 'aplicada' (la reconciliación
     comprobó que sí quedó guardada) o 'no-aplicada' (comprobó que
     no quedó guardada y se puede reintentar con el mismo id). */
  function persistirMarcador() {
    /* RC5: devuelve true solo si el marcador quedó guardado y
       verificado por relectura (o se borró sin error cuando ya no
       queda nada pendiente). La recuperación depende de él cuando
       la intención ya se resolvió como aplicada: solo entonces se
       puede olvidar la intención con seguridad. */
    try {
      if (operacionesPendientes.length === 0) {
        localStorage.removeItem(MARCADOR_INCERTIDUMBRE);
        return true;
      }
      var lista = operacionesPendientes.slice(-MAX_PENDIENTES);
      var raw = JSON.stringify({ pendientes: lista, fecha: new Date().toISOString() });
      localStorage.setItem(MARCADOR_INCERTIDUMBRE, raw);
      return localStorage.getItem(MARCADOR_INCERTIDUMBRE) === raw;
    } catch (e) {
      /* Best effort: si el almacenamiento no acepta la escritura,
         la protección en memoria sigue activa en esta sesión. */
      return false;
    }
  }

  function leerMarcador() {
    try {
      var raw = localStorage.getItem(MARCADOR_INCERTIDUMBRE);
      if (!raw) return null;
      var p = JSON.parse(raw);
      if (!p || !Array.isArray(p.pendientes)) return null;
      return p;
    } catch (e) {
      return null;
    }
  }

  function limpiarMarcador() {
    try { localStorage.removeItem(MARCADOR_INCERTIDUMBRE); } catch (e) { /* best effort */ }
  }

  /* ---------- RC5: intención previa verificable (write-ahead) ----------
     Antes de ejecutar una operación financiera, su intención (id
     único, tipo, contexto y parámetros) se guarda en su propia
     clave y se VERIFICA por relectura. Si la intención no se puede
     guardar y verificar, la operación NO se ejecuta (criterio 2):
     nada cambia y el error lo dice con honestidad. La intención se
     escribe ANTES de que el almacenamiento pueda fallar, así que
     sobrevive al fallo generalizado que en RC4 rompía el marcador
     (que se intentaba escribir DESPUÉS del fallo, cuando ya nada
     se podía escribir): al recargar, la intención se recupera y se
     resuelve contra el documento guardado, y ningún reintento
     puede duplicar la operación (criterio 3). La intención se
     olvida cuando la operación queda confirmada o rechazada
     definitivamente; mientras esté sin resolver, se conserva. */
  function persistirIntencion(intencion) {
    try {
      var raw = JSON.stringify(intencion);
      localStorage.setItem(INTENCION_CLAVE, raw);
      return localStorage.getItem(INTENCION_CLAVE) === raw;
    } catch (e) {
      return false;
    }
  }

  function leerIntencion() {
    try {
      var raw = localStorage.getItem(INTENCION_CLAVE);
      if (!raw) return null;
      var p = JSON.parse(raw);
      if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id) return null;
      return p;
    } catch (e) {
      return null;
    }
  }

  function limpiarIntencion() {
    try { localStorage.removeItem(INTENCION_CLAVE); } catch (e) { /* best effort */ }
  }

  /* Incorpora la intención guardada a la lista de operaciones
     pendientes (si su id no está ya): la intención es el registro
     durable de una operación que quedó sin confirmar; sin ella, un
     reintento tras recargar generaría un id nuevo y duplicaría la
     operación (el fallo de RC4 variante B). */
  function incorporarIntencionPendiente() {
    var inten = leerIntencion();
    if (!inten) return false;
    var existe = operacionesPendientes.some(function (e) { return e.id === inten.id; });
    if (existe) return false;
    operacionesPendientes.push({ id: inten.id, tipo: inten.tipo || 'operacion', contexto: inten.contexto || null, estado: 'pendiente', fecha: inten.fecha || hoyISO() });
    return true;
  }

  /* ---------- RC5: validación estructural del documento ----------
     Un documento puede ser JSON válido y a la vez una base inválida
     (p. ej. {} o {"productos":[]}). Los 9 grupos principales deben
     existir y tener el tipo correcto; si falta alguno, el documento
     NO se completa con la semilla ni se sobrescribe: se conserva
     intacto y el arranque queda bloqueado hasta restaurar un
     respaldo validado (criterio 4).
     operacionesAplicadas es solo metadatos aditivos: si falta (un
     documento de una versión anterior), se añade vacío sin tocar
     nada más. */
  var GRUPOS_DOCUMENTO = ['productos', 'clientes', 'proveedores', 'ordenesCompra', 'abonos', 'ventas', 'movimientosCaja', 'cuentas'];
  function validarEstructuraDoc(doc) {
    var faltantes = [];
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      return { valido: false, faltantes: GRUPOS_DOCUMENTO.slice(), configInvalido: true };
    }
    GRUPOS_DOCUMENTO.forEach(function (k) {
      if (!Array.isArray(doc[k])) faltantes.push(k);
    });
    var configInvalido = !(doc.config && typeof doc.config === 'object' && !Array.isArray(doc.config));
    return { valido: faltantes.length === 0 && !configInvalido, faltantes: faltantes, configInvalido: configInvalido };
  }
  function mensajeDocEstructuralmenteInvalido(est) {
    var detalles = [];
    if (est.faltantes.length > 0) detalles.push('faltan los grupos: ' + est.faltantes.join(', '));
    if (est.configInvalido) detalles.push('la configuración no es válida');
    return 'El documento guardado está incompleto o dañado (' + detalles.join('; ') + '). No se modificó nada: restaura la base desde un respaldo (Configuración → Respaldo) antes de seguir operando.';
  }

  function olvidarPendiente(idOp) {
    var antes = operacionesPendientes.length;
    operacionesPendientes = operacionesPendientes.filter(function (e) { return e.id !== idOp; });
    if (operacionesPendientes.length !== antes) persistirMarcador();
  }

  /* Resuelve las entradas 'pendiente' contra el documento guardado
     (la única fuente de verdad): si su id está en
     operacionesAplicadas, la operación SÍ quedó guardada; si no,
     NO quedó guardada y se puede reintentar con el mismo id.
     Devuelve solo las entradas que estaban pendientes. Las ya
     resueltas conservan su estado. */
  function resolverPendientesContraDoc(doc) {
    var ids = [];
    if (Array.isArray(doc.operacionesAplicadas)) {
      doc.operacionesAplicadas.forEach(function (e) { if (e && e.id) ids.push(e.id); });
    }
    var resueltas = [];
    operacionesPendientes.forEach(function (p) {
      if (p.estado !== 'pendiente') return;
      p.estado = ids.indexOf(p.id) !== -1 ? 'aplicada' : 'no-aplicada';
      resueltas.push({ id: p.id, tipo: p.tipo, contexto: p.contexto || null, aplicada: p.estado === 'aplicada' });
    });
    return resueltas;
  }

  /* consultarPendiente(contexto): el reintento operativo conserva
     el id de la operación pendiente para ese contexto.
       {accion:'nuevo'} → no hay nada pendiente: operación nueva
         con id fresco.
       {accion:'reutilizar', id} → la operación quedó sin confirmar
         o se confirmó que NO se aplicó: reintentar con ESTE id.
       {accion:'ya-aplicada', id} → la reconciliación comprobó que
         la operación YA quedó registrada: NO se vuelve a ejecutar.
         La entrada se consume en esta consulta para no bloquear
         para siempre un intento nuevo con los mismos datos (ese
         intento, si es genuino, genera un id fresco). */
  function consultarPendiente(contexto) {
    if (!contexto) return { accion: 'nuevo' };
    var entrada = null;
    operacionesPendientes.forEach(function (e) { if (e.contexto === contexto) entrada = e; });
    if (!entrada) return { accion: 'nuevo' };
    if (entrada.estado === 'aplicada') {
      olvidarPendiente(entrada.id);
      return { accion: 'ya-aplicada', id: entrada.id };
    }
    return { accion: 'reutilizar', id: entrada.id };
  }

  /* ---------- Utilidades de fecha ---------- */
  function hoyISO() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
      '-' + String(d.getDate()).padStart(2, '0');
  }
  function haceDiasISO(n) {
    var d = new Date();
    d.setDate(d.getDate() - n);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
      '-' + String(d.getDate()).padStart(2, '0');
  }

  /* ---------- Datos de ejemplo ---------- */
  function semillaProductos() {
    var lista = [
      { id: 'P001', sku: 'FER-001', nombre: 'Martillo de uña 16 oz', categoria: 'Herramientas', costo: 145.00, precio: 229.00, stock: 24, stockMin: 8, unidad: 'pza' },
      { id: 'P002', sku: 'FER-002', nombre: 'Desarmador plano 6"', categoria: 'Herramientas', costo: 38.00, precio: 65.00, stock: 42, stockMin: 10, unidad: 'pza' },
      { id: 'P003', sku: 'FER-003', nombre: 'Desarmador de cruz 6"', categoria: 'Herramientas', costo: 38.00, precio: 65.00, stock: 35, stockMin: 10, unidad: 'pza' },
      { id: 'P004', sku: 'FER-004', nombre: 'Taladro inalámbrico 12V', categoria: 'Herramientas', costo: 890.00, precio: 1450.00, stock: 6, stockMin: 4, unidad: 'pza' },
      { id: 'P005', sku: 'FER-005', nombre: 'Sierra circular 7 1/4"', categoria: 'Herramientas', costo: 1250.00, precio: 1999.00, stock: 3, stockMin: 2, unidad: 'pza' },
      { id: 'P006', sku: 'FER-006', nombre: 'Cinta métrica 5 m', categoria: 'Herramientas', costo: 52.00, precio: 89.00, stock: 58, stockMin: 12, unidad: 'pza' },
      { id: 'P007', sku: 'PLO-001', nombre: 'Tubo PVC 1/2" x 6 m', categoria: 'Plomería', costo: 68.00, precio: 115.00, stock: 80, stockMin: 20, unidad: 'pza' },
      { id: 'P008', sku: 'PLO-002', nombre: 'Llave de paso 1/2"', categoria: 'Plomería', costo: 95.00, precio: 159.00, stock: 18, stockMin: 6, unidad: 'pza' },
      { id: 'P009', sku: 'PLO-003', nombre: 'Codo PVC 90° 1/2"', categoria: 'Plomería', costo: 4.50, precio: 9.00, stock: 320, stockMin: 50, unidad: 'pza' },
      { id: 'P010', sku: 'PLO-004', nombre: 'Mezcladora para lavabo', categoria: 'Plomería', costo: 420.00, precio: 699.00, stock: 5, stockMin: 3, unidad: 'pza' },
      { id: 'P011', sku: 'ELE-001', nombre: 'Cable THW calibre 12 (rollo 100 m)', categoria: 'Eléctrico', costo: 780.00, precio: 1249.00, stock: 9, stockMin: 4, unidad: 'rollo' },
      { id: 'P012', sku: 'ELE-002', nombre: 'Foco LED 9W luz cálida', categoria: 'Eléctrico', costo: 22.00, precio: 45.00, stock: 150, stockMin: 30, unidad: 'pza' },
      { id: 'P013', sku: 'ELE-003', nombre: 'Contacto dúplex con tierra', categoria: 'Eléctrico', costo: 48.00, precio: 85.00, stock: 27, stockMin: 10, unidad: 'pza' },
      { id: 'P014', sku: 'ELE-004', nombre: 'Apagador sencillo', categoria: 'Eléctrico', costo: 32.00, precio: 59.00, stock: 4, stockMin: 10, unidad: 'pza' },
      { id: 'P015', sku: 'PIN-001', nombre: 'Pintura vinílica blanca 19 L', categoria: 'Pinturas', costo: 640.00, precio: 1049.00, stock: 11, stockMin: 5, unidad: 'cubeta' },
      { id: 'P016', sku: 'PIN-002', nombre: 'Pintura vinílica azul 4 L', categoria: 'Pinturas', costo: 185.00, precio: 319.00, stock: 7, stockMin: 4, unidad: 'galón' },
      { id: 'P017', sku: 'PIN-003', nombre: 'Brocha 2"', categoria: 'Pinturas', costo: 28.00, precio: 55.00, stock: 63, stockMin: 15, unidad: 'pza' },
      { id: 'P018', sku: 'PIN-004', nombre: 'Rodillo 9" con charola', categoria: 'Pinturas', costo: 75.00, precio: 129.00, stock: 19, stockMin: 8, unidad: 'pza' },
      { id: 'P019', sku: 'ABA-001', nombre: 'Azúcar estándar 1 kg', categoria: 'Abarrotes', costo: 24.50, precio: 36.00, stock: 120, stockMin: 40, unidad: 'kg' },
      { id: 'P020', sku: 'ABA-002', nombre: 'Aceite vegetal 1 L', categoria: 'Abarrotes', costo: 38.00, precio: 54.00, stock: 96, stockMin: 30, unidad: 'pza' },
      { id: 'P021', sku: 'ABA-003', nombre: 'Arroz 1 kg', categoria: 'Abarrotes', costo: 19.00, precio: 29.00, stock: 85, stockMin: 25, unidad: 'kg' },
      { id: 'P022', sku: 'ABA-004', nombre: 'Frijol bayo 1 kg', categoria: 'Abarrotes', costo: 26.00, precio: 39.00, stock: 2, stockMin: 20, unidad: 'kg' },
      { id: 'P023', sku: 'ABA-005', nombre: 'Café molido 500 g', categoria: 'Abarrotes', costo: 68.00, precio: 105.00, stock: 33, stockMin: 12, unidad: 'pza' },
      { id: 'P024', sku: 'TOR-001', nombre: 'Tornillo 8 x 1 1/2" (bolsa 100 pzas)', categoria: 'Tornillería', costo: 42.00, precio: 75.00, stock: 45, stockMin: 15, unidad: 'bolsa' },
      { id: 'P025', sku: 'TOR-002', nombre: 'Taquete 1/4" (bolsa 100 pzas)', categoria: 'Tornillería', costo: 35.00, precio: 62.00, stock: 51, stockMin: 15, unidad: 'bolsa' }
    ];
    /* Proveedor habitual por categoría (para el pedido sugerido de Compras). */
    var proveedorPorCategoria = {
      'Herramientas': 'PR002', 'Tornillería': 'PR002', 'Plomería': 'PR006',
      'Eléctrico': 'PR005', 'Pinturas': 'PR004', 'Abarrotes': 'PR003'
    };
    lista.forEach(function (p) {
      p.proveedorId = proveedorPorCategoria[p.categoria] || 'PR001';
    });
    return lista;
  }

  function semillaClientes() {
    /* saldo: caché derivada de las cuentas por cobrar abiertas
       (ver saldoCliente); nunca es la fuente de verdad.
       creditoIlimitado: solo true con autorización explícita;
       límite 0 = sin crédito autorizado (ver validarVenta). */
    return [
      { id: 'C001', nombre: 'María Elena Torres', tipo: 'Público general', telefono: '33 1234 5678', email: 'marielena.torres@gmail.com', rfc: '', saldo: 0, limiteCredito: 0, creditoIlimitado: false },
      { id: 'C002', nombre: 'Constructora El Roble S.A. de C.V.', tipo: 'Empresa', telefono: '33 2233 4455', email: 'compras@elroble.com.mx', rfc: 'CRO120315AB1', saldo: 7502.00, limiteCredito: 20000, creditoIlimitado: false },
      { id: 'C003', nombre: 'Jorge Ramírez Solís', tipo: 'Mostrador', telefono: '33 9876 5432', email: '', rfc: '', saldo: 0, limiteCredito: 0, creditoIlimitado: false },
      { id: 'C004', nombre: 'Abarrotes La Esquina', tipo: 'Negocio', telefono: '33 5566 7788', email: 'laesquina.abarrotes@hotmail.com', rfc: 'AES090812CD2', saldo: 1250.00, limiteCredito: 5000, creditoIlimitado: false },
      { id: 'C005', nombre: 'Plomería y Más de Guadalajara', tipo: 'Empresa', telefono: '33 6677 8899', email: 'ventas@plomeriaymas.mx', rfc: 'PYM150420EF3', saldo: 2034.00, limiteCredito: 15000, creditoIlimitado: false },
      { id: 'C006', nombre: 'Ana Lucía Fernández', tipo: 'Público general', telefono: '33 1122 3344', email: 'analu.fernandez@gmail.com', rfc: '', saldo: 0, limiteCredito: 0, creditoIlimitado: false },
      { id: 'C007', nombre: 'Taller Mecánico Hermanos Vega', tipo: 'Negocio', telefono: '33 7788 9900', email: 'tallervega@gmail.com', rfc: 'THV081105GH4', saldo: 815.00, limiteCredito: 3000, creditoIlimitado: false },
      { id: 'C008', nombre: 'Hotelito San José', tipo: 'Empresa', telefono: '33 3344 5566', email: 'mantenimiento@hotelitosanjose.com', rfc: 'HSJ100218IJ5', saldo: 0, limiteCredito: 10000, creditoIlimitado: false }
    ];
  }

  function semillaProveedores() {
    return [
      { id: 'PR001', nombre: 'Ferretera Nacional del Pacífico S.A.', contacto: 'Lic. Raúl Mendoza', telefono: '33 3600 1122', email: 'ventas@ferreteranacional.com.mx', diasCredito: 30 },
      { id: 'PR002', nombre: 'Distribuidora Truper Occidente', contacto: 'Ing. Carla Soto', telefono: '33 3601 2233', email: 'pedidos@truper-occidente.com.mx', diasCredito: 15 },
      { id: 'PR003', nombre: 'Grupo Abarrotero La Palma', contacto: 'Sr. Felipe Durán', telefono: '33 3602 3344', email: 'ventas@lapalma.com.mx', diasCredito: 7 },
      { id: 'PR004', nombre: 'Pinturas y Recubrimientos del Bajío', contacto: 'Arq. Diana León', telefono: '33 3603 4455', email: 'comercial@pinturasbajio.com.mx', diasCredito: 30 },
      { id: 'PR005', nombre: 'Eléctrica del Centro S.A. de C.V.', contacto: 'Ing. Mario Fuentes', telefono: '33 3604 5566', email: 'ventas@electricadelcentro.com.mx', diasCredito: 15 },
      { id: 'PR006', nombre: 'Tuberías y Conexiones de Jalisco', contacto: 'Sr. Óscar Nava', telefono: '33 3605 6677', email: 'pedidos@tubosjalisco.com.mx', diasCredito: 21 }
    ];
  }

  /* Ventas de ejemplo: 12 ventas en los últimos 7 días.
     Cada venta: id, fecha (ISO), clienteId, items [{productoId, cantidad, precio, costo}],
     pago ('efectivo' | 'tarjeta' | 'transferencia' | 'credito'), facturada (bool). */
  function semillaVentas() {
    function v(id, diasAtras, clienteId, items, pago, facturada) {
      return { id: id, fecha: haceDiasISO(diasAtras), clienteId: clienteId, items: items, pago: pago, facturada: facturada };
    }
    function it(productoId, cantidad, precio, costo) {
      return { productoId: productoId, cantidad: cantidad, precio: precio, costo: costo };
    }
    return [
      v('V001', 0, 'C001', [it('P001', 1, 229, 145), it('P002', 2, 65, 38), it('P006', 1, 89, 52)], 'efectivo', false),
      v('V002', 0, 'C003', [it('P012', 10, 45, 22), it('P013', 4, 85, 48)], 'tarjeta', false),
      v('V003', 0, 'C002', [it('P007', 20, 115, 68), it('P009', 100, 9, 4.5), it('P008', 6, 159, 95)], 'credito', true),
      v('V004', 1, 'C005', [it('P010', 2, 699, 420), it('P008', 4, 159, 95)], 'transferencia', true),
      v('V005', 1, 'C001', [it('P015', 1, 1049, 640), it('P017', 3, 55, 28)], 'efectivo', false),
      v('V006', 2, 'C004', [it('P019', 20, 36, 24.5), it('P020', 12, 54, 38), it('P021', 15, 29, 19)], 'efectivo', false),
      v('V007', 2, 'C006', [it('P004', 1, 1450, 890), it('P006', 1, 89, 52)], 'tarjeta', false),
      v('V008', 3, 'C007', [it('P024', 5, 75, 42), it('P025', 5, 62, 35), it('P003', 2, 65, 38)], 'credito', false),
      v('V009', 4, 'C008', [it('P015', 2, 1049, 640), it('P016', 3, 319, 185), it('P018', 4, 129, 75)], 'transferencia', true),
      v('V010', 5, 'C003', [it('P001', 2, 229, 145), it('P012', 6, 45, 22)], 'efectivo', false),
      v('V011', 6, 'C002', [it('P011', 2, 1249, 780), it('P013', 10, 85, 48)], 'credito', true),
      v('V012', 6, 'C001', [it('P023', 4, 105, 68), it('P019', 10, 36, 24.5)], 'efectivo', false)
    ];
  }

  /* Órdenes de compra de ejemplo (M4).
     Cada orden: id, proveedorId, fecha, fechaEsperada, estatus
     ('borrador' | 'enviada' | 'parcial' | 'recibida' | 'cancelada'),
     items [{productoId, cantidad, costo, recibido}], total (costo). */
  function semillaOrdenesCompra() {
    return [
      { id: 'OC001', proveedorId: 'PR002', fecha: haceDiasISO(1), fechaEsperada: haceDiasISO(-3), estatus: 'enviada',
        items: [
          { productoId: 'P001', cantidad: 10, costo: 145.00, recibido: 0 },
          { productoId: 'P002', cantidad: 20, costo: 38.00, recibido: 0 }
        ],
        total: 2210.00 },
      { id: 'OC002', proveedorId: 'PR003', fecha: haceDiasISO(5), fechaEsperada: haceDiasISO(-2), estatus: 'borrador',
        items: [
          { productoId: 'P019', cantidad: 50, costo: 24.50, recibido: 0 },
          { productoId: 'P020', cantidad: 24, costo: 38.00, recibido: 0 }
        ],
        total: 2137.00 },
      { id: 'OC003', proveedorId: 'PR005', fecha: haceDiasISO(6), fechaEsperada: haceDiasISO(6), estatus: 'recibida',
        items: [
          { productoId: 'P012', cantidad: 50, costo: 22.00, recibido: 50 },
          { productoId: 'P013', cantidad: 20, costo: 48.00, recibido: 20 }
        ],
        total: 2060.00 },
      { id: 'OC004', proveedorId: 'PR006', fecha: haceDiasISO(4), fechaEsperada: haceDiasISO(-1), estatus: 'parcial',
        items: [
          { productoId: 'P007', cantidad: 40, costo: 68.00, recibido: 20 },
          { productoId: 'P009', cantidad: 200, costo: 4.50, recibido: 0 }
        ],
        total: 3620.00 }
    ];
  }

  function semillaMovimientosCaja() {
    return [
      { id: 'M001', fecha: haceDiasISO(0), tipo: 'ingreso', concepto: 'Ventas del día (efectivo)', monto: 2847.00, categoria: 'Ventas' },
      { id: 'M002', fecha: haceDiasISO(0), tipo: 'egreso', concepto: 'Pago a Distribuidora Truper Occidente', monto: 1250.00, categoria: 'Proveedores' },
      { id: 'M003', fecha: haceDiasISO(1), tipo: 'ingreso', concepto: 'Ventas del día (efectivo)', monto: 3120.50, categoria: 'Ventas' },
      { id: 'M004', fecha: haceDiasISO(1), tipo: 'egreso', concepto: 'Renta del local', monto: 6500.00, categoria: 'Renta' },
      { id: 'M005', fecha: haceDiasISO(2), tipo: 'ingreso', concepto: 'Cobro a Abarrotes La Esquina', monto: 1250.00, categoria: 'Cobranza' },
      { id: 'M006', fecha: haceDiasISO(3), tipo: 'egreso', concepto: 'Luz (CFE)', monto: 890.00, categoria: 'Servicios' },
      { id: 'M007', fecha: haceDiasISO(4), tipo: 'ingreso', concepto: 'Ventas del día (efectivo)', monto: 1980.00, categoria: 'Ventas' },
      { id: 'M008', fecha: haceDiasISO(5), tipo: 'egreso', concepto: 'Compra de material de limpieza', monto: 320.00, categoria: 'Operación' }
    ];
  }

  function semillaCuentas() {
    /* vencimiento pasado = haceDiasISO(n) con n positivo;
       vencimiento futuro = haceDiasISO(-n). */
    return [
      { id: 'CX001', tipo: 'cobrar', clienteId: 'C002', concepto: 'Venta V003 — material PVC', fecha: haceDiasISO(0), vencimiento: haceDiasISO(2), monto: 4154.00, pagado: 0, estatus: 'vencida' },
      { id: 'CX002', tipo: 'cobrar', clienteId: 'C005', concepto: 'Venta a crédito — mezcladoras', fecha: haceDiasISO(1), vencimiento: haceDiasISO(-14), monto: 2034.00, pagado: 0, estatus: 'pendiente' },
      { id: 'CX003', tipo: 'cobrar', clienteId: 'C007', concepto: 'Venta V008 — tornillería', fecha: haceDiasISO(3), vencimiento: haceDiasISO(1), monto: 815.00, pagado: 0, estatus: 'vencida' },
      { id: 'CX004', tipo: 'cobrar', clienteId: 'C004', concepto: 'Venta a crédito — abarrotes', fecha: haceDiasISO(2), vencimiento: haceDiasISO(-5), monto: 1250.00, pagado: 0, estatus: 'pendiente' },
      { id: 'CX005', tipo: 'pagar', proveedorId: 'PR002', concepto: 'Factura 8841 — herramienta', fecha: haceDiasISO(0), vencimiento: haceDiasISO(-15), monto: 1250.00, pagado: 0, estatus: 'pendiente' },
      { id: 'CX006', tipo: 'pagar', proveedorId: 'PR003', concepto: 'Factura 5520 — abarrotes', fecha: haceDiasISO(2), vencimiento: haceDiasISO(1), monto: 2340.00, pagado: 0, estatus: 'vencida' },
      /* Cuenta por cobrar de la venta a crédito V011 (antes faltaba: la venta
         estaba a crédito pero no tenía cuenta que la respaldara). 2×1,249 + 10×85 = 3,348. */
      { id: 'CX007', tipo: 'cobrar', clienteId: 'C002', concepto: 'Venta V011 — cable y llave de paso', fecha: haceDiasISO(6), vencimiento: haceDiasISO(-9), monto: 3348.00, pagado: 0, estatus: 'pendiente' }
    ];
  }

  function semillaConfig() {
    return {
      nombreNegocio: 'Ferretería y Abarrotes "El Tornillo de Oro"',
      rfc: 'TDO150318ABC',
      regimenFiscal: '612 — Personas Físicas con Actividades Empresariales y Profesionales',
      direccion: 'Av. Patria 1234, Zapopan, Jalisco, C.P. 45110',
      telefono: '33 3600 9988',
      email: 'ventas@eltornillodeoro.com.mx',
      iva: 0.16,
      moneda: 'MXN'
    };
  }

  function semilla() {
    return {
      productos: semillaProductos(),
      clientes: semillaClientes(),
      proveedores: semillaProveedores(),
      ordenesCompra: semillaOrdenesCompra(),
      abonos: [],
      ventas: semillaVentas(),
      movimientosCaja: semillaMovimientosCaja(),
      cuentas: semillaCuentas(),
      config: semillaConfig(),
      /* RC3: registro de operaciones financieras aplicadas
         (id único por operación, para no duplicar un reintento).
         Se conserva solo en el documento único; los documentos
         viejos lo reciben vacío al cargar (cargarTodo completa
         los grupos que falten desde la semilla). */
      operacionesAplicadas: []
    };
  }

  /* ---------- Persistencia ---------- */
  function clave(nombre) { return PREFIX + nombre; }

  function redondear(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  /* Guarda una sola clave y verifica leyendo de vuelta que lo
     guardado sea exactamente lo escrito. Uso interno (migración);
     las mutaciones de la app van por guardarTodo()/transaccion(). */
  function guardar(nombre, datos) {
    try {
      var raw = JSON.stringify(datos);
      localStorage.setItem(clave(nombre), raw);
      if (localStorage.getItem(clave(nombre)) !== raw) {
        console.error('TotalPyME: verificación falló al guardar ' + nombre);
        return false;
      }
      return true;
    } catch (e) {
      console.error('TotalPyME: no se pudo guardar ' + nombre, e);
      return false;
    }
  }

  function cargar(nombre, valorPorDefecto) {
    try {
      var raw = localStorage.getItem(clave(nombre));
      if (raw === null || raw === undefined) return valorPorDefecto;
      return JSON.parse(raw);
    } catch (e) {
      console.error('TotalPyME: no se pudo cargar ' + nombre, e);
      return valorPorDefecto;
    }
  }

  /* ---------- Persistencia atómica: UN solo documento (RC2) ----------
     ERP-008 / COM-002 / CLI-003 tenían la misma causa: guardarTodo()
     escribía 9 claves por separado y la "reversión compensatoria"
     tampoco era atómica — ante un fallo persistente quedaba estado
     parcial y transaccion() afirmaba falsamente que "ningún dato
     fue modificado".
     Ahora toda la base vive en UNA sola clave (totalpyme_db) con el
     JSON completo. Guardar es una sola escritura:
       1) serializar el documento completo (si no se puede, no se
          escribe nada);
       2) UN solo setItem;
       3) releer y verificar que lo guardado es exactamente lo
          escrito.
     Si el setItem lanza, no se escribió nada: el documento anterior
     sigue intacto. Si la relectura no coincide, se intenta restaurar
     el documento previo; si la restauración tampoco se puede
     verificar, se reporta que el estado guardado NO se puede
     confirmar — nunca se afirma que "nada cambió" sin comprobarlo.
     guardarDocumento() devuelve {ok:true} o
     {ok:false, errores:[...], modificado: true|false|null}:
       modificado === false → el documento guardado sigue siendo el
         anterior (no cambió nada);
       modificado === null → no se pudo confirmar el estado guardado. */
  function guardarDocumento(db, opciones) {
    var opts = opciones || {};
    /* RC4: con el arranque bloqueado no se escribe NADA (salvo
       restaurar un respaldo validado con forzar, acción explícita
       del usuario): el documento guardado está en estado
       desconocido y cualquier escritura podría sobrescribir la
       base comercial real con datos de ejemplo o parciales. */
    if (arranqueBloqueado && !opts.forzar) {
      return { ok: false, estado: 'desconocido', errores: [MSG_ARRANQUE_BLOQUEADO], modificado: null };
    }
    var rawNuevo;
    try {
      rawNuevo = JSON.stringify(db);
    } catch (e) {
      return { ok: false, estado: 'rechazado', errores: ['No se pudo serializar la base de datos: ' + (e && e.message ? e.message : e)], modificado: false };
    }
    var rawPrevio = null;
    try { rawPrevio = localStorage.getItem(DOC_CLAVE); } catch (e) { rawPrevio = null; }
    try {
      localStorage.setItem(DOC_CLAVE, rawNuevo);
    } catch (e) {
      return { ok: false, estado: 'rechazado', errores: ['No se pudo guardar la base de datos: ' + (e && e.message ? e.message : e)], modificado: false };
    }
    var leido = null;
    try { leido = localStorage.getItem(DOC_CLAVE); } catch (e) { leido = null; }
    if (leido === rawNuevo) return { ok: true, estado: 'confirmado' };
    /* La escritura no se pudo verificar: intentar restaurar el
       documento previo y verificar la restauración. */
    var errores = ['La verificación del guardado falló: lo leído no coincide con lo guardado.'];
    var restaurado = false;
    try {
      if (rawPrevio === null || rawPrevio === undefined) localStorage.removeItem(DOC_CLAVE);
      else localStorage.setItem(DOC_CLAVE, rawPrevio);
      var releido = null;
      try { releido = localStorage.getItem(DOC_CLAVE); } catch (e2) { releido = null; }
      restaurado = (releido === rawPrevio);
    } catch (e) {
      errores.push('No se pudo restaurar el documento previo: ' + (e && e.message ? e.message : e));
    }
    if (restaurado) {
      return { ok: false, estado: 'rechazado', errores: errores, modificado: false };
    }
    /* RC3 — DESCONOCIDO: la escritura pudo haber quedado guardada
       completa y la restauración no se pudo verificar. No se sabe
       cuál de los dos estados completos quedó almacenado, así que
       no se afirma nada y se bloquean las operaciones hasta
       recuperar la lectura (ver transaccion() /
       recuperarPersistencia()). */
    persistenciaDesconocida = true;
    persistirMarcador();
    errores.push('No se pudo confirmar el estado guardado. Restaura la base desde un respaldo (Configuración → Respaldo) antes de seguir operando.');
    return { ok: false, estado: 'desconocido', errores: errores, modificado: null };
  }

  /* guardarTodo(db): misma firma que antes ({ok:true} o
     {ok:false, errores, fallidos}) para no romper a los módulos
     ni a las pruebas; por dentro es el documento único. */
  function guardarTodo(db, opciones) {
    var r = guardarDocumento(db, opciones);
    if (r.ok) return { ok: true, estado: 'confirmado' };
    return { ok: false, errores: r.errores, fallidos: ['documento'], modificado: r.modificado, estado: r.estado };
  }

  /* Copia profunda (JSON) de la base en memoria, para revertir una
     operación si el guardado falla. restaurarEnMemoria() la aplica
     en el mismo objeto db, para no romper las referencias que ya
     tienen los módulos (dbActual, TotalPyME.app.db). */
  function respaldoEnMemoria(db) {
    var copia = {};
    Object.keys(db).forEach(function (k) {
      try { copia[k] = JSON.parse(JSON.stringify(db[k])); }
      catch (e) { copia[k] = db[k]; }
    });
    return copia;
  }

  function restaurarEnMemoria(db, copia) {
    Object.keys(copia).forEach(function (k) { db[k] = copia[k]; });
    Object.keys(db).forEach(function (k) {
      if (!(k in copia)) delete db[k];
    });
    return db;
  }

  /* Ejecuta operacion() (que muta db en memoria y devuelve
     {ok:true, ...} o {ok:false, errores}) y solo confirma si el
     guardado transaccional posterior tiene éxito. Si la operación
     falla, o si guardarTodo() falla, revierte la memoria al estado
     previo y devuelve {ok:false, errores}. Úsese en TODA mutación
     que toque más de un grupo (venta, abono, recepción).
     RC3 — estados de persistencia (ver cabecera de este archivo):
       confirmado: guardado y verificado; la operación quedó.
       rechazado: no se guardó nada; el documento anterior sigue
         intacto y se puede reintentar con tranquilidad.
       desconocido: no se pudo confirmar qué quedó guardado; la
         operación NO se repite a ciegas y las operaciones
         financieras quedan bloqueadas hasta recuperar la lectura.
     RC3 — idempotencia: cada operación lleva un id único
     (opciones.idOperacion, o generado aquí). El id se registra en
     db.operacionesAplicadas ANTES de guardar, en la misma
     escritura única que los efectos de la operación: si un
     reintento llega con el mismo id, se detecta como ya aplicada
     y NO se vuelve a aplicar. Los módulos pasan su propio id
     (para poder estamparlo también en la venta, la cuenta o el
     abono que crean) y lo reciben de vuelta en idOperacion.
     RC4 — opciones.contexto ("recepcion:OC001", "abono:CX001",
     "venta") identifica la operación pendiente: si el guardado
     queda DESCONOCIDO, la entrada se persiste en el marcador y el
     reintento la conserva (consultarPendiente) hasta confirmar o
     rechazar definitivamente.
     RC5 — intención previa verificable (write-ahead): cuando la
     operación lleva id explícito (venta, recepción, abono), su
     intención se guarda y se verifica POR RELECTURA ANTES de
     ejecutar nada. Si la intención no se puede guardar, la
     operación NO se ejecuta (nada cambia, error honesto). Así la
     recuperación ya no depende de escribir DESPUÉS del fallo: la
     intención ya existe desde antes y al recargar se resuelve
     contra el documento guardado. La intención se olvida cuando la
     operación queda confirmada o rechazada definitivamente; si
     queda DESCONOCIDO, se conserva para la recuperación. */
  function transaccion(db, operacion, opciones) {
    var opts = opciones || {};
    if (persistenciaDesconocida || arranqueBloqueado) {
      return { ok: false, estado: 'desconocido', bloqueado: true, errores: [MSG_BLOQUEADO] };
    }
    var idOp = opts.idOperacion || generarIdOperacion();
    var tipoOp = opts.tipo || 'operacion';
    if (!Array.isArray(db.operacionesAplicadas)) db.operacionesAplicadas = [];
    var yaAplicada = db.operacionesAplicadas.some(function (e) { return e && e.id === idOp; });
    if (yaAplicada) {
      /* La operación ya quedó aplicada definitivamente: la entrada
         pendiente (si la había) queda resuelta y se olvida. */
      olvidarPendiente(idOp);
      return {
        ok: false, estado: 'confirmado', yaAplicada: true, idOperacion: idOp,
        errores: ['Esta operación ya fue aplicada y quedó registrada (' + idOp + '). No se repite para no duplicarla.']
      };
    }
    /* RC5 — intención previa verificable (criterio 2): solo para
       operaciones financieras con id explícito. La intención se
       guarda y se verifica ANTES de tocar ningún dato; si no se
       puede guardar, la operación NO se ejecuta: nada cambia y el
       error lo dice con honestidad. */
    if (opts.idOperacion) {
      var intencionOk = persistirIntencion({
        id: idOp, tipo: tipoOp, contexto: opts.contexto || null,
        parametros: opts.parametros || null, fecha: hoyISO()
      });
      if (!intencionOk) {
        return {
          ok: false, estado: 'rechazado', idOperacion: idOp,
          errores: ['No se pudo guardar la intención de la operación (el almacenamiento no acepta la escritura). La operación no se ejecutó. Ningún dato fue modificado.']
        };
      }
    }
    var respaldo = respaldoEnMemoria(db);
    var resultado;
    try {
      resultado = operacion();
    } catch (e) {
      limpiarIntencion();
      restaurarEnMemoria(db, respaldo);
      return { ok: false, estado: 'rechazado', idOperacion: idOp, errores: ['Operación cancelada por error interno: ' + (e && e.message ? e.message : e)] };
    }
    if (!resultado || resultado.ok === false) {
      limpiarIntencion();
      restaurarEnMemoria(db, respaldo);
      var rechazada = (resultado && typeof resultado === 'object') ? resultado : { ok: false, errores: ['Operación rechazada.'] };
      rechazada.estado = 'rechazado';
      rechazada.idOperacion = idOp;
      return rechazada;
    }
    /* Registrar la operación en el mismo documento, junto con sus
       efectos y en la misma escritura única. */
    db.operacionesAplicadas.push({ id: idOp, tipo: tipoOp, fecha: hoyISO() });
    if (db.operacionesAplicadas.length > MAX_OPERACIONES_REGISTRADAS) {
      db.operacionesAplicadas.splice(0, db.operacionesAplicadas.length - MAX_OPERACIONES_REGISTRADAS);
    }
    var guardado = guardarTodo(db);
    if (!guardado.ok) {
      restaurarEnMemoria(db, respaldo);
      if (guardado.modificado === null) {
        /* DESCONOCIDO: la escritura pudo haber quedado guardada
           completa (con el id de la operación en el registro) y la
           restauración no se pudo verificar. No se afirma que
           "ningún dato fue modificado": se advierte, se anota la
           operación como pendiente de confirmar y las operaciones
           quedan bloqueadas hasta recuperar la lectura. RC4: la
           entrada lleva el contexto de la operación (si lo hay) y
           se persiste en el marcador, para que el reintento la
           conserve incluso después de recargar la página. */
        var entradaExistente = null;
        operacionesPendientes.forEach(function (e) { if (e.contexto === (opts.contexto || null)) entradaExistente = e; });
        if (entradaExistente) {
          entradaExistente.id = idOp;
          entradaExistente.tipo = tipoOp;
          entradaExistente.estado = 'pendiente';
          entradaExistente.fecha = hoyISO();
        } else {
          operacionesPendientes.push({ id: idOp, tipo: tipoOp, contexto: opts.contexto || null, estado: 'pendiente', fecha: hoyISO() });
        }
        persistirMarcador();
        return {
          ok: false, estado: 'desconocido', idOperacion: idOp,
          errores: [MSG_DESCONOCIDO].concat(guardado.errores),
          guardado: guardado
        };
      }
      /* RECHAZADO: guardarDocumento() comprobó que nada cambió
         (el setItem lanzó y no se escribió nada, o la restauración
         del documento previo se verificó). La operación no quedó
         aplicada: la intención se olvida y se puede reintentar. */
      limpiarIntencion();
      var errores = ['No se pudo guardar los cambios.', 'Ningún dato fue modificado.'];
      return {
        ok: false, estado: 'rechazado', idOperacion: idOp,
        errores: errores.concat(guardado.errores),
        guardado: guardado
      };
    }
    resultado.estado = 'confirmado';
    resultado.idOperacion = idOp;
    /* RC4: la operación quedó aplicada definitivamente: si había
       una entrada pendiente con este id, queda resuelta y se
       olvida (el formulario ya se puede reiniciar).
       RC5: la intención también se olvida: quedó aplicada y
       registrada en el documento. */
    limpiarIntencion();
    olvidarPendiente(idOp);
    return resultado;
  }

  /* Estado actual de la persistencia (RC3): 'confirmado' (todo
     verificado; se puede operar) o 'desconocido' (el último
     guardado no se pudo confirmar; operaciones bloqueadas).
     pendientes: operaciones con resultado desconocido, por
     confirmar con recuperarPersistencia(). */
  function estadoPersistencia() {
    return {
      estado: (persistenciaDesconocida || arranqueBloqueado) ? 'desconocido' : 'confirmado',
      arranqueBloqueado: arranqueBloqueado,
      pendientes: operacionesPendientes.filter(function (e) { return e.estado === 'pendiente'; }).map(function (e) {
        return { id: e.id, tipo: e.tipo, contexto: e.contexto || null, estado: e.estado, fecha: e.fecha };
      })
    };
  }

  function ultimaReconciliacionReporte() {
    return ultimaReconciliacion;
  }

  /* Recupera la lectura del documento guardado tras un estado
     DESCONOCIDO y reconcilia la memoria con él: el documento
     guardado es la única fuente de verdad. Devuelve
     {ok:true, estado:'confirmado', aplicadas:[{id, tipo,
     aplicada}]} donde aplicada indica si cada operación pendiente
     quedó registrada (sí quedó aplicada: no se repite) o no (no
     quedó aplicada: se puede reintentar con tranquilidad).
     Si la lectura sigue fallando, devuelve {ok:false,
     estado:'desconocido'} y las operaciones siguen bloqueadas.
     No guarda nada: solo lee y adopta el documento guardado. */
  function recuperarPersistencia(db) {
    if (!persistenciaDesconocida && !arranqueBloqueado) {
      return { ok: true, estado: 'confirmado', aplicadas: [], mensaje: 'El estado guardado está confirmado; no hay operaciones pendientes de verificar.' };
    }
    var doc = leerDocumento();
    if (doc === undefined) {
      return { ok: false, estado: 'desconocido', errores: ['Todavía no se puede leer la base guardada. No repitas la operación: recarga la página o restaura la base desde un respaldo (Configuración → Respaldo).'] };
    }
    if (doc === null) {
      return { ok: false, estado: 'desconocido', errores: ['No hay base guardada que leer. Restaura la base desde un respaldo (Configuración → Respaldo) antes de seguir operando.'] };
    }
    /* RC5 — validación estructural ANTES de cualquier reparación:
       un documento incompleto no se completa con la semilla ni se
       sobrescribe; se conserva intacto y la recuperación queda
       bloqueada hasta restaurar un respaldo validado. */
    var est = validarEstructuraDoc(doc);
    if (!est.valido) {
      return { ok: false, estado: 'desconocido', errores: [mensajeDocEstructuralmenteInvalido(est)] };
    }
    if (!Array.isArray(doc.operacionesAplicadas)) doc.operacionesAplicadas = [];
    /* RC5 — la intención guardada antes del fallo es el registro
       durable de la operación pendiente (el marcador pudo no
       haberse podido escribir): se incorpora antes de resolver. */
    var intencionPrevia = leerIntencion();
    incorporarIntencionPendiente();
    var resueltas = resolverPendientesContraDoc(doc);
    restaurarEnMemoria(db, doc);
    persistenciaDesconocida = false;
    arranqueBloqueado = false;
    var marcadorOk = persistirMarcador();
    /* RC5 — si la intención ya quedó aplicada y el marcador con la
       resolución quedó guardado, la intención ya no hace falta; si
       el marcador no se pudo guardar, la intención se conserva para
       la próxima recarga. Si no quedó aplicada, la intención se
       conserva para que el reintento reutilice su id. */
    if (intencionPrevia) {
      var resIntencion = null;
      resueltas.forEach(function (r) { if (r.id === intencionPrevia.id) resIntencion = r; });
      if (resIntencion && resIntencion.aplicada && marcadorOk) limpiarIntencion();
    }
    ultimaReconciliacion = { fecha: new Date().toISOString(), aplicadas: resueltas };
    var rep = repararDatos(db);
    var val = validarDatos(db);
    ultimoReporte = { errores: val.errores, advertencias: val.advertencias, reparaciones: rep.reparaciones };
    return { ok: true, estado: 'confirmado', aplicadas: resueltas, reparaciones: rep.reparaciones };
  }

  /* ---------- Saldo de cliente: única fuente de verdad (frente P0 #4) ----------
     El saldo de un cliente ES la suma de sus cuentas por cobrar
     abiertas (monto − pagado). El campo cliente.saldo es solo una
     caché derivada que se resincroniza tras cada venta fiada, abono
     o reparación; ningún cálculo ni validación debe leerlo. */
  function saldoCliente(db, clienteId) {
    return redondear((db.cuentas || []).filter(function (c) {
      return c.tipo === 'cobrar' && c.clienteId === clienteId && c.estatus !== 'pagada';
    }).reduce(function (a, c) { return a + ((c.monto || 0) - (c.pagado || 0)); }, 0));
  }

  /* Resincroniza la caché derivada cliente.saldo con saldoCliente().
     Devuelve cuántas fichas se corrigieron. */
  function resincronizarSaldos(db) {
    var corregidas = 0;
    (db.clientes || []).forEach(function (c) {
      var real = saldoCliente(db, c.id);
      if (Math.abs((c.saldo || 0) - real) > 0.005) { c.saldo = real; corregidas++; }
    });
    return corregidas;
  }

  /* ---------- Validación y reparación (frente P0 #8) ---------- */
  /* validarDatos(db): solo informa, no muta. Devuelve
     {errores:[...], advertencias:[...]}. Un error es una
     inconsistencia que rompe la contabilidad; una advertencia es
     un dato sospechoso que no se puede corregir sin inventar datos
     (por ejemplo, una venta a crédito sin su cuenta por cobrar). */
  function validarDatos(db) {
    var errores = [];
    var advertencias = [];
    var productos = db.productos || [];
    var clientes = db.clientes || [];
    var cuentas = db.cuentas || [];
    var ventas = db.ventas || [];
    var ordenes = db.ordenesCompra || [];
    var abonos = db.abonos || [];

    var idsProducto = {};
    var skus = {};
    productos.forEach(function (p) {
      if (idsProducto[p.id]) errores.push('Producto duplicado: id ' + p.id + '.');
      idsProducto[p.id] = true;
      if (p.sku && skus[p.sku]) errores.push('SKU duplicado: ' + p.sku + '.');
      if (p.sku) skus[p.sku] = true;
      if (!(p.stock >= 0)) errores.push('Producto ' + p.id + ' (' + (p.nombre || '') + '): stock negativo (' + p.stock + ').');
      if (!(p.stockMin >= 0)) errores.push('Producto ' + p.id + ': stock mínimo negativo (' + p.stockMin + ').');
      if (!(p.costo >= 0)) errores.push('Producto ' + p.id + ': costo negativo.');
      if (!(p.precio > 0)) errores.push('Producto ' + p.id + ': precio no mayor a $0.');
      if (typeof p.precio !== 'number' || !isFinite(p.precio) || p.precio > MAX_MONTO) errores.push('Producto ' + p.id + ': precio fuera de rango.');
      if (typeof p.costo !== 'number' || !isFinite(p.costo) || p.costo > MAX_MONTO) errores.push('Producto ' + p.id + ': costo fuera de rango.');
      if (typeof p.stock !== 'number' || !isFinite(p.stock) || p.stock > MAX_CANTIDAD) errores.push('Producto ' + p.id + ': stock fuera de rango.');
      if (typeof p.stockMin !== 'number' || !isFinite(p.stockMin) || p.stockMin > MAX_CANTIDAD) errores.push('Producto ' + p.id + ': stock mínimo fuera de rango.');
    });

    var idsCliente = {};
    clientes.forEach(function (c) {
      if (idsCliente[c.id]) errores.push('Cliente duplicado: id ' + c.id + '.');
      idsCliente[c.id] = true;
      if (!((c.limiteCredito || 0) >= 0)) errores.push('Cliente ' + c.id + ': límite de crédito negativo.');
      if ((c.limiteCredito || 0) > MAX_MONTO) errores.push('Cliente ' + c.id + ': límite de crédito fuera de rango.');
      var real = saldoCliente(db, c.id);
      if (Math.abs((c.saldo || 0) - real) > 0.005) {
        errores.push('Cliente ' + c.id + ': saldo en ficha ($' + Number(c.saldo || 0).toFixed(2) +
          ') distinto de la suma de cuentas por cobrar ($' + real.toFixed(2) + ').');
      }
    });

    var idsCuenta = {};
    cuentas.forEach(function (c) {
      if (idsCuenta[c.id]) errores.push('Cuenta duplicada: id ' + c.id + '.');
      idsCuenta[c.id] = true;
      if (!((c.monto || 0) >= 0) || !((c.pagado || 0) >= 0) || (c.pagado || 0) > (c.monto || 0) + 0.005) {
        errores.push('Cuenta ' + c.id + ': montos incoherentes (monto $' + (c.monto || 0) + ', pagado $' + (c.pagado || 0) + ').');
      }
      if ((c.monto || 0) > MAX_MONTO || (c.pagado || 0) > MAX_MONTO) errores.push('Cuenta ' + c.id + ': monto fuera de rango.');
      if (c.tipo === 'cobrar' && !idsCliente[c.clienteId]) {
        errores.push('Cuenta ' + c.id + ': cliente huérfano ' + c.clienteId + ' (no existe).');
      }
      if (c.tipo === 'pagar' && !(db.proveedores || []).some(function (p) { return p.id === c.proveedorId; })) {
        errores.push('Cuenta ' + c.id + ': proveedor huérfano ' + c.proveedorId + ' (no existe).');
      }
      if (c.tipo !== 'cobrar' && c.tipo !== 'pagar') errores.push('Cuenta ' + c.id + ': tipo no válido.');
      if ((c.pagado || 0) >= (c.monto || 0) - 0.005 && (c.monto || 0) > 0 && c.estatus !== 'pagada') {
        errores.push('Cuenta ' + c.id + ': totalmente pagada pero su estatus es "' + c.estatus + '".');
      }
    });

    var idsVenta = {};
    ventas.forEach(function (v) {
      if (idsVenta[v.id]) errores.push('Venta duplicada: id ' + v.id + '.');
      idsVenta[v.id] = true;
      if (v.clienteId && !idsCliente[v.clienteId]) {
        errores.push('Venta ' + v.id + ': cliente huérfano ' + v.clienteId + ' (no existe).');
      }
      (Array.isArray(v.items) ? v.items : []).forEach(function (it) {
        if (!idsProducto[it.productoId]) errores.push('Venta ' + v.id + ': producto huérfano ' + it.productoId + ' (no existe).');
        if (!(it.cantidad > 0)) errores.push('Venta ' + v.id + ': cantidad no válida en ' + it.productoId + '.');
        if ((it.cantidad || 0) > MAX_CANTIDAD) errores.push('Venta ' + v.id + ': cantidad fuera de rango en ' + it.productoId + '.');
        if ((it.precio || 0) > MAX_MONTO || !isFinite(Number(it.precio))) errores.push('Venta ' + v.id + ': precio fuera de rango en ' + it.productoId + '.');
      });
      if (v.total != null) {
        var bruto = (Array.isArray(v.items) ? v.items : []).reduce(function (a, it) { return a + it.precio * it.cantidad; }, 0);
        var desc = (Array.isArray(v.items) ? v.items : []).reduce(function (a, it) {
          return a + it.precio * it.cantidad * ((it.descuento || 0) / 100);
        }, 0);
        var netoEsperado = redondear(bruto - desc - (v.descuentoTicket || 0));
        if (Math.abs(v.total - netoEsperado) > 0.01 && v.descuento == null) {
          /* Ventas viejas sin desglose: el total debe ser el bruto
             (o bruto menos descuentos por línea si los llevan). */
          if (Math.abs(v.total - redondear(bruto - desc)) > 0.01) {
            errores.push('Venta ' + v.id + ': total ($' + v.total.toFixed(2) + ') no coincide con sus líneas ($' + redondear(bruto - desc).toFixed(2) + ').');
          }
        } else if (Math.abs(v.total - netoEsperado) > 0.01) {
          errores.push('Venta ' + v.id + ': total ($' + v.total.toFixed(2) + ') no coincide con bruto − descuentos ($' + netoEsperado.toFixed(2) + ').');
        }
      }
      if ((v.pago === 'fiado' || v.pago === 'credito') &&
        !cuentas.some(function (c) { return c.tipo === 'cobrar' && c.clienteId === v.clienteId && Math.abs(c.monto - (v.total != null ? v.total : 0)) < 0.01; })) {
        advertencias.push('Venta ' + v.id + ': venta a crédito sin cuenta por cobrar que la respalde (no se crea una cuenta automáticamente).');
      }
    });

    ordenes.forEach(function (o) {
      (Array.isArray(o.items) ? o.items : []).forEach(function (it) {
        if (!idsProducto[it.productoId]) errores.push('Orden ' + o.id + ': producto huérfano ' + it.productoId + '.');
        if ((it.recibido || 0) > (it.cantidad || 0)) errores.push('Orden ' + o.id + ': recibido mayor que lo pedido en ' + it.productoId + '.');
        if (!((it.cantidad || 0) > 0)) errores.push('Orden ' + o.id + ': cantidad no válida en ' + it.productoId + '.');
        if ((it.cantidad || 0) > MAX_CANTIDAD || (it.costo || 0) > MAX_MONTO) errores.push('Orden ' + o.id + ': cantidad o costo fuera de rango en ' + it.productoId + '.');
      });
      var totalEsperado = redondear((Array.isArray(o.items) ? o.items : []).reduce(function (a, it) { return a + (it.cantidad || 0) * (it.costo || 0); }, 0));
      if (o.total != null && Math.abs(o.total - totalEsperado) > 0.01) {
        errores.push('Orden ' + o.id + ': total ($' + o.total.toFixed(2) + ') distinto de la suma de sus líneas ($' + totalEsperado.toFixed(2) + ').');
      }
    });

    abonos.forEach(function (a) {
      if (!idsCuenta[a.cuentaId]) errores.push('Abono ' + a.id + ': cuenta huérfana ' + a.cuentaId + '.');
      if (!idsCliente[a.clienteId]) errores.push('Abono ' + a.id + ': cliente huérfano ' + a.clienteId + '.');
      if (!((a.monto || 0) > 0)) errores.push('Abono ' + a.id + ': monto no mayor a $0.');
      if ((a.monto || 0) > MAX_MONTO) errores.push('Abono ' + a.id + ': monto fuera de rango.');
    });

    (db.movimientosCaja || []).forEach(function (m) {
      if (!((m.monto || 0) >= 0)) errores.push('Movimiento ' + m.id + ': monto negativo.');
      if ((m.monto || 0) > MAX_MONTO) errores.push('Movimiento ' + m.id + ': monto fuera de rango.');
    });

    return { errores: errores, advertencias: advertencias };
  }

  /* SEGURIDAD: normaliza un valor numérico manipulado (por
     localStorage o por un respaldo importado): lo que no es un
     número finito se vuelve 0 y lo que excede el tope se acota al
     tope. Devuelve {valor, corregido} para dejar constancia. */
  function numSeguro(v, tope) {
    var n = Number(v);
    if (!isFinite(n)) return { valor: 0, corregido: true };
    if (n > tope) return { valor: tope, corregido: true };
    return { valor: n, corregido: false };
  }

  /* repararDatos(db): corrige en memoria lo que se puede corregir
     sin perder datos y devuelve {reparaciones:[...]}. No borra
     registros huérfanos ni inventa cuentas: esos casos quedan como
     errores/advertencias de validarDatos(). Es idempotente. */
  function repararDatos(db) {
    var reparaciones = [];
    /* SEGURIDAD: un grupo que no es un arreglo (documento
       manipulado o migración de una versión muy vieja) no puede
       recorrerse: se descarta su contenido con constancia, en vez
       de romper la carga. */
    ['productos', 'clientes', 'proveedores', 'ordenesCompra', 'abonos', 'ventas', 'movimientosCaja', 'cuentas'].forEach(function (k) {
      if (!Array.isArray(db[k])) {
        if (db[k] !== undefined) reparaciones.push('Grupo ' + k + ' no válido (no es una lista): se descartó su contenido.');
        db[k] = [];
      }
    });
    (db.productos || []).forEach(function (p) {
      if (!p || typeof p !== 'object') return;
      [['stock', MAX_CANTIDAD], ['stockMin', MAX_CANTIDAD], ['costo', MAX_MONTO], ['precio', MAX_MONTO]].forEach(function (par) {
        var r = numSeguro(p[par[0]], par[1]);
        if (r.corregido) { reparaciones.push('Producto ' + p.id + ': ' + par[0] + ' no válido (' + p[par[0]] + ') ajustado a ' + r.valor + '.'); p[par[0]] = r.valor; }
      });
      if (p.stock < 0) { reparaciones.push('Producto ' + p.id + ': stock negativo (' + p.stock + ') ajustado a 0.'); p.stock = 0; }
      if (p.stockMin < 0) { reparaciones.push('Producto ' + p.id + ': stock mínimo negativo ajustado a 0.'); p.stockMin = 0; }
      if (p.costo < 0) { reparaciones.push('Producto ' + p.id + ': costo negativo ajustado a 0.'); p.costo = 0; }
    });
    (db.clientes || []).forEach(function (c) {
      if (!c || typeof c !== 'object') return;
      [['limiteCredito', MAX_MONTO], ['saldo', MAX_MONTO]].forEach(function (par) {
        var r = numSeguro(c[par[0]], par[1]);
        if (r.corregido) { reparaciones.push('Cliente ' + c.id + ': ' + par[0] + ' no válido (' + c[par[0]] + ') ajustado a ' + r.valor + '.'); c[par[0]] = r.valor; }
      });
      if (c.creditoIlimitado !== true) c.creditoIlimitado = false;
      if (!((c.limiteCredito || 0) >= 0)) { reparaciones.push('Cliente ' + c.id + ': límite negativo ajustado a 0.'); c.limiteCredito = 0; }
    });
    /* SEGURIDAD: misma normalización para cuentas, ventas, órdenes,
       abonos y movimientos: un número manipulado (texto, Infinity
       o gigante) no debe llegar nunca a un cálculo ni a la
       pantalla. Las líneas de venta/orden que no son listas se
       vacían con constancia. */
    (db.cuentas || []).forEach(function (c) {
      if (!c || typeof c !== 'object') return;
      [['monto', MAX_MONTO], ['pagado', MAX_MONTO]].forEach(function (par) {
        var r = numSeguro(c[par[0]], par[1]);
        if (r.corregido) { reparaciones.push('Cuenta ' + c.id + ': ' + par[0] + ' no válido (' + c[par[0]] + ') ajustado a ' + r.valor + '.'); c[par[0]] = r.valor; }
      });
    });
    (db.ventas || []).forEach(function (v) {
      if (!v || typeof v !== 'object') return;
      if (!Array.isArray(v.items)) { reparaciones.push('Venta ' + v.id + ': líneas no válidas (no son una lista): se vaciaron.'); v.items = []; }
      v.items.forEach(function (it) {
        if (!it || typeof it !== 'object') return;
        [['cantidad', MAX_CANTIDAD], ['precio', MAX_MONTO], ['costo', MAX_MONTO]].forEach(function (par) {
          var r = numSeguro(it[par[0]], par[1]);
          if (r.corregido) { reparaciones.push('Venta ' + v.id + ': ' + par[0] + ' no válido en una línea (' + it[par[0]] + ') ajustado a ' + r.valor + '.'); it[par[0]] = r.valor; }
        });
      });
      if (v.total != null) {
        var rt = numSeguro(v.total, MAX_MONTO);
        if (rt.corregido) { reparaciones.push('Venta ' + v.id + ': total no válido (' + v.total + ') ajustado a ' + rt.valor + '.'); v.total = rt.valor; }
      }
    });
    (db.ordenesCompra || []).forEach(function (o) {
      if (!o || typeof o !== 'object') return;
      if (!Array.isArray(o.items)) { reparaciones.push('Orden ' + o.id + ': líneas no válidas (no son una lista): se vaciaron.'); o.items = []; }
      o.items.forEach(function (it) {
        if (!it || typeof it !== 'object') return;
        [['cantidad', MAX_CANTIDAD], ['costo', MAX_MONTO], ['recibido', MAX_CANTIDAD]].forEach(function (par) {
          var r = numSeguro(it[par[0]], par[1]);
          if (r.corregido) { reparaciones.push('Orden ' + o.id + ': ' + par[0] + ' no válido en una línea (' + it[par[0]] + ') ajustado a ' + r.valor + '.'); it[par[0]] = r.valor; }
        });
      });
      if (o.total != null) {
        var ro = numSeguro(o.total, MAX_MONTO);
        if (ro.corregido) { reparaciones.push('Orden ' + o.id + ': total no válido (' + o.total + ') ajustado a ' + ro.valor + '.'); o.total = ro.valor; }
      }
    });
    (db.abonos || []).forEach(function (a) {
      if (!a || typeof a !== 'object') return;
      var ra = numSeguro(a.monto, MAX_MONTO);
      if (ra.corregido) { reparaciones.push('Abono ' + a.id + ': monto no válido (' + a.monto + ') ajustado a ' + ra.valor + '.'); a.monto = ra.valor; }
    });
    (db.movimientosCaja || []).forEach(function (m) {
      if (!m || typeof m !== 'object') return;
      var rm = numSeguro(m.monto, MAX_MONTO);
      if (rm.corregido) { reparaciones.push('Movimiento ' + m.id + ': monto no válido (' + m.monto + ') ajustado a ' + rm.valor + '.'); m.monto = rm.valor; }
    });
    var corregidas = resincronizarSaldos(db);
    if (corregidas > 0) reparaciones.push(corregidas + ' ficha(s) de cliente con saldo desactualizado: saldo resincronizado con las cuentas por cobrar abiertas.');
    (db.ventas || []).forEach(function (v) {
      /* Normalizar ventas viejas sin desglose: el desglose se
         deriva de sus líneas (sin descuentos si no los llevan). */
      if (v.total == null) {
        var bruto = (v.items || []).reduce(function (a, it) { return a + it.precio * it.cantidad; }, 0);
        var descLineas = (v.items || []).reduce(function (a, it) {
          return a + it.precio * it.cantidad * ((it.descuento || 0) / 100);
        }, 0);
        v.subtotalBruto = redondear(bruto);
        v.descuento = redondear(descLineas + (v.descuentoTicket || 0));
        v.subtotal = redondear(bruto - descLineas);
        v.total = redondear(bruto - descLineas - (v.descuentoTicket || 0));
        reparaciones.push('Venta ' + v.id + ': se completó su desglose (subtotal bruto $' + v.subtotalBruto.toFixed(2) + ', total $' + v.total.toFixed(2) + ').');
      }
    });
    (db.cuentas || []).forEach(function (c) {
      if ((c.pagado || 0) >= (c.monto || 0) - 0.005 && (c.monto || 0) > 0 && c.estatus !== 'pagada') {
        reparaciones.push('Cuenta ' + c.id + ': marcada como pagada (pagado = monto).');
        c.estatus = 'pagada';
      }
    });
    return { reparaciones: reparaciones };
  }

  /* Último reporte de validación/reparación de la carga actual
     (para diagnóstico y pruebas; no se persiste). */
  var ultimoReporte = { errores: [], advertencias: [], reparaciones: [] };

  /* Lee el documento único. Devuelve el objeto, null si no hay
     documento guardado, o undefined si está corrupto o no es un
     objeto. */
  function leerDocumento() {
    var raw = null;
    try { raw = localStorage.getItem(DOC_CLAVE); } catch (e) { return undefined; }
    if (raw === null || raw === undefined) return null;
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
      return parsed;
    } catch (e) {
      console.error('TotalPyME: documento guardado corrupto', e);
      return undefined;
    }
  }

  var GRUPOS_VIEJOS = ['productos', 'clientes', 'proveedores', 'ordenesCompra', 'abonos', 'ventas', 'movimientosCaja', 'cuentas', 'config'];

  function hayClavesViejas() {
    return GRUPOS_VIEJOS.some(function (k) {
      try { return localStorage.getItem(clave(k)) !== null; } catch (e) { return false; }
    });
  }

  /* Migración de las claves viejas (totalpyme_<grupo>) al documento
     único. Idempotente: si la escritura del documento falla, las
     claves viejas se conservan y la migración se reintenta en la
     próxima carga. Solo se borran las claves viejas DESPUÉS de
     verificar el documento nuevo (una copia cruda queda en
     totalpyme_respaldo_migracion). Devuelve
     {datos, migrado:true|false, reparaciones:[...]} o null si no
     había claves viejas que migrar. */
  function migrarClavesViejas() {
    var datos = semilla();
    var leidas = 0;
    GRUPOS_VIEJOS.forEach(function (k) {
      var v = cargar(k, undefined);
      if (v !== undefined && v !== null) { datos[k] = v; leidas++; }
    });
    if (leidas === 0) return null;
    try {
      var crudo = {};
      GRUPOS_VIEJOS.forEach(function (k) {
        try { crudo[k] = localStorage.getItem(clave(k)); } catch (e) { crudo[k] = null; }
      });
      localStorage.setItem(RESPALDO_MIGRACION, JSON.stringify(crudo));
    } catch (e) { /* la copia es preventiva; si no cabe, la migración sigue */ }
    var rep = repararDatos(datos);
    var g = guardarDocumento(datos);
    if (!g.ok) {
      console.error('TotalPyME: la migración a documento único falló; se conservan las claves viejas', g.errores);
      return { datos: datos, migrado: false, reparaciones: rep.reparaciones };
    }
    GRUPOS_VIEJOS.forEach(function (k) {
      try { localStorage.removeItem(clave(k)); } catch (e) { /* se limpian en la próxima carga */ }
    });
    return { datos: datos, migrado: true, reparaciones: rep.reparaciones };
  }

  function cargarTodo() {
    var marcador = leerMarcador();
    var intencion = leerIntencion();
    var doc = leerDocumento();
    var datos;
    var mig = null;
    if (doc === undefined || ((marcador || intencion) && doc === null)) {
      /* RC4 — ARRANQUE BLOQUEADO: la base guardada no se puede leer
         (la lectura falló o el documento está corrupto) o hay un
         guardado sin confirmar y no hay documento que leer. NUNCA
         se siembra la base de ejemplo encima: eso sustituiría la
         base comercial real por datos de demostración y el primer
         guardado posterior la sobrescribiría. Se devuelve una copia
         de la semilla SOLO para que la interfaz pinte algo, pero
         ningún guardado puede escribir y ninguna operación
         financiera puede ejecutarse hasta verificar el estado
         guardado (recuperarPersistencia) o restaurar un respaldo.
         Las operaciones pendientes del marcador se restauran para
         que el reintento conserve su id.
         RC5: la intención guardada antes del fallo también se
         restaura (el marcador pudo no haberse podido escribir). */
      persistenciaDesconocida = true;
      arranqueBloqueado = true;
      operacionesPendientes = marcador ? (marcador.pendientes || []).slice() : [];
      incorporarIntencionPendiente();
      datos = semilla();
      ultimoReporte = { errores: [MSG_ARRANQUE_BLOQUEADO], advertencias: [], reparaciones: [] };
      return datos;
    }
    if (doc === null) {
      /* Sin documento: migrar claves viejas si las hay, o sembrar
         datos de ejemplo si no hay nada guardado (primera vez). */
      mig = hayClavesViejas() ? migrarClavesViejas() : null;
      datos = mig ? mig.datos : semilla();
    } else {
      datos = doc;
      /* RC5 — validación estructural ANTES de reparar: un documento
         incompleto (JSON válido pero sin los grupos principales)
         NUNCA se completa con la semilla ni se sobrescribe. Se
         conserva intacto y el arranque queda bloqueado hasta
         restaurar un respaldo validado (criterio 4). */
      var est = validarEstructuraDoc(datos);
      if (!est.valido) {
        persistenciaDesconocida = true;
        arranqueBloqueado = true;
        operacionesPendientes = marcador ? (marcador.pendientes || []).slice() : [];
        incorporarIntencionPendiente();
        ultimoReporte = { errores: [mensajeDocEstructuralmenteInvalido(est)], advertencias: [], reparaciones: [] };
        return semilla();
      }
      /* operacionesAplicadas es solo metadatos aditivos: si falta
         (documento de una versión anterior), se añade vacío. */
      if (!Array.isArray(datos.operacionesAplicadas)) datos.operacionesAplicadas = [];
    }
    if (marcador || intencion) {
      /* RC4 — reconciliación automática al arrancar: había un
         guardado sin confirmar y la lectura ya funciona; el
         documento guardado es la única fuente de verdad. Primero
         se restauran las entradas pendientes del marcador (la
         lista en memoria empieza vacía en cada carga) y luego se
         resuelven contra el documento. Las entradas resueltas se
         conservan (persistidas en el marcador) para que un
         reintento posterior no duplique la operación ya aplicada.
         RC5: la intención guardada antes del fallo se incorpora
         igual (el marcador pudo no haberse podido escribir): sin
         ella, el reintento tras recargar generaría un id nuevo y
         duplicaría la operación. */
      operacionesPendientes = (marcador ? (marcador.pendientes || []) : []).slice();
      incorporarIntencionPendiente();
      var resueltas = resolverPendientesContraDoc(datos);
      ultimaReconciliacion = { fecha: new Date().toISOString(), aplicadas: resueltas };
      persistenciaDesconocida = false;
      arranqueBloqueado = false;
      var marcadorOk = persistirMarcador();
      if (intencion) {
        var resIntencion = null;
        resueltas.forEach(function (r) { if (r.id === intencion.id) resIntencion = r; });
        if (resIntencion && resIntencion.aplicada && marcadorOk) limpiarIntencion();
      }
    }
    var rep = repararDatos(datos);
    var val = validarDatos(datos);
    ultimoReporte = { errores: val.errores, advertencias: val.advertencias, reparaciones: rep.reparaciones };
    if (rep.reparaciones.length > 0 || (mig && !mig.migrado)) {
      var g = guardarTodo(datos);
      if (!g.ok) console.error('TotalPyME: no se pudieron persistir los datos cargados', g.errores);
    }
    if (val.errores.length > 0) console.warn('TotalPyME: inconsistencias en los datos cargados', val.errores);
    return datos;
  }

  /* Si no hay nada guardado, siembra los datos de ejemplo.
     RC4: con un marcador de incertidumbre presente NO se siembra
     (cargarTodo se encarga del arranque bloqueado).
     RC5: con una intención pendiente tampoco se siembra: hubo una
     operación sin confirmar y no hay documento que leer. */
  function inicializar() {
    if (leerDocumento() === null && !hayClavesViejas() && !leerMarcador() && !leerIntencion()) {
      var datos = semilla();
      var rep = repararDatos(datos);
      var val = validarDatos(datos);
      ultimoReporte = { errores: val.errores, advertencias: val.advertencias, reparaciones: rep.reparaciones };
      var g = guardarTodo(datos);
      if (!g.ok) console.error('TotalPyME: no se pudo sembrar la base inicial', g.errores);
      return datos;
    }
    return cargarTodo();
  }

  /* ---------- Respaldo JSON ---------- */
  function exportarRespaldo(db) {
    var respaldo = {
      app: 'TotalPyME',
      version: 1,
      fecha: new Date().toISOString(),
      datos: db || cargarTodo()
    };
    return JSON.stringify(respaldo, null, 2);
  }

  function importarRespaldo(textoJson) {
    var parsed = JSON.parse(textoJson);
    if (!parsed || parsed.app !== 'TotalPyME' || !parsed.datos) {
      throw new Error('Archivo no válido: no es un respaldo de TotalPyME.');
    }
    var datos = cargarTodo();
    ['productos', 'clientes', 'proveedores', 'ordenesCompra', 'abonos', 'ventas', 'movimientosCaja', 'cuentas', 'config', 'operacionesAplicadas']
      .forEach(function (k) {
        if (parsed.datos[k] !== undefined) datos[k] = parsed.datos[k];
      });
    var rep = repararDatos(datos);
    var val = validarDatos(datos);
    ultimoReporte = { errores: val.errores, advertencias: val.advertencias, reparaciones: rep.reparaciones };
    if (val.errores.length > 0) {
      throw new Error('Respaldo con inconsistencias, no se importó: ' + val.errores.join(' '));
    }
    /* RC4: restaurar un respaldo validado es la única escritura
       que puede atravesar el arranque bloqueado (acción explícita
       del usuario con un archivo validado). Tras el guardado, el
       estado queda confirmado y se olvidan las pendientes. */
    var g = guardarTodo(datos, { forzar: true });
    if (!g.ok) throw new Error('No se pudo guardar el respaldo importado: ' + g.errores.join(' '));
    persistenciaDesconocida = false;
    arranqueBloqueado = false;
    operacionesPendientes = [];
    limpiarMarcador();
    limpiarIntencion();
    return datos;
  }

  /* ---------- Borrar todos los datos (privacidad) ----------
     Borra TODAS las claves de localStorage de la app: el documento
     único (totalpyme_db), la intención (totalpyme_intencion), el
     marcador de incertidumbre (totalpyme_incierto), el respaldo de
     migración (totalpyme_respaldo_migracion) y las claves viejas
     totalpyme_<grupo> (si alguna quedó de una versión anterior),
     además de cualquier otra clave con el prefijo totalpyme_.
     Devuelve la lista de claves borradas. Tras borrar, la app
     vuelve a su estado inicial: al recargar, inicializar() siembra
     los datos de ejemplo (como recién instalada). No toca ninguna
     otra clave del navegador. */
  function borrarTodosLosDatos() {
    var borradas = [];
    try {
      var claves = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf(PREFIX) === 0) claves.push(k);
      }
      claves.forEach(function (k) {
        try { localStorage.removeItem(k); borradas.push(k); } catch (e) { /* best effort */ }
      });
    } catch (e) { /* best effort */ }
    persistenciaDesconocida = false;
    arranqueBloqueado = false;
    operacionesPendientes = [];
    return borradas;
  }

  function restablecerEjemplo() {
    var datos = semilla();
    var g = guardarTodo(datos);
    if (!g.ok) console.error('TotalPyME: no se pudo restablecer la base de ejemplo', g.errores);
    return datos;
  }

  /* ---------- API pública ---------- */
  global.TotalPyME = global.TotalPyME || {};
  global.TotalPyME.datos = {
    PREFIX: PREFIX,
    DOC_CLAVE: DOC_CLAVE,
    RESPALDO_MIGRACION: RESPALDO_MIGRACION,
    hoyISO: hoyISO,
    haceDiasISO: haceDiasISO,
    semilla: semilla,
    inicializar: inicializar,
    cargarTodo: cargarTodo,
    guardarTodo: guardarTodo,
    guardarDocumento: guardarDocumento,
    leerDocumento: leerDocumento,
    migrarClavesViejas: migrarClavesViejas,
    hayClavesViejas: hayClavesViejas,
    guardar: guardar,
    cargar: cargar,
    /* Persistencia transaccional (frente P0 #1) */
    respaldoEnMemoria: respaldoEnMemoria,
    restaurarEnMemoria: restaurarEnMemoria,
    transaccion: transaccion,
    /* RC3: id de operación, estados de persistencia y recuperación */
    generarIdOperacion: generarIdOperacion,
    estadoPersistencia: estadoPersistencia,
    recuperarPersistencia: recuperarPersistencia,
    /* RC4: reintento con el id pendiente, marcador de incertidumbre
       y última reconciliación */
    consultarPendiente: consultarPendiente,
    ultimaReconciliacion: ultimaReconciliacionReporte,
    MARCADOR_INCERTIDUMBRE: MARCADOR_INCERTIDUMBRE,
    /* RC5: intención previa verificable y validación estructural */
    INTENCION_CLAVE: INTENCION_CLAVE,
    leerIntencion: leerIntencion,
    validarEstructuraDoc: validarEstructuraDoc,
    /* Saldo de cliente: única fuente de verdad (frente P0 #4) */
    saldoCliente: saldoCliente,
    resincronizarSaldos: resincronizarSaldos,
    /* Validación y reparación (frente P0 #8) */
    validarDatos: validarDatos,
    repararDatos: repararDatos,
    ultimoReporte: function () { return ultimoReporte; },
    exportarRespaldo: exportarRespaldo,
    importarRespaldo: importarRespaldo,
    restablecerEjemplo: restablecerEjemplo,
    /* SEGURIDAD: borrado total y topes anti-hacker */
    borrarTodosLosDatos: borrarTodosLosDatos,
    MAX_MONTO: MAX_MONTO,
    MAX_CANTIDAD: MAX_CANTIDAD,
    MAX_DIAS_CREDITO: MAX_DIAS_CREDITO
  };
})(typeof window !== 'undefined' ? window : globalThis);
