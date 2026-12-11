const fs = require('fs');
const path = require('path');
const marca = require('./marca');

const esc = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ver = f => { try { return Math.round(fs.statSync(path.join(__dirname, 'public', f)).mtimeMs); } catch (e) { return 0; } };
const V_CSS = ver('tc.css'), V_JS = ver('tc.js');

// Barra superior: cinco secciones agrupadas por tarea. [clave, ruta, texto]. Las URL de las páginas no cambian.
const SECCIONES = [['hoy', '/resumen', 'Hoy'], ['operacion', '/agenda', 'Operación'], ['clientes', '/cartera/clientes', 'Clientes'],
  ['equipo', '/directorio/empleados', 'Equipo'], ['cartera', '/cartera', 'Cartera']];
// Sub-pestañas de cada sección: [clave, ruta, texto, conserva ?mes=]
const SUBS = {
  operacion: [['agenda', '/agenda', 'Agenda', false], ['pendientes', '/pendientes', 'Pendientes', false]],
  clientes: [['cobros', '/cartera/clientes', 'Cobros por cliente', true], ['calidad', '/cartera/calidad', 'Calidad', false], ['directorio', '/directorio/clientes', 'Directorio', false]],
  equipo: [['empleados', '/directorio/empleados', 'Empleados', false], ['nomina', '/nomina', 'Nómina', false]],
  cartera: [['cobros', '/cartera', 'Cobros', true], ['ingresos', '/cartera/pagos', 'Ingresos', true], ['egresos', '/cartera/egresos', 'Egresos', true], ['reportes', '/cartera/reportes', 'Reportes', false]],
};

// css: estilos propios de la pantalla (van antes de tc.css, que los complementa)
function head(titulo, css, claseBody) {
  const pie = `${marca.EMPRESA} · Plataforma desarrollada por ${marca.PRODUCTO}`;
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(titulo)} · ${esc(marca.EMPRESA)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
${css ? `<style>${css}</style>` : ''}<link rel="stylesheet" href="/static/tc.css?v=${V_CSS}"><style>body::after{content:${JSON.stringify(pie)};display:block;text-align:center;color:var(--gray);font-size:12px;margin-top:40px;}</style><script src="/static/tc.js?v=${V_JS}"></script></head><body${claseBody ? ` class="${claseBody}"` : ''}>`;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
// "2026-12-10" -> "10 de diciembre de 2026"; "2026-12" -> "diciembre de 2026" (solo para mostrar en el subtítulo)
const fechasLegibles = t => t.replace(/\b(\d{4})-(\d{2})(?:-(\d{2}))?\b/g, (m, a, me, d) => MESES[+me - 1] ? (d ? +d + ' de ' : '') + MESES[+me - 1] + ' de ' + a : m);
const mayus = t => t.charAt(0).toUpperCase() + t.slice(1);
// "Nómina — semana 2026-12-07 → 2026-12-13": lo que va después de " — " pasa a un subtítulo gris
function tituloConSub(t) {
  const i = String(t).indexOf(' — ');
  return i < 0 ? esc(t) : esc(t.slice(0, i)) + '<span class="sub">' + esc(mayus(fechasLegibles(t.slice(i + 3)))) + '</span>';
}

// titulo: texto plano (se escapa). tituloHtml: HTML ya seguro.
// seccion: clave de SECCIONES. activa: clave de la sub-pestaña (las listas la pasan; las fichas no, y usan ruta).
// ruta: migas de pan [[texto, href], …, [texto]]; el último (sin href) es la página actual.
// q: texto que queda en el buscador (solo en /buscar).
function cabecera({ titulo, tituloHtml, seccion, admin, activa, mes, ruta, q }) {
  const barra = `<header class="tc-bar"><a class="tc-brand" href="/resumen" title="Hoy"><img src="${esc(marca.LOGO_CLARO)}" alt="${esc(marca.PRODUCTO)}"></a><span class="tc-empresa">${esc(marca.EMPRESA)}</span>
<nav>${SECCIONES.map(([k, h, t]) => `<a href="${h}"${k === seccion ? ' class="act"' : ''}>${t}</a>`).join('')}</nav>
<form class="tc-buscar" method="GET" action="/buscar" role="search"><input type="search" name="q" value="${esc(q || '')}" placeholder="Buscar cliente, empleado o ID…" aria-label="Buscar cliente, empleado o ID" maxlength="100"></form>
<div class="tc-user"><span>${esc(admin)}</span><a href="/logout">Cerrar sesión</a></div></header>`;
  const tabs = activa && SUBS[seccion] ? `<div class="tc-tabs">${SUBS[seccion].map(([k, h, t, conMes]) => {
    const href = conMes && mes ? h + '?mes=' + encodeURIComponent(mes) : h;
    return `<a href="${esc(href)}"${k === activa ? ' class="act"' : ''}>${t}</a>`;
  }).join('')}</div>` : '';
  const migas = ruta && ruta.length ? `<nav class="tc-ruta" aria-label="Ruta">${ruta.map(([t, h], i) => (i ? '<span>›</span>' : '') + (h ? `<a href="${esc(h)}">${esc(t)}</a>` : `<b>${esc(t)}</b>`)).join('')}</nav>` : '';
  return `${barra}${migas}<div class="tc-titulo"><h1>${tituloHtml !== undefined ? tituloHtml : tituloConSub(titulo)}</h1></div>${tabs}`;
}

// items: [[etiqueta, valor(HTML seguro), clase opcional]]
// Una sola franja; los que están en cero quedan en gris para que resalte lo que pide atención
const esCero = v => /^[\s$–−-]*0(?:[.,]0+)?(?: h 00 min)?\s*$/.test(String(v).replace(/<[^>]*>/g, '').replace(/&minus;/g, '-'));
function kpis(items) {
  return `<div class="kps">${items.map(([et, v, cls]) => `<div class="${esCero(v) ? 'z' : (cls === 'neg' ? 'r' : cls || '')}"><span>${esc(et)}</span><b>${v}</b></div>`).join('')}</div>`;
}

// Menú ⋯ de una fila de tabla: todas las acciones del registro van aquí, en orden fijo:
// primero la principal, luego las demás, y al final (separadas y en rojo) las que deshacen.
function menuFila(items, peligro) {
  items = (items || '').trim(); peligro = (peligro || '').trim();
  if (!items && !peligro) return '';
  return `<details class="mnu"><summary class="mas" title="Acciones" aria-label="Acciones">⋯</summary><div class="mnu-l">${items}${items && peligro ? '<div class="mnu-sep"></div>' : ''}${peligro}</div></details>`;
}

module.exports = { head, cabecera, kpis, menuFila, esc };