const { normalizarFecha, fechaValida, hoyFlorida } = require('./agenda');
const layout = require('./layout');
const K = require('./cartera').helpers;
const C = () => require('./cartera'); // diferido: evita ciclos
const P = require('./pagos');
const E = require('./egresos');
const { cargarTabla, cargarTarifas, armar, numero, r2, usd, esc, CS_H, NV_H, CSS } = K;
const { METODOS, CUENTAS, EFECTIVO_MANO, CSS_PAGOS, seleccion, qsDe, grupoChecks } = P;
const EPS = 0.004;
const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const kp = s => String(s ?? '').trim().toLowerCase();

// Reglas: ingresos y egresos cuentan por su fecha efectiva (fecha de banco; efectivo en mano: su propia fecha).
// Sin fecha efectiva (por depositar / por debitar) no entran a los reportes de flujo.
const dias = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const sumar = (l, f) => r2(l.reduce((a, x) => a + (f(x) || 0), 0));
const val = x => numero(x.Valor) || 0;
const nombreIngreso = p => p.Tipo === 'Servicios' ? 'Servicios' : (p.Categoria || 'Otro ingreso');

// secciones plegables y pestañas
// Fila de un panel: título corto, nota gris y monto a la derecha. vacia = en cero (gris, no se abre). tono: 'r' rojo, 'a' ámbar
const sec = (titulo, cuerpo, abierta, o = {}) => {
  const nota = o.nota ? ` <small class="nt">· ${o.nota}</small>` : '';
  if (o.vacia) return `<div class="fl z"><div class="t"><span class="car"></span>${titulo}${nota}<span class="n">${o.valor || ''}</span></div></div>`;
  return `<details class="fl"${abierta === true ? ' open' : ''}><summary><span class="car">▶</span>${titulo}${nota}<span class="n${o.tono ? ' ' + o.tono : ''}">${o.valor || ''}</span></summary><div class="its">${cuerpo}</div></details>`;
};
// Gráfico de barras: ingresos (oscuro) y egresos (gris) por mes, con la línea del neto; resalta el mes actual
function grafico(mesI, mesE, actual) {
  const W = 1200, x0 = 64, w = (W - x0 - 8) / 12, base = 200, alto = 180;
  const netos = mesI.map((v, i) => r2(v - mesE[i]));
  const tope = Math.max(1, ...mesI, ...mesE);
  const paso = [100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000].find(p => tope / p <= 4) || 100000;
  const max = Math.ceil(tope / paso) * paso, minN = Math.min(0, ...netos), y = v => base - (v / max) * alto;
  const k = v => v >= 1000 ? '$' + (v / 1000).toFixed(v % 1000 ? 1 : 0) + 'k' : '$' + v;
  const bajo = minN < 0 ? Math.min(60, (-minN / max) * alto) + 8 : 0;
  let s = '';
  for (let v = 0; v <= max; v += paso) s += `<line x1="${x0}" x2="${W - 8}" y1="${y(v)}" y2="${y(v)}" stroke="#eef1f3"/><text x="${x0 - 10}" y="${y(v) + 4}" text-anchor="end">${k(v)}</text>`;
  const pts = [];
  MESES.forEach((m, i) => {
    const cx = x0 + w * i + w / 2, cur = i === actual, hay = mesI[i] || mesE[i];
    if (mesI[i]) s += `<rect x="${cx - 22}" y="${y(mesI[i])}" width="20" height="${base - y(mesI[i])}" rx="3" fill="${cur ? '#243746' : '#4a6072'}"></rect>`;
    if (mesE[i]) s += `<rect x="${cx + 2}" y="${y(mesE[i])}" width="20" height="${base - y(mesE[i])}" rx="3" fill="#c9d0d6"></rect>`;
    s += `<text x="${cx}" y="${224 + bajo}" text-anchor="middle"${cur ? ' style="fill:#243746;font-weight:600"' : ''}>${m}</text>`;
    if (hay) pts.push([cx, y(Math.max(netos[i], minN)), cur, netos[i], m]);
  });
  MESES.forEach((m, i) => { s += `<rect class="zona" x="${x0 + w * i}" y="0" width="${w}" height="${base + 4}" fill="transparent" data-m="${m}" data-i="${usd(mesI[i])}" data-e="${usd(mesE[i])}" data-n="${usd(netos[i])}" data-neg="${netos[i] < 0 ? 1 : ''}" data-cx="${(x0 + w * i + w / 2) / W}"/>`; });
  if (pts.length > 1) s += `<polyline points="${pts.map(p => p[0] + ',' + p[1]).join(' ')}" fill="none" stroke="#FFB600" stroke-width="2.5" stroke-linejoin="round"/>`;
  pts.forEach(p => { s += `<circle cx="${p[0]}" cy="${p[1]}" r="${p[2] ? 5 : 3}" fill="${p[3] < 0 ? '#b91c1c' : '#FFB600'}" stroke="#fff" stroke-width="1.5"/>`; });
  const zonas = s.match(/<rect class="zona"[^>]*\/>/g).join(''); s = s.replace(/<rect class="zona"[^>]*\/>/g, '');
  return `<div class="gwrap"><svg viewBox="0 0 ${W} ${236 + bajo}" width="100%" role="img" aria-label="Ingresos y egresos por mes">${s}${zonas}</svg><div class="gtip" hidden></div></div>
<script>(function(){var w=document.currentScript.previousElementSibling,t=w.querySelector('.gtip');
w.querySelectorAll('.zona').forEach(function(z){z.addEventListener('mouseenter',function(){var d=z.dataset;
t.innerHTML='<b>'+d.m+'</b><span><i style="background:#4a6072"></i>Ingresos</span><em>'+d.i+'</em><span><i style="background:#c9d0d6"></i>Egresos</span><em>'+d.e+'</em><span><i style="background:#FFB600"></i>Neto</span><em'+(d.neg?' class="neg"':'')+'>'+d.n+'</em>';
t.hidden=false;var x=parseFloat(d.cx)*w.clientWidth;t.style.left=Math.min(Math.max(x-t.offsetWidth/2,0),w.clientWidth-t.offsetWidth)+'px';
w.querySelectorAll('.zona').forEach(function(o){o.setAttribute('fill','transparent');});z.setAttribute('fill','rgba(36,55,70,.04)');});});
w.addEventListener('mouseleave',function(){t.hidden=true;w.querySelectorAll('.zona').forEach(function(o){o.setAttribute('fill','transparent');});});})();</script>`;
}
let nTabs = 0;
const pestanas = lista => {
  const id = 'tb' + (++nTabs);
  return `<div class="tabs" id="${id}"><div class="tbar">${lista.map(([t], i) => `<button type="button" class="btn${i ? '' : ' hoy'}" data-i="${i}" onclick="tcTab(this)">${t}</button>`).join('')}</div>${lista.map(([, h], i) => `<div class="tpan"${i ? ' style="display:none"' : ''}>${h}</div>`).join('')}</div>`;
};
const SCRIPT_TABS = `function tcTab(b){var t=b.parentNode.parentNode,i=+b.getAttribute('data-i'),bs=b.parentNode.children,ps=t.children,k;for(k=0;k<bs.length;k++){bs[k].className='btn'+(k===i?' hoy':'');}for(k=1;k<ps.length;k++){ps[k].style.display=(k-1===i)?'block':'none';}}`;

// tabla cuenta x método
function matriz(lista, filas, cols, fFila, fCol, f) {
  const m = {};
  filas.forEach(r => { m[r] = {}; cols.forEach(c => { m[r][c] = 0; }); });
  lista.forEach(x => { const r = fFila(x), c = fCol(x); if (m[r] && c in m[r]) m[r][c] = r2(m[r][c] + f(x)); });
  const tc = {}; cols.forEach(c => { tc[c] = r2(filas.reduce((a, r) => a + m[r][c], 0)); });
  const head = `<tr><th></th>${cols.map(c => `<th class="num">${esc(c)}</th>`).join('')}<th class="num">Total</th></tr>`;
  const body = filas.map(r => `<tr><td>${esc(r)}</td>${cols.map(c => `<td class="num">${m[r][c] ? usd(m[r][c]) : '<small>—</small>'}</td>`).join('')}<td class="num"><b>${usd(r2(cols.reduce((a, c) => a + m[r][c], 0)))}</b></td></tr>`).join('');
  const pie = `<tr><td><b>Total</b></td>${cols.map(c => `<td class="num"><b>${usd(tc[c])}</b></td>`).join('')}<td class="num"><b>${usd(r2(cols.reduce((a, c) => a + tc[c], 0)))}</b></td></tr>`;
  return `<div class="scroll"><table>${head}${body}${pie}</table></div>`;
}

async function datosReportes() {
  try { await C().sincronizar(false); } catch (e) { console.error('Error sincronizando reportes:', e); }
  const [pg, eg, cs, nv, tar, emps] = await Promise.all([P.datos(true), E.datos(true), cargarTabla('COBROS_SERVICIO', CS_H, true), cargarTabla('NOVEDADES_COBRO', NV_H, true), cargarTarifas(), E.empleadosTodos(true)]);
  return { pg, eg, cobros: armar(cs, nv), tar, emps };
}

// Período por mes (?anio=2026&m=12) o año completo (?anio=2026&m=todo). Enlaces viejos con ?desde= abren el mes de esa fecha.
function rangoDe(q, hoy) {
  let anio = /^\d{4}$/.test(String(q.anio || '')) ? String(q.anio) : '';
  let m = String(q.m || '');
  if (!anio && fechaValida(q.desde)) { anio = q.desde.slice(0, 4); m = q.desde.slice(5, 7); }
  if (!anio) anio = hoy.slice(0, 4);
  const todo = m === 'todo';
  if (!todo && !/^(0[1-9]|1[0-2])$/.test(m)) m = anio === hoy.slice(0, 4) ? hoy.slice(5, 7) : '12';
  const desde = todo ? anio + '-01-01' : anio + '-' + m + '-01';
  const hasta = todo ? anio + '-12-31' : new Date(Date.UTC(+anio, +m, 0)).toISOString().slice(0, 10);
  return { desde, hasta, anio, m: todo ? 'todo' : m };
}

function reporteAging(cobros, d, tar, hoy) {
  const B = ['0-30', '31-60', '61-90', '90+'];
  const cubo = n => n <= 30 ? 0 : n <= 60 ? 1 : n <= 90 ? 2 : 3;
  const porPag = {}, porSitio = {};
  cobros.forEach(c => {
    const e = require('./pagos').estadoCobro(c, d);
    if (!e || e.saldo <= EPS) return;
    const pag = String(c.Pagador || '').trim() || P.pagadorDeCliente(c.Cliente, tar);
    const i = cubo(Math.max(0, dias(c._fecha, hoy)));
    [[porPag, pag], [porSitio, c.Cliente]].forEach(([mp, k]) => { mp[k] = mp[k] || [0, 0, 0, 0]; mp[k][i] = r2(mp[k][i] + e.saldo); });
  });
  const tabla = (mp, tit) => {
    const ks = Object.keys(mp).sort((a, b) => sumar(mp[b], x => x) - sumar(mp[a], x => x));
    const tot = [0, 1, 2, 3].map(i => r2(ks.reduce((a, k) => a + mp[k][i], 0)));
    if (!ks.length) return `<p><small>Sin saldos pendientes.</small></p>`;
    return `<div class="scroll"><table><tr><th>${tit}</th>${B.map(b => `<th class="num">${b} días</th>`).join('')}<th class="num">Total</th></tr>
      ${ks.map(k => `<tr><td>${esc(k)}</td>${mp[k].map(v => `<td class="num">${v ? usd(v) : '<small>—</small>'}</td>`).join('')}<td class="num"><b>${usd(sumar(mp[k], x => x))}</b></td></tr>`).join('')}
      <tr><td><b>Total</b></td>${tot.map(v => `<td class="num"><b>${usd(v)}</b></td>`).join('')}<td class="num"><b>${usd(sumar(tot, x => x))}</b></td></tr></table></div>`;
  };
  const favor = {};
  d.libres.forEach(p => { const k = String(p.Pagador || '').trim() || '(sin pagador)'; favor[k] = r2((favor[k] || 0) + p._libre); });
  const fk = Object.keys(favor).sort((a, b) => favor[b] - favor[a]);
  const tfav = sumar(fk, k => favor[k]);
  const totAging = r2(Object.values(porPag).reduce((a, v) => a + sumar(v, x => x), 0));
  return sec('Antigüedad de cartera', `
    <h4>Por cliente (pagador)</h4>${tabla(porPag, 'Cliente')}<h4>Por sitio</h4>${tabla(porSitio, 'Sitio')}
    <h4>Saldo a favor (aparte, no se resta de la cartera)</h4>
    ${fk.length ? `<div class="scroll"><table><tr><th>Cliente</th><th class="num">Saldo a favor</th></tr>${fk.map(k => `<tr><td>${esc(k)}</td><td class="num">${usd(favor[k])}</td></tr>`).join('')}<tr><td><b>Total</b></td><td class="num"><b>${usd(tfav)}</b></td></tr></table></div>` : '<p><small>Sin saldos a favor.</small></p>'}`, false, { nota: 'por cliente y sitio, a hoy', valor: usd(totAging), tono: totAging > 0 ? 'r' : '', vacia: totAging <= EPS && !fk.length });
}

async function paginaReportes(q, admin) {
  const hoy = hoyFlorida();
  const { desde, hasta, anio, m } = rangoDe(q, hoy);
  const sMet = seleccion(q, 'metodo', METODOS), sCta = seleccion(q, 'cuenta', CUENTAS);
  const { pg, eg, cobros, tar, emps } = await datosReportes();

  const pasa = (met, cta) => sMet.includes(met) && sCta.includes(cta);
  const ing = pg.pagos.filter(p => p.ID_Pago && p.Estado === 'Activo').map(p => ({ ...p, _f: P.fechaEfectivaIngreso(p) })).filter(p => pasa(p.Metodo, p.Cuenta_Destino));
  const egr = eg.egresos.filter(e => e.ID_Egreso && e.Estado === 'Activo').map(e => ({ ...e, _f: E.fechaEfectivaEgreso(e) })).filter(e => pasa(e.Metodo, e.Cuenta_Origen));
  const enRango = l => l.filter(x => x._f && x._f >= desde && x._f <= hasta);
  const ingR = enRango(ing), egrR = enRango(egr);
  const tIng = sumar(ingR, val), tEgr = sumar(egrR, val);

  // por depositar / por debitar (sin fecha efectiva; sin límite de fechas)
  const enMano = ing.filter(p => p.Cuenta_Destino === EFECTIVO_MANO && !fechaValida(normalizarFecha(p.Fecha_Banco)));
  const porAcreditar = ing.filter(p => !p._f);
  const porDebitar = egr.filter(e => !e._f);

  // flujo por cuenta
  const flujo = CUENTAS.filter(c => sCta.includes(c)).map(c => {
    const i = sumar(ingR.filter(p => p.Cuenta_Destino === c), val), o = sumar(egrR.filter(e => e.Cuenta_Origen === c), val);
    return `<tr><td>${esc(c)}</td><td class="num">${usd(i)}</td><td class="num">${usd(o)}</td><td class="num ${r2(i - o) < 0 ? 'neg' : ''}"><b>${usd(r2(i - o))}</b></td></tr>`;
  }).join('');

  // pagos a empleados del año (sin filtros de cuenta/método: importa cuánto se le entregó a cada uno)
  const nom = eg.egresos.filter(e => e.ID_Egreso && e.Estado === 'Activo' && e.Tipo === 'Nómina').map(e => ({ e, f: E.fechaEfectivaEgreso(e) })).filter(x => x.f.startsWith(anio));
  const nomPend = eg.egresos.filter(e => e.ID_Egreso && e.Estado === 'Activo' && e.Tipo === 'Nómina' && !E.fechaEfectivaEgreso(e));
  const porEmp = {};
  nom.forEach(({ e, f }) => { const k = e.Beneficiario || '(sin nombre)'; porEmp[k] = porEmp[k] || new Array(12).fill(0); const m = +f.slice(5, 7) - 1; porEmp[k][m] = r2(porEmp[k][m] + val(e)); });
  const nombres = Object.keys(porEmp).sort((a, b) => sumar(porEmp[b], x => x) - sumar(porEmp[a], x => x));
  const totMes = MESES.map((_, i) => r2(nombres.reduce((a, k) => a + porEmp[k][i], 0)));
  const tablaEmp = nombres.length ? `<div class="scroll"><table><tr><th>Empleado</th>${MESES.map(m => `<th class="num">${m}</th>`).join('')}<th class="num">Total ${esc(anio)}</th></tr>
    ${nombres.map(k => `<tr><td>${esc(k)}</td>${porEmp[k].map(v => `<td class="num">${v ? usd(v) : '<small>—</small>'}</td>`).join('')}<td class="num"><b>${usd(sumar(porEmp[k], x => x))}</b></td></tr>`).join('')}
    <tr><td><b>Total</b></td>${totMes.map(v => `<td class="num"><b>${v ? usd(v) : '—'}</b></td>`).join('')}<td class="num"><b>${usd(sumar(totMes, x => x))}</b></td></tr></table></div>` : '<p><small>Sin pagos a empleados con fecha de banco en este año.</small></p>';
  const sinPago = emps.filter(x => x.activo && !porEmp[x.n]).map(x => x.n);

  // egresos vs ingresos por mes del año (con filtros)
  const mesI = MESES.map((_, i) => sumar(ing.filter(p => p._f && p._f.startsWith(anio) && +p._f.slice(5, 7) - 1 === i), val));
  const mesE = MESES.map((_, i) => sumar(egr.filter(e => e._f && e._f.startsWith(anio) && +e._f.slice(5, 7) - 1 === i), val));
  const tablaMes = `<div class="scroll"><table><tr><th>${esc(anio)}</th>${MESES.map(m => `<th class="num">${m}</th>`).join('')}<th class="num">Total</th></tr>
    <tr><td>Ingresos</td>${mesI.map(v => `<td class="num">${v ? usd(v) : '<small>—</small>'}</td>`).join('')}<td class="num"><b>${usd(sumar(mesI, x => x))}</b></td></tr>
    <tr><td>Egresos</td>${mesE.map(v => `<td class="num">${v ? usd(v) : '<small>—</small>'}</td>`).join('')}<td class="num"><b>${usd(sumar(mesE, x => x))}</b></td></tr>
    <tr><td><b>Neto</b></td>${mesI.map((v, i) => { const n = r2(v - mesE[i]); return `<td class="num ${n < 0 ? 'neg' : ''}"><b>${v || mesE[i] ? usd(n) : '—'}</b></td>`; }).join('')}<td class="num"><b>${usd(r2(sumar(mesI, x => x) - sumar(mesE, x => x)))}</b></td></tr></table></div>`;

  // clasificación por mes: cada categoría en filas, meses en columnas
  const matMes = (l, f) => {
    const cs = {};
    l.filter(x => x._f && x._f.startsWith(anio)).forEach(x => { const k = f(x) || 'Sin categoría'; cs[k] = cs[k] || new Array(12).fill(0); const m = +x._f.slice(5, 7) - 1; cs[k][m] = r2(cs[k][m] + val(x)); });
    const ks = Object.keys(cs).sort((a, b) => sumar(cs[b], z => z) - sumar(cs[a], z => z));
    if (!ks.length) return '<p><small>Sin movimientos en este año.</small></p>';
    const tm = MESES.map((_, i) => r2(ks.reduce((a, k) => a + cs[k][i], 0)));
    return `<div class="scroll"><table><tr><th>${esc(anio)}</th>${MESES.map(m => `<th class="num">${m}</th>`).join('')}<th class="num">Total</th></tr>
      ${ks.map(k => `<tr><td>${esc(k)}</td>${cs[k].map(v => `<td class="num">${v ? usd(v) : '<small>—</small>'}</td>`).join('')}<td class="num"><b>${usd(sumar(cs[k], z => z))}</b></td></tr>`).join('')}
      <tr><td><b>Total</b></td>${tm.map(v => `<td class="num"><b>${v ? usd(v) : '—'}</b></td>`).join('')}<td class="num"><b>${usd(sumar(tm, z => z))}</b></td></tr></table></div>`;
  };

  // por categoría en el rango
  const cat = (l, f) => { const m = {}; l.forEach(x => { const k = f(x) || 'Sin categoría'; m[k] = r2((m[k] || 0) + val(x)); }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const tcat = (arr, tot) => arr.length ? `<div class="scroll"><table>${arr.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${usd(v)}</td></tr>`).join('')}<tr><td><b>Total</b></td><td class="num"><b>${usd(tot)}</b></td></tr></table></div>` : '<p><small>Sin movimientos.</small></p>';

  const lista = (l, tit, f) => l.length ? `<div class="scroll"><table><tr><th>Fecha</th><th>${tit}</th><th>Método y cuenta</th><th class="num">Valor</th></tr>${l.slice().sort((a, b) => f.fecha(a).localeCompare(f.fecha(b))).map(x => `<tr><td>${esc(f.fecha(x))}</td><td>${esc(f.quien(x))}</td><td>${esc(x.Metodo)} · <small>${esc(f.cuenta(x))}</small></td><td class="num">${usd(val(x))}</td></tr>`).join('')}</table></div>` : '<p><small>Nada pendiente.</small></p>';
  const fIng = { fecha: p => normalizarFecha(p.Fecha_Recibido), quien: p => p.Pagador || p.Cliente || p.Concepto, cuenta: p => p.Cuenta_Destino };
  const fEgr = { fecha: e => normalizarFecha(e.Fecha_Pago), quien: e => e.Beneficiario || e.Categoria, cuenta: e => e.Cuenta_Origen };

  const aging = reporteAging(cobros, pg, tar, hoy);
  const base = { metodo: sMet.length === METODOS.length ? '' : sMet, cuenta: sCta.length === CUENTAS.length ? '' : sCta };
  const mesAct = hoy.slice(0, 7);
  const [ay, am] = [+hoy.slice(0, 4), +hoy.slice(5, 7)];
  const finMes = new Date(Date.UTC(ay, am, 0)).toISOString().slice(0, 10);
  const css = `.rep .its .scroll{margin:0 0 8px;} .rep td,.rep th{padding:6px 8px;} .rep td small{color:#c2c8cd;} .rep h4{margin:8px 0 4px;font-size:13.5px;font-weight:600;}
    .rep .its p{margin:4px 0 8px;} .tbar{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px;} .tbar .btn{padding:4px 10px;font-size:13px;}
    .rfil{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 16px;background:none;border:0;padding:0;}
    .rfil .sep{width:1px;height:24px;background:var(--line);margin:0 4px;}
    .dd{position:relative;} .dd>summary{list-style:none;height:36px;display:inline-flex;align-items:center;gap:6px;padding:0 12px;border:1px solid #cdd3d9;border-radius:8px;background:#fff;font-size:14px;cursor:pointer;}
    .dd>summary::-webkit-details-marker{display:none;} .dd>summary small{color:var(--gray-d);font-size:13px;}
    .dd .lst{position:absolute;top:calc(100% + 4px);left:0;z-index:30;background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 10px 30px rgba(36,55,70,.18);padding:8px;min-width:220px;}
    .dd .lst label{display:flex;gap:8px;align-items:center;padding:6px 8px;border-radius:6px;font-size:14px;cursor:pointer;} .dd .lst label:hover{background:#f3f5f7;}
    .graf{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px 20px 8px;margin:0 0 12px;}
    .graf h3{margin:0 0 8px;font-size:15px;font-weight:600;display:flex;gap:12px;align-items:baseline;flex-wrap:wrap;} .graf h3 small{font-weight:400;color:var(--gray-d);font-size:13px;}
    .ley{margin-left:auto;display:flex;gap:16px;font-size:12.5px;color:var(--gray-d);font-weight:400;} .ley i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px;}
    .graf svg text{font-family:Inter,sans-serif;font-size:11px;fill:#8a949c;}
    .gwrap{position:relative;} .zona{cursor:default;}
    .gtip{position:absolute;top:0;pointer-events:none;background:#fff;border:1px solid var(--line);border-radius:8px;box-shadow:0 8px 24px rgba(36,55,70,.15);padding:8px 12px;font-size:13px;display:grid;grid-template-columns:auto auto;gap:2px 16px;min-width:180px;}
    .gtip b{grid-column:1/-1;font-weight:600;margin-bottom:2px;} .gtip span{color:var(--gray-d);} .gtip i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;}
    .gtip em{font-style:normal;text-align:right;font-variant-numeric:tabular-nums;font-weight:500;} .gtip em.neg{color:#b91c1c;}
    .pans{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start;margin:0 0 16px;} .pans .pan{margin:0;} .pan.ancho{grid-column:1/-1;}
    @media(max-width:800px){.pans{grid-template-columns:1fr;}}`;
  const todos = sCta.length === CUENTAS.length && sMet.length === METODOS.length;
  const MESES_L = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const url = (a, mm) => '/cartera/reportes?' + esc(qsDe({ anio: String(a), m: mm, ...base }));
  const mover = d => { if (m === 'todo') return url(+anio + d, 'todo'); const t = (+anio) * 12 + (+m - 1) + d; return url(Math.floor(t / 12), String(t % 12 + 1).padStart(2, '0')); };
  const periodo = m === 'todo' ? 'Año ' + anio : MESES_L[+m - 1][0].toUpperCase() + MESES_L[+m - 1].slice(1) + ' de ' + anio;
  const anios = []; for (let a = Math.min(+anio, 2024); a <= Math.max(+anio, ay + 1); a++) anios.push(a);
  const dd = (nombre, etiqueta, ops, sel, todasTxt) => `<details class="dd"><summary>${etiqueta} <small>${sel.length === ops.length ? todasTxt : sel.length + ' de ' + ops.length} ▾</small></summary><div class="lst">${ops.map(o => `<label><input type="checkbox" name="${nombre}" value="${esc(o)}"${sel.includes(o) ? ' checked' : ''}> ${esc(o)}</label>`).join('')}</div></details>`;
  const tDep = sumar(enMano, val), tAcr = sumar(porAcreditar, val), tDeb = sumar(porDebitar, val), neto = r2(tIng - tEgr);
  const nPag = n => n + (n === 1 ? ' pago' : ' pagos');
  const ctas = CUENTAS.filter(c => sCta.includes(c)), mets = METODOS.filter(m => sMet.includes(m));
  const totEmp = sumar(totMes, x => x), netoAnio = r2(sumar(mesI, x => x) - sumar(mesE, x => x));

    return `${layout.head('Reportes', CSS + CSS_PAGOS + css, 'rep')}
${layout.cabecera({ titulo: 'Reportes — ' + periodo, seccion: 'cartera', activa: 'reportes', admin })}
<form class="filtros rfil" method="GET" action="/cartera/reportes">
  <a class="btn" href="${mover(-1)}" title="Anterior">←</a><b style="min-width:150px;text-align:center;font-weight:600">${esc(periodo)}</b><a class="btn" href="${mover(1)}" title="Siguiente">→</a><span class="sep"></span>
  <select name="m" aria-label="Mes">${MESES_L.map((n, i) => { const v = String(i + 1).padStart(2, '0'); return `<option value="${v}"${m === v ? ' selected' : ''}>${n[0].toUpperCase() + n.slice(1)}</option>`; }).join('')}<option value="todo"${m === 'todo' ? ' selected' : ''}>Todo el año</option></select>
  <select name="anio" aria-label="Año">${anios.map(a => `<option${String(a) === anio ? ' selected' : ''}>${a}</option>`).join('')}</select>
  <a class="btn${m === 'todo' ? ' hoy' : ''}" href="${url(anio, 'todo')}">Todo el año</a>${anio + '-' + m !== mesAct ? `<a class="btn" href="${url(ay, mesAct.slice(5))}">Mes actual</a>` : ''}<span class="sep"></span>
  ${dd('metodo', 'Métodos', METODOS, sMet, 'todos')}${dd('cuenta', 'Cuentas', CUENTAS, sCta, 'todas')}
</form>
${layout.kpis([['Ingresos', usd(tIng)], ['Egresos', usd(tEgr)], ['Neto', usd(neto), neto < 0 ? 'neg' : ''], ['Por depositar', usd(tDep), tDep > EPS ? 'a' : ''], ['Por acreditar', usd(tAcr), tAcr > EPS ? 'a' : ''], ['Por debitar', usd(tDeb)]])}
<div class="graf"><h3>Ingresos vs egresos ${esc(anio)} <small>por mes, fecha de banco${todos ? '' : ' · con filtro de cuentas o métodos'}</small>
  <span class="ley"><span><i style="background:#4a6072"></i>Ingresos</span><span><i style="background:#c9d0d6"></i>Egresos</span><span><i style="background:#FFB600;height:3px;vertical-align:3px"></i>Neto</span></span></h3>
  ${grafico(mesI, mesE, anio === hoy.slice(0, 4) ? +hoy.slice(5, 7) - 1 : -1)}</div>
<details class="ayuda"><summary>Cómo se calcula</summary><ul>
<li>Se usa la fecha de banco; el efectivo en mano usa su propia fecha</li>
<li>Lo que aún no tiene fecha de banco no entra en ingresos ni egresos y aparece en Pendientes de banco</li>
<li>Pendientes de banco y el análisis del año no dependen de las fechas Desde y Hasta</li></ul></details>
<div class="pans">
<div class="pan"><h3>Movimiento del período</h3>
${sec('Ingresos', pestanas([['Por cuenta y método', matriz(ingR, ctas, mets, p => p.Cuenta_Destino, p => p.Metodo, val)], ['Por categoría', tcat(cat(ingR, nombreIngreso), tIng)]]), tIng > EPS, { nota: 'por cuenta y método', valor: usd(tIng), vacia: tIng <= EPS })}
${sec('Egresos', pestanas([['Por cuenta y método', matriz(egrR, ctas, mets, e => e.Cuenta_Origen, e => e.Metodo, val)], ['Por categoría', tcat(cat(egrR, e => e.Categoria), tEgr)]]), false, { nota: 'por cuenta y método', valor: usd(tEgr), vacia: tEgr <= EPS })}
${sec('Conciliación por cuenta', `<div class="scroll"><table><tr><th>Cuenta</th><th class="num">Ingresos</th><th class="num">Egresos</th><th class="num">Neto</th></tr>${flujo}<tr><td><b>Total</b></td><td class="num"><b>${usd(tIng)}</b></td><td class="num"><b>${usd(tEgr)}</b></td><td class="num"><b>${usd(neto)}</b></td></tr></table></div>`, false, { valor: usd(neto), tono: neto < 0 ? 'r' : '', vacia: tIng <= EPS && tEgr <= EPS })}
</div>
<div class="pan"><h3>Pendientes de banco</h3>
${sec('Efectivo por depositar', lista(enMano, 'Pagador', fIng), false, { nota: nPag(enMano.length), valor: usd(tDep), tono: 'a', vacia: !enMano.length })}
${sec('Ingresos por acreditar', lista(porAcreditar, 'Pagador', fIng), false, { nota: nPag(porAcreditar.length) + ' sin fecha de banco', valor: usd(tAcr), tono: 'a', vacia: !porAcreditar.length })}
${sec('Egresos por debitar', lista(porDebitar, 'Beneficiario / categoría', fEgr), false, { nota: nPag(porDebitar.length), valor: usd(tDeb), vacia: !porDebitar.length })}
</div>
<div class="pan ancho"><h3>Análisis ${esc(anio)}</h3>
${sec('Pagos a empleados', tablaEmp + (nomPend.length ? `<p><small style="color:var(--gray-d)">Hay ${nomPend.length} pago(s) de nómina por debitar (${usd(sumar(nomPend, val))}) que aún no cuentan aquí.</small></p>` : '') + (sinPago.length ? `<p><small style="color:var(--gray-d)">Empleados activos sin pagos en ${esc(anio)}: ${esc(sinPago.join(', '))}.</small></p>` : ''), false, { nota: 'por mes, sin importar la cuenta', valor: usd(totEmp) })}
${sec('Ingresos y egresos por mes', pestanas([['Resumen', tablaMes], ['Ingresos por categoría', matMes(ing, nombreIngreso)], ['Egresos por categoría', matMes(egr, e => e.Categoria)]]), false, { nota: 'resumen y por categoría', valor: usd(netoAnio) + ' neto', tono: netoAnio < 0 ? 'r' : '' })}
${aging}
</div>
</div>
<script>${SCRIPT_TABS}</script>
</body></html>`;
}

function rutas(app, auth) {
  app.get('/cartera/reportes', auth.requiereAdmin, async (req, res) => {
    try { res.set('Content-Type', 'text/html; charset=utf-8'); res.send(await paginaReportes(req.query, req.admin)); }
    catch (e) { console.error('Error en GET /cartera/reportes:', e); res.status(500).send('Error cargando los reportes: ' + e.message); }
  });
}

module.exports = { rutas, paginaReportes };
