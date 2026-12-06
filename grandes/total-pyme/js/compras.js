/* ============================================================
   TotalPyME — js/compras.js
   Módulo Compras y proveedores (M4): órdenes de compra,
   recepción contra orden (actualiza stock y costo promedio),
   cuentas por pagar generadas por la compra, ficha de
   proveedores e historial de precios por proveedor.
   PLUS propio — "Pedido sugerido en 1 clic": TotalPyME cruza
   el stock bajo con el proveedor habitual de cada producto y
   arma las órdenes de reposición en un clic, con la cantidad
   justa para llegar al doble del stock mínimo.
   ============================================================ */
(function (global) {
  'use strict';

  /* ---------- Estado del módulo ---------- */
  var dbActual = null;
  var lineasBorrador = [];   // [{productoId, cantidad, costo}] de la orden nueva
  var filtroEstatus = 'todas';
  var ordenSeleccionada = null;   // id de la orden en detalle
  var proveedorSeleccionado = null; // id del proveedor en detalle

  var ESTATUS = ['borrador', 'enviada', 'parcial', 'recibida', 'cancelada'];
  var ESTATUS_TEXTO = {
    borrador: 'Borrador', enviada: 'Enviada', parcial: 'Parcial',
    recibida: 'Recibida', cancelada: 'Cancelada'
  };
  var ESTATUS_CLASE = {
    borrador: 'azul', enviada: 'ambar', parcial: 'ambar',
    recibida: 'verde', cancelada: 'rojo'
  };

  /* ---------- Utilidades ---------- */
  function redondear(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function hoyISO() { return global.TotalPyME.datos.hoyISO(); }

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

  function nombreProveedor(db, proveedorId) {
    var p = db.proveedores.find(function (x) { return x.id === proveedorId; });
    return p ? p.nombre : proveedorId;
  }

  function nombreProducto(db, productoId) {
    var p = db.productos.find(function (x) { return x.id === productoId; });
    return p ? p.nombre : productoId;
  }

  function siguienteOrdenId(db) {
    var max = (db.ordenesCompra || []).reduce(function (m, o) {
      var n = parseInt(String(o.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(m, n);
    }, 0);
    return 'OC' + String(max + 1).padStart(3, '0');
  }

  function siguienteProveedorId(db) {
    var max = db.proveedores.reduce(function (m, p) {
      var n = parseInt(String(p.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(m, n);
    }, 0);
    return 'PR' + String(max + 1).padStart(3, '0');
  }

  function siguienteCuentaId(db) {
    var max = db.cuentas.reduce(function (m, c) {
      var n = parseInt(String(c.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(m, n);
    }, 0);
    return 'CX' + String(max + 1).padStart(3, '0');
  }

  /* ---------- Resumen (KPIs) ---------- */
  function resumenCompras(db) {
    var ordenes = db.ordenesCompra || [];
    var pendientes = ordenes.filter(function (o) {
      return o.estatus === 'borrador' || o.estatus === 'enviada' || o.estatus === 'parcial';
    });
    var porRecibir = 0;
    pendientes.forEach(function (o) {
      o.items.forEach(function (it) {
        porRecibir += ((it.cantidad || 0) - (it.recibido || 0)) * (it.costo || 0);
      });
    });
    var porPagar = db.cuentas
      .filter(function (c) { return c.tipo === 'pagar' && c.estatus !== 'pagada'; })
      .reduce(function (a, c) { return a + (c.monto - (c.pagado || 0)); }, 0);
    return {
      ordenesPendientes: pendientes.length,
      porRecibir: redondear(porRecibir),
      porPagar: redondear(porPagar),
      proveedores: db.proveedores.length
    };
  }

  /* ---------- PLUS: pedido sugerido en 1 clic ---------- */
  /* Unidades pedidas y aún no recibidas en órdenes abiertas
     (borrador, enviada o parcial): es el stock en tránsito. */
  function enTransito(db, productoId) {
    return (db.ordenesCompra || []).reduce(function (a, o) {
      if (o.estatus !== 'borrador' && o.estatus !== 'enviada' && o.estatus !== 'parcial') return a;
      o.items.forEach(function (it) {
        if (it.productoId === productoId) a += (it.cantidad || 0) - (it.recibido || 0);
      });
      return a;
    }, 0);
  }

  /* Productos con stock bajo (stock <= stockMin): la cantidad sugerida
     es la justa para llegar al doble del stock mínimo, descontando lo
     que ya viene en camino (stock en mano + en tránsito). Si lo que
     viene en camino ya cubre el mínimo, no se sugiere nada: así una
     segunda ejecución no duplica pedidos (frente P0 #6). Se agrupa
     por el proveedor habitual de cada producto. */
  function pedidoSugerido(db) {
    var porProveedor = {};
    db.productos.forEach(function (p) {
      var disponible = p.stock + enTransito(db, p.id);
      if (disponible > p.stockMin) return;
      var cantidad = Math.max(1, (p.stockMin * 2) - disponible);
      var provId = p.proveedorId || 'PR001';
      if (!porProveedor[provId]) porProveedor[provId] = [];
      porProveedor[provId].push({ producto: p, cantidad: cantidad, costo: p.costo });
    });
    return Object.keys(porProveedor).map(function (provId) {
      var lineas = porProveedor[provId];
      return {
        proveedorId: provId,
        proveedor: nombreProveedor(db, provId),
        lineas: lineas,
        total: redondear(lineas.reduce(function (a, l) { return a + l.cantidad * l.costo; }, 0))
      };
    }).sort(function (a, b) { return b.total - a.total; });
  }

  /* Crea una orden en borrador por cada proveedor con sugerencias.
     Idempotente: como pedidoSugerido() descuenta lo en tránsito, una
     segunda ejecución no crea duplicados (las órdenes en borrador
     recién creadas ya cubren la necesidad). */
  function crearOrdenesSugeridas(db) {
    var sugerencias = pedidoSugerido(db);
    if (sugerencias.length === 0) {
      var hayBajo = db.productos.some(function (p) { return p.stock <= p.stockMin; });
      return { ok: false, errores: [hayBajo
        ? 'Ya hay órdenes abiertas que cubren el stock bajo (stock en mano + en tránsito). Nada nuevo que pedir.'
        : 'No hay productos con stock bajo. Nada que pedir.'] };
    }
    var creadas = [];
    var r = global.TotalPyME.datos.transaccion(db, function () {
      sugerencias.forEach(function (s) {
        var orden = {
          id: siguienteOrdenId(db),
          proveedorId: s.proveedorId,
          fecha: hoyISO(),
          fechaEsperada: sumarDiasISO(hoyISO(), 7),
          estatus: 'borrador',
          items: s.lineas.map(function (l) {
            return { productoId: l.producto.id, cantidad: l.cantidad, costo: l.costo, recibido: 0 };
          }),
          total: s.total
        };
        db.ordenesCompra.push(orden);
        creadas.push(orden);
      });
      return { ok: true, ordenes: creadas };
    });
    if (!r.ok) return r;
    return { ok: true, ordenes: creadas };
  }

  /* ---------- Órdenes de compra ---------- */
  function totalLineas(lineas) {
    return redondear(lineas.reduce(function (a, l) {
      return a + (l.cantidad || 0) * (l.costo || 0);
    }, 0));
  }

  function crearOrden(db, datos) {
    var errores = [];
    var proveedor = db.proveedores.find(function (p) { return p.id === datos.proveedorId; });
    if (!proveedor) errores.push('Elige un proveedor.');
    var lineas = datos.lineas || [];
    if (lineas.length === 0) errores.push('Agrega al menos un producto a la orden.');
    lineas.forEach(function (l) {
      var prod = db.productos.find(function (p) { return p.id === l.productoId; });
      if (!prod) errores.push('Producto no válido en la orden.');
      else if (!(l.cantidad >= 1)) errores.push('Cantidad no válida en "' + prod.nombre + '".');
      else if (l.costo < 0) errores.push('El costo no puede ser negativo en "' + prod.nombre + '".');
      /* SEGURIDAD: topes anti-hacker — cantidades y costos gigantes
         (1e15) se rechazan, no se guardan. */
      else if (!isFinite(l.cantidad) || l.cantidad > global.TotalPyME.datos.MAX_CANTIDAD) errores.push('Cantidad fuera de rango en "' + prod.nombre + '".');
      else if (!isFinite(l.costo) || l.costo > global.TotalPyME.datos.MAX_MONTO) errores.push('El costo excede el máximo permitido en "' + prod.nombre + '".');
    });
    if (errores.length) return { ok: false, errores: errores };
    var orden = {
      id: siguienteOrdenId(db),
      proveedorId: datos.proveedorId,
      fecha: hoyISO(),
      fechaEsperada: datos.fechaEsperada || sumarDiasISO(hoyISO(), 7),
      estatus: 'borrador',
      items: lineas.map(function (l) {
        return { productoId: l.productoId, cantidad: l.cantidad, costo: redondear(l.costo), recibido: 0 };
      }),
      total: totalLineas(lineas)
    };
    var r = global.TotalPyME.datos.transaccion(db, function () {
      db.ordenesCompra.push(orden);
      return { ok: true, orden: orden };
    });
    if (!r.ok) return r;
    return { ok: true, orden: orden };
  }

  function enviarOrden(db, ordenId) {
    var orden = db.ordenesCompra.find(function (o) { return o.id === ordenId; });
    if (!orden) return { ok: false, errores: ['Orden no encontrada.'] };
    if (orden.estatus !== 'borrador') return { ok: false, errores: ['Solo se puede enviar una orden en borrador.'] };
    return global.TotalPyME.datos.transaccion(db, function () {
      orden.estatus = 'enviada';
      return { ok: true, orden: orden };
    });
  }

  function cancelarOrden(db, ordenId) {
    var orden = db.ordenesCompra.find(function (o) { return o.id === ordenId; });
    if (!orden) return { ok: false, errores: ['Orden no encontrada.'] };
    var yaRecibido = orden.items.some(function (it) { return (it.recibido || 0) > 0; });
    if (yaRecibido) return { ok: false, errores: ['La orden ya tiene mercancía recibida; no se puede cancelar.'] };
    if (orden.estatus !== 'borrador' && orden.estatus !== 'enviada') {
      return { ok: false, errores: ['Solo se puede cancelar una orden en borrador o enviada.'] };
    }
    return global.TotalPyME.datos.transaccion(db, function () {
      orden.estatus = 'cancelada';
      return { ok: true, orden: orden };
    });
  }

  /* Recibe mercancía contra la orden: actualiza stock y costo promedio,
     y genera la cuenta por pagar con el plazo del proveedor.
     recepciones: {productoId: cantidad}
     opciones.idOperacion (opcional): id único de la operación (RC3,
     para no duplicarla si el guardado queda DESCONOCIDO y se
     reintenta con el mismo id). */
  function recibirOrden(db, ordenId, recepciones, opciones) {
    var errores = [];
    var orden = db.ordenesCompra.find(function (o) { return o.id === ordenId; });
    if (!orden) return { ok: false, errores: ['Orden no encontrada.'] };
    if (orden.estatus !== 'enviada' && orden.estatus !== 'parcial') {
      return { ok: false, errores: ['Solo se puede recibir una orden enviada o parcial.'] };
    }
    var aRecibir = [];
    orden.items.forEach(function (it) {
      var cant = parseInt(recepciones ? recepciones[it.productoId] : 0, 10) || 0;
      var pendiente = (it.cantidad || 0) - (it.recibido || 0);
      if (cant < 0) errores.push('Cantidad no válida en "' + nombreProducto(db, it.productoId) + '".');
      else if (cant > pendiente) {
        errores.push('No puedes recibir ' + cant + ' de "' + nombreProducto(db, it.productoId) +
          '": solo faltan ' + pendiente + ' por recibir.');
      } else if (cant > 0) {
        aRecibir.push({ item: it, cantidad: cant });
      }
    });
    if (errores.length) return { ok: false, errores: errores };
    if (aRecibir.length === 0) return { ok: false, errores: ['Indica al menos una cantidad a recibir.'] };

    /* COM-002: stock, costo promedio, cuenta por pagar y estatus de
       la orden se confirman SOLO si el guardado transaccional
       completo tiene éxito; si guardar falla, nada cambia.
       RC3: la cuenta por pagar lleva el id de la operación.
       RC4: si hay una recepción pendiente de confirmar para esta
       orden, el reintento conserva su id (consultarPendiente); si
       la reconciliación ya comprobó que quedó registrada, no se
       vuelve a ejecutar. Sin id explícito, la protección vive en
       la función, no solo en el botón.
       RC5: la intención previa (id, contexto y parámetros) se
       guarda y se verifica ANTES de ejecutar nada; si no se puede
       guardar, la recepción no se ejecuta. */
    var consulta = { accion: 'nuevo' };
    if (!(opciones && opciones.idOperacion)) {
      consulta = global.TotalPyME.datos.consultarPendiente('recepcion:' + ordenId);
    }
    if (consulta.accion === 'ya-aplicada') {
      return { ok: false, yaAplicada: true, estado: 'confirmado', idOperacion: consulta.id, errores: ['Esta recepción ya quedó registrada (' + consulta.id + '). No se repite para no duplicarla.'] };
    }
    var idOp = (opciones && opciones.idOperacion) || (consulta.accion === 'reutilizar' ? consulta.id : global.TotalPyME.datos.generarIdOperacion());
    var montoTotal = 0;
    var cuenta = null;
    var r = global.TotalPyME.datos.transaccion(db, function () {
      aRecibir.forEach(function (r) {
        var prod = db.productos.find(function (p) { return p.id === r.item.productoId; });
        if (prod) {
          var stockAntes = prod.stock;
          var costoAntes = prod.costo;
          prod.stock += r.cantidad;
          /* Costo promedio ponderado por existencias. */
          prod.costo = redondear((stockAntes * costoAntes + r.cantidad * r.item.costo) / prod.stock);
        }
        r.item.recibido = (r.item.recibido || 0) + r.cantidad;
        montoTotal += r.cantidad * r.item.costo;
      });
      montoTotal = redondear(montoTotal);

      var proveedor = db.proveedores.find(function (p) { return p.id === orden.proveedorId; });
      var dias = proveedor ? (proveedor.diasCredito || 0) : 0;
      cuenta = {
        id: siguienteCuentaId(db),
        tipo: 'pagar',
        proveedorId: orden.proveedorId,
        idOperacion: idOp,
        concepto: 'Orden ' + orden.id + ' — recepción de mercancía',
        fecha: hoyISO(),
        vencimiento: sumarDiasISO(hoyISO(), dias),
        monto: montoTotal,
        pagado: 0,
        estatus: 'pendiente'
      };
      db.cuentas.push(cuenta);
      orden.estatus = orden.items.every(function (it) {
        return (it.recibido || 0) >= (it.cantidad || 0);
      }) ? 'recibida' : 'parcial';
      return { ok: true, orden: orden, cuenta: cuenta, monto: montoTotal };
    }, { idOperacion: idOp, tipo: 'recepcion', contexto: 'recepcion:' + ordenId, parametros: { ordenId: ordenId, recepciones: recepciones } });
    if (!r.ok) return r;
    /* RC3: propagar el estado de persistencia y el id de la operación. */
    return { ok: true, orden: orden, cuenta: cuenta, monto: montoTotal, estado: r.estado, idOperacion: r.idOperacion };
  }

  /* ---------- Proveedores ---------- */
  function altaProveedor(db, datos) {
    var errores = [];
    var nombre = String(datos.nombre || '').trim();
    if (!nombre) errores.push('Falta el nombre del proveedor.');
    var dias = parseInt(datos.diasCredito, 10);
    if (isNaN(dias) || dias < 0) errores.push('Los días de crédito deben ser 0 o más.');
    /* SEGURIDAD: tope anti-hacker para los días de crédito. */
    if (!isNaN(dias) && dias > global.TotalPyME.datos.MAX_DIAS_CREDITO) errores.push('Los días de crédito no pueden ser más de ' + global.TotalPyME.datos.MAX_DIAS_CREDITO + '.');
    if (errores.length) return { ok: false, errores: errores };
    var proveedor = {
      id: siguienteProveedorId(db),
      nombre: nombre,
      contacto: String(datos.contacto || '').trim(),
      telefono: String(datos.telefono || '').trim(),
      email: String(datos.email || '').trim(),
      diasCredito: dias
    };
    var r = global.TotalPyME.datos.transaccion(db, function () {
      db.proveedores.push(proveedor);
      return { ok: true, proveedor: proveedor };
    });
    if (!r.ok) return r;
    return { ok: true, proveedor: proveedor };
  }

  function ordenesProveedor(db, proveedorId) {
    return db.ordenesCompra.filter(function (o) { return o.proveedorId === proveedorId; });
  }

  function porPagarProveedor(db, proveedorId) {
    return redondear(db.cuentas
      .filter(function (c) { return c.tipo === 'pagar' && c.proveedorId === proveedorId && c.estatus !== 'pagada'; })
      .reduce(function (a, c) { return a + (c.monto - (c.pagado || 0)); }, 0));
  }

  /* Historial de precios: lo recibido de cada proveedor, con fecha y
     costo. Sirve para comparar si un proveedor subió sus precios. */
  function historialPrecios(db, proveedorId) {
    var entradas = [];
    db.ordenesCompra.forEach(function (o) {
      if (o.proveedorId !== proveedorId) return;
      if (o.estatus !== 'recibida' && o.estatus !== 'parcial') return;
      o.items.forEach(function (it) {
        if ((it.recibido || 0) > 0) {
          entradas.push({
            fecha: o.fecha,
            ordenId: o.id,
            productoId: it.productoId,
            producto: nombreProducto(db, it.productoId),
            cantidad: it.recibido,
            costo: it.costo
          });
        }
      });
    });
    entradas.sort(function (a, b) { return b.fecha.localeCompare(a.fecha); });
    return entradas;
  }

  /* ---------- Render ---------- */
  function render(db) {
    dbActual = db;
    renderKpis(db);
    renderSelects(db);
    renderLineasBorrador();
    renderOrdenes(db);
    renderProveedores(db);
    renderDetalleOrden(db);
    renderDetalleProveedor(db);
  }

  function renderKpis(db) {
    var r = resumenCompras(db);
    setText('comp-kpi-pendientes', String(r.ordenesPendientes));
    setText('comp-kpi-por-recibir', fmt(r.porRecibir));
    setText('comp-kpi-por-pagar', fmt(r.porPagar));
    setText('comp-kpi-proveedores', String(r.proveedores));
  }

  function renderSelects(db) {
    var selProv = document.getElementById('comp-proveedor');
    if (selProv) {
      selProv.innerHTML = '<option value="">— Elige un proveedor —</option>' +
        db.proveedores.map(function (p) {
          return '<option value="' + escapar(p.id) + '">' + escapar(p.nombre) + '</option>';
        }).join('');
    }
    var selProd = document.getElementById('comp-producto');
    if (selProd) {
      selProd.innerHTML = db.productos.map(function (p) {
        return '<option value="' + escapar(p.id) + '">' + escapar(p.nombre) + ' · ' + escapar(p.sku) +
          ' · stock ' + escapar(p.stock) + ' · costo ' + fmt(p.costo) + '</option>';
      }).join('');
    }
  }

  function renderLineasBorrador() {
    var tbody = document.getElementById('comp-lineas-cuerpo');
    if (!tbody) return;
    if (lineasBorrador.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="vacio">Sin líneas todavía. Agrega productos a la orden.</td></tr>';
    } else {
      tbody.innerHTML = lineasBorrador.map(function (l, i) {
        var prod = dbActual ? dbActual.productos.find(function (p) { return p.id === l.productoId; }) : null;
        return '<tr><td><strong>' + escapar(prod ? prod.nombre : l.productoId) + '</strong></td>' +
          '<td class="num">' + escapar(l.cantidad) + '</td>' +
          '<td class="num">' + fmt(l.costo) + '</td>' +
          '<td class="num"><strong>' + fmt(l.cantidad * l.costo) + '</strong></td>' +
          '<td><button class="boton secundario pequeno" type="button" data-accion="quitar-linea" data-indice="' + i + '">Quitar</button></td></tr>';
      }).join('');
      tbody.querySelectorAll('button[data-accion="quitar-linea"]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          lineasBorrador.splice(parseInt(btn.dataset.indice, 10), 1);
          renderLineasBorrador();
        });
      });
    }
    setText('comp-lineas-total', fmt(totalLineas(lineasBorrador)));
  }

  function ordenesFiltradas(db) {
    var lista = (db.ordenesCompra || []).slice().sort(function (a, b) {
      return b.fecha.localeCompare(a.fecha) || b.id.localeCompare(a.id);
    });
    if (filtroEstatus !== 'todas') lista = lista.filter(function (o) { return o.estatus === filtroEstatus; });
    return lista;
  }

  function renderOrdenes(db) {
    var tbody = document.getElementById('comp-ordenes-cuerpo');
    if (!tbody) return;
    var lista = ordenesFiltradas(db);
    var contador = document.getElementById('comp-ordenes-contador');
    if (contador) contador.textContent = lista.length + ' de ' + (db.ordenesCompra || []).length + ' órdenes';
    if (lista.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="vacio">No hay órdenes con ese estatus.</td></tr>';
      return;
    }
    tbody.innerHTML = lista.map(function (o) {
      var recibidas = o.items.reduce(function (a, it) { return a + (it.recibido || 0); }, 0);
      var pedidas = o.items.reduce(function (a, it) { return a + (it.cantidad || 0); }, 0);
      return '<tr' + (o.id === ordenSeleccionada ? ' class="fila-seleccionada"' : '') + '>' +
        '<td><strong>' + escapar(o.id) + '</strong></td>' +
        '<td>' + escapar(nombreProveedor(db, o.proveedorId)) + '</td>' +
        '<td>' + escapar(o.fecha) + '</td>' +
        '<td>' + escapar(o.fechaEsperada || '—') + '</td>' +
        '<td><span class="insignia ' + ESTATUS_CLASE[o.estatus] + '">' + ESTATUS_TEXTO[o.estatus] + '</span></td>' +
        '<td class="num"><strong>' + fmt(o.total) + '</strong><br><span class="muted">' + escapar(recibidas) + ' / ' + escapar(pedidas) + ' recibidas</span></td>' +
        '<td><button class="boton secundario pequeno" type="button" data-accion="ver-orden" data-id="' + escapar(o.id) + '">Ver / Recibir</button></td>' +
        '</tr>';
    }).join('');
    tbody.querySelectorAll('button[data-accion="ver-orden"]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        ordenSeleccionada = btn.dataset.id;
        renderOrdenes(dbActual);
        renderDetalleOrden(dbActual);
      });
    });
  }

  function renderDetalleOrden(db) {
    var cont = document.getElementById('comp-detalle');
    if (!cont) return;
    var orden = (db.ordenesCompra || []).find(function (o) { return o.id === ordenSeleccionada; });
    if (!orden) {
      cont.innerHTML = '<p class="vacio">Selecciona una orden en la tabla para verla y recibirla.</p>';
      return;
    }
    var puedeRecibir = orden.estatus === 'enviada' || orden.estatus === 'parcial';
    var filas = orden.items.map(function (it) {
      var prod = db.productos.find(function (p) { return p.id === it.productoId; });
      var pendiente = (it.cantidad || 0) - (it.recibido || 0);
      return '<tr><td><strong>' + escapar(nombreProducto(db, it.productoId)) + '</strong><br>' +
        '<span class="muted">' + escapar(prod ? prod.sku : '') + ' · stock actual: ' + escapar(prod ? prod.stock : '—') + '</span></td>' +
        '<td class="num">' + escapar(it.cantidad) + '</td>' +
        '<td class="num">' + fmt(it.costo) + '</td>' +
        '<td class="num">' + escapar(it.recibido || 0) + '</td>' +
        '<td class="num">' + (puedeRecibir && pendiente > 0
          ? '<input class="comp-recibir" type="number" min="0" max="' + escapar(pendiente) + '" step="1" value="0" data-id="' + escapar(it.productoId) + '" aria-label="Cantidad a recibir">'
          : '<span class="muted">—</span>') + '</td>' +
        '<td class="num"><strong>' + fmt(it.cantidad * it.costo) + '</strong></td></tr>';
    }).join('');
    cont.innerHTML =
      '<h3><span class="h-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4L10 21l-2-1.4L6 21V3Z"/><path d="M9 8h6M9 12h6"/></svg></span>Orden ' + escapar(orden.id) + ' — ' + escapar(nombreProveedor(db, orden.proveedorId)) + '</h3>' +
      '<p class="muted">Pedido: ' + escapar(orden.fecha) + ' · Esperada: ' + escapar(orden.fechaEsperada || '—') +
      ' · <span class="insignia ' + ESTATUS_CLASE[orden.estatus] + '">' + ESTATUS_TEXTO[orden.estatus] + '</span>' +
      ' · Total: <strong>' + fmt(orden.total) + '</strong></p>' +
      '<div class="tabla-wrap"><table><thead><tr><th>Producto</th><th class="num">Pedida</th><th class="num">Costo</th><th class="num">Recibida</th><th class="num">Recibir ahora</th><th class="num">Importe</th></tr></thead>' +
      '<tbody>' + filas + '</tbody></table></div>' +
      '<p style="margin-top:14px">' +
      (puedeRecibir ? '<button class="boton dorado" id="btn-comp-recibir" type="button">Registrar recepción</button> ' : '') +
      (orden.estatus === 'borrador' ? '<button class="boton dorado" id="btn-comp-enviar" type="button">Enviar al proveedor</button> ' : '') +
      ((orden.estatus === 'borrador' || orden.estatus === 'enviada') ? '<button class="boton secundario" id="btn-comp-cancelar" type="button">Cancelar orden</button> ' : '') +
      '<span id="comp-detalle-mensaje" style="margin-left:10px; font-weight:600"></span></p>' +
      (puedeRecibir ? '<p class="muted">Al recibir, el stock y el costo promedio se actualizan solos y se genera la cuenta por pagar con el plazo de crédito del proveedor.</p>' : '');
    var btnRecibir = document.getElementById('btn-comp-recibir');
    if (btnRecibir) btnRecibir.addEventListener('click', function () {
      var recepciones = {};
      cont.querySelectorAll('.comp-recibir').forEach(function (input) {
        recepciones[input.dataset.id] = parseInt(input.value, 10) || 0;
      });
      var r = recibirOrden(dbActual, orden.id, recepciones);
      var msg = document.getElementById('comp-detalle-mensaje');
      if (msg) {
        msg.textContent = r.ok
          ? 'Recepción registrada: ' + fmt(r.monto) + ' en mercancía. Cuenta por pagar ' + r.cuenta.id + ' (vence ' + r.cuenta.vencimiento + ').'
          : r.errores.join(' ');
        msg.style.color = r.ok ? '#1E7A4C' : '#B3261E';
      }
      render(dbActual);
      if (global.TotalPyME.panel) global.TotalPyME.panel.render(dbActual);
      if (global.TotalPyME.inventario) global.TotalPyME.inventario.render(dbActual);
    });
    var btnEnviar = document.getElementById('btn-comp-enviar');
    if (btnEnviar) btnEnviar.addEventListener('click', function () {
      var r = enviarOrden(dbActual, orden.id);
      var msg = document.getElementById('comp-detalle-mensaje');
      if (msg) {
        msg.textContent = r.ok ? 'Orden enviada al proveedor.' : r.errores.join(' ');
        msg.style.color = r.ok ? '#1E7A4C' : '#B3261E';
      }
      render(dbActual);
    });
    var btnCancelar = document.getElementById('btn-comp-cancelar');
    if (btnCancelar) btnCancelar.addEventListener('click', function () {
      var r = cancelarOrden(dbActual, orden.id);
      var msg = document.getElementById('comp-detalle-mensaje');
      if (msg) {
        msg.textContent = r.ok ? 'Orden cancelada.' : r.errores.join(' ');
        msg.style.color = r.ok ? '#1E7A4C' : '#B3261E';
      }
      render(dbActual);
    });
  }

  function renderProveedores(db) {
    var tbody = document.getElementById('comp-proveedores-cuerpo');
    if (!tbody) return;
    tbody.innerHTML = db.proveedores.map(function (p) {
      var pendientes = ordenesProveedor(db, p.id).filter(function (o) {
        return o.estatus === 'borrador' || o.estatus === 'enviada' || o.estatus === 'parcial';
      }).length;
      return '<tr' + (p.id === proveedorSeleccionado ? ' class="fila-seleccionada"' : '') + '>' +
        '<td><strong>' + escapar(p.nombre) + '</strong><br><span class="muted">' + escapar(p.contacto || '—') + '</span></td>' +
        '<td>' + escapar(p.telefono || '—') + '</td>' +
        '<td class="num">' + escapar(p.diasCredito) + ' días</td>' +
        '<td class="num">' + pendientes + '</td>' +
        '<td class="num"><strong>' + fmt(porPagarProveedor(db, p.id)) + '</strong></td>' +
        '<td><button class="boton secundario pequeno" type="button" data-accion="ver-proveedor" data-id="' + escapar(p.id) + '">Ver</button></td>' +
        '</tr>';
    }).join('');
    tbody.querySelectorAll('button[data-accion="ver-proveedor"]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        proveedorSeleccionado = btn.dataset.id;
        renderProveedores(dbActual);
        renderDetalleProveedor(dbActual);
      });
    });
  }

  function renderDetalleProveedor(db) {
    var cont = document.getElementById('comp-proveedor-detalle');
    if (!cont) return;
    var p = db.proveedores.find(function (x) { return x.id === proveedorSeleccionado; });
    if (!p) {
      cont.innerHTML = '<p class="vacio">Selecciona un proveedor para ver sus órdenes y su historial de precios.</p>';
      return;
    }
    var ordenes = ordenesProveedor(db, p.id);
    var historial = historialPrecios(db, p.id);
    cont.innerHTML =
      '<h3><span class="h-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.4"/><path d="M2.8 19.8c.8-3.1 3.3-4.8 6.2-4.8s5.4 1.7 6.2 4.8"/></svg></span>' + escapar(p.nombre) + '</h3>' +
      '<p class="muted">' + escapar(p.contacto || '') + ' · ' + escapar(p.telefono || '') + ' · ' + escapar(p.email || '') +
      ' · Crédito: ' + escapar(p.diasCredito) + ' días · Por pagar: <strong>' + fmt(porPagarProveedor(db, p.id)) + '</strong></p>' +
      '<h4>Órdenes con este proveedor</h4>' +
      (ordenes.length === 0 ? '<p class="vacio">Sin órdenes todavía.</p>' :
        '<div class="tabla-wrap"><table><thead><tr><th>Folio</th><th>Fecha</th><th>Estatus</th><th class="num">Total</th></tr></thead><tbody>' +
        ordenes.map(function (o) {
          return '<tr><td><strong>' + escapar(o.id) + '</strong></td><td>' + escapar(o.fecha) + '</td>' +
            '<td><span class="insignia ' + ESTATUS_CLASE[o.estatus] + '">' + ESTATUS_TEXTO[o.estatus] + '</span></td>' +
            '<td class="num">' + fmt(o.total) + '</td></tr>';
        }).join('') + '</tbody></table></div>') +
      '<h4>Historial de precios recibidos</h4>' +
      (historial.length === 0 ? '<p class="vacio">Aún no hay recepciones de este proveedor. Aquí verás a qué precio te vendió cada producto y cuándo.</p>' :
        '<div class="tabla-wrap"><table><thead><tr><th>Fecha</th><th>Producto</th><th class="num">Cantidad</th><th class="num">Costo</th><th>Orden</th></tr></thead><tbody>' +
        historial.slice(0, 20).map(function (h) {
          return '<tr><td>' + escapar(h.fecha) + '</td><td>' + escapar(h.producto) + '</td>' +
            '<td class="num">' + escapar(h.cantidad) + '</td><td class="num"><strong>' + fmt(h.costo) + '</strong></td>' +
            '<td>' + escapar(h.ordenId) + '</td></tr>';
        }).join('') + '</tbody></table></div>');
  }

  /* ---------- PLUS: vista previa del pedido sugerido ---------- */
  function mostrarSugerido(db) {
    var cont = document.getElementById('comp-sugerido-detalle');
    var btnCrear = document.getElementById('btn-sugerido-crear');
    if (!cont) return;
    var sugerencias = pedidoSugerido(db);
    if (sugerencias.length === 0) {
      cont.innerHTML = '<p class="vacio">No hay productos con stock bajo. Nada que pedir por ahora.</p>';
      if (btnCrear) btnCrear.style.display = 'none';
      return;
    }
    cont.innerHTML = sugerencias.map(function (s) {
      return '<h4>' + escapar(s.proveedor) + ' — ' + fmt(s.total) + '</h4>' +
        '<div class="tabla-wrap"><table><thead><tr><th>Producto</th><th class="num">Stock</th><th class="num">Mínimo</th><th class="num">A pedir</th><th class="num">Costo</th><th class="num">Importe</th></tr></thead><tbody>' +
        s.lineas.map(function (l) {
          return '<tr><td><strong>' + escapar(l.producto.nombre) + '</strong></td>' +
            '<td class="num">' + escapar(l.producto.stock) + '</td>' +
            '<td class="num">' + escapar(l.producto.stockMin) + '</td>' +
            '<td class="num"><strong>' + escapar(l.cantidad) + '</strong></td>' +
            '<td class="num">' + fmt(l.costo) + '</td>' +
            '<td class="num">' + fmt(l.cantidad * l.costo) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }).join('') +
    '<p class="muted">La cantidad sugerida es la justa para llegar al doble del stock mínimo de cada producto.</p>';
    if (btnCrear) btnCrear.style.display = '';
  }

  /* ---------- Conexión de controles ---------- */
  function conectar(db) {
    dbActual = db;
    var btnVerSugerido = document.getElementById('btn-sugerido-ver');
    if (btnVerSugerido) btnVerSugerido.addEventListener('click', function () {
      mostrarSugerido(dbActual);
      var btnCrear = document.getElementById('btn-sugerido-crear');
      if (btnCrear) btnCrear.textContent = 'Crear las órdenes sugeridas';
    });
    var btnCrearSugerido = document.getElementById('btn-sugerido-crear');
    if (btnCrearSugerido) btnCrearSugerido.addEventListener('click', function () {
      var r = crearOrdenesSugeridas(dbActual);
      var resumen = document.getElementById('comp-sugerido-resumen');
      if (resumen) {
        resumen.textContent = r.ok
          ? 'Se crearon ' + r.ordenes.length + ' órdenes en borrador: ' + r.ordenes.map(function (o) { return o.id; }).join(', ') + '. Revísalas y envíalas cuando quieras.'
          : r.errores.join(' ');
        resumen.style.color = r.ok ? '#1E7A4C' : '#B3261E';
      }
      render(dbActual);
    });

    var filtro = document.getElementById('comp-filtro-estatus');
    if (filtro) filtro.addEventListener('change', function () {
      filtroEstatus = filtro.value;
      renderOrdenes(dbActual);
    });

    var selProducto = document.getElementById('comp-producto');
    var inputCosto = document.getElementById('comp-costo');
    if (selProducto && inputCosto) selProducto.addEventListener('change', function () {
      var prod = dbActual.productos.find(function (p) { return p.id === selProducto.value; });
      if (prod) inputCosto.value = prod.costo.toFixed(2);
    });

    var btnAgregarLinea = document.getElementById('btn-comp-linea-agregar');
    if (btnAgregarLinea) btnAgregarLinea.addEventListener('click', function () {
      var prodId = selProducto ? selProducto.value : '';
      var cantidad = parseInt((document.getElementById('comp-cantidad') || {}).value, 10) || 0;
      var costo = parseFloat((document.getElementById('comp-costo') || {}).value) || 0;
      var msg = document.getElementById('comp-orden-mensaje');
      function avisar(texto, esError) {
        if (msg) { msg.textContent = texto; msg.style.color = esError ? '#B3261E' : '#1E7A4C'; }
      }
      if (!prodId) { avisar('Elige un producto.', true); return; }
      if (cantidad < 1) { avisar('La cantidad debe ser 1 o más.', true); return; }
      if (costo < 0) { avisar('El costo no puede ser negativo.', true); return; }
      /* SEGURIDAD: topes anti-hacker — cantidades y costos gigantes
         se rechazan, no se guardan. */
      if (!isFinite(cantidad) || cantidad > global.TotalPyME.datos.MAX_CANTIDAD) { avisar('La cantidad excede el máximo permitido (' + global.TotalPyME.datos.MAX_CANTIDAD.toLocaleString('es-MX') + ').', true); return; }
      if (!isFinite(costo) || costo > global.TotalPyME.datos.MAX_MONTO) { avisar('El costo excede el máximo permitido ($' + global.TotalPyME.datos.MAX_MONTO.toLocaleString('es-MX') + ').', true); return; }
      var existente = lineasBorrador.find(function (l) { return l.productoId === prodId; });
      if (existente) {
        existente.cantidad += cantidad;
        existente.costo = costo;
      } else {
        lineasBorrador.push({ productoId: prodId, cantidad: cantidad, costo: costo });
      }
      avisar('', false);
      renderLineasBorrador();
    });

    var btnGuardar = document.getElementById('btn-comp-guardar');
    if (btnGuardar) btnGuardar.addEventListener('click', function () {
      var proveedorId = (document.getElementById('comp-proveedor') || {}).value || '';
      var fechaEsperada = (document.getElementById('comp-fecha-esperada') || {}).value || '';
      var r = crearOrden(dbActual, { proveedorId: proveedorId, fechaEsperada: fechaEsperada, lineas: lineasBorrador });
      var msg = document.getElementById('comp-orden-mensaje');
      if (msg) {
        msg.textContent = r.ok ? 'Orden ' + r.orden.id + ' guardada en borrador.' : r.errores.join(' ');
        msg.style.color = r.ok ? '#1E7A4C' : '#B3261E';
      }
      if (r.ok) {
        lineasBorrador = [];
        ordenSeleccionada = r.orden.id;
        render(dbActual);
      }
    });

    var btnAltaProv = document.getElementById('btn-comp-prov-alta');
    if (btnAltaProv) btnAltaProv.addEventListener('click', function () {
      var r = altaProveedor(dbActual, {
        nombre: (document.getElementById('comp-prov-nombre') || {}).value,
        contacto: (document.getElementById('comp-prov-contacto') || {}).value,
        telefono: (document.getElementById('comp-prov-telefono') || {}).value,
        email: (document.getElementById('comp-prov-email') || {}).value,
        diasCredito: (document.getElementById('comp-prov-dias') || {}).value
      });
      var msg = document.getElementById('comp-prov-mensaje');
      if (msg) {
        msg.textContent = r.ok ? 'Proveedor "' + r.proveedor.nombre + '" dado de alta.' : r.errores.join(' ');
        msg.style.color = r.ok ? '#1E7A4C' : '#B3261E';
      }
      if (r.ok) {
        ['comp-prov-nombre', 'comp-prov-contacto', 'comp-prov-telefono', 'comp-prov-email', 'comp-prov-dias']
          .forEach(function (id) { var el = document.getElementById(id); if (el) el.value = ''; });
        render(dbActual);
      }
    });
  }

  global.TotalPyME = global.TotalPyME || {};
  global.TotalPyME.compras = {
    render: render,
    conectar: conectar,
    resumenCompras: resumenCompras,
    enTransito: enTransito,
    pedidoSugerido: pedidoSugerido,
    crearOrdenesSugeridas: crearOrdenesSugeridas,
    crearOrden: crearOrden,
    enviarOrden: enviarOrden,
    cancelarOrden: cancelarOrden,
    recibirOrden: recibirOrden,
    altaProveedor: altaProveedor,
    ordenesProveedor: ordenesProveedor,
    porPagarProveedor: porPagarProveedor,
    historialPrecios: historialPrecios,
    obtenerLineasBorrador: function () { return lineasBorrador; },
    limpiarLineasBorrador: function () { lineasBorrador = []; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
