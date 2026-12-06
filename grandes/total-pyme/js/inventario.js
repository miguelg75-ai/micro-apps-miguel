/* ============================================================
   TotalPyME — js/inventario.js
   Módulo Inventario: tabla con buscador, filtro por categoría,
   alta de producto, editar stock, alerta visual de stock bajo
   y valor total del inventario.
   ============================================================ */
(function (global) {
  'use strict';

  var filtroTexto = '';
  var filtroCategoria = 'todas';

  function render(db) {
    renderCategorias(db);
    renderTabla(db);
    renderValorTotal(db);
  }

  /* ---------- Filtro de categorías ---------- */
  function renderCategorias(db) {
    var select = document.getElementById('filtro-categoria');
    if (!select) return;
    var categorias = [];
    db.productos.forEach(function (p) {
      if (categorias.indexOf(p.categoria) === -1) categorias.push(p.categoria);
    });
    categorias.sort();
    var actual = select.value || filtroCategoria;
    select.innerHTML = '<option value="todas">Todas las categorías</option>' +
      categorias.map(function (c) {
        return '<option value="' + escapar(c) + '"' + (c === actual ? ' selected' : '') + '>' + escapar(c) + '</option>';
      }).join('');
    filtroCategoria = actual;
  }

  /* ---------- Tabla ---------- */
  function productosFiltrados(db) {
    var texto = filtroTexto.trim().toLowerCase();
    return db.productos.filter(function (p) {
      var porCategoria = filtroCategoria === 'todas' || p.categoria === filtroCategoria;
      if (!porCategoria) return false;
      if (!texto) return true;
      return (p.nombre + ' ' + p.sku + ' ' + p.categoria).toLowerCase().indexOf(texto) !== -1;
    });
  }

  function renderTabla(db) {
    var tbody = document.getElementById('inventario-cuerpo');
    if (!tbody) return;
    var lista = productosFiltrados(db);
    var contador = document.getElementById('inventario-contador');
    if (contador) contador.textContent = lista.length + ' de ' + db.productos.length + ' productos';

    if (lista.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" class="vacio">No hay productos que coincidan con la búsqueda.</td></tr>';
      return;
    }
    var fmt = global.TotalPyME.app.formatoMXN;
    tbody.innerHTML = lista.map(function (p) {
      var bajo = p.stock <= p.stockMin;
      var margen = p.precio > 0 ? Math.round((p.precio - p.costo) / p.precio * 100) : 0;
      return '<tr' + (bajo ? ' class="stock-bajo"' : '') + '>' +
        '<td><strong>' + escapar(p.sku) + '</strong></td>' +
        '<td>' + escapar(p.nombre) + '</td>' +
        '<td>' + escapar(p.categoria) + '</td>' +
        '<td class="num">' + fmt(p.costo) + '</td>' +
        '<td class="num">' + fmt(p.precio) + '</td>' +
        '<td class="num"><strong>' + escapar(p.stock) + '</strong> ' + escapar(p.unidad) +
          (bajo ? ' <span class="insignia rojo">Stock bajo</span>' : '') + '</td>' +
        '<td class="num">' + fmt(p.costo * p.stock) + '</td>' +
        '<td><button class="boton secundario pequeno" data-accion="stock" data-id="' + escapar(p.id) + '"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:3px"><path d="M4 20l1-4L16.5 4.5a2.12 2.12 0 0 1 3 3L8 19l-4 1Z"/></svg>Stock</button></td>' +
        '</tr>';
    }).join('');

    // Botones "Stock" (editar existencias)
    tbody.querySelectorAll('button[data-accion="stock"]').forEach(function (btn) {
      btn.addEventListener('click', function () { editarStock(db, btn.dataset.id); });
    });
  }

  /* ---------- Valor total del inventario ---------- */
  function renderValorTotal(db) {
    var fmt = global.TotalPyME.app.formatoMXN;
    var valorCosto = db.productos.reduce(function (a, p) { return a + p.costo * p.stock; }, 0);
    var valorVenta = db.productos.reduce(function (a, p) { return a + p.precio * p.stock; }, 0);
    var bajos = db.productos.filter(function (p) { return p.stock <= p.stockMin; }).length;
    setText('inventario-valor-costo', fmt(valorCosto));
    setText('inventario-valor-venta', fmt(valorVenta));
    setText('inventario-utilidad-potencial', fmt(valorVenta - valorCosto));
    setText('inventario-stock-bajo', String(bajos));
  }

  function setText(id, texto) {
    var el = document.getElementById(id);
    if (el) el.textContent = texto;
  }

  /* ---------- Alta de producto ---------- */
  function altaProducto(db) {
    var nombre = valor('nuevo-nombre');
    var sku = valor('nuevo-sku');
    var categoria = valor('nuevo-categoria');
    var costo = parseFloat(valor('nuevo-costo')) || 0;
    var precio = parseFloat(valor('nuevo-precio')) || 0;
    var stock = parseInt(valor('nuevo-stock'), 10) || 0;
    var stockMin = parseInt(valor('nuevo-stockmin'), 10) || 0;
    var unidad = valor('nuevo-unidad') || 'pza';

    var mensaje = document.getElementById('alta-mensaje');
    function avisar(texto, esError) {
      if (mensaje) {
        mensaje.textContent = texto;
        mensaje.style.color = esError ? '#B3261E' : '#1E7A4C';
      }
    }

    if (!nombre) { avisar('Falta el nombre del producto.', true); return false; }
    if (!sku) { avisar('Falta el SKU (código).', true); return false; }
    if (db.productos.some(function (p) { return p.sku.toLowerCase() === sku.toLowerCase(); })) {
      avisar('Ya existe un producto con el SKU ' + sku + '.', true);
      return false;
    }
    if (precio <= 0) { avisar('El precio de venta debe ser mayor a $0.', true); return false; }
    if (costo < 0) { avisar('El costo no puede ser negativo.', true); return false; }
    /* SEGURIDAD: topes anti-hacker — montos y cantidades gigantes
       (1e15, 999999999999) se rechazan, no se guardan. */
    var MAX_MONTO = global.TotalPyME.datos.MAX_MONTO;
    var MAX_CANTIDAD = global.TotalPyME.datos.MAX_CANTIDAD;
    if (!isFinite(precio) || precio > MAX_MONTO) { avisar('El precio de venta excede el máximo permitido ($' + MAX_MONTO.toLocaleString('es-MX') + ').', true); return false; }
    if (!isFinite(costo) || costo > MAX_MONTO) { avisar('El costo excede el máximo permitido ($' + MAX_MONTO.toLocaleString('es-MX') + ').', true); return false; }
    if (!isFinite(stock) || stock > MAX_CANTIDAD) { avisar('El stock inicial excede el máximo permitido (' + MAX_CANTIDAD.toLocaleString('es-MX') + ').', true); return false; }
    if (!isFinite(stockMin) || stockMin > MAX_CANTIDAD) { avisar('El stock mínimo excede el máximo permitido (' + MAX_CANTIDAD.toLocaleString('es-MX') + ').', true); return false; }
    /* Frente P0 #7 / ERP-014: ni el stock inicial ni el mínimo
       pueden ser negativos. */
    if (isNaN(stock) || stock < 0) { avisar('El stock inicial no puede ser negativo.', true); return false; }
    if (isNaN(stockMin) || stockMin < 0) { avisar('El stock mínimo no puede ser negativo.', true); return false; }

    var maxId = db.productos.reduce(function (m, p) {
      var n = parseInt(String(p.id).replace(/\D/g, ''), 10) || 0;
      return Math.max(m, n);
    }, 0);
    var nuevo = {
      id: 'P' + String(maxId + 1).padStart(3, '0'),
      sku: sku,
      nombre: nombre,
      categoria: categoria || 'General',
      costo: costo,
      precio: precio,
      stock: stock,
      stockMin: stockMin,
      unidad: unidad
    };
    var r = global.TotalPyME.datos.transaccion(db, function () {
      db.productos.push(nuevo);
      return { ok: true };
    });
    if (!r.ok) {
      avisar('No se pudo guardar el producto: ' + r.errores.join(' '), true);
      return false;
    }

    ['nuevo-nombre', 'nuevo-sku', 'nuevo-costo', 'nuevo-precio', 'nuevo-stock', 'nuevo-stockmin']
      .forEach(function (id) { var el = document.getElementById(id); if (el) el.value = ''; });
    avisar('Producto "' + nombre + '" agregado al inventario.', false);
    render(db);
    return true;
  }

  function valor(id) {
    var el = document.getElementById(id);
    return el ? el.value.trim() : '';
  }

  /* ---------- Editar stock ---------- */
  function editarStock(db, productoId) {
    var p = db.productos.find(function (x) { return x.id === productoId; });
    if (!p) return;
    var nuevo = window.prompt('Nuevo stock para "' + p.nombre + '" (actual: ' + p.stock + ' ' + p.unidad + '):', String(p.stock));
    if (nuevo === null) return; // Cancelado
    var cantidad = parseInt(nuevo, 10);
    if (isNaN(cantidad) || cantidad < 0) {
      window.alert('Cantidad no válida. El stock debe ser un número entero mayor o igual a 0.');
      return;
    }
    /* SEGURIDAD: tope anti-hacker para el stock. */
    if (!isFinite(cantidad) || cantidad > global.TotalPyME.datos.MAX_CANTIDAD) {
      window.alert('Cantidad no válida. El stock no puede ser mayor a ' + global.TotalPyME.datos.MAX_CANTIDAD.toLocaleString('es-MX') + '.');
      return;
    }
    /* transaccion() revierte la memoria si el guardado falla. */
    var r = global.TotalPyME.datos.transaccion(db, function () {
      p.stock = cantidad;
      return { ok: true };
    });
    if (!r.ok) {
      window.alert('No se pudo guardar el cambio de stock: ' + r.errores.join(' '));
      return;
    }
    render(db);
    if (global.TotalPyME.panel) global.TotalPyME.panel.render(db);
  }

  function escapar(texto) {
    return String(texto == null ? '' : texto)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* ---------- Conexión de controles (se llama al cargar) ---------- */
  function conectar(db) {
    var buscador = document.getElementById('buscador-inventario');
    if (buscador) buscador.addEventListener('input', function () {
      filtroTexto = buscador.value;
      renderTabla(db);
    });
    var filtro = document.getElementById('filtro-categoria');
    if (filtro) filtro.addEventListener('change', function () {
      filtroCategoria = filtro.value;
      renderTabla(db);
    });
    var btnAlta = document.getElementById('btn-alta-producto');
    if (btnAlta) btnAlta.addEventListener('click', function () { altaProducto(db); });
  }

  global.TotalPyME = global.TotalPyME || {};
  global.TotalPyME.inventario = {
    render: render,
    conectar: conectar,
    altaProducto: altaProducto,
    editarStock: editarStock,
    productosFiltrados: productosFiltrados
  };
})(typeof window !== 'undefined' ? window : globalThis);
