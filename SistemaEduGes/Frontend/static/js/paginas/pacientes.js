// ============================================================
// EduGes - Módulo Pacientes (templates/pacientes.html)
// Listado con búsqueda, filtro por estado del CUD, orden y paginación;
// ficha en panel lateral (con sus turnos: agendar, reprogramar y cancelar);
// alta de pacientes (profesionales).
//
// Endpoint: GET /api/pacientes/ → array con TODOS los pacientes que el usuario puede ver
// (un profesional, solo los asignados a él; los administradores, todos). Como viene
// todo junto, la búsqueda, el filtro y la paginación se hacen en el navegador.
//
// El estado de la pantalla (búsqueda, filtro, orden, página y ficha abierta) se guarda
// en la URL: /pacientes/?q=perez&cud=vencido&orden=cud&page=2&paciente=5
// El dashboard enlaza a la ficha con /pacientes/?paciente=5.
// ============================================================

import { crearHistorialClinico } from '../componentes/historial-clinico.js';
import { cargarParentescos } from '../componentes/catalogo-parentescos.js';
import { prepararFormularioPaciente } from '../componentes/formulario-paciente.js?v=20261022_1';
import { crearCombobox } from '../componentes/combobox.js';
import { errorDomicilio, guardar, validarCamposPreventivos, validarNombrePersonal } from '../componentes/formularios.js';
import { prepararEdicionPaciente } from '../componentes/editar-paciente.js';
import {
    enteroDeUrl,
    guardarEnUrl,
    leerUrl,
    mostrarPaginacion,
    paginar,
    prepararPaginacion,
    textoTotal,
} from '../componentes/listado.js';
import {
    actualizarConLaHora,
    diaEnTexto,
    esTurnoCancelable,
    estaActivo,
    formatearHora,
    listaTurnos,
    obtenerTurnos,
    prepararTurnos,
    yaEmpezo,
} from '../componentes/turnos.js';
import { ESTADO_PACIENTE, PERMISO } from '../constantes.js';
import { catalogos, pacientes, profesionales, turnos, tutores } from '../endpoints.js';
import { aFecha, edad, hoyISO, sumarDias } from '../fechas.js';
import { esAdministrador, esProfesional, obtenerUsuario, tienePermiso } from '../layout.js';
import { coincideBusqueda, compararTexto } from '../texto.js';
import {
    badgeCud,
    bloqueError,
    botonCargando,
    bloqueCargando,
    bloqueVacio,
    capitalizar,
    celdaCud,
    confirmar,
    CUD,
    demorar,
    enlaceMail,
    estadoCud,
    formatearFecha,
    html,
    icono,
    iniciales,
    mostrarError,
    nombreCompleto,
    notificar,
    notificarError,
    renderizar,
} from '../ui.js';

const TAMANIO_PAGINA = 10;
const MAX_CANCELACION_MULTIPLE = 100;
const ORDENES = ['apellido', 'cud', 'edad'];
// "alerta" = vencido o por vencer (a donde lleva el número "CUD a vencer" del dashboard)
const ALERTA = 'alerta';
const FILTROS_CUD = [ALERTA, ...Object.values(CUD)];

const $ = (id) => document.getElementById(id);
const historialClinico = crearHistorialClinico(() => $('ficha-historial'));

const estado = {
    usuario: null,
    todos: [],                  // lo que devolvió la API, con el estado del CUD y la edad calculados
    peticionListado: 0,
    filtros: leerFiltrosDeUrl(),
    fichaId: null,              // paciente con la ficha abierta
    proximos: new Map(),        // id de paciente → su próximo turno (para la tabla)
    conTurnos: false,           // si se pudieron cargar los turnos (si no, la tabla muestra el N° de afiliado)
    acciones: null,             // turnos: agendar, reprogramar y cancelar (componentes/turnos.js)
    modoSeleccionFicha: false,
    seleccionadosFicha: new Map(), // id_turno -> objeto turno (solo próximos turnos cancelables de la ficha)
    turnosFicha: null,          // { pacienteId, proximos, anteriores } de la ficha cargada
};

// ------------------------------------------------------------
// Estado en la URL
// ------------------------------------------------------------
function leerFiltrosDeUrl() {
    const parametros = leerUrl();
    const orden = parametros.get('orden');
    const cud = parametros.get('cud');
    return {
        q: parametros.get('q') ?? '',
        cud: FILTROS_CUD.includes(cud) ? cud : '',
        orden: ORDENES.includes(orden) ? orden : 'apellido',
        estado: parametros.get('estado') ?? '',
        obraSocial: parametros.get('obra_social') ?? '',
        altaDesde: parametros.get('alta_desde') ?? '',
        altaHasta: parametros.get('alta_hasta') ?? '',
        page: enteroDeUrl(parametros.get('page')) ?? 1,
    };
}

function guardarEstadoEnUrl() {
    const f = estado.filtros;
    guardarEnUrl({
        q: f.q,
        cud: f.cud,
        orden: f.orden !== 'apellido' ? f.orden : null,
        estado: f.estado || null,
        obra_social: f.obraSocial || null,
        alta_desde: f.altaDesde || null,
        alta_hasta: f.altaHasta || null,
        page: f.page > 1 ? f.page : null,
        paciente: estado.fichaId,
    });
}

// ------------------------------------------------------------
// Búsqueda, filtro y orden (en el navegador)
// ------------------------------------------------------------
// "lucas per" encuentra a "Lucas Pérez"; también por DNI
const coincide = (p, q) => coincideBusqueda([p.nombre, p.apellido, p.dni], q);

const CRITERIOS = {
    apellido: (a, b) => compararTexto(a.apellido, b.apellido) || compararTexto(a.nombre, b.nombre),
    // El CUD más urgente primero (los vencidos hace más tiempo, arriba)
    cud: (a, b) => a.cud.dias - b.cud.dias,
    // De menor a mayor
    edad: (a, b) => a.edad - b.edad || compararTexto(a.apellido, b.apellido),
};

function filtrados() {
    const { q, cud, orden, estado: filtroEstado, obraSocial, altaDesde, altaHasta } = estado.filtros;
    return estado.todos
        .filter((p) => !q.trim() || coincide(p, q))
        .filter((p) => !cud || p.cud.clave === cud || (cud === ALERTA && (p.cud.clave === CUD.VENCIDO || p.cud.clave === CUD.POR_VENCER)))
        .filter((p) => {
            if (!filtroEstado) return true;
            const esActivo = p.estado === ESTADO_PACIENTE.ACTIVO || p.estado === 1 || p.estado === 'Activo';
            return filtroEstado === 'Activo' || filtroEstado === '1' ? esActivo : !esActivo;
        })
        .filter((p) => {
            if (!obraSocial) return true;
            const osId = p.obra_social?.id_obra_social ?? p.obra_social?.id ?? p.obra_social;
            return String(osId) === String(obraSocial);
        })
        .filter((p) => {
            if (!altaDesde && !altaHasta) return true;
            if (!p.fecha_alta) return false;
            if (altaDesde && p.fecha_alta < altaDesde) return false;
            if (altaHasta && p.fecha_alta > altaHasta) return false;
            return true;
        })
        .sort(CRITERIOS[orden]);
}

// ------------------------------------------------------------
// Presentación
// ------------------------------------------------------------
const textoEdad = (anios) => (anios === 1 ? '1 año' : `${anios} años`);

const NOMBRE_ESTADO_PACIENTE = {
    [ESTADO_PACIENTE.ACTIVO]: 'Activo',
    [ESTADO_PACIENTE.INACTIVO]: 'Inactivo',
};

// "44210983" → "44.210.983" (más fácil de leer)
const formatearDni = (dni) => String(dni ?? '').replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const FORMATO_DIA_CORTO = new Intl.DateTimeFormat('es-AR', { weekday: 'short', day: '2-digit', month: '2-digit' });

// "Próx. turno: hoy 10:30" / "mañana 9:00" / "lun 19/10 14:00"
function textoProximoTurno(turno) {
    if (!turno) {
        return 'Sin próximo turno';
    }
    let dia = FORMATO_DIA_CORTO.format(aFecha(turno.fecha)).replace(',', '').replace('.', '');
    if (turno.fecha === hoyISO()) {
        dia = 'hoy';
    } else if (turno.fecha === sumarDias(hoyISO(), 1)) {
        dia = 'mañana';
    }
    return `Próx. turno: ${dia} ${formatearHora(turno.hora)}`;
}

function filaPaciente(p) {
    const esInactivo = p.estado === ESTADO_PACIENTE.INACTIVO || p.estado === 2 || p.estado === 'Inactivo';
    const metaTexto = estado.conTurnos
        ? textoProximoTurno(estado.proximos.get(p.id_paciente))
        : `Afiliado ${p.numero_afiliado}`;
    const meta = esInactivo
        ? html`<span class="badge bg-danger-subtle text-danger border border-danger-subtle me-1">Inactivo</span> ${metaTexto}`
        : metaTexto;
    return html`
        <div class="eg-table__row" role="row" data-paciente-id="${p.id_paciente}">
            <div class="eg-table__main col-paciente" role="cell">
                <div>
                    <div class="eg-table__name">${nombreCompleto(p, { apellidoPrimero: true })}</div>
                    <div class="eg-table__meta">${meta}</div>
                </div>
            </div>
            <span class="eg-table__num col-dni" role="cell"><span class="visually-hidden">DNI </span>${formatearDni(p.dni)}</span>
            <span class="col-edad" role="cell">${textoEdad(p.edad)}</span>
            ${esAdministrador(estado.usuario) ? html`
                <div class="col-profesional text-truncate" role="cell">
                    ${p.profesional_responsable
                        ? html`<span class="fw-semibold">${p.profesional_responsable.apellido}, ${p.profesional_responsable.nombre}</span>`
                        : html`<span class="text-secondary small">—</span>`}
                </div>` : ''}
            <div class="col-cud" role="cell">${celdaCud(p.cud_vencimiento)}</div>
            <div class="eg-table__action col-ficha" role="cell">
                <button type="button" class="eg-btn" data-accion="ver-ficha" aria-label="Ver ficha de ${nombreCompleto(p)}">
                    ${icono('folder_open')}Ver ficha
                </button>
            </div>
        </div>`;
}

// Aviso arriba del listado si hay CUD vencidos o por vencer, con un botón para ver solo esos.
// Lenguaje simple y un botón con texto: se entiende sin conocer el filtro.
const cantidadPacientes = (n) => (n === 1 ? '1 paciente' : `${n} pacientes`);

function mostrarAvisoCud() {
    const aviso = $('aviso-cud');
    const vencidos = estado.todos.filter((p) => p.cud.clave === CUD.VENCIDO).length;
    const porVencer = estado.todos.filter((p) => p.cud.clave === CUD.POR_VENCER).length;
    aviso.hidden = vencidos + porVencer === 0;
    if (aviso.hidden) {
        return;
    }
    const partes = [
        vencidos > 0 && html`<strong>${cantidadPacientes(vencidos)}</strong> con el CUD vencido`,
        porVencer > 0 && html`<strong>${cantidadPacientes(porVencer)}</strong> con el CUD por vencer en los próximos 3 meses`,
    ].filter(Boolean);
    const viendoSoloEsos = estado.filtros.cud === ALERTA;
    renderizar(aviso, html`
        <div class="eg-alert eg-alert--warn" role="region" aria-label="Aviso de CUD">
            ${icono('warning', 'eg-alert__icon')}
            <div class="eg-alert__text">
                <span class="eg-alert__title">${esProfesional(estado.usuario) ? 'Atención con tus pacientes' : 'Atención'}</span>
                Hay ${partes.length === 2 ? html`${partes[0]} y ${partes[1]}` : partes[0]}.
            </div>
            <button type="button" class="eg-btn eg-btn--secondary" data-accion="${viendoSoloEsos ? 'ver-todos' : 'ver-alerta'}">
                ${viendoSoloEsos
                    ? html`${icono('list')}Ver todos los pacientes`
                    : html`${icono('filter_alt')}Ver solo esos pacientes`}
            </button>
        </div>`);
}

// Cantidad de pacientes de cada estado del CUD en las opciones del filtro: "Vencido (2)"
function actualizarConteosCud() {
    const conteo = Object.fromEntries(FILTROS_CUD.map((clave) => [clave, 0]));
    estado.todos.forEach((p) => {
        conteo[p.cud.clave] += 1;
    });
    conteo[ALERTA] = conteo[CUD.VENCIDO] + conteo[CUD.POR_VENCER];
    $('filtro-cud').querySelectorAll('option[value]').forEach((opcion) => {
        if (opcion.value) {
            opcion.dataset.texto ??= opcion.textContent;
            opcion.textContent = `${opcion.dataset.texto} (${conteo[opcion.value]})`;
        }
    });
}

function mensajeVacio() {
    // En Profesional, una búsqueda puede reemplazar todos por una respuesta vacía.
    if (estado.filtros.q.trim()) {
        return 'No hay pacientes que coincidan con la búsqueda y los filtros actuales';
    }
    if (estado.todos.length > 0) {
        return 'No hay pacientes que coincidan con los filtros seleccionados';
    }
    return esProfesional(estado.usuario)
        ? 'Todavía no tenés pacientes asignados.'
        : 'Todavía no hay pacientes cargados.';
}

function mostrarListado() {
    const lista = filtrados();
    const resultado = paginar(lista, estado.filtros.page, TAMANIO_PAGINA);
    estado.filtros.page = resultado.pagina;

    renderizar($('pacientes-cuerpo'), resultado.items.map(filaPaciente));
    renderizar($('pacientes-estado'), resultado.items.length > 0 ? '' : bloqueVacio(mensajeVacio(), 'person_search'));

    $('pacientes-total').textContent = textoTotal(lista.length, estado.todos.length, ['paciente', 'pacientes']);
    mostrarAvisoCud();
    mostrarPaginacion($('pacientes-paginacion'), resultado);
    guardarEstadoEnUrl();
}

// Próximo turno de cada paciente (para la tabla). Si falla, la tabla muestra el N° de afiliado.
async function cargarProximos() {
    if (!estado.acciones) {
        return;
    }
    try {
        const lista = await obtenerTurnos();
        estado.proximos = new Map();
        lista.filter((t) => estaActivo(t) && !yaEmpezo(t)).forEach((t) => {
            if (!estado.proximos.has(t.paciente_id)) {
                estado.proximos.set(t.paciente_id, t);
            }
        });
        estado.conTurnos = true;
    } catch {
        estado.conTurnos = false;
    }
}

async function cargarListado(busqueda = '') {
    const peticion = ++estado.peticionListado;
    renderizar($('pacientes-cuerpo'), '');
    renderizar($('pacientes-estado'), bloqueCargando(3));
    try {
        const [lista] = await Promise.all([pacientes.listar(busqueda), cargarProximos()]);
        if (peticion !== estado.peticionListado) return false;
        estado.todos = lista.map((p) => ({ ...p, cud: estadoCud(p.cud_vencimiento), edad: edad(p.fecha_nacimiento) }));
        actualizarConteosCud();
        mostrarListado();
        return true;
    } catch (error) {
        if (peticion !== estado.peticionListado) return false;
        $('pacientes-total').textContent = '';
        $('pacientes-paginacion').classList.add('d-none');
        mostrarError($('pacientes-estado'), error, () => cargarListado(busqueda));
        return false;
    }
}

// ------------------------------------------------------------
// Ficha (con los datos del listado: la API todavía no tiene el detalle de un paciente).
// Recuadro grande en el medio: a la izquierda los datos, a la derecha los turnos.
// ------------------------------------------------------------
const panelFicha = () => window.bootstrap.Modal.getOrCreateInstance($('ficha-paciente'));



let modalReasignarInstance = null;
const modalReasignar = () => {
    modalReasignarInstance ??= window.bootstrap.Modal.getOrCreateInstance($('modal-reasignar-paciente'));
    return modalReasignarInstance;
};

async function abrirReasignacionPaciente(p) {
    if (!p) return;
    estado.reasignandoId = p.id_paciente;
    const nombreEl = $('reasignar-paciente-nombre');
    const select = $('reasignar-profesional-select');
    const errores = $('form-reasignar-errores');
    const btnSubmit = $('btn-confirmar-reasignacion');

    if (nombreEl) nombreEl.textContent = nombreCompleto(p);
    if (errores) errores.innerHTML = '';
    if (btnSubmit) btnSubmit.disabled = true;

    if (select) {
        select.innerHTML = '<option value="">Cargando profesionales disponibles...</option>';
    }

    modalReasignar().show();

    try {
        const disponibles = await profesionales.obtenerParaReasignacion();
        if (!disponibles || disponibles.length === 0) {
            select.innerHTML = '<option value="">No hay otros profesionales activos disponibles</option>';
            btnSubmit.disabled = true;
        } else {
            select.innerHTML = '<option value="">Elegí un profesional...</option>';
            disponibles.forEach((pro) => {
                const opcion = document.createElement('option');
                opcion.value = pro.id_profesional;
                opcion.textContent = `${pro.apellido}, ${pro.nombre}`;
                select.appendChild(opcion);
            });
            btnSubmit.disabled = false;
        }
    } catch (err) {
        select.innerHTML = '<option value="">Error al cargar profesionales</option>';
        if (errores) renderizar(errores, bloqueError(err.detail || 'No se pudo cargar la lista de profesionales.'));
    }
}

function prepararReasignacion() {
    const form = $('form-reasignar-paciente');
    const select = $('reasignar-profesional-select');
    const errores = $('form-reasignar-errores');
    const btnSubmit = $('btn-confirmar-reasignacion');
    const modalEl = $('modal-reasignar-paciente');

    if (!form) return;

    modalEl?.addEventListener('shown.bs.modal', () => {
        const backdrops = document.querySelectorAll('.modal-backdrop');
        if (backdrops.length > 1) {
            backdrops[backdrops.length - 1].style.zIndex = '1055';
        }
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const pacId = estado.reasignandoId;
        const proId = Number(select.value);

        if (!proId) {
            renderizar(errores, bloqueError('Tenés que seleccionar un profesional de destino.'));
            return;
        }

        botonCargando(btnSubmit, true, 'Reasignando...');
        if (errores) errores.innerHTML = '';

        try {
            const resp = await profesionales.reasignarPaciente(pacId, proId);
            historialClinico.cerrar();
            modalReasignar().hide();

            const textoConflictos = resp.cantidad_turnos_con_conflicto > 0
                ? ` (${resp.cantidad_turnos_con_conflicto} turnos tienen conflicto de horario)`
                : '';
            const mensaje = `El paciente fue reasignado a ${resp.profesional_nuevo?.nombre ? `${resp.profesional_nuevo.nombre} ${resp.profesional_nuevo.apellido}` : 'nuevo profesional'} exitosamente.${textoConflictos}`;
            notificar(mensaje);

            // Cerramos la ficha porque ya no pertenece a este profesional y recargamos
            panelFicha().hide();
            await cargarListado();
        } catch (error) {
            renderizar(errores, bloqueError(error.detail || error.paciente || error.profesional_id || 'Ocurrió un error al reasignar el paciente.'));
        } finally {
            botonCargando(btnSubmit, false);
        }
    });
}

async function cambiarEstadoPaciente(p, boton) {
    const esActivo = p.estado === ESTADO_PACIENTE.ACTIVO || p.estado === 1 || p.estado === 'Activo';
    const nuevoEstado = esActivo ? 'Inactivo' : 'Activo';
    const nombre = nombreCompleto(p);

    const confirmado = await confirmar({
        titulo: esActivo ? `¿Inhabilitar a ${nombre}?` : `¿Reactivar a ${nombre}?`,
        mensaje: esActivo
            ? `Al inhabilitar al paciente, se cancelarán sus turnos futuros y se cerrará su asignación actual. Su historia clínica y notas de sesiones quedarán completamente preservadas.`
            : `El paciente volverá a estar activo y quedará asignado a tu cargo para agendar nuevos turnos y registrar sesiones.`,
        textoAceptar: esActivo ? 'Inhabilitar' : 'Reactivar',
        textoCancelar: 'Cancelar',
        peligro: esActivo,
    });

    if (!confirmado) return;

    const textoOriginal = boton.innerHTML;
    boton.disabled = true;
    boton.textContent = 'Guardando...';

    try {
        const actualizado = await pacientes.cambiarEstado(p.id_paciente, nuevoEstado);
        historialClinico.cerrar();
        estado.modoSeleccionFicha = false;
        estado.seleccionadosFicha?.clear?.();
        estado.turnosFicha = null;
        const estadoId = nuevoEstado === 'Activo' ? ESTADO_PACIENTE.ACTIVO : ESTADO_PACIENTE.INACTIVO;
        p.estado = actualizado?.estado ?? estadoId;
        notificar(nuevoEstado === 'Activo' ? `Se reactivó a ${nombre}.` : `Se inhabilitó a ${nombre}. Su historia clínica se preservó.`);
        await cargarProximos();
        mostrarListado();
        abrirFicha(p.id_paciente);
    } catch (error) {
        notificarError(error);
    } finally {
        boton.disabled = false;
        boton.innerHTML = textoOriginal;
    }
}

function abrirFicha(id) {
    historialClinico.cerrar();
    estado.modoSeleccionFicha = false;
    estado.seleccionadosFicha?.clear?.();
    if ('turnosFicha' in estado) estado.turnosFicha = null;
    const p = estado.todos.find((paciente) => paciente.id_paciente === id);
    estado.fichaId = p ? id : null;
    guardarEstadoEnUrl();

    if (!p) {
        // No existe, o no es de este profesional
        $('ficha-titulo').textContent = 'Ficha del paciente';
        $('ficha-subtitulo').textContent = '';
        renderizar($('ficha-cuerpo'), bloqueVacio('No se encontró este paciente entre los que podés ver.', 'person_search'));
        panelFicha().show();
        return;
    }

    const esActivo = p.estado === ESTADO_PACIENTE.ACTIVO || p.estado === 1 || p.estado === 'Activo';
    const estadoPaciente = esActivo ? 'Activo' : 'Inactivo';
    $('ficha-titulo').textContent = nombreCompleto(p);
    $('ficha-subtitulo').textContent = `DNI ${p.dni} · ${textoEdad(p.edad)}`;

    renderizar($('ficha-cuerpo'), html`
        <div class="eg-ficha${estado.acciones ? '' : ' eg-ficha--una'}">
            <div class="eg-ficha__datos">
                <div class="eg-ficha__chips d-flex align-items-center gap-2 flex-wrap">
                    <span class="eg-chip ${esActivo ? 'eg-chip--ok' : 'eg-chip--err'}">
                        ${icono(esActivo ? 'person_check' : 'person_off')}${estadoPaciente}
                    </span>
                    ${esProfesional(estado.usuario) ? html`
                        <div class="ms-auto d-flex align-items-center gap-2">
                            ${esActivo ? html`
                                <button type="button" class="btn btn-sm btn-outline-primary d-inline-flex align-items-center gap-1" data-accion="reasignar-paciente">
                                    ${icono('swap_horiz')}Reasignar
                                </button>
                            ` : ''}
                            <button type="button" class="btn btn-sm ${esActivo ? 'btn-outline-danger' : 'btn-outline-success'} d-inline-flex align-items-center gap-1" data-accion="cambiar-estado-paciente">
                                ${icono(esActivo ? 'person_off' : 'person_check')}${esActivo ? 'Inhabilitar paciente' : 'Reactivar paciente'}
                            </button>
                        </div>
                    ` : ''}
                </div>

                <section class="eg-ficha__bloque" aria-labelledby="ficha-datos-titulo">
                    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                        <h3 id="ficha-datos-titulo" class="mb-0">${icono('person')}Datos personales</h3>
                        ${esProfesional(estado.usuario) && p.profesional_responsable?.id === estado.usuario.profesional?.id ? html`
                            <button type="button" class="btn btn-sm btn-outline-primary py-0 px-2 d-inline-flex align-items-center gap-1 ms-auto flex-shrink-0" data-accion="editar-paciente">
                                ${icono('edit')}Editar datos
                            </button>` : ''}
                    </div>
                    <dl class="ficha-dato row g-0">
                        <div class="col-6"><dt>Nacimiento</dt><dd>${formatearFecha(p.fecha_nacimiento)}</dd></div>
                        <div class="col-6"><dt>Edad</dt><dd>${textoEdad(p.edad)}</dd></div>
                        ${p.fecha_alta ? html`<div class="col-6"><dt>Fecha de alta</dt><dd>${formatearFecha(p.fecha_alta)}</dd></div>` : ''}
                        <div class="col-12"><dt>Dirección</dt><dd>${p.direccion}</dd></div>
                        <div class="col-12"><dt>Mail</dt><dd>${enlaceMail(p.mail)}</dd></div>
                    </dl>
                </section>

                <section class="eg-ficha__bloque" aria-labelledby="ficha-cud-titulo">
                    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                        <h3 id="ficha-cud-titulo" class="mb-0">${icono('verified_user')}Obra social y CUD</h3>
                        <div class="ms-auto mw-100">${badgeCud(p.cud_vencimiento)}</div>
                    </div>
                    <dl class="ficha-dato row g-0">
                        <div class="col-12"><dt>Obra social</dt><dd>${p.obra_social?.nombre || '—'}</dd></div>
                        <div class="col-6"><dt>N° de afiliado</dt><dd>${p.numero_afiliado}</dd></div>
                        <div class="col-6"><dt>N° de CUD</dt><dd>${p.cud_numero ?? html`<span class="text-muted">—</span>`}</dd></div>
                        <div class="col-12"><dt>Vencimiento del CUD</dt><dd>${formatearFecha(p.cud_vencimiento)}</dd></div>
                    </dl>
                </section>

                <section class="eg-ficha__bloque" aria-labelledby="ficha-tutores-titulo">
                    <div class="d-flex align-items-center justify-content-between mb-2">
                        <h3 id="ficha-tutores-titulo" class="mb-0">${icono('family_restroom')}Tutores y Responsables</h3>
                        ${esProfesional(estado.usuario) || esAdministrador(estado.usuario) ? html`
                            <button type="button" class="btn btn-sm btn-outline-primary py-0 px-2 d-inline-flex align-items-center gap-1" data-accion="agregar-tutor">
                                ${icono('person_add')}Agregar tutor
                            </button>
                        ` : ''}
                    </div>
                    <div id="ficha-tutores" aria-live="polite"></div>
                </section>

                <section class="eg-ficha__bloque" aria-labelledby="ficha-consentimiento-titulo">
                    <h3 id="ficha-consentimiento-titulo">${icono('task')}Consentimiento informado</h3>
                    ${p.consentimiento
                        ? html`<span class="eg-chip eg-chip--ok">${icono('check_circle')}Firmado</span>`
                        : html`<span class="eg-chip eg-chip--err">${icono('error')}Sin firmar</span>`}
                </section>
            </div>

            <section class="eg-ficha__bloque" aria-labelledby="ficha-historial-titulo">
                <h3 id="ficha-historial-titulo">${icono('clinical_notes')}Diagnósticos históricos</h3>
                <div id="ficha-historial" aria-live="polite"></div>
            </section>
            ${estado.acciones && html`
                <section class="eg-ficha__turnos" aria-labelledby="ficha-turnos-titulo">
                    <div class="eg-ficha__turnos-head">
                        <h3 id="ficha-turnos-titulo">${icono('event_note')}Turnos</h3>
                        ${puedeAgendar(p) && html`
                            <button type="button" class="eg-btn" data-accion="agendar-paciente">
                                ${icono('add_circle')}Agendar turno
                            </button>`}
                    </div>
                    <div id="ficha-turnos" aria-live="polite"></div>
                </section>`}
        </div>`);
    panelFicha().show();
    cargarTurnosFicha();
    historialClinico.abrir(id);
    cargarTutoresFicha(id);
}

// ------------------------------------------------------------
// Turnos del paciente en la ficha: próximos (con reprogramar y cancelar) y anteriores
// ------------------------------------------------------------

const puedeAgendar = (p) => p.estado === ESTADO_PACIENTE.ACTIVO && esProfesional(estado.usuario);

const listaTurnosFicha = (lista, { seleccionable = false } = {}) => html`
    <div class="eg-lista-ficha">${listaTurnos(lista, {
        conPaciente: false,
        conProfesional: !esProfesional(estado.usuario),
        seleccionable,
        seleccionados: estado.seleccionadosFicha,
        usuario: estado.usuario,
    })}</div>`;

// ------------------------------------------------------------
// Tutores del paciente en la ficha (CU08 / RN-08)
// ------------------------------------------------------------
async function cargarTutoresFicha(idPaciente) {
    const contenedor = $('ficha-tutores');
    if (!contenedor) {
        return;
    }
    renderizar(contenedor, bloqueCargando(1));
    try {
        const todos = await tutores.listar();
        if (estado.fichaId !== idPaciente) {
            return;
        }
        const delPaciente = todos.flatMap((tutor) => {
            const relaciones = (tutor.relaciones || []).filter((r) => r.paciente?.id === idPaciente && r.activo !== false);
            return relaciones.map((r) => ({
                ...tutor,
                idRelacion: r.id,
                parentesco: r.parentesco?.nombre ?? 'Tutor/a',
                esPrincipal: Boolean(r.responsable_principal),
            }));
        });

        if (delPaciente.length === 0) {
            renderizar(contenedor, html`<p class="eg-ficha__vacio text-muted mb-0">${icono('info')}Sin tutores registrados aún.</p>`);
            return;
        }

        const principales = delPaciente.filter(t => t.esPrincipal);
        renderizar(contenedor, html`
            <div class="eg-tutores-lista">
                ${delPaciente.map((t) => html`
                    <div class="p-2 mb-2 rounded bg-light border">
                        <div class="d-flex align-items-center justify-content-between mb-1">
                            <span class="fw-bold">${t.nombre} ${t.apellido}</span>
                            <span class="badge bg-secondary text-white">${t.parentesco}</span>
                        </div>
                        ${t.esPrincipal ? html`
                            <div class="mb-2">
                                <span class="eg-chip eg-chip--ok">${icono('star')}Responsable Principal</span>
                            </div>` : ''}
                        <dl class="ficha-dato row g-0 mb-2 small">
                            ${t.dni ? html`<div class="col-6"><dt>DNI</dt><dd>${t.dni}</dd></div>` : ''}
                            ${t.telefono ? html`<div class="col-6"><dt>Teléfono</dt><dd><a href="tel:${t.telefono}">${t.telefono}</a></dd></div>` : ''}
                            ${t.movil ? html`<div class="col-6"><dt>Móvil</dt><dd><a href="tel:${t.movil}">${t.movil}</a></dd></div>` : ''}
                            ${t.mail ? html`<div class="col-12"><dt>Mail</dt><dd>${enlaceMail(t.mail)}</dd></div>` : ''}
                            ${t.domicilio ? html`<div class="col-12"><dt>Domicilio</dt><dd>${t.domicilio}</dd></div>` : ''}
                        </dl>
                        ${esProfesional(estado.usuario) ? html`
                            <div class="d-flex flex-wrap justify-content-end gap-1 pt-1 border-top">
                                ${!t.esPrincipal && principales.length === 1 ? html`
                                    <button type="button" class="btn btn-sm btn-outline-primary py-0 px-2"
                                            data-accion="reemplazar-principal" data-principal-id="${principales[0].idRelacion}"
                                            data-relacion-id="${t.idRelacion}" data-tutor-nombre="${t.nombre} ${t.apellido}">
                                        ${icono('star')}Designar principal
                                    </button>` : ''}
                                <button type="button" class="btn btn-sm btn-outline-secondary py-0 px-2 d-inline-flex align-items-center gap-1"
                                        data-accion="editar-tutor"
                                        data-tutor-id="${t.id}"
                                        data-tutor-nombre="${t.nombre}"
                                        data-tutor-apellido="${t.apellido}"
                                        data-tutor-telefono="${t.telefono ?? ''}"
                                        data-tutor-movil="${t.movil ?? ''}"
                                        data-tutor-mail="${t.mail ?? ''}"
                                        data-tutor-domicilio="${t.domicilio ?? ''}">
                                    ${icono('edit')}Editar
                                </button>
                                ${!t.esPrincipal ? html`
                                    <button type="button" class="btn btn-sm btn-outline-danger py-0 px-2 d-inline-flex align-items-center gap-1"
                                            data-accion="desvincular-tutor"
                                            data-relacion-id="${t.idRelacion}"
                                            data-tutor-nombre="${t.nombre} ${t.apellido}">
                                        ${icono('person_remove')}Desvincular
                                    </button>` : ''}
                            </div>
                        ` : ''}
                    </div>`)}
            </div>`);
    } catch (error) {
        if (estado.fichaId === idPaciente) {
            renderizar(contenedor, html`<p class="eg-ficha__vacio text-muted mb-0">${icono('error')}No se pudieron cargar los tutores.</p>`);
        }
    }
}

const turnosCancelablesFicha = () => {
    if (!tienePermiso(estado.usuario, PERMISO.TURNOS_EDITAR)) {
        return [];
    }
    return (estado.turnosFicha?.proximos || []).filter((t) => esTurnoCancelable(t, estado.usuario));
};

function ordenarSeleccionadosFicha() {
    return [...estado.seleccionadosFicha.values()].sort(
        (a, b) => `${a.fecha} ${a.hora}`.localeCompare(`${b.fecha} ${b.hora}`) || a.id_turno - b.id_turno
    );
}

function reconciliarSeleccionFicha() {
    const cancelables = turnosCancelablesFicha();
    if (estado.seleccionadosFicha.size > 0) {
        const cancelablesPorId = new Map(cancelables.map((t) => [t.id_turno, t]));
        for (const [tid] of estado.seleccionadosFicha) {
            const vigente = cancelablesPorId.get(tid);
            if (!vigente) {
                estado.seleccionadosFicha.delete(tid);
            } else {
                estado.seleccionadosFicha.set(tid, vigente);
            }
        }
    }
    if (cancelables.length === 0) {
        estado.modoSeleccionFicha = false;
        estado.seleccionadosFicha.clear();
    }
    return cancelables;
}

function sincronizarCasillasFicha() {
    $('ficha-turnos')?.querySelectorAll?.('[data-seleccion-turno]')?.forEach((casilla) => {
        const id = Number(casilla.dataset.seleccionTurno);
        const marcado = !casilla.disabled && estado.seleccionadosFicha.has(id);
        casilla.checked = marcado;
        casilla.closest?.('.eg-turno')?.classList?.toggle('is-selected', marcado);
    });
}

function actualizarBarraSeleccionFicha() {
    const cancelables = turnosCancelablesFicha();
    const n = estado.seleccionadosFicha.size;
    const todosMarcados = cancelables.length > 0 && cancelables.every((t) => estado.seleccionadosFicha.has(t.id_turno));

    const btnModo = $('btn-ficha-modo-cancelacion');
    if (btnModo) {
        btnModo.setAttribute('aria-pressed', String(estado.modoSeleccionFicha));
        const span = btnModo.querySelector('span:last-child');
        if (span) span.textContent = estado.modoSeleccionFicha ? 'Salir de selección' : 'Cancelar varios';
    }

    const contador = $('ficha-seleccion-contador');
    if (contador) {
        contador.textContent = n === 1 ? '1 turno seleccionado' : `${n} turnos seleccionados`;
    }

    const btnTodo = $('btn-ficha-seleccionar-todo');
    if (btnTodo) {
        btnTodo.disabled = cancelables.length === 0;
        btnTodo.setAttribute('aria-pressed', String(todosMarcados));
        btnTodo.textContent = todosMarcados ? 'Deseleccionar todo' : `Seleccionar todo (${cancelables.length})`;
    }

    const btnCancelar = $('btn-ficha-cancelar-seleccionados');
    if (btnCancelar) {
        btnCancelar.disabled = n === 0;
        const span = btnCancelar.querySelector('span:last-child');
        if (span) span.textContent = `Cancelar seleccionados (${n})`;
    }
}

function alternarSeleccionTodoFicha() {
    const cancelables = turnosCancelablesFicha();
    if (cancelables.length === 0) {
        actualizarBarraSeleccionFicha();
        return;
    }
    const todosMarcados = cancelables.every((t) => estado.seleccionadosFicha.has(t.id_turno));
    if (todosMarcados) {
        for (const t of cancelables) {
            estado.seleccionadosFicha.delete(t.id_turno);
        }
    } else {
        for (const t of cancelables) {
            estado.seleccionadosFicha.set(t.id_turno, t);
        }
    }
    sincronizarCasillasFicha();
    actualizarBarraSeleccionFicha();
}

function limpiarSeleccionFicha({ salirDeModo = false, redibujar = false } = {}) {
    estado.seleccionadosFicha.clear();
    if (salirDeModo) {
        estado.modoSeleccionFicha = false;
    }
    sincronizarCasillasFicha();
    if (redibujar && estado.turnosFicha) {
        renderizarTurnosFicha();
    } else {
        actualizarBarraSeleccionFicha();
    }
}

function renderizarTurnosFicha() {
    const contenedor = $('ficha-turnos');
    if (!contenedor || !estado.turnosFicha) {
        return;
    }
    const { proximos, anteriores } = estado.turnosFicha;
    const cancelables = reconciliarSeleccionFicha();
    const n = estado.seleccionadosFicha.size;
    const todosMarcados = cancelables.length > 0 && cancelables.every((t) => estado.seleccionadosFicha.has(t.id_turno));
    const mostrarModo = estado.modoSeleccionFicha && cancelables.length > 0;

    renderizar(contenedor, html`
        <div class="eg-ficha__subhead">
            <h4 class="eg-ficha__subtitulo">Próximos turnos</h4>
            ${cancelables.length > 0 && html`
                <button type="button" class="eg-btn eg-btn--sm" id="btn-ficha-modo-cancelacion" aria-pressed="${estado.modoSeleccionFicha}">
                    ${icono('checklist')}<span>${estado.modoSeleccionFicha ? 'Salir de selección' : 'Cancelar varios'}</span>
                </button>`}
        </div>
        ${mostrarModo && html`
            <div class="eg-seleccion-panel eg-seleccion-panel--ficha" id="barra-ficha-seleccion">
                <div class="eg-seleccion-panel__bar">
                    <div class="eg-seleccion-panel__info">
                        <span class="ms text-primary" aria-hidden="true">checklist</span>
                        <div>
                            <strong id="ficha-seleccion-contador" aria-live="polite">${n === 1 ? '1 turno seleccionado' : `${n} turnos seleccionados`}</strong>
                            <p class="small text-muted mb-0">Elegí los próximos turnos cancelables de este paciente para cancelarlos juntos.</p>
                        </div>
                    </div>
                    <div class="eg-seleccion-panel__actions">
                        <button type="button" class="eg-btn eg-btn--sm" id="btn-ficha-seleccionar-todo" aria-pressed="${todosMarcados}">
                            ${todosMarcados ? 'Deseleccionar todo' : `Seleccionar todo (${cancelables.length})`}
                        </button>
                        <button type="button" class="eg-btn eg-btn--sm eg-btn--danger" id="btn-ficha-cancelar-seleccionados" ?disabled="${n === 0}">
                            ${icono('event_busy')}<span>Cancelar seleccionados (${n})</span>
                        </button>
                    </div>
                </div>
            </div>`}
        ${proximos.length > 0
            ? listaTurnosFicha(proximos, { seleccionable: mostrarModo })
            : html`<p class="eg-ficha__vacio">No tiene turnos próximos agendados.</p>`}

        ${anteriores.length > 0 && html`
            <div class="mt-4 pt-3 border-top">
                <h4 class="eg-ficha__subtitulo">Turnos anteriores</h4>
                ${listaTurnosFicha(anteriores)}
            </div>`}`);
}

async function cancelarSeleccionadosFicha() {
    const btn = $('btn-ficha-cancelar-seleccionados');
    if (!btn || btn.disabled) return;

    const elegidos = ordenarSeleccionadosFicha();
    if (elegidos.length === 0) {
        actualizarBarraSeleccionFicha();
        return;
    }

    const invalidos = elegidos.filter((t) => !esTurnoCancelable(t, estado.usuario));
    if (invalidos.length > 0) {
        for (const inv of invalidos) {
            estado.seleccionadosFicha.delete(inv.id_turno);
        }
        sincronizarCasillasFicha();
        actualizarBarraSeleccionFicha();
        notificar('Uno o más turnos seleccionados ya no pueden cancelarse. Revisá la selección.', 'error');
        return;
    }

    if (elegidos.length > MAX_CANCELACION_MULTIPLE) {
        notificar(`Podés cancelar hasta ${MAX_CANCELACION_MULTIPLE} turnos por operación. Reducí la selección e intentá de nuevo.`, 'error');
        return;
    }

    const n = elegidos.length;
    const aceptado = await confirmar({
        titulo: n === 1 ? '¿Cancelar el turno seleccionado?' : `¿Cancelar los ${n} turnos seleccionados?`,
        mensaje: html`
            <p class="mb-2">Se pasarán a estado <strong>Cancelado</strong> sin eliminarse del historial (${n} ${n === 1 ? 'turno' : 'turnos'}):</p>
            <ul class="eg-seleccion-confirm-list mb-0 ps-3">${elegidos.map((t) => html`
                <li><strong>${formatearFecha(t.fecha)} · ${formatearHora(t.hora)} hs</strong>${!esProfesional(estado.usuario) ? ` (${t.profesional ? nombreCompleto(t.profesional) : 'Sin profesional'})` : ''}</li>`)}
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
        estado.seleccionadosFicha.clear();
        estado.modoSeleccionFicha = false;
        notificar(cantidad === 1 ? 'Se canceló 1 turno.' : `Se cancelaron ${cantidad} turnos.`);
        await Promise.all([historialClinico.recargar(), cargarTurnosFicha(), cargarProximos().then(mostrarListado)]);
    } catch (error) {
        notificarError(error);
    } finally {
        if (btn.dataset.contenidoOriginal !== undefined) {
            botonCargando(btn, false);
        }
        actualizarBarraSeleccionFicha();
    }
}

// silencioso: sin el "cargando" (para la actualización automática con la hora)
async function cargarTurnosFicha({ silencioso = false } = {}) {
    const contenedor = $('ficha-turnos');
    const id = estado.fichaId;
    if (!contenedor || !id) {
        return;
    }
    if (!silencioso) {
        renderizar(contenedor, bloqueCargando(2));
    }
    try {
        const delPaciente = (await obtenerTurnos()).filter((t) => t.paciente_id === id);
        if (estado.fichaId !== id) {
            return;
        }
        const proximos = delPaciente.filter((t) => estaActivo(t) && !yaEmpezo(t));
        // Los más recientes primero
        const anteriores = delPaciente.filter((t) => !proximos.includes(t)).reverse();

        if (estado.fichaId !== id) {
            return;
        }

        estado.turnosFicha = { pacienteId: id, proximos, anteriores };
        renderizarTurnosFicha();
    } catch (error) {
        if (estado.fichaId === id) {
            mostrarError(contenedor, error, () => cargarTurnosFicha());
        }
    }
}

function prepararTurnosFicha() {
    if (!tienePermiso(estado.usuario, PERMISO.TURNOS_VER)) {
        return;
    }
    estado.acciones = prepararTurnos({
        usuario: estado.usuario,
        // La ficha y el "próximo turno" de la tabla
        alCambiar: () => Promise.all([historialClinico.recargar(), cargarTurnosFicha(), cargarProximos().then(mostrarListado)]),
        focoTrasCambio: () => $('ficha-turnos-titulo'),
    });
    estado.acciones.escuchar($('ficha-cuerpo'));
    // Con la pantalla abierta: la ficha y el "próximo turno" de la tabla se actualizan
    // solos cuando un turno empieza o termina
    actualizarConLaHora({
        zonas: () => [$('ficha-turnos'), $('pacientes-cuerpo')],
        redibujar: () => Promise.all([cargarTurnosFicha({ silencioso: true }), cargarProximos().then(mostrarListado)]),
    });
    $('ficha-paciente')?.addEventListener('hidden.bs.modal', () => {
        estado.modoSeleccionFicha = false;
        estado.seleccionadosFicha.clear();
        estado.turnosFicha = null;
    });
    $('ficha-cuerpo').addEventListener('click', (evento) => {
        const paciente = estado.todos.find((p) => p.id_paciente === estado.fichaId);
        if (paciente && evento.target.closest('[data-accion="agendar-paciente"]')) {
            estado.acciones.abrirNuevo({ paciente });
            return;
        }
        if (evento.target.closest('#btn-ficha-modo-cancelacion')) {
            if (estado.modoSeleccionFicha) {
                limpiarSeleccionFicha({ salirDeModo: true, redibujar: true });
            } else if (turnosCancelablesFicha().length > 0) {
                estado.modoSeleccionFicha = true;
                renderizarTurnosFicha();
            }
            return;
        }
        if (evento.target.closest('#btn-ficha-seleccionar-todo')) {
            alternarSeleccionTodoFicha();
            return;
        }
        if (evento.target.closest('#btn-ficha-cancelar-seleccionados')) {
            cancelarSeleccionadosFicha();
        }
    });
    $('ficha-cuerpo').addEventListener('change', (evento) => {
        const casilla = evento.target.closest?.('[data-seleccion-turno]');
        if (!casilla) return;
        const id = Number(casilla.dataset.seleccionTurno);
        const turno = (estado.turnosFicha?.proximos || []).find((t) => t.id_turno === id);
        if (casilla.checked && turno && tienePermiso(estado.usuario, PERMISO.TURNOS_EDITAR) && esTurnoCancelable(turno, estado.usuario)) {
            estado.seleccionadosFicha.set(id, turno);
            casilla.closest?.('.eg-turno')?.classList?.add('is-selected');
        } else {
            casilla.checked = false;
            estado.seleccionadosFicha.delete(id);
            casilla.closest?.('.eg-turno')?.classList?.remove('is-selected');
        }
        actualizarBarraSeleccionFicha();
    });
}

// ------------------------------------------------------------
// Eventos
// ------------------------------------------------------------
function cambiarFiltros(cambios) {
    Object.assign(estado.filtros, cambios, { page: 1 });
    mostrarListado();
}

function prepararEventos() {
    $('ficha-cuerpo')?.addEventListener('click', (evento) => {
        const btnReasignar = evento.target.closest('[data-accion="reasignar-paciente"]');
        if (btnReasignar && estado.fichaId) {
            const p = estado.todos.find((pac) => pac.id_paciente === estado.fichaId);
            if (p) {
                abrirReasignacionPaciente(p);
            }
            return;
        }
        const btnEstado = evento.target.closest('[data-accion="cambiar-estado-paciente"]');
        if (btnEstado && estado.fichaId) {
            const p = estado.todos.find((pac) => pac.id_paciente === estado.fichaId);
            if (p) {
                cambiarEstadoPaciente(p, btnEstado);
            }
        }
    });

    const formulario = $('filtros-pacientes');
    const busqueda = $('filtro-q');
    const cud = $('filtro-cud');
    const orden = $('filtro-orden');
    const selEstado = $('filtro-estado');
    const selOS = $('filtro-obra-social');
    const altaDesde = $('filtro-alta-desde');
    const altaHasta = $('filtro-alta-hasta');

    busqueda.value = estado.filtros.q;
    cud.value = estado.filtros.cud;
    orden.value = estado.filtros.orden;
    if (selEstado) selEstado.value = estado.filtros.estado;
    if (selOS) selOS.value = estado.filtros.obraSocial;
    if (altaDesde) altaDesde.value = estado.filtros.altaDesde;
    if (altaHasta) altaHasta.value = estado.filtros.altaHasta;

    selEstado?.addEventListener('change', () => cambiarFiltros({ estado: selEstado.value }));
    selOS?.addEventListener('change', () => cambiarFiltros({ obraSocial: selOS.value }));
    altaDesde?.addEventListener('change', () => cambiarFiltros({ altaDesde: altaDesde.value }));
    altaHasta?.addEventListener('change', () => cambiarFiltros({ altaHasta: altaHasta.value }));

    const buscar = demorar(() => {
        cambiarFiltros({ q: busqueda.value });
        if (esProfesional(estado.usuario)) {
            cargarListado(busqueda.value.trim());
        }
    }, 250);
    busqueda.addEventListener('input', () => {
        if (esProfesional(estado.usuario)) estado.peticionListado++;
        buscar();
    });
    cud.addEventListener('change', () => cambiarFiltros({ cud: cud.value }));
    orden.addEventListener('change', () => cambiarFiltros({ orden: orden.value }));
    formulario.addEventListener('submit', (evento) => {
        evento.preventDefault();
        if (esProfesional(estado.usuario)) estado.peticionListado++;
        buscar();
    });
    formulario.addEventListener('reset', () => {
        if (esProfesional(estado.usuario)) estado.peticionListado++;
        // El reset del navegador vacía los campos después de este evento
        setTimeout(() => {
            cambiarFiltros({ q: '', cud: '', orden: 'apellido', estado: '', obraSocial: '', altaDesde: '', altaHasta: '' });
            if (esProfesional(estado.usuario)) {
                cargarListado();
            }
        });
    });

    prepararPaginacion($('pacientes-paginacion'), (cambio) => {
        estado.filtros.page += cambio;
        mostrarListado();
    });

    // Botón del aviso de CUD: filtra (vencidos y por vencer, el más urgente primero) o vuelve a todos
    $('aviso-cud').addEventListener('click', (evento) => {
        const boton = evento.target.closest('[data-accion]');
        if (!boton) {
            return;
        }
        const soloAlerta = boton.dataset.accion === 'ver-alerta';
        cud.value = soloAlerta ? ALERTA : '';
        orden.value = soloAlerta ? 'cud' : 'apellido';
        cambiarFiltros({ cud: cud.value, orden: orden.value });
        // El botón se redibuja: el foco pasa al mismo lugar, con el texto nuevo
        $('aviso-cud').querySelector('[data-accion]')?.focus();
    });

    $('pacientes-cuerpo').addEventListener('click', (evento) => {
        const fila = evento.target.closest('[data-paciente-id]');
        if (fila) {
            abrirFicha(Number(fila.dataset.pacienteId));
        }
    });

    $('ficha-paciente').addEventListener('hidden.bs.modal', (evento) => {
        // Solo cuando se cierra la ficha (no un modal abierto encima, como "Agendar turno")
        if (evento.target !== $('ficha-paciente')) {
            return;
        }
        historialClinico.cerrar();
        const id = estado.fichaId;
        estado.fichaId = null;
        guardarEstadoEnUrl();
        // La ficha se abre por código: Bootstrap no devuelve el foco solo
        document.querySelector(`[data-paciente-id="${id}"] [data-accion="ver-ficha"]`)?.focus();
    });
}

function prepararGestionTutores() {
    const modalAgregar = () => window.bootstrap.Modal.getOrCreateInstance($('modal-agregar-tutor'));
    const modalEditar = () => window.bootstrap.Modal.getOrCreateInstance($('modal-editar-tutor'));
    const formAgregar = $('form-agregar-tutor');
    const erroresAgregar = $('form-agregar-tutor-errores');
    const formEditar = $('form-editar-tutor');
    let mailTutorOriginal = null;
    let domicilioTutorOriginal = null;
    let nombresTutorOriginales = {};
    const erroresEditar = $('form-editar-tutor-errores');

    if (!formAgregar || !formEditar) {
        return;
    }

    let tutoresDisponibles = null;

    async function sugerirTutoresAgregar(texto) {
        if (tutoresDisponibles === null) {
            tutoresDisponibles = await tutores.listar();
        }
        const t = texto.trim();
        if (!t) return [];

        const idPacienteActual = estado.fichaId;

        return tutoresDisponibles
            .filter((item) => {
                const yaEsTutor = (item.relaciones || []).some(
                    (r) => r.paciente?.id === idPacienteActual && r.activo !== false
                );
                if (yaEsTutor) return false;

                const nom = item.nombre || '';
                const ape = item.apellido || '';
                const dni = String(item.dni || '');
                return coincideBusqueda([nom, ape, dni], t);
            })
            .map((item) => {
                const pacientesRel = (item.relaciones || [])
                    .map((r) => r.paciente)
                    .filter(Boolean)
                    .map((p) => `${p.apellido}, ${p.nombre}`)
                    .join(', ');

                const detallePartes = [];
                if (item.dni) detallePartes.push(`DNI ${item.dni}`);
                if (pacientesRel) detallePartes.push(`Tutor de: ${pacientesRel}`);

                return {
                    valor: item.id,
                    texto: `${item.nombre} ${item.apellido}`.trim(),
                    detalle: detallePartes.join(' · '),
                    tutor: item,
                };
            });
    }

    const comboboxAddTutor = crearCombobox($('add-tutor-nombre'), {
        buscar: sugerirTutoresAgregar,
        textoLibre: true,
        minimo: 1,
        mensajeVacio: 'No se encontraron tutores con ese nombre o DNI.',
        alElegir: (opcion) => {
            if (opcion && opcion.tutor) {
                const t = opcion.tutor;
                $('add-tutor-nombre').value = t.nombre || '';
                $('add-tutor-apellido').value = t.apellido || '';
                $('add-tutor-dni').value = t.dni || '';
                for (const campo of ['telefono', 'movil', 'mail', 'domicilio']) {
                    $('add-tutor-' + campo).value = t[campo] || '';
                }
                $('form-agregar-tutor')?.dispatchEvent?.(new CustomEvent('eduges:sincronizar-campos'));

                const selectParentesco = $('add-tutor-parentesco');
                const primerParentesco = (t.relaciones || [])[0]?.parentesco?.id;
                if (primerParentesco && !selectParentesco.value) {
                    selectParentesco.value = primerParentesco;
                }
                selectParentesco.focus();
            }
        },
    });

    function cargarParentescosModal(select) {
        return cargarParentescos(select, $('add-tutor-parentesco-aviso'), $('add-tutor-parentesco-reintentar'));
    }

    // Al cerrar modales hijos, mantener scroll en la ficha
    $('modal-agregar-tutor').addEventListener('hidden.bs.modal', () => {
        comboboxAddTutor.limpiar();
        if ($('ficha-paciente').classList.contains('show')) {
            document.body.classList.add('modal-open');
        }
    });
    $('modal-editar-tutor').addEventListener('hidden.bs.modal', () => {
        if ($('ficha-paciente').classList.contains('show')) {
            document.body.classList.add('modal-open');
        }
    });

    ['add-tutor-nombre', 'add-tutor-apellido', 'edit-tutor-nombre', 'edit-tutor-apellido'].forEach((id) => {
        const input = $(id);
        if (input) {
            input.addEventListener('blur', () => {
                if (input.value.trim()) {
                    input.value = capitalizar(input.value);
                }
            });
        }
    });

    formAgregar.addEventListener('submit', (evento) => {
        evento.preventDefault();
        const campo = (nom) => formAgregar.elements[nom]?.value?.trim() ?? '';
        const datos = {
            nombre: capitalizar(campo('nombre')),
            apellido: capitalizar(campo('apellido')),
            dni: formAgregar.elements.dni.value,
            parentesco_id: Number(campo('parentesco_id')) || null,
            telefono: campo('telefono'),
            movil: campo('movil') || null,
            mail: campo('mail'),
            domicilio: campo('domicilio'),
            paciente_id: estado.fichaId,
            responsable_principal: false,
        };

        const errores = {};
        for (const campo of ['nombre', 'apellido']) {
            const error = validarNombrePersonal(datos[campo], campo);
            if (error) errores[campo] = [error];
        }
        if (!datos.dni) errores.dni = ['Indicá el DNI.'];
        else if (!/^[0-9]{7,8}$/.test(datos.dni)) errores.dni = ['El DNI debe tener 7 u 8 números, sin puntos.'];
        if ($('add-tutor-parentesco').disabled || !datos.parentesco_id) errores.parentesco_id = ['Seleccioná el parentesco.'];
        Object.assign(errores, validarCamposPreventivos(datos, {
            telefono: { max: 30 },
            movil: { max: 30 },
            mail: { requerido: true, max: 150, tipo: 'email', mensajeRequerido: 'Indicá el mail.' },
            domicilio: { requerido: true, max: 225, mensajeRequerido: 'Indicá el domicilio.' },
        }));
        if (errorDomicilio(datos.domicilio)) errores.domicilio = [errorDomicilio(datos.domicilio)];

        if (typeof tutoresDisponibles !== 'undefined' && tutoresDisponibles?.some(t => String(t.dni) === datos.dni)) {
            for (const campo of ['nombre', 'apellido', 'telefono', 'movil', 'mail', 'domicilio']) {
                delete errores[campo];
                delete datos[campo];
            }
        }

        guardar({
            formulario: formAgregar,
            contenedorErrores: erroresAgregar,
            boton: $('btn-guardar-nuevo-tutor'),
            errores,
            enviar: () => tutores.crear(datos),
            mensajeExito: 'Tutor agregado correctamente al paciente.',
            modal: modalAgregar,
            alGuardar: () => cargarTutoresFicha(estado.fichaId),
        });
    });

    formEditar.addEventListener('submit', (evento) => {
        evento.preventDefault();
        const campo = (nom) => formEditar.elements[nom]?.value?.trim() ?? '';
        const idTutor = Number(campo('tutor_id'));
        const datos = {
            nombre: capitalizar(campo('nombre')),
            apellido: capitalizar(campo('apellido')),
            telefono: campo('telefono') || null,
            movil: campo('movil') || null,
            mail: campo('mail'),
            domicilio: campo('domicilio'),
        };

        if (campo('telefono') === formEditar.elements.telefono?.dataset?.original) {
            delete datos.telefono;
        }
        if (campo('movil') === formEditar.elements.movil?.dataset?.original) {
            delete datos.movil;
        }

        const errores = {};
        for (const campo of ['nombre', 'apellido']) {
            const error = validarNombrePersonal(datos[campo], campo);
            if (error) errores[campo] = [error];
        }
        if (datos.mail === mailTutorOriginal) {
            delete datos.mail;
        }
        if (datos.domicilio === domicilioTutorOriginal) {
            delete datos.domicilio;
        } else if (errorDomicilio(datos.domicilio)) {
            errores.domicilio = [errorDomicilio(datos.domicilio)];
        }
        const erroresContacto = validarCamposPreventivos(datos, {
            telefono: { max: 30 },
            movil: { max: 30 },
            mail: { requerido: true, max: 150, tipo: 'email', mensajeRequerido: 'Indicá el mail.' },
            domicilio: { requerido: true, max: 225, mensajeRequerido: 'Indicá el domicilio.' },
        });
        for (const [k, v] of Object.entries(erroresContacto)) {
            if (!errores[k]) errores[k] = v;
        }

        for (const campo of ['nombre', 'apellido']) {
            if (datos[campo] === nombresTutorOriginales[campo]) {
                delete datos[campo];
                delete errores[campo];
            } else {
                const error = validarNombrePersonal(datos[campo], campo);
                if (error) errores[campo] = [error];
            }
        }

        guardar({
            formulario: formEditar,
            contenedorErrores: erroresEditar,
            boton: $('btn-guardar-editar-tutor'),
            errores,
            enviar: () => tutores.actualizar(idTutor, datos),
            mensajeExito: 'Datos del tutor actualizados correctamente.',
            modal: modalEditar,
            alGuardar: () => cargarTutoresFicha(estado.fichaId),
        });
    });

    let reemplazandoPrincipal = false;
    $('ficha-paciente').addEventListener('click', async (evento) => {
        const btnPrincipal = evento.target.closest('[data-accion="reemplazar-principal"]');
        if (btnPrincipal) {
            if (reemplazandoPrincipal) return;
            const pacienteId = estado.fichaId;
            reemplazandoPrincipal = true;
            btnPrincipal.disabled = true;
            try {
                const aceptado = await confirmar({
                    titulo: '¿Reemplazar al responsable principal?',
                    mensaje: `${btnPrincipal.dataset.tutorNombre} será el nuevo responsable principal. El anterior quedará vinculado como tutor secundario.`,
                    textoAceptar: 'Designar principal',
                });
                if (!aceptado || estado.fichaId !== pacienteId) return;
                await tutores.reemplazarPrincipal(Number(btnPrincipal.dataset.principalId), Number(btnPrincipal.dataset.relacionId));
                notificar('Se reemplazó al responsable principal.');
                if (estado.fichaId === pacienteId) await cargarTutoresFicha(pacienteId);
            } catch (error) {
                notificarError(error);
            } finally {
                reemplazandoPrincipal = false;
                btnPrincipal.disabled = false;
            }
            return;
        }
        const btnAgregar = evento.target.closest('[data-accion="agregar-tutor"]');
        if (btnAgregar) {
            $('agregar-tutor-informacion').textContent = esAdministrador(estado.usuario)
                ? 'Podés vincular un tutor existente conservando sus datos registrados; este formulario no los sobrescribe.'
                : 'Si el DNI ya está registrado, se vincula al tutor autorizado sin cambiar sus datos. Para modificarlos, usá Editar. Si pertenece a otro profesional y todavía no está vinculado a tus pacientes, solicitá la vinculación a Administración.';
            formAgregar.reset();
            comboboxAddTutor.limpiar();
            tutoresDisponibles = null;
            cargarParentescosModal($('add-tutor-parentesco'));
            erroresAgregar.innerHTML = '';
            $('add-tutor-paciente-id').value = estado.fichaId;
            modalAgregar().show();
            return;
        }

        const btnEditar = evento.target.closest('[data-accion="editar-tutor"]');
        if (btnEditar) {
            formEditar.reset();
            erroresEditar.innerHTML = '';
            $('edit-tutor-id').value = btnEditar.dataset.tutorId;
            $('edit-tutor-nombre').value = btnEditar.dataset.tutorNombre;
            $('edit-tutor-apellido').value = btnEditar.dataset.tutorApellido;
            nombresTutorOriginales = {
                nombre: capitalizar($('edit-tutor-nombre').value.trim()),
                apellido: capitalizar($('edit-tutor-apellido').value.trim()),
            };
            $('edit-tutor-telefono').value = btnEditar.dataset.tutorTelefono;
            $('edit-tutor-telefono').dataset.original = $('edit-tutor-telefono').value.trim();
            $('edit-tutor-movil').value = btnEditar.dataset.tutorMovil;
            $('edit-tutor-movil').dataset.original = $('edit-tutor-movil').value.trim();
            $('edit-tutor-mail').value = btnEditar.dataset.tutorMail;
            mailTutorOriginal = $('edit-tutor-mail').value.trim();
            $('edit-tutor-domicilio').value = btnEditar.dataset.tutorDomicilio;
            domicilioTutorOriginal = $('edit-tutor-domicilio').value.trim();
            modalEditar().show();
            return;
        }

        const btnDesvincular = evento.target.closest('[data-accion="desvincular-tutor"]');
        if (btnDesvincular) {
            const idRelacion = Number(btnDesvincular.dataset.relacionId);
            const nombre = btnDesvincular.dataset.tutorNombre;
            const confirmado = await confirmar({
                titulo: '¿Desvincular tutor?',
                mensaje: `¿Estás seguro de que querés desvincular a ${nombre} como tutor de este paciente?`,
                textoAceptar: 'Desvincular',
                peligro: true,
            });
            if (!confirmado) {
                return;
            }
            try {
                await tutores.darDeBajaRelacion(idRelacion);
                notificar('El tutor fue desvinculado del paciente.');
                cargarTutoresFicha(estado.fichaId);
            } catch (error) {
                notificarError(error);
            }
        }
    });
}

// Solo un profesional da de alta pacientes desde acá: la API se los asigna a él
function prepararAlta() {
    const usuario = estado.usuario;
    if (!esProfesional(usuario) || !tienePermiso(usuario, PERMISO.PACIENTES_EDITAR)) {
        return;
    }
    const abrirNuevoPaciente = prepararFormularioPaciente({
        alGuardar: async (creado) => {
            if (await cargarListado()) {
                abrirFicha(creado.id_paciente);
            }
        },
    });
    const boton = $('btn-nuevo-paciente');
    boton.hidden = false;
    boton.addEventListener('click', abrirNuevoPaciente);
}

// ------------------------------------------------------------
// Inicio
// ------------------------------------------------------------
async function iniciar() {
    // Se lee antes de cargar el listado, que reescribe la URL
    const fichaInicial = enteroDeUrl(new URLSearchParams(window.location.search).get('paciente'));
    prepararEventos();

    try {
        estado.usuario = await obtenerUsuario();
    } catch (error) {
        // 401: api.js ya redirige al login
        if (error.status !== 401) {
            mostrarError($('pacientes-estado'), error, () => window.location.reload());
        }
        return;
    }

    const propios = esProfesional(estado.usuario);
    $('pacientes-subtitulo').textContent = propios ? 'Pacientes asignados a vos' : 'Todos los pacientes del centro';
    $('pacientes-titulo-listado').textContent = propios ? 'Mis pacientes' : 'Pacientes';

    if (!tienePermiso(estado.usuario, PERMISO.PACIENTES_VER)) {
        renderizar($('pacientes-estado'), bloqueVacio('No tenés acceso al listado de pacientes.', 'lock'));
        return;
    }

    if (esAdministrador(estado.usuario)) {
        $('th-profesional')?.classList.remove('d-none');
        $('tabla-pacientes')?.classList.add('eg-table--admin');
    }

    try {
        const obras = await catalogos.obrasSociales();
        const selectOS = $('filtro-obra-social');
        if (selectOS && obras?.length) {
            obras.forEach((os) => {
                const opt = document.createElement('option');
                opt.value = os.id;
                opt.textContent = os.nombre;
                selectOS.appendChild(opt);
            });
            if (estado.filtros.obraSocial) {
                selectOS.value = estado.filtros.obraSocial;
            }
        }
    } catch (eOS) {
        console.warn('No se pudieron precargar obras sociales para filtros:', eOS);
    }

    prepararAlta();
    const editarPaciente = prepararEdicionPaciente({
        alGuardar: (actualizado) => {
            ++estado.peticionListado;
            estado.todos = estado.todos.map(p => p.id_paciente === actualizado.id_paciente
                ? { ...actualizado, cud: estadoCud(actualizado.cud_vencimiento), edad: edad(actualizado.fecha_nacimiento) } : p);
            actualizarConteosCud();
            mostrarListado();
        },
        alCerrar: (id) => { if (id) abrirFicha(id); },
    });
    $('ficha-cuerpo').addEventListener('click', (evento) => {
        if (!evento.target.closest('[data-accion="editar-paciente"]')) return;
        const paciente = estado.todos.find(p => p.id_paciente === estado.fichaId);
        if (!paciente || !esProfesional(estado.usuario)
            || paciente.profesional_responsable?.id !== estado.usuario.profesional?.id) return;
        $('ficha-paciente').addEventListener('hidden.bs.modal', () => editarPaciente(paciente), { once: true });
        panelFicha().hide();
    });
    prepararTurnosFicha();
    prepararGestionTutores();
    prepararReasignacion();
    if (await cargarListado() && fichaInicial) {
        abrirFicha(fichaInicial);
    }
}

iniciar();
