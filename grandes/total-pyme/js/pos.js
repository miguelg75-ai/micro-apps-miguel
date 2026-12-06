/* ============================================================
   TotalPyME — js/pos.js
   Módulo Punto de venta (M2): búsqueda por nombre o código
   de barras (teclado), carrito con cantidades y descuentos,
   cobro en efectivo / tarjeta / transferencia / fiado,
   ticket imprimible y por WhatsApp, resumen de ventas del día
   y descuento automático de inventario al vender.
   PLUS propio — "Venta en 3 toques": atajos de lo más vendido
   (1 toque agrega al carrito), "Cobrar exacto" y billetes
   rápidos para que la venta de mostrador salga en segundos.
   Nota honesta: TotalPyME NO timbra CFDI; prepara los datos
   para timbrar con un PAC autorizado (módulo de Facturación,
   paquete Estándar). Así se dice también en el ticket.
   ============================================================ */
(function (global) {
  'use strict';

  /* ---------- Estado del módulo ---------- */
  var dbActual = null;
  var carrito = [];          // [{productoId, nombre, sku, unidad, precio, costo, cantidad, descuento}]
  var descuentoTicket = 0;   // % sobre el subtotal (después de descuentos por línea)
  var ultimaVenta = null;    // última venta cobrada (para ticket / reimpresión)

  var PAGOS = ['efectivo', 'tarjeta', 'transferencia', 'fiado'];
  /* Descuentos: hasta DESC_LIBRE_PCT % sin explicación; más de eso exige un
     motivo escrito que queda en la venta y en el ticket; nunca pasa de
     DESC_MAX_PCT %. Configurable en db.config.descuentoLibrePct / descuentoMaxPct.
     OJO: la app no tiene usuarios ni contraseñas, así que esto deja RASTRO de
     cada descuento, pero no impide que alguien con acceso al equipo lo use. */
  var DESC_LIBRE_PCT = 10;
  var DESC_MAX_PCT = 30;
  function limitesDescuento(db) {
    var cfg = (db && db.config) || {};
    var max = Number(cfg.descuentoMaxPct);
    var libre = Number(cfg.descuentoLibrePct);
    if (!(max > 0 && max <= 100)) max = DESC_MAX_PCT;
    if (!(libre >= 0 && libre <= max)) libre = Math.min(DESC_LIBRE_PCT, max);
    return { libre: libre, max: max };
  }
  function topeDescuento() { return limitesDescuento(dbActual).max; }
  function descuentoEfectivoPct(lineas, pctTicket) {
    var t = calcularTotales(lineas, pctTicket);
    return t.bruto > 0 ? redondear((t.bruto - t.total) / t.bruto * 100) : 0;
  }
  function leerMotivoDescuento() {
    var el = typeof document !== 'undefined' ? document.getElementById('pos-desc-motivo') : null;
    return el ? String(el.value || '') : '';
  }

  /* ---------- Utilidades ---------- */
  function redondear(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function hoyISO() { return global.TotalPyME.datos.hoyISO(); }

  function horaActual() {
    var d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function sumarDiasISO(fechaISO, dias) {
    var partes = String(fechaISO).split('-');
    var d = new Date(Number(partes[0]), Number(partes[1]) - 1, Number(partes[2]));
    d.setDate(d.getDate() + dias);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
      '-' + String(d.getDate()).padStart(2, '0');
  }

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

  /* ---------- Búsqueda (nombre, SKU o código de barras) ---------- */
  function buscarProductos(db, texto) {
    var q = String(texto || '').trim().toLowerCase();
    if (!q) return [];
    // Coincidencia exacta de SKU/código (lector de código de barras)
    var exacto = db.productos.find(function (p) {
      return p.sku.toLowerCase() === q || p.id.toLowerCase() === q;
    });
    if (exacto) return [exacto];
    return db.productos.filter(function (p) {
      return (p.nombre + ' ' + p.sku + ' ' + p.categoria).toLowerCase().indexOf(q) !== -1;
    }).slice(0, 8);
  }

  /* ---------- PLUS: lo más vendido (atajos de 1 toque) ---------- */
  function masVendidos(db, limite) {
    var n = limite || 6;
    var desde = global.TotalPyME.datos.haceDiasISO(6);
    var acumulado = {};
    db.ventas.forEach(function (v) {
      if (v.fecha < desde) return;
      v.items.forEach(function (it) {
        if (!acumulado[it.productoId]) acumulado[it.productoId] = { unidades: 0, monto: 0 };
        acumulado[it.productoId].unidades += it.cantidad;
        acumulado[it.productoId].monto += it.importe != null ? it.importe : it.precio * it.cantidad;
      });
    });
    var conVentas = Object.keys(acumulado).map(function (pid) {
      var prod = db.productos.find(function (p) { return p.id === pid; });
      return prod ? { producto: prod, unidades: acumulado[pid].unidades, monto: acumulado[pid].monto } : null;
    }).filter(function (x) { return x !== null; })
      .sort(function (a, b) { return b.monto - a.monto; });
    if (conVentas.length > 0) return conVentas.slice(0, n);
    // Sin historial de ventas: atajos con lo que más hay en almacén.
    return db.productos.slice().sort(function (a, b) { return b.stock - a.stock; })
      .slice(0, n).map(function (p) { return { producto: p, unidades: 0, monto: 0 }; });
  }

  /* ---------- Carrito ---------- */
  function agregarAlCarrito(db, productoId, cantidad) {
    var cant = Math.max(1, parseInt(cantidad, 10) || 1);
    var prod = db.productos.find(function (p) { return p.id === productoId; });
    if (!prod) return { ok: false, error: 'Producto no encontrado.' };
    var linea = carrito.find(function (l) { return l.productoId === productoId; });
    var yaEnCarrito = linea ? linea.cantidad : 0;
    if (yaEnCarrito + cant > prod.stock) {
      return {
        ok: false,
        error: 'No alcanza el stock de "' + prod.nombre + '": quedan ' + prod.stock +
          ' ' + prod.unidad + ' y ya llevas ' + yaEnCarrito + ' en el ticket.'
      };
    }
    if (linea) {
      linea.cantidad += cant;
    } else {
      carrito.push({
        productoId: prod.id,
        nombre: prod.nombre,
        sku: prod.sku,
        unidad: prod.unidad,
        precio: prod.precio,
        costo: prod.costo,
        cantidad: cant,
        descuento: 0
      });
    }
    renderCarrito();
    renderTotales();
    return { ok: true };
  }

  function cambiarCantidad(productoId, delta) {
    var linea = carrito.find(function (l) { return l.productoId === productoId; });
    if (!linea) return;
    var prod = dbActual ? dbActual.productos.find(function (p) { return p.id === productoId; }) : null;
    var nueva = linea.cantidad + delta;
    if (nueva <= 0) {
      carrito = carrito.filter(function (l) { return l.productoId !== productoId; });
    } else if (prod && nueva > prod.stock) {
      avisar('No hay más stock de "' + linea.nombre + '": quedan ' + prod.stock + ' ' + prod.unidad + '.', true);
      return;
    } else {
      linea.cantidad = nueva;
    }
    renderCarrito();
    renderTotales();
  }

  function quitarLinea(productoId) {
    carrito = carrito.filter(function (l) { return l.productoId !== productoId; });
    renderCarrito();
    renderTotales();
  }

  function cambiarDescuentoLinea(productoId, porcentaje) {
    var linea = carrito.find(function (l) { return l.productoId === productoId; });
    if (!linea) return;
    var tope = topeDescuento();
    var pct = Math.min(tope, Math.max(0, parseFloat(porcentaje) || 0));
    if ((parseFloat(porcentaje) || 0) > tope) avisar('El descuento máximo permitido es ' + tope + ' %.', true);
    linea.descuento = pct;
    renderTotales();
  }

  function limpiarCarrito() {
    carrito = [];
    descuentoTicket = 0;
    var inputDesc = document.getElementById('pos-desc-ticket');
    if (inputDesc) inputDesc.value = '';
    var inputMotivo = document.getElementById('pos-desc-motivo');
    if (inputMotivo) inputMotivo.value = '';
    renderCarrito();
    renderTotales();
    actualizarCambio();
  }

  function obtenerCarrito() { return carrito; }

  /* ---------- Totales ---------- */
  function calcularTotales(lineas, descuentoTicketPct) {
    var pctTicket = Math.min(100, Math.max(0, parseFloat(descuentoTicketPct) || 0));
    var bruto = 0;
    var descLineas = 0;
    lineas.forEach(function (l) {
      var importeBruto = l.precio * l.cantidad;
      var desc = importeBruto * (Math.min(100, Math.max(0, l.descuento || 0)) / 100);
      bruto += importeBruto;
      descLineas += desc;
    });
    bruto = redondear(bruto);
    descLineas = redondear(descLineas);
    var subtotal = redondear(bruto - descLineas);
    var descTicket = redondear(subtotal * (pctTicket / 100));
    var total = redondear(subtotal - descTicket);
    return {
      bruto: bruto,
      descuentoLineas: descLineas,
      subtotal: subtotal,
      descuentoTicket: descTicket,
      descuentoTicketPct: pctTicket,
      total: total
    };
  }

  function totalesActuales() { return calcularTotales(carrito, descuentoTicket); }

  /* Saldo del cliente: única fuente de verdad (datos.saldoCliente:
     suma de cuentas por cobrar abiertas). Nunca cliente.saldo. */
  function saldoCliente(db, clienteId) {
    return global.TotalPyME.datos.saldoCliente(db, clienteId);
  }

  /* ---------- Validación y registro de la venta ---------- */
  function validarVenta(db, lineas, pago, recibido, clienteId, motivoDescuento) {
    var errores = [];
    var lim = limitesDescuento(db);
    (lineas || []).forEach(function (l) {
      if ((l.descuento || 0) > lim.max) errores.push('El descuento de "' + l.nombre + '" (' + l.descuento + ' %) rebasa el máximo permitido de ' + lim.max + ' %.');
    });
    if ((parseFloat(descuentoTicket) || 0) > lim.max) errores.push('El descuento del ticket rebasa el máximo permitido de ' + lim.max + ' %.');
    var pctEf = descuentoEfectivoPct(lineas || [], descuentoTicket);
    if (pctEf > lim.max) errores.push('El descuento total (' + pctEf + ' %) rebasa el máximo permitido de ' + lim.max + ' %.');
    if (pctEf > lim.libre && String(motivoDescuento || '').trim().length < 5) {
      errores.push('Un descuento de más de ' + lim.libre + ' % necesita un motivo escrito (mínimo 5 letras).');
    }
    if (!lineas || lineas.length === 0) errores.push('El ticket está vacío. Agrega al menos un producto.');
    (lineas || []).forEach(function (l) {
      var prod = db.productos.find(function (p) { return p.id === l.productoId; });
      if (!prod) { errores.push('El producto "' + l.nombre + '" ya no existe en el inventario.'); return; }
      if (!l.cantidad || l.cantidad < 1) errores.push('Cantidad no válida en "' + l.nombre + '".');
      if (l.cantidad > prod.stock) {
        errores.push('No alcanza el stock de "' + prod.nombre + '": quedan ' + prod.stock + ' ' + prod.unidad + '.');
      }
    });
    if (PAGOS.indexOf(pago) === -1) errores.push('Elige una forma de pago.');
    if (pago === 'efectivo') {
      var tot = calcularTotales(lineas, descuentoTicket).total;
      /* SEGURIDAD: tope anti-hacker — un efectivo recibido gigante
         (1e15) se rechaza, no se registra. */
      if (!isFinite(recibido) || recibido > global.TotalPyME.datos.MAX_MONTO) {
        errores.push('El efectivo recibido excede el máximo permitido ($' + global.TotalPyME.datos.MAX_MONTO.toLocaleString('es-MX') + ').');
      } else if (!(recibido >= tot)) {
        errores.push('El efectivo recibido (' + fmt(recibido) + ') es menor que el total (' + fmt(tot) + ').');
      }
    }
    if (pago === 'fiado') {
      var cliente = db.clientes.find(function (c) { return c.id === clienteId; });
      if (!cliente) errores.push('Para vender a crédito elige un cliente.');
      else {
        var totalFiado = calcularTotales(lineas, descuentoTicket).total;
        if (cliente.creditoIlimitado === true) {
          /* Crédito ilimitado autorizado explícitamente: sin tope. */
        } else if (!((cliente.limiteCredito || 0) > 0)) {
          /* Frente P0 #5: límite 0 = SIN crédito autorizado. */
          errores.push('"' + cliente.nombre + '" no tiene crédito autorizado (límite $0). Actualiza su límite o autoriza el crédito ilimitado en su ficha.');
        } else if (saldoCliente(db, clienteId) + totalFiado > cliente.limiteCredito) {
          errores.push('"' + cliente.nombre + '" rebasa su límite de crédito (' + fmt(cliente.limiteCredito) + ').');
        }
      }
    }
    return { ok: errores.length === 0, errores: errores };
  }

  function siguienteFolio(db) {
    var max = db.ventas.reduce(function (m, v) {
      var n = parseInt(String(v.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(m, n);
    }, 0);
    return 'V' + String(max + 1).padStart(3, '0');
  }

  function siguienteCuentaId(db) {
    var max = db.cuentas.reduce(function (m, c) {
      var n = parseInt(String(c.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(m, n);
    }, 0);
    return 'CX' + String(max + 1).padStart(3, '0');
  }

  /* Registra la venta, descuenta inventario y (si es fiado) genera
     la cuenta por cobrar. ERP-009: la venta se confirma SOLO si la
     persistencia transaccional tuvo éxito; si guardar falla, no se
     confirma nada, el inventario y las cuentas quedan intactos y el
     ticket NO se limpia. Devuelve {ok, venta?, errores?}. */
  function registrarVenta(db, opciones) {
    var opts = opciones || {};
    var lineas = opts.carrito || carrito;
    var pago = opts.pago || 'efectivo';
    var recibido = parseFloat(opts.recibido) || 0;
    // Sin cliente explícito: mostrador por defecto, EXCEPTO en fiado,
    // donde el cliente es obligatorio (la validación lo exige).
    var clienteId = opts.clienteId || (pago === 'fiado' ? '' : 'C003');
    var msi = opts.msi || 0;

    var motivo = String(opts.descuentoMotivo != null ? opts.descuentoMotivo : leerMotivoDescuento()).trim().slice(0, 80);
    var validacion = validarVenta(db, lineas, pago, recibido, clienteId, motivo);
    if (!validacion.ok) return { ok: false, errores: validacion.errores };

    var totales = calcularTotales(lineas, descuentoTicket);
    var folio = siguienteFolio(db);
    var fecha = hoyISO();
    /* RC3: id único de la operación (para no duplicarla si el
       guardado queda en estado DESCONOCIDO y se reintenta). El
       mismo id se estampa en la venta y en su cuenta por cobrar.
       RC4: si hay una venta pendiente de confirmar, el reintento
       conserva su id (consultarPendiente); si la reconciliación
       ya comprobó que quedó registrada, no se vuelve a ejecutar
       y se devuelve la venta que ya quedó guardada.
       RC5: la intención previa (id, contexto y parámetros) se
       guarda y se verifica ANTES de ejecutar nada; si no se puede
       guardar, la venta no se ejecuta. */
    var consulta = { accion: 'nuevo' };
    if (!opts.idOperacion) {
      consulta = global.TotalPyME.datos.consultarPendiente('venta');
    }
    if (consulta.accion === 'ya-aplicada') {
      var ventaYa = (db.ventas || []).find(function (v) { return v.idOperacion === consulta.id; });
      return { ok: false, yaAplicada: true, estado: 'confirmado', idOperacion: consulta.id, venta: ventaYa || null, errores: ['Esta venta ya quedó registrada (' + consulta.id + '). No se repite para no duplicarla.'] };
    }
    var idOp = opts.idOperacion || (consulta.accion === 'reutilizar' ? consulta.id : global.TotalPyME.datos.generarIdOperacion());

    var venta = null;
    var resultado = global.TotalPyME.datos.transaccion(db, function () {
      // Descontar inventario (la validación ya garantizó que alcanza)
      lineas.forEach(function (l) {
        var prod = db.productos.find(function (p) { return p.id === l.productoId; });
        if (prod) prod.stock -= l.cantidad;
      });

      /* Importe neto por línea: bruto − descuento por línea, menos
         su parte proporcional del descuento del ticket. La última
         línea absorbe el redondeo para que la suma de importes sea
         exactamente el total neto (al centavo). */
      var netosLinea = lineas.map(function (l) {
        return redondear(l.precio * l.cantidad * (1 - (Math.min(100, Math.max(0, l.descuento || 0))) / 100));
      });
      var descTicketRestante = totales.descuentoTicket;
      var items = lineas.map(function (l, i) {
        var parteTicket = 0;
        if (i < lineas.length - 1) {
          parteTicket = totales.subtotal > 0
            ? redondear(totales.descuentoTicket * netosLinea[i] / totales.subtotal)
            : 0;
          descTicketRestante = redondear(descTicketRestante - parteTicket);
        } else {
          parteTicket = descTicketRestante;
        }
        return {
          productoId: l.productoId,
          cantidad: l.cantidad,
          precio: l.precio,
          costo: l.costo,
          descuento: Math.min(100, Math.max(0, l.descuento || 0)),
          importe: redondear(netosLinea[i] - parteTicket)
        };
      });

      venta = {
        id: folio,
        fecha: fecha,
        hora: horaActual(),
        clienteId: clienteId,
        idOperacion: idOp,
        items: items,
        subtotalBruto: totales.bruto,
        subtotal: totales.subtotal,
        descuento: redondear(totales.descuentoLineas + totales.descuentoTicket),
        descuentoTicket: totales.descuentoTicket,
        descuentoPct: descuentoEfectivoPct(lineas, descuentoTicket),
        descuentoMotivo: (totales.descuentoLineas + totales.descuentoTicket) > 0 ? motivo : '',
        total: totales.total,
        pago: pago,
        recibido: pago === 'efectivo' ? redondear(recibido) : totales.total,
        cambio: pago === 'efectivo' ? redondear(recibido - totales.total) : 0,
        msi: pago === 'tarjeta' ? msi : 0,
        facturada: false
      };
      db.ventas.push(venta);

      if (pago === 'fiado') {
        var cliente = db.clientes.find(function (c) { return c.id === clienteId; });
        if (cliente) {
          db.cuentas.push({
            id: siguienteCuentaId(db),
            tipo: 'cobrar',
            clienteId: clienteId,
            idOperacion: idOp,
            concepto: 'Venta ' + folio + ' — punto de venta',
            fecha: fecha,
            vencimiento: sumarDiasISO(fecha, 15),
            monto: totales.total,
            pagado: 0,
            estatus: 'pendiente'
          });
          /* La caché cliente.saldo se resincroniza desde las cuentas
             (única fuente de verdad); nunca se suma a mano. */
          cliente.saldo = global.TotalPyME.datos.saldoCliente(db, clienteId);
        }
      }
      return { ok: true, venta: venta };
    }, { idOperacion: idOp, tipo: 'venta', contexto: 'venta', parametros: { folio: folio, total: totales.total, pago: pago } });

    if (!resultado.ok) return resultado;
    ultimaVenta = venta;
    limpiarCarrito();
    /* RC3: propagar el estado de persistencia y el id de la
       operación (la transacción los devuelve; sin esto el
       llamador no sabría si quedó CONFIRMADO ni con qué id). */
    return { ok: true, venta: venta, estado: resultado.estado, idOperacion: resultado.idOperacion };
  }

  /* ---------- Desglose del ticket (frente P0 #3) ----------
     Subtotal bruto − descuentos = total neto. Las ventas viejas sin
     desglose guardado se derivan de sus líneas. */
  function desgloseVenta(venta) {
    var bruto = venta.subtotalBruto != null ? venta.subtotalBruto
      : redondear(venta.items.reduce(function (a, it) { return a + it.precio * it.cantidad; }, 0));
    var descuento = venta.descuento != null ? venta.descuento
      : redondear(venta.items.reduce(function (a, it) {
          return a + it.precio * it.cantidad * ((it.descuento || 0) / 100);
        }, 0) + (venta.descuentoTicket || 0));
    var total = venta.total != null ? venta.total : redondear(bruto - descuento);
    return { bruto: redondear(bruto), descuento: redondear(descuento), total: redondear(total) };
  }

  /* ---------- Resumen del día ---------- */
  function resumenDia(db, fechaISO) {
    var fecha = fechaISO || hoyISO();
    var ventas = db.ventas.filter(function (v) { return v.fecha === fecha; });
    var porPago = { efectivo: 0, tarjeta: 0, transferencia: 0, fiado: 0 };
    var total = 0;
    var itemsVendidos = 0;
    var descuentos = 0;
    ventas.forEach(function (v) {
      descuentos += Number(v.descuento) || 0;
      var t = v.total != null ? v.total
        : v.items.reduce(function (a, it) { return a + it.precio * it.cantidad; }, 0);
      total += t;
      var clave = (v.pago === 'credito') ? 'fiado' : v.pago;
      if (porPago[clave] !== undefined) porPago[clave] += t;
      v.items.forEach(function (it) { itemsVendidos += it.cantidad; });
    });
    return {
      fecha: fecha,
      ventas: ventas,
      tickets: ventas.length,
      total: redondear(total),
      porPago: porPago,
      itemsVendidos: itemsVendidos,
      descuentos: redondear(descuentos),
      ticketPromedio: ventas.length > 0 ? redondear(total / ventas.length) : 0
    };
  }

  /* ---------- Ticket ---------- */
  function generarTextoTicket(db, venta) {
    var negocio = db.config ? db.config.nombreNegocio : 'TotalPyME';
    var cliente = db.clientes.find(function (c) { return c.id === venta.clienteId; });
    var lineas = [
      negocio,
      (db.config && db.config.direccion ? db.config.direccion : ''),
      (db.config && db.config.telefono ? 'Tel. ' + db.config.telefono : ''),
      '--------------------------------',
      'TICKET DE VENTA  ' + venta.id,
      'Fecha: ' + venta.fecha + (venta.hora ? ' ' + venta.hora : ''),
      'Cliente: ' + (cliente ? cliente.nombre : 'Público general'),
      '--------------------------------'
    ];
    venta.items.forEach(function (it) {
      var prod = db.productos.find(function (p) { return p.id === it.productoId; });
      var nombre = prod ? prod.nombre : it.productoId;
      lineas.push(nombre);
      lineas.push('  ' + it.cantidad + ' x ' + fmt(it.precio) + '  =  ' + fmt(it.precio * it.cantidad));
    });
    lineas.push('--------------------------------');
    var d = desgloseVenta(venta);
    lineas.push('Subtotal: ' + fmt(d.bruto));
    if (d.descuento > 0) lineas.push('Descuento: -' + fmt(d.descuento) + (venta.descuentoPct ? ' (' + venta.descuentoPct + ' %)' : ''));
    if (d.descuento > 0 && venta.descuentoMotivo) lineas.push('Motivo del descuento: ' + venta.descuentoMotivo);
    lineas.push('TOTAL: ' + fmt(d.total));
    var pagoTexto = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', fiado: 'Fiado (a crédito)', credito: 'Fiado (a crédito)' }[venta.pago] || venta.pago;
    if (venta.msi) pagoTexto += ' a ' + venta.msi + ' MSI';
    lineas.push('Pago: ' + pagoTexto);
    if (venta.pago === 'efectivo' && venta.recibido != null) {
      lineas.push('Recibido: ' + fmt(venta.recibido));
      lineas.push('Cambio: ' + fmt(venta.cambio || 0));
    }
    lineas.push('--------------------------------');
    lineas.push('IVA incluido en los precios.');
    lineas.push('¡Gracias por su compra!');
    lineas.push('');
    lineas.push('¿Necesita factura? TotalPyME prepara sus datos');
    lineas.push('para timbrar con un PAC autorizado.');
    lineas.push('Generado con TotalPyME');
    return lineas.filter(function (l) { return l !== ''; }).join('\n');
  }

  /* ---------- Render ---------- */
  function render(db) {
    dbActual = db;
    renderChips(db);
    renderClientes(db);
    renderCarrito();
    renderTotales();
    renderResumenDia(db);
    renderVentasDia(db);
    actualizarCambio();
  }

  function renderChips(db) {
    var cont = document.getElementById('pos-chips');
    if (!cont) return;
    var top = masVendidos(db, 6);
    if (top.length === 0) {
      cont.innerHTML = '<p class="vacio">Sin productos en el inventario todavía.</p>';
      return;
    }
    cont.innerHTML = top.map(function (x) {
      var p = x.producto;
      return '<button class="pos-chip" type="button" data-id="' + escapar(p.id) + '">' +
        '<span class="pos-chip-nombre">' + escapar(p.nombre) + '</span>' +
        '<span class="pos-chip-precio">' + fmt(p.precio) + '</span>' +
        '<span class="pos-chip-stock">' + escapar(p.stock) + ' ' + escapar(p.unidad) + ' en almacén</span>' +
        '</button>';
    }).join('');
    cont.querySelectorAll('.pos-chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var r = agregarAlCarrito(dbActual, btn.dataset.id, 1);
        if (!r.ok) avisar(r.error, true); else avisar('', false);
      });
    });
  }

  function renderClientes(db) {
    var select = document.getElementById('pos-cliente');
    if (!select) return;
    select.innerHTML = '<option value="">— Elige un cliente —</option>' +
      db.clientes.map(function (c) {
        return '<option value="' + escapar(c.id) + '">' + escapar(c.nombre) +
          (c.creditoIlimitado === true ? ' (crédito ilimitado)'
            : (c.limiteCredito ? ' (crédito hasta ' + fmt(c.limiteCredito) + ')' : '')) + '</option>';
      }).join('');
  }

  function renderResultados(db, resultados) {
    var cont = document.getElementById('pos-resultados');
    if (!cont) return;
    if (!resultados || resultados.length === 0) {
      cont.innerHTML = '<p class="vacio">Sin coincidencias. Prueba con otro nombre o código.</p>';
      return;
    }
    cont.innerHTML = resultados.map(function (p) {
      var bajo = p.stock <= 0;
      return '<div class="pos-resultado' + (bajo ? ' sin-stock' : '') + '">' +
        '<div><strong>' + escapar(p.nombre) + '</strong><br>' +
        '<span class="muted">' + escapar(p.sku) + ' · ' + escapar(p.categoria) + ' · ' +
        escapar(p.stock) + ' ' + escapar(p.unidad) + ' en almacén</span></div>' +
        '<div class="pos-resultado-accion"><strong>' + fmt(p.precio) + '</strong><br>' +
        '<button class="boton dorado pequeno" type="button" data-id="' + escapar(p.id) + '"' +
        (bajo ? ' disabled' : '') + '>Agregar</button></div>' +
        '</div>';
    }).join('');
    cont.querySelectorAll('button[data-id]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var r = agregarAlCarrito(dbActual, btn.dataset.id, 1);
        if (!r.ok) avisar(r.error, true); else avisar('', false);
        enfocarBusqueda();
      });
    });
  }

  function renderCarrito() {
    var tbody = document.getElementById('pos-carrito-cuerpo');
    if (!tbody) return;
    if (carrito.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="vacio">El ticket está vacío. Busca un producto o toca un atajo de "Venta en 3 toques".</td></tr>';
      return;
    }
    tbody.innerHTML = carrito.map(function (l) {
      var importe = redondear(l.precio * l.cantidad * (1 - (l.descuento || 0) / 100));
      return '<tr>' +
        '<td><strong>' + escapar(l.nombre) + '</strong><br><span class="muted">' + escapar(l.sku) + '</span></td>' +
        '<td class="num"><button class="pos-cant" type="button" data-accion="menos" data-id="' + escapar(l.productoId) + '" aria-label="Quitar uno">−</button> ' +
        '<strong>' + escapar(l.cantidad) + '</strong> ' +
        '<button class="pos-cant" type="button" data-accion="mas" data-id="' + escapar(l.productoId) + '" aria-label="Agregar uno">+</button></td>' +
        '<td class="num">' + fmt(l.precio) + '</td>' +
        '<td class="num"><input class="pos-desc-linea" type="number" min="0" max="' + topeDescuento() + '" step="1" value="' + escapar(l.descuento || 0) + '" data-id="' + escapar(l.productoId) + '" aria-label="Descuento en %"> %</td>' +
        '<td class="num"><strong>' + fmt(importe) + '</strong></td>' +
        '<td><button class="boton secundario pequeno" type="button" data-accion="quitar" data-id="' + escapar(l.productoId) + '">Quitar</button></td>' +
        '</tr>';
    }).join('');
    tbody.querySelectorAll('button[data-accion="menos"]').forEach(function (btn) {
      btn.addEventListener('click', function () { cambiarCantidad(btn.dataset.id, -1); });
    });
    tbody.querySelectorAll('button[data-accion="mas"]').forEach(function (btn) {
      btn.addEventListener('click', function () { cambiarCantidad(btn.dataset.id, 1); });
    });
    tbody.querySelectorAll('button[data-accion="quitar"]').forEach(function (btn) {
      btn.addEventListener('click', function () { quitarLinea(btn.dataset.id); });
    });
    tbody.querySelectorAll('.pos-desc-linea').forEach(function (input) {
      input.addEventListener('change', function () {
        cambiarDescuentoLinea(input.dataset.id, input.value);
        renderCarrito();
      });
    });
  }

  function renderTotales() {
    var t = totalesActuales();
    setText('pos-subtotal', fmt(t.subtotal));
    setText('pos-desc-lineas', '−' + fmt(t.descuentoLineas));
    setText('pos-desc-ticket-monto', '−' + fmt(t.descuentoTicket));
    setText('pos-total', fmt(t.total));
    var btnCobrar = document.getElementById('pos-cobrar');
    if (btnCobrar) btnCobrar.disabled = carrito.length === 0;
    actualizarCambio();
  }

  function actualizarCambio() {
    var t = totalesActuales();
    var recibidoInput = document.getElementById('pos-recibido');
    var recibido = recibidoInput ? (parseFloat(recibidoInput.value) || 0) : 0;
    var cambio = redondear(recibido - t.total);
    setText('pos-cambio', fmt(Math.max(0, cambio)));
    var aviso = document.getElementById('pos-cambio-aviso');
    if (aviso) {
      if (recibido > 0 && recibido < t.total) {
        aviso.textContent = 'Faltan ' + fmt(t.total - recibido) + ' para completar el total.';
      } else if (recibido > 0 && cambio >= 0 && t.total > 0) {
        aviso.textContent = 'Cambio exacto: ' + fmt(cambio) + '.';
      } else {
        aviso.textContent = '';
      }
    }
    var btnExacto = document.getElementById('pos-cobrar-exacto');
    if (btnExacto) btnExacto.disabled = carrito.length === 0;
  }

  function renderResumenDia(db) {
    var r = resumenDia(db);
    setText('pos-dia-tickets', String(r.tickets));
    setText('pos-dia-total', fmt(r.total));
    setText('pos-dia-promedio', fmt(r.ticketPromedio));
    setText('pos-dia-items', String(r.itemsVendidos));
    setText('pos-dia-efectivo', fmt(r.porPago.efectivo));
    setText('pos-dia-tarjeta', fmt(r.porPago.tarjeta));
    setText('pos-dia-transferencia', fmt(r.porPago.transferencia));
    setText('pos-dia-fiado', fmt(r.porPago.fiado));
    setText('pos-dia-descuentos', fmt(r.descuentos));
  }

  function renderVentasDia(db) {
    var tbody = document.getElementById('pos-ventas-dia-cuerpo');
    if (!tbody) return;
    var r = resumenDia(db);
    if (r.ventas.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="vacio">Aún no hay ventas hoy. La primera venta del día aparecerá aquí.</td></tr>';
      return;
    }
    var pagoTexto = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', fiado: 'Fiado', credito: 'Fiado' };
    tbody.innerHTML = r.ventas.slice().reverse().map(function (v) {
      var total = v.total != null ? v.total
        : v.items.reduce(function (a, it) { return a + it.precio * it.cantidad; }, 0);
      return '<tr><td><strong>' + escapar(v.id) + '</strong></td>' +
        '<td>' + escapar(v.hora || '—') + '</td>' +
        '<td>' + escapar(pagoTexto[v.pago] || v.pago) + (v.msi ? ' ' + escapar(v.msi) + ' MSI' : '') +
          (v.descuentoMotivo ? '<br><span class="muted">Desc. ' + escapar(String(v.descuentoPct || '')) + ' % · ' + escapar(v.descuentoMotivo) + '</span>' : '') + '</td>' +
        '<td class="num"><strong>' + fmt(total) + '</strong></td>' +
        '<td><button class="boton secundario pequeno" type="button" data-accion="ticket" data-id="' + escapar(v.id) + '">Ticket</button></td></tr>';
    }).join('');
    tbody.querySelectorAll('button[data-accion="ticket"]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var venta = dbActual.ventas.find(function (v) { return v.id === btn.dataset.id; });
        if (venta) mostrarTicket(dbActual, venta);
      });
    });
  }

  /* ---------- Ticket en pantalla ---------- */
  function mostrarTicket(db, venta) {
    ultimaVenta = venta;
    var cont = document.getElementById('pos-ticket-contenido');
    var seccion = document.getElementById('pos-ticket');
    if (!cont || !seccion) return;
    var cliente = db.clientes.find(function (c) { return c.id === venta.clienteId; });
    var d = desgloseVenta(venta);
    var total = d.total;
    var pagoTexto = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', fiado: 'Fiado (a crédito)', credito: 'Fiado (a crédito)' }[venta.pago] || venta.pago;
    if (venta.msi) pagoTexto += ' a ' + venta.msi + ' MSI';
    var filas = venta.items.map(function (it) {
      var prod = db.productos.find(function (p) { return p.id === it.productoId; });
      var notaDesc = it.descuento ? ' <span class="muted">−' + escapar(it.descuento) + '% desc.</span>' : '';
      return '<tr><td>' + escapar(prod ? prod.nombre : it.productoId) + '<br><span class="muted">' +
        escapar(it.cantidad) + ' x ' + fmt(it.precio) + notaDesc + '</span></td>' +
        '<td class="num"><strong>' + fmt(it.precio * it.cantidad) + '</strong></td></tr>';
    }).join('');
    cont.innerHTML =
      '<div class="ticket-negocio">' + escapar(db.config ? db.config.nombreNegocio : 'TotalPyME') + '</div>' +
      '<div class="ticket-dato">' + escapar(db.config && db.config.direccion ? db.config.direccion : '') + '</div>' +
      '<div class="ticket-dato">' + escapar(db.config && db.config.telefono ? 'Tel. ' + db.config.telefono : '') + '</div>' +
      '<div class="ticket-separador"></div>' +
      '<div class="ticket-folio">TICKET ' + escapar(venta.id) + '</div>' +
      '<div class="ticket-dato">' + escapar(venta.fecha) + (venta.hora ? ' · ' + escapar(venta.hora) : '') + '</div>' +
      '<div class="ticket-dato">Cliente: ' + escapar(cliente ? cliente.nombre : 'Público general') + '</div>' +
      '<div class="ticket-separador"></div>' +
      '<table class="ticket-tabla"><tbody>' + filas + '</tbody></table>' +
      '<div class="ticket-separador"></div>' +
      '<div class="ticket-linea"><span>Subtotal</span><span>' + fmt(d.bruto) + '</span></div>' +
      (d.descuento > 0 ? '<div class="ticket-linea"><span>Descuento</span><span>−' + fmt(d.descuento) + '</span></div>' : '') +
      '<div class="ticket-linea total"><span>TOTAL</span><span>' + fmt(total) + '</span></div>' +
      '<div class="ticket-linea"><span>Pago</span><span>' + escapar(pagoTexto) + '</span></div>' +
      (venta.pago === 'efectivo' && venta.recibido != null
        ? '<div class="ticket-linea"><span>Recibido</span><span>' + fmt(venta.recibido) + '</span></div>' +
          '<div class="ticket-linea"><span>Cambio</span><span>' + fmt(venta.cambio || 0) + '</span></div>' : '') +
      '<div class="ticket-separador"></div>' +
      '<div class="ticket-dato">IVA incluido en los precios.</div>' +
      '<div class="ticket-dato">¡Gracias por su compra!</div>';
    seccion.style.display = '';
    var nota = document.getElementById('pos-ticket-nota');
    if (nota) nota.style.display = '';
    var btnWa = document.getElementById('pos-whatsapp');
    if (btnWa) btnWa.href = 'https://wa.me/?text=' + encodeURIComponent(generarTextoTicket(db, venta));
    var pre = document.getElementById('pos-ticket-texto');
    if (pre) pre.textContent = generarTextoTicket(db, venta);
  }

  function ocultarTicket() {
    var seccion = document.getElementById('pos-ticket');
    if (seccion) seccion.style.display = 'none';
    var nota = document.getElementById('pos-ticket-nota');
    if (nota) nota.style.display = 'none';
  }

  function imprimirTicket() {
    try {
      if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
    } catch (e) { /* Entorno sin impresión (pruebas jsdom): no hacer nada */ }
  }

  function copiarTicket() {
    var pre = document.getElementById('pos-ticket-texto');
    var texto = pre ? pre.textContent : '';
    if (!texto) return false;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(texto).then(function () {
        var btn = document.getElementById('pos-copiar-ticket');
        if (btn) btn.textContent = 'Copiado';
      });
      return true;
    }
    var ta = document.createElement('textarea');
    ta.value = texto;
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  /* ---------- Cobro ---------- */
  function pagoSeleccionado() {
    var radio = document.querySelector('input[name="pos-pago"]:checked');
    return radio ? radio.value : 'efectivo';
  }

  function cobrar(db, opts) {
    var opciones = opts || {};
    var pago = opciones.pago || pagoSeleccionado();
    var recibido = 0;
    if (pago === 'efectivo') {
      if (opciones.recibido != null) recibido = parseFloat(opciones.recibido) || 0;
      else {
        var inputRecibido = document.getElementById('pos-recibido');
        recibido = inputRecibido ? (parseFloat(inputRecibido.value) || 0) : 0;
      }
    }
    var clienteId = '';
    if (pago === 'fiado') {
      var selectCliente = document.getElementById('pos-cliente');
      clienteId = selectCliente ? selectCliente.value : '';
    }
    var msi = 0;
    if (pago === 'tarjeta') {
      var selectMsi = document.getElementById('pos-msi');
      msi = selectMsi ? (parseInt(selectMsi.value, 10) || 0) : 0;
    }
    var resultado = registrarVenta(db, {
      carrito: carrito,
      pago: pago,
      recibido: recibido,
      clienteId: clienteId,
      msi: msi
    });
    if (!resultado.ok) {
      /* RC4: la venta ya quedó registrada (el guardado anterior
         quedó DESCONOCIDO y la reconciliación comprobó que sí se
         aplicó): no se repite; se muestra su ticket y se limpia
         el carrito como si se acabara de cobrar. */
      if (resultado.yaAplicada && resultado.venta) {
        ultimaVenta = resultado.venta;
        limpiarCarrito();
        avisar('Esta venta ya quedó registrada (' + resultado.venta.id + '). No se repite para no duplicarla.', false);
        mostrarTicket(db, resultado.venta);
        renderResumenDia(db);
        renderVentasDia(db);
        renderChips(db);
        if (global.TotalPyME.panel) global.TotalPyME.panel.render(db);
        var inputRec2 = document.getElementById('pos-recibido');
        if (inputRec2) inputRec2.value = '';
        return resultado;
      }
      avisar(resultado.errores.join(' '), true);
      return resultado;
    }
    avisar('Venta ' + resultado.venta.id + ' cobrada: ' + fmt(resultado.venta.total) + '.', false);
    mostrarTicket(db, resultado.venta);
    renderResumenDia(db);
    renderVentasDia(db);
    renderChips(db);
    if (global.TotalPyME.panel) global.TotalPyME.panel.render(db);
    var inputRec = document.getElementById('pos-recibido');
    if (inputRec) inputRec.value = '';
    return resultado;
  }

  /* Cobro en 1 toque: efectivo exacto, sin teclear el monto. */
  function cobrarExacto(db) {
    var t = totalesActuales();
    if (carrito.length === 0) { avisar('El ticket está vacío.', true); return { ok: false, errores: ['El ticket está vacío.'] }; }
    return cobrar(db, { pago: 'efectivo', recibido: t.total });
  }

  function avisar(texto, esError) {
    var el = document.getElementById('pos-mensaje');
    if (el) {
      el.textContent = texto;
      el.style.color = esError ? '#B3261E' : '#1E7A4C';
    }
  }

  function enfocarBusqueda() {
    var input = document.getElementById('pos-busqueda');
    if (input) input.focus();
  }

  function cambiarSeccionPago() {
    var pago = pagoSeleccionado();
    var secEfectivo = document.getElementById('pos-seccion-efectivo');
    var secTarjeta = document.getElementById('pos-seccion-tarjeta');
    var secFiado = document.getElementById('pos-seccion-fiado');
    if (secEfectivo) secEfectivo.style.display = pago === 'efectivo' ? '' : 'none';
    if (secTarjeta) secTarjeta.style.display = pago === 'tarjeta' ? '' : 'none';
    if (secFiado) secFiado.style.display = pago === 'fiado' ? '' : 'none';
  }

  /* ---------- Conexión de controles ---------- */
  function conectar(db) {
    dbActual = db;
    var busqueda = document.getElementById('pos-busqueda');
    if (busqueda) {
      busqueda.addEventListener('input', function () {
        renderResultados(dbActual, buscarProductos(dbActual, busqueda.value));
      });
      busqueda.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        var texto = busqueda.value.trim();
        if (!texto) return;
        var resultados = buscarProductos(dbActual, texto);
        if (resultados.length === 1) {
          var r = agregarAlCarrito(dbActual, resultados[0].id, 1);
          if (!r.ok) avisar(r.error, true);
          else { avisar('', false); renderResultados(dbActual, []); }
          busqueda.value = '';
          enfocarBusqueda();
        } else {
          renderResultados(dbActual, resultados);
        }
      });
    }

    var inputDescTicket = document.getElementById('pos-desc-ticket');
    if (inputDescTicket) inputDescTicket.addEventListener('input', function () {
      var pedido = parseFloat(inputDescTicket.value) || 0;
      descuentoTicket = Math.min(topeDescuento(), Math.max(0, pedido));
      if (pedido > topeDescuento()) { inputDescTicket.value = descuentoTicket; avisar('El descuento máximo permitido es ' + topeDescuento() + ' %.', true); }
      renderTotales();
    });

    var inputRecibido = document.getElementById('pos-recibido');
    if (inputRecibido) inputRecibido.addEventListener('input', actualizarCambio);

    document.querySelectorAll('input[name="pos-pago"]').forEach(function (radio) {
      radio.addEventListener('change', cambiarSeccionPago);
    });

    document.querySelectorAll('#pos-billetes button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var input = document.getElementById('pos-recibido');
        if (!input) return;
        var actual = parseFloat(input.value) || 0;
        input.value = String(redondear(actual + parseFloat(btn.dataset.monto)));
        actualizarCambio();
        input.focus();
      });
    });

    var btnCobrar = document.getElementById('pos-cobrar');
    if (btnCobrar) btnCobrar.addEventListener('click', function () { cobrar(dbActual); });
    var btnExacto = document.getElementById('pos-cobrar-exacto');
    if (btnExacto) btnExacto.addEventListener('click', function () { cobrarExacto(dbActual); });
    var btnLimpiar = document.getElementById('pos-limpiar');
    if (btnLimpiar) btnLimpiar.addEventListener('click', function () {
      limpiarCarrito();
      ocultarTicket();
      avisar('', false);
      enfocarBusqueda();
    });
    var btnImprimir = document.getElementById('pos-imprimir');
    if (btnImprimir) btnImprimir.addEventListener('click', imprimirTicket);
    var btnCopiar = document.getElementById('pos-copiar-ticket');
    if (btnCopiar) btnCopiar.addEventListener('click', copiarTicket);
    var btnNueva = document.getElementById('pos-nueva-venta');
    if (btnNueva) btnNueva.addEventListener('click', function () {
      ocultarTicket();
      enfocarBusqueda();
    });

    cambiarSeccionPago();
  }

  global.TotalPyME = global.TotalPyME || {};
  global.TotalPyME.pos = {
    render: render,
    conectar: conectar,
    buscarProductos: buscarProductos,
    masVendidos: masVendidos,
    agregarAlCarrito: agregarAlCarrito,
    cambiarCantidad: cambiarCantidad,
    quitarLinea: quitarLinea,
    cambiarDescuentoLinea: cambiarDescuentoLinea,
    limpiarCarrito: limpiarCarrito,
    obtenerCarrito: obtenerCarrito,
    calcularTotales: calcularTotales,
    totalesActuales: totalesActuales,
    validarVenta: validarVenta,
    registrarVenta: registrarVenta,
    desgloseVenta: desgloseVenta,
    resumenDia: resumenDia,
    generarTextoTicket: generarTextoTicket,
    mostrarTicket: mostrarTicket,
    ocultarTicket: ocultarTicket,
    cobrar: cobrar,
    cobrarExacto: cobrarExacto,
    siguienteFolio: siguienteFolio
  };
})(typeof window !== 'undefined' ? window : globalThis);
