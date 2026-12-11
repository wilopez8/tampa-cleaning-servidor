const { leerHoja, agregarFilas, actualizarCeldas, eliminarFilas } = require('./sheets');
const { normalizarFecha, fechaValida, hoyFlorida } = require('./agenda');
const { enviarProgramacionFecha, notificarCambioPostEnvio, registrarCambio } = require('./logica');
const empresa = require('./empresa');

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const REQUERIDAS = ['ID_Programacion', 'Fecha_Servicio', 'Tipo_Servicio', 'Cliente', 'Empleado', 'Horario', 'Hora_Inicio', 'Hora_Fin',
  'Observaciones_Puntuales', 'Estado_Envio', 'Estado_Confirmacion', 'Creado_Por', 'Fecha_Creacion', 'Modificado_Por',
  'Fecha_Modificacion', 'Cancelado', 'Motivo_Cancelacion'];

const limpio = t => String(t ?? '').trim();
const soloDigitos = t => String(t || '').replace(/\D/g, '');
function normalizarHora(t) { const m = String(t || '').match(/(\d{1,2}):(\d{2})/); return m ? m[1].padStart(2, '0') + ':' + m[2] : ''; }
function horarioTexto(i, f) { const q = h => String(parseInt(h.slice(0, 2), 10)) + h.slice(2); return `${q(i)}-${q(f)}`; } // "8:00-12:00"
function ahoraTexto() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: empresa.zonaHoraria, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const g = t => p.find(x => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}`;
}
function aHora24(t) {
  const m = String(t || '').match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?/i);
  if (!m) return '';
  let h = parseInt(m[1], 10);
  const ap = (m[3] || '').toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return String(h).padStart(2, '0') + ':' + m[2];
}
// Mismo formato que escribe el check-in: "10/9/2026, 5:11:00 PM"
function textoHoraReal(fecha, hhmm) {
  const [y, mo, d] = fecha.split('-').map(Number);
  let h = parseInt(hhmm.slice(0, 2), 10);
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${mo}/${d}/${y}, ${h}:${hhmm.slice(3)}:00 ${ap}`;
}
function diferencias(ex, f) {
  const d = [];
  const c = (n, a, b) => { if (a !== b) d.push(`${n}: ${a || '(vacío)'} → ${b || '(vacío)'}`); };
  c('Tipo', ex.tipo, f.tipo); c('Cliente', ex.cliente, f.cliente); c('Empleado', ex.empleado, f.empleado);
  c('Inicio', ex.inicio, f.inicio); c('Fin', ex.fin, f.fin); c('Observaciones', ex.obs, f.obs);
  if (ex.entrada !== f.entrada) d.push(`Entrada real: ${ex.entradaRaw || '(vacío)'} → ${f.entrada || '(vacío)'}`);
  if (ex.salida !== f.salida) d.push(`Salida real: ${ex.salidaRaw || '(vacío)'} → ${f.salida || '(vacío)'}`);
  c('Finalizado', ex.final ? 'Sí' : 'No', f.final ? 'Sí' : 'No');
  return d;
}

// Escrituras una tras otra: evita que dos guardados simultáneos generen el mismo ID
let cola = Promise.resolve();
function enSerie(fn) { const p = cola.then(fn); cola = p.catch(() => {}); return p; }

// ---------- Datos de apoyo (se leen en vivo de las hojas fuente) ----------
async function maestros(vivo) {
  const o = { cache: !vivo };
  const [cl, si, em] = await Promise.all([leerHoja('CLIENTES', o), leerHoja('SITIOS', o), leerHoja('EMPLEADOS', o)]);
  const clientes = [];
  if (cl.length > 1 && si.length > 1) {
    const hc = cl[0], hs = si[0];
    const g = (h, r, c) => limpio(r[h.indexOf(c)]);
    const sitios = {};
    for (let i = 1; i < si.length; i++) {
      const n = g(hs, si[i], 'Nombre_Cliente');
      if (n && g(hs, si[i], 'Estatus') === 'Activo') sitios[n] = si[i];
    }
    for (let i = 1; i < cl.length; i++) {
      const r = cl[i];
      const n = g(hc, r, 'clientes');
      if (!n || g(hc, r, 'Cliente Vigente/Vencido') !== 'Cliente Vigente' || !sitios[n]) continue;
      const s = sitios[n];
      clientes.push({
        n, dir: g(hc, r, 'Direccion'), maps: g(hc, r, 'Google Maps'), desc: g(hc, r, 'Descripcion_Servicio'), ins: g(hc, r, 'Instrucciones'),
        chk: g(hs, s, 'Checklist_Tareas').split(',').map(t => t.trim()).filter(Boolean),
        coord: isFinite(parseFloat(s[hs.indexOf('Latitud')])) && isFinite(parseFloat(s[hs.indexOf('Longitud')])),
      });
    }
  }
  const empleados = [];
  const he = em[0] || [];
  for (let i = 1; i < em.length; i++) {
    const n = limpio(em[i][he.indexOf('Nombre')]);
    if (!n || limpio(em[i][he.indexOf('Estatus')]) !== 'Activo') continue;
    empleados.push({ n, rol: limpio(em[i][he.indexOf('Rol')]), wa: soloDigitos(em[i][he.indexOf('ID_Telegram')]).length >= 10 });
  }
  clientes.sort((a, b) => a.n.localeCompare(b.n));
  empleados.sort((a, b) => a.n.localeCompare(b.n));
  return { clientes, empleados };
}

async function cargarSheet(vivo) {
  const datos = await leerHoja('PROGRAMACION_DIARIA', { cache: !vivo });
  if (!datos.length) throw new Error('PROGRAMACION_DIARIA está vacía');
  const h = datos[0];
  const falta = REQUERIDAS.filter(n => h.indexOf(n) === -1);
  if (falta.length) throw new Error('Faltan columnas en PROGRAMACION_DIARIA: ' + falta.join(', ') + ' (ejecuta el script de la etapa 1)');
  return { datos, h };
}

function filasDe(datos, h, fecha) {
  const ix = n => h.indexOf(n);
  const g = (r, n) => limpio(r[ix(n)]);
  const out = [];
  for (let i = 1; i < datos.length; i++) {
    const r = datos[i];
    if (normalizarFecha(r[ix('Fecha_Servicio')]) !== fecha) continue;
    out.push({
      _fila: i + 1, id: g(r, 'ID_Programacion'), tipo: g(r, 'Tipo_Servicio') || 'Limpieza', cliente: g(r, 'Cliente'), empleado: g(r, 'Empleado'),
      horario: g(r, 'Horario'), inicio: normalizarHora(r[ix('Hora_Inicio')]), fin: normalizarHora(r[ix('Hora_Fin')]), obs: g(r, 'Observaciones_Puntuales'),
      envio: g(r, 'Estado_Envio'), cancelado: g(r, 'Cancelado') === 'Sí', iniciado: !!g(r, 'Hora_Entrada_Real'),
      entradaRaw: g(r, 'Hora_Entrada_Real'), entrada: aHora24(g(r, 'Hora_Entrada_Real')),
      salidaRaw: g(r, 'Hora_Salida_Real'), salida: aHora24(g(r, 'Hora_Salida_Real')),
      final: g(r, 'Servicio_Finalizado') === 'Sí',
    });
  }
  return out;
}

function maxConsecutivo(datos, h, fecha) {
  const pref = `PRG-${fecha.replace(/-/g, '')}-`;
  const iId = h.indexOf('ID_Programacion');
  let max = 0;
  for (let i = 1; i < datos.length; i++) {
    const id = String(datos[i][iId] || '');
    if (id.startsWith(pref)) max = Math.max(max, parseInt(id.slice(pref.length), 10) || 0);
  }
  return max;
}

// ---------- Validaciones por fila ----------
const vacia = f => !f.id && !f.cliente && !f.empleado && !f.inicio && !f.fin && !f.obs;
const cambioClave = (ex, f) => ex.tipo !== f.tipo || ex.cliente !== f.cliente || ex.empleado !== f.empleado || ex.inicio !== f.inicio || ex.fin !== f.fin;

function validarLote(normal, m, existentes, retro) {
  const editando = new Set(normal.filter(f => f.id).map(f => f.id));
  const otros = existentes.filter(r => !r.cancelado && !editando.has(r.id));
  const cruza = (a, b) => a.inicio && a.fin && b.inicio && b.fin && a.inicio < b.fin && b.inicio < a.fin;

  return normal.map((f, i) => {
    if (vacia(f)) return [];
    const e = [];
    const ex = f.id ? existentes.find(r => r.id === f.id) : null;
    if (f.id) {
      if (!ex) e.push('Servicio no encontrado en esta fecha');
      else if (ex.cancelado) e.push('Servicio cancelado: no se puede editar');
      else if (!retro && ex.iniciado && cambioClave(ex, f)) e.push('El servicio ya inició: solo se pueden cambiar las observaciones');
    }
    if (!['Limpieza', 'Inspeccion'].includes(f.tipo)) e.push('Tipo de servicio no válido');

    // En fechas pasadas, un cliente/empleado que ya no está activo se acepta si no se cambió
    const mismoCli = retro && ex && ex.cliente === f.cliente;
    const cli = m.clientes.find(c => c.n === f.cliente);
    if (!f.cliente) e.push('Falta el cliente');
    else if (!mismoCli) {
      if (!cli) e.push('Cliente no activo (debe ser Vigente en CLIENTES y Activo en SITIOS)');
      else if (!cli.coord) e.push('El cliente no tiene coordenadas en SITIOS');
    }
    const mismoEmp = retro && ex && ex.empleado === f.empleado;
    const emp = m.empleados.find(x => x.n === f.empleado);
    // Fechas de hoy en adelante: sin empleado u horario el servicio queda "Por asignar" (planeación)
    const enviado = ex && ex.envio === 'Enviado';
    if (!f.empleado) { if (retro) e.push('Falta el empleado'); else if (enviado) e.push('Ya se marcó como enviado: debe conservar un empleado'); }
    else if (!mismoEmp) {
      if (!emp) e.push('Empleado inexistente o inactivo');
      else if (!emp.wa && empresa.whatsappActivo) e.push('El empleado no tiene número de WhatsApp');
    }

    const horasOk = HORA.test(f.inicio) && HORA.test(f.fin);
    const sinHoras = !f.inicio && !f.fin;
    if (sinHoras && !retro && !enviado) { /* Por asignar */ }
    else if (!horasOk) e.push(sinHoras ? 'Falta la hora de inicio y de fin' : 'Falta la hora de inicio o de fin');
    else if (f.fin <= f.inicio) e.push('La hora de fin debe ser posterior a la de inicio');

    if (retro) {
      if (f.entrada && !HORA.test(f.entrada)) e.push('Hora de entrada no válida');
      if (f.salida && !HORA.test(f.salida)) e.push('Hora de salida no válida');
      if (HORA.test(f.entrada) && HORA.test(f.salida) && f.salida <= f.entrada) e.push('La salida debe ser posterior a la entrada');
    }

    const comparables = otros.concat(normal.slice(0, i));
    if (f.cliente && f.empleado && comparables.some(r => r.cliente === f.cliente && r.tipo === f.tipo && r.empleado === f.empleado)) {
      e.push('Este empleado ya está asignado a este cliente ese día (mismo tipo de servicio)');
    }
    if (f.empleado && horasOk && f.fin > f.inicio) {
      const choque = comparables.find(r => r.empleado === f.empleado && cruza(f, r));
      if (choque) e.push(`Horario cruzado: ${f.empleado} ya tiene ${choque.inicio}–${choque.fin} en ${choque.cliente}`);
    }
    return e;
  });
}

// ---------- Guardar (crear + editar + reasignar) ----------
async function procesarGuardado({ fecha, filas, admin, soloValidar, motivo }) {
  if (!fechaValida(fecha)) return { ok: false, general: 'Fecha no válida.' };
  const retro = fecha < hoyFlorida();
  motivo = limpio(motivo).slice(0, 300);
  if (!Array.isArray(filas) || !filas.length) return { ok: false, general: 'No hay filas para guardar.' };
  if (filas.length > 60) return { ok: false, general: 'Demasiadas filas en una sola operación (máximo 60).' };

  const normal = filas.map(f => ({
    id: limpio(f.id), tipo: limpio(f.tipo) || 'Limpieza', cliente: limpio(f.cliente), empleado: limpio(f.empleado),
    inicio: limpio(f.inicio), fin: limpio(f.fin), obs: limpio(f.obs).slice(0, 500),
    entrada: limpio(f.entrada), salida: limpio(f.salida), final: !!f.final,
  }));
  if (normal.every(vacia)) {
    return soloValidar ? { ok: true, errores: normal.map(() => []) } : { ok: false, general: 'No hay filas para guardar.' };
  }
  if (retro && !soloValidar && motivo.length < 3) return { ok: false, general: 'En fechas pasadas el motivo es obligatorio.' };

  const trabajo = async () => {
    const vivo = !soloValidar;
    const m = await maestros(vivo);
    const { datos, h } = await cargarSheet(vivo);
    if (retro) {
      const falta = ['Registro_Retroactivo', 'Motivo_Retroactivo', 'Origen_Registro', 'Hora_Entrada_Real', 'Hora_Salida_Real', 'Servicio_Finalizado'].filter(n => h.indexOf(n) === -1);
      if (falta.length) return { ok: false, general: 'Faltan columnas en PROGRAMACION_DIARIA: ' + falta.join(', ') };
    }
    const existentes = filasDe(datos, h, fecha);
    const errores = validarLote(normal, m, existentes, retro);
    const hay = errores.some(e => e.length);
    if (soloValidar || hay) return { ok: !hay, errores };

    const col = n => h.indexOf(n) + 1;
    const ahora = ahoraTexto();
    const cambios = [], nuevas = [], avisos = [], soloObs = [], retros = [];
    let consecutivo = maxConsecutivo(datos, h, fecha);
    let creados = 0, modificados = 0;

    const ids = [];
    normal.forEach(f => {
      if (vacia(f)) return;
      const horario = f.inicio && f.fin ? horarioTexto(f.inicio, f.fin) : '';
      if (f.id) ids.push(f.id);
      if (f.id) {
        const ex = existentes.find(r => r.id === f.id);
        const dif = retro ? diferencias(ex, f) : [];
        if (retro ? !dif.length : (!cambioClave(ex, f) && ex.obs === f.obs)) return;
        const valores = { Tipo_Servicio: f.tipo, Cliente: f.cliente, Empleado: f.empleado, Horario: horario,
                          Hora_Inicio: f.inicio, Hora_Fin: f.fin, Observaciones_Puntuales: f.obs,
                          Modificado_Por: admin, Fecha_Modificacion: ahora };
        if (retro) {
          Object.assign(valores, { Registro_Retroactivo: 'Sí', Motivo_Retroactivo: motivo });
          if (f.entrada !== ex.entrada) valores.Hora_Entrada_Real = f.entrada ? textoHoraReal(fecha, f.entrada) : '';
          if (f.salida !== ex.salida) valores.Hora_Salida_Real = f.salida ? textoHoraReal(fecha, f.salida) : '';
          if (f.entrada !== ex.entrada || f.salida !== ex.salida) valores.Origen_Registro = 'Manual';
          if (f.final !== ex.final) valores.Servicio_Finalizado = f.final ? 'Sí' : '';
          retros.push({ id: ex.id, tipo: 'Retroactivo (edición)', detalle: `Motivo: ${motivo}. ${dif.join(' | ')}` });
        } else if (ex.envio === 'Enviado') {
          if (cambioClave(ex, f)) {
            Object.assign(valores, { Estado_Confirmacion: 'Pendiente', Fecha_Hora_Confirmacion: '', Motivo_No_Puede: '' });
            // Fase manual (WhatsApp apagado): vuelve a Borrador para que se note que hay que avisar otra vez y volver a marcarlo
            if (!empresa.whatsappActivo) valores.Estado_Envio = 'Borrador';
            avisos.push({ id: ex.id,
              antes: { tipo: ex.tipo, cliente: ex.cliente, empleado: ex.empleado, horario: ex.horario || horarioTexto(ex.inicio, ex.fin) },
              despues: { tipo: f.tipo, cliente: f.cliente, empleado: f.empleado, horario } });
          } else {
            soloObs.push({ id: ex.id, obs: f.obs });
          }
        }
        Object.keys(valores).forEach(k => { if (col(k) > 0) cambios.push({ fila: ex._fila, columna: col(k), valor: valores[k] }); });
        modificados++;
      } else {
        const id = `PRG-${fecha.replace(/-/g, '')}-${String(++consecutivo).padStart(2, '0')}`;
        ids.push(id);
        const obj = { ID_Programacion: id, Fecha_Servicio: fecha, Tipo_Servicio: f.tipo, Cliente: f.cliente, Empleado: f.empleado,
                      Horario: horario, Hora_Inicio: f.inicio, Hora_Fin: f.fin, Observaciones_Puntuales: f.obs,
                      Estado_Envio: 'Borrador', Estado_Confirmacion: 'Pendiente', Creado_Por: admin, Fecha_Creacion: ahora };
        if (retro) {
          Object.assign(obj, { Estado_Envio: 'No aplica', Estado_Confirmacion: 'No aplica',
            Registro_Retroactivo: 'Sí', Motivo_Retroactivo: motivo, Origen_Registro: 'Manual',
            Hora_Entrada_Real: f.entrada ? textoHoraReal(fecha, f.entrada) : '',
            Hora_Salida_Real: f.salida ? textoHoraReal(fecha, f.salida) : '',
            Servicio_Finalizado: f.final ? 'Sí' : '' });
          retros.push({ id, tipo: 'Retroactivo (nuevo)', detalle: `Motivo: ${motivo}. ${f.cliente} / ${f.empleado} ${horario}${f.entrada ? ` · entrada ${f.entrada}` : ''}${f.salida ? ` · salida ${f.salida}` : ''}${f.final ? ' · finalizado' : ''}` });
        }
        nuevas.push(h.map(n => (obj[n] === undefined ? '' : obj[n])));
        creados++;
      }
    });

    await agregarFilas('PROGRAMACION_DIARIA', nuevas);
    await actualizarCeldas('PROGRAMACION_DIARIA', cambios);

    const resultadoAvisos = [];
    for (const a of avisos) {
      try {
        resultadoAvisos.push(...await notificarCambioPostEnvio({ id: a.id, fecha, por: admin, antes: a.antes, despues: a.despues, cancelado: false }));
      } catch (err) {
        console.error('Error avisando cambio:', err);
        resultadoAvisos.push({ empleado: a.antes.empleado, ok: false });
      }
    }
    for (const o of soloObs) {
      await registrarCambio({ id: o.id, fechaServicio: fecha, tipo: 'Observaciones', detalle: `Nuevo texto: ${o.obs || '(vacío)'}`, por: admin, notificado: '', aviso: 'No (solo observaciones)' });
    }
    for (const r of retros) {
      await registrarCambio({ id: r.id, fechaServicio: fecha, tipo: r.tipo, detalle: r.detalle, por: admin, notificado: '', aviso: 'No (fecha pasada)' });
    }
    return { ok: true, creados, modificados, avisos: resultadoAvisos, ids };
  };
  return soloValidar ? trabajo() : enSerie(trabajo);
}

// ---------- Cancelar (nunca se borra la fila) ----------
async function cancelarServicio({ id, motivo, admin }) {
  id = limpio(id); motivo = limpio(motivo);
  if (!id) return { ok: false, general: 'Falta el servicio.' };
  if (motivo.length < 3) return { ok: false, general: 'El motivo de la cancelación es obligatorio.' };
  return enSerie(async () => {
    const { datos, h } = await cargarSheet(true);
    const ix = n => h.indexOf(n);
    const g = (r, n) => limpio(r[ix(n)]);
    for (let i = 1; i < datos.length; i++) {
      const r = datos[i];
      if (g(r, 'ID_Programacion') !== id) continue;
      const fecha = normalizarFecha(r[ix('Fecha_Servicio')]);
      const pasada = fecha < hoyFlorida();
      if (g(r, 'Cancelado') === 'Sí') return { ok: false, general: 'Este servicio ya estaba cancelado.' };
      if (!pasada && g(r, 'Hora_Entrada_Real')) return { ok: false, general: 'El servicio ya inició: no se puede cancelar desde la agenda.' };
      
      // Cartera: si el cobro del día ya tiene pagos aplicados, no se cancela el último servicio del cliente
      if ((g(r, 'Tipo_Servicio') || 'Limpieza') !== 'Inspeccion') {
        const cli = g(r, 'Cliente');
        const quedanOtros = datos.some((x, j) => j > 0 && j !== i && g(x, 'Cliente') === cli && normalizarFecha(x[ix('Fecha_Servicio')]) === fecha
          && g(x, 'Cancelado') !== 'Sí' && (g(x, 'Tipo_Servicio') || 'Limpieza') !== 'Inspeccion');
        if (!quedanOtros) {
          const ap = await require('./pagos').aplicadoServicio(cli, fecha);
          if (ap > 0) return { ok: false, general: `Este servicio tiene $${ap.toFixed(2)} en pagos aplicados en Cartera. Anula primero el pago.` };
        }
      }

      const eraEnviado = !pasada && g(r, 'Estado_Envio') === 'Enviado';

      const v = { Cancelado: 'Sí', Motivo_Cancelacion: motivo, Modificado_Por: admin, Fecha_Modificacion: ahoraTexto() };
      await actualizarCeldas('PROGRAMACION_DIARIA', Object.keys(v).map(k => ({ fila: i + 1, columna: ix(k) + 1, valor: v[k] })));

      let avisos = [];
      if (eraEnviado) {
        try {
          avisos = await notificarCambioPostEnvio({ id, fecha, por: admin, cancelado: true, motivo,
            antes: { tipo: g(r, 'Tipo_Servicio') || 'Limpieza', cliente: g(r, 'Cliente'), empleado: g(r, 'Empleado'), horario: g(r, 'Horario') }, despues: {} });
        } catch (err) { console.error('Error avisando cancelación:', err); avisos = [{ empleado: g(r, 'Empleado'), ok: false }]; }
      } else {
        await registrarCambio({ id, fechaServicio: fecha, tipo: pasada ? 'Cancelación retroactiva' : 'Cancelación (borrador)', detalle: `${g(r, 'Cliente')}. Motivo: ${motivo}`, por: admin, notificado: '', aviso: pasada ? 'No (fecha pasada)' : 'No (no estaba enviado)' });
      }
      return { ok: true, avisos };
    }
    return { ok: false, general: 'Servicio no encontrado.' };
  });
}

// ---------- Ventana "Servicio": un servicio (cliente + tipo + fecha) con varios empleados ----------
// Cada empleado sigue siendo una fila de PROGRAMACION_DIARIA. Sin empleados, queda una sola fila "Por asignar".
const editableSinEnviar = (r, g) => g(r, 'Cancelado') !== 'Sí' && g(r, 'Estado_Envio') !== 'Enviado' && !g(r, 'Hora_Entrada_Real');

async function guardarServicio({ fechaOrig, fecha, tipo, cliente, obs, empleados, quitar, motivo, admin }) {
  fecha = limpio(fecha); fechaOrig = limpio(fechaOrig) || fecha;
  if (!fechaValida(fecha) || !fechaValida(fechaOrig)) return { ok: false, general: 'Fecha no válida.' };
  const hoy = hoyFlorida();
  const retro = fecha < hoy;
  empleados = Array.isArray(empleados) ? empleados.slice(0, 20) : [];
  quitar = (Array.isArray(quitar) ? quitar : []).map(limpio).filter(Boolean);
  const base = { tipo: limpio(tipo) || 'Limpieza', cliente: limpio(cliente), obs: limpio(obs) };
  if (!base.cliente) return { ok: false, general: 'Escoge el cliente.' };

  const filas = empleados.map(e => ({ ...base, id: limpio(e.id), empleado: limpio(e.empleado), inicio: limpio(e.inicio), fin: limpio(e.fin),
    entrada: limpio(e.entrada), salida: limpio(e.salida), final: !!e.final }));
  let sintetica = false;
  if (!filas.length) {
    if (retro) return { ok: false, general: 'En fechas pasadas agrega al menos un empleado.' };
    // Sin empleados: una sola fila "Por asignar" (se reutiliza una de las quitadas, si la hay)
    filas.push({ ...base, id: quitar.shift() || '', empleado: '', inicio: '', fin: '' });
    sintetica = true;
  }
  const conId = filas.filter(f => f.id).map(f => f.id);
  const mover = fecha !== fechaOrig && conId.length > 0;
  const traducir = r => (r && r.errores && sintetica ? { ...r, general: r.general || [].concat(...r.errores).join(' · ') || undefined, errores: [] } : r);

  if (mover) {
    if (fechaOrig < hoy || retro) return { ok: false, general: 'Solo se puede cambiar la fecha entre hoy y fechas futuras.' };
    const { datos, h } = await cargarSheet(true);
    const g = (r, n) => limpio(r[h.indexOf(n)]);
    const malos = datos.slice(1).filter(r => conId.includes(g(r, 'ID_Programacion')) && !editableSinEnviar(r, g));
    if (malos.length) return { ok: false, general: 'Este servicio ya se marcó como enviado o ya inició: no se le puede cambiar la fecha. Cancélalo y crea uno nuevo.' };
    // Validar en la fecha nueva como si fueran servicios nuevos
    const v = await procesarGuardado({ fecha, filas: filas.map(f => ({ ...f, id: '' })), admin, soloValidar: true });
    if (!v.ok) return traducir(v);
  } else {
    const v = await procesarGuardado({ fecha, filas, admin, soloValidar: true, motivo });
    if (!v.ok) return traducir(v);
  }

  // Empleados quitados del servicio: si nunca se enviaron se borran; si ya se enviaron se cancelan con motivo
  for (const id of quitar) {
    const r = await eliminarServicio({ ids: [id], admin, motivo: 'Quitado del servicio al editar' });
    if (!r.ok) {
      const c = await cancelarServicio({ id, motivo: 'Empleado quitado del servicio al editar', admin });
      if (!c.ok) return { ok: false, general: `No se pudo quitar ${id}: ${c.general || r.general}` };
    }
  }

  if (mover) {
    await enSerie(async () => {
      const { datos, h } = await cargarSheet(true);
      const iId = h.indexOf('ID_Programacion'), iF = h.indexOf('Fecha_Servicio');
      const cambios = [];
      for (let i = 1; i < datos.length; i++) if (conId.includes(limpio(datos[i][iId]))) cambios.push({ fila: i + 1, columna: iF + 1, valor: fecha });
      await actualizarCeldas('PROGRAMACION_DIARIA', cambios);
    });
    for (const id of conId) await registrarCambio({ id, fechaServicio: fecha, tipo: 'Cambio de fecha', detalle: `${fechaOrig} → ${fecha}`, por: admin, notificado: '', aviso: 'No (no estaba enviado)' });
  }

  const r = traducir(await procesarGuardado({ fecha, filas, admin, soloValidar: false, motivo }));
  return r;
}

// ---------- Marcar / desmarcar como enviado (acción de la fila; el aviso al equipo se hace a mano con "Copiar mensaje") ----------
// Marcar: solo filas en Borrador (con empleado y horario, sin enviar, sin iniciar, no retroactivas).
// Desmarcar: filas Enviado que el empleado aún no confirmó ni empezó; vuelven a Borrador.
async function marcarEnviado({ ids, desmarcar, admin }) {
  ids = (Array.isArray(ids) ? ids : [ids]).map(limpio).filter(Boolean);
  if (!ids.length) return { ok: false, general: 'Falta el servicio.' };
  return enSerie(async () => {
    const { datos, h } = await cargarSheet(true);
    const g = (x, n) => limpio(x[h.indexOf(n)]);
    const col = n => h.indexOf(n) + 1;
    const cambios = [], hechos = [];
    for (let i = 1; i < datos.length; i++) {
      const x = datos[i];
      if (!ids.includes(g(x, 'ID_Programacion')) || g(x, 'Cancelado') === 'Sí' || g(x, 'Hora_Entrada_Real')) continue;
      if (desmarcar) {
        if (g(x, 'Estado_Envio') !== 'Enviado' || ['Confirmado', 'No puede'].includes(g(x, 'Estado_Confirmacion'))) continue;
        cambios.push({ fila: i + 1, columna: col('Estado_Envio'), valor: 'Borrador' }, { fila: i + 1, columna: col('Estado_Confirmacion'), valor: 'Pendiente' });
      } else {
        if (['Enviado', 'No aplica'].includes(g(x, 'Estado_Envio'))) continue;
        if (!g(x, 'Empleado') || (!(g(x, 'Hora_Inicio') && g(x, 'Hora_Fin')) && !g(x, 'Horario'))) continue; // Por asignar
        cambios.push({ fila: i + 1, columna: col('Estado_Envio'), valor: 'Enviado' });
      }
      cambios.push({ fila: i + 1, columna: col('Modificado_Por'), valor: admin }, { fila: i + 1, columna: col('Fecha_Modificacion'), valor: ahoraTexto() });
      hechos.push({ id: g(x, 'ID_Programacion'), fecha: normalizarFecha(x[h.indexOf('Fecha_Servicio')]), emp: g(x, 'Empleado') });
    }
    if (!hechos.length) return { ok: false, general: desmarcar ? 'No hay nada para desmarcar: ya confirmó, ya inició o no estaba marcado.' : 'No hay nada para marcar: falta empleado u horario, o ya estaba enviado.' };
    await actualizarCeldas('PROGRAMACION_DIARIA', cambios);
    for (const x of hechos) await registrarCambio({ id: x.id, fechaServicio: x.fecha, tipo: desmarcar ? 'Desmarcado como enviado' : 'Marcado como enviado', detalle: x.emp, por: admin, notificado: '', aviso: 'Manual (Copiar mensaje)' });
    return { ok: true, n: hechos.length };
  });
}

// ---------- Eliminar: borra la fila de verdad. Solo servicios "Por asignar" o "Borrador" de hoy en adelante ----------
async function eliminarServicio({ ids, admin, motivo }) {
  ids = (Array.isArray(ids) ? ids : [ids]).map(limpio).filter(Boolean);
  if (!ids.length) return { ok: false, general: 'Falta el servicio.' };
  return enSerie(async () => {
    const { datos, h } = await cargarSheet(true);
    const g = (r, n) => limpio(r[h.indexOf(n)]);
    const hoy = hoyFlorida();
    const filas = [], info = [];
    for (const id of ids) {
      const i = datos.findIndex((r, j) => j > 0 && g(r, 'ID_Programacion') === id);
      if (i < 0) return { ok: false, general: `Servicio ${id} no encontrado.` };
      const r = datos[i];
      const fecha = normalizarFecha(r[h.indexOf('Fecha_Servicio')]);
      const porAsignar = !g(r, 'Empleado') || (!(g(r, 'Hora_Inicio') && g(r, 'Hora_Fin')) && !g(r, 'Horario'));
      if (!editableSinEnviar(r, g) || g(r, 'Estado_Confirmacion') === 'Confirmado' || (fecha < hoy && !porAsignar)) {
        return { ok: false, general: `El servicio ${id} ya se envió, inició, se canceló o es de una fecha pasada: no se puede eliminar, solo cancelar.` };
      }
      filas.push(i + 1);
      info.push({ id, fecha, detalle: `${g(r, 'Cliente')} / ${g(r, 'Empleado') || 'sin empleado'} ${g(r, 'Horario')}`.trim() });
    }
    await eliminarFilas('PROGRAMACION_DIARIA', filas);
    for (const x of info) await registrarCambio({ id: x.id, fechaServicio: x.fecha, tipo: 'Eliminado', detalle: `${x.detalle}${motivo ? '. ' + motivo : ''}`, por: admin, notificado: '', aviso: 'No (no estaba enviado)' });
    return { ok: true, eliminados: info.length };
  });
}

// ---------- HTML del editor ----------
const js = o => JSON.stringify(o).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const CSS_EDITOR = `
.srv-barra{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:14px;} .nota-srv{font-size:13px;color:#555;}
dialog.srvdlg{width:min(760px,96vw);max-height:92vh;overflow:auto;}
.srv-g{display:grid;grid-template-columns:1fr 1fr;gap:10px;} .srv-nc{font-size:12.5px;margin:-4px 0 8px;}
.srv-h{margin:12px 0 4px;font-size:14px;} .srv-h small{font-weight:normal;color:#777;}
.srv-emps{background:transparent;} .srv-emps th,.srv-emps td{padding:4px 6px;border-bottom:none;font-size:13px;background:transparent;}
.srv-emps select,.srv-emps input[type=time]{width:100%;padding:6px;border:1px solid #ccc;border-radius:6px;font-size:14px;}
.srv-val td{color:#b91c1c;font-size:12px;padding-top:0;}
#srvpanel{display:grid;grid-template-columns:1fr 1fr;gap:4px 16px;padding:12px;margin:0 0 4px;}
#srvpanel .par{margin:0;} #srvpanel .par:nth-child(3){grid-column:1/-1;}
.srvdlg #srvmas{margin:4px 0 8px 6px;}
.srvdlg .tc-acc{position:sticky;bottom:-22px;background:#fff;margin:16px -24px -22px;padding:12px 24px;border-top:1px solid var(--line);}
.est[class*="Por"]{background:#fde68a;color:#92400e;}
.editor{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:14px;margin-bottom:14px;}
.editor h3{margin:0 0 10px;font-size:16px;} .editor td{padding:6px;vertical-align:top;border-bottom:none;}
.editor select,.editor input[type=text],.editor input[type=time]{padding:6px;border:1px solid #ccc;border-radius:6px;font-size:14px;}
.editor .val{font-size:12px;color:#b91c1c;max-width:280px;} .editor .acc{margin-top:10px;display:flex;gap:10px;align-items:center;}
.guardar{background:#2e7d32;color:#fff;border-color:#2e7d32;} .mal{color:#b91c1c;font-size:13px;} .bien{color:#15803d;font-size:13px;}
.retro{background:#fee2e2;border:1px solid #fca5a5;color:#991b1b;border-radius:6px;padding:8px 12px;font-size:14px;margin-bottom:10px;}
.nota{font-size:12px;color:#92400e;}`;

// Se puede eliminar (borrar la fila) solo lo que nunca salió: "Por asignar" siempre; "Borrador" de hoy en adelante
function puedeEliminar(r, hoy) {
  if (r._estado === 'Por asignar') return r.Estado_Envio !== 'Enviado';
  return r._estado === 'Borrador' && r._fecha >= hoy && r.Estado_Envio !== 'Enviado' && r.Estado_Confirmacion !== 'Confirmado';
}

const puedeMarcar = r => r._estado === 'Borrador' && r.Estado_Envio !== 'No aplica';
const puedeDesmarcar = r => r._estado === 'Enviado';

// Botón "+ Agregar servicio" y la ventana para crear / editar un servicio (cliente + tipo) con varios empleados
function modalHtml(fecha, m, delDia, abrirNuevo) {
  const hoy = hoyFlorida();
  const retro = fecha < hoy;
  const rows = delDia.filter(r => r._estado !== 'Cancelado').map(r => ({
    id: r.ID_Programacion, tipo: r.Tipo_Servicio || 'Limpieza', cliente: r.Cliente, empleado: limpio(r.Empleado),
    inicio: normalizarHora(r.Hora_Inicio), fin: normalizarHora(r.Hora_Fin), obs: r.Observaciones_Puntuales || '',
    env: !retro && r.Estado_Envio === 'Enviado', editable: retro || !r.Hora_Entrada_Real, estado: r._estado,
    entrada: aHora24(r.Hora_Entrada_Real), salida: aHora24(r.Hora_Salida_Real), final: r.Servicio_Finalizado === 'Sí',
    dir: r.Direccion || '', maps: r.Google_Maps_Link || '', desc: r.Descripcion_Servicio || '', ins: r.Instrucciones || '', elim: puedeEliminar(r, hoy), marc: puedeMarcar(r), desm: puedeDesmarcar(r),
  }));
  const nuevoCliente = '/directorio/clientes?nuevo=1&volver=' + encodeURIComponent('/agenda?fecha=' + fecha + '&abrir=nuevo');
  const ex = t => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<dialog id="srvdlg" class="srvdlg">
  <h3 id="srvtit">Nuevo servicio</h3>
  ${retro ? '<div class="retro"><b>Registro retroactivo.</b> Fecha pasada: exige motivo y queda marcado. Las horas escritas aquí quedan como Manual.</div><label>Motivo (obligatorio)<input type="text" id="srvmotivo" maxlength="300"></label>' : ''}
  <div class="srv-g">
    <label>Fecha<input type="date" id="srvfecha"></label>
    <label>Tipo<select id="srvtipo"><option value="Limpieza">Limpieza</option><option value="Inspeccion">Inspeccion</option></select></label>
  </div>
  <label>Cliente<select id="srvcli"></select></label>
  <div class="srv-nc">¿No está en la lista? <a href="${ex(nuevoCliente)}">Crear cliente nuevo →</a></div>
  <div class="bloque" id="srvpanel"></div>
  <h4 class="srv-h">Empleados <small>· opcional, sin empleado u horario queda Por asignar</small></h4>
  <table class="srv-emps"><thead><tr><th>Empleado</th><th>Inicio</th><th>Fin</th>${retro ? '<th>Entrada real</th><th>Salida real</th><th>Fin.</th>' : ''}<th></th></tr></thead><tbody id="srvemps"></tbody></table>
  <button type="button" class="btn mini" id="srvmas">+ Empleado</button>
  <div id="srvbloq" class="nota-srv"></div>
  <label>Observaciones del día<textarea id="srvobs" rows="2" maxlength="500"></textarea></label>
  <p class="tc-err" id="srverr"></p>
  <div class="tc-acc"><button type="button" class="btn" id="srvcerrar">Cerrar</button>
    <button type="button" class="btn guardar" id="srvguardar">${retro ? 'Guardar registro retroactivo' : 'Guardar'}</button></div>
</dialog>
<script>
(function(){
  var FECHA=${js(fecha)}, RETRO=${retro}, M=${js(m)}, ROWS=${js(rows)}, WA=${!!empresa.whatsappActivo};
  function $(i){return document.getElementById(i);}
  function el(tag,props){var e=document.createElement(tag);for(var k in props)e[k]=props[k];return e;}
  var dlg=$('srvdlg'), body=$('srvemps'), err=$('srverr'), panel=$('srvpanel'), quitados=[], vacia='', lineas=[];
  function opciones(sel,lista,valor,vacio,etq){
    sel.textContent=''; sel.appendChild(el('option',{value:'',textContent:vacio}));
    var hallado=false;
    lista.forEach(function(v){if(v.n===valor)hallado=true;sel.appendChild(el('option',{value:v.n,textContent:etq?etq(v):v.n}));});
    if(valor&&!hallado)sel.appendChild(el('option',{value:valor,textContent:valor+' (no activo)'}));
    sel.value=valor||'';
  }
  function linea(d){
    d=d||{};
    var tr=el('tr'); tr.dataset.id=d.id||'';
    function td(h){var c=el('td');c.appendChild(h);tr.appendChild(c);return c;}
    var s=el('select',{className:'e'}); opciones(s,M.empleados,d.empleado,'Sin asignar',function(v){return v.n+(v.wa||!WA?'':' ⚠ sin WhatsApp');}); td(s);
    td(el('input',{type:'time',className:'i',value:d.inicio||''}));
    td(el('input',{type:'time',className:'f',value:d.fin||''}));
    if(RETRO){td(el('input',{type:'time',className:'en',value:d.entrada||''}));td(el('input',{type:'time',className:'sa',value:d.salida||''}));td(el('input',{type:'checkbox',className:'fz',checked:!!d.final}));}
    var x=el('button',{type:'button',className:'btn mini',textContent:'✕',title:'Quitar este empleado del servicio'});
    x.onclick=function(){if(tr.dataset.id)quitados.push(tr.dataset.id);tr.remove();if(tr.nextSibling&&tr.nextSibling.className==='srv-val')tr.nextSibling.remove();};
    td(x);
    body.appendChild(tr); return tr;
  }
  function mostrarCliente(){
    var n=$('srvcli').value, c=M.clientes.filter(function(x){return x.n===n;})[0];
    panel.textContent='';
    if(!c){panel.textContent='Selecciona un cliente para ver su dirección, instrucciones y checklist.';return;}
    [['Dirección',c.dir],['Descripción',c.desc],['Instrucciones',c.ins],['Checklist',c.chk.join(', ')],['Coordenadas',c.coord?'Sí':'Faltan en SITIOS']].forEach(function(p){
      var d=el('div',{className:'par'}); d.appendChild(el('span',{textContent:p[0]})); d.appendChild(el('b',{textContent:p[1]||'—'})); panel.appendChild(d);
    });
  }
  $('srvcli').onchange=mostrarCliente;
  function grupo(id){
    var r=ROWS.filter(function(x){return x.id===id;})[0]; if(!r)return [];
    return ROWS.filter(function(x){return x.cliente===r.cliente&&x.tipo===r.tipo;});
  }
  function abrir(id){
    quitados=[]; vacia=''; body.textContent=''; err.textContent=''; $('srvbloq').textContent='';
    var g=id?grupo(id):[], ed=g.filter(function(x){return x.editable;}), bloq=g.filter(function(x){return !x.editable;});
    var p=ed[0]||g[0]||{};
    $('srvtit').textContent=id?'Editar servicio — '+p.cliente:'Nuevo servicio';
    $('srvfecha').value=FECHA;
    $('srvfecha').disabled=RETRO||bloq.length>0||ed.some(function(x){return x.env;});
    $('srvtipo').value=p.tipo||'Limpieza';
    opciones($('srvcli'),M.clientes,p.cliente||'','Cliente…',function(v){return v.n+(v.coord?'':' ⚠ sin coordenadas');});
    $('srvobs').value=(ed.filter(function(x){return x.obs;})[0]||{}).obs||'';
    ed.forEach(function(x){ if(!x.empleado&&!x.inicio&&!x.fin)vacia=x.id; else linea(x); });
    if(!id)linea();
    if(bloq.length)$('srvbloq').textContent='Ya iniciados (no se editan aquí): '+bloq.map(function(x){return x.empleado+' '+x.inicio+'–'+x.fin;}).join(', ');
    if(ed.some(function(x){return x.env;}))$('srvbloq').textContent+=($('srvbloq').textContent?' · ':'')+'Hay empleados ya marcados como enviados: si cambias su horario o cliente, avísales.';
    mostrarCliente(); dlg.showModal();
  }
  document.addEventListener('click',function(e){if(e.target&&e.target.id==='srvnuevo')abrir('');}); // el botón está en la fila de filtros
  $('srvmas').onclick=function(){linea();};
  $('srvcerrar').onclick=function(){dlg.close();};
  function leer(){
    lineas=Array.prototype.filter.call(body.querySelectorAll('tr:not(.srv-val)'),function(tr){
      var q=function(c){return tr.querySelector('.'+c).value;};
      return tr.dataset.id||q('e')||q('i')||q('f');
    });
    var emps=lineas.map(function(tr){
      var q=function(c){return tr.querySelector('.'+c).value;};
      var o={id:tr.dataset.id,empleado:q('e'),inicio:q('i'),fin:q('f')};
      if(RETRO){o.entrada=q('en');o.salida=q('sa');o.final=tr.querySelector('.fz').checked;}
      return o;
    });
    var quitar=quitados.slice();
    if(vacia){ var libre=emps.filter(function(e){return !e.id;})[0]; if(libre)libre.id=vacia; else quitar.push(vacia); }
    return {fechaOrig:FECHA,fecha:$('srvfecha').value,tipo:$('srvtipo').value,cliente:$('srvcli').value,obs:$('srvobs').value,
      empleados:emps,quitar:quitar,motivo:RETRO?$('srvmotivo').value.trim():''};
  }
  function pintar(errores){
    Array.prototype.forEach.call(body.querySelectorAll('tr.srv-val'),function(t){t.remove();});
    (errores||[]).forEach(function(e,i){
      if(!e||!e.length||!lineas[i])return;
      var t=el('tr',{className:'srv-val'}); t.appendChild(el('td',{colSpan:9,textContent:e.join(' · ')}));
      lineas[i].parentNode.insertBefore(t,lineas[i].nextSibling);
    });
  }
  function guardar(b){
    var d=leer(); err.textContent='';
    if(!d.cliente){err.textContent='Escoge el cliente.';return;}
    if(!d.fecha){err.textContent='La fecha es obligatoria.';return;}
    if(RETRO&&d.motivo.length<3){err.textContent='Escribe el motivo del registro retroactivo.';return;}
    b.disabled=true;
    TC.post('/agenda/servicio',d).then(function(r){
      b.disabled=false; if(!r)return;
      if(!r.ok){pintar(r.errores);err.textContent=r.general||'No se guardó: revisa los empleados marcados.';return;}
      dlg.close();
      TC.toast('Servicio guardado.'); setTimeout(function(){location.href='/agenda?fecha='+encodeURIComponent(d.fecha);},900);
    }).catch(function(){b.disabled=false;err.textContent='Error de conexión.';});
  }
  $('srvguardar').onclick=function(){guardar(this);};

  window.tcEditar=function(id){abrir(id);};
  window.tcEliminar=function(id){
    var g=grupo(id); if(!g.length)return;
    var txt='Esto ELIMINA definitivamente el registro del servicio de '+g[0].cliente+' ('+FECHA+')'
      +' con '+g.length+' fila(s): '+g.map(function(x){return x.empleado||'sin asignar';}).join(', ')+'.'
      +' No queda en el historial y no se puede deshacer. Si el servicio no se hará por algún motivo, usa Cancelar.';
    TC.confirmar(txt,{titulo:'¿Eliminar el servicio?',si:'Eliminar'}).then(function(ok){
      if(!ok)return;
      TC.post('/agenda/eliminar',{ids:g.map(function(x){return x.id;})}).then(function(r){
        if(!r)return; if(!r.ok){TC.alerta(r.general||'No se pudo eliminar.');return;}
        TC.toast('Servicio eliminado.'); setTimeout(function(){location.reload();},700);
      }).catch(function(){TC.alerta('Error de conexión.');});
    });
  };
  window.tcCopiar=function(id){
    var g=grupo(id); if(!g.length)return;
    var r=g[0], c=M.clientes.filter(function(x){return x.n===r.cliente;})[0]||{dir:r.dir,maps:r.maps,desc:r.desc,ins:r.ins,chk:[]};
    var NL=String.fromCharCode(10), dias=['domingo','lunes','martes','miércoles','jueves','viernes','sábado'];
    var f=new Date(FECHA+'T12:00:00'), l=[];
    l.push('*Servicio de '+(r.tipo==='Inspeccion'?'inspección':'limpieza')+'* — '+dias[f.getDay()]+' '+FECHA);
    l.push('Cliente: '+r.cliente);
    if(c.dir||r.dir)l.push('Dirección: '+(c.dir||r.dir));
    if(c.maps||r.maps)l.push('Mapa: '+(c.maps||r.maps));
    l.push('Equipo:');
    g.forEach(function(x){l.push('• '+(x.empleado||'(sin asignar)')+': '+(x.inicio&&x.fin?x.inicio+' – '+x.fin:'horario por definir'));});
    if(c.desc||r.desc)l.push('Descripción: '+(c.desc||r.desc));
    if(c.ins||r.ins)l.push('Instrucciones: '+(c.ins||r.ins));
    if(c.chk&&c.chk.length)l.push('Checklist: '+c.chk.join(', '));
    var obs=g.filter(function(x){return x.obs;}).map(function(x){return x.obs;});
    if(obs.length)l.push('Observaciones: '+obs.filter(function(o,i){return obs.indexOf(o)===i;}).join(' / '));
    var texto=l.join(NL);
    function viejo(){var t=el('textarea',{value:texto});t.style.position='fixed';t.style.opacity='0';document.body.appendChild(t);t.select();var ok=false;try{ok=document.execCommand('copy');}catch(e){}t.remove();return ok;}
    var marc=g.filter(function(x){return x.marc;});
    var hecho=function(){
      if(!marc.length){TC.toast('Mensaje copiado. Pégalo en WhatsApp.');return;}
      TC.confirmar('Mensaje copiado. Pégalo en WhatsApp.'+NL+NL+'¿Ya se lo enviaste al '+(marc.length>1?'equipo':'empleado')+' ('+marc.map(function(x){return x.empleado;}).join(', ')+')? Si dices que sí, queda marcado como enviado.',{titulo:'¿Marcar como enviado?',si:'Sí, marcar como enviado'}).then(function(ok){if(ok)marcar(marc,false);});
    };
    if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(texto).then(hecho,function(){if(viejo())hecho();else TC.alerta(texto,{titulo:'Copia este mensaje'});});
    else if(viejo())hecho(); else TC.alerta(texto,{titulo:'Copia este mensaje'});
  };
  function marcar(lista,desm){
    TC.post('/agenda/marcar',{ids:lista.map(function(x){return x.id;}),desmarcar:desm}).then(function(r){
      if(!r)return; if(!r.ok){TC.alerta(r.general||'No se pudo.');return;}
      TC.toast(desm?'Desmarcado: vuelve a Borrador.':'Marcado como enviado.'); setTimeout(function(){location.reload();},700);
    }).catch(function(){TC.alerta('Error de conexión.');});
  }
  window.tcMarcar=function(id){var l=grupo(id).filter(function(x){return x.marc;}); if(l.length)marcar(l,false);};
  window.tcDesmarcar=function(id){
    var l=grupo(id).filter(function(x){return x.desm;}); if(!l.length)return;
    TC.confirmar('Vuelve a Borrador: '+l.map(function(x){return x.empleado;}).join(', ')+'. Úsalo si se marcó por error.',{titulo:'¿Desmarcar como enviado?',si:'Desmarcar'}).then(function(ok){if(ok)marcar(l,true);});
  };
  // Cancelar el servicio completo: se cancela cada empleado que aún no inició (queda con el mismo motivo)
  window.tcCancelar=function(id){
    var g=grupo(id).filter(function(x){return x.editable;}); if(!g.length)return;
    var otros=grupo(id).length-g.length;
    TC.pedir({titulo:'Cancelar servicio',texto:'Se cancela el servicio de '+g[0].cliente+' para: '+g.map(function(x){return x.empleado||'sin asignar';}).join(', ')+'.'+(otros?' Los que ya iniciaron no se cancelan.':'')+' Queda registrado como Cancelado con su motivo; no se borra.',etiqueta:'Motivo de la cancelación (obligatorio)',min:3,si:'Cancelar servicio'}).then(function(motivo){
      if(motivo===null)return;
      var fallos=[];
      g.reduce(function(p,x){return p.then(function(){return TC.post('/agenda/cancelar',{id:x.id,motivo:motivo}).then(function(r){if(r&&!r.ok)fallos.push((x.empleado||x.id)+': '+(r.general||'no se pudo'));});});},Promise.resolve())
      .then(function(){
        if(fallos.length){TC.alerta('Algunos no se cancelaron:'+String.fromCharCode(10)+fallos.join(String.fromCharCode(10))).then(function(){location.reload();});return;}
        TC.toast('Servicio cancelado.');setTimeout(function(){location.reload();},700);
      }).catch(function(){TC.alerta('Error de conexión.');});
    });
  };
  ${abrirNuevo ? "abrir('');" : ''}
})();
</script>`;
}

// Guarda lo que haya en la grilla (si hay algo) y luego envía todos los Borrador de la fecha
async function guardarYEnviar({ fecha, filas, admin }) {
  if (!fechaValida(fecha)) return { ok: false, general: 'Fecha no válida.' };
  if (fecha < hoyFlorida()) return { ok: false, general: 'Fecha pasada: solo lectura.' };
  const hayDatos = (filas || []).some(f => f && (limpio(f.id) || limpio(f.cliente) || limpio(f.empleado) || limpio(f.inicio) || limpio(f.fin) || limpio(f.obs)));
  let avisos = [];
  if (hayDatos) {
    const g = await procesarGuardado({ fecha, filas, admin, soloValidar: false });
    if (!g.ok) return g;
    avisos = g.avisos || [];
  }
  const r = await enSerie(() => enviarProgramacionFecha(fecha, admin));
  return { ok: true, enviados: r.enviados, sinNumero: r.sinNumero, fallidos: r.fallidos, avisos };
}

module.exports = { maestros, procesarGuardado, cancelarServicio, guardarYEnviar, guardarServicio, eliminarServicio, marcarEnviado, puedeEliminar, puedeMarcar, puedeDesmarcar, modalHtml, CSS_EDITOR };