const { leerHoja, agregarFila, agregarFilas, actualizarCeldas, asegurarHoja } = require('./sheets');
const { normalizarFecha, fechaValida, hoyFlorida, filasDelRango, diaSemana } = require('./agenda');
const layout = require('./layout');
const E = require('./enlaces');
const P = () => require('./pagos'); // carga diferida: pagos.js usa los helpers de este archivo
const N = () => require('./notas'); // carga diferida: notas.js usa los helpers de este archivo
const Q = () => require('./calidad'); // carga diferida: calidad.js usa los helpers de este archivo
const S = () => require('./servicio'); // estilos de las fichas (tarjetas, siguiente paso)
const Dir = () => require('./directorio'); // datos del cliente (CLIENTES + SITIOS)
const esc = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r2 = x => Math.round(x * 100) / 100;
const usd = n => (n < 0 ? '− $' : '$') + Math.abs(n || 0).toFixed(2);
const p2 = n => String(n).padStart(2, '0');
const { ahora } = require('./tiempo');
const err = g => ({ ok: false, general: g });
// Acciones de una fila: un botón principal y el resto en el menú "⋯"
const accBtn = (modo, txt, id, t, cls) => `<button class="${cls}" data-modo="${modo}" data-id="${esc(id)}" data-t="${esc(t)}" onclick="tcAbrir(this)">${txt}</button>`;
const menuAcc = (principal, otros) => principal + `<details class="mnu"><summary class="btn mini">⋯</summary><div class="mnu-l">${otros}</div></details>`;
// Menú ⋯ de una fila: todas las acciones adentro. peligro = las que deshacen (van al final, separadas y en rojo)
const menuFila = (items, peligro) => layout.menuFila(items, peligro);

function numero(t) {
  let s = String(t ?? '').replace(/[$\s]/g, '');
  if (!s) return NaN;
  const neg = s.startsWith('-') || s.startsWith('−'); s = s.replace(/^[-−]/, '');
  const c = s.lastIndexOf(','), p = s.lastIndexOf('.');
  if (c >= 0 && p >= 0) s = c > p ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (c >= 0) s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  const n = parseFloat(s);
  return neg ? -n : n;
}
const mesValido = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m || '');
function sumarMes(m, n) { const [a, b] = m.split('-').map(Number); return new Date(Date.UTC(a, b - 1 + n, 1)).toISOString().slice(0, 7); }

const CFG_H = ['Clave', 'Valor', 'Descripcion'];
const CS_H = ['ID_Cobro', 'Clave', 'Fecha', 'Cliente', 'Pagador', 'Empleados', 'IDs_Programacion', 'Estado', 'Motivo', 'Valor_Base', 'Valor_Original', 'Decision', 'Decidido_Por', 'Fecha_Decision', 'Origen', 'Fecha_Creacion'];
const NV_H = ['ID_Novedad', 'Cliente', 'Fecha_Servicio', 'ID_Programacion', 'Tipo', 'Detalle', 'Monto', 'Estado', 'Registrado_Por', 'Fecha_Registro', 'Retroactivo', 'Anulado_Por', 'Motivo_Anulacion'];
const BIT_H = ['Fecha_Hora', 'ID_Cobro', 'Accion', 'Detalle', 'Motivo', 'Admin'];
const TIPOS_NV = ['Tiempo adicional', 'Trabajo adicional', 'Productos o materiales', 'Otro cobro extra', 'Valor final del servicio'];
const TIPO_FINAL = 'Valor final del servicio';

// Una sola escritura a la vez (evita IDs repetidos y filas duplicadas)
let cola = Promise.resolve();
const enCola = fn => { const p = cola.then(fn); cola = p.catch(() => {}); return p; };

const aseguradas = new Set();
async function cargarTabla(nombre, headers, directo) {
  if (!aseguradas.has(nombre)) { await asegurarHoja(nombre, headers); aseguradas.add(nombre); }
  const d = await leerHoja(nombre, directo ? {} : { cache: true });
  const lista = [];
  lista.h = (d[0] && d[0].length) ? d[0] : headers;
  for (let i = 1; i < d.length; i++) {
    const o = { _fila: i + 1 };
    lista.h.forEach((n, j) => { o[n] = d[i][j] === undefined ? '' : String(d[i][j]); });
    lista.push(o);
  }
  return lista;
}
const aFila = (h, o) => h.map(k => o[k] ?? '');
const poner = (hoja, lista, o, mapa) => actualizarCeldas(hoja, Object.entries(mapa)
  .map(([k, v]) => ({ fila: o._fila, columna: lista.h.indexOf(k) + 1, valor: v })).filter(x => x.columna > 0));
async function bit(id, accion, detalle, motivo, admin) {
  await asegurarHoja('COBROS_BITACORA', BIT_H);
  await agregarFila('COBROS_BITACORA', [ahora(), id || '', accion, detalle, motivo || '', admin]);
}

async function cargarConfig() {
  if (!aseguradas.has('CONFIG_CARTERA')) { await asegurarHoja('CONFIG_CARTERA', CFG_H); aseguradas.add('CONFIG_CARTERA'); }
  let d = await leerHoja('CONFIG_CARTERA', { cache: true });
  const defecto = hoyFlorida().slice(0, 8) + '01';
  if (d.length < 2) {
    await agregarFila('CONFIG_CARTERA', ['Fecha_Inicio_Cobros', defecto, 'Se generan cobros de los servicios desde esta fecha (AAAA-MM-DD). Para cargar meses anteriores, pon una fecha más antigua.']);
    d = [CFG_H, ['Fecha_Inicio_Cobros', defecto]];
  }
  const h = d[0], iK = h.indexOf('Clave'), iV = h.indexOf('Valor');
  let inicio = null;
  d.slice(1).forEach(f => { if (String(f[iK] || '').trim() === 'Fecha_Inicio_Cobros') inicio = normalizarFecha(f[iV]); });
  return { inicio: fechaValida(inicio) ? inicio : defecto };
}

async function cargarTarifas() {
  const d = await leerHoja('SITIOS', { cache: true });
  const out = { mapa: {}, hayColumna: false };
  if (d.length < 2) return out;
  const h = d[0], iN = h.indexOf('Nombre_Cliente'), iT = h.indexOf('Tarifa_Servicio'), iP = h.indexOf('Pagador'), iE = h.indexOf('Estatus'), iM = h.indexOf('Metodo_Pago'), iNp = h.indexOf('Nota_Pago');
  out.hayColumna = iT >= 0;
  if (iN < 0) return out;
  const val = (f, i) => i >= 0 ? String(f[i] || '').trim() : '';
  for (let i = 1; i < d.length; i++) {
    const n = String(d[i][iN] || '').trim();
    if (!n) continue;
    const activo = iE < 0 ? true : String(d[i][iE] || '').trim() === 'Activo';
    if (out.mapa[n] && out.mapa[n].activo && !activo) continue;
    out.mapa[n] = { tarifa: iT >= 0 ? numero(d[i][iT]) : NaN, pagador: val(d[i], iP), metodo: val(d[i], iM), nota: val(d[i], iNp), activo };
  }
  return out;
}

// ---------- generación de cobros a partir de la agenda (las inspecciones no entran) ----------
function agrupar(filas) {
  const g = new Map();
  filas.filter(r => r.Cliente && r.ID_Programacion && (r.Tipo_Servicio || 'Limpieza') !== 'Inspeccion').forEach(r => {
    const cliente = r.Cliente.trim(), clave = `${cliente}|${r._fecha}`;
    if (!g.has(clave)) g.set(clave, { clave, cliente, fecha: r._fecha, rows: [] });
    g.get(clave).rows.push(r);
  });
  return [...g.values()];
}
const motivosCanc = g => [...new Set(g.rows.map(r => String(r.Motivo_Cancelacion || '').trim()).filter(Boolean))].join('; ');
function evaluar(g, hoy) {
  const act = g.rows.filter(r => r._estado !== 'Cancelado');
  if (!act.length) { const mc = motivosCanc(g); return { estado: 'Cancelado', motivo: 'Cancelado' + (mc ? ': ' + mc : '') }; }
  if (act.every(r => r._estado === 'Finalizado')) return { estado: 'Ejecutado', motivo: '' };
  if (g.fecha < hoy) return { estado: 'Por confirmar', motivo: 'Servicio sin cerrar (' + [...new Set(act.filter(r => r._estado !== 'Finalizado').map(r => r._estado))].join(', ') + ')' };
  return null; // servicio de hoy aún sin terminar: todavía no genera cobro
}

let ultimaSync = 0;
function sincronizar(forzar) {
  return enCola(async () => {
    if (!forzar && Date.now() - ultimaSync < 30000) return;
    const cfg = await cargarConfig();
    const hoy = hoyFlorida();
    const [filas, tar, lista] = await Promise.all([filasDelRango(cfg.inicio, hoy), cargarTarifas(), cargarTabla('COBROS_SERVICIO', CS_H, true)]);
    const apMapa = await P().aplicadoMapa();
    const porClave = new Map();
    const contadores = {};
    lista.forEach(o => {
      if (o.Clave) porClave.set(o.Clave, o);
      const m = String(o.ID_Cobro).match(/^(COB-\d{8}-)(\d+)$/);
      if (m) contadores[m[1]] = Math.max(contadores[m[1]] || 0, +m[2]);
    });
    const nuevas = [], celdas = [];
    const col = n => lista.h.indexOf(n) + 1;
    const set = (o, n, v) => { if (col(n) > 0) celdas.push({ fila: o._fila, columna: col(n), valor: v }); };

    for (const g of agrupar(filas)) {
      const ev = evaluar(g, hoy);
      const act = g.rows.filter(r => r._estado !== 'Cancelado');
      const base = act.length ? act : g.rows;
      const empleados = [...new Set(base.map(r => String(r.Empleado || '').trim()).filter(Boolean))].join(', ');
      const ids = base.map(r => r.ID_Programacion).join(',');
      const t = tar.mapa[g.cliente];
      const tarifa = t && t.tarifa > 0 ? r2(t.tarifa) : '';
      const o = porClave.get(g.clave);
      if (!o) {
        if (!ev) continue;
        const pref = 'COB-' + g.fecha.replace(/-/g, '') + '-';
        contadores[pref] = (contadores[pref] || 0) + 1;
        const ejec = ev.estado === 'Ejecutado';
        nuevas.push(aFila(lista.h, {
          ID_Cobro: pref + p2(contadores[pref]), Clave: g.clave, Fecha: g.fecha, Cliente: g.cliente, Pagador: t ? t.pagador : '',
          Empleados: empleados, IDs_Programacion: ids, Estado: ev.estado, Motivo: ev.motivo,
          Valor_Base: ejec ? tarifa : '', Valor_Original: ejec ? tarifa : '', Decision: 'Auto', Decidido_Por: 'Sistema', Fecha_Decision: ahora(), Origen: 'Normal', Fecha_Creacion: ahora(),
        }));
        continue;
      }
      if (o.Empleados !== empleados) set(o, 'Empleados', empleados);
      if (o.IDs_Programacion !== ids) set(o, 'IDs_Programacion', ids);
      if ((o.Decision || 'Auto') !== 'Auto' || !ev) continue; // lo decidido a mano no se toca
      if (o.Estado === 'Ejecutado' && ev.estado !== 'Ejecutado' && (apMapa[o.ID_Cobro] || 0) > 0) continue; // con pagos aplicados no cambia solo
      if (o.Estado !== ev.estado) {
        set(o, 'Estado', ev.estado); set(o, 'Motivo', ev.motivo);
        if (ev.estado === 'Ejecutado' && tarifa !== '') { set(o, 'Valor_Base', tarifa); set(o, 'Valor_Original', tarifa); }
      } else if (o.Estado === 'Ejecutado' && !(numero(o.Valor_Base) > 0) && tarifa !== '') {
        set(o, 'Valor_Base', tarifa); set(o, 'Valor_Original', tarifa);
      }
    }
    if (celdas.length) await actualizarCeldas('COBROS_SERVICIO', celdas);
    if (nuevas.length) await agregarFilas('COBROS_SERVICIO', nuevas);
    ultimaSync = Date.now();
  });
}

// ---------- acciones del administrador ----------
async function buscar(id) {
  const lista = await cargarTabla('COBROS_SERVICIO', CS_H, true);
  return { lista, c: lista.find(x => x.ID_Cobro === String(id || '').trim()) };
}
const motivoOk = m => String(m || '').trim().length >= 3;

function ejecutar({ id, valor, motivo, admin }) {
  return enCola(async () => {
    if (!motivoOk(motivo)) return err('El motivo es obligatorio (mínimo 3 caracteres).');
    const { lista, c } = await buscar(id);
    if (!c) return err('Cobro no encontrado.');
    if (!(c.Estado === 'Por confirmar' || (c.Estado === 'Cancelado' && c.Decision === 'Manual'))) return err('Este servicio no se puede pasar a Ejecutado.');
    let v;
    if (String(valor ?? '').trim() !== '') {
      v = numero(valor);
      if (!(v > 0)) return err('El valor no es válido.');
    } else {
      const t = (await cargarTarifas()).mapa[c.Cliente];
      v = t && t.tarifa > 0 ? t.tarifa : NaN;
      if (!(v > 0)) return err('Este sitio no tiene tarifa en SITIOS. Escribe el valor.');
    }
    v = r2(v);
    await poner('COBROS_SERVICIO', lista, c, { Estado: 'Ejecutado', Motivo: 'Manual: ' + String(motivo).trim(), Valor_Base: v, Valor_Original: c.Valor_Original || v, Decision: 'Manual', Decidido_Por: admin, Fecha_Decision: ahora() });
    await bit(c.ID_Cobro, 'Ejecutado', `${c.Estado} → Ejecutado, valor ${usd(v)}`, motivo, admin);
    return { ok: true };
  });
}

function cancelar({ id, motivo, admin }) {
  return enCola(async () => {
    if (!motivoOk(motivo)) return err('El motivo es obligatorio (mínimo 3 caracteres).');
    const { lista, c } = await buscar(id);
    if (!c) return err('Cobro no encontrado.');
    if (!['Por confirmar', 'Ejecutado'].includes(c.Estado)) return err('Este servicio ya está cancelado.');
    const apCanc = await P().aplicadoDe(c.ID_Cobro);
    if (apCanc > 0) return err(`Este servicio tiene ${usd(apCanc)} en pagos aplicados. Anula primero el pago.`);
    await poner('COBROS_SERVICIO', lista, c, { Estado: 'Cancelado', Motivo: String(motivo).trim(), Decision: 'Manual', Decidido_Por: admin, Fecha_Decision: ahora() });
    await bit(c.ID_Cobro, 'Cancelado', `${c.Estado} → Cancelado`, motivo, admin);
    return { ok: true };
  });
}

// Novedad de cobro: se registra desde la agenda (idProgramacion) o desde cartera (idCobro)
function registrarNovedad({ idCobro, idProgramacion, tipo, detalle, monto, admin }) {
  return enCola(async () => {
    if (!TIPOS_NV.includes(tipo)) return err('Tipo no válido.');
    if (String(detalle || '').trim().length < 3) return err('El detalle es obligatorio (mínimo 3 caracteres).');
    const final = tipo === TIPO_FINAL;
    const m = numero(monto);
    if (final ? !(m >= 0) : !(m > 0)) return err(final ? 'El valor final no es válido.' : 'El monto debe ser mayor que 0.');
    const hoy = hoyFlorida();
    const lista = await cargarTabla('COBROS_SERVICIO', CS_H, true);

    let cliente, fecha, idProg = '';
    if (idCobro) {
      const c = lista.find(x => x.ID_Cobro === String(idCobro).trim());
      if (!c) return err('Cobro no encontrado.');
      cliente = c.Cliente; fecha = normalizarFecha(c.Fecha); idProg = String(c.IDs_Programacion || '').split(',')[0];
    } else {
      const datos = await leerHoja('PROGRAMACION_DIARIA');
      if (!datos.length) return err('Servicio no encontrado.');
      const h = datos[0], ix = n => h.indexOf(n);
      const f = datos.slice(1).find(x => x[ix('ID_Programacion')] === String(idProgramacion || '').trim());
      if (!f) return err('Servicio no encontrado.');
      if ((f[ix('Tipo_Servicio')] || 'Limpieza') === 'Inspeccion') return err('Las inspecciones no se cobran.');
      if (f[ix('Cancelado')] === 'Sí') return err('El servicio está cancelado.');
      cliente = String(f[ix('Cliente')] || '').trim(); fecha = normalizarFecha(f[ix('Fecha_Servicio')]); idProg = String(idProgramacion).trim();
    }
    const clave = `${cliente}|${fecha}`;
    const c = lista.find(x => x.Clave === clave);
    if (c && c.Estado === 'Cancelado') return err('El servicio está cancelado: no genera cobro.');

    const [nv, tar] = await Promise.all([cargarTabla('NOVEDADES_COBRO', NV_H, true), cargarTarifas()]);
    let montoGuardar = r2(m), det = String(detalle).trim();
    if (final) {
      const activas = nv.filter(n => n.Cliente === cliente && normalizarFecha(n.Fecha_Servicio) === fecha && n.Estado === 'Activa');
      const t = tar.mapa[cliente];
      const base = c && numero(c.Valor_Base) > 0 ? numero(c.Valor_Base) : (t && t.tarifa > 0 ? t.tarifa : 0);
      const actual = r2(base + activas.reduce((a, n) => a + (numero(n.Monto) || 0), 0));
      montoGuardar = r2(m - actual);
      if (montoGuardar === 0) return err('El total del servicio ya es ese valor.');
      if (c) { const ap = await P().aplicadoDe(c.ID_Cobro); if (ap > 0 && r2(m) < ap) return err(`Ya hay ${usd(ap)} pagados: el valor final no puede ser menor. Anula primero el pago.`); }
      det = `Valor final ${usd(r2(m))} (antes ${usd(actual)}) — ${det}`;
    }
    const pref = 'NOV-' + hoy.replace(/-/g, '') + '-';
    const id = pref + p2(nv.filter(n => n.ID_Novedad.startsWith(pref)).length + 1);
    await agregarFila('NOVEDADES_COBRO', aFila(nv.h, { ID_Novedad: id, Cliente: cliente, Fecha_Servicio: fecha, ID_Programacion: idProg, Tipo: tipo, Detalle: det, Monto: montoGuardar, Estado: 'Activa', Registrado_Por: admin, Fecha_Registro: ahora(), Retroactivo: fecha < hoy ? 'Sí' : 'No' }));
    await bit(c ? c.ID_Cobro : '', 'Novedad', `${id} · ${cliente} ${fecha} · ${tipo}: ${usd(montoGuardar)}`, det, admin);
    return { ok: true };
  });
}

function anularNovedad({ id, motivo, admin }) {
  return enCola(async () => {
    if (!motivoOk(motivo)) return err('El motivo es obligatorio (mínimo 3 caracteres).');
    const nv = await cargarTabla('NOVEDADES_COBRO', NV_H, true);
    const n = nv.find(x => x.ID_Novedad === String(id || '').trim());
    if (!n) return err('Novedad no encontrada.');
    if (n.Estado !== 'Activa') return err('La novedad ya estaba anulada.');
    const cg = (await cargarTabla('COBROS_SERVICIO', CS_H, true)).find(x => x.Clave === `${n.Cliente}|${normalizarFecha(n.Fecha_Servicio)}`);
    if (cg) {
      const ap = await P().aplicadoDe(cg.ID_Cobro);
      if (ap > 0) {
        const nov = r2(nv.filter(x => x.Cliente === n.Cliente && normalizarFecha(x.Fecha_Servicio) === normalizarFecha(n.Fecha_Servicio) && x.Estado === 'Activa').reduce((a, x) => a + (numero(x.Monto) || 0), 0));
        const nuevo = r2((numero(cg.Valor_Base) > 0 ? numero(cg.Valor_Base) : 0) + nov - (numero(n.Monto) || 0));
        if (nuevo < ap - 0.004) return err(`Hay ${usd(ap)} pagados: al anular, el total (${usd(nuevo)}) quedaría por debajo. Anula primero el pago.`);
      }
    }
    await poner('NOVEDADES_COBRO', nv, n, { Estado: 'Anulada', Anulado_Por: admin, Motivo_Anulacion: String(motivo).trim() });
    const c = (await cargarTabla('COBROS_SERVICIO', CS_H, true)).find(x => x.Clave === `${n.Cliente}|${normalizarFecha(n.Fecha_Servicio)}`);
    await bit(c ? c.ID_Cobro : '', 'Anular novedad', `${n.ID_Novedad} · ${n.Tipo}: ${usd(numero(n.Monto) || 0)}`, motivo, admin);
    return { ok: true };
  });
}

// ---------- botón y diálogo para la agenda ----------
function botonNovedad(r) {
  if ((r.Tipo_Servicio || 'Limpieza') === 'Inspeccion' || r._estado === 'Cancelado') return '';
  return `<button class="btn" data-id="${esc(r.ID_Programacion)}" data-t="${esc(r.Cliente + ' · ' + r._fecha)}" onclick="nvAbrir(this)">Novedad de cobro</button>`;
}
function dialogoNovedad() {
  return `<style>${CSS_DETALLE}</style>

  <dialog id="nvDlg"><h3 style="margin-top:0;">Novedad de cobro</h3><p id="nvT" style="margin:0 0 6px;color:#555;font-size:14px;"></p>
  <label>Tipo<select id="nvTipo" onchange="nvTipo()">${TIPOS_NV.map(t => `<option>${esc(t)}</option>`).join('')}</select></label>
  <label>Detalle (obligatorio)<input type="text" id="nvDet" maxlength="200"></label>
  <label><span id="nvLbl">Monto (USD)</span><input type="number" id="nvMonto" min="0" step="0.01"></label>
  <p style="font-size:12px;color:#777;">"Valor final del servicio": escribe lo que se va a cobrar en total ($0 = cortesía). El sistema calcula el ajuste.</p>
  <p id="nvErr" style="color:#b91c1c;font-size:13px;"></p>
  <button class="btn hoy" onclick="nvGuardar()">Guardar</button> <button class="btn" onclick="document.getElementById('nvDlg').close()">Cancelar</button></dialog>
<script>
var nvId=null;function tcDetalle(id){var r=document.getElementById('det-'+id);r.style.display=r.style.display==='none'?'table-row':'none';}
function nvE(i){return document.getElementById(i);}
function nvTipo(){nvE('nvLbl').textContent=nvE('nvTipo').value==='${TIPO_FINAL}'?'Valor final a cobrar (USD)':'Monto (USD)';}
function nvAbrir(b){nvId=b.dataset.id;nvE('nvT').textContent=b.dataset.t;nvE('nvTipo').selectedIndex=0;nvE('nvDet').value='';nvE('nvMonto').value='';nvE('nvErr').textContent='';nvTipo();nvE('nvDlg').showModal();}
function nvGuardar(){var d=nvE('nvDet').value.trim(),v=nvE('nvMonto').value.trim();
if(d.length<3){nvE('nvErr').textContent='El detalle es obligatorio.';return;}
if(v===''||!(parseFloat(v)>=0)){nvE('nvErr').textContent='El monto no es válido.';return;}
fetch('/cartera/novedad',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idProgramacion:nvId,tipo:nvE('nvTipo').value,detalle:d,monto:v})}).then(function(r){return r.json();}).then(function(j){if(j.ok){TC.toast('Novedad de cobro registrada.');setTimeout(function(){location.reload();},700);}else{nvE('nvErr').textContent=j.general||'Error';}}).catch(function(){nvE('nvErr').textContent='Error de conexión';});}
</script>`;
}

// ---------- página ----------
const CSS = `
body{font-family:-apple-system,Arial,sans-serif;margin:0;padding:20px 28px;color:#222;background:#f6f7f9;}
a{color:#1d4ed8;text-decoration:none;}
.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:8px;}
.nav{display:flex;gap:8px;align-items:center;margin-bottom:14px;flex-wrap:wrap;}
.btn{background:#fff;border:1px solid #ccc;border-radius:6px;padding:7px 12px;font-size:14px;cursor:pointer;color:#222;display:inline-block;}
.mini{padding:2px 8px;font-size:12px;margin:2px 2px 0 0;}
.hoy{background:#2e7d32;color:#fff;border-color:#2e7d32;}
.aviso{background:#eef2ff;border-radius:6px;padding:8px 12px;font-size:14px;margin-bottom:12px;}
.aviso.r{background:#fef2f2;} .aviso.y{background:#fffbeb;}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;margin-bottom:18px;}
th,td{padding:8px 10px;text-align:left;font-size:13px;border-bottom:1px solid #eee;vertical-align:top;}
th{background:#f1f3f5;} tfoot td{font-weight:700;background:#f9fafb;}
.num{text-align:right;white-space:nowrap;} .neg{color:#b91c1c;} .anu{color:#999;text-decoration:line-through;}
.est{padding:2px 8px;border-radius:10px;font-size:12px;background:#e5e7eb;}
.est.ok{background:#bbf7d0;} .est.rev{background:#fecaca;} .est.cn{background:#e5e7eb;color:#555;}
.mp{display:inline-block;margin-left:6px;font-size:12px;color:var(--gray-d);} .mp::before{content:'· ';}
.cnav{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 16px;} .cnav .sep{width:1px;height:24px;background:var(--line);margin:0 4px;}
.cnav .per{min-width:150px;text-align:center;font-weight:600;} .cnav .sync{margin-left:auto;display:flex;gap:12px;align-items:center;font-size:13px;}
.st{display:inline-flex;align-items:center;gap:8px;white-space:nowrap;} .st i{width:8px;height:8px;border-radius:50%;flex:none;}
small.stn{display:block;color:var(--gray-d);font-size:12.5px;margin-top:2px;}
table.cob td{vertical-align:middle;padding:10px 14px;} td.fe{white-space:nowrap;color:var(--gray-d);font-variant-numeric:tabular-nums;} td.fe b{color:var(--navy);font-weight:500;}
td.emp{color:var(--gray-d);font-size:13px;} td.cero{color:#c2c8cd;} td.pend{color:#b45309;} td.venc{color:#b91c1c;}
tr.canc-c td{color:#9aa3ab;} td.acc-c{text-align:right;width:48px;}
details.nvd summary{cursor:pointer;color:var(--gray-d);} details.nvd>div{text-align:left;}
a.vcob{font-size:12.5px;margin-left:8px;}

small{color:#777;}
.scroll{max-height:340px;overflow:auto;margin-bottom:18px;border-radius:8px;} .scroll table{margin-bottom:0;overflow:visible;}
.res th{position:sticky;top:0;z-index:1;} .res tfoot td{position:sticky;bottom:0;}
.tf th{position:sticky;top:0;z-index:1;} .scroll.g{max-height:calc(100vh - 250px);min-height:260px;}
table.tc{table-layout:fixed;} table.tc td{overflow-wrap:anywhere;} table.tc .btn{white-space:normal;}
table.tc th:nth-child(1){width:8%;} table.tc th:nth-child(2){width:28%;} table.tc th:nth-child(3){width:13%;} table.tc th:nth-child(4){width:8%;}
table.tc th:nth-child(5){width:14%;} table.tc th:nth-child(6){width:8%;} table.tc th:nth-child(7){width:11%;} table.tc th:nth-child(8){width:10%;}
table.tf{table-layout:fixed;} table.tf td{overflow-wrap:anywhere;} table.tf .btn{white-space:normal;}
table.tf th:nth-child(1){width:8%;} table.tf th:nth-child(2){width:16%;} table.tf th:nth-child(3){width:11%;} table.tf th:nth-child(4){width:14%;}
table.tf th:nth-child(5){width:7%;} table.tf th:nth-child(6){width:15%;} table.tf th:nth-child(7){width:7%;} table.tf th:nth-child(8){width:11%;} table.tf th:nth-child(9){width:11%;}
.filtros{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;} .filtros select{padding:7px;border:1px solid #ccc;border-radius:6px;font-size:14px;}
td details summary{cursor:pointer;color:#1d4ed8;}
dialog{border:1px solid #ccc;border-radius:10px;padding:18px;max-width:360px;width:90%;}
dialog label{display:block;margin:10px 0;font-size:14px;}
dialog input,dialog select{width:100%;padding:8px;font-size:15px;border:1px solid #ccc;border-radius:6px;box-sizing:border-box;}`;

const SCRIPT = `
function $(i){return document.getElementById(i);}
function post(url,data,errId){fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}).then(function(r){return r.json();}).then(function(j){if(j.ok){location.reload();}else{$(errId).textContent=j.general||'Error';}}).catch(function(){$(errId).textContent='Error de conexión';});}
var modo=null,idSel=null;
function tcDetalle(id){var r=document.getElementById('det-'+id);r.style.display=r.style.display==='none'?'table-row':'none';}
function tcBuscar(q){q=q.toLowerCase().trim();document.querySelectorAll('.res tr[data-n]').forEach(function(tr){tr.style.display=tr.dataset.n.indexOf(q)>=0?'':'none';});}

var AYUDA={ejecutar:'Deja el valor vacío para usar la tarifa del sitio.',novedad:'',cancelar:'',anular:''};
function tcTipo(){$('rvt').textContent=$('dtipo').value==='${TIPO_FINAL}'?'Valor final a cobrar (USD)':'Monto (USD)';
$('dh').textContent=$('dtipo').value==='${TIPO_FINAL}'?'Escribe el total a cobrar ($0 = cortesía). El sistema calcula el ajuste.':'';}
function tcAbrir(b){modo=b.dataset.modo;idSel=b.dataset.id;$('dt').textContent=b.dataset.t;$('dv').value='';$('dd').value='';$('dm').value='';$('de').textContent='';
$('rt').style.display=modo==='novedad'?'block':'none';
$('rd').style.display=modo==='novedad'?'block':'none';
$('rv').style.display=(modo==='ejecutar'||modo==='novedad')?'block':'none';
$('rm').style.display=modo==='novedad'?'none':'block';
$('rvt').textContent=modo==='novedad'?'Monto (USD)':'Valor del servicio (USD)';
$('dtipo').selectedIndex=0;$('dh').textContent=AYUDA[modo]||'';$('dlg').showModal();}
function tcGuardar(){var v=$('dv').value.trim(),d=$('dd').value.trim(),m=$('dm').value.trim();
if(modo==='novedad'){if(d.length<3){$('de').textContent='El detalle es obligatorio.';return;}if(v===''||!(parseFloat(v)>=0)){$('de').textContent='El monto no es válido.';return;}post('/cartera/novedad',{idCobro:idSel,tipo:$('dtipo').value,detalle:d,monto:v},'de');return;}
if(m.length<3){$('de').textContent='El motivo es obligatorio.';return;}
var url={ejecutar:'/cartera/ejecutar',cancelar:'/cartera/cancelar',anular:'/cartera/novedad/anular'}[modo];
post(url,{id:idSel,valor:v,motivo:m},'de');}`;

async function paginaCartera(query, admin, vista) {
  const soloClientes = vista === 'clientes';
  const hoy = hoyFlorida();
  let errSync = '';
  try { await sincronizar(query.sync === '1'); } catch (e) { console.error('Error sincronizando cartera:', e); errSync = e.message; }
  const mes = query.mes === 'todo' ? 'todo' : (mesValido(query.mes) ? query.mes : hoy.slice(0, 7));
  const [cfg, tar, lista, listaNv] = await Promise.all([cargarConfig(), cargarTarifas(), cargarTabla('COBROS_SERVICIO', CS_H), cargarTabla('NOVEDADES_COBRO', NV_H)]);

  const nvPor = {};
  listaNv.filter(n => n.ID_Novedad).forEach(n => { const k = `${n.Cliente}|${normalizarFecha(n.Fecha_Servicio)}`; (nvPor[k] = nvPor[k] || []).push(n); });
  const cobros = lista.filter(o => o.ID_Cobro).map(o => {
    const f = normalizarFecha(o.Fecha);
    const nvs = nvPor[`${o.Cliente}|${f}`] || [];
    const activas = nvs.filter(n => n.Estado === 'Activa');
    const nov = r2(activas.reduce((a, n) => a + (numero(n.Monto) || 0), 0));
    const base = numero(o.Valor_Base), b = base > 0 ? base : 0;
    return { ...o, _fecha: f, _base: b, _nov: nov, _nvs: nvs, _total: r2(b + nov), _sinTarifa: o.Estado === 'Ejecutado' && !(base > 0) && !activas.length };
  });
  const enMes = cobros.filter(c => mes === 'todo' || c._fecha.startsWith(mes));
  const pgd = await P().datos();
  const pe = c => P().estadoCobro(c, pgd);
  // Vencido: igual que la cartera vencida de Hoy (fecha regular de cobro de SITIOS + días de gracia). Devuelve los días desde la fecha de cobro, o 0
  const R = require('./resumen');
  let frec = {}; try { frec = await R.frecuencias(); } catch (e) { console.error('Cobros: no se pudieron leer las frecuencias de cobro:', e.message); }
  const venc = c => {
    const e = pe(c); if (!e || e.saldo <= 0.004) return 0;
    const f = frec[c.Cliente], cobro = f ? R.fechaCobro(c._fecha, f.fr, f.ref) : c._fecha;
    const d = Math.round((Date.parse(hoy + 'T00:00:00Z') - Date.parse(cobro + 'T00:00:00Z')) / 86400000);
    return d - R.GRACIA_COBRO > 0 ? d : 0;
  };
  const sinMetodo = cliente => !(tar.mapa[cliente] && tar.mapa[cliente].metodo);

  const mp = cliente => {
    const t = tar.mapa[cliente];
    if (!t || !t.metodo) return '<span class="mp" title="Falta el método de pago en SITIOS">sin método de pago</span>';
    const k = t.metodo.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '');
    return `<span class="mp ${k}" title="${esc(t.nota)}">${esc(t.metodo)}</span>`;
  };

  const res = {};
  enMes.forEach(c => {
    const x = res[c.Cliente] = res[c.Cliente] || { n: 0, base: 0, nov: 0, conf: 0, sin: 0, cob: 0, sal: 0 };
    if (c.Estado === 'Ejecutado') { x.n++; x.base += c._base; x.nov += c._nov; if (c._sinTarifa) x.sin++; const e = pe(c); if (e) { x.cob += e.aplicado; x.sal += e.saldo; } }
    else if (c.Estado === 'Por confirmar') x.conf++;
  });
  const clientes = Object.keys(res).sort((a, b) => a.localeCompare(b));
  const G = { n: 0, base: 0, nov: 0, conf: 0, sin: 0, cob: 0, sal: 0 };
  clientes.forEach(k => Object.keys(G).forEach(f => { G[f] += res[k][f]; }));

  const fCli = String(query.cliente || '').trim();
  const cliExacto = clientes.includes(fCli);
  const ESTADOS = ['Por confirmar', 'Ejecutado', 'Cancelado', 'Sin tarifa', 'Pendiente de pago', 'Vencido', 'Sin método de pago'];
  const fEst = ESTADOS.includes(query.estado) ? query.estado : '';
  const baseUrl = soloClientes ? '/cartera/clientes?' : '/cartera?';
  const url = (o, b) => (b || baseUrl) + Object.entries({ mes, cliente: fCli, estado: fEst, ...o }).filter(([, v]) => v).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');

  const vis = enMes.filter(c => (!fCli || (cliExacto ? c.Cliente === fCli : c.Cliente.toLowerCase().includes(fCli.toLowerCase()))) && (!fEst || (fEst === 'Sin tarifa' ? c._sinTarifa : fEst === 'Pendiente de pago' ? ((pe(c) || {}).saldo > 0) : fEst === 'Vencido' ? venc(c) > 0 : fEst === 'Sin método de pago' ? sinMetodo(c.Cliente) : c.Estado === fEst)))
    .sort((a, b) => a._fecha.localeCompare(b._fecha) || a.Cliente.localeCompare(b.Cliente));

  const orden = [...clientes].sort((a, b) => ((res[b].conf + res[b].sin > 0) - (res[a].conf + res[a].sin > 0)) || ((res[b].base + res[b].nov) - (res[a].base + res[a].nov)) || a.localeCompare(b));
    const filasRes = orden.map(k => { const x = res[k];
    return `<tr data-n="${esc(k.toLowerCase())}"><td><a href="${esc(E.url.cliente(k, mes, 'cobros'))}">${esc(k)}</a>${mp(k)} <a class="vcob" title="Ver los cobros de este cliente" href="${esc('/cartera?mes=' + mes + '&cliente=' + encodeURIComponent(k))}">ver cobros</a></td><td class="num">${x.n}</td><td class="num">${usd(x.base)}</td><td class="num">${usd(x.nov)}</td><td class="num"><b>${usd(r2(x.base + x.nov))}</b></td><td class="num">${usd(r2(x.cob))}</td><td class="num ${x.sal > 0.004 ? 'neg' : 'cero'}">${usd(x.sal > 0.004 ? r2(x.sal) : 0)}</td>
      <td class="num ${x.conf ? 'pend' : 'cero'}">${x.conf}</td><td class="num ${x.sin ? 'neg' : 'cero'}">${x.sin}</td></tr>`;
  }).join('') || '<tr><td colspan="9" style="text-align:center;color:#888;padding:20px;">No hay cobros en este período.</td></tr>';

  const DIAS_C = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'], MES_C = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const fechaC = f => { const d = new Date(f + 'T00:00:00Z'); return `<b>${DIAS_C[d.getUTCDay()]} ${d.getUTCDate()}</b> ${MES_C[d.getUTCMonth()]}${mes === 'todo' ? ' ' + d.getUTCFullYear() : ''}`; };
  const punto = (color, txt, nota) => `<span class="st"><i style="background:${color}"></i>${esc(txt)}</span>${nota ? `<small class="stn">${nota}</small>` : ''}`;
  // Estado del cobro y de su pago en una sola columna
  const estadoC = c => {
    if (c.Estado === 'Por confirmar') return punto('#d97706', 'Por confirmar', esc(c.Motivo || ''));
    if (c.Estado === 'Cancelado') return punto('#c2c8cd', 'Cancelado', esc(c.Motivo || ''));
    const e = pe(c), v = venc(c);
    if (!e || e.clave === 'sin') return punto('#b91c1c', 'Sin tarifa', 'Sin tarifa en SITIOS');
    if (e.clave === 'pagado') return punto('#22a05a', 'Cobrado');
    if (e.clave === 'cortesia') return punto('#22a05a', 'Cortesía');
    if (v) return punto('#b91c1c', 'Vencido', `${v} días desde la fecha de cobro${e.clave === 'parcial' ? ' · pagado ' + usd(e.aplicado) : ''}`);
    if (e.clave === 'parcial') return punto('#d97706', 'Parcial', 'Pagado ' + usd(e.aplicado));
    return punto('#d97706', 'Pendiente');
  };
  const filasDet = vis.map(c => {
    const titulo = `${c.Cliente} · ${c._fecha}`;
    const bm = (m, txt) => accBtn(m, txt, c.ID_Cobro, titulo, 'mnu-i pel');
    const bn = (m, txt) => accBtn(m, txt, c.ID_Cobro, titulo, 'mnu-i');
    const e = pe(c), saldo = (e || {}).saldo > 0.004, v = venc(c);
    const idPrg = String(c.IDs_Programacion || '').split(',').map(x => x.trim()).filter(Boolean)[0];
    const ver = (idPrg ? `<a class="mnu-i" href="${esc(E.url.servicio(idPrg))}">Ver servicio</a>` : '') + `<a class="mnu-i" href="${esc(E.url.cliente(c.Cliente, c._fecha.slice(0, 7), 'cobros'))}">Ver ficha del cliente</a>`;
    let acc = '';
    if (c.Estado === 'Por confirmar') acc = menuFila(bn('ejecutar', 'Marcar ejecutado') + ver, bm('cancelar', 'Cancelar servicio'));
    else if (c.Estado === 'Ejecutado') acc = menuFila((saldo ? `<a class="mnu-i" href="${esc(E.url.registrarIngreso(c.Cliente, c._fecha, c.ID_Cobro))}">Registrar ingreso</a>` : '') + bn('novedad', 'Agregar novedad') + ver, bm('cancelar', 'Cancelar servicio'));
    else if (c.Estado === 'Cancelado') acc = menuFila((c.Decision === 'Manual' ? bn('ejecutar', 'Marcar ejecutado') : '') + ver);

    const nvHtml = c._nvs.length ? `<details class="nvd"><summary><small>${c._nov >= 0 ? '+ ' : ''}${usd(c._nov)} · ${c._nvs.filter(n => n.Estado === 'Activa').length} novedad(es)</small></summary>${c._nvs.map(n => `<div${n.Estado !== 'Activa' ? ' class="anu"' : ''}><small>${esc(n.Tipo)}: ${esc(n.Detalle)} (${usd(numero(n.Monto) || 0)}) · ${esc(n.Registrado_Por)}${n.Estado === 'Activa'
    ? ` <button class="btn mini" data-modo="anular" data-id="${esc(n.ID_Novedad)}" data-t="${esc('Anular novedad ' + n.ID_Novedad)}" onclick="tcAbrir(this)">Anular</button>`
    : ' · anulada: ' + esc(n.Motivo_Anulacion)}</small></div>`).join('')}</details>` : '<small>—</small>';
    const ej = c.Estado === 'Ejecutado';
    const sCls = !ej || !e || !saldo ? 'cero' : (v ? 'venc' : 'pend');
      return `<tr class="${c.Estado === 'Cancelado' ? 'canc-c' : ''}"><td class="fe">${fechaC(c._fecha)}</td><td>${E.cliente(c.Cliente, { mes: c._fecha.slice(0, 7), tab: 'cobros' })}${c.Pagador && c.Pagador !== c.Cliente ? `<small class="stn">Paga: ${esc(c.Pagador)}</small>` : ''}</td>
        <td class="emp">${String(c.Empleados || '').split(',').map(x => x.trim()).filter(Boolean).map(x => E.empleado(x, { fecha: c._fecha })).join(', ')}</td>
        <td>${estadoC(c)}</td>
        <td class="num${ej ? '' : ' cero'}">${ej ? usd(c._total) : '—'}${c._nvs.length ? nvHtml : ''}</td>
        <td class="num ${sCls}">${ej && e ? usd(e.saldo) : '—'}</td><td class="acc-c">${acc}</td></tr>`;
  }).join('') || '<tr><td colspan="7" style="text-align:center;color:#888;padding:20px;">Sin servicios para este filtro.</td></tr>';

  const sel = (nombre, etiqueta, opciones, actual) => `<select name="${nombre}"><option value="">${etiqueta}</option>${opciones.map(o => `<option value="${esc(o)}"${actual === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  const etiquetaMes = mes === 'todo' ? 'Todo el histórico' : mes;
  const MESES_L = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const mRef = mes === 'todo' ? hoy.slice(0, 7) : mes, [aRef, nRef] = [+mRef.slice(0, 4), +mRef.slice(5, 7)];
  const anios = []; for (let a = Math.min(aRef, 2024); a <= Math.max(aRef, +hoy.slice(0, 4) + 1); a++) anios.push(a);
  const periodo = mes === 'todo' ? 'Todo el histórico' : MESES_L[nRef - 1] + ' de ' + aRef;
  const mesNav = `<a class="btn" href="${esc(url({ mes: mes === 'todo' ? hoy.slice(0, 7) : sumarMes(mes, -1) }))}" title="Anterior">←</a><b class="per">${esc(periodo)}</b><a class="btn" href="${esc(url({ mes: mes === 'todo' ? hoy.slice(0, 7) : sumarMes(mes, 1) }))}" title="Siguiente">→</a><span class="sep"></span>
    <select aria-label="Mes" onchange="location=this.value">${MESES_L.map((n, i) => `<option value="${esc(url({ mes: aRef + '-' + String(i + 1).padStart(2, '0') }))}"${mes !== 'todo' && i + 1 === nRef ? ' selected' : ''}>${n}</option>`).join('')}${mes === 'todo' ? '<option selected>Todo</option>' : ''}</select>
    <select aria-label="Año" onchange="location=this.value">${anios.map(a => `<option value="${esc(url({ mes: a + '-' + String(nRef).padStart(2, '0') }))}"${a === aRef && mes !== 'todo' ? ' selected' : ''}>${a}</option>`).join('')}${mes === 'todo' ? '<option selected>Todos</option>' : ''}</select>
    <a class="btn${mes === 'todo' ? ' hoy' : ''}" href="${esc(url({ mes: mes === 'todo' ? hoy.slice(0, 7) : 'todo' }))}">Todo el histórico</a>${mes !== 'todo' && mes !== hoy.slice(0, 7) ? `<a class="btn" href="${esc(url({ mes: hoy.slice(0, 7) }))}">Mes actual</a>` : ''}`;
  const kpisMes = layout.kpis([['Servicios ejecutados', G.n], ['Valor servicios', usd(G.base)], ['Novedades', usd(G.nov)], ['Total a cobrar', usd(r2(G.base + G.nov))], ['Cobrado', usd(r2(G.cob))], ['Saldo', usd(r2(G.sal)), G.sal > 0.004 ? 'neg' : '']]);
  const minSync = ultimaSync ? Math.floor((Date.now() - ultimaSync) / 60000) : null;
  const nSinMetodo = new Set(enMes.filter(c => c.Estado !== 'Cancelado' && sinMetodo(c.Cliente)).map(c => c.Cliente)).size;

  return `${layout.head('Cartera ' + etiquetaMes, CSS + P().CSS_PAGOS)}
${layout.cabecera({ titulo: (soloClientes ? 'Cobros por cliente — ' : 'Cobros — ') + etiquetaMes, seccion: soloClientes ? 'clientes' : 'cartera', activa: 'cobros', admin, mes })}
<div class="cnav">${mesNav}
  <span class="sync">${minSync !== null ? `<span class="vivo"><i></i>Sincronizado con la agenda ${minSync < 1 ? 'hace un momento' : 'hace ' + minSync + ' min'}</span>` : ''}<a href="${esc(url({ sync: '1' }))}">Sincronizar ahora</a></span>
</div>
${errSync ? `<div class="aviso r">No se pudo sincronizar con la agenda: ${esc(errSync)}</div>` : ''}
${tar.hayColumna ? '' : '<div class="aviso r">Falta la columna <b>Tarifa_Servicio</b> en la hoja SITIOS: ningún servicio tendrá valor.</div>'}
${(G.conf || G.sin || nSinMetodo) ? `<div class="aviso y">${[G.conf ? `<a href="${esc(url({ estado: 'Por confirmar' }, '/cartera?'))}">${G.conf} servicio(s) por confirmar</a> · márcalos Ejecutado o Cancelado` : '', G.sin ? `<a href="${esc(url({ estado: 'Sin tarifa' }, '/cartera?'))}">${G.sin} servicio(s) sin tarifa</a> · llena Tarifa_Servicio en SITIOS y sincroniza, o registra un "Valor final"` : '', nSinMetodo ? `<a href="${esc(url({ estado: 'Sin método de pago' }, '/cartera?'))}">${nSinMetodo} cliente(s) sin método de pago</a> en SITIOS` : ''].filter(Boolean).join(' &nbsp;·&nbsp; ')}</div>` : ''}
<details class="ayuda"><summary>Cómo se calcula · servicios desde ${esc(cfg.inicio)}</summary><ul>
<li>Un cobro es un cliente en un día; si va un equipo, sigue siendo un solo cobro</li>
<li>Total = valor del servicio + novedades de cobro (se registran desde la agenda)</li>
<li>Las inspecciones no se cobran</li>
<li>La fecha de inicio se cambia en la hoja CONFIG_CARTERA</li></ul></details>
${soloClientes ? `${kpisMes}<div class="filtros"><input type="search" placeholder="Buscar cliente" oninput="tcBuscar(this.value)" style="width:260px"></div><div><table class="res"><tr><th>Cliente</th><th class="num">Servicios ejecutados</th><th class="num">Valor servicios</th><th class="num">Novedades</th><th class="num">Total a cobrar</th><th class="num">Cobrado</th><th class="num">Saldo</th><th class="num">Por confirmar</th><th class="num">Sin tarifa</th></tr>${filasRes}
<tfoot><tr><td>Total</td><td class="num">${G.n}</td><td class="num">${usd(G.base)}</td><td class="num">${usd(G.nov)}</td><td class="num">${usd(r2(G.base + G.nov))}</td><td class="num">${usd(r2(G.cob))}</td><td class="num">${usd(r2(G.sal))}</td><td class="num">${G.conf}</td><td class="num">${G.sin}</td></tr></tfoot></table></div>` : ''}

${soloClientes ? '' : `${kpisMes}
<form class="filtros" method="GET" action="/cartera"><input type="hidden" name="mes" value="${esc(mes)}">
  <input type="search" name="cliente" list="lstCli" value="${esc(fCli)}" placeholder="Buscar cliente..." autocomplete="off" onchange="this.form.submit()" style="padding:7px;border:1px solid #ccc;border-radius:6px;font-size:14px;width:260px;"><datalist id="lstCli">${clientes.map(k => `<option value="${esc(k)}">`).join('')}</datalist>${sel('estado', 'Todos los estados', ESTADOS, fEst)}
  <a class="btn" href="${esc(url({ cliente: '', estado: '' }))}">Limpiar</a></form>
<table class="tf cob"><tr><th>Fecha</th><th>Cliente</th><th>Empleados</th><th>Estado</th><th class="num">Total</th><th class="num">Saldo</th><th style="width:48px"></th></tr>${filasDet}</table>`}
<dialog id="dlg"><h3 id="dt" style="margin-top:0;"></h3>
  <label id="rt">Tipo<select id="dtipo" onchange="tcTipo()">${TIPOS_NV.map(t => `<option>${esc(t)}</option>`).join('')}</select></label>
  <label id="rd">Detalle (obligatorio)<input type="text" id="dd" maxlength="200"></label>
  <label id="rv"><span id="rvt">Valor (USD)</span><input type="number" id="dv" min="0" step="0.01"></label>
  <label id="rm">Motivo (obligatorio)<input type="text" id="dm" maxlength="200"></label>
  <p id="dh" style="font-size:12px;color:#777;"></p>
  <p id="de" style="color:#b91c1c;font-size:13px;"></p>
  <button class="btn hoy" onclick="tcGuardar()">Guardar</button> <button class="btn" onclick="$('dlg').close()">Cancelar</button></dialog>
<script>${SCRIPT}</script>
</body></html>`;
}

// ---------- detalle horizontal, datos auxiliares y página por cliente ----------
const CSS_DETALLE = `.vidaH{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;padding:8px 4px;}
@media(max-width:1000px){.vidaH{grid-template-columns:repeat(2,minmax(0,1fr));}}
.vidaH .bl{background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:8px 10px;} .vidaH .bl.ancho{grid-column:span 2;}
.vidaH h4{margin:0 0 6px;font-size:13px;color:#555;} .vidaH .par{font-size:13px;margin:3px 0;white-space:pre-wrap;}
.vidaH .par span{color:#777;display:block;font-size:11px;} tr.filadet>td{background:#fff;padding:6px 10px;}`;

const bloqueH = (titulo, pares, ancho) => {
  const llenos = pares.filter(([, v]) => v !== undefined && v !== null && String(v && v.__html ? 'x' : v).trim() !== '');
  if (!llenos.length) return ''; // los bloques sin información no se muestran
  return `<div class="bl${ancho ? ' ancho' : ''}"><h4>${esc(titulo)}</h4>${llenos.map(([k, v]) => `<div class="par"><span>${esc(k)}</span><b>${v && v.__html ? v.__html : esc(v)}</b></div>`).join('')}</div>`;
};

async function leerPorId(hoja, ids) {
  const out = {};
  try {
    const d = await leerHoja(hoja, { cache: true });
    if (d.length < 2) return out;
    const h = d[0], iId = h.indexOf('ID_Programacion');
    if (iId < 0) return out;
    for (let i = 1; i < d.length; i++) {
      const id = d[i][iId];
      if (!id || !ids.has(id)) continue;
      const o = {}; h.forEach((n, j) => { o[n] = d[i][j] === undefined ? '' : String(d[i][j]); });
      (out[id] = out[id] || []).push(o);
    }
  } catch (e) { /* la hoja puede no existir todavía */ }
  return out;
}

function infoCobro(c, nvs) {
  const nov = r2(nvs.filter(n => n.Estado === 'Activa').reduce((a, n) => a + (numero(n.Monto) || 0), 0));
  const base = c && numero(c.Valor_Base) > 0 ? numero(c.Valor_Base) : 0;
  return { estado: c ? c.Estado : 'Aún sin generar', motivo: c ? c.Motivo : '', base, nov, total: r2(base + nov), nvs, ejecutado: !!c && c.Estado === 'Ejecutado' };
}

// Para la agenda: datos de cobro por ID_Programacion (las inspecciones no tienen)
async function datosCobroDia(filas) {
  const out = {};
  const rows = filas.filter(r => r.Cliente && (r.Tipo_Servicio || 'Limpieza') !== 'Inspeccion');
  if (!rows.length) return out;
  const [lista, listaNv] = await Promise.all([cargarTabla('COBROS_SERVICIO', CS_H), cargarTabla('NOVEDADES_COBRO', NV_H)]);
  // saldo de cada cobro (para el enlace "Registrar ingreso"); si los ingresos no se pueden leer, la agenda se ve igual sin el enlace
  let pgd = null;
  try { pgd = await P().datos(); } catch (e) { console.error('Agenda: no se pudieron leer los ingresos para el saldo del cobro:', e.message); }
  const armados = new Map(armar(lista, listaNv).map(c => [c.ID_Cobro, c]));
  const porClave = new Map();
  lista.forEach(o => { if (o.Clave) porClave.set(o.Clave, o); });
  rows.forEach(r => {
    const cli = r.Cliente.trim();
    const nvs = listaNv.filter(n => n.ID_Novedad && n.Cliente === cli && normalizarFecha(n.Fecha_Servicio) === r._fecha);
    const c = porClave.get(`${cli}|${r._fecha}`);
    const info = infoCobro(c, nvs);
    const e = c && pgd && armados.has(c.ID_Cobro) ? P().estadoCobro(armados.get(c.ID_Cobro), pgd) : null;
    if (e) info.pago = e; // estado de pago (pagado / parcial / pendiente / cortesía / sin valor), lo usa la ficha de servicio
    if (e && e.saldo > 0.004) Object.assign(info, { saldo: e.saldo, idCobro: c.ID_Cobro, cliente: cli, fecha: r._fecha });
    out[r.ID_Programacion] = info;
  });
  return out;
}

function lineaDeVidaH(r, quejas, cambios, pends, cobro, notas) {
  const c = (cambios || []).map(x => `${x.Fecha_Hora} · ${x.Realizado_Por}: ${x.Tipo_Cambio} — ${x.Detalle}${x.Empleado_Notificado ? ` (avisó a ${x.Empleado_Notificado}: ${x.Aviso_Enviado})` : ` (${x.Aviso_Enviado})`}`).join('\n');
  const horario = (r.Hora_Inicio && r.Hora_Fin) ? `${r.Hora_Inicio} – ${r.Hora_Fin}` : r.Horario;
  const maps = /^https?:\/\//i.test(r.Google_Maps_Link) ? { __html: `<a href="${esc(r.Google_Maps_Link)}" target="_blank" rel="noopener">Abrir mapa</a>` } : r.Google_Maps_Link;
  const q = (quejas || []).map(x => `${x.Tipo} (${x.Estado}): ${x.Descripcion}`).join('\n');
  const pv = (pends || []).map(p => `${p.ID_Pendiente} (${p.Estado}${p.Responsable ? ', ' + p.Responsable : ''}): ${p.Titulo}`).join('\n');
  const bloqueCobro = cobro ? bloqueH('Cobro', [

    ['Estado en cartera', cobro.estado + (cobro.motivo ? ' — ' + cobro.motivo : '')],
    ['Valor del servicio', cobro.ejecutado && cobro.base ? usd(cobro.base) : ''],
    ['Total a cobrar', cobro.ejecutado ? usd(cobro.total) : ''],
    // solo lo trae la agenda (datosCobroDia): la página del cliente ya tiene el botón en la fila del cobro
    ['Saldo', cobro.saldo ? { __html: `${usd(cobro.saldo)} · <a href="${esc(E.url.registrarIngreso(cobro.cliente, cobro.fecha, cobro.idCobro))}">Registrar ingreso →</a>` } : ''],
    ['Novedades de cobro', cobro.nvs.map(n => `${n.Fecha_Registro} · ${n.Registrado_Por}: ${n.Tipo} — ${n.Detalle} (${usd(numero(n.Monto) || 0)})${n.Estado === 'Activa' ? '' : ' [ANULADA: ' + n.Motivo_Anulacion + ']'}`).join('\n')],
  ], true) : '';
  return '<div class="vidaH">' + [
    bloqueH('Programación', [['ID', r.ID_Programacion], ['Horario', horario], ['Dirección', r.Direccion], ['Mapa', maps],
      ['Descripción', r.Descripcion_Servicio], ['Instrucciones', r.Instrucciones], ['Observaciones del día', r.Observaciones_Puntuales],
      ['Creado por', r.Creado_Por && `${r.Creado_Por} (${r.Fecha_Creacion})`], ['Modificado por', r.Modificado_Por && `${r.Modificado_Por} (${r.Fecha_Modificacion})`],
      ['Cancelación', r.Cancelado === 'Sí' ? (r.Motivo_Cancelacion || 'Sí') : ''],
      ['Retroactivo', r.Registro_Retroactivo === 'Sí' ? 'Sí — ' + r.Motivo_Retroactivo : ''], ['Origen del registro', r.Origen_Registro]]),
    bloqueH('Envío y confirmación', [['Envío', r.Estado_Envio], ['Confirmación', r.Estado_Confirmacion], ['Motivo "No puedo"', r.Motivo_No_Puede], ['Fecha/hora', r.Fecha_Hora_Confirmacion]]),
    bloqueH('Entrada', [['Hora', r.Hora_Entrada_Real], ['Latitud', r.Lat_Entrada], ['Longitud', r.Lon_Entrada], ['Dentro de rango', r.Dentro_Rango_Entrada]]),
    bloqueH('Salida', [['Hora', r.Hora_Salida_Real], ['Latitud', r.Lat_Salida], ['Longitud', r.Lon_Salida], ['Dentro de rango', r.Dentro_Rango_Salida]]),
    bloqueH('Cierre', [['Tareas pendientes', r.Tareas_Pendientes], ['Insumos faltantes', r.Insumos_Faltantes], ['Comentario', r.Comentario_Empleado], ['Fotos', r.Fotos_Resultado], ['Finalizado', r.Servicio_Finalizado]]),
    bloqueH('Inspección', [['Servicio inspeccionado', r.ID_Servicio_Inspeccionado], ['Resultado', r.Resultado_Inspeccion], ['Requiere acción correctiva', r.Requiere_Accion_Correctiva], ['Estado corrección', r.Estado_Correccion]]),
    bloqueH('Avisos', [['Avisos durante el servicio', r.Avisos_Durante_Servicio], ['Aviso confirmado', r.Aviso_Confirmado]]),
    bloqueCobro,
    bloqueH('Retroalimentación', [['Notas', N().textoBloque(notas)]], true),
    bloqueH('Cambios posteriores al envío', [['Registro', c]], true),
    bloqueH('Pendientes vinculados', [['Lista', pv]]),
    bloqueH('Quejas y dudas', [['Asociadas', q]]),
  ].join('') + '</div>';
}

function badgeMetodo(tar, cliente) {
  const t = tar.mapa[cliente];
  if (!t || !t.metodo) return '<span class="mp" title="Falta el método de pago en SITIOS">sin método de pago</span>';
  const k = t.metodo.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '');
  return `<span class="mp ${k}" title="${esc(t.nota)}">${esc(t.metodo)}</span>`;
}

function armar(lista, listaNv) {
  const nvPor = {};
  listaNv.filter(n => n.ID_Novedad).forEach(n => { const k = `${n.Cliente}|${normalizarFecha(n.Fecha_Servicio)}`; (nvPor[k] = nvPor[k] || []).push(n); });
  return lista.filter(o => o.ID_Cobro).map(o => {
    const f = normalizarFecha(o.Fecha);
    const nvs = nvPor[`${o.Cliente}|${f}`] || [];
    const activas = nvs.filter(n => n.Estado === 'Activa');
    const nov = r2(activas.reduce((a, n) => a + (numero(n.Monto) || 0), 0));
    const base = numero(o.Valor_Base), b = base > 0 ? base : 0;
    return { ...o, _fecha: f, _base: b, _nov: nov, _nvs: nvs, _total: r2(b + nov), _sinTarifa: o.Estado === 'Ejecutado' && !(base > 0) && !activas.length };
  });
}

const DIALOGO_COBRO = `<dialog id="dlg"><h3 id="dt" style="margin-top:0;"></h3>
  <label id="rt">Tipo<select id="dtipo" onchange="tcTipo()">${TIPOS_NV.map(t => `<option>${esc(t)}</option>`).join('')}</select></label>
  <label id="rd">Detalle (obligatorio)<input type="text" id="dd" maxlength="200"></label>
  <label id="rv"><span id="rvt">Valor (USD)</span><input type="number" id="dv" min="0" step="0.01"></label>
  <label id="rm">Motivo (obligatorio)<input type="text" id="dm" maxlength="200"></label>
  <p id="dh" style="font-size:12px;color:#777;"></p>
  <p id="de" style="color:#b91c1c;font-size:13px;"></p>
  <button class="btn hoy" onclick="tcGuardar()">Guardar</button> <button class="btn" onclick="$('dlg').close()">Cancelar</button></dialog>
<script>${SCRIPT}</script>`;

// Ficha de cliente: /cartera/cliente?c=&tab=&mes=. Las pestañas comparten ?mes= (solo Cobros y pagos lo usa).
const TABS_CLIENTE = [['resumen', 'Resumen'], ['cobros', 'Cobros y pagos'], ['calidad', 'Calidad'], ['notas', 'Notas'], ['datos', 'Datos']];
const urlEditarCliente = c => '/directorio/clientes?editar=' + encodeURIComponent(c);
const CHIP_ESTADO = { Confirmado: 'ok', Finalizado: 'ok', Enviado: 'am', 'Salida (falta cierre)': 'am', 'No puede': 'mal', 'En curso': 'az' };

// Pestaña Resumen: KPIs, siguiente paso y tres tarjetas (próximos y recientes, saldo, calidad)
async function resumenCliente(cliente, hoy) {
  const [d, futuras, sal] = await Promise.all([Q().leerTodo(), filasDelRango(hoy, '2999-12-31'), Q().saldoCliente(cliente)]);
  const e = Q().evaluar(cliente, d), mes0 = hoy.slice(0, 7);
  const tipoR = r => r.Tipo_Servicio || 'Limpieza';
  const hora = r => (r.Hora_Inicio && r.Hora_Fin) ? r.Hora_Inicio + '–' + r.Hora_Fin : (r.Horario || '');
  const dia = f => `${diaSemana(f)} ${f.slice(8)}/${f.slice(5, 7)}`;
  const urlC = tab => E.url.cliente(cliente, '', tab);

  // próximos: hoy en adelante, sin cancelados ni finalizados; un grupo por fecha y tipo (el equipo va junto)
  const prox = futuras.filter(r => r.Cliente && r.Cliente.trim() === cliente && r._estado !== 'Cancelado' && r._estado !== 'Finalizado')
    .sort((a, b) => a._fecha.localeCompare(b._fecha) || hora(a).localeCompare(hora(b)));
  const grupos = [];
  prox.forEach(r => { const k = r._fecha + '|' + tipoR(r); let g = grupos.find(x => x.k === k); if (!g) grupos.push(g = { k, fecha: r._fecha, tipo: tipoR(r), filas: [] }); g.filas.push(r); });
  const limp = grupos.filter(g => g.tipo !== 'Inspeccion');

  const t = d.tar.mapa[cliente];
  const sinTarifa = !t || !(t.tarifa > 0);
  const vencido = r2(sal.B[1] + sal.B[2] + sal.B[3]);
  const cal = d.notas.filter(n => n.Cliente === cliente && n.Estado === 'Activa' && numero(n.Calificacion) > 0);
  const prom = cal.length ? Math.round(cal.reduce((a, n) => a + numero(n.Calificacion), 0) / cal.length * 10) / 10 : null;
  const urgente = e.abiertas.some(q => String(q.Urgencia || '').trim().toLowerCase() === 'alta');

  const kp = layout.kpis([
    ['Próximo servicio', limp[0] ? `${esc(dia(limp[0].fecha))}<br><small>${esc(hora(limp[0].filas[0]) || 'sin hora')}</small>` : '<small>Ninguno programado</small>'],
    ['Servicios este mes', `${e.ej.filter(x => x.fecha.startsWith(mes0)).length} hechos<br><small>${limp.filter(g => g.fecha.startsWith(mes0)).length} por hacer</small>`],
    ['Saldo', `${usd(sal.saldo)}${vencido ? `<br><small>${usd(vencido)} con más de 30 días</small>` : ''}`, vencido ? 'neg' : ''],
    ['Semáforo', Q().punto(e.nivel) + Q().ETQ[e.nivel], e.nivel === 'rojo' ? 'neg' : ''],
    ['Calificación', prom !== null ? `★ ${prom}<br><small>${cal.length} nota(s)</small>` : '<small>Sin calificaciones</small>'],
  ]);

  // siguiente paso, en este orden: queja urgente, saldo vencido, falta inspección, falta tarifa, al día
  const caja = (cls, titulo, texto, href, boton) => `<div class="fs-sig${cls ? ' ' + cls : ''}"><div><span class="t">${esc(titulo)}</span>${texto}</div>${href ? `<a class="btn hoy" href="${esc(href)}">${esc(boton)}</a>` : ''}</div>`;
  let sig;
  if (urgente) sig = caja('mal', 'SIGUIENTE PASO', 'Hay una <b>queja o duda de urgencia alta</b> abierta.', urlC('calidad'), 'Ver en Calidad →');
  else if (vencido && sal.viejo) sig = caja('mal', 'SIGUIENTE PASO', `Tiene <b>${usd(vencido)}</b> sin pagar con más de 30 días (el más antiguo es del ${esc(sal.viejo.fecha)}).`, E.url.registrarIngreso(cliente, sal.viejo.fecha, sal.viejo.id), 'Registrar ingreso →');
  else if (e.supervisor && !e.supervisor.ok) sig = caja('', 'SIGUIENTE PASO', `No ha tenido <b>revisión de supervisor</b> ${e.supervisor.n === 1 ? 'en su último servicio' : `en sus últimos ${e.supervisor.n} servicios`} (desde el ${esc(e.supervisor.desde)}). Programa una inspección.`, '/agenda?cliente=' + encodeURIComponent(cliente), 'Ir a la agenda →');
  else if (sinTarifa) sig = caja('', 'SIGUIENTE PASO', 'No tiene <b>tarifa</b> en SITIOS: sus servicios no se pueden cobrar.', urlEditarCliente(cliente), 'Editar datos →');
  else if (e.nivel !== 'verde') sig = caja('', 'AL DÍA', `Nada urgente, pero el semáforo está en <b>${Q().ETQ[e.nivel]}</b>: revisa los motivos en la tarjeta Calidad.`, urlC('calidad'), 'Ver en Calidad →');
  else sig = caja('ok', 'AL DÍA', 'Sin quejas urgentes, sin saldo vencido, con revisión de supervisor y con tarifa.');

  const lst = filas => `<div class="fs-lst">${filas.join('') || '<div><small>—</small></div>'}</div>`;
  const equipo = fs => fs.map(r => E.servicio(r.ID_Programacion, { texto: String(r.Empleado || '').trim() || 'Sin asignar' })).join(', ');
  const cardProx = `<div class="fs-card"><h3>Próximos</h3>${lst(grupos.slice(0, 4).map(g => {
    const est = g.filas[0]._estado;
    return `<div><span><b>${esc(dia(g.fecha))}</b> <small>${esc(hora(g.filas[0]))}</small>${g.tipo !== 'Limpieza' ? ` <span class="chip">${esc(g.tipo)}</span>` : ''}<br><small>${equipo(g.filas)}</small></span><span class="chip ${CHIP_ESTADO[est] || ''}">${esc(est)}</span></div>`;
  }))}
  <h3 style="margin-top:14px;">Recientes</h3>${lst(e.ej.slice(0, 3).map(x => `<div><span><b>${esc(dia(x.fecha))}</b><br><small>${equipo(x.filas)}</small></span><span class="chip ok">Finalizado</span></div>`))}
  <div class="fs-par"><a href="${esc('/agenda?cliente=' + encodeURIComponent(cliente))}">Ver en la agenda →</a></div></div>`;

  const ETQ_B = ['0–30 días', '31–60 días', '61–90 días', 'Más de 90 días'];
  const cardSaldo = `<div class="fs-card"><h3>Saldo por antigüedad</h3>${sal.saldo ? lst(sal.B.map((v, i) => `<div><span>${ETQ_B[i]}</span><span${i && v ? ' class="neg"' : ''}>${v ? usd(v) : '<small>—</small>'}</span></div>`).concat(`<div><b>Total</b><b>${usd(sal.saldo)}</b></div>`))
    + (sal.viejo ? `<div class="fs-par"><a href="${esc(E.url.registrarIngreso(cliente, sal.viejo.fecha, sal.viejo.id))}">Registrar ingreso (el más antiguo, ${esc(sal.viejo.fecha)}) →</a></div>` : '')
    : '<p><small>Sin saldo pendiente.</small></p>'}
  <div class="fs-par"><a href="${esc(urlC('cobros'))}">Ver cobros y pagos →</a></div></div>`;

  const ultIns = e.ins[0];
  const cardCal = `<div class="fs-card"><h3>Calidad</h3><div style="font-weight:600;margin-bottom:6px;">${Q().punto(e.nivel)}${Q().ETQ[e.nivel]}</div>
  ${e.motivos.length ? `<ul style="margin:0 0 8px;padding-left:18px;font-size:13.5px;">${e.motivos.map(m => `<li>${esc(m)}</li>`).join('')}</ul>` : '<p><small>Sin alertas.</small></p>'}
  ${lst([`<div><span>Quejas o dudas abiertas</span><span>${e.abiertas.length}</span></div>`, `<div><span>Última inspección</span><span>${ultIns ? E.servicio(ultIns.ID_Programacion, { texto: ultIns._fecha }) : 'Nunca'}</span></div>`])}
  <div class="fs-par"><a href="${esc(urlC('calidad'))}">Ver ficha de calidad →</a></div></div>`;

  return { tituloHtml: Q().punto(e.nivel) + esc(cliente), html: `${kp}${sig}<div class="cl-cols">${cardProx}${cardSaldo}${cardCal}</div>` };
}
// Pestaña Datos: lo que hay en el Directorio (CLIENTES + SITIOS), solo lectura; se edita en el Directorio
async function datosCliente(cliente) {
  const x = (await Dir().leerClientes(false)).lista.find(o => o.nombre === cliente);
  const btn = `<a class="btn hoy" href="${esc(urlEditarCliente(cliente))}">Editar en el Directorio →</a>`;
  if (!x) return `<div class="aviso r">Este cliente no está en el Directorio (hojas CLIENTES y SITIOS).</div><p><a class="btn" href="/directorio/clientes">Ir al Directorio</a></p>`;
  const v = t => t === '' || t === undefined || t === null ? '<small>—</small>' : esc(t);
  const par = (k, val) => `<div class="fs-par"><span>${esc(k)}</span>${val}</div>`;
  const maps = /^https?:\/\//i.test(x.maps) ? `<a href="${esc(x.maps)}" target="_blank" rel="noopener">Abrir en Google Maps</a>` : v(x.maps);
  const coord = x.lat !== '' && x.lon !== '' ? `${esc(x.lat)}, ${esc(x.lon)} · <a href="${esc('https://www.google.com/maps?q=' + x.lat + ',' + x.lon)}" target="_blank" rel="noopener">verificar</a>` : '<span class="neg">Faltan</span>';
  const card = (t, cuerpo) => `<div class="fs-card"><h3>${t}</h3>${cuerpo}</div>`;
  return `<div class="fs-acc"><span class="chip ${x.act ? 'ok' : ''}">${esc(x.estado)}</span>${x.incompleto ? '<span class="chip am">Incompleto: falta en CLIENTES o en SITIOS</span>' : ''}${btn}</div>
<div class="cl-cols">
${card('Ubicación', par('Dirección', v(x.dir)) + par('Ciudad', v(x.ciudad)) + par('Tipo de cliente', v(x.tipo)) + par('Google Maps', maps) + par('Coordenadas (check-in)', coord) + par('Radio de tolerancia', x.radio ? esc(x.radio) + ' m' : '<small>—</small>'))}
${card('Servicio', par('Descripción', v(x.desc)) + par('Instrucciones para el equipo', v(x.ins)) + par('Checklist de tareas', v(x.chk)))}
${card('Cobro', par('Tarifa por servicio', x.tarifa === '' ? '<span class="neg">Sin tarifa</span>' : usd(x.tarifa)) + par('Pagador', v(x.pagador)) + par('Método de pago', v(x.metodo)) + par('Nota de pago', v(x.nota)) + par('Frecuencia de cobro', v(x.frec)) + par('Fecha de referencia del cobro', v(x.ref)))}
</div>`;
}
const CSS_RESUMEN = `.cl-cols{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;align-items:start;} @media(max-width:900px){.cl-cols{grid-template-columns:1fr;}}
.kps small{display:block;font-weight:400;font-size:12px;color:var(--gray-d);} .kpi .sem{display:inline-block;}`;

async function paginaCliente(query, admin) {
  const cliente = String(query.c || '').trim();
  if (!cliente) return null;
  const hoy = hoyFlorida();
  const mes = query.mes === 'todo' ? 'todo' : (mesValido(query.mes) ? query.mes : hoy.slice(0, 7));
  // ?ingreso=COB-… siempre abre Cobros y pagos (allí está el diálogo del ingreso)
  const tab = query.ingreso ? 'cobros' : (TABS_CLIENTE.some(([k]) => k === query.tab) ? query.tab : 'resumen');
  const u = o => '/cartera/cliente?' + Object.entries({ c: cliente, tab, mes, ...o }).filter(([, v]) => v).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  const mesSec = mes === 'todo' ? hoy.slice(0, 7) : mes;
  const marco = (css, claseBody, tituloHtml, cuerpo) => `${layout.head('Cliente ' + cliente, css, claseBody)}
${layout.cabecera({ titulo: cliente, tituloHtml, seccion: 'clientes', admin, ruta: [['Clientes', '/cartera/clientes?mes=' + mesSec], [cliente]] })}
<div class="tc-tabs">${TABS_CLIENTE.map(([k, t]) => `<a href="${esc(u({ tab: k }))}"${k === tab ? ' class="act"' : ''}>${t}</a>`).join('')}</div>
${cuerpo}
</body></html>`;

  if (tab === 'resumen') {
    const r = await resumenCliente(cliente, hoy);
    return marco(CSS + S().CSS + Q().CSS_CAL + CSS_RESUMEN, undefined, r.tituloHtml, r.html);
  }
  if (tab === 'datos') return marco(CSS + S().CSS + CSS_RESUMEN, undefined, undefined, await datosCliente(cliente));
  if (tab === 'calidad') {
    const q = await Q().fichaCliente(cliente);
    return marco(CSS + Q().CSS_CAL, 'rep', q.tituloHtml, q.html);
  }
  if (tab === 'notas') {
    // los últimos 60 días alimentan el selector de servicio del diálogo "Nueva nota"
    const desde = new Date(Date.parse(hoy + 'T00:00:00Z') - 60 * 86400000).toISOString().slice(0, 10);
    const filas = (await filasDelRango(desde, hoy)).filter(r => r.Cliente && r.Cliente.trim() === cliente && (r.Tipo_Servicio || 'Limpieza') !== 'Inspeccion');
    return marco(CSS, undefined, undefined, await N().seccionCliente(cliente, filas));
  }

  let errSync = '';
  try { await sincronizar(query.sync === '1'); } catch (e) { console.error('Error sincronizando cartera:', e); errSync = e.message; }
  const [cfg, tar, lista, listaNv] = await Promise.all([cargarConfig(), cargarTarifas(), cargarTabla('COBROS_SERVICIO', CS_H), cargarTabla('NOVEDADES_COBRO', NV_H)]);
  const todos = armar(lista, listaNv);
  const cobros = todos.filter(c => c.Cliente === cliente && (mes === 'todo' || c._fecha.startsWith(mes))).sort((a, b) => b._fecha.localeCompare(a._fecha));
  const pgd = await P().datos();
  const pe = c => P().estadoCobro(c, pgd);

  let desde, hasta;
  if (mes === 'todo') { desde = cfg.inicio; hasta = hoy; }
  else { const [a, b] = mes.split('-').map(Number); desde = mes + '-01'; hasta = new Date(Date.UTC(a, b, 0)).toISOString().slice(0, 10); }
  const filas = (await filasDelRango(desde, hasta)).filter(r => r.Cliente && r.Cliente.trim() === cliente && (r.Tipo_Servicio || 'Limpieza') !== 'Inspeccion');
  const ids = new Set(filas.map(r => r.ID_Programacion));
  const [quejas, cambios, pends] = await Promise.all([leerPorId('QUEJAS', ids), leerPorId('CAMBIOS_PROGRAMACION', ids), leerPorId('PENDIENTES', ids)]);
  const notasSrv = await N().porServicio(ids);

  const T = { n: 0, base: 0, nov: 0, conf: 0, sin: 0, cob: 0, sal: 0 };
  cobros.forEach(c => {
    if (c.Estado === 'Ejecutado') { T.n++; T.base += c._base; T.nov += c._nov; if (c._sinTarifa) T.sin++; const e = pe(c); if (e) { T.cob += e.aplicado; T.sal += e.saldo; } }
    else if (c.Estado === 'Por confirmar') T.conf++;
  });
  const t = tar.mapa[cliente];

  const filasHtml = cobros.map(c => {
    const fs = filas.filter(r => r._fecha === c._fecha).sort((a, b) => (a.Hora_Inicio || a.Horario || '').localeCompare(b.Hora_Inicio || b.Horario || ''));
    const titulo = `${c.Cliente} · ${c._fecha}`;
    
    const bp = (m, txt) => accBtn(m, txt, c.ID_Cobro, titulo, 'btn mini hoy');
    const bm = (m, txt) => accBtn(m, txt, c.ID_Cobro, titulo, 'mnu-i pel');
    let acc = `<button class="btn mini" data-id="${esc(c.ID_Cobro)}" onclick="tcDetalle(this.dataset.id)">Detalle</button>`;
    const bn = (m, txt) => accBtn(m, txt, c.ID_Cobro, titulo, 'mnu-i');
    const saldo = (pe(c) || {}).saldo > 0.004;
    if (c.Estado === 'Por confirmar') acc += menuAcc(bp('ejecutar', 'Ejecutado'), bm('cancelar', 'Cancelar servicio'));
    else if (c.Estado === 'Ejecutado' && saldo) acc += menuAcc(`<button class="btn mini hoy" data-id="${esc(c.ID_Cobro)}" onclick="pgAbrirCobro(this.dataset.id)">Registrar ingreso</button>`, bn('novedad', '+ Novedad') + bm('cancelar', 'Cancelar servicio'));
    else if (c.Estado === 'Ejecutado') acc += menuAcc(bp('novedad', '+ Novedad'), bm('cancelar', 'Cancelar servicio'));
    else if (c.Estado === 'Cancelado' && c.Decision === 'Manual') acc += bp('ejecutar', 'Ejecutado');
    
    const equipo = fs.map(r => {
      const hp = (r.Hora_Inicio && r.Hora_Fin) ? `${r.Hora_Inicio}–${r.Hora_Fin}` : r.Horario;
      return `<div><b>${E.empleado(r.Empleado, { fecha: r._fecha })}</b>${r._estado === 'Cancelado' ? ' <small>(cancelado)</small>' : ''}<br><small>Prog. ${esc(hp || '—')} · Real ${esc(r.Hora_Entrada_Real || '—')} → ${esc(r.Hora_Salida_Real || '—')}</small></div>`;
    }).join('') || '<small>—</small>';
    const nvHtml = c._nvs.length ? `<details><summary><small>${c._nvs.filter(n => n.Estado === 'Activa').length} novedad(es) · ${usd(c._nov)}</small></summary>${c._nvs.map(n => `<div${n.Estado !== 'Activa' ? ' class="anu"' : ''}><small>${esc(n.Tipo)}: ${esc(n.Detalle)} (${usd(numero(n.Monto) || 0)}) · ${esc(n.Registrado_Por)}${n.Estado === 'Activa'
      ? ` <button class="btn mini" data-modo="anular" data-id="${esc(n.ID_Novedad)}" data-t="${esc('Anular novedad ' + n.ID_Novedad)}" onclick="tcAbrir(this)">Anular</button>`
      : ' · anulada: ' + esc(n.Motivo_Anulacion)}</small></div>`).join('')}</details>` : '<small>—</small>';
    const info = infoCobro(c, c._nvs);
    const det = fs.map((r, i) => `<div style="margin:6px 0 2px;"><b>${E.empleado(r.Empleado, { fecha: r._fecha })}</b> <small>${E.servicio(r.ID_Programacion)}</small></div>${lineaDeVidaH(r, quejas[r.ID_Programacion], cambios[r.ID_Programacion], pends[r.ID_Programacion], i === 0 ? info : null, notasSrv[r.ID_Programacion])}`).join('') || '<small>No hay servicios en la agenda para esta fecha.</small>';
    const cls = c.Estado === 'Ejecutado' ? (c._sinTarifa ? 'rev' : 'ok') : (c.Estado === 'Por confirmar' ? 'rev' : 'cn');
    return `<tr><td>${esc(c._fecha)}</td><td>${equipo}</td>
      <td><span class="est ${cls}">${esc(c.Estado)}</span>${c._sinTarifa ? '<br><small class="neg">Sin tarifa en SITIOS</small>' : ''}${c.Motivo ? `<br><small>${esc(c.Motivo)}</small>` : ''}</td>
      <td class="num">${c.Estado === 'Ejecutado' && c._base ? usd(c._base) : '—'}</td><td>${nvHtml}</td>
      <td class="num"><b>${c.Estado === 'Ejecutado' ? usd(c._total) : '—'}</b></td><td>${P().badgePago(pe(c))}</td><td>${acc}</td></tr>
      <tr class="filadet" id="det-${esc(c.ID_Cobro)}" style="display:none"><td colspan="8">${det}</td></tr>`;
  }).join('') || '<tr><td colspan="8" style="text-align:center;color:#888;padding:20px;">Sin servicios en este período.</td></tr>';

  // ?ingreso=COB-…: abre el ingreso de ese cobro (enlace "Registrar ingreso" de otras páginas)
  const idIng = /^COB-\d{8}-\d+$/.test(String(query.ingreso || '')) ? String(query.ingreso) : '';
  const abrirIngreso = idIng ? `<script>(function(){if(!pgAbrirCobro(${JSON.stringify(idIng)}))TC.toast('Ese servicio ya no tiene saldo pendiente.');})();</script>` : '';
  const etiquetaMes = mes === 'todo' ? 'Todo el histórico' : mes;
  const mesNav = mes === 'todo' ? '' : `<a class="btn" href="${esc(u({ mes: sumarMes(mes, -1) }))}">←</a>
    <a class="btn hoy" href="${esc(u({ mes: hoy.slice(0, 7) }))}">Este mes</a><a class="btn" href="${esc(u({ mes: sumarMes(mes, 1) }))}">→</a>`;

  return marco(CSS + P().CSS_PAGOS, undefined, undefined, `<div class="nav"><a class="btn" href="${esc('/agenda?cliente=' + encodeURIComponent(cliente))}">Agenda de hoy</a>${mesNav}
  <a class="btn" href="${esc(u({ mes: mes === 'todo' ? hoy.slice(0, 7) : 'todo' }))}">${mes === 'todo' ? 'Ver por mes' : 'Ver todo el histórico'}</a>
  <a class="btn" href="${esc(u({ sync: '1' }))}">Sincronizar ahora</a>${P().botonesPago(cliente, tar)}<a class="btn" href="/cartera/pagos">Todos los pagos</a><b style="margin-left:8px;">${esc(etiquetaMes)}</b></div>
${errSync ? `<div class="aviso r">No se pudo sincronizar con la agenda: ${esc(errSync)}</div>` : ''}
${t && (t.nota || t.pagador) ? `<div class="aviso">${t.pagador ? `Paga: <b>${esc(t.pagador)}</b>. ` : ''}${esc(t.nota)}</div>` : ''}
<table style="width:auto;"><tr><th class="num">Servicios ejecutados</th><th class="num">Valor servicios</th><th class="num">Novedades</th><th class="num">Total a cobrar</th><th class="num">Cobrado</th><th class="num">Saldo</th><th class="num">Por confirmar</th><th class="num">Sin tarifa</th></tr>
<tr><td class="num">${T.n}</td><td class="num">${usd(T.base)}</td><td class="num">${usd(T.nov)}</td><td class="num"><b>${usd(r2(T.base + T.nov))}</b></td><td class="num">${usd(r2(T.cob))}</td><td class="num"><b>${usd(r2(T.sal))}</b></td><td class="num">${T.conf}</td><td class="num">${T.sin}</td></tr></table>
<table class="tc"><tr><th>Fecha</th><th>Equipo y horas</th><th>Estado</th><th class="num">Valor</th><th>Novedades</th><th class="num">Total</th><th>Pago</th><th>Acciones</th></tr>${filasHtml}</table>
${P().seccionCliente(cliente, todos, pgd, tar)}
${DIALOGO_COBRO}
${abrirIngreso}`);
}


// ---------- rutas ----------
function rutas(app, auth) {
  const api = (ruta, fn) => app.post(ruta, auth.requiereAdmin, async (req, res) => {
    try { res.json(await fn(req.body || {}, req.admin)); }
    catch (e) { console.error('Error en POST ' + ruta, e); res.status(500).json({ ok: false, general: 'Error: ' + e.message }); }
  });
  app.get('/cartera', auth.requiereAdmin, async (req, res) => {
    try { res.set('Content-Type', 'text/html; charset=utf-8'); res.send(await paginaCartera(req.query, req.admin)); }
    catch (e) { console.error('Error en GET /cartera:', e); res.status(500).send('Error cargando la cartera: ' + e.message); }
  });
  app.get('/cartera/clientes', auth.requiereAdmin, async (req, res) => {
    try { res.set('Content-Type', 'text/html; charset=utf-8'); res.send(await paginaCartera(req.query, req.admin, 'clientes')); }
    catch (e) { console.error('Error en GET /cartera/clientes:', e); res.status(500).send('Error cargando los clientes: ' + e.message); }
  });
  app.get('/cartera/cliente', auth.requiereAdmin, async (req, res) => {
    try {
      const html = await paginaCliente(req.query, req.admin);
      if (html === null) return res.redirect('/cartera');
      res.set('Content-Type', 'text/html; charset=utf-8'); res.send(html);
    } catch (e) { console.error('Error en GET /cartera/cliente:', e); res.status(500).send('Error cargando el cliente: ' + e.message); }
  });
  api('/cartera/ejecutar', (b, a) => ejecutar({ id: b.id, valor: b.valor, motivo: b.motivo, admin: a }));
  api('/cartera/cancelar', (b, a) => cancelar({ id: b.id, motivo: b.motivo, admin: a }));
  api('/cartera/novedad', (b, a) => registrarNovedad({ idCobro: b.idCobro, idProgramacion: b.idProgramacion, tipo: b.tipo, detalle: b.detalle, monto: b.monto, admin: a }));
  api('/cartera/novedad/anular', (b, a) => anularNovedad({ id: b.id, motivo: b.motivo, admin: a }));
}

module.exports = {
  rutas, sincronizar, paginaCartera, botonNovedad, dialogoNovedad, datosCobroDia, lineaDeVidaH,
  helpers: { cargarTabla, cargarTarifas, armar, enCola, bit, aFila, poner, numero, r2, usd, esc, err, motivoOk, ahora, mesValido, sumarMes, CS_H, NV_H, CSS },
};