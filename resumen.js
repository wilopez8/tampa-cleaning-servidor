const { leerHoja, edadCacheSegundos } = require('./sheets');
const { normalizarFecha, fechaValida, hoyFlorida, sumarDias, diaSemana, filasDelRango, cargarPendientes, tipoDe } = require('./agenda');
const layout = require('./layout');
const empresa = require('./empresa');
const Cart = require('./cartera');
const P = require('./pagos');
const Cal = require('./calidad');
const { cargarTabla, cargarTarifas, armar, usd, esc, CS_H, NV_H } = Cart.helpers;

// ---------- parámetros (un solo lugar) ----------
const GRACIA_COBRO = 10;      // días después de la fecha regular de cobro para considerar vencido
const AVISO_MIN = 15;         // minutos: amarillo antes de iniciar / después de la hora de fin / llegada tarde
const CIERRE_MIN = 30;        // minutos con salida registrada y sin cierre antes de pasar a rojo
const DURACION_MIN = 0.7;     // duración real mínima (fracción de lo programado) antes de rojo
const HORA_NOTIFICAR = 17 * 60; // 5:00 PM: pasada esta hora, lo de mañana sin notificar queda en rojo
const TOP = 5, TOP_CARTERA = 10, EPS = 0.004;

const NV = { verde: 0, amarillo: 1, rojo: 2 };
const kp = s => String(s ?? '').trim().toLowerCase();
const vacioTxt = t => { const x = kp(t); return !x || x === 'ninguna' || x === 'ninguno' || x === '(sin comentario)'; };
const dias = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const fechaLeg = f => String(f).split('-').reverse().join('/');
const corto = (t, n) => { t = String(t ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const E = require('./enlaces'); // todos los nombres e IDs llevan al mismo lugar en todas las páginas

// ---------- tiempo (hora de Florida) ----------
function minAhora() {
  const t = new Intl.DateTimeFormat('en-GB', { timeZone: empresa.zonaHoraria, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}
// "8:00 AM", "08:00", "11/11/2026, 9:05:12 AM" -> minutos desde medianoche (o null)
function aMin(t) {
  const m = String(t || '').match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?/);
  if (!m) return null;
  let h = +m[1];
  const ap = (m[3] || '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return h * 60 + (+m[2]);
}
const hh = m => { const h = Math.floor(m / 60), ap = h >= 12 ? 'PM' : 'AM'; return ((h % 12) || 12) + ':' + String(m % 60).padStart(2, '0') + ' ' + ap; };
function horario(r) {
  let ini = aMin(r.Hora_Inicio), fin = aMin(r.Hora_Fin);
  if ((ini === null || fin === null) && r.Horario) {
    const p = String(r.Horario).split(/[-–]/);
    if (p.length === 2) { if (ini === null) ini = aMin(p[0]); if (fin === null) fin = aMin(p[1]); }
  }
  return { ini, fin };
}

// ---------- semáforos de los servicios de hoy ----------
function porIniciar(r, now) {
  if (r._estado === 'No puede') return { n: 'rojo', t: 'No puede' + (r.Motivo_No_Puede ? ': ' + corto(r.Motivo_No_Puede, 60) : '') };
  const sub = r._estado === 'Borrador' ? 'Sin enviar' : r._estado === 'Enviado' ? 'Sin confirmar' : 'Confirmado';
  const { ini } = horario(r);
  if (ini === null) return { n: 'verde', t: sub };
  const falta = ini - now;
  if (falta < 0) return { n: 'rojo', t: `Atrasado ${-falta} min · ${sub}` };
  if (falta <= AVISO_MIN) return { n: 'amarillo', t: `Inicia en ${falta} min · ${sub}` };
  return { n: 'verde', t: sub };
}
function iniciado(r, now) {
  if (r._estado === 'Salida (falta cierre)') {
    const sal = aMin(r.Hora_Salida_Real), hace = sal === null ? 0 : Math.max(0, now - sal);
    return { n: hace >= CIERRE_MIN ? 'rojo' : 'amarillo', t: `Falta el cierre (salió hace ${hace} min)` };
  }
  const { fin } = horario(r);
  if (fin === null) return { n: 'verde', t: 'En curso' };
  const pasado = now - fin;
  if (pasado <= 0) return { n: 'verde', t: 'En curso · termina ' + hh(fin) };
  if (pasado <= AVISO_MIN) return { n: 'amarillo', t: `Pasó la hora de fin hace ${pasado} min` };
  return { n: 'rojo', t: `Sin salida, pasó la hora de fin hace ${pasado} min` };
}
function finalizado(r) {
  const { ini, fin } = horario(r), ent = aMin(r.Hora_Entrada_Real), sal = aMin(r.Hora_Salida_Real);
  const m = []; let n = 'verde';
  const sube = (nivel, t) => { m.push(t); if (NV[nivel] > NV[n]) n = nivel; };
  if (r.Dentro_Rango_Entrada === 'NO') sube('rojo', 'Entrada fuera de rango');
  if (r.Dentro_Rango_Salida === 'NO') sube('rojo', 'Salida fuera de rango');
  if (ini !== null && fin !== null && ent !== null && sal !== null && fin > ini && sal >= ent && (sal - ent) < DURACION_MIN * (fin - ini)) {
    sube('rojo', `Duración ${Math.round((sal - ent) / (fin - ini) * 100)}% de lo programado`);
  }
  if (ini !== null && ent !== null && ent - ini > AVISO_MIN) sube('amarillo', `Llegó ${ent - ini} min tarde`);
  if (!vacioTxt(r.Tareas_Pendientes) || !vacioTxt(r.Insumos_Faltantes)) sube('amarillo', 'Cierre con tareas pendientes o insumos faltantes');
  return { n, t: m.join(' · ') || 'Sin novedades' };
}

function itemServicio(r, s) {
  const { ini, fin } = horario(r), ent = aMin(r.Hora_Entrada_Real), sal = aMin(r.Hora_Salida_Real);
  const prog = ini !== null ? hh(ini) + (fin !== null ? ' – ' + hh(fin) : '') : esc(r.Horario);
  const real = [ent !== null ? 'Entrada ' + hh(ent) : '', sal !== null ? 'Salida ' + hh(sal) : ''].filter(Boolean).join(' · ');
  return `<div class="it ${s.n}"><b>${E.cliente(r.Cliente, { mes: r._fecha.slice(0, 7) })}</b>${tipoDe(r) === 'Inspeccion' ? ' <span class="est">Inspección</span>' : ''}<br><small>${E.empleado(r.Empleado, { fecha: r._fecha })} · ${prog}</small>${real ? `<br><small>${real}</small>` : ''}<br><span class="ds">${esc(s.t)}</span> <a class="ver" href="${esc(E.url.servicio(r.ID_Programacion))}">Ver servicio →</a></div>`;
}
const ordenar = (a, b) => NV[b.s.n] - NV[a.s.n] || ((horario(a.r).ini ?? 9999) - (horario(b.r).ini ?? 9999));

// ---------- cartera vencida ----------
const frecDe = t => { const x = kp(t); return /^sem/.test(x) ? 7 : /^(quin|bisem|14)/.test(x) ? 14 : /^mens/.test(x) ? 30 : 0; }; // 30 = mensual
const cand = (y, mo, dd) => `${y}-${String(mo).padStart(2, '0')}-${String(Math.min(dd, new Date(Date.UTC(y, mo, 0)).getUTCDate())).padStart(2, '0')}`;
// primera fecha regular de cobro igual o posterior a la fecha del servicio
function fechaCobro(f, frec, ref) {
  if (frec === 7 || frec === 14) return sumarDias(ref, frec * Math.ceil(dias(ref, f) / frec));
  const [y, mo] = f.split('-').map(Number), dd = +ref.slice(8, 10);
  let c = cand(y, mo, dd);
  if (c < f) c = mo === 12 ? cand(y + 1, 1, dd) : cand(y, mo + 1, dd);
  return c;
}
async function frecuencias() {
  const d = await leerHoja('SITIOS', { cache: true }), out = {};
  if (d.length < 2) return out;
  const h = d[0], iN = h.indexOf('Nombre_Cliente'), iF = h.indexOf('Frecuencia_Cobro'), iR = h.indexOf('Fecha_Referencia_Cobro');
  if (iN < 0 || iF < 0 || iR < 0) return out;
  d.slice(1).forEach(f => {
    const n = String(f[iN] || '').trim(), fr = frecDe(f[iF]), ref = normalizarFecha(f[iR]);
    if (n && fr && fechaValida(ref)) out[n] = { fr, ref };
  });
  return out;
}
async function cartera(hoy) {
  try { await Cart.sincronizar(); } catch (e) { console.error('Resumen: no se pudo sincronizar cobros:', e.message); }
  const [lista, nv, tar, d, fr] = await Promise.all([cargarTabla('COBROS_SERVICIO', CS_H), cargarTabla('NOVEDADES_COBRO', NV_H), cargarTarifas(), P.datos(), frecuencias()]);
  const por = new Map();
  armar(lista, nv).forEach(c => {
    const e = P.estadoCobro(c, d);
    if (!e || e.saldo <= EPS) return;
    const pagador = String(c.Pagador || '').trim() || P.pagadorDeCliente(c.Cliente, tar);
    const f = fr[c.Cliente], cobro = f ? fechaCobro(c._fecha, f.fr, f.ref) : c._fecha;
    const venc = dias(cobro, hoy) - GRACIA_COBRO;
    if (!por.has(pagador)) por.set(pagador, { pagador, clientes: new Set(), sinFrec: new Set(), n: 0, saldo: 0, ultimo: '', vN: 0, vSaldo: 0, vCobro: '', vMax: 0 });
    const g = por.get(pagador);
    g.clientes.add(c.Cliente); if (!f) g.sinFrec.add(c.Cliente);
    g.n++; g.saldo += e.saldo;
    if (c._fecha > g.ultimo) g.ultimo = c._fecha;
    if (venc > 0) { g.vN++; g.vSaldo += e.saldo; if (!g.vCobro || cobro < g.vCobro) g.vCobro = cobro; if (venc > g.vMax) g.vMax = venc; }
  });
  const venc = [...por.values()].filter(g => g.vN > 0).map(g => ({ ...g, desdeUltimo: dias(g.ultimo, hoy) }))
    .sort((a, b) => b.desdeUltimo - a.desdeUltimo || b.saldo - a.saldo);
  return { venc, total: venc.reduce((a, g) => a + g.vSaldo, 0) };
}
function itemCartera(g) {
  const cl = [...g.clientes].sort().map(c => E.cliente(c)).join(', ');
  const sf = g.sinFrec.size ? `<br><small class="mal">Sin frecuencia de cobro en SITIOS: ${esc([...g.sinFrec].join(', '))} (se cuenta desde la fecha del servicio)</small>` : '';
  return `<div class="it"><div class="fila"><div><b>${esc(g.pagador)}</b><br><small>${cl}</small><br><small>${g.n} servicio(s) pendiente(s) · saldo <b>${usd(Math.round(g.saldo * 100) / 100)}</b><br>Cobro vencido desde ${fechaLeg(g.vCobro)} (hace ${g.vMax + GRACIA_COBRO} días)</small>${sf}</div>
    <div class="dias"><b>${g.desdeUltimo}</b><small>días desde el<br>último servicio</small></div></div></div>`;
}

// ---------- piezas de pantalla ----------
// Una fila de un panel: en cero queda gris y no se abre; con algo, se abre para ver la lista.
// o: { abierto, dot (color del punto), nota (texto gris tras el título), valor (HTML en lugar del número) }
const sec = (titulo, n, items, vacio, pie, o = {}) => {
  const dot = o.dot ? `<i class="dot" style="background:${n ? o.dot : '#d6dbe0'}"></i>` : '';
  const nota = o.nota ? ` <small class="nt">· ${esc(o.nota)}</small>` : '';
  const rojo = items.some(x => /class="it rojo/.test(x));
  if (!n) return `<div class="fl z"><div class="t"><span class="car"></span>${dot}${esc(titulo)}${nota}<span class="n">0</span></div></div>`;
  return `<details class="fl"${o.abierto ? ' open' : ''}><summary><span class="car">▶</span>${dot}${esc(titulo)}${nota}<span class="n${rojo ? ' r' : ''}">${o.valor || n}</span></summary><div class="its">${items.join('')}</div>${pie ? `<p class="pie">${pie}</p>` : ''}</details>`;
};
const panel = (titulo, sub, enlace, filas) => `<div class="pan"><h3>${esc(titulo)}${sub ? ` <small>${esc(sub)}</small>` : ''}${enlace || ''}</h3>${filas}</div>`;
const masQue = (total, mostrados) => total > mostrados ? `<p class="vacio">y ${total - mostrados} más…</p>` : '';

const CSS_RES = `
.cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start;margin:0 0 16px;}
@media(max-width:800px){.cols{grid-template-columns:1fr;}}
.pan{background:#fff;border:1px solid var(--line);border-radius:12px;margin:0 0 16px;} .cols .pan{margin:0;}
.pan h3{margin:0;padding:12px 16px;font-size:15px;font-weight:600;border-bottom:1px solid var(--line);display:flex;gap:8px;align-items:baseline;}
.pan h3 small{font-weight:400;font-size:13px;color:var(--gray-d);} .pan h3 a{margin-left:auto;font-size:13px;font-weight:500;}
.fl{border-top:1px solid #eef1f3;} .pan h3+.fl{border-top:0;}
.fl>summary,.fl>.t{list-style:none;display:flex;align-items:center;gap:8px;padding:10px 16px;font-size:14px;}
.fl>summary{cursor:pointer;} .fl>summary::-webkit-details-marker{display:none;} .fl>summary:hover{background:#fafbfc;}
.fl .n{margin-left:auto;font-variant-numeric:tabular-nums;font-weight:500;white-space:nowrap;} .fl .n.r{color:#b91c1c;}
.fl .nt{color:var(--gray-d);font-size:12.5px;}
.fl .car{width:12px;color:var(--gray);font-size:10px;transition:transform .15s;} .fl[open] .car{transform:rotate(90deg);}
.fl.z{color:#9aa3ab;} .fl.z .n{color:#c2c8cd;font-weight:400;}
.dot{width:8px;height:8px;border-radius:50%;flex:none;}
.its{padding:0 16px 8px 36px;} .fl>.pie{padding:0 16px 12px 36px;}
.it{border-left:3px solid #cdd3d9;padding:4px 12px;margin:0 0 8px;line-height:1.35;font-size:13.5px;}
.it.verde{border-left-color:#16a34a;} .it.amarillo{border-left-color:#eab308;} .it.rojo{border-left-color:#dc2626;}
.it .ds{font-size:13px;font-weight:500;} .it.verde .ds{color:#15803d;} .it.amarillo .ds{color:#8a6100;} .it.rojo .ds{color:#b91c1c;} .it a.ver{font-size:12.5px;font-weight:600;white-space:nowrap;}
.fila{display:flex;justify-content:space-between;gap:12px;align-items:center;}
.dias{text-align:center;min-width:92px;} .dias b{display:block;font-size:28px;line-height:1;font-variant-numeric:tabular-nums;} .dias small{font-size:11px;}
.vacio{color:var(--gray-d);font-size:13px;margin:0 0 10px;} .pie{margin:4px 0 0;font-size:13px;} .fin{height:12px;}`;

async function paginaResumen(query, admin) {
  const hoy = hoyFlorida(), man = sumarDias(hoy, 1), now = minAhora();
  const errores = [];
  const seguro = async (nombre, fn, def) => { try { return await fn(); } catch (e) { console.error('Resumen · ' + nombre + ':', e); errores.push(nombre); return def; } };
  const [filas2, pend, cal, cart] = await Promise.all([
    seguro('agenda', () => filasDelRango(hoy, man), []),
    seguro('pendientes', cargarPendientes, []),
    seguro('calidad', Cal.leerTodo, null),
    seguro('cartera', () => cartera(hoy), null),
  ]);

  // ----- hoy -----
  const activos = filas2.filter(r => r._fecha === hoy && r._estado !== 'Cancelado');
  const cH = { ini: [], curso: [], fin: [] };
  activos.forEach(r => {
    if (r._estado === 'Finalizado') cH.fin.push({ r, s: finalizado(r) });
    else if (r._estado === 'En curso' || r._estado === 'Salida (falta cierre)') cH.curso.push({ r, s: iniciado(r, now) });
    else cH.ini.push({ r, s: porIniciar(r, now) });
  });
  Object.values(cH).forEach(l => l.sort(ordenar));
  const rojoHoy = [...cH.ini, ...cH.curso, ...cH.fin].filter(x => x.s.n === 'rojo').length;
  const colH = (titulo, l, dot, abierto) => sec(titulo, l.length, l.map(x => itemServicio(x.r, x.s)), 'Sin servicios.', '', { dot, abierto });

  // ----- mañana -----
  const cM = { sin: [], por: [], ok: [] };
  filas2.filter(r => r._fecha === man && r._estado !== 'Cancelado' && r.Estado_Envio !== 'No aplica').forEach(r => {
    if (r._estado === 'Borrador') cM.sin.push({ r, s: now >= HORA_NOTIFICAR ? { n: 'rojo', t: 'Sin notificar (ya pasaron las 5:00 PM)' } : { n: 'amarillo', t: 'Sin notificar' } });
    else if (r._estado === 'No puede') cM.por.push({ r, s: { n: 'rojo', t: 'No puede' + (r.Motivo_No_Puede ? ': ' + corto(r.Motivo_No_Puede, 60) : '') } });
    else if (r._estado === 'Enviado') cM.por.push({ r, s: { n: 'amarillo', t: 'Esperando confirmación' } });
    else if (r._estado === 'Confirmado') cM.ok.push({ r, s: { n: 'verde', t: 'Confirmado' } });
  });
  Object.values(cM).forEach(l => l.sort(ordenar));
  const colM = colH;
  const sinNotifRojo = cM.sin.some(x => x.s.n === 'rojo');

  // ----- pendientes -----
  const abiertos = pend.filter(p => p.Estado === 'Abierto');
  const fLim = p => normalizarFecha(p.Fecha_Limite);
  const vencidos = abiertos.filter(p => fechaValida(fLim(p)) && fLim(p) < hoy);
  const listaP = [...vencidos.sort((a, b) => fLim(a).localeCompare(fLim(b))), ...abiertos.filter(p => !vencidos.includes(p)).sort((a, b) => (fLim(a) || '9').localeCompare(fLim(b) || '9'))];
  const itemsP = listaP.slice(0, TOP).map(p => {
    const v = vencidos.includes(p);
    return `<div class="it ${v ? 'rojo' : ''}"><b>${p.Prioridad === 'Alta' ? '❗ ' : ''}${E.pendiente(p.ID_Pendiente, { texto: p.Titulo })}</b><br><small>${E.empleado(p.Responsable)}${p.Cliente ? ' · ' + E.cliente(p.Cliente) : ''}${fechaValida(fLim(p)) ? ' · ' + fechaLeg(fLim(p)) : ''}</small>${v ? `<br><span class="ds">Vencido hace ${dias(fLim(p), hoy)} día(s)</span>` : ''}</div>`;
  });
  const pieP = `<a href="/pendientes?vencidos=1">Ver vencidos (${vencidos.length})</a> · <a href="/pendientes">Ver abiertos (${abiertos.length})</a>`;

  // ----- calidad: quejas, acciones correctivas, sin inspección -----
  let blQ = '', blA = '', blI = '', nQ = 0;
  if (cal) {
    const qs = cal.quejas.filter(Cal.abierta).sort((a, b) => (kp(b.Urgencia) === 'alta') - (kp(a.Urgencia) === 'alta') || normalizarFecha(b.Fecha_Recepcion).localeCompare(normalizarFecha(a.Fecha_Recepcion)));
    nQ = qs.length;
    blQ = sec('Quejas y dudas abiertas', qs.length, qs.slice(0, TOP).map(q => {
      const alta = kp(q.Urgencia) === 'alta';
      return `<div class="it ${alta ? 'rojo' : 'amarillo'}"><b>${E.cliente(q.Cliente)}</b><br><small>${esc(q.Tipo)} · ${esc(q.Urgencia || 'sin urgencia')}${fechaValida(normalizarFecha(q.Fecha_Recepcion)) ? ' · ' + fechaLeg(normalizarFecha(q.Fecha_Recepcion)) : ''}</small><br><span class="ds">${esc(corto(q.Descripcion, 110))}</span>${E.RE_SERVICIO.test(String(q.ID_Programacion || '').trim()) ? ` <a class="ver" href="${esc(E.url.servicio(q.ID_Programacion))}">Ver servicio →</a>` : ''}</div>`;
    }).concat(masQue(qs.length, TOP) ? [masQue(qs.length, TOP)] : []), 'Sin quejas ni dudas abiertas.', '<a href="/cartera/calidad">Ver calidad de clientes</a>');

    const porServ = {};
    pend.forEach(p => { if (p.ID_Programacion) (porServ[p.ID_Programacion] = porServ[p.ID_Programacion] || []).push(p); });
    const acc = cal.filas.filter(r => tipoDe(r) === 'Inspeccion' && r._estado === 'Finalizado' && r.Requiere_Accion_Correctiva === 'Sí'
      && (porServ[r.ID_Programacion] && porServ[r.ID_Programacion].length ? porServ[r.ID_Programacion].some(p => p.Estado === 'Abierto') : r.Estado_Correccion === 'Pendiente'))
      .sort((a, b) => a._fecha.localeCompare(b._fecha));
    blA = sec('Acciones correctivas pendientes', acc.length, acc.slice(0, TOP).map(r => {
      const l = (porServ[r.ID_Programacion] || []).filter(p => p.Estado === 'Abierto');
      return `<div class="it rojo"><b>${E.cliente(r.Cliente)}</b><br><small>${E.servicio(r.ID_Programacion, { texto: 'Inspección ' + fechaLeg(r._fecha) })} · ${E.empleado(r.Empleado, { fecha: r._fecha })}</small><br><span class="ds">${esc(corto(r.Comentario_Empleado, 110))}</span><br><small>${l.length ? 'Pendiente abierto: ' + l.map(p => E.pendiente(p.ID_Pendiente)).join(', ') : `Aún no tiene un pendiente creado · <a class="ver" href="${esc(E.url.nuevoPendiente(r.ID_Programacion))}">Crear pendiente →</a>`}</small></div>`;
    }).concat(masQue(acc.length, TOP) ? [masQue(acc.length, TOP)] : []), 'Sin acciones correctivas pendientes.', '<a href="/cartera/calidad?nivel=rojo">Ver clientes en rojo</a> · <a href="/pendientes">Crear o ver pendientes</a>');

    const sin = [...cal.vig].map(c => Cal.evaluar(c, cal)).filter(e => e.supervisor && !e.supervisor.ok && e.supervisor.completa).map(e => {
      const ult = e.ins[0] ? e.ins[0]._fecha : '';
      return { e, ult, n: e.ej.filter(s => !ult || s.fecha > ult).length };
    }).sort((a, b) => b.n - a.n || a.e.cliente.localeCompare(b.e.cliente));
    blI = sec('Clientes sin inspección', sin.length, sin.slice(0, TOP).map(x => `<div class="it amarillo"><b>${E.cliente(x.e.cliente)}</b><br><span class="ds">${x.n} servicios ejecutados sin inspección</span><br><small>Última inspección: ${x.ult ? esc(fechaLeg(x.ult)) : 'nunca'}</small></div>`)
      .concat(masQue(sin.length, TOP) ? [masQue(sin.length, TOP)] : []), 'Todos los clientes tienen inspección al día.', '<a href="/cartera/calidad">Ver calidad de clientes</a>');
  }

  // ----- cartera -----
  const blC = cart
    ? sec('Cartera vencida', cart.venc.length, cart.venc.slice(0, TOP_CARTERA).map(itemCartera).concat(masQue(cart.venc.length, TOP_CARTERA) ? [masQue(cart.venc.length, TOP_CARTERA)] : []),
      'No hay clientes con cartera vencida.', 'Ordenado por días desde el último servicio pendiente de pago · <a href="/cartera/clientes">Ver clientes en Cartera</a> · <a href="/cartera/pagos">Ingresos</a>',
      { nota: 'más de ' + GRACIA_COBRO + ' días después de la fecha de cobro', valor: `<span class="r" style="color:#b91c1c">${usd(Math.round(cart.total * 100) / 100)} · ${cart.venc.length} ${cart.venc.length === 1 ? 'cliente' : 'clientes'}</span>` })
    : '';

  const edad = edadCacheSegundos('PROGRAMACION_DIARIA');
  const kp6 = layout.kpis([
    ['Servicios hoy', activos.length],
    ['Hoy en rojo', rojoHoy, rojoHoy ? 'neg' : ''],
    ['Mañana sin notificar', cM.sin.length, sinNotifRojo ? 'neg' : ''],
    ['Cartera vencida', cart ? usd(Math.round(cart.total * 100) / 100) : '—', cart && cart.total > 0 ? 'neg' : ''],
    ['Pendientes vencidos', vencidos.length, vencidos.length ? 'neg' : ''],
    ['Quejas abiertas', cal ? nQ : '—', nQ ? 'neg' : ''],
  ]);

  return `${layout.head('Resumen', CSS_RES)}
${layout.cabecera({ titulo: 'Hoy — ' + diaSemana(hoy) + ' ' + hoy, seccion: 'hoy', admin })}
<div class="nav"><a class="btn hoy" href="/agenda?fecha=${hoy}">Agenda de hoy</a><a class="btn" href="/agenda?fecha=${man}">Agenda de mañana</a>
  <form method="POST" action="/actualizar-cache" style="margin:0 0 0 auto;display:flex;gap:8px;align-items:center;"><span class="vivo"><i></i>Hora en Florida ${hh(now)} · actualizado hace ${edad ?? 0} s</span>
  <input type="hidden" name="volver" value="/resumen"><button class="btn">Actualizar</button></form></div>
${errores.length ? `<div class="aviso r">No se pudo cargar: ${esc(errores.join(', '))}. Revisa los logs de Render.</div>` : ''}
${kp6}
<div class="cols">
${panel('Hoy', fechaLeg(hoy), `<a href="/agenda?fecha=${hoy}">Abrir agenda →</a>`, colH('Por iniciar', cH.ini, '#d97706', true) + colH('Iniciado', cH.curso, '#3b82c4', true) + colH('Finalizado', cH.fin, '#22a05a', false))}
${panel('Mañana', fechaLeg(man), `<a href="/agenda?fecha=${man}">Abrir agenda →</a>`, colM('Sin notificar', cM.sin, '#d97706', true) + colM('Por confirmar', cM.por, '#3b82c4', true) + colM('Confirmada', cM.ok, '#22a05a', false))}
</div>
${panel('Seguimiento', '', '', blC + blQ + sec('Pendientes', abiertos.length, itemsP.concat(masQue(abiertos.length, TOP) ? [masQue(abiertos.length, TOP)] : []), 'No hay pendientes abiertos.', pieP) + blA + blI)}
<script>setInterval(function(){if(!document.hidden)location.reload();},120000);</script>
</body></html>`;
}

function rutas(app, auth) {
  app.get('/resumen', auth.requiereAdmin, async (req, res) => {
    try { res.set('Content-Type', 'text/html; charset=utf-8'); res.send(await paginaResumen(req.query, req.admin)); }
    catch (e) { console.error('Error en GET /resumen:', e); res.status(500).send('Error cargando el resumen: ' + e.message); }
  });
}

module.exports = { rutas, paginaResumen, _t: { aMin, horario, porIniciar, iniciado, finalizado, fechaCobro, frecDe } };