// ============================================================
// EduGes - Módulo Turnos y Agenda (templates/turnos.html)
// Agenda de un día (con las acciones de cada turno) o de una semana (de lunes a domingo,
// cada turno abre su día), con nuevo turno, reprogramar, cancelar y estados (componentes/turnos.js).
//
// Endpoint: GET /api/turnos/ → todos los turnos que el usuario puede ver (un profesional,
// los suyos; los administradores, los de todos). Viene todo junto: el filtro por día,
// semana y profesional se hace en el navegador.
//
// Lo elegido se guarda en la URL: /turnos/?vista=semana&fecha=2026-10-14&profesional=3&cancelados=no
// ============================================================

import { enteroDeUrl, guardarEnUrl, leerUrl } from '../componentes/listado.js';
import {
    actualizarConLaHora,
    claseTurno,
    conMayuscula,
    diaEnTexto,
    esTurnoCancelable,
    estaCancelado,
    fechaMaximaTurno,
    hoyAgendamiento,
    formatearHora,
    listaTurnos,
    nombrePaciente,
    nombreProfesional,
    obtenerTurnos,
    prepararTurnos,
    proximaDeHoy,
} from '../componentes/turnos.js';
import { PERMISO } from '../constantes.js';
import { profesionales, turnos } from '../endpoints.js';
import { aFecha, hoyISO, sumarDias, sumarMeses } from '../fechas.js';
import { esProfesional, obtenerUsuario, tienePermiso } from '../layout.js';
import {
    bloqueCargando,
    bloqueVacio,
    botonCargando,
    confirmar,
    formatearFecha,
    html,
    icono,
    mostrarError,
    nombreCompleto,
    notificar,
    notificarError,
    renderizar,
} from '../ui.js';

const $ = (id) => document.getElementById(id);

const VISTAS = ['dia', 'semana', 'mes'];
const esFechaISO = (valor) => /^\d{4}-\d{2}-\d{2}$/.test(valor ?? '') && !Number.isNaN(aFecha(valor).getTime());

const estado = {
    usuario: null,
    filtros: leerFiltrosDeUrl(),
    acciones: null,
    pedido: 0,          // si se cambia de período rápido, solo se muestra la última respuesta
    modoSeleccion: false,
    seleccionados: new Map(), // id_turno -> objeto turno
    ultimosTurnos: [],
    contextoMes: null,
};

// ------------------------------------------------------------
// Estado en la URL
// ------------------------------------------------------------
function leerFiltrosDeUrl() {
    const parametros = leerUrl();
    const vista = parametros.get('vista');
    const fecha = parametros.get('fecha');
    return {
        vista: VISTAS.includes(vista) ? vista : 'dia',
        fecha: esFechaISO(fecha) ? fecha : hoyISO(),
        profesional: enteroDeUrl(parametros.get('profesional')),
        ocultarCancelados: parametros.get('cancelados') === 'no',
    };
}

function guardarEstadoEnUrl() {
    const f = estado.filtros;
    guardarEnUrl({
        vista: f.vista !== 'dia' ? f.vista : null,
        fecha: f.fecha !== hoyISO() ? f.fecha : null,
        profesional: f.profesional,
        cancelados: f.ocultarCancelados ? 'no' : null,
    });
}

// ------------------------------------------------------------
// Período: un día o la semana (lunes a domingo) que contiene a la fecha
// ------------------------------------------------------------
function lunesDe(fecha) {
    const diaSemana = (aFecha(fecha).getDay() + 6) % 7;   // lunes = 0
    return sumarDias(fecha, -diaSemana);
}

function diasDelPeriodo() {
    const { vista, fecha } = estado.filtros;
    if (vista === 'dia') {
        return [fecha];
    }
    if (vista === 'semana') {
        const lunes = lunesDe(fecha);
        return Array.from({ length: 7 }, (_, i) => sumarDias(lunes, i));
    }
    // vista === 'mes'
    const [anio, mes] = fecha.split('-').map(Number);
    const primerDia = `${fecha.slice(0, 7)}-01`;
    const ultimoDiaNum = new Date(anio, mes, 0).getDate();
    const ultimoDia = `${fecha.slice(0, 7)}-${String(ultimoDiaNum).padStart(2, '0')}`;
    const primerLunes = lunesDe(primerDia);
    const dias = [];
    let actual = primerLunes;
    while (actual <= ultimoDia || dias.length % 7 !== 0) {
        dias.push(actual);
        actual = sumarDias(actual, 1);
        if (dias.length >= 42) break;
    }
    return dias;
}

const FORMATO_DIA_MES = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'long' });
const FORMATO_MES_ANIO = new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric' });

// "Hoy, miércoles 14 de octubre" / "Semana del 12 al 18 de octubre" / "Noviembre de 2026"
function textoPeriodo(dias) {
    if (estado.filtros.vista === 'mes') {
        return conMayuscula(FORMATO_MES_ANIO.format(aFecha(estado.filtros.fecha)));
    }
    if (dias.length === 1) {
        const dia = diaEnTexto(dias[0]);
        if (dias[0] === hoyISO()) {
            return `Hoy, ${dia}`;
        }
        if (dias[0] === sumarDias(hoyISO(), 1)) {
            return `Mañana, ${dia}`;
        }
        return conMayuscula(dia);
    }
    const [inicio, fin] = [aFecha(dias[0]), aFecha(dias[6])];
    const desde = inicio.getMonth() === fin.getMonth() ? String(inicio.getDate()) : FORMATO_DIA_MES.format(inicio);
    return `Semana del ${desde} al ${FORMATO_DIA_MES.format(fin)}`;
}

// ------------------------------------------------------------
// Presentación
// ------------------------------------------------------------
const deTodos = () => !esProfesional(estado.usuario);

const cantidadTurnos = (n) => (n === 1 ? '1 turno' : `${n} turnos`);

function botonAgendar(fecha, { enlace = false } = {}) {
    const puedeCrear = esProfesional(estado.usuario) || estado.usuario?.rol?.nombre === 'SuperAdministrador';
    const sePuede = puedeCrear && fecha >= hoyAgendamiento() && fecha <= fechaMaximaTurno() && tienePermiso(estado.usuario, PERMISO.TURNOS_EDITAR);
    if (!sePuede) {
        return null;
    }
    return html`<button type="button" class="eg-btn ${enlace ? 'eg-btn--link' : ''}"
            data-accion="agendar" data-fecha="${fecha}" aria-label="Agendar un turno el ${diaEnTexto(fecha)}">
        ${icono('add_circle')}Agendar${enlace ? '' : ' un turno'}</button>`;
}

const conProfesional = () => deTodos() && !estado.filtros.profesional;

function mensajeVacio(fecha) {
    const pasado = fecha < hoyISO();
    if (deTodos()) {
        return pasado ? 'No hubo turnos ese día.' : 'No hay turnos ese día.';
    }
    return pasado ? 'No tuviste turnos ese día.' : 'No tenés turnos ese día.';
}

function vistaDia(fecha, lista, proxima) {
    if (lista.length === 0) {
        return bloqueVacio(mensajeVacio(fecha), 'event_busy', botonAgendar(fecha));
    }
    return html`<div class="eg-card__body">${listaTurnos(lista, {
        proxima,
        conProfesional: conProfesional(),
        seleccionable: estado.modoSeleccion,
        seleccionados: estado.seleccionados,
        usuario: estado.usuario,
    })}</div>`;
}

function vistaPeriodoSeleccion(dias, lista, proxima) {
    if (lista.length === 0) {
        const msg = estado.filtros.vista === 'mes'
            ? 'No hay turnos en este mes con los filtros actuales.'
            : 'No hay turnos en esta semana con los filtros actuales.';
        return bloqueVacio(msg, 'event_busy');
    }
    const grupos = dias
        .map((fecha) => ({ fecha, turnos: lista.filter((t) => t.fecha === fecha) }))
        .filter((g) => g.turnos.length > 0);
    return html`
        <div class="eg-card__body eg-seleccion-grupos">
            ${grupos.map(({ fecha, turnos: delDia }) => html`
                <section class="eg-seleccion-dia" aria-label="${conMayuscula(diaEnTexto(fecha))}">
                    <h3 class="eg-seleccion-dia__titulo">${conMayuscula(diaEnTexto(fecha))}</h3>
                    ${listaTurnos(delDia, {
                        proxima,
                        conProfesional: conProfesional(),
                        seleccionable: true,
                        seleccionados: estado.seleccionados,
                        usuario: estado.usuario,
                    })}
                </section>`)}
        </div>`;
}

const FORMATO_DIA_SEMANA = new Intl.DateTimeFormat('es-AR', { weekday: 'long' });

// La semana: una columna por día. Cada turno es un botón que abre ese día (ahí están sus acciones).
function vistaSemana(dias, lista, proxima) {
    return html`
        <div class="eg-week">${dias.map((fecha) => {
            const delDia = lista.filter((t) => t.fecha === fecha);
            const esHoy = fecha === hoyISO();
            const nombreDia = FORMATO_DIA_SEMANA.format(aFecha(fecha));
            return html`
                <section class="eg-week__day${esHoy ? ' is-today' : ''}" aria-label="${diaEnTexto(fecha)}${esHoy ? ' (hoy)' : ''}">
                    <h3 class="eg-week__head">
                        <span class="eg-week__name">${nombreDia.charAt(0).toUpperCase()}${nombreDia.slice(1)}${esHoy ? ' · Hoy' : ''}</span>
                        <span class="eg-week__num">${aFecha(fecha).getDate()}</span>
                    </h3>
                    ${delDia.map((t) => html`
                        <button type="button" class="eg-slot ${claseTurno(t, { esProxima: t === proxima })}" data-ir-a-dia="${fecha}"
                                aria-label="${formatearHora(t.hora)}, ${nombrePaciente(t)}, ${t.estado?.nombre ?? t.estado?.Estado ?? ''}. Ver el día">
                            <span class="eg-slot__time">${formatearHora(t.hora)}</span>
                            <span class="eg-slot__name">${nombrePaciente(t, { apellidoPrimero: true })}</span>
                            <span class="eg-slot__estado">${t === proxima ? 'Próxima · ' : ''}${t.estado?.nombre ?? t.estado?.Estado ?? ''}${conProfesional() ? ` · ${nombreProfesional(t)}` : ''}</span>
                        </button>`)}
                    ${delDia.length === 0 && html`<span class="eg-week__empty">Sin turnos</span>`}
                    ${botonAgendar(fecha, { enlace: true })}
                </section>`;
        })}</div>`;
}

// Vista Mensual (cuadrícula tipo calendario moderno)
function vistaMes(dias, lista, proxima, fechaReferencia) {
    const diasSemana = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
    const mesRef = fechaReferencia.slice(0, 7);

    return html`
        <div class="eg-month">
            <div class="eg-month__header" role="row">
                ${diasSemana.map((d) => html`
                    <div class="eg-month__col-title" role="columnheader">${d.slice(0, 3)}</div>
                `)}
            </div>
            <div class="eg-month__grid" role="grid">
                ${dias.map((fecha) => {
                    const delDia = lista.filter((t) => t.fecha === fecha);
                    const esHoy = fecha === hoyISO();
                    const esMesActual = fecha.slice(0, 7) === mesRef;
                    const numDia = aFecha(fecha).getDate();
                    const maxSlots = 3;
                    const visibles = delDia.slice(0, maxSlots);
                    const restantes = delDia.length - visibles.length;

                    return html`
                        <article class="eg-month__day${esHoy ? ' is-today' : ''}${!esMesActual ? ' is-other-month' : ''}"
                                 data-ir-a-dia="${fecha}"
                                 role="gridcell"
                                 tabindex="0"
                                 aria-label="${diaEnTexto(fecha)}${delDia.length ? `, ${delDia.length} turnos` : ', sin turnos'}. Ver el día">
                            <div class="eg-month__day-top">
                                <span class="eg-month__num">${numDia}</span>
                                ${delDia.length > 0 ? html`<span class="eg-month__badge-count">${delDia.length}</span>` : ''}
                            </div>
                            <div class="eg-month__turnos">
                                ${visibles.map((t) => html`
                                    <button type="button" class="eg-month__slot ${claseTurno(t, { esProxima: t === proxima })}"
                                            data-ir-a-dia="${fecha}"
                                            title="${formatearHora(t.hora)} - ${nombrePaciente(t)} (${t.estado?.nombre ?? t.estado?.Estado ?? ''})">
                                        <span class="eg-month__slot-time">${formatearHora(t.hora)}</span>
                                        <span class="eg-month__slot-name">${nombrePaciente(t)}</span>
                                    </button>
                                `)}
                                ${restantes > 0 ? html`
                                    <span class="eg-month__more" data-ir-a-dia="${fecha}">+${restantes} más</span>
                                ` : ''}
                            </div>
                        </article>
                    `;
                })}
            </div>
        </div>`;
}

// silencioso: sin el "cargando" (para la actualización automática con la hora)
async function mostrarTurnos({ silencioso = false } = {}) {
    const pedido = ++estado.pedido;
    const { vista, profesional, ocultarCancelados } = estado.filtros;
    const dias = diasDelPeriodo();
    const esDia = vista === 'dia';

    const esMes = vista === 'mes';

    $('periodo-texto').textContent = textoPeriodo(dias);
    $('btn-anterior-texto').textContent = esDia ? 'Día anterior' : (esMes ? 'Mes anterior' : 'Semana anterior');
    $('btn-siguiente-texto').textContent = esDia ? 'Día siguiente' : (esMes ? 'Mes siguiente' : 'Semana siguiente');
    $('btn-hoy').disabled = dias.includes(hoyISO());
    guardarEstadoEnUrl();
    if (!silencioso) {
        renderizar($('turnos-cuerpo'), bloqueCargando(3));
    }

    try {
        const fRef = aFecha(estado.filtros.fecha);
        const mesActual = esMes ? `${fRef.getFullYear()}-${String(fRef.getMonth() + 1).padStart(2, '0')}` : null;
        if (esMes && estado.contextoMes && estado.contextoMes !== mesActual) {
            estado.seleccionados.clear();
        }
        estado.contextoMes = mesActual;

        const filtrosConsulta = esMes ? { mes: fRef.getMonth() + 1, anio: fRef.getFullYear() } : null;
        const todos = await obtenerTurnos(filtrosConsulta);
        if (pedido !== estado.pedido) {
            return;
        }
        estado.ultimosTurnos = todos;

        if (estado.seleccionados.size > 0) {
            const todosPorId = new Map(todos.map((t) => [t.id_turno, t]));
            for (const [id] of estado.seleccionados) {
                const vigente = todosPorId.get(id);
                const visibleEnFiltro = vigente
                    && (!profesional || vigente.profesional_id === profesional)
                    && (!ocultarCancelados || !estaCancelado(vigente));
                if (!visibleEnFiltro || !esTurnoCancelable(vigente, estado.usuario)) {
                    estado.seleccionados.delete(id);
                } else {
                    estado.seleccionados.set(id, vigente);
                }
            }
        }

        const lista = todos
            .filter((t) => dias.includes(t.fecha))
            .filter((t) => !profesional || t.profesional_id === profesional)
            .filter((t) => !ocultarCancelados || !estaCancelado(t));
        const proxima = proximaDeHoy(lista);
        $('turnos-total').textContent = cantidadTurnos(lista.length);
        if (esDia) {
            renderizar($('turnos-cuerpo'), vistaDia(dias[0], lista, proxima));
        } else if (estado.modoSeleccion) {
            renderizar($('turnos-cuerpo'), vistaPeriodoSeleccion(dias, lista, proxima));
        } else if (esMes) {
            renderizar($('turnos-cuerpo'), vistaMes(dias, lista, proxima, estado.filtros.fecha));
        } else {
            renderizar($('turnos-cuerpo'), vistaSemana(dias, lista, proxima));
        }
        actualizarBarraSeleccion();
    } catch (error) {
        if (pedido !== estado.pedido) {
            return;
        }
        $('turnos-total').textContent = '';
        mostrarError($('turnos-cuerpo'), error, () => mostrarTurnos());
    }
}

// ------------------------------------------------------------
// Eventos
// ------------------------------------------------------------
function cambiarPeriodo(paso) {
    const f = estado.filtros;
    if (paso === 0) {
        f.fecha = hoyISO();
    } else if (f.vista === 'mes') {
        f.fecha = sumarMeses(f.fecha, paso);
    } else if (f.vista === 'semana') {
        f.fecha = sumarDias(f.fecha, paso * 7);
    } else {
        f.fecha = sumarDias(f.fecha, paso);
    }
    mostrarTurnos();
}

async function prepararFiltroProfesional() {
    if (!deTodos()) {
        return;
    }
    $('filtro-profesional-campo').hidden = false;
    const select = $('filtro-profesional');
    try {
        const lista = await profesionales.listar();
        lista
            .slice()
            .sort((a, b) => nombreCompleto(a, { apellidoPrimero: true }).localeCompare(nombreCompleto(b, { apellidoPrimero: true }), 'es'))
            .forEach((p) => select.append(new Option(nombreCompleto(p, { apellidoPrimero: true }), p.id_profesional)));
        select.value = estado.filtros.profesional ?? '';
    } catch {
        // Sin la lista no se puede filtrar: se muestran los de todos
        $('filtro-profesional-campo').hidden = true;
        estado.filtros.profesional = null;
    }
}

function prepararEventos() {
    const f = estado.filtros;
    if (f.vista === 'mes') {
        const optMes = $('vista-mes');
        if (optMes) optMes.checked = true;
    } else if (f.vista === 'semana') {
        $('vista-semana').checked = true;
    } else {
        $('vista-dia').checked = true;
    }
    $('filtro-cancelados').checked = f.ocultarCancelados;

    $('filtros-turnos').addEventListener('submit', (evento) => evento.preventDefault());
    document.querySelectorAll('[name="vista"]').forEach((opcion) => opcion.addEventListener('change', () => {
        f.vista = opcion.value;
        mostrarTurnos();
    }));
    $('filtro-profesional').addEventListener('change', (evento) => {
        f.profesional = enteroDeUrl(evento.target.value);
        estado.seleccionados.clear();
        actualizarBarraSeleccion();
        mostrarTurnos();
    });
    $('filtro-cancelados').addEventListener('change', (evento) => {
        f.ocultarCancelados = evento.target.checked;
        mostrarTurnos();
    });
    $('btn-anterior').addEventListener('click', () => cambiarPeriodo(-1));
    $('btn-siguiente').addEventListener('click', () => cambiarPeriodo(1));
    $('btn-hoy').addEventListener('click', () => cambiarPeriodo(0));
    $('turnos-cuerpo').addEventListener('click', (evento) => {
        const elem = evento.target.closest('[data-ir-a-dia]');
        if (elem) {
            irADia(elem.dataset.irADia);
        }
    });
    $('turnos-cuerpo').addEventListener('keydown', (evento) => {
        if (evento.key === 'Enter' || evento.key === ' ') {
            const elem = evento.target.closest('[data-ir-a-dia]');
            if (elem) {
                evento.preventDefault();
                irADia(elem.dataset.irADia);
            }
        }
    });
    $('turnos-cuerpo').addEventListener('change', (evento) => {
        const casilla = evento.target.closest?.('[data-seleccion-turno]');
        if (!casilla) return;
        const id = Number(casilla.dataset.seleccionTurno);
        const turno = estado.ultimosTurnos.find((t) => t.id_turno === id);
        if (casilla.checked && turno && esTurnoCancelable(turno, estado.usuario)) {
            estado.seleccionados.set(id, turno);
            casilla.closest('.eg-turno')?.classList?.add('is-selected');
        } else {
            casilla.checked = false;
            estado.seleccionados.delete(id);
            casilla.closest('.eg-turno')?.classList?.remove('is-selected');
        }
        actualizarBarraSeleccion();
    });
}

function ordenarSeleccionados() {
    return [...estado.seleccionados.values()].sort(
        (a, b) => `${a.fecha} ${a.hora}`.localeCompare(`${b.fecha} ${b.hora}`) || a.id_turno - b.id_turno
    );
}

function actualizarBarraSeleccion() {
    const btnModo = $('btn-modo-cancelacion');
    if (btnModo) {
        btnModo.setAttribute('aria-pressed', String(estado.modoSeleccion));
        const textoBtn = btnModo.querySelector('span:last-child');
        if (textoBtn) {
            textoBtn.textContent = estado.modoSeleccion ? 'Salir de selección' : 'Cancelación múltiple';
        }
    }

    const panel = $('barra-seleccion-multiple');
    if (!panel) return;
    panel.hidden = !estado.modoSeleccion;
    if (!estado.modoSeleccion) return;

    const elegidos = ordenarSeleccionados();
    const n = elegidos.length;
    const contador = $('seleccion-contador');
    if (contador) {
        contador.textContent = n === 1 ? '1 turno seleccionado' : `${n} turnos seleccionados`;
    }

    const btnLimpiar = $('btn-limpiar-seleccion');
    if (btnLimpiar) btnLimpiar.disabled = n === 0;

    const btnCancelar = $('btn-cancelar-seleccionados');
    if (btnCancelar) {
        btnCancelar.disabled = n === 0;
        const span = btnCancelar.querySelector('span:last-child');
        if (span) span.textContent = `Cancelar seleccionados (${n})`;
    }

    const resumen = $('seleccion-resumen');
    if (resumen) {
        resumen.hidden = n === 0;
        renderizar(resumen, n === 0 ? '' : elegidos.map((t) => html`
            <li class="eg-seleccion-item">
                <span class="eg-seleccion-item__texto">
                    <strong>${formatearFecha(t.fecha)} · ${formatearHora(t.hora)} hs</strong> — ${nombrePaciente(t, { apellidoPrimero: true })} · ${nombreProfesional(t)}
                </span>
                <button type="button" class="eg-btn" data-quitar-turno="${t.id_turno}"
                        aria-label="Quitar el turno del ${formatearFecha(t.fecha)} a las ${formatearHora(t.hora)}">
                    ${icono('close')}Quitar
                </button>
            </li>`));
    }
}

function limpiarSeleccion({ salirDeModo = false } = {}) {
    estado.seleccionados.clear();
    if (salirDeModo) {
        estado.modoSeleccion = false;
        estado.contextoMes = null;
    }
    $('turnos-cuerpo')?.querySelectorAll?.('[data-seleccion-turno]').forEach((casilla) => {
        casilla.checked = false;
        casilla.closest('.eg-turno')?.classList?.remove('is-selected');
    });
    actualizarBarraSeleccion();
}

async function cancelarSeleccionados() {
    const btn = $('btn-cancelar-seleccionados');
    if (!btn || btn.disabled) return;

    const elegidos = ordenarSeleccionados();
    if (elegidos.length === 0) {
        actualizarBarraSeleccion();
        return;
    }

    const invalidos = elegidos.filter((t) => !esTurnoCancelable(t, estado.usuario));
    if (invalidos.length > 0) {
        for (const inv of invalidos) {
            estado.seleccionados.delete(inv.id_turno);
        }
        actualizarBarraSeleccion();
        notificar('Uno o más turnos seleccionados ya no pueden cancelarse. Revisá la selección.', 'error');
        return;
    }

    const n = elegidos.length;
    const aceptado = await confirmar({
        titulo: n === 1 ? '¿Cancelar el turno seleccionado?' : `¿Cancelar los ${n} turnos seleccionados?`,
        mensaje: html`
            <p class="mb-2">Se pasarán a estado <strong>Cancelado</strong> sin eliminarse del historial (${n} ${n === 1 ? 'turno' : 'turnos'}):</p>
            <ul class="eg-seleccion-confirm-list mb-0 ps-3">${elegidos.map((t) => html`
                <li><strong>${formatearFecha(t.fecha)} · ${formatearHora(t.hora)} hs</strong> — ${nombrePaciente(t, { apellidoPrimero: true })} (${nombreProfesional(t)})</li>`)}
            </ul>`,
        textoAceptar: `Sí, cancelar (${n})`,
        textoCancelar: 'No, volver',
        peligro: true,
    });

    if (!aceptado) return;

    botonCargando(btn, true, 'Cancelando…');
    try {
        const respuesta = await turnos.cancelarMultiple(elegidos.map((t) => t.id_turno));
        const cantidad = respuesta?.cantidad ?? n;
        limpiarSeleccion({ salirDeModo: true });
        notificar(cantidad === 1 ? 'Se canceló 1 turno.' : `Se cancelaron ${cantidad} turnos.`);
        await mostrarTurnos();
    } catch (error) {
        notificarError(error);
    } finally {
        if (btn.dataset.contenidoOriginal !== undefined) {
            botonCargando(btn, false);
        }
        actualizarBarraSeleccion();
    }
}

function prepararAcciones() {
    estado.acciones = prepararTurnos({
        usuario: estado.usuario,
        alCambiar: mostrarTurnos,
        focoTrasCambio: () => $('periodo-titulo'),
    });
    estado.acciones.escuchar($('turnos-cuerpo'));

    const btnModoCancelacion = $('btn-modo-cancelacion');
    if (btnModoCancelacion && tienePermiso(estado.usuario, PERMISO.TURNOS_EDITAR)) {
        btnModoCancelacion.hidden = false;
        btnModoCancelacion.addEventListener('click', () => {
            if (estado.modoSeleccion) {
                limpiarSeleccion({ salirDeModo: true });
            } else {
                estado.modoSeleccion = true;
                actualizarBarraSeleccion();
            }
            mostrarTurnos();
        });
        $('btn-limpiar-seleccion')?.addEventListener('click', () => {
            limpiarSeleccion();
        });
        $('btn-cancelar-seleccionados')?.addEventListener('click', () => {
            cancelarSeleccionados();
        });
        $('seleccion-resumen')?.addEventListener('click', (evento) => {
            const btnQuitar = evento.target.closest?.('[data-quitar-turno]');
            if (!btnQuitar) return;
            const id = Number(btnQuitar.dataset.quitarTurno);
            estado.seleccionados.delete(id);
            const casilla = $('turnos-cuerpo')?.querySelector?.(`[data-seleccion-turno="${id}"]`);
            if (casilla) {
                casilla.checked = false;
                casilla.closest('.eg-turno')?.classList?.remove('is-selected');
            }
            actualizarBarraSeleccion();
        });
    }

    const botonPendientes = $('btn-sesiones-pendientes');
    if (botonPendientes && (esProfesional(estado.usuario) || tienePermiso(estado.usuario, PERMISO.SESIONES_REGISTRAR))) {
        botonPendientes.hidden = false;
        botonPendientes.addEventListener('click', () => {
            estado.acciones.abrirPendientes();
        });
    }

    const puedeCrearTurno = (esProfesional(estado.usuario) || estado.usuario?.rol?.nombre === 'SuperAdministrador') && tienePermiso(estado.usuario, PERMISO.TURNOS_EDITAR);
    if (!puedeCrearTurno) {
        return;
    }
    const boton = $('btn-nuevo-turno');
    boton.hidden = false;
    boton.addEventListener('click', () => {
        const fecha = estado.filtros.vista === 'dia' ? estado.filtros.fecha : null;
        estado.acciones.abrirNuevo({ fecha });
    });
    $('turnos-cuerpo').addEventListener('click', (evento) => {
        const agendar = evento.target.closest('[data-accion="agendar"]');
        if (agendar) {
            estado.acciones.abrirNuevo({ fecha: agendar.dataset.fecha });
        }
    });
}

// Semana: tocar un turno abre ese día, con las acciones de cada turno
async function irADia(fecha) {
    estado.filtros.vista = 'dia';
    estado.filtros.fecha = fecha;
    $('vista-dia').checked = true;
    await mostrarTurnos();
    $('periodo-titulo').tabIndex = -1;
    $('periodo-titulo').focus();
}

// ------------------------------------------------------------
// Inicio
// ------------------------------------------------------------
async function iniciar() {
    prepararEventos();

    try {
        estado.usuario = await obtenerUsuario();
    } catch (error) {
        // 401: api.js ya redirige al login
        if (error.status !== 401) {
            mostrarError($('turnos-cuerpo'), error, () => window.location.reload());
        }
        return;
    }

    if (!tienePermiso(estado.usuario, PERMISO.TURNOS_VER)) {
        $('turnos-subtitulo').textContent = '';
        renderizar($('turnos-cuerpo'), bloqueVacio('No tenés acceso a los turnos.', 'lock'));
        return;
    }

    $('turnos-subtitulo').textContent = deTodos() ? 'Turnos de todos los profesionales' : 'Tus turnos';
    prepararAcciones();
    await prepararFiltroProfesional();
    mostrarTurnos();
    // Con la pantalla abierta, se actualiza sola cuando un turno empieza o termina
    actualizarConLaHora({
        zonas: () => [$('turnos-cuerpo')],
        redibujar: () => mostrarTurnos({ silencioso: true }),
    });
}

iniciar();
