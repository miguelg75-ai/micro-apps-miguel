/* ============================================================
   TotalPyME — js/clientes.js
   Módulo Clientes y CRM (M5): ficha de cliente, historial de
   compras, saldo y límite de crédito, cuentas por cobrar con
   abonos parciales, y cobranza.
   PLUS propio — "Cobro en 1 mensaje": TotalPyME junta todos
   los saldos vencidos por cliente y arma el mensaje de cobro
   por WhatsApp con el monto exacto y el vencimiento más viejo,
   listo para enviar en un toque; y la lista completa se copia
   en un clic para cobrar por teléfono.
   La fuente de verdad del saldo es la suma de las cuentas por
   cobrar abiertas (monto − pagado); el campo saldo de la ficha
   se mantiene en sincronía con cada venta fiada y cada abono.
   ============================================================ */
(function (global) {
  'use strict';

  /* ---------- Estado del módulo ---------- */
  var dbActual = null;
  var filtroTexto = '';
  var filtroTipo = 'todos';
  var clienteSeleccionado = null;  // id del cliente en detalle

  var TIPOS = ['Público general', 'Mostrador', 'Negocio', 'Empresa'];

  /* ---------- Utilidades ---------- */
  function redondear(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function hoyISO() { return global.TotalPyME.datos.hoyISO(); }

  function escapar(texto) {
    return String(texto == null ? '' : texto)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function setText(id, texto) {
    var el = document.getElementById(id);
    if (el) el.textContent = texto;
  }

  function fmt(valor) { return global.TotalPyME.app.formatoMXN(valor); }

  function siguienteClienteId(db) {
    var max = db.clientes.reduce(function (m, c) {
      var n = parseInt(String(c.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(m, n);
    }, 0);
    return 'C' + String(max + 1).padStart(3, '0');
  }

  function siguienteAbonoId(db) {
    var max = (db.abonos || []).reduce(function (m, a) {
      var n = parseInt(String(a.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(m, n);
    }, 0);
    return 'AB' + String(max + 1).padStart(3, '0');
  }

  function siguienteMovimientoId(db) {
    var max = db.movimientosCaja.reduce(function (m, mv) {
      var n = parseInt(String(mv.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(m, n);
    }, 0);
    return 'M' + String(max + 1).padStart(3, '0');
  }

  function nombreCliente(db, clienteId) {
    var c = db.clientes.find(function (x) { return x.id === clienteId; });
    return c ? c.nombre : clienteId;
  }

  function fechaCorta(fechaISO) {
    return global.TotalPyME.app.fechaCorta(fechaISO);
  }

  /* ---------- Saldos (fuente: cuentas por cobrar abiertas) ----------
     La única fuente de verdad es TotalPyME.datos.saldoCliente()
     (suma de cuentas por cobrar abiertas). El campo cliente.saldo
     es solo una caché derivada que se resincroniza tras cada venta
     fiada, cada abono y en la reparación de carga; ningún cálculo
     ni validación lo lee como autoridad. */
  function cuentasCliente(db, clienteId) {
    return db.cuentas.filter(function (c) {
      return c.tipo === 'cobrar' && c.clienteId === clienteId;
    });
  }

  function cuentasAbiertas(db, clienteId) {
    return cuentasCliente(db, clienteId).filter(function (c) { return c.estatus !== 'pagada'; });
  }

  function saldoPorCobrar(db, clienteId) {
    return global.TotalPyME.datos.saldoCliente(db, clienteId);
  }

  function vencidoCliente(db, clienteId) {
    var hoy = hoyISO();
    return redondear(cuentasAbiertas(db, clienteId)
      .filter(function (c) { return c.vencimiento < hoy; })
      .reduce(function (a, c) { return a + (c.monto - (c.pagado || 0)); }, 0));
  }

  function vencimientoMasViejo(db, clienteId) {
    var abiertas = cuentasAbiertas(db, clienteId);
    if (abiertas.length === 0) return null;
    return abiertas.map(function (c) { return c.vencimiento; }).sort()[0];
  }

  function etiquetaCliente(db, cliente) {
    var vencido = vencidoCliente(db, cliente.id);
    if (vencido > 0) return { texto: 'Moroso', clase: 'rojo' };
    if (saldoPorCobrar(db, cliente.id) > 0) return { texto: 'Con saldo', clase: 'ambar' };
    return { texto: 'Al día', clase: 'verde' };
  }

  function resumenClientes(db) {
    var porCobrar = 0;
    var vencido = 0;
    var conSaldo = 0;
    var morosos = 0;
    db.clientes.forEach(function (c) {
      var saldo = saldoPorCobrar(db, c.id);
      var venc = vencidoCliente(db, c.id);
      porCobrar += saldo;
      vencido += venc;
      if (saldo > 0) conSaldo++;
      if (venc > 0) morosos++;
    });
    return {
      total: db.clientes.length,
      porCobrar: redondear(porCobrar),
      vencido: redondear(vencido),
      conSaldo: conSaldo,
      morosos: morosos
    };
  }

  function historialCliente(db, clienteId) {
    return db.ventas
      .filter(function (v) { return v.clienteId === clienteId; })
      .slice().sort(function (a, b) { return b.fecha.localeCompare(a.fecha) || b.id.localeCompare(a.id); });
  }

  function totalVendidoCliente(db, clienteId) {
    return redondear(historialCliente(db, clienteId).reduce(function (a, v) {
      var total = v.total != null ? v.total
        : v.items.reduce(function (s, it) { return s + it.precio * it.cantidad; }, 0);
      return a + total;
    }, 0));
  }

  /* ---------- Alta y edición de cliente ---------- */
  function altaCliente(db, datos) {
    var errores = [];
    var nombre = String(datos.nombre || '').trim();
    if (!nombre) errores.push('Falta el nombre del cliente.');
    var limite = (datos.limiteCredito === '' || datos.limiteCredito == null)
      ? 0 : parseFloat(datos.limiteCredito);
    if (isNaN(limite) || limite < 0) errores.push('El límite de crédito debe ser 0 o más.');
    /* SEGURIDAD: tope anti-hacker — un límite gigante (1e15) se
       rechaza, no se guarda. */
    if (!isNaN(limite) && (!isFinite(limite) || limite > global.TotalPyME.datos.MAX_MONTO)) errores.push('El límite de crédito excede el máximo permitido ($' + global.TotalPyME.datos.MAX_MONTO.toLocaleString('es-MX') + ').');
    var tipo = TIPOS.indexOf(datos.tipo) !== -1 ? datos.tipo : 'Mostrador';
    if (errores.length) return { ok: false, errores: errores };
    var cliente = {
      id: siguienteClienteId(db),
      nombre: nombre,
      tipo: tipo,
      telefono: String(datos.telefono || '').trim(),
      email: String(datos.email || '').trim(),
      rfc: String(datos.rfc || '').trim().toUpperCase(),
      direccion: String(datos.direccion || '').trim(),
      notas: String(datos.notas || '').trim(),
      saldo: 0,
      limiteCredito: limite,
      /* Crédito ilimitado SOLO con autorización explícita del usuario
         (frente P0 #5); límite 0 sin este flag = sin crédito. */
      creditoIlimitado: datos.creditoIlimitado === true
    };
    var r = global.TotalPyME.datos.transaccion(db, function () {
      db.clientes.push(cliente);
      return { ok: true, cliente: cliente };
    });
    if (!r.ok) return r;
    return { ok: true, cliente: cliente };
  }

  /* ilimitado === true autoriza crédito sin tope (explícito del
     usuario). Con ilimitado === false, limite 0 = sin crédito. */
  function actualizarLimite(db, clienteId, nuevoLimite, ilimitado) {
    var cliente = db.clientes.find(function (c) { return c.id === clienteId; });
    if (!cliente) return { ok: false, errores: ['Cliente no encontrado.'] };
    var limite = parseFloat(nuevoLimite);
    if (isNaN(limite) || limite < 0) return { ok: false, errores: ['El límite de crédito debe ser 0 o más.'] };
    /* SEGURIDAD: tope anti-hacker para el límite de crédito. */
    if (!isFinite(limite) || limite > global.TotalPyME.datos.MAX_MONTO) return { ok: false, errores: ['El límite de crédito excede el máximo permitido ($' + global.TotalPyME.datos.MAX_MONTO.toLocaleString('es-MX') + ').'] };
    var ilim = ilimitado === true;
    return global.TotalPyME.datos.transaccion(db, function () {
      cliente.creditoIlimitado = ilim;
      cliente.limiteCredito = limite;
      return { ok: true, cliente: cliente };
    });
  }

  /* ---------- Abonos (pagos parciales o totales) ----------
     CLI-003: registra un abono a una cuenta por cobrar actualizando
     cuenta, ficha del cliente (caché), abonos y caja SOLO si el
     guardado transaccional completo tiene éxito; si guardar falla,
     no cambia nada en memoria ni en disco.
     opciones.idOperacion (opcional): id único de la operación (RC3,
     para no duplicarla si el guardado queda DESCONOCIDO y se
     reintenta con el mismo id). */
  function registrarAbono(db, cuentaId, monto, forma, opciones) {
    var errores = [];
    var cuenta = db.cuentas.find(function (c) { return c.id === cuentaId; });
    if (!cuenta) errores.push('Cuenta no encontrada.');
    else {
      if (cuenta.tipo !== 'cobrar') errores.push('Solo se pueden abonar cuentas por cobrar.');
      if (cuenta.estatus === 'pagada') errores.push('La cuenta ya está pagada.');
    }
    var montoNum = redondear(parseFloat(monto) || 0);
    if (montoNum <= 0) errores.push('El abono debe ser mayor a $0.');
    /* SEGURIDAD: tope anti-hacker — un abono gigante (1e15) se
       rechaza, no se registra. */
    if (!isFinite(montoNum) || montoNum > global.TotalPyME.datos.MAX_MONTO) errores.push('El abono excede el máximo permitido ($' + global.TotalPyME.datos.MAX_MONTO.toLocaleString('es-MX') + ').');
    if (cuenta && cuenta.tipo === 'cobrar' && cuenta.estatus !== 'pagada') {
      var pendiente = redondear(cuenta.monto - (cuenta.pagado || 0));
      if (montoNum > pendiente) {
        errores.push('El abono (' + fmt(montoNum) + ') es mayor que el saldo pendiente (' + fmt(pendiente) + ').');
      }
    }
    if (errores.length) return { ok: false, errores: errores };
    var formas = ['efectivo', 'transferencia'];
    var formaFinal = formas.indexOf(forma) !== -1 ? forma : 'efectivo';
    /* RC3: id único de la operación (para no duplicarla si el
       guardado queda DESCONOCIDO y se reintenta).
       RC4: si hay un abono pendiente de confirmar para esta
       cuenta, el reintento conserva su id (consultarPendiente);
       si la reconciliación ya comprobó que quedó registrado, no
       se vuelve a ejecutar. Sin id explícito, la protección vive
       en la función, no solo en el botón.
       RC5: la intención previa (id, contexto y parámetros) se
       guarda y se verifica ANTES de ejecutar nada; si no se puede
       guardar, el abono no se ejecuta. */
    var consulta = { accion: 'nuevo' };
    if (!(opciones && opciones.idOperacion)) {
      consulta = global.TotalPyME.datos.consultarPendiente('abono:' + cuentaId);
    }
    if (consulta.accion === 'ya-aplicada') {
      return { ok: false, yaAplicada: true, estado: 'confirmado', idOperacion: consulta.id, errores: ['Este abono ya quedó registrado (' + consulta.id + '). No se repite para no duplicarlo.'] };
    }
    var idOp = (opciones && opciones.idOperacion) || (consulta.accion === 'reutilizar' ? consulta.id : global.TotalPyME.datos.generarIdOperacion());
    var abono = null;
    var r = global.TotalPyME.datos.transaccion(db, function () {
      cuenta.pagado = redondear((cuenta.pagado || 0) + montoNum);
      if (cuenta.pagado >= cuenta.monto) cuenta.estatus = 'pagada';
      var cliente = db.clientes.find(function (c) { return c.id === cuenta.clienteId; });
      /* Caché derivada: se resincroniza desde las cuentas. */
      if (cliente) cliente.saldo = global.TotalPyME.datos.saldoCliente(db, cuenta.clienteId);
      abono = {
        id: siguienteAbonoId(db),
        cuentaId: cuenta.id,
        clienteId: cuenta.clienteId,
        idOperacion: idOp,
        fecha: hoyISO(),
        monto: montoNum,
        forma: formaFinal
      };
      db.abonos.push(abono);
      db.movimientosCaja.push({
        id: siguienteMovimientoId(db),
        fecha: hoyISO(),
        tipo: 'ingreso',
        concepto: 'Abono ' + (cliente ? cliente.nombre : cuenta.clienteId) + ' — ' + cuenta.concepto,
        monto: montoNum,
        categoria: 'Cobranza'
      });
      return { ok: true, abono: abono, cuenta: cuenta };
    }, { idOperacion: idOp, tipo: 'abono', contexto: 'abono:' + cuentaId, parametros: { cuentaId: cuentaId, monto: montoNum, forma: formaFinal } });
    if (!r.ok) return r;
    /* RC3: propagar el estado de persistencia y el id de la operación. */
    return { ok: true, abono: abono, cuenta: cuenta, estado: r.estado, idOperacion: r.idOperacion };
  }

  function abonosCliente(db, clienteId) {
    return (db.abonos || []).filter(function (a) { return a.clienteId === clienteId; })
      .slice().sort(function (a, b) { return b.fecha.localeCompare(a.fecha) || b.id.localeCompare(a.id); });
  }

  /* ---------- PLUS: cobro en 1 mensaje ---------- */
  function digitosTelefono(telefono) {
    return String(telefono || '').replace(/\D/g, '');
  }

  function enlaceWhatsApp(telefono, mensaje) {
    var digitos = digitosTelefono(telefono);
    if (digitos.length === 10) digitos = '52' + digitos;
    if (digitos.length < 10) return null;
    return 'https://wa.me/' + digitos + '?text=' + encodeURIComponent(mensaje);
  }

  function generarMensajeCobro(db, cliente) {
    var saldo = saldoPorCobrar(db, cliente.id);
    var vencido = vencidoCliente(db, cliente.id);
    var negocio = db.config ? db.config.nombreNegocio : 'TotalPyME';
    var vencimiento = vencimientoMasViejo(db, cliente.id);
    var lineas = [
      'Hola ' + cliente.nombre + ', te escribe ' + negocio + '.',
      'Te recordamos que tienes un saldo pendiente de ' + fmt(saldo) + ' por cobrar.'
    ];
    if (vencido > 0) {
      lineas.push('De ese saldo, ' + fmt(vencido) + ' ya está vencido' +
        (vencimiento ? ' desde el ' + vencimiento : '') + '.');
    } else if (vencimiento) {
      lineas.push('Tu próximo vencimiento es el ' + vencimiento + '.');
    }
    lineas.push('Puedes pagar en efectivo o transferencia. ¡Gracias!');
    return lineas.join(' ');
  }

  function clientesMorosos(db) {
    return db.clientes.filter(function (c) { return vencidoCliente(db, c.id) > 0; })
      .sort(function (a, b) { return vencidoCliente(db, b.id) - vencidoCliente(db, a.id); });
  }

  function generarListaCobros(db) {
    var negocio = db.config ? db.config.nombreNegocio : 'TotalPyME';
    var morosos = clientesMorosos(db);
    var lineas = ['COBROS VENCIDOS — ' + negocio + ' — ' + hoyISO(), ''];
    if (morosos.length === 0) {
      lineas.push('Sin cobros vencidos. Todo al corriente.');
    } else {
      morosos.forEach(function (c) {
        lineas.push('• ' + c.nombre + ' (' + (c.telefono || 'sin teléfono') + ') — ' +
          fmt(vencidoCliente(db, c.id)) + ' vencido desde ' + vencimientoMasViejo(db, c.id));
      });
      lineas.push('');
      lineas.push('Total vencido: ' + fmt(morosos.reduce(function (a, c) {
        return a + vencidoCliente(db, c.id);
      }, 0)));
    }
    return lineas.join('\n');
  }

  /* ---------- Render ---------- */
  function render(db) {
    dbActual = db;
    renderKpis(db);
    renderCobranza(db);
    renderLista(db);
    renderDetalle(db);
  }

  function renderKpis(db) {
    var r = resumenClientes(db);
    setText('cli-kpi-total', String(r.total));
    setText('cli-kpi-por-cobrar', fmt(r.porCobrar));
    setText('cli-kpi-vencido', fmt(r.vencido));
    setText('cli-kpi-con-saldo', String(r.conSaldo));
  }

  function renderCobranza(db) {
    var cont = document.getElementById('cli-cobranza-lista');
    if (!cont) return;
    var morosos = clientesMorosos(db);
    var resumen = document.getElementById('cli-cobros-resumen');
    if (morosos.length === 0) {
      cont.innerHTML = '<p class="vacio">Sin cobros vencidos. Cuando un cliente se atrase en su fiado, aparecerá aquí con su mensaje de cobro listo.</p>';
      if (resumen) resumen.textContent = 'Todo al corriente.';
      return;
    }
    var total = morosos.reduce(function (a, c) { return a + vencidoCliente(db, c.id); }, 0);
    if (resumen) resumen.textContent = morosos.length + ' cliente(s) con saldo vencido · ' + fmt(total) + ' por cobrar.';
    cont.innerHTML = morosos.map(function (c) {
      var mensaje = generarMensajeCobro(db, c);
      var enlace = enlaceWhatsApp(c.telefono, mensaje);
      return '<div class="cobro-fila">' +
        '<div><strong>' + escapar(c.nombre) + '</strong><br>' +
        '<span class="muted">' + fmt(vencidoCliente(db, c.id)) + ' vencido · desde ' + escapar(vencimientoMasViejo(db, c.id) || '—') + '</span></div>' +
        '<div class="cobro-acciones">' +
        (enlace
          ? '<a class="boton dorado pequeno" href="' + enlace + '" target="_blank" rel="noopener">Enviar por WhatsApp</a>'
          : '<span class="muted">Sin teléfono válido</span>') +
        ' <button class="boton secundario pequeno" type="button" data-accion="copiar-mensaje" data-id="' + escapar(c.id) + '">Copiar mensaje</button>' +
        '</div></div>';
    }).join('');
    cont.querySelectorAll('button[data-accion="copiar-mensaje"]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var cliente = dbActual.clientes.find(function (c) { return c.id === btn.dataset.id; });
        if (cliente) copiarTexto(generarMensajeCobro(dbActual, cliente), btn);
      });
    });
  }

  function clientesFiltrados(db) {
    var texto = filtroTexto.trim().toLowerCase();
    return db.clientes.filter(function (c) {
      if (filtroTipo !== 'todos' && c.tipo !== filtroTipo) return false;
      if (!texto) return true;
      return (c.nombre + ' ' + (c.telefono || '') + ' ' + (c.email || '') + ' ' + (c.rfc || '')).toLowerCase().indexOf(texto) !== -1;
    });
  }

  function renderLista(db) {
    var tbody = document.getElementById('cli-cuerpo');
    if (!tbody) return;
    var lista = clientesFiltrados(db);
    var contador = document.getElementById('cli-contador');
    if (contador) contador.textContent = lista.length + ' de ' + db.clientes.length + ' clientes';
    if (lista.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="vacio">No hay clientes que coincidan con la búsqueda.</td></tr>';
      return;
    }
    tbody.innerHTML = lista.map(function (c) {
      var et = etiquetaCliente(db, c);
      return '<tr' + (c.id === clienteSeleccionado ? ' class="fila-seleccionada"' : '') + '>' +
        '<td><strong>' + escapar(c.nombre) + '</strong><br><span class="muted">' + escapar(c.telefono || '—') + '</span></td>' +
        '<td>' + escapar(c.tipo) + '</td>' +
        '<td class="num"><strong>' + fmt(saldoPorCobrar(db, c.id)) + '</strong></td>' +
        '<td class="num">' + (c.creditoIlimitado === true ? 'Ilimitado' : fmt(c.limiteCredito || 0)) + '</td>' +
        '<td><span class="insignia ' + et.clase + '">' + et.texto + '</span></td>' +
        '<td><button class="boton secundario pequeno" type="button" data-accion="ver-cliente" data-id="' + escapar(c.id) + '">Ver</button></td>' +
        '</tr>';
    }).join('');
    tbody.querySelectorAll('button[data-accion="ver-cliente"]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        clienteSeleccionado = btn.dataset.id;
        renderLista(dbActual);
        renderDetalle(dbActual);
      });
    });
  }

  function renderDetalle(db) {
    var cont = document.getElementById('cli-detalle');
    if (!cont) return;
    var c = db.clientes.find(function (x) { return x.id === clienteSeleccionado; });
    if (!c) {
      cont.innerHTML = '<p class="vacio">Selecciona un cliente en la tabla para ver su ficha, su historial y sus cuentas por cobrar.</p>';
      return;
    }
    var et = etiquetaCliente(db, c);
    var cuentas = cuentasCliente(db, c.id);
    var ventas = historialCliente(db, c.id);
    var abonos = abonosCliente(db, c.id);
    var totalVendido = totalVendidoCliente(db, c.id);

    var filasCuentas = cuentas.length === 0
      ? '<tr><td colspan="6" class="vacio">Sin cuentas por cobrar.</td></tr>'
      : cuentas.map(function (cu) {
        var pendiente = redondear(cu.monto - (cu.pagado || 0));
        var vencida = cu.estatus !== 'pagada' && cu.vencimiento < hoyISO();
        return '<tr>' +
          '<td><strong>' + escapar(cu.id) + '</strong><br><span class="muted">' + escapar(cu.concepto) + '</span></td>' +
          '<td>' + escapar(cu.fecha) + '</td>' +
          '<td>' + escapar(cu.vencimiento) + (vencida ? ' <span class="insignia rojo">Vencida</span>' : '') + '</td>' +
          '<td class="num">' + fmt(cu.monto) + '</td>' +
          '<td class="num">' + fmt(cu.pagado || 0) + '</td>' +
          '<td class="num"><strong>' + fmt(pendiente) + '</strong><br>' +
          (cu.estatus === 'pagada' ? '<span class="insignia verde">Pagada</span>' :
            '<span class="insignia ' + (vencida ? 'rojo' : 'ambar') + '">Pendiente</span>') + '</td>' +
          '</tr>' +
          (cu.estatus !== 'pagada'
            ? '<tr class="abono-fila"><td colspan="6">' +
              '<label class="abono-etiqueta">Registrar abono a ' + escapar(cu.id) + '</label> ' +
              '<input class="cli-abono-monto" type="number" min="0" step="0.01" placeholder="Monto" data-id="' + escapar(cu.id) + '" aria-label="Monto del abono"> ' +
              '<select class="cli-abono-forma" data-id="' + escapar(cu.id) + '" aria-label="Forma de pago del abono">' +
              '<option value="efectivo">Efectivo</option><option value="transferencia">Transferencia</option></select> ' +
              '<button class="boton dorado pequeno" type="button" data-accion="abonar" data-id="' + escapar(cu.id) + '">Registrar abono</button> ' +
              '<span class="cli-abono-mensaje" data-id="' + escapar(cu.id) + '" style="margin-left:8px; font-weight:600"></span>' +
              '</td></tr>'
            : '');
      }).join('');

    var filasVentas = ventas.length === 0
      ? '<tr><td colspan="4" class="vacio">Sin compras registradas.</td></tr>'
      : ventas.slice(0, 10).map(function (v) {
        var total = v.total != null ? v.total
          : v.items.reduce(function (a, it) { return a + it.precio * it.cantidad; }, 0);
        return '<tr><td><strong>' + escapar(v.id) + '</strong></td><td>' + escapar(v.fecha) + '</td>' +
          '<td>' + escapar({ efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', fiado: 'Fiado', credito: 'Fiado' }[v.pago] || v.pago) + '</td>' +
          '<td class="num"><strong>' + fmt(total) + '</strong></td></tr>';
      }).join('');

    var filasAbonos = abonos.length === 0
      ? '<tr><td colspan="4" class="vacio">Sin abonos registrados.</td></tr>'
      : abonos.map(function (a) {
        return '<tr><td><strong>' + escapar(a.id) + '</strong></td><td>' + escapar(a.fecha) + '</td>' +
          '<td>' + escapar(a.forma === 'transferencia' ? 'Transferencia' : 'Efectivo') + '</td>' +
          '<td class="num"><strong>' + fmt(a.monto) + '</strong></td></tr>';
      }).join('');

    cont.innerHTML =
      '<h3><span class="h-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.4"/><path d="M2.8 19.8c.8-3.1 3.3-4.8 6.2-4.8s5.4 1.7 6.2 4.8"/><path d="M15.5 4.8a3.4 3.4 0 0 1 0 6.5"/><path d="M17.6 15.3c1.9.6 3.2 2 3.6 4.2"/></svg></span>' + escapar(c.nombre) + '</h3>' +
      '<p class="muted">' + escapar(c.tipo) + ' · ' + escapar(c.telefono || 'sin teléfono') + ' · ' + escapar(c.email || 'sin correo') +
      (c.rfc ? ' · RFC ' + escapar(c.rfc) : '') +
      (c.direccion ? '<br>' + escapar(c.direccion) : '') +
      (c.notas ? '<br>Notas: ' + escapar(c.notas) : '') + '</p>' +
      '<p>Saldo por cobrar: <strong>' + fmt(saldoPorCobrar(db, c.id)) + '</strong> · ' +
      'Vencido: <strong>' + fmt(vencidoCliente(db, c.id)) + '</strong> · ' +
      'Total comprado: <strong>' + fmt(totalVendido) + '</strong> · ' +
      '<span class="insignia ' + et.clase + '">' + et.texto + '</span></p>' +
      '<p><label for="cli-limite-nuevo">Límite de crédito (MXN)</label> ' +
      '<input id="cli-limite-nuevo" type="number" min="0" step="1" value="' + escapar(c.limiteCredito || 0) + '" aria-label="Límite de crédito"> ' +
      '<label style="margin-left:10px"><input id="cli-ilimitado" type="checkbox"' + (c.creditoIlimitado === true ? ' checked' : '') + '> Crédito ilimitado (autorizado)</label> ' +
      '<button class="boton secundario pequeno" id="btn-cli-limite" type="button">Actualizar límite</button> ' +
      '<span id="cli-limite-mensaje" style="margin-left:8px; font-weight:600"></span></p>' +
      '<h4>Cuentas por cobrar</h4>' +
      '<div class="tabla-wrap"><table><thead><tr><th>Cuenta</th><th>Fecha</th><th>Vencimiento</th><th class="num">Monto</th><th class="num">Pagado</th><th class="num">Pendiente</th></tr></thead>' +
      '<tbody>' + filasCuentas + '</tbody></table></div>' +
      '<h4>Historial de compras</h4>' +
      '<div class="tabla-wrap"><table><thead><tr><th>Folio</th><th>Fecha</th><th>Pago</th><th class="num">Total</th></tr></thead>' +
      '<tbody>' + filasVentas + '</tbody></table></div>' +
      '<h4>Abonos recibidos</h4>' +
      '<div class="tabla-wrap"><table><thead><tr><th>Folio</th><th>Fecha</th><th>Forma</th><th class="num">Monto</th></tr></thead>' +
      '<tbody>' + filasAbonos + '</tbody></table></div>';

    cont.querySelectorAll('button[data-accion="abonar"]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var cuentaId = btn.dataset.id;
        /* SEGURIDAD: buscar por dataset, no por selector con el id
           interpolado: un id manipulado con comillas rompería el
           selector (o inyectaría en él). */
        function porCuentaId(clase) {
          var hallado = null;
          cont.querySelectorAll('.' + clase).forEach(function (el) {
            if (el.dataset.id === cuentaId) hallado = el;
          });
          return hallado;
        }
        var inputMonto = porCuentaId('cli-abono-monto');
        var selectForma = porCuentaId('cli-abono-forma');
        var msg = porCuentaId('cli-abono-mensaje');
        var r = registrarAbono(dbActual, cuentaId, inputMonto ? inputMonto.value : 0, selectForma ? selectForma.value : 'efectivo');
        if (msg) {
          msg.textContent = r.ok
            ? 'Abono de ' + fmt(r.abono.monto) + ' registrado. Pendiente: ' + fmt(r.cuenta.monto - r.cuenta.pagado) + '.'
            : r.errores.join(' ');
          msg.style.color = r.ok ? '#1E7A4C' : '#B3261E';
        }
        if (r.ok) render(dbActual);
      });
    });
    var btnLimite = document.getElementById('btn-cli-limite');
    if (btnLimite) btnLimite.addEventListener('click', function () {
      var input = document.getElementById('cli-limite-nuevo');
      var chkIlimitado = document.getElementById('cli-ilimitado');
      var msg = document.getElementById('cli-limite-mensaje');
      var r = actualizarLimite(dbActual, c.id, input ? input.value : 0, chkIlimitado ? chkIlimitado.checked : false);
      if (msg) {
        msg.textContent = r.ok
          ? (r.cliente.creditoIlimitado === true ? 'Crédito ilimitado autorizado.' : 'Límite actualizado a ' + fmt(r.cliente.limiteCredito) + '.')
          : r.errores.join(' ');
        msg.style.color = r.ok ? '#1E7A4C' : '#B3261E';
      }
      if (r.ok) render(dbActual);
    });
  }

  function copiarTexto(texto, btn) {
    var hecho = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(texto).then(function () {
        if (btn) btn.textContent = 'Copiado';
      });
      hecho = true;
    } else {
      var ta = document.createElement('textarea');
      ta.value = texto;
      document.body.appendChild(ta);
      ta.select();
      try { hecho = document.execCommand('copy'); } catch (e) { hecho = false; }
      document.body.removeChild(ta);
      if (hecho && btn) btn.textContent = 'Copiado';
    }
    return hecho;
  }

  /* ---------- Conexión de controles ---------- */
  function conectar(db) {
    dbActual = db;
    var btnCopiar = document.getElementById('btn-cli-copiar-cobros');
    if (btnCopiar) btnCopiar.addEventListener('click', function () {
      copiarTexto(generarListaCobros(dbActual), btnCopiar);
    });
    var buscador = document.getElementById('cli-buscador');
    if (buscador) buscador.addEventListener('input', function () {
      filtroTexto = buscador.value;
      renderLista(dbActual);
    });
    var filtro = document.getElementById('cli-filtro-tipo');
    if (filtro) filtro.addEventListener('change', function () {
      filtroTipo = filtro.value;
      renderLista(dbActual);
    });
    var btnAlta = document.getElementById('btn-cli-alta');
    if (btnAlta) btnAlta.addEventListener('click', function () {
      var r = altaCliente(dbActual, {
        nombre: (document.getElementById('cli-nombre') || {}).value,
        tipo: (document.getElementById('cli-tipo') || {}).value,
        telefono: (document.getElementById('cli-telefono') || {}).value,
        email: (document.getElementById('cli-email') || {}).value,
        rfc: (document.getElementById('cli-rfc') || {}).value,
        limiteCredito: (document.getElementById('cli-limite') || {}).value,
        creditoIlimitado: (document.getElementById('cli-ilimitado-alta') || {}).checked === true,
        direccion: (document.getElementById('cli-direccion') || {}).value,
        notas: (document.getElementById('cli-notas') || {}).value
      });
      var msg = document.getElementById('cli-alta-mensaje');
      if (msg) {
        msg.textContent = r.ok ? 'Cliente "' + r.cliente.nombre + '" dado de alta.' : r.errores.join(' ');
        msg.style.color = r.ok ? '#1E7A4C' : '#B3261E';
      }
      if (r.ok) {
        ['cli-nombre', 'cli-telefono', 'cli-email', 'cli-rfc', 'cli-limite', 'cli-direccion', 'cli-notas']
          .forEach(function (id) { var el = document.getElementById(id); if (el) el.value = ''; });
        var chkAlta = document.getElementById('cli-ilimitado-alta');
        if (chkAlta) chkAlta.checked = false;
        clienteSeleccionado = r.cliente.id;
        render(dbActual);
      }
    });
  }

  global.TotalPyME = global.TotalPyME || {};
  global.TotalPyME.clientes = {
    render: render,
    conectar: conectar,
    altaCliente: altaCliente,
    actualizarLimite: actualizarLimite,
    registrarAbono: registrarAbono,
    cuentasCliente: cuentasCliente,
    cuentasAbiertas: cuentasAbiertas,
    saldoPorCobrar: saldoPorCobrar,
    saldoCliente: saldoPorCobrar,
    vencidoCliente: vencidoCliente,
    vencimientoMasViejo: vencimientoMasViejo,
    etiquetaCliente: etiquetaCliente,
    resumenClientes: resumenClientes,
    historialCliente: historialCliente,
    totalVendidoCliente: totalVendidoCliente,
    abonosCliente: abonosCliente,
    generarMensajeCobro: generarMensajeCobro,
    clientesMorosos: clientesMorosos,
    generarListaCobros: generarListaCobros,
    enlaceWhatsApp: enlaceWhatsApp
  };
})(typeof window !== 'undefined' ? window : globalThis);
