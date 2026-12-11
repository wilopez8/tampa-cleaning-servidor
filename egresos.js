const { leerHoja, agregarFila, actualizarCeldas } = require('./sheets');
const { normalizarFecha, fechaValida, hoyFlorida } = require('./agenda');
const layout = require('./layout');
const E = require('./enlaces');
const K = require('./cartera').helpers; // cartera.js no carga este archivo, así que no hay ciclo
const { METODOS, CUENTAS, EFECTIVO_MANO, CSS_PAGOS, seleccion, qsDe, grupoChecks } = require('./pagos');
const { cargarTabla, enCola, bit, aFila, poner, numero, r2, usd, esc, err, motivoOk, ahora, mesValido, sumarMes, CSS } = K;

// EGRESOS: una fila por salida de dinero.
//  Tipo "Nómina" = pago a un empleado: de una liquidación cerrada (con ID_Liquidacion, un pago por liquidación) o eventual (sin ID_Liquidacion).
//  Tipo "Gasto"  = gasto ingresado a mano.
// Fecha_Pago = cuándo se hizo/giró el pago. Fecha_Banco = cuándo salió del banco (sin ella, un egreso de banco está "por debitar").
// Efectivo en mano no pasa por el banco: su fecha efectiva es Fecha_Pago.
// Las filas nunca se borran: se anulan con motivo.
const EG_H = ['ID_Egreso', 'Tipo', 'Beneficiario', 'ID_Liquidacion', 'Categoria', 'Concepto', 'Factura', 'Valor', 'Fecha_Pago', 'Metodo', 'Cuenta_Origen',
  'Codigo_Banco', 'Referencia', 'Estado', 'Motivo_Anulacion', 'Anulado_Por', 'Fecha_Anulacion', 'Registrado_Por', 'Fecha_Registro', 'Fecha_Banco'];
const TIPO_NOM = 'Nómina', TIPO_GASTO = 'Gasto';
const CATEGORIAS = ['Insumos y productos', 'Combustible y transporte', 'Equipos y herramientas', 'Seguros y licencias', 'Publicidad', 'Impuestos',
  'Servicios (teléfono, software)', 'Créditos', 'Otro'];
const EPS = 0.004;
const kp = s => String(s ?? '').trim().toLowerCase();
const texto = v => (v === '' || v === undefined || v === null) ? '' : "'" + v; // apóstrofo: Sheets lo guarda como texto (códigos largos, ceros a la izquierda)

// Fecha efectiva del egreso: la de banco; si salió de "Efectivo en mano", la de pago. Sin fecha efectiva = por debitar.
const fechaEfectivaEgreso = e => {
  const b = normalizarFecha(e.Fecha_Banco);
  if (fechaValida(b)) return b;
  const p = normalizarFecha(e.Fecha_Pago);
  return e.Cuenta_Origen === EFECTIVO_MANO && fechaValida(p) ? p : '';
};

// ---------- lectura y cálculo ----------
async function liquidaciones(directo) {
  const d = await leerHoja('LIQUIDACIONES', directo ? {} : { cache: true });
  if (d.length < 2) return [];
  const h = d[0];
  return d.slice(1).map(r => { const o = {}; h.forEach((n, j) => { o[n] = r[j] === undefined ? '' : String(r[j]); }); return o; }).filter(o => o.ID_Liquidacion);
}
async function empleadosTodos(directo) {
  const d = await leerHoja('EMPLEADOS', directo ? {} : { cache: true });
  if (d.length < 2) return [];
  const h = d[0], iN = h.indexOf('Nombre'), iE = h.indexOf('Estatus');
  return d.slice(1).map(r => ({ n: String(r[iN] || '').trim(), activo: iE < 0 || String(r[iE] || '').trim() === 'Activo' })).filter(x => x.n)
    .sort((a, b) => (b.activo - a.activo) || a.n.localeCompare(b.n));
}
async function datos(directo) {
  const egresos = await cargarTabla('EGRESOS', EG_H, directo);
  for (const col of ['Fecha_Banco', 'Modificado_Por', 'Fecha_Modificacion', 'Ultima_Modificacion']) { // hoja creada antes de estos campos: se agregan al final
    if (egresos.h.includes(col)) continue;
    await actualizarCeldas('EGRESOS', [{ fila: 1, columna: egresos.h.length + 1, valor: col }]);
    egresos.h.push(col);
  }
  const porLiq = {};
  egresos.forEach(e => { if (e.ID_Egreso && e.Estado === 'Activo' && e.ID_Liquidacion) porLiq[e.ID_Liquidacion] = e; });
  return { egresos, porLiq };
}
// Para nomina.js: ¿esta liquidación ya tiene un pago activo? (devuelve el ID del egreso o '')
async function egresoDeLiquidacion(idLiq) {
  if (!idLiq) return '';
  const d = await datos(true);
  return d.porLiq[idLiq] ? d.porLiq[idLiq].ID_Egreso : '';
}
// Una liquidación se paga cuando está Cerrada (las Reabiertas fueron reemplazadas por otra) y su total es mayor que cero
const pagable = l => l.Estado === 'Cerrada' && numero(l.Total) > EPS;

// ---------- validaciones comunes ----------
function validarPago(b, hoy) {
  const fecha = String(b.fechaPago || '').trim();
  if (!fechaValida(fecha) || fecha > hoy) return { error: 'La fecha de pago no es válida (no puede ser futura).' };
  const metodo = String(b.metodo || '').trim();
  if (!METODOS.includes(metodo)) return { error: 'Elige el método de pago.' };
  let cuenta = String(b.cuenta || '').trim();
  if (!cuenta && metodo === 'Efectivo') cuenta = EFECTIVO_MANO;
  if (!CUENTAS.includes(cuenta)) return { error: 'Elige la cuenta de la que salió el dinero.' };
  if (cuenta === EFECTIVO_MANO && (metodo === 'Venmo' || metodo === 'Zelle')) return { error: `Un pago por ${metodo} sale de una cuenta, no de "Efectivo en mano".` };
  const codigo = String(b.codigoBanco || '').trim().slice(0, 60);
  if (codigo && cuenta === EFECTIVO_MANO) return { error: 'El efectivo en mano no tiene código de banco.' };
  const banco = String(b.fechaBanco || '').trim();
  if (banco) {
    if (!fechaValida(banco) || banco > hoy) return { error: 'La fecha de banco no es válida (no puede ser futura).' };
    if (banco < fecha) return { error: 'La fecha de banco no puede ser anterior a la fecha de pago.' };
    if (cuenta === EFECTIVO_MANO) return { error: 'El efectivo en mano no pasa por el banco: su fecha es la fecha de pago.' };
  }
  const referencia = String(b.referencia || '').trim().slice(0, 60);
  return { fecha, metodo, cuenta, codigo, referencia, banco };
}

// ---------- acciones ----------
function registrarEgreso(b, admin) {
  return enCola(async () => {
    const hoy = hoyFlorida();
    const tipo = [TIPO_NOM, TIPO_GASTO].includes(b.tipo) ? b.tipo : null;
    if (!tipo) return err('Tipo de egreso no válido.');
    const v = validarPago(b, hoy);
    if (v.error) return err(v.error);
    const d = await datos(true);
    const idLiq = String(b.idLiquidacion || '').trim();

    let fila, convertido = '';
    if (tipo === TIPO_NOM && idLiq) {
      const l = (await liquidaciones(true)).find(x => x.ID_Liquidacion === idLiq);
      if (!l) return err('Liquidación no encontrada.');
      if (l.Estado !== 'Cerrada') return err(`La liquidación está ${l.Estado.toLowerCase()}: solo se paga una liquidación cerrada.`);
      if (!pagable(l)) return err('Esta liquidación tiene total $0 o negativo: no hay nada que pagar.');
      if (d.porLiq[idLiq]) return err(`Esta liquidación ya está pagada (${d.porLiq[idLiq].ID_Egreso}).`);
      const sem = normalizarFecha(l.Semana_Inicio);
      fila = { Tipo: tipo, Beneficiario: l.Empleado, ID_Liquidacion: idLiq, Categoria: 'Nómina', Concepto: `Liquidación semana ${sem}`, Valor: r2(numero(l.Total)) };
    } else {
      const valor = r2(numero(b.valor));
      if (!(valor > 0)) return err('El valor debe ser mayor que 0.');
      const concepto = String(b.concepto || '').trim();
      if (concepto.length < 3) return err('El concepto es obligatorio (mínimo 3 caracteres).');
      let emp = null;
      if (tipo === TIPO_NOM) { // pago eventual a un empleado (bono, adelanto, etc.): es nómina del empleado
        emp = (await empleadosTodos(true)).find(x => kp(x.n) === kp(b.empleado));
        if (!emp) return err('Elige el empleado.');
      } else {
        const categoria = String(b.categoria || '').trim();
        if (!CATEGORIAS.includes(categoria)) return err('Elige la categoría del gasto.');
        const benef = String(b.beneficiario || '').trim().slice(0, 100);
        // Lo que se entrega a un empleado es nómina, sin importar cómo se haya digitado
        if (benef) { emp = (await empleadosTodos(true)).find(x => kp(x.n) === kp(benef)) || null; if (emp) convertido = emp.n; }
        if (!emp) fila = { Tipo: tipo, Beneficiario: benef, Categoria: categoria, Concepto: concepto.slice(0, 200), Factura: String(b.factura || '').trim().slice(0, 60), Valor: valor };
      }
      if (emp) fila = { Tipo: TIPO_NOM, Beneficiario: emp.n, ID_Liquidacion: '', Categoria: 'Nómina', Concepto: ('Pago eventual: ' + concepto).slice(0, 200), Valor: valor };
    }
    const pref = 'EGR-' + hoy.replace(/-/g, '') + '-';
    let mx = 0;
    d.egresos.forEach(e => { const m = String(e.ID_Egreso).match(/^EGR-\d{8}-(\d+)$/); if (m && String(e.ID_Egreso).startsWith(pref)) mx = Math.max(mx, +m[1]); });
    const id = pref + String(mx + 1).padStart(2, '0');
    await agregarFila('EGRESOS', aFila(d.egresos.h, {
      ID_Egreso: id, ...fila, Factura: texto(fila.Factura || ''), Fecha_Pago: v.fecha, Fecha_Banco: v.banco, Metodo: v.metodo, Cuenta_Origen: v.cuenta,
      Codigo_Banco: texto(v.codigo), Referencia: texto(v.referencia), Estado: 'Activo', Registrado_Por: admin, Fecha_Registro: ahora(),
    }));
    await bit(id, 'Egreso', `${fila.Tipo} ${usd(fila.Valor)} · ${v.metodo} · ${v.cuenta} · ${fila.Beneficiario || fila.Categoria}${fila.ID_Liquidacion ? ' · ' + fila.ID_Liquidacion : ''}`, fila.Concepto, admin);
    return { ok: true, id, convertido };
  });
}

// Egresos de banco quedan "por debitar" hasta que se registre cuándo salió el dinero de la cuenta
function marcarDebito({ id, fechaBanco, codigoBanco }, admin) {
  return enCola(async () => {
    const d = await datos(true);
    const e = d.egresos.find(x => x.ID_Egreso === String(id || '').trim());
    if (!e) return err('Egreso no encontrado.');
    if (e.Estado !== 'Activo') return err('El egreso está anulado.');
    if (e.Cuenta_Origen === EFECTIVO_MANO) return err('El efectivo en mano no pasa por el banco.');
    if (fechaValida(normalizarFecha(e.Fecha_Banco))) return err('Este egreso ya tiene fecha de banco.');
    const f = String(fechaBanco || '').trim();
    if (!fechaValida(f) || f > hoyFlorida()) return err('La fecha de banco no es válida (no puede ser futura).');
    if (f < normalizarFecha(e.Fecha_Pago)) return err('La fecha de banco no puede ser anterior a la fecha de pago.');
    const cod = String(codigoBanco || '').trim().slice(0, 60);
    await poner('EGRESOS', d.egresos, e, { Fecha_Banco: f, ...(cod ? { Codigo_Banco: texto(cod) } : {}) });
    await bit(e.ID_Egreso, 'Debitado', `Fecha banco ${f} · ${e.Cuenta_Origen}${cod ? ' · código ' + cod : ''}`, '', admin);
    return { ok: true };
  });
}

// Editar un egreso activo. El pago de una liquidación conserva su valor y su empleado (deben coincidir con la liquidación cerrada).
function editarEgreso(b, admin) {
  return enCola(async () => {
    const motivo = String(b.motivo || '').trim();
    if (!motivoOk(motivo)) return err('El motivo del cambio es obligatorio (mínimo 3 caracteres).');
    const d = await datos(true);
    const e = d.egresos.find(x => x.ID_Egreso === String(b.id || '').trim());
    if (!e) return err('Egreso no encontrado.');
    if (e.Estado !== 'Activo') return err('Un egreso anulado no se puede editar.');
    const v = validarPago(b, hoyFlorida());
    if (v.error) return err(v.error);
    let base;
    if (e.Tipo === TIPO_NOM && e.ID_Liquidacion) base = {};
    else {
      const valor = r2(numero(b.valor));
      if (!(valor > 0)) return err('El valor debe ser mayor que 0.');
      const concepto = String(b.concepto || '').trim();
      if (concepto.length < 3) return err('El concepto es obligatorio (mínimo 3 caracteres).');
      const emps = await empleadosTodos(true);
      if (e.Tipo === TIPO_NOM) {
        const emp = emps.find(x => kp(x.n) === kp(b.empleado));
        if (!emp) return err('Elige el empleado.');
        base = { Beneficiario: emp.n, Concepto: ('Pago eventual: ' + concepto.replace(/^Pago eventual:\s*/i, '')).slice(0, 200), Valor: valor };
      } else {
        const categoria = String(b.categoria || '').trim();
        if (!CATEGORIAS.includes(categoria)) return err('Elige la categoría del gasto.');
        const benef = String(b.beneficiario || '').trim().slice(0, 100);
        if (benef && emps.some(x => kp(x.n) === kp(benef))) return err(`${benef} es un empleado: lo que se le entrega es nómina. Anula este gasto y regístralo como pago eventual.`);
        base = { Beneficiario: benef, Categoria: categoria, Concepto: concepto.slice(0, 200), Factura: String(b.factura || '').trim().slice(0, 60), Valor: valor };
      }
    }
    const nuevo = { ...base, Fecha_Pago: v.fecha, Fecha_Banco: v.banco, Metodo: v.metodo, Cuenta_Origen: v.cuenta, Codigo_Banco: v.codigo, Referencia: v.referencia };
    const antes = k => k === 'Valor' ? r2(numero(e[k]) || 0) : (/^Fecha_/.test(k) ? normalizarFecha(e[k]) : String(e[k] ?? '').trim());
    const cambios = Object.keys(nuevo).filter(k => String(antes(k)) !== String(nuevo[k]));
    if (!cambios.length) return err('No cambiaste ningún dato.');
    const resumen = cambios.map(k => `${k}: ${antes(k) === '' ? '(vacío)' : antes(k)} → ${nuevo[k] === '' ? '(vacío)' : nuevo[k]}`).join('; ');
    const mapa = {};
    cambios.forEach(k => { mapa[k] = ['Factura', 'Referencia', 'Codigo_Banco'].includes(k) ? texto(nuevo[k]) : nuevo[k]; });
    await poner('EGRESOS', d.egresos, e, { ...mapa, Modificado_Por: admin, Fecha_Modificacion: ahora(), Ultima_Modificacion: (resumen + ' · Motivo: ' + motivo).slice(0, 1000) });
    await bit(e.ID_Egreso, 'Editar egreso', resumen, motivo, admin);
    return { ok: true };
  });
}

function anularEgreso({ id, motivo }, admin) {
  return enCola(async () => {
    if (!motivoOk(motivo)) return err('El motivo es obligatorio (mínimo 3 caracteres).');
    const d = await datos(true);
    const e = d.egresos.find(x => x.ID_Egreso === String(id || '').trim());
    if (!e) return err('Egreso no encontrado.');
    if (e.Estado !== 'Activo') return err('El egreso ya estaba anulado.');
    await poner('EGRESOS', d.egresos, e, { Estado: 'Anulado', Motivo_Anulacion: String(motivo).trim(), Anulado_Por: admin, Fecha_Anulacion: ahora() });
    await bit(e.ID_Egreso, 'Anular egreso', `${usd(numero(e.Valor) || 0)} · ${e.Beneficiario || e.Categoria}${e.ID_Liquidacion ? '; la liquidación ' + e.ID_Liquidacion + ' vuelve a quedar por pagar' : ''}`, motivo, admin);
    return { ok: true };
  });
}

// ---------- pantalla ----------
const CSS_EGRESOS = `#egDlg{max-width:640px;width:94%;} #egDlg .egGrid{display:grid;grid-template-columns:1fr 1fr;gap:0 14px;} .egNota{font-size:12px;color:#777;margin:4px 0;}
#egAnDlg,#egDbDlg{max-width:360px;} .est.egp{background:#fde68a;} @media(max-width:700px){#egDlg .egGrid{grid-template-columns:1fr;}}`;

const opt = arr => arr.map(o => `<option>${esc(o)}</option>`).join('');

const SCRIPT_EGRESOS = String.raw`
var egEdId='',egTipo='Gasto',egLiq='',egAnId='',egDbId='';
function egE(i){return document.getElementById(i);}
function egPost(url,data,errId){fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}).then(function(r){return r.json();}).then(function(j){if(j.ok){if(j.convertido){TC.alerta('Se registró como pago eventual de nómina a '+j.convertido+' (lo que se entrega a un empleado es nómina).',{titulo:'Registrado como nómina'}).then(function(){location.reload();});}else{location.reload();}}else{egE(errId).textContent=j.general||'Error';}}).catch(function(){egE(errId).textContent='Error de conexión';});}
function egMetodoCambio(){var m=egE('egMetodo').value,c=egE('egCuenta');
 if(m==='Efectivo'&&c.value==='')c.value='Efectivo en mano';
 if((m==='Venmo'||m==='Zelle')&&c.value==='Efectivo en mano')c.value='';
 egE('egRefL').textContent=m==='Cheque'?'N.º de cheque (opcional)':(m==='Zelle'?'Confirmación Zelle (opcional)':(m==='Venmo'?'Código Venmo (opcional)':'Referencia (opcional)'));}
function egReset(){egEdId='';egE('egMotW').style.display='none';['egConc','egBenef','egFact','egValor','egCod','egRef','egBanco','egMotivoEd'].forEach(function(i){egE(i).value='';});
 egE('egFecha').value=EGD.hoy;egE('egMetodo').selectedIndex=0;egE('egCuenta').value='';egE('egCat').selectedIndex=0;egE('egEmp').value='';egE('egErr').textContent='';egMetodoCambio();}
function egMostrar(){var nom=egTipo==='Nómina',ev=egTipo==='Eventual',ga=egTipo==='Gasto';
 egE('egNom').style.display=nom?'block':'none';egE('egEv').style.display=ev?'block':'none';egE('egGasto').style.display=nom?'none':'block';
 egE('egCatL').style.display=ga?'block':'none';egE('egBF').style.display=ga?'grid':'none';
 egE('egTit').textContent=nom?'Pagar liquidación':(ev?'Pago eventual a empleado':'Registrar gasto');}
function egGasto(){egTipo='Gasto';egLiq='';egReset();egMostrar();egE('egDlg').showModal();}
function egEventual(){egTipo='Eventual';egLiq='';egReset();egMostrar();egE('egDlg').showModal();}
function egPagarLiq(b){egTipo='Nómina';egLiq=b.dataset.id;egReset();egMostrar();egE('egNomInfo').textContent=b.dataset.t;egE('egDlg').showModal();}
function egEditar(b){var r=JSON.parse(b.dataset.r);egLiq='';egTipo=r.tipo==='Nómina'?(r.liq?'Nómina':'Eventual'):'Gasto';egReset();egMostrar();egEdId=r.id;
 egE('egTit').textContent='Editar egreso '+r.id;egE('egMotW').style.display='block';
 if(egTipo==='Nómina')egE('egNomInfo').textContent=r.benef+' · '+r.concepto+' · $'+Number(r.valor).toFixed(2)+' (el valor y el empleado vienen de la liquidación)';
 if(egTipo==='Eventual')egE('egEmp').value=r.benef;if(egTipo==='Gasto'){egE('egCat').value=r.categoria;egE('egBenef').value=r.benef||'';egE('egFact').value=r.factura||'';}
 egE('egConc').value=String(r.concepto||'').replace(/^Pago eventual:\s*/i,'');egE('egValor').value=r.valor;egE('egFecha').value=r.fecha||'';egE('egBanco').value=r.banco||'';
 egE('egMetodo').value=r.metodo;egE('egCuenta').value=r.cuenta||'';egE('egCod').value=r.codigo||'';egE('egRef').value=r.referencia||'';egMetodoCambio();egE('egDlg').showModal();}
function egGuardar(){
 if(egEdId){var mo=egE('egMotivoEd').value.trim();if(mo.length<3){egE('egErr').textContent='Escribe el motivo del cambio.';return;}
  egPost('/cartera/egresos/editar',{id:egEdId,motivo:mo,empleado:egE('egEmp').value,categoria:egE('egCat').value,concepto:egE('egConc').value,beneficiario:egE('egBenef').value,factura:egE('egFact').value,valor:egE('egValor').value,
  fechaPago:egE('egFecha').value,fechaBanco:egE('egBanco').value,metodo:egE('egMetodo').value,cuenta:egE('egCuenta').value,codigoBanco:egE('egCod').value,referencia:egE('egRef').value},'egErr');return;}
 egPost('/cartera/egresos/registrar',{tipo:egTipo==='Eventual'?'Nómina':egTipo,idLiquidacion:egLiq,empleado:egE('egEmp').value,categoria:egE('egCat').value,concepto:egE('egConc').value,beneficiario:egE('egBenef').value,
  factura:egE('egFact').value,valor:egE('egValor').value,fechaPago:egE('egFecha').value,fechaBanco:egE('egBanco').value,metodo:egE('egMetodo').value,cuenta:egE('egCuenta').value,
  codigoBanco:egE('egCod').value,referencia:egE('egRef').value},'egErr');}
function egAnular(b){egAnId=b.dataset.id;egE('egAnT').textContent=b.dataset.t;egE('egMotivo').value='';egE('egAnErr').textContent='';egE('egAnDlg').showModal();}
function egAnularOk(){var m=egE('egMotivo').value.trim();if(m.length<3){egE('egAnErr').textContent='El motivo es obligatorio.';return;}egPost('/cartera/egresos/anular',{id:egAnId,motivo:m},'egAnErr');}
function egDebitar(b){egDbId=b.dataset.id;egE('egDbT').textContent=b.dataset.t;egE('egDbFecha').value=EGD.hoy;egE('egDbCod').value='';egE('egDbErr').textContent='';egE('egDbDlg').showModal();}
function egDebitarOk(){if(!egE('egDbFecha').value){egE('egDbErr').textContent='Escribe la fecha en que salió del banco.';return;}
 egPost('/cartera/egresos/debito',{id:egDbId,fechaBanco:egE('egDbFecha').value,codigoBanco:egE('egDbCod').value},'egDbErr');}
`;

function dialogos(empleados) {
  const json = JSON.stringify({ hoy: hoyFlorida() });
  return `<dialog id="egDlg"><h3 id="egTit" style="margin-top:0;">Registrar gasto</h3>
  <div id="egNom"><p id="egNomInfo" style="margin:0 0 6px;font-size:14px;"></p><p class="egNota">Se paga la liquidación completa, por su total. Si hay que cambiar el valor, ajusta primero la nómina (conceptos o descuentos) y vuelve a cerrar la liquidación.</p></div>
  <div id="egEv"><label>Empleado<select id="egEmp"><option value="">— elegir —</option>${empleados.map(e => `<option value="${esc(e.n)}">${esc(e.n)}${e.activo ? '' : ' (inactivo)'}</option>`).join('')}</select></label>
    <p class="egNota">Se registra como nómina del empleado (bono, adelanto, pago fuera de liquidación), sin importar la cuenta de la que salió.</p></div>
  <div id="egGasto"><div class="egGrid"><label id="egCatL">Categoría<select id="egCat">${opt(CATEGORIAS)}</select></label><label>Valor (USD)<input type="number" id="egValor" min="0" step="0.01"></label></div>
    <label>Concepto (obligatorio)<input type="text" id="egConc" maxlength="200"></label>
    <div class="egGrid" id="egBF"><label>Proveedor o beneficiario (opcional)<input type="text" id="egBenef" maxlength="100"></label><label>N.º de factura o recibo (opcional)<input type="text" id="egFact" maxlength="60"></label></div></div>
  <div class="egGrid"><label>Fecha de pago<input type="date" id="egFecha"></label>
    <label>Método<select id="egMetodo" onchange="egMetodoCambio()">${opt(METODOS)}</select></label>
    <label>Cuenta de la que salió<select id="egCuenta"><option value="">— elegir —</option>${opt(CUENTAS)}</select></label>
    <label>Fecha de banco (vacía = por debitar)<input type="date" id="egBanco"></label>
    <label>Código de transacción en el banco (opcional)<input type="text" id="egCod" maxlength="60"></label></div>
  <p class="egNota">Efectivo en mano no pasa por el banco: su fecha es la de pago.</p>
  <label><span id="egRefL">Referencia (opcional)</span><input type="text" id="egRef" maxlength="60"></label>
  <label id="egMotW" style="display:none">Motivo del cambio (obligatorio)<input type="text" id="egMotivoEd" maxlength="200"></label>
  <p id="egErr" style="color:#b91c1c;font-size:13px;"></p>
  <button class="btn hoy" onclick="egGuardar()">Guardar</button> <button class="btn" onclick="egE('egDlg').close()">Cancelar</button></dialog>
<dialog id="egAnDlg"><h3 id="egAnT" style="margin-top:0;"></h3><label>Motivo (obligatorio)<input type="text" id="egMotivo" maxlength="200"></label>
  <p id="egAnErr" style="color:#b91c1c;font-size:13px;"></p>
  <button class="btn hoy" onclick="egAnularOk()">Anular</button> <button class="btn" onclick="egE('egAnDlg').close()">Cancelar</button></dialog>
<dialog id="egDbDlg"><h3 id="egDbT" style="margin-top:0;"></h3><label>Fecha en que salió del banco<input type="date" id="egDbFecha"></label>
  <label>Código de transacción en el banco (opcional)<input type="text" id="egDbCod" maxlength="60"></label>
  <p id="egDbErr" style="color:#b91c1c;font-size:13px;"></p>
  <button class="btn hoy" onclick="egDebitarOk()">Guardar</button> <button class="btn" onclick="egE('egDbDlg').close()">Cancelar</button></dialog>
<script>var EGD=${json};${SCRIPT_EGRESOS}</script>`;
}

async function paginaEgresos(query, admin) {
  const hoy = hoyFlorida();
  const mes = query.mes === 'todo' ? 'todo' : (mesValido(query.mes) ? query.mes : hoy.slice(0, 7));
  const [d, liqs, emps] = await Promise.all([datos(), liquidaciones(), empleadosTodos()]);
  const idPagar = /^LIQ-\d{8}-\d+$/.test(String(query.pagar || '')) ? String(query.pagar) : '';
  const fTipo = [TIPO_NOM, TIPO_GASTO].includes(query.tipo) ? query.tipo : '';
  const fCat = [...CATEGORIAS, 'Nómina'].includes(query.categoria) ? query.categoria : '';
  const sMet = seleccion(query, 'metodo', METODOS), sCta = seleccion(query, 'cuenta', CUENTAS);
  const fEst = ['Activo', 'Anulado', 'Por debitar'].includes(query.estado) ? query.estado : '';
  const porDebitar = e => e.Estado === 'Activo' && !fechaEfectivaEgreso(e);
  const vis = d.egresos.filter(e => e.ID_Egreso).filter(e => {
    const f = fechaEfectivaEgreso(e) || (e.Estado === 'Activo' ? '' : normalizarFecha(e.Fecha_Pago)); // los por debitar se ven en cualquier mes
    return (!f || mes === 'todo' || f.startsWith(mes)) && (!fTipo || e.Tipo === fTipo) && (!fCat || e.Categoria === fCat) && sMet.includes(e.Metodo) && sCta.includes(e.Cuenta_Origen)
      && (!fEst || (fEst === 'Por debitar' ? porDebitar(e) : e.Estado === fEst));
  }).sort((a, b) => (fechaEfectivaEgreso(b) || normalizarFecha(b.Fecha_Pago)).localeCompare(fechaEfectivaEgreso(a) || normalizarFecha(a.Fecha_Pago)) || String(b.ID_Egreso).localeCompare(String(a.ID_Egreso)));
  const act = vis.filter(e => e.Estado === 'Activo');
  const suma = l => r2(l.reduce((a, e) => a + (numero(e.Valor) || 0), 0));
  const porCat = {};
  act.forEach(e => { porCat[e.Categoria] = r2((porCat[e.Categoria] || 0) + (numero(e.Valor) || 0)); });
  const catTxt = Object.entries(porCat).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${esc(k)} ${usd(v)}`).join(' · ');
  const pend = act.filter(porDebitar);

  const porPagar = liqs.filter(l => pagable(l) && !d.porLiq[l.ID_Liquidacion]).sort((a, b) => normalizarFecha(a.Semana_Inicio).localeCompare(normalizarFecha(b.Semana_Inicio)) || a.Empleado.localeCompare(b.Empleado));
  const totPorPagar = r2(porPagar.reduce((a, l) => a + numero(l.Total), 0));
  const filasPP = porPagar.map(l => {
    const t = `${l.Empleado} · semana ${normalizarFecha(l.Semana_Inicio)} · ${usd(numero(l.Total))}`;
    const sem = normalizarFecha(l.Semana_Inicio);
    return `<tr${l.ID_Liquidacion === idPagar ? ' class="resaltado"' : ''}><td>${esc(sem)}<br><small>${E.liquidacion(l.ID_Liquidacion, { empleado: l.Empleado, semana: sem })}</small></td><td>${E.empleado(l.Empleado, { fecha: sem })}</td><td class="num">${esc(l.Servicios)}</td><td class="num"><b>${usd(numero(l.Total))}</b></td>
      <td style="text-align:right">${layout.menuFila(`<button class="mnu-i" data-id="${esc(l.ID_Liquidacion)}" data-t="${esc(t)}" onclick="egPagarLiq(this)">Registrar pago</button>`)}</td></tr>`;
  }).join('');

  // ?pagar=LIQ-…: abre el pago de esa liquidación (lo usa el botón "Registrar pago" de la nómina)
  const lPagar = idPagar ? liqs.find(l => l.ID_Liquidacion === idPagar) : null;
  // enlaces neutros: aquí se llega desde la Nómina o desde la ficha del empleado
  const volverNom = lPagar ? ` · <a href="${esc(E.url.empleado(lPagar.Empleado, normalizarFecha(lPagar.Semana_Inicio)))}">Ficha de ${esc(lPagar.Empleado)}</a> · <a href="${esc(E.url.nominaEmpleado(lPagar.Empleado, normalizarFecha(lPagar.Semana_Inicio)))}">Su semana en Nómina</a>` : '';
  let avisoPagar = '', abrirPagar = '';
  if (idPagar) {
    if (porPagar.some(l => l.ID_Liquidacion === idPagar)) {
      avisoPagar = `<div class="aviso" style="background:#eff6ff">💵 Pago de la liquidación <b>${esc(idPagar)}</b>. Revisa método, cuenta y fecha, y guarda.${volverNom}</div>`;
      abrirPagar = `<script>(function(){var b=document.querySelector('button[data-id=${JSON.stringify(idPagar)}][onclick^="egPagarLiq"]');if(b){b.scrollIntoView({block:'center'});egPagarLiq(b);}})();</script>`;
    } else {
      const motivo = !lPagar ? 'no existe' : d.porLiq[idPagar] ? `ya está pagada (${esc(d.porLiq[idPagar].ID_Egreso)})` : lPagar.Estado !== 'Cerrada' ? `está ${esc(String(lPagar.Estado).toLowerCase())}: solo se paga una liquidación cerrada` : 'tiene total $0: no hay nada que pagar';
      avisoPagar = `<div class="aviso r">La liquidación ${esc(idPagar)} ${motivo}.${volverNom}</div>`;
    }
  }

  const liqPorId = new Map(liqs.map(l => [l.ID_Liquidacion, l]));
  const enlaceLiq = id => { const l = liqPorId.get(id); return l ? E.liquidacion(id, { empleado: l.Empleado, semana: normalizarFecha(l.Semana_Inicio) }) : esc(id); };
  const filas = vis.map(e => {
    const act2 = e.Estado === 'Activo';
    const quien = e.Tipo === TIPO_NOM ? `<b>${esc(e.Beneficiario)}</b><br><small>${esc(e.Concepto)}${e.ID_Liquidacion ? ' · ' + enlaceLiq(e.ID_Liquidacion) : ''}</small>`
      : `<b>${esc(e.Categoria)}</b>: ${esc(e.Concepto)}${e.Beneficiario ? `<br><small>${esc(e.Beneficiario)}</small>` : ''}${e.Factura ? `<br><small>Factura ${esc(e.Factura)}</small>` : ''}`;
    const t = `Anular egreso ${e.ID_Egreso} · ${e.Beneficiario || e.Categoria}`;
    const tDeb = `Egreso ${e.ID_Egreso} · ${e.Beneficiario || e.Categoria} · ${usd(numero(e.Valor) || 0)}`;
    const fb = normalizarFecha(e.Fecha_Banco);
    const banco = fechaValida(fb) ? esc(fb) + (e.Codigo_Banco ? `<br><small>Cód. ${esc(e.Codigo_Banco)}</small>` : '')
      : (e.Cuenta_Origen === EFECTIVO_MANO ? '<small>Efectivo (sin banco)</small>' : (act2 ? '<span class="est egp">Por debitar</span>' : '<small>—</small>'));
    const acc = act2
 
? layout.menuFila(`<button class="mnu-i" data-r="${esc(JSON.stringify({ id: e.ID_Egreso, tipo: e.Tipo, liq: e.ID_Liquidacion, benef: e.Beneficiario, categoria: e.Categoria, concepto: e.Concepto, factura: e.Factura, valor: numero(e.Valor) || 0, fecha: normalizarFecha(e.Fecha_Pago), banco: fb, metodo: e.Metodo, cuenta: e.Cuenta_Origen, codigo: e.Codigo_Banco, referencia: e.Referencia }))}" onclick="egEditar(this)">Editar</button>` + (porDebitar(e) ? `<button class="mnu-i" data-id="${esc(e.ID_Egreso)}" data-t="${esc(tDeb)}" onclick="egDebitar(this)">Marcar debitado</button>` : ''),
          `<button class="mnu-i pel" data-id="${esc(e.ID_Egreso)}" data-t="${esc(t)}" onclick="egAnular(this)">Anular egreso</button>`)
        : '';
    const notaEst = (act2 ? '' : `<br><small>Anulado por ${esc(e.Anulado_Por)}: ${esc(e.Motivo_Anulacion)}</small>`) + (e.Modificado_Por ? `<br><small title="${esc(e.Ultima_Modificacion)}">Editado por ${esc(e.Modificado_Por)}</small>` : '');
    return `<tr${act2 ? '' : ' class="anu"'}><td>${esc(normalizarFecha(e.Fecha_Pago))}<br><small>${esc(e.ID_Egreso)}</small></td><td>${quien}</td>
      <td><span class="mp ${esc(String(e.Metodo).toLowerCase())}" style="margin-left:0;">${esc(e.Metodo)}</span><br><small>${esc(e.Cuenta_Origen)}${e.Referencia ? '<br>Ref. ' + esc(e.Referencia) : ''}</small></td>
      <td class="num"><b>${usd(numero(e.Valor) || 0)}</b></td><td>${banco}</td>
      <td><span class="est ${act2 ? 'ok' : 'cn'}">${esc(e.Estado)}</span>${notaEst}</td><td class="acc-c">${acc}</td></tr>`;
  }).join('') || '<tr><td colspan="7" style="text-align:center;color:#888;padding:20px;">No hay egresos para este filtro.</td></tr>';

  const u = o => '/cartera/egresos?' + qsDe({ mes, tipo: fTipo, categoria: fCat, metodo: sMet.length === METODOS.length ? '' : sMet, cuenta: sCta.length === CUENTAS.length ? '' : sCta, estado: fEst, ...o });
  const sel = (n, et, ops, a) => `<select name="${n}"><option value="">${et}</option>${ops.map(o => `<option value="${esc(o)}"${a === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  const etiqueta = mes === 'todo' ? 'Todo el histórico' : mes;
  const nav = mes === 'todo' ? '' : `<a class="btn" href="${esc(u({ mes: sumarMes(mes, -1) }))}">←</a><a class="btn hoy" href="${esc(u({ mes: hoy.slice(0, 7) }))}">Este mes</a><a class="btn" href="${esc(u({ mes: sumarMes(mes, 1) }))}">→</a>`;
  
  return `${layout.head('Egresos ' + etiqueta, CSS + CSS_PAGOS + CSS_EGRESOS)}
${layout.cabecera({ titulo: 'Egresos — ' + etiqueta, seccion: 'cartera', activa: 'egresos', admin, mes })}
<div class="nav">${nav}  
  <a class="btn" href="${esc(u({ mes: mes === 'todo' ? hoy.slice(0, 7) : 'todo' }))}">${mes === 'todo' ? 'Ver por mes' : 'Ver todo el histórico'}</a>
  <button class="btn hoy" onclick="egGasto()">Registrar gasto</button><button class="btn hoy" onclick="egEventual()">Pago eventual a empleado</button></div>
${avisoPagar}
<h3 style="margin:8px 0;">Liquidaciones por pagar${porPagar.length ? ` <small>(${porPagar.length} · ${usd(totPorPagar)})</small>` : ''}</h3>
${porPagar.length ? `<div class="scroll"><table><tr><th>Semana</th><th>Empleado</th><th class="num">Servicios</th><th class="num">Total</th><th></th></tr>${filasPP}</table></div>` : '<div class="aviso">No hay liquidaciones cerradas pendientes de pago.</div>'}
<div class="aviso" style="background:#fef2f2;">Egresos activos en el filtro: <b>${act.length}</b> · <b>${usd(suma(act))}</b> (nómina ${usd(suma(act.filter(e => e.Tipo === TIPO_NOM)))} · gastos ${usd(suma(act.filter(e => e.Tipo === TIPO_GASTO)))}) · por debitar <b>${usd(suma(pend))}</b> (${pend.length})${catTxt ? `<br><small>Por categoría: ${catTxt}</small>` : ''}<br><small>El mes se cuenta por la fecha de banco (efectivo en mano: fecha de pago). Los que están por debitar se ven siempre.</small></div>
<form class="filtros" method="GET" action="/cartera/egresos"><input type="hidden" name="mes" value="${esc(mes)}">
  ${sel('tipo', 'Todos los tipos', [TIPO_NOM, TIPO_GASTO], fTipo)}${sel('categoria', 'Todas las categorías', ['Nómina', ...CATEGORIAS], fCat)}${sel('estado', 'Todos los estados', ['Activo', 'Anulado', 'Por debitar'], fEst)}
  ${grupoChecks('metodo', 'Métodos', METODOS, sMet)}${grupoChecks('cuenta', 'Cuentas', CUENTAS, sCta)}
  <a class="btn" href="${esc(u({ tipo: '', categoria: '', metodo: '', cuenta: '', estado: '' }))}">Limpiar</a></form>
<div class="scroll g"><table><tr><th>Pagado</th><th>Beneficiario / concepto</th><th>Método y cuenta</th><th class="num">Valor</th><th>Banco</th><th>Estado</th><th style="width:48px"></th></tr>${filas}</table></div>
${dialogos(emps)}
${abrirPagar}
</body></html>`;
}

// ---------- rutas ----------
function rutas(app, auth) {
  const api = (ruta, fn) => app.post(ruta, auth.requiereAdmin, async (req, res) => {
    try { res.json(await fn(req.body || {}, req.admin)); }
    catch (e) { console.error('Error en POST ' + ruta, e); res.status(500).json({ ok: false, general: 'Error: ' + e.message }); }
  });
  app.get('/cartera/egresos', auth.requiereAdmin, async (req, res) => {
    try { res.set('Content-Type', 'text/html; charset=utf-8'); res.send(await paginaEgresos(req.query, req.admin)); }
    catch (e) { console.error('Error en GET /cartera/egresos:', e); res.status(500).send('Error cargando los egresos: ' + e.message); }
  });
  api('/cartera/egresos/registrar', (b, a) => registrarEgreso(b, a));
  api('/cartera/egresos/anular', (b, a) => anularEgreso(b, a));
  api('/cartera/egresos/editar', (b, a) => editarEgreso(b, a));
  api('/cartera/egresos/debito', (b, a) => marcarDebito(b, a));
}

module.exports = { rutas, datos, egresoDeLiquidacion, registrarEgreso, anularEgreso, marcarDebito, paginaEgresos, fechaEfectivaEgreso, empleadosTodos, CATEGORIAS, TIPO_NOM, TIPO_GASTO };
