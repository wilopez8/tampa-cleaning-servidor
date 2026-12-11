const { leerHoja, edadCacheSegundos } = require('./sheets');
const layout = require('./layout');
const enlaces = require('./enlaces');
const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const ESTADOS = ['Por asignar', 'Borrador', 'Enviado', 'Confirmado', 'No puede', 'En curso', 'Salida (falta cierre)', 'Finalizado', 'Cancelado'];

const esc = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const { hoy: hoyFlorida } = require('./tiempo');
function fechaValida(t) {
  return /^\d{4}-\d{2}-\d{2}$/.test(t || '') && new Date(t + 'T00:00:00Z').toISOString().slice(0, 10) === t;
}
function sumarDias(f, n) { const d = new Date(f + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function inicioSemana(f) { return sumarDias(f, -((new Date(f + 'T00:00:00Z').getUTCDay() + 6) % 7)); }
const DIAS_L = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
function fechaLarga(f) { const d = new Date(f + 'T00:00:00Z'); const t = DIAS_L[d.getUTCDay()]; return t[0].toUpperCase() + t.slice(1) + ' ' + d.getUTCDate() + ' de ' + MESES[d.getUTCMonth()] + ' de ' + d.getUTCFullYear(); }
// Un servicio = cliente + tipo en el día
const claveSrv = r => tipoDe(r) + '|' + r.Cliente;
function diaSemana(f) { return DIAS[new Date(f + 'T00:00:00Z').getUTCDay()]; }

function normalizarFecha(valor) {
  const texto = String(valor || '').trim();
  const iso = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const p = texto.split('/');
  if (p.length === 3) return `${p[2].slice(0, 4)}-${p[0].padStart(2, '0')}-${p[1].padStart(2, '0')}`;
  return texto;
}

function estadoDe(r) {
  if (r.Cancelado === 'Sí') return 'Cancelado';
  if (r.Servicio_Finalizado === 'Sí') return 'Finalizado';
  if (r.Hora_Salida_Real) return 'Salida (falta cierre)';
  if (r.Hora_Entrada_Real) return 'En curso';
  if (!String(r.Empleado || '').trim() || (!(r.Hora_Inicio && r.Hora_Fin) && !String(r.Horario || '').trim())) return 'Por asignar';
  if (r.Estado_Confirmacion === 'No puede') return 'No puede';
  if (r.Estado_Confirmacion === 'Confirmado') return 'Confirmado';
  if (r.Estado_Envio === 'Enviado') return 'Enviado';
  return 'Borrador';
}
const tipoDe = r => r.Tipo_Servicio || 'Limpieza';
const accionPendiente = r => !!r._accion;

function estadoDia(regs, fecha, hoy) {
  const activos = regs.filter(r => r._estado !== 'Cancelado' && r._estado !== 'Por asignar');
  if (!activos.length) return regs.some(r => r._estado === 'Por asignar') ? 'pendiente' : 'vacio';
  if (activos.some(r => r._estado === 'No puede' || accionPendiente(r))) return 'alerta';
  if (fecha < hoy && activos.some(r => r._estado !== 'Finalizado')) return 'alerta';
  if (activos.every(r => r._estado === 'Finalizado')) return 'ok';
  return 'pendiente';
}

// Una sola lectura (en caché) y se quedan solo las filas del rango pedido.
// Los servicios "Por asignar" (sin empleado u horario) son solo planeación: no cuentan en nómina, cartera ni reportes,
// así que se omiten salvo que se pidan con { porAsignar: true } (agenda y ficha del servicio).
async function filasDelRango(desde, hasta, opciones = {}) {
  const datos = await leerHoja('PROGRAMACION_DIARIA', { cache: true });
  if (!datos.length) return [];
  const headers = datos[0];
  const filas = [];
  for (let i = 1; i < datos.length; i++) {
    const fecha = normalizarFecha(datos[i][headers.indexOf('Fecha_Servicio')]);
    if (!fechaValida(fecha) || fecha < desde || fecha > hasta) continue;
    const r = { _fecha: fecha, _filaSheet: i + 1 };
    headers.forEach((h, j) => { r[h] = datos[i][j] === undefined ? '' : String(datos[i][j]); });
    r._estado = estadoDe(r);
    if (r._estado === 'Por asignar' && !opciones.porAsignar) continue;
    filas.push(r);
  }
  return filas;
}

async function cargarPendientes() {
  try {
    const datos = await leerHoja('PENDIENTES', { cache: true });
    if (datos.length < 2) return [];
    const h = datos[0];
    return datos.slice(1).map(f => { const p = {}; h.forEach((n, j) => { p[n] = f[j] === undefined ? '' : String(f[j]); }); return p; }).filter(p => p.ID_Pendiente);
  } catch (e) { return []; }
}

async function quejasPorServicio(ids) {
  const datos = await leerHoja('QUEJAS', { cache: true });
  const mapa = {};
  if (datos.length < 2) return mapa;
  const h = datos[0];
  const iId = h.indexOf('ID_Programacion');
  for (let i = 1; i < datos.length; i++) {
    const id = datos[i][iId];
    if (!id || !ids.has(id)) continue;
    const q = {};
    h.forEach((n, j) => { q[n] = datos[i][j] || ''; });
    (mapa[id] = mapa[id] || []).push(q);
  }
  return mapa;
}

async function cambiosPorServicio(ids) {
  const mapa = {};
  try {
    const datos = await leerHoja('CAMBIOS_PROGRAMACION', { cache: true });
    if (datos.length < 2) return mapa;
    const h = datos[0];
    const iId = h.indexOf('ID_Programacion');
    for (let i = 1; i < datos.length; i++) {
      const id = datos[i][iId];
      if (!id || !ids.has(id)) continue;
      const c = {};
      h.forEach((n, j) => { c[n] = datos[i][j] || ''; });
      (mapa[id] = mapa[id] || []).push(c);
    }
  } catch (e) { /* la hoja se crea con el primer cambio */ }
  return mapa;
}


function bloque(titulo, pares) {
  const llenos = pares.filter(([, v]) => v !== undefined && String(v).trim() !== '');
  const cuerpo = llenos.length
    ? llenos.map(([k, v]) => `<div class="par"><span>${esc(k)}</span><b>${v && v.__html ? v.__html : esc(v)}</b></div>`).join('')
    : '<div class="vacio">Sin registro</div>';
  return `<div class="bloque"><h4>${esc(titulo)}</h4>${cuerpo}</div>`;
}

function lineaDeVida(r, quejas, cambios, pends) {
  const c = (cambios || []).map(x => `${x.Fecha_Hora} · ${x.Realizado_Por}: ${x.Tipo_Cambio} — ${x.Detalle}${x.Empleado_Notificado ? ` (avisó a ${x.Empleado_Notificado}: ${x.Aviso_Enviado})` : ` (${x.Aviso_Enviado})`}`).join('\n');
  const horario = (r.Hora_Inicio && r.Hora_Fin) ? `${r.Hora_Inicio} – ${r.Hora_Fin}` : r.Horario;
  const maps = /^https?:\/\//i.test(r.Google_Maps_Link) ? { __html: `<a href="${esc(r.Google_Maps_Link)}" target="_blank" rel="noopener">Abrir mapa</a>` } : r.Google_Maps_Link;
  const q = (quejas || []).map(x => `${x.Tipo} (${x.Estado}): ${x.Descripcion}`).join('\n');
  const pv = (pends || []).map(p => `${p.ID_Pendiente} (${p.Estado}${p.Responsable ? ', ' + p.Responsable : ''}): ${p.Titulo}`).join('\n');
  return '<div class="vida">' + [
    bloque('Programación', [['ID', r.ID_Programacion], ['Horario', horario], ['Dirección', r.Direccion], ['Mapa', maps],
      ['Descripción', r.Descripcion_Servicio], ['Instrucciones', r.Instrucciones], ['Observaciones del día', r.Observaciones_Puntuales],
      ['Creado por', r.Creado_Por && `${r.Creado_Por} (${r.Fecha_Creacion})`], ['Modificado por', r.Modificado_Por && `${r.Modificado_Por} (${r.Fecha_Modificacion})`],
      ['Cancelación', r.Cancelado === 'Sí' ? (r.Motivo_Cancelacion || 'Sí') : ''],
      ['Retroactivo', r.Registro_Retroactivo === 'Sí' ? 'Sí — ' + r.Motivo_Retroactivo : ''], 
      ['Origen del registro', r.Origen_Registro] ]),
    bloque('Envío y confirmación', [['Envío', r.Estado_Envio], ['Confirmación', r.Estado_Confirmacion], ['Motivo "No puedo"', r.Motivo_No_Puede], ['Fecha/hora', r.Fecha_Hora_Confirmacion]]),
    bloque('Entrada', [['Hora', r.Hora_Entrada_Real], ['Latitud', r.Lat_Entrada], ['Longitud', r.Lon_Entrada], ['Dentro de rango', r.Dentro_Rango_Entrada]]),
    bloque('Salida', [['Hora', r.Hora_Salida_Real], ['Latitud', r.Lat_Salida], ['Longitud', r.Lon_Salida], ['Dentro de rango', r.Dentro_Rango_Salida]]),
    bloque('Cierre', [['Tareas pendientes', r.Tareas_Pendientes], ['Insumos faltantes', r.Insumos_Faltantes], ['Comentario', r.Comentario_Empleado], ['Fotos', r.Fotos_Resultado], ['Finalizado', r.Servicio_Finalizado]]),
    bloque('Inspección', [['Servicio inspeccionado', r.ID_Servicio_Inspeccionado], ['Resultado', r.Resultado_Inspeccion], ['Requiere acción correctiva', r.Requiere_Accion_Correctiva], ['Estado corrección', r.Estado_Correccion]]),
    bloque('Avisos', [['Avisos durante el servicio', r.Avisos_Durante_Servicio], ['Aviso confirmado', r.Aviso_Confirmado]]),
    bloque('Cambios posteriores al envío', [['Registro', c]]),
    bloque('Pendientes vinculados', [['Lista', pv]]),
    bloque('Quejas y dudas', [['Asociadas', q]]),
  ].join('') + '</div>';
}

const CSS = `
body{font-family:-apple-system,Arial,sans-serif;margin:0;padding:20px 28px;color:#222;background:#f6f7f9;}
a{color:#1d4ed8;text-decoration:none;}
.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;}
.nav{display:flex;gap:8px;align-items:center;margin-bottom:12px;}
.btn{background:#fff;border:1px solid #ccc;border-radius:6px;padding:7px 12px;font-size:14px;cursor:pointer;color:#222;}
.hoy{background:#2e7d32;color:#fff;border-color:#2e7d32;}
.semana{display:flex;gap:4px;align-items:stretch;margin-bottom:16px;}
.semana>.btn{display:flex;align-items:center;}
.dia{flex:1;min-width:0;height:52px;background:#fff;border:1px solid var(--line);border-radius:8px;padding:0 12px;display:flex;flex-direction:column;justify-content:center;color:var(--navy);font-size:12px;}
.dia:hover{border-color:#b9c2ca;text-decoration:none;}
.dia b{font-size:14px;font-weight:500;display:flex;align-items:center;gap:6px;} .dia span.n{color:#8a949c;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.dia .pa{color:#a35f00;}
.dia.sel{background:var(--navy);border-color:var(--navy);color:#fff;} .dia.sel span.n{color:#c3ced8;} .dia.sel .pa{color:var(--amber);}
.punto{display:inline-block;width:8px;height:8px;border-radius:50%;}
.kps{display:flex;background:#fff;border:1px solid var(--line);border-radius:12px;margin:0 0 16px;overflow-x:auto;}
.kps>*{flex:1;min-width:110px;padding:12px 16px;border-left:1px solid var(--line);color:var(--navy);}
.kps>*:first-child{border-left:0;} .kps a:hover{background:#fafbfc;text-decoration:none;}
.kps span{display:block;font-size:13px;color:var(--gray-d);} .kps b{font-size:20px;font-weight:500;font-variant-numeric:tabular-nums;}
.kps .z b{color:#c2c8cd;} .kps .a b{color:#b45309;} .kps .r b{color:#b91c1c;}
.sub{display:block;font-size:14px;font-weight:400;color:var(--gray-d);margin-top:4px;}
.vivo{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--gray-d);}
.vivo i{width:8px;height:8px;border-radius:50%;background:#22a05a;box-shadow:0 0 0 3px rgba(34,160,90,.15);}
.hr{font-family:ui-monospace,"SFMono-Regular",Consolas,monospace;font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap;}
.emp-l{display:flex;gap:16px;justify-content:space-between;max-width:210px;} .emp-l .hr{color:var(--gray-d);}
tr.srv{cursor:pointer;} .mnu>summary.mas{border:0;background:none;font-size:18px;line-height:1;padding:4px 8px;color:var(--gray-d);}
.mnu>summary.mas:hover{background:#eef1f3;}
.ok{background:#16a34a;} .pendiente{background:#eab308;} .alerta{background:#dc2626;} .vacio{background:#d1d5db;}
.aviso{background:#eef2ff;border-radius:6px;padding:8px 12px;font-size:14px;margin-bottom:12px;}
.filtros{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;}
.filtros select{padding:7px;border:1px solid #ccc;border-radius:6px;font-size:14px;}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;}
th,td{padding:9px 10px;text-align:left;font-size:14px;border-bottom:1px solid #eee;}
th{background:#f1f3f5;} .canc{text-decoration:line-through;color:#888;}
.est{padding:2px 8px;border-radius:10px;font-size:12px;background:#e5e7eb;}
.est.Finalizado{background:#bbf7d0;} .est.Cancelado{background:#e5e7eb;color:#666;} .est[class*="No"]{background:#fecaca;}
details{background:#fff;margin:0;} summary{cursor:pointer;color:#1d4ed8;font-size:13px;}
.vida{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px;padding:10px 4px;}
.bloque{background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:8px 10px;}
.bloque h4{margin:0 0 6px;font-size:13px;color:#555;}
.par{font-size:13px;margin:3px 0;white-space:pre-wrap;} .par span{color:#777;display:block;font-size:11px;}
.vacio{font-size:12px;color:#999;}
.emp-l{margin:2px 0;white-space:nowrap;}
.det-emp{margin:10px 4px 0;font-size:13px;}`;

async function paginaAgenda(query, admin) {
  const hoy = hoyFlorida();
  const fecha = fechaValida(query.fecha) ? query.fecha : hoy;
  const lunes = inicioSemana(fecha);
  const domingo = sumarDias(lunes, 6);

  const filasSemana = await filasDelRango(lunes, domingo, { porAsignar: true });
  const todosPend = await cargarPendientes();
  const porServ = {};
  todosPend.forEach(p => { if (p.ID_Programacion) (porServ[p.ID_Programacion] = porServ[p.ID_Programacion] || []).push(p); });
  filasSemana.forEach(r => {
    const l = porServ[r.ID_Programacion] || [];
    r._accion = l.some(p => p.Estado === 'Abierto') || (!l.length && r.Requiere_Accion_Correctiva === 'Sí' && r.Estado_Correccion === 'Pendiente');
  });
  const enFecha = todosPend.filter(p => {
    if (p.Estado !== 'Abierto') return false;
    const f = normalizarFecha(p.Fecha_Limite);
    return f === fecha || (fecha === hoy && fechaValida(f) && f < hoy);
  });
  const franja = enFecha.length ? `<div class="aviso" style="background:#fff7ed">📌 <b>Pendientes (${enFecha.length})</b> · <a href="/pendientes">Ver todos</a><br>${enFecha.map(p => {
    const f = normalizarFecha(p.Fecha_Limite);
    return `${enlaces.pendiente(p.ID_Pendiente)} — ${esc(p.Titulo)} · ${enlaces.empleado(p.Responsable, { fecha })}${p.ID_Programacion ? ' · servicio ' + enlaces.servicio(p.ID_Programacion) : ''}${p.Hora_Inicio ? ' · ' + esc(p.Hora_Inicio) : ''}${fechaValida(f) && f < hoy ? ' · <b>vencido</b>' : ''}`;
  }).join('<br>')}</div>` : '';

  const delDia = filasSemana.filter(r => r._fecha === fecha);
  const quejas = await quejasPorServicio(new Set(delDia.map(r => r.ID_Programacion)));
  const cambios = await cambiosPorServicio(new Set(delDia.map(r => r.ID_Programacion)));

  // Filtros (las opciones salen de las filas del día)
  const f = { cliente: query.cliente || '', empleado: query.empleado || '', estado: query.estado || '', tipo: query.tipo || '' };
  // Un servicio = cliente + tipo en el día; se muestra en una sola fila con todos sus empleados
  const coincide = r => (!f.cliente || r.Cliente === f.cliente) && (!f.empleado || r.Empleado === f.empleado) &&
    (!f.estado || r._estado === f.estado) && (!f.tipo || tipoDe(r) === f.tipo);
  const inicioDe = r => r.Hora_Inicio || r.Horario || '';
  const mapaSrv = new Map();
  delDia.forEach(r => { const k = tipoDe(r) + '|' + r.Cliente; if (!mapaSrv.has(k)) mapaSrv.set(k, []); mapaSrv.get(k).push(r); });
  const servicios = [...mapaSrv.values()].map(rows => {
    rows.sort((a, b) => (a._estado === 'Cancelado') - (b._estado === 'Cancelado') || inicioDe(a).localeCompare(inicioDe(b)));
    return { rows, activos: rows.filter(r => r._estado !== 'Cancelado') };
  }).filter(sv => sv.rows.some(coincide))
    .sort((a, b) => (a.activos.length ? 0 : 1) - (b.activos.length ? 0 : 1) || inicioDe((a.activos[0] || a.rows[0])).localeCompare(inicioDe((b.activos[0] || b.rows[0]))));

  // ?id=PRG-…: abre el Detalle de ese servicio y lo resalta (lo usan los enlaces de /servicio)
  const idAbrir = enlaces.RE_SERVICIO.test(String(query.id || '')) ? String(query.id) : '';
  const abrirId = idAbrir ? `<script>(function(){var id=${JSON.stringify(idAbrir)};var d=document.getElementById('det-'+id)||document.querySelector('[data-ids~="'+id+'"]');
if(!d){TC.toast('El servicio '+id+' no aparece en esta fecha o con este filtro.');return;}
d.style.display='table-row';var f=d.previousElementSibling;if(f)f.classList.add('resaltado');(f||d).scrollIntoView({block:'center'});})();</script>` : '';

  const unicos = campo => [...new Set(delDia.map(r => r[campo]).filter(Boolean))].sort();
  const sel = (nombre, etiqueta, opciones) => `<select name="${nombre}"><option value="">${etiqueta}</option>` +
    opciones.map(o => `<option value="${esc(o)}"${f[nombre] === o ? ' selected' : ''}>${esc(o)}</option>`).join('') + '</select>';

  const tira = Array.from({ length: 7 }, (_, i) => {
    const d = sumarDias(lunes, i);
    const regs = filasSemana.filter(r => r._fecha === d);
    const n = new Set(regs.filter(r => r._estado !== 'Cancelado' && r._estado !== 'Por asignar').map(claveSrv)).size;
    const pa = new Set(regs.filter(r => r._estado === 'Por asignar').map(claveSrv)).size;
    const est = estadoDia(regs, d, hoy);
    const txt = [n ? n + (n === 1 ? ' servicio' : ' servicios') : (pa ? '' : 'Sin servicios'), pa ? `<span class="pa">${pa} por asignar</span>` : ''].filter(Boolean).join(' · ');
    return `<a class="dia${d === fecha ? ' sel' : ''}" href="/agenda?fecha=${d}"><b>${diaSemana(d)} ${Number(d.slice(8))}${est !== 'vacio' ? `<span class="punto ${est}" title="${est}"></span>` : ''}</b><span class="n">${txt}</span></a>`;
  }).join('');

  const pasada = fecha < hoy;
    const ed = require('./edicion'); // carga diferida: evita dependencia circular
    const cartera = require('./cartera'); // carga diferida: evita dependencia circular
    const notas = require('./notas');
    const notasSrv = await notas.porServicio(new Set(delDia.map(r => r.ID_Programacion)));
    const cobroInfo = await cartera.datosCobroDia(delDia.filter(r => r._estado !== 'Por asignar'));
  const maestrosDatos = ed ? await ed.maestros(false) : null;

  // Un servicio = cliente + tipo en el día (puede tener varios empleados, una fila cada uno)
  const grupoDe = r => delDia.filter(x => x._estado !== 'Cancelado' && x.Cliente === r.Cliente && tipoDe(x) === tipoDe(r));
  const acciones = r => {
    if (!ed || r._estado === 'Cancelado') return '';
    const id = esc(r.ID_Programacion);
    const editable = pasada || !r.Hora_Entrada_Real;
    const elim = grupoDe(r).every(x => ed.puedeEliminar(x, hoy));
    return (editable ? `<button class="btn" data-id="${id}" onclick="tcEditar(this.dataset.id)">Editar</button>` : '')
      + `<button class="btn" data-id="${id}" onclick="tcCopiar(this.dataset.id)">Copiar mensaje</button>`
      + (grupoDe(r).some(ed.puedeMarcar) ? `<button class="btn" data-id="${id}" onclick="tcMarcar(this.dataset.id)">Marcar como enviado</button>` : '')
      + (grupoDe(r).some(ed.puedeDesmarcar) ? `<button class="btn" data-id="${id}" onclick="tcDesmarcar(this.dataset.id)">Desmarcar enviado</button>` : '')
      + (editable ? `<button class="btn" data-id="${id}" onclick="tcCancelar(this.dataset.id)">Cancelar (con motivo)</button>` : '')
      + (elim ? `<button class="btn" data-id="${id}" onclick="tcEliminar(this.dataset.id)" style="color:#b91c1c">Eliminar</button>` : '');
  };

  const aItem = h => String(h).replace(/class="btn"/g, 'class="mnu-i"');
  const menuFila = r => {
    const crearPend = r._estado === 'Cancelado' ? '' : `<a class="mnu-i" href="${esc(enlaces.url.nuevoPendiente(r.ID_Programacion))}">Crear pendiente</a>`;
    const it = aItem(acciones(r)) + aItem(cartera.botonNovedad(r)) + aItem(notas.botonNota(r)) + crearPend;
    return it.trim() ? `<details class="mnu"><summary class="mas" title="Acciones" aria-label="Acciones">⋯</summary><div class="mnu-l">${it}</div></details>` : '';
  };
  // Estado del servicio: el que más atención pide entre sus empleados
  const ORDEN = ['No puede', 'Por asignar', 'Borrador', 'Enviado', 'Confirmado', 'En curso', 'Salida (falta cierre)', 'Finalizado'];
  const chip = e => `<span class="est ${esc(e)}">${esc(e)}</span>`;
  const horaDe = r => (r.Hora_Inicio && r.Hora_Fin) ? `${r.Hora_Inicio}–${r.Hora_Fin}` : r.Horario;
  const filasHtml = servicios.length ? servicios.map(sv => {
    const r = sv.activos[0] || sv.rows[0];
    const cancelado = !sv.activos.length;
    const estados = [...new Set(sv.activos.map(x => x._estado))];
    const estado = cancelado ? 'Cancelado' : ORDEN.find(e => estados.includes(e)) || estados[0];
    const ini = sv.activos.map(x => x.Hora_Inicio).filter(Boolean).sort()[0];
    const fin = sv.activos.map(x => x.Hora_Fin).filter(Boolean).sort().pop();
    const horario = ini && fin ? `${ini}–${fin}` : (sv.activos.map(horaDe).find(Boolean) || '—');
    const varios = estados.length > 1;
    const empleados = sv.rows.map(x => `<div class="emp-l${x._estado === 'Cancelado' && !cancelado ? ' canc' : ''}">${x.Empleado ? enlaces.empleado(x.Empleado, { fecha }) : '<span style="color:#8a949c">Sin asignar</span>'}${horaDe(x) && sv.rows.length > 1 ? ` <span class="hr">${esc(horaDe(x))}</span>` : ''}${varios || (x._estado === 'Cancelado' && !cancelado) ? ' ' + chip(x._estado) : ''}</div>`).join('');
    const marcas = (sv.rows.some(x => x.Registro_Retroactivo === 'Sí') ? ` <span class="est" style="background:#fecaca" title="${esc(sv.rows.map(x => x.Motivo_Retroactivo).filter(Boolean).join(' / '))}">Retroactivo</span>` : '')
      + (sv.rows.some(x => x.Origen_Registro === 'Manual') ? ' ✍️' : '') + (sv.rows.some(accionPendiente) ? ' ⚠️' : '');
    const ids = sv.rows.map(x => x.ID_Programacion).join(' ');
    const detalle = sv.rows.map(x => `<div class="det-emp"><b>${esc(x.Empleado || 'Sin asignar')}</b> · ${esc(horaDe(x) || 'sin horario')} · ${chip(x._estado)} · <a href="${esc(enlaces.url.servicio(x.ID_Programacion))}">Abrir ficha ${esc(x.ID_Programacion)} →</a></div>`
      + cartera.lineaDeVidaH(x, quejas[x.ID_Programacion], cambios[x.ID_Programacion], porServ[x.ID_Programacion], cobroInfo[x.ID_Programacion], notasSrv[x.ID_Programacion])).join('');
    return `<tr class="srv${cancelado ? ' canc' : ''}" data-det="${esc(r.ID_Programacion)}">
      <td class="hr"${horario === '—' ? ' style="color:#8a949c"' : ''}>${esc(horario)}</td><td>${esc(tipoDe(r))}</td><td>${enlaces.cliente(r.Cliente, { mes: fecha.slice(0, 7) })}</td><td>${empleados}</td>
      <td>${chip(estado)}${marcas}</td>
      <td>${menuFila(r)}</td></tr>
      <tr class="filadet" id="det-${esc(r.ID_Programacion)}" data-ids="${esc(ids)}" style="display:none"><td colspan="6">${detalle}</td></tr>`;
  }).join('') : '<tr><td colspan="6" style="text-align:center;color:#888;padding:24px;">No hay servicios para esta fecha o filtro.</td></tr>';

  // Indicadores por servicio (no por empleado): cada servicio cuenta una vez, con el estado que más atención pide
  const gruposDia = new Map();
  delDia.filter(r => r._estado !== 'Cancelado').forEach(r => { const k = claveSrv(r); if (!gruposDia.has(k)) gruposDia.set(k, []); gruposDia.get(k).push(r); });
  const estSrv = [...gruposDia.values()].map(rows => {
    const asignados = [...new Set(rows.filter(x => x._estado !== 'Por asignar').map(x => x._estado))];
    return { pa: rows.some(x => x._estado === 'Por asignar'), est: ORDEN.find(e => e !== 'Por asignar' && asignados.includes(e)) || '' };
  });
  const cuenta = (...e) => estSrv.filter(s => e.includes(s.est)).length;
  const nPa = estSrv.filter(s => s.pa).length;
  const kpi = (et, n, alerta, estado) => { const cls = n ? alerta : 'z'; const inner = `<span>${et}</span><b>${n}</b>`;
    return estado ? `<a class="${cls}" href="/agenda?fecha=${fecha}&estado=${encodeURIComponent(estado)}">${inner}</a>` : `<div class="${cls}">${inner}</div>`; };
  const kpisDia = `<div class="kps">${kpi('Por asignar', nPa, 'a', 'Por asignar')}${kpi('Servicios', estSrv.filter(s => s.est).length, '')}${kpi('Por confirmar', cuenta('Enviado'), '', 'Enviado')}${kpi('Borrador', cuenta('Borrador'), '', 'Borrador')}${kpi('No puede', cuenta('No puede'), 'r', 'No puede')}${kpi('En curso', cuenta('En curso', 'Salida (falta cierre)'), '', 'En curso')}${kpi('Finalizados', cuenta('Finalizado'), '', 'Finalizado')}</div>`;
  const edad = edadCacheSegundos('PROGRAMACION_DIARIA');
  const volver = esc('/agenda?' + new URLSearchParams({ fecha, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) }).toString());

    return `${layout.head('Agenda ' + fecha, CSS + (ed ? ed.CSS_EDITOR : ''))}
${layout.cabecera({ tituloHtml: 'Agenda<span class="sub">' + esc(fechaLarga(fecha)) + '</span>', seccion: 'operacion', activa: 'agenda', admin })}

<div class="nav" style="background:none;border:0;padding:0">
  <a class="btn${fecha === hoy ? ' hoy' : ''}" href="/agenda?fecha=${hoy}">Hoy</a>
  <input type="date" class="btn" value="${fecha}" onchange="if(this.value)location='/agenda?fecha='+this.value">
  <form method="POST" action="/actualizar-cache" style="margin:0 0 0 auto;display:flex;gap:12px;align-items:center;">
    <span class="vivo"><i></i>Actualizado hace ${edad ?? 0} s</span>
    <input type="hidden" name="volver" value="${volver}"><button class="btn">Actualizar</button></form>
</div>
<div class="semana"><a class="btn" href="/agenda?fecha=${sumarDias(fecha, -7)}" title="Semana anterior">←</a>${tira}<a class="btn" href="/agenda?fecha=${sumarDias(fecha, 7)}" title="Semana siguiente">→</a></div>
${kpisDia}
${ed ? ed.modalHtml(fecha, maestrosDatos, delDia, query.abrir === 'nuevo') : ''}
${franja}
<form class="filtros" method="GET" action="/agenda"><input type="hidden" name="fecha" value="${fecha}">
  ${sel('cliente', 'Todos los clientes', unicos('Cliente'))}${sel('empleado', 'Todos los empleados', unicos('Empleado'))}
  ${sel('estado', 'Todos los estados', ESTADOS)}${sel('tipo', 'Todos los tipos', ['Limpieza', 'Inspeccion'])}
  <button class="btn">Filtrar</button> <a class="btn" href="/agenda?fecha=${fecha}">Limpiar</a>${ed ? '<button type="button" class="btn guardar" id="srvnuevo" style="margin-left:auto">+ Agregar servicio</button>' : ''}</form>
<table><tr><th>Horario</th><th>Tipo</th><th>Cliente</th><th>Empleados</th><th>Estado</th><th style="width:48px"></th></tr>${filasHtml}</table>
<script>document.addEventListener('click',function(e){var tr=e.target.closest&&e.target.closest('tr.srv');if(!tr||e.target.closest('a,button,details,input,select'))return;tcDetalle(tr.dataset.det);});</script>${cartera.dialogoNovedad()}${notas.dialogoNota(notas.mapaServicios(delDia))}
${abrirId}
</body></html>`;
}

module.exports = { paginaAgenda, normalizarFecha, fechaValida, hoyFlorida, sumarDias, inicioSemana, diaSemana, filasDelRango, cargarPendientes, tipoDe, quejasPorServicio, cambiosPorServicio };