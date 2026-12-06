/* ============================================================
   TotalPyME — js/panel.js
   Módulo Panel (Dashboard): KPI del día, top 5 productos,
   alertas de stock bajo, cobros vencidos, gráfica de ventas
   de los últimos 7 días (barras con divs),
   "Cierre de mes en 1 clic" y PLUS "Dinero parado en el almacén".
   ============================================================ */
(function (global) {
  'use strict';

  function redondear(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  /* Importe neto de una línea: su importe ya calculado si lo trae
     (ventas nuevas), o bruto menos su descuento por línea. */
  function netoLinea(it) {
    if (it.importe != null) return redondear(it.importe);
    return redondear(it.precio * it.cantidad * (1 - (it.descuento || 0) / 100));
  }
  function costoLinea(it) { return redondear(it.costo * it.cantidad); }

  /* Total NETO de la venta (frente P0 #2): el total cobrado, con
     descuentos ya restados. Las ventas viejas sin total se calculan
     de sus líneas (netoLinea). Nunca se usa el bruto. */
  function totalVenta(v) {
    if (v.total != null) return redondear(v.total);
    return redondear(v.items.reduce(function (acc, it) { return acc + netoLinea(it); }, 0));
  }
  function costoVenta(v) {
    return redondear(v.items.reduce(function (acc, it) { return acc + costoLinea(it); }, 0));
  }
  /* Utilidad bruta = total neto − costo de lo vendido. */
  function utilidadVenta(v) {
    return redondear(totalVenta(v) - costoVenta(v));
  }
  function ventasDelDia(db, fechaISO) {
    return db.ventas.filter(function (v) { return v.fecha === fechaISO; });
  }
  function ventasDelMes(db, anio, mes) {
    var prefijo = anio + '-' + String(mes).padStart(2, '0');
    return db.ventas.filter(function (v) { return v.fecha.indexOf(prefijo) === 0; });
  }

  /* ---------- Render principal ---------- */
  function render(db) {
    var datos = global.TotalPyME.datos;
    var fmt = global.TotalPyME.app.formatoMXN;
    var hoy = datos.hoyISO();
    var ventasHoy = ventasDelDia(db, hoy);

    var totalHoy = ventasHoy.reduce(function (a, v) { return a + totalVenta(v); }, 0);
    var utilidadHoy = ventasHoy.reduce(function (a, v) { return a + utilidadVenta(v); }, 0);

    var vencidas = db.cuentas.filter(function (c) {
      return c.tipo === 'cobrar' && (c.estatus === 'vencida' || (c.vencimiento < hoy && c.monto - c.pagado > 0));
    });
    var saldoVencido = vencidas.reduce(function (a, c) { return a + (c.monto - c.pagado); }, 0);

    var stockBajo = db.productos.filter(function (p) { return p.stock <= p.stockMin; });

    // KPI del día
    setText('kpi-ventas-dia', fmt(totalHoy));
    setText('kpi-ventas-dia-detalle', ventasHoy.length + (ventasHoy.length === 1 ? ' venta registrada' : ' ventas registradas'));
    setText('kpi-utilidad-dia', fmt(utilidadHoy));
    setText('kpi-utilidad-dia-detalle', totalHoy > 0
      ? 'Margen del ' + Math.round(utilidadHoy / totalHoy * 100) + '% sobre ventas del día'
      : 'Sin ventas registradas hoy');
    setText('kpi-tickets-dia', String(ventasHoy.length));
    setText('kpi-tickets-dia-detalle', ventasHoy.length > 0
      ? 'Ticket promedio: ' + fmt(totalHoy / ventasHoy.length)
      : 'Sin tickets hoy');
    setText('kpi-vencidas', fmt(saldoVencido));
    setText('kpi-vencidas-detalle', vencidas.length + (vencidas.length === 1 ? ' cuenta vencida' : ' cuentas vencidas por cobrar'));

    renderTop5(db, fmt);
    renderAlertas(stockBajo, fmt);
    renderVencidas(db, vencidas, fmt);
    renderGrafica(db, fmt);
    renderDineroParadoResumen(db);
  }

  function setText(id, texto) {
    var el = document.getElementById(id);
    if (el) el.textContent = texto;
  }

  /* ---------- Top 5 productos (últimos 7 días) ---------- */
  function renderTop5(db, fmt) {
    var desde = global.TotalPyME.datos.haceDiasISO(6);
    var acumulado = {};
    db.ventas.forEach(function (v) {
      if (v.fecha < desde) return;
      v.items.forEach(function (it) {
        if (!acumulado[it.productoId]) acumulado[it.productoId] = { unidades: 0, monto: 0 };
        acumulado[it.productoId].unidades += it.cantidad;
        acumulado[it.productoId].monto += netoLinea(it);
      });
    });
    var filas = Object.keys(acumulado).map(function (pid) {
      var prod = db.productos.find(function (p) { return p.id === pid; });
      return {
        nombre: prod ? prod.nombre : pid,
        unidades: acumulado[pid].unidades,
        monto: acumulado[pid].monto
      };
    }).sort(function (a, b) { return b.monto - a.monto; }).slice(0, 5);

    var tbody = document.getElementById('top-productos-cuerpo');
    if (!tbody) return;
    if (filas.length === 0) {
      tbody.innerHTML = '<tr><td colspan="3" class="vacio">Sin ventas en los últimos 7 días.</td></tr>';
      return;
    }
    tbody.innerHTML = filas.map(function (f, i) {
      return '<tr><td><span class="insignia dorado">#' + (i + 1) + '</span> ' + escapar(f.nombre) + '</td>' +
        '<td class="num">' + escapar(f.unidades) + '</td>' +
        '<td class="num">' + fmt(f.monto) + '</td></tr>';
    }).join('');
  }

  /* ---------- Alertas de stock bajo ---------- */
  function renderAlertas(stockBajo, fmt) {
    var ul = document.getElementById('lista-stock-bajo');
    if (!ul) return;
    var badge = document.getElementById('badge-stock-bajo');
    if (badge) badge.textContent = String(stockBajo.length);
    if (stockBajo.length === 0) {
      ul.innerHTML = '<li class="vacio">Sin alertas: todos los productos están por arriba de su stock mínimo.</li>';
      return;
    }
    ul.innerHTML = stockBajo.map(function (p) {
      return '<li><span><span class="h-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 22 20H2L12 3.5Z"/><path d="M12 10v4.5M12 17.2v.1"/></svg></span><strong>' + escapar(p.nombre) + '</strong> — quedan ' + escapar(p.stock) + ' ' + escapar(p.unidad) + ' (mín. ' + escapar(p.stockMin) + ')</span>' +
        '<span class="insignia rojo">Reponer</span></li>';
    }).join('');
  }

  /* ---------- Cobros vencidos ---------- */
  function renderVencidas(db, vencidas, fmt) {
    var tbody = document.getElementById('cobros-vencidos-cuerpo');
    if (!tbody) return;
    if (vencidas.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="vacio">Sin cobros vencidos. ¡Buen trabajo!</td></tr>';
      return;
    }
    tbody.innerHTML = vencidas.map(function (c) {
      var cliente = db.clientes.find(function (cl) { return cl.id === c.clienteId; });
      var saldo = c.monto - c.pagado;
      return '<tr><td>' + escapar(cliente ? cliente.nombre : c.clienteId) + '</td>' +
        '<td>' + escapar(c.concepto) + '</td>' +
        '<td>' + escapar(c.vencimiento) + '</td>' +
        '<td class="num"><strong>' + fmt(saldo) + '</strong></td></tr>';
    }).join('');
  }

  /* ---------- Gráfica de ventas 7 días (barras con divs) ---------- */
  function renderGrafica(db, fmt) {
    var cont = document.getElementById('grafica-ventas');
    if (!cont) return;
    var datos = global.TotalPyME.datos;
    var dias = [];
    for (var i = 6; i >= 0; i--) {
      var fecha = datos.haceDiasISO(i);
      var total = ventasDelDia(db, fecha).reduce(function (a, v) { return a + totalVenta(v); }, 0);
      dias.push({ fecha: fecha, total: total, esHoy: i === 0 });
    }
    var max = Math.max.apply(null, dias.map(function (d) { return d.total; }).concat([1]));
    cont.innerHTML = dias.map(function (d) {
      var altura = Math.max(3, Math.round(d.total / max * 130));
      return '<div class="barra-col">' +
        '<div class="barra-valor">' + fmt(d.total) + '</div>' +
        '<div class="barra' + (d.esHoy ? ' hoy' : '') + '" style="height:' + altura + 'px" title="' + d.fecha + ': ' + fmt(d.total) + '"></div>' +
        '<div class="barra-dia">' + global.TotalPyME.app.fechaCorta(d.fecha) + (d.esHoy ? ' ★' : '') + '</div>' +
        '</div>';
    }).join('');
  }

  /* ---------- PLUS: Dinero parado en el almacén ----------
     Cruza ventas con inventario: productos con stock que NO se
     vendieron en los últimos 30 días. Devuelve cuánto capital
     tienes detenido a costo y a qué precio conviene liquidar
     cada uno (10% de descuento sugerido sobre el precio actual).
     Es el plus distintivo de TotalPyME: ningún otro sistema de
     Miguel lo hace — el cierre mensual por WhatsApp ya lo tiene
     la micro-app Recibos, y el cierre de turno lo tiene el POS. */
  function dineroParado(db, dias) {
    var ventana = dias || 30;
    var desde = global.TotalPyME.datos.haceDiasISO(ventana - 1);
    var vendidos = {};
    db.ventas.forEach(function (v) {
      if (v.fecha < desde) return;
      v.items.forEach(function (it) { vendidos[it.productoId] = true; });
    });
    var lista = db.productos.filter(function (p) {
      return p.stock > 0 && !vendidos[p.id];
    }).map(function (p) {
      return {
        producto: p,
        valorCosto: p.costo * p.stock,
        valorVenta: p.precio * p.stock,
        precioLiquidacion: Math.round(p.precio * 0.9 * 100) / 100
      };
    }).sort(function (a, b) { return b.valorCosto - a.valorCosto; });
    var totalCosto = lista.reduce(function (a, x) { return a + x.valorCosto; }, 0);
    var totalVenta = lista.reduce(function (a, x) { return a + x.valorVenta; }, 0);
    var totalUnidades = lista.reduce(function (a, x) { return a + x.producto.stock; }, 0);
    return {
      dias: ventana,
      productos: lista,
      totalCosto: totalCosto,
      totalVenta: totalVenta,
      totalUnidades: totalUnidades
    };
  }

  function renderDineroParadoResumen(db) {
    var el = document.getElementById('dinero-parado-resumen');
    if (!el) return;
    var fmt = global.TotalPyME.app.formatoMXN;
    var r = dineroParado(db);
    if (r.productos.length === 0) {
      el.textContent = 'Todo se mueve: ningún producto lleva ' + r.dias + ' días sin venderse.';
      return;
    }
    el.textContent = r.productos.length + (r.productos.length === 1 ? ' producto' : ' productos') +
      ' sin ventas en ' + r.dias + ' días · ' + fmt(r.totalCosto) +
      ' parados a costo · ' + r.totalUnidades + ' unidades en el almacén.';
  }

  function generarReporteDineroParado(db) {
    var fmt = global.TotalPyME.app.formatoMXN;
    var r = dineroParado(db);
    var negocio = db.config ? db.config.nombreNegocio : 'TotalPyME';
    var lineas = [
      '💰 *DINERO PARADO EN EL ALMACÉN — TotalPyME*',
      '🏪 ' + negocio,
      '',
      'Estos productos no se vendieron en los últimos ' + r.dias + ' días y tienen tu dinero parado:',
      ''
    ];
    if (r.productos.length === 0) {
      lineas.push('✅ Ninguno: todo tu inventario se está moviendo.');
    } else {
      r.productos.forEach(function (x) {
        var p = x.producto;
        lineas.push('• ' + p.nombre + ' — ' + p.stock + ' ' + p.unidad +
          ' · costo ' + fmt(x.valorCosto) + ' · liquidar a ' + fmt(x.precioLiquidacion) + ' c/u');
      });
      lineas.push('');
      lineas.push('💰 *Total parado (a costo):* ' + fmt(r.totalCosto));
      lineas.push('📦 ' + r.totalUnidades + ' unidades en ' + r.productos.length + ' producto(s)');
      lineas.push('');
      lineas.push('Sugerencia: liquidarlos al 10% de descuento libera ' + fmt(r.totalCosto) + ' de capital.');
    }
    lineas.push('');
    lineas.push('Generado con TotalPyME 🧾');
    return lineas.join('\n');
  }

  function mostrarDineroParado(db) {
    var fmt = global.TotalPyME.app.formatoMXN;
    var r = dineroParado(db);
    var detalle = document.getElementById('dinero-parado-detalle');
    if (detalle) {
      if (r.productos.length === 0) {
        detalle.innerHTML = '<p class="vacio">Todo se mueve: ningún producto lleva ' + r.dias + ' días sin venderse.</p>';
      } else {
        detalle.innerHTML = '<div class="tabla-wrap"><table>' +
          '<thead><tr><th>Producto</th><th class="num">Stock</th><th class="num">Parado (costo)</th><th class="num">Liquidar a</th></tr></thead>' +
          '<tbody>' + r.productos.map(function (x) {
            return '<tr><td>' + escapar(x.producto.nombre) + '</td>' +
              '<td class="num">' + escapar(x.producto.stock) + ' ' + escapar(x.producto.unidad) + '</td>' +
              '<td class="num"><strong>' + fmt(x.valorCosto) + '</strong></td>' +
              '<td class="num">' + fmt(x.precioLiquidacion) + '</td></tr>';
          }).join('') + '</tbody></table></div>' +
          '<p style="margin-top:10px"><strong>Total parado a costo: ' + fmt(r.totalCosto) + '</strong> · ' +
          r.totalUnidades + ' unidades en ' + r.productos.length + ' producto(s) · ' +
          'Liquidarlos al 10% de descuento libera ese capital.</p>';
      }
    }
    var pre = document.getElementById('resumen-dinero-parado');
    if (pre) {
      pre.textContent = generarReporteDineroParado(db);
      pre.classList.add('visible');
    }
    var btnCopiar = document.getElementById('btn-copiar-dinero-parado');
    if (btnCopiar) btnCopiar.style.display = '';
    return r;
  }

  function copiarDineroParado() {
    return copiarPre('resumen-dinero-parado', 'btn-copiar-dinero-parado');
  }

  /* ---------- Cierre de mes en 1 clic ---------- */
  function generarCierreMes(db) {
    var datos = global.TotalPyME.datos;
    var fmt = global.TotalPyME.app.formatoMXN;
    var ahora = new Date();
    var anio = ahora.getFullYear();
    var mes = ahora.getMonth() + 1;
    var nombresMes = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
      'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    var nombreMes = nombresMes[mes - 1];
    var ventasMes = ventasDelMes(db, anio, mes);

    var totalVentas = ventasMes.reduce(function (a, v) { return a + totalVenta(v); }, 0);
    var totalUtilidad = ventasMes.reduce(function (a, v) { return a + utilidadVenta(v); }, 0);
    var totalCosto = totalVentas - totalUtilidad;
    var iva = db.config ? (db.config.iva || 0.16) : 0.16;
    var ivaEstimado = totalVentas * iva / (1 + iva); // IVA incluido en el precio de venta

    var hoy = datos.hoyISO();
    var porCobrar = db.cuentas.filter(function (c) { return c.tipo === 'cobrar' && c.monto - c.pagado > 0; });
    var totalPorCobrar = porCobrar.reduce(function (a, c) { return a + (c.monto - c.pagado); }, 0);
    var vencidas = porCobrar.filter(function (c) { return c.vencimiento < hoy; });
    var totalVencido = vencidas.reduce(function (a, c) { return a + (c.monto - c.pagado); }, 0);
    var porPagar = db.cuentas.filter(function (c) { return c.tipo === 'pagar' && c.monto - c.pagado > 0; });
    var totalPorPagar = porPagar.reduce(function (a, c) { return a + (c.monto - c.pagado); }, 0);

    var valorInventario = db.productos.reduce(function (a, p) { return a + p.costo * p.stock; }, 0);
    var stockBajo = db.productos.filter(function (p) { return p.stock <= p.stockMin; }).length;

    var negocio = db.config ? db.config.nombreNegocio : 'TotalPyME';

    var lineas = [
      '📊 *CIERRE DE MES — ' + nombreMes.toUpperCase() + ' ' + anio + '*',
      '🏪 ' + negocio,
      '',
      '💰 *Ventas del mes:* ' + fmt(totalVentas) + ' (' + ventasMes.length + ' ventas)',
      '📦 *Costo de lo vendido:* ' + fmt(totalCosto),
      '✅ *Utilidad bruta:* ' + fmt(totalUtilidad),
      '🧾 *IVA estimado (16% incluido):* ' + fmt(ivaEstimado),
      '',
      '💳 *Cuentas por cobrar:* ' + fmt(totalPorCobrar) + ' (' + porCobrar.length + ' pendientes)',
      '⚠️ *De ellas, vencidas:* ' + fmt(totalVencido) + ' (' + vencidas.length + ')',
      '🏦 *Cuentas por pagar:* ' + fmt(totalPorPagar) + ' (' + porPagar.length + ' pendientes)',
      '',
      '📋 *Inventario:* ' + fmt(valorInventario) + ' en almacén · ' + stockBajo + ' producto(s) con stock bajo',
      '',
      'Generado con TotalPyME 🧾'
    ];
    return lineas.join('\n');
  }

  function mostrarCierreMes(db) {
    var texto = generarCierreMes(db);
    var pre = document.getElementById('resumen-cierre-mes');
    if (pre) {
      pre.textContent = texto;
      pre.classList.add('visible');
    }
    var btnCopiar = document.getElementById('btn-copiar-cierre');
    if (btnCopiar) btnCopiar.style.display = '';
    return texto;
  }

  function copiarCierreMes() {
    return copiarPre('resumen-cierre-mes', 'btn-copiar-cierre');
  }

  /* Copia el contenido de un <pre> al portapapeles. */
  function copiarPre(idPre, idBtn) {
    var pre = document.getElementById(idPre);
    var texto = pre ? pre.textContent : '';
    if (!texto) return false;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(texto).then(function () {
        var btn = document.getElementById(idBtn);
        if (btn) btn.textContent = 'Copiado';
      });
      return true;
    }
    // Respaldo para navegadores sin portapapeles
    var ta = document.createElement('textarea');
    ta.value = texto;
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function escapar(texto) {
    return String(texto == null ? '' : texto)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  global.TotalPyME = global.TotalPyME || {};
  global.TotalPyME.panel = {
    render: render,
    totalVenta: totalVenta,
    costoVenta: costoVenta,
    utilidadVenta: utilidadVenta,
    generarCierreMes: generarCierreMes,
    mostrarCierreMes: mostrarCierreMes,
    copiarCierreMes: copiarCierreMes,
    dineroParado: dineroParado,
    generarReporteDineroParado: generarReporteDineroParado,
    mostrarDineroParado: mostrarDineroParado,
    copiarDineroParado: copiarDineroParado
  };
})(typeof window !== 'undefined' ? window : globalThis);
