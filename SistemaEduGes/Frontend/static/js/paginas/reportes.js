// ============================================================
// EduGes - Controlador del Módulo de Reportes e Informes
// (templates/reportes.html) - ERS CU11 y CA-04
//
// Reportes consolidados de Turnos, Pacientes y Profesionales.
// Permisos:
//   - Profesional: acceso a Turnos y Pacientes autorizados
//     (el backend acota la consulta a sus turnos y pacientes asignados).
//   - Administrador y SuperAdministrador: acceso total a los 3 reportes.
// ============================================================

import { buscarEnLista, crearCombobox } from '../componentes/combobox.js';
import { catalogos, pacientes, profesionales, reportes, sesiones, tutores } from '../endpoints.js';
import { edad, hoyISO } from '../fechas.js';
import { esProfesional, obtenerUsuario } from '../layout.js';
import { normalizarTexto } from '../texto.js';
import {
    badgeCud,
    bloqueCargando,
    bloqueError,
    bloqueVacio,
    botonCargando,
    enlaceMail,
    enlaceTelefono,
    estadoCud,
    formatearFecha,
    html,
    icono,
    nombreCompleto,
    notificar,
    notificarError,
    renderizar,
} from '../ui.js';

const $ = (id) => document.getElementById(id);

// Estado de la pantalla
const estado = {
    usuario: null,
    esPro: false,
    tipo: 'turnos', // 'turnos' | 'pacientes' | 'profesionales'
    filtros: {},
    resultados: [],
    totalOriginal: 0,
    profesionalesLista: [],
    obrasSocialesLista: [],
    tutoresLista: [],
    cargando: false,
    consulta: 0,
    consultaDetalle: 0,
    detalleSesionActual: null,
    resultadosVigentes: false,
};

// Instancias de combobox para búsqueda reactiva con sugerencias
const combos = {
    turnos: null,
    pacientes: null,
    profesionales: null,
};

let listaPacientesCache = null;
let listaProfesionalesCache = null;
let pacientesTurnosCache = null;

// Solo conserva identidad, nunca los campos clínicos del reporte.
function cachearPacientesTurnos(peticion) {
    const cache = { promesa: null };
    pacientesTurnosCache = cache;
    cache.promesa = peticion.then((respuesta) => {
        const pacientesUnicos = new Map();
        for (const { paciente } of respuesta.resultados || []) {
            if (paciente?.id == null) continue;
            const texto = [paciente.apellido, paciente.nombre].filter(Boolean).join(', ');
            if (texto) pacientesUnicos.set(String(paciente.id), { valor: paciente.id, texto });
        }
        return [...pacientesUnicos.values()];
    });
    // La carga inicial también puede fallar sin que haya una búsqueda pendiente.
    cache.promesa.catch(() => {
        if (pacientesTurnosCache === cache) pacientesTurnosCache = null;
    });
    return cache;
}

async function sugerirPacientesTurnos(texto) {
    const cache = pacientesTurnosCache || cachearPacientesTurnos(reportes.turnos());
    const opciones = await cache.promesa;
    // Una consulta nueva invalida respuestas anteriores todavía en vuelo.
    if (pacientesTurnosCache !== cache) return sugerirPacientesTurnos(texto);
    return buscarEnLista(opciones)(texto);
}

// ============================================================
// Proveedores de sugerencias para autocompletado (Combobox)
// ============================================================
async function obtenerPacientesOpciones() {
    if (!listaPacientesCache) {
        try {
            const todos = await pacientes.listar();
            listaPacientesCache = todos.map((p) => ({
                valor: p.id_paciente,
                texto: `${p.apellido}, ${p.nombre}`,
                detalle: `DNI ${p.dni || 'S/D'}`,
                item: p,
            }));
        } catch (error) {
            console.warn('No se pudieron precargar pacientes para autocompletado:', error);
            throw error;
        }
    }
    return listaPacientesCache;
}

async function sugerirPacientes(texto) {
    if (estado.esPro && estado.tipo === 'pacientes') {
        const respuesta = await reportes.pacientes();
        return buscarEnLista(respuesta.resultados.map((p) => ({
            valor: p.id, texto: `${p.apellido}, ${p.nombre}`,
            detalle: `DNI ${p.dni || 'S/D'}`, item: p,
        })))(texto);
    }
    const opciones = await obtenerPacientesOpciones();
    return buscarEnLista(opciones)(texto);
}

async function obtenerProfesionalesOpciones() {
    if (!listaProfesionalesCache) {
        try {
            const todos = await profesionales.listar();
            listaProfesionalesCache = todos.map((p) => ({
                valor: p.id_profesional,
                texto: `${p.apellido}, ${p.nombre}`,
                detalle: `Matrícula: ${p.matricula || 'S/D'} · ${p.especialidad?.nombre || 'General'}`,
                item: p,
            }));
        } catch (error) {
            console.warn('No se pudieron precargar profesionales para autocompletado:', error);
            throw error;
        }
    }
    return listaProfesionalesCache;
}

async function sugerirProfesionales(texto) {
    const opciones = await obtenerProfesionalesOpciones();
    return buscarEnLista(opciones)(texto);
}

// Búsqueda tolerante a mayúsculas, minúsculas, acentos y signos de puntuación (ej: "Pérez, Lucía")
function coincideBusquedaReporte(campos, busqueda) {
    if (!busqueda || !busqueda.trim()) return true;
    const texto = normalizarTexto(campos.filter(Boolean).join(' '));
    const palabras = normalizarTexto(busqueda)
        .replace(/[,;.]/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
    return palabras.every((palabra) => texto.includes(palabra));
}

// ============================================================
// Inicialización del módulo
// ============================================================
document.addEventListener('DOMContentLoaded', async () => {
    invalidarReporte();
    try {
        estado.usuario = await obtenerUsuario();
        estado.esPro = esProfesional(estado.usuario);

        configurarPermisosYRoles();
        await cargarCatalogos();
        conectarEventos();

        // Carga inicial del reporte activo (por defecto turnos)
        await consultarReporte();
    } catch (error) {
        invalidarReporte();
        notificarError(error);
        renderizar($('reporte-estado'), bloqueError('No se pudo inicializar el módulo de reportes.'));
    }
});

// ============================================================
// Ajuste de interfaz según rol (CU11)
// ============================================================
function configurarPermisosYRoles() {
    if (estado.esPro) {
        // El padrón está limitado por el servidor a pacientes autorizados.
        const tabProfesionales = $('tab-profesionales');
        const labelProfesionales = $('label-tab-profesionales');

        if (tabProfesionales) tabProfesionales.hidden = true;
        if (labelProfesionales) labelProfesionales.style.display = 'none';

        const campoPro = $('campo-turno-profesional');
        if (campoPro) campoPro.hidden = true;

        $('reportes-subtitulo').textContent = 'Tus turnos y pacientes autorizados';
        estado.tipo = 'turnos';
    } else {
        // Administrador o SuperAdministrador: habilitar selector de profesionales
        const campoPro = $('campo-turno-profesional');
        if (campoPro) campoPro.hidden = false;
        $('reportes-subtitulo').textContent = 'Módulo de estadísticas y auditoría institucional';
    }
}

// ============================================================
// Carga de catálogos para filtros
// ============================================================
async function cargarCatalogos() {
    const fallidos = [];
    async function cargar(nombre, proveedor, destinos, etiqueta, guardar) {
        try {
            const lista = await proveedor();
            guardar?.(lista);
            for (const id of destinos) {
                const select = $(id);
                if (!select) continue;
                const valor = select.value;
                renderizar(select, html`<option value="">${etiqueta}</option>${lista.map(
                    (item) => html`<option value="${item.id_profesional ?? item.id}">${item.apellido ? `${item.apellido}, ${item.nombre}` : item.nombre}</option>`
                )}`);
                select.value = valor;
                if (select.value !== valor) invalidarReporte();
            }
        } catch (error) {
            fallidos.push(nombre);
            console.warn(`No se pudo cargar ${nombre}:`, error);
        }
    }
    if (!estado.esPro) {
        await cargar('profesionales', () => profesionales.listar(), ['filtro-turno-profesional'],
            'Todos los profesionales', (lista) => { estado.profesionalesLista = lista; });
        await cargar('especialidades', () => catalogos.especialidades(), ['filtro-profesional-especialidad'],
            'Todas las especialidades');
    }
    await cargar('obras sociales', () => catalogos.obrasSociales(), ['filtro-paciente-obra-social'],
        'Todas las obras sociales', (lista) => { estado.obrasSocialesLista = lista; });
    await cargar('tutores', () => tutores.listar(), ['filtro-turno-tutor', 'filtro-paciente-tutor'],
        'Todos los tutores', (lista) => { estado.tutoresLista = lista; });
    const aviso = $('reportes-catalogos-error');
    aviso.hidden = fallidos.length === 0;
    $('reportes-catalogos-mensaje').textContent = fallidos.length
        ? `No se pudieron cargar: ${fallidos.join(', ')}. Las opciones pueden estar incompletas.` : '';

}

// ============================================================
// Conexión de eventos
// ============================================================
function conectarEventos() {
    $('btn-reintentar-catalogos').addEventListener('click', async () => {
        const boton = $('btn-reintentar-catalogos');
        boton.disabled = true;
        try { await cargarCatalogos(); } finally { boton.disabled = false; }
    });
    // Inicializar comboboxes con sugerencias desplegables al escribir
    const inputTurnosBusqueda = $('filtro-turno-busqueda');
    if (inputTurnosBusqueda) {
        combos.turnos = crearCombobox(inputTurnosBusqueda, {
            buscar: sugerirPacientesTurnos,
            minimo: 1,
            textoLibre: true,
            mensajeVacio: 'No se encontraron pacientes coincidentes.',
            alElegir: (opcion) => {
                if (opcion) {
                    inputTurnosBusqueda.value = opcion.texto;
                    consultarReporte();
                } else {
                    invalidarReporte();
                }
            },
        });
    }

    const inputPacientesQ = $('filtro-paciente-q');
    if (inputPacientesQ) {
        combos.pacientes = crearCombobox(inputPacientesQ, {
            buscar: sugerirPacientes,
            minimo: 1,
            textoLibre: true,
            mensajeVacio: 'No se encontraron pacientes coincidentes.',
            alElegir: (opcion) => {
                if (opcion) {
                    inputPacientesQ.value = opcion.texto;
                    consultarReporte();
                } else {
                    invalidarReporte();
                }
            },
        });
    }

    const inputProfesionalesQ = $('filtro-profesional-q');
    if (inputProfesionalesQ) {
        combos.profesionales = crearCombobox(inputProfesionalesQ, {
            buscar: sugerirProfesionales,
            minimo: 1,
            textoLibre: true,
            mensajeVacio: 'No se encontraron profesionales coincidentes.',
            alElegir: (opcion) => {
                if (opcion) {
                    inputProfesionalesQ.value = opcion.texto;
                    consultarReporte();
                } else {
                    invalidarReporte();
                }
            },
        });
    }

    // Cambio de pestaña (Tipo de reporte)
    document.querySelectorAll('input[name="tipo_reporte"]').forEach((radio) => {
        radio.addEventListener('change', async (e) => {
            estado.tipo = e.target.value;
            actualizarVisibilidadFiltros();
            await consultarReporte();
        });
    });

    // Envío del formulario de filtros
    $('filtros-reporte').addEventListener('submit', async (e) => {
        e.preventDefault();
        await consultarReporte();
    });

    // Los datos visibles solo son vigentes para los filtros consultados.
    for (const evento of ['input', 'change']) {
        $('filtros-reporte').addEventListener(evento, () => {
            invalidarReporte();
            renderizar($('reporte-estado'), bloqueVacio('Aplicá los filtros para actualizar el reporte.', 'search'));
        });
    }

    // Botón limpiar filtros
    $('btn-limpiar-filtros').addEventListener('click', async () => {
        $('filtros-reporte').reset();
        combos.turnos?.limpiar();
        combos.pacientes?.limpiar();
        combos.profesionales?.limpiar();
        await consultarReporte();
    });

    // Botón Imprimir / Guardar en PDF
    $('btn-imprimir').addEventListener('click', () => {
        if (!estado.resultadosVigentes || estado.cargando) return;
        document.body?.classList?.remove('eg-print-sesion-modal');
        actualizarMembreteImpresion();
        window.print();
    });

    // Botón Imprimir / Guardar en PDF dentro del detalle de sesión clínica
    $('btn-imprimir-detalle-sesion')?.addEventListener('click', () => {
        const btnImprimirDetalle = $('btn-imprimir-detalle-sesion');
        if (!btnImprimirDetalle || btnImprimirDetalle.disabled || !estado.detalleSesionActual) return;
        const limpiarModoDetalle = () => {
            document.body?.classList?.remove('eg-print-sesion-modal');
        };
        window.addEventListener('afterprint', limpiarModoDetalle, { once: true });
        document.body?.classList?.add('eg-print-sesion-modal');
        window.print();
    });

    // Botón Exportar CSV
    $('btn-exportar-csv').addEventListener('click', () => {
        if (!estado.resultadosVigentes || estado.cargando) return;
        exportarCSV(estado.tipo, estado.resultados);
    });

    $('modal-detalle-sesion-reporte')?.addEventListener('hide.bs.modal', () => {
        estado.consultaDetalle++;
        limpiarDetalleSesion();
    });
    $('modal-detalle-sesion-reporte')?.addEventListener('hidden.bs.modal', () => {
        limpiarDetalleSesion();
    });

    // Consulta rápida de sesión clínica desde la tabla (Ítems 9 y 10 Minuta)
    $('reporte-cuerpo')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-accion="ver-sesion"]');
        if (btn) {
            const turnoId = btn.dataset.turnoId;
            if (turnoId) {
                abrirDetalleSesion(turnoId);
            }
        }
    });

    // Actualización reactiva al cambiar obras sociales desde el modal de gestión
    window.addEventListener('eduges:obras-sociales-actualizadas', async () => {
        await cargarCatalogos();
    });

    actualizarVisibilidadFiltros();
}

// ============================================================
// Modal de detalle de sesión clínica (Ítems 9, 10 y 11 Minuta)
// ============================================================
function limpiarDetalleSesion() {
    estado.detalleSesionActual = null;
    const btnImprimirDetalle = $('btn-imprimir-detalle-sesion');
    if (btnImprimirDetalle) btnImprimirDetalle.disabled = true;

    for (const id of ['det-sesion-resultado', 'det-sesion-trabajo', 'det-sesion-nota-especial']) {
        const el = $(id);
        if (el) el.textContent = '';
    }
    for (const id of ['det-sesion-seccion-trabajo', 'det-sesion-seccion-clinica', 'det-sesion-aviso-admin']) {
        $(id)?.classList.add('d-none');
    }

    const estadoModalEl = $('det-sesion-estado');
    if (estadoModalEl) {
        estadoModalEl.textContent = '—';
        estadoModalEl.className = 'badge bg-light text-secondary border';
    }

    for (const id of [
        'print-sesion-paciente',
        'print-sesion-fecha-hora',
        'print-sesion-profesional',
        'print-sesion-estado',
        'print-sesion-fecha-emision',
        'print-sesion-diagnostico',
        'print-sesion-trabajo',
        'print-sesion-nota',
    ]) {
        const el = $(id);
        if (el) el.textContent = '';
    }
    $('print-sesion-seccion-trabajo')?.classList.add('d-none');
    $('print-sesion-seccion-nota')?.classList.add('d-none');
}

async function abrirDetalleSesion(turnoId) {
    const modalEl = $('modal-detalle-sesion-reporte');
    if (!modalEl) return;

    const consulta = ++estado.consultaDetalle;
    limpiarDetalleSesion();

    const bsModal = window.bootstrap?.Modal?.getOrCreateInstance(modalEl) || new bootstrap.Modal(modalEl);
    bsModal.show();

    const turno = estado.resultados.find((t) => String(t.id) === String(turnoId));
    const pacienteTexto = turno?.paciente ? `${turno.paciente.apellido}, ${turno.paciente.nombre}` : '—';
    const fechaTexto = turno ? formatearFecha(turno.fecha) : '—';
    const horaTexto = turno?.hora ? `${String(turno.hora).slice(0, 5)} hs` : '—';
    const profesionalTexto = turno?.profesional ? `${turno.profesional.apellido}, ${turno.profesional.nombre}` : '—';
    const estadoTexto = turno?.estado?.nombre || '—';

    // Llenar encabezado con los datos conocidos del turno
    $('det-sesion-paciente').textContent = pacienteTexto;
    $('det-sesion-fecha').textContent = fechaTexto;
    $('det-sesion-hora').textContent = horaTexto;
    $('det-sesion-profesional').textContent = profesionalTexto;
    const estadoEl = $('det-sesion-estado');
    if (estadoEl) {
        estadoEl.textContent = estadoTexto;
        const claseChip = obtenerClaseChipTurno(turno?.estado?.id);
        estadoEl.className = claseChip ? `eg-chip ${claseChip}` : 'badge bg-light text-secondary border';
    }

    const cargandoEl = $('det-sesion-cargando');
    const errorEl = $('det-sesion-error');
    const contenidoEl = $('det-sesion-contenido');
    const trabajoEl = $('det-sesion-trabajo');
    const seccionClinicaEl = $('det-sesion-seccion-clinica');
    const resultadoEl = $('det-sesion-resultado');
    const notaEspecialEl = $('det-sesion-nota-especial');
    const avisoAdminEl = $('det-sesion-aviso-admin');

    cargandoEl.classList.remove('d-none');
    errorEl.classList.add('d-none');
    contenidoEl.classList.add('d-none');

    try {
        const sesion = await sesiones.obtener(turnoId);
        if (consulta !== estado.consultaDetalle) return;
        cargandoEl.classList.add('d-none');
        contenidoEl.classList.remove('d-none');

        const seccionTrabajoEl = $('det-sesion-seccion-trabajo');

        // Secreto profesional estricto según rol y campos devueltos por GET /api/sesiones/<turno_id>/
        const esSuperAdmin = estado.usuario?.rol?.nombre === 'SuperAdministrador';
        const esAdminPuro = !estado.esPro && !esSuperAdmin;
        const puedeVerTrabajo = !esAdminPuro && Object.hasOwn(sesion, 'trabajo_sesion');
        const puedeVerNota = !esAdminPuro && Object.hasOwn(sesion, 'nota_sesion');
        const diagnosticoTexto = sesion.diagnostico || 'Sin registrar';

        // Diagnóstico (visible para todos los roles autorizados por el servidor)
        resultadoEl.textContent = diagnosticoTexto;

        if (puedeVerTrabajo) {
            if (seccionTrabajoEl) seccionTrabajoEl.classList.remove('d-none');
            trabajoEl.textContent = sesion.trabajo_sesion || 'Sin detalle de trabajo registrado.';
        } else {
            if (seccionTrabajoEl) seccionTrabajoEl.classList.add('d-none');
            trabajoEl.textContent = '';
        }

        if (puedeVerNota) {
            seccionClinicaEl.classList.remove('d-none');
            notaEspecialEl.textContent = sesion.nota_sesion || 'Sin notas especiales.';
        } else {
            seccionClinicaEl.classList.add('d-none');
            notaEspecialEl.textContent = '';
        }

        if (esAdminPuro) {
            avisoAdminEl.classList.remove('d-none');
        } else {
            avisoAdminEl.classList.add('d-none');
        }

        const escribirTextoPrint = (id, valor) => {
            const nodo = $(id);
            if (nodo) nodo.textContent = valor;
        };
        escribirTextoPrint('print-sesion-paciente', pacienteTexto);
        escribirTextoPrint('print-sesion-fecha-hora', `${fechaTexto}${horaTexto !== '—' ? ` · ${horaTexto}` : ''}`);
        escribirTextoPrint('print-sesion-profesional', profesionalTexto);
        escribirTextoPrint('print-sesion-estado', estadoTexto);
        escribirTextoPrint('print-sesion-fecha-emision', formatearFecha(hoyISO()));
        escribirTextoPrint('print-sesion-diagnostico', diagnosticoTexto);

        const printTrabajoSec = $('print-sesion-seccion-trabajo');
        if (puedeVerTrabajo) {
            printTrabajoSec?.classList.remove('d-none');
            escribirTextoPrint('print-sesion-trabajo', sesion.trabajo_sesion || 'Sin detalle de trabajo registrado.');
        } else {
            printTrabajoSec?.classList.add('d-none');
            escribirTextoPrint('print-sesion-trabajo', '');
        }

        const printNotaSec = $('print-sesion-seccion-nota');
        if (puedeVerNota) {
            printNotaSec?.classList.remove('d-none');
            escribirTextoPrint('print-sesion-nota', sesion.nota_sesion || 'Sin notas especiales.');
        } else {
            printNotaSec?.classList.add('d-none');
            escribirTextoPrint('print-sesion-nota', '');
        }

        estado.detalleSesionActual = { turnoId, pacienteTexto, estadoTexto };
        const btnImprimirDetalle = $('btn-imprimir-detalle-sesion');
        if (btnImprimirDetalle) btnImprimirDetalle.disabled = false;
    } catch (error) {
        if (consulta !== estado.consultaDetalle) return;
        limpiarDetalleSesion();
        cargandoEl.classList.add('d-none');
        errorEl.classList.remove('d-none');
        renderizar(errorEl, bloqueError('No se encontró o no se pudo consultar el registro de sesión clínica para este turno.'));
    }
}

// ============================================================
// Visibilidad dinámica de grupos de filtros
// ============================================================
function actualizarVisibilidadFiltros() {
    const formFiltros = $('filtros-reporte');
    if (formFiltros) {
        formFiltros.dataset.tipo = estado.tipo;
    }
    document.querySelectorAll('[data-filtro-grupo]').forEach((campo) => {
        const corresponde = campo.dataset.filtroGrupo === estado.tipo;
        campo.classList.toggle('d-none', !corresponde);
    });

    // Actualizar encabezados según el reporte seleccionado
    const titulos = {
        turnos: 'Listado de Turnos y Sesiones',
        pacientes: estado.esPro ? 'Mis pacientes autorizados' : 'Padrón General de Pacientes',
        profesionales: 'Equipo de Profesionales',
    };
    $('reporte-titulo-tabla').textContent = titulos[estado.tipo] || 'Listado detallado';
}

// ============================================================
// Consulta del reporte a la API
// ============================================================
function invalidarReporte() {
    estado.consulta += 1;
    estado.resultadosVigentes = false;
    estado.resultados = [];
    estado.totalOriginal = 0;
    estado.cargando = false;
    botonCargando($('btn-aplicar-filtros'), false);
    $('btn-imprimir').disabled = true;
    $('btn-exportar-csv').disabled = true;
    $('reporte-tabla-contenedor').classList.add('d-none');
    $('reporte-estado').classList.remove('d-none');
    for (const id of ['reporte-cuerpo', 'reporte-thead', 'reporte-kpis', 'reporte-estado']) {
        renderizar($(id), '');
    }
    $('reporte-total').textContent = '—';
    for (const id of ['reporte-resumen-filtros', 'print-periodo', 'print-criterios', 'print-reporte-titulo']) {
        $(id).textContent = '';
    }
}

async function consultarReporte() {
    invalidarReporte();
    const consulta = estado.consulta;
    const desde = estado.tipo === 'turnos' ? $('filtro-turno-desde').value
        : estado.tipo === 'pacientes' ? $('filtro-paciente-alta-desde')?.value : '';
    const hasta = estado.tipo === 'turnos' ? $('filtro-turno-hasta').value
        : estado.tipo === 'pacientes' ? $('filtro-paciente-alta-hasta')?.value : '';
    if (desde && hasta && desde > hasta) {
        const mensaje = 'La fecha "Desde" no puede ser posterior a la fecha "Hasta".';
        notificar(mensaje, 'error');
        renderizar($('reporte-estado'), bloqueError(mensaje));
        return;
    }

    estado.cargando = true;
    const btnSubmit = $('btn-aplicar-filtros');
    botonCargando(btnSubmit, true, 'Consultando…');

    // Mostrar placeholder de carga
    $('reporte-tabla-contenedor').classList.add('d-none');
    $('reporte-estado').classList.remove('d-none');
    renderizar($('reporte-estado'), bloqueCargando(4));
    renderizar($('reporte-kpis'), html`
        <div class="placeholder-glow w-100 py-3">
            <span class="placeholder col-12 d-block rounded py-3"></span>
        </div>
    `);

    try {
        let respuesta = { total: 0, resultados: [] };
        let textoBusqueda = '';

        if (estado.tipo === 'turnos') {
            const desde = $('filtro-turno-desde').value;
            const hasta = $('filtro-turno-hasta').value;
            const estadoId = $('filtro-turno-estado').value;
            const proId = $('filtro-turno-profesional')?.value;
            const tutorId = $('filtro-turno-tutor')?.value;
            textoBusqueda = $('filtro-turno-busqueda').value.trim();
            const seleccionadoId = $('filtro-turno-busqueda').dataset.valor;

            const queryParams = {};
            if (seleccionadoId) queryParams.paciente_id = Number(seleccionadoId);
            if (desde) queryParams.fecha_desde = desde;
            if (hasta) queryParams.fecha_hasta = hasta;
            if (estadoId) queryParams.estado_id = parseInt(estadoId, 10);
            if (proId && !estado.esPro) queryParams.profesional_id = parseInt(proId, 10);
            if (tutorId) queryParams.tutor_id = parseInt(tutorId, 10);

            // Renovar al aplicar/limpiar. Un reporte filtrado nunca es el catálogo.
            pacientesTurnosCache = null;
            const peticion = reportes.turnos(queryParams);
            if (Object.keys(queryParams).length === 0) cachearPacientesTurnos(peticion);
            respuesta = await peticion;
            if (consulta !== estado.consulta) return;
            let items = respuesta.resultados || [];

            // Filtrado complementario tolerante a mayúsculas/acentos
            if (textoBusqueda && !seleccionadoId) {
                items = items.filter((t) =>
                    coincideBusquedaReporte(
                        [
                            t.paciente?.nombre,
                            t.paciente?.apellido,
                            t.profesional?.nombre,
                            t.profesional?.apellido,
                            t.estado?.nombre,
                        ],
                        textoBusqueda
                    )
                );
            }
            estado.resultados = items;
            estado.totalOriginal = respuesta.total;

        } else if (estado.tipo === 'pacientes') {
            const estadoId = $('filtro-paciente-estado').value;
            const obraSocialId = $('filtro-paciente-obra-social').value;
            const tutorId = $('filtro-paciente-tutor')?.value;
            const altaDesde = $('filtro-paciente-alta-desde')?.value;
            const altaHasta = $('filtro-paciente-alta-hasta')?.value;
            textoBusqueda = $('filtro-paciente-q').value.trim();
            const seleccionadoId = $('filtro-paciente-q').dataset.valor;

            const queryParams = {};
            if (seleccionadoId) queryParams.paciente_id = Number(seleccionadoId);
            if (estadoId) queryParams.estado_id = parseInt(estadoId, 10);
            if (obraSocialId) queryParams.obra_social_id = parseInt(obraSocialId, 10);
            if (tutorId) queryParams.tutor_id = parseInt(tutorId, 10);
            if (altaDesde) queryParams.fecha_alta_desde = altaDesde;
            if (altaHasta) queryParams.fecha_alta_hasta = altaHasta;

            respuesta = await reportes.pacientes(queryParams);
            if (consulta !== estado.consulta) return;
            let items = respuesta.resultados || [];

            if (altaDesde || altaHasta) {
                items = items.filter((p) => {
                    const fAlta = p.fecha_alta || p.fecha_ingreso || p.created_at;
                    if (!fAlta) return true;
                    if (altaDesde && fAlta < altaDesde) return false;
                    if (altaHasta && fAlta > altaHasta) return false;
                    return true;
                });
            }

            if (textoBusqueda && !seleccionadoId) {
                items = items.filter((p) =>
                    coincideBusquedaReporte(
                        [
                            p.nombre,
                            p.apellido,
                            p.dni,
                            p.obra_social?.nombre,
                            p.numero_afiliado,
                            ...(p.profesionales_asignados || []).flatMap((pro) => [pro.nombre, pro.apellido]),
                        ],
                        textoBusqueda
                    )
                );
            }
            estado.resultados = items;
            estado.totalOriginal = respuesta.total;

        } else if (estado.tipo === 'profesionales') {
            const espId = $('filtro-profesional-especialidad').value;
            const estadoId = $('filtro-profesional-estado').value;
            textoBusqueda = $('filtro-profesional-q').value.trim();
            const seleccionadoId = $('filtro-profesional-q').dataset.valor;

            const queryParams = {};
            if (seleccionadoId) queryParams.profesional_id = Number(seleccionadoId);
            if (espId) queryParams.especialidad_id = parseInt(espId, 10);
            if (estadoId) queryParams.estado_id = parseInt(estadoId, 10);

            respuesta = await reportes.profesionales(queryParams);
            if (consulta !== estado.consulta) return;
            let items = respuesta.resultados || [];

            if (textoBusqueda && !seleccionadoId) {
                items = items.filter((p) =>
                    coincideBusquedaReporte(
                        [p.nombre, p.apellido, p.dni, p.matricula, p.especialidad?.nombre],
                        textoBusqueda
                    )
                );
            }
            estado.resultados = items;
            estado.totalOriginal = respuesta.total;
        }

        renderizarKPIs();
        renderizarTabla();
        actualizarMembreteImpresion();
        estado.resultadosVigentes = true;
        $('btn-imprimir').disabled = false;
        $('btn-exportar-csv').disabled = false;

    } catch (error) {
        if (consulta !== estado.consulta) return;
        invalidarReporte();
        console.error('Error al consultar reporte:', error);
        notificarError(error);
        renderizar($('reporte-estado'), bloqueError('No se pudo generar el reporte. Revisá los criterios o intentá de nuevo.'));
        $('reporte-estado').classList.remove('d-none');
        $('reporte-tabla-contenedor').classList.add('d-none');
    } finally {
        if (consulta === estado.consulta) {
            botonCargando(btnSubmit, false);
            estado.cargando = false;
        }
    }
}

// ============================================================
// Renderizado de Métricas y KPIs (CA-04)
// ============================================================
function renderizarKPIs() {
    const kpisContenedor = $('reporte-kpis');
    const items = estado.resultados;

    if (estado.tipo === 'turnos') {
        const total = items.length;
        const realizados = items.filter((t) => t.estado?.id === 4).length;
        const confirmados = items.filter((t) => t.estado?.id === 2).length;
        const pendientes = items.filter((t) => t.estado?.id === 1).length;
        const cancelados = items.filter((t) => t.estado?.id === 3).length;

        renderizar(kpisContenedor, html`
            <div class="eg-stat">
                <div class="eg-stat__icon"><span class="ms" aria-hidden="true">calendar_month</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Total Turnos</span>
                    <span class="eg-stat__value">${total}</span>
                    <span class="eg-stat__sub">En el período consultado</span>
                </div>
            </div>
            <div class="eg-stat">
                <div class="eg-stat__icon eg-stat__icon--green"><span class="ms" aria-hidden="true">task_alt</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Realizados</span>
                    <span class="eg-stat__value">${realizados}</span>
                    <span class="eg-stat__sub">Sesiones completadas</span>
                </div>
            </div>
            <div class="eg-stat">
                <div class="eg-stat__icon"><span class="ms" aria-hidden="true">event_available</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Confirmados</span>
                    <span class="eg-stat__value">${confirmados}</span>
                    <span class="eg-stat__sub">Asistencia confirmada</span>
                </div>
            </div>
            <div class="eg-stat">
                <div class="eg-stat__icon eg-stat__icon--orange"><span class="ms" aria-hidden="true">schedule</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Pendientes</span>
                    <span class="eg-stat__value">${pendientes}</span>
                    <span class="eg-stat__sub">Aguardando confirmación</span>
                </div>
            </div>
            <div class="eg-stat">
                <div class="eg-stat__icon eg-stat__icon--red"><span class="ms" aria-hidden="true">event_busy</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Cancelados</span>
                    <span class="eg-stat__value">${cancelados}</span>
                    <span class="eg-stat__sub">Sesiones canceladas</span>
                </div>
            </div>
        `);

    } else if (estado.tipo === 'pacientes') {
        const total = items.length;
        const activos = items.filter((p) => p.estado?.id === 1).length;
        const inactivos = items.filter((p) => p.estado?.id === 2).length;
        const conCudAlerta = items.filter((p) => {
            if (!p.cud_vencimiento) return false;
            const c = estadoCud(p.cud_vencimiento);
            return c.clave === 'vencido' || c.clave === 'por_vencer';
        }).length;

        renderizar(kpisContenedor, html`
            <div class="eg-stat">
                <div class="eg-stat__icon"><span class="ms" aria-hidden="true">groups</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Total Pacientes</span>
                    <span class="eg-stat__value">${total}</span>
                    <span class="eg-stat__sub">Padrón consultado</span>
                </div>
            </div>
            <div class="eg-stat">
                <div class="eg-stat__icon eg-stat__icon--green"><span class="ms" aria-hidden="true">check_circle</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Activos</span>
                    <span class="eg-stat__value">${activos}</span>
                    <span class="eg-stat__sub">En tratamiento</span>
                </div>
            </div>
            <div class="eg-stat">
                <div class="eg-stat__icon"><span class="ms" aria-hidden="true">pause_circle</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Inactivos</span>
                    <span class="eg-stat__value">${inactivos}</span>
                    <span class="eg-stat__sub">De baja o pausados</span>
                </div>
            </div>
            <div class="eg-stat">
                <div class="eg-stat__icon eg-stat__icon--orange"><span class="ms" aria-hidden="true">warning</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">CUD en Alerta</span>
                    <span class="eg-stat__value">${conCudAlerta}</span>
                    <span class="eg-stat__sub">Vencidos o por vencer</span>
                </div>
            </div>
        `);

    } else if (estado.tipo === 'profesionales') {
        const total = items.length;
        const activos = items.filter((p) => p.estado_profesional?.id === 1).length;
        const inactivos = items.filter((p) => p.estado_profesional?.id === 2).length;
        const especialidadesCount = new Set(items.map((p) => p.especialidad?.nombre).filter(Boolean)).size;

        renderizar(kpisContenedor, html`
            <div class="eg-stat">
                <div class="eg-stat__icon"><span class="ms" aria-hidden="true">badge</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Total Equipo</span>
                    <span class="eg-stat__value">${total}</span>
                    <span class="eg-stat__sub">Profesionales</span>
                </div>
            </div>
            <div class="eg-stat">
                <div class="eg-stat__icon eg-stat__icon--green"><span class="ms" aria-hidden="true">verified_user</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Activos</span>
                    <span class="eg-stat__value">${activos}</span>
                    <span class="eg-stat__sub">En actividad clínica</span>
                </div>
            </div>
            <div class="eg-stat">
                <div class="eg-stat__icon"><span class="ms" aria-hidden="true">person_off</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Inactivos</span>
                    <span class="eg-stat__value">${inactivos}</span>
                    <span class="eg-stat__sub">Licencia o inactivos</span>
                </div>
            </div>
            <div class="eg-stat">
                <div class="eg-stat__icon"><span class="ms" aria-hidden="true">psychology</span></div>
                <div class="eg-stat__body">
                    <span class="eg-stat__label">Especialidades</span>
                    <span class="eg-stat__value">${especialidadesCount}</span>
                    <span class="eg-stat__sub">Áreas representadas</span>
                </div>
            </div>
        `);
    }
}

// ============================================================
// Renderizado de Tabla de Resultados
// ============================================================
function renderizarTabla() {
    const thead = $('reporte-thead');
    const tbody = $('reporte-cuerpo');
    const estadoNodo = $('reporte-estado');
    const contenedorTabla = $('reporte-tabla-contenedor');
    const items = estado.resultados;

    $('reporte-total').textContent = `${items.length} ${items.length === 1 ? 'registro' : 'registros'}`;

    if (items.length === 0) {
        contenedorTabla.classList.add('d-none');
        estadoNodo.classList.remove('d-none');
        renderizar(estadoNodo, bloqueVacio('No se encontraron registros que coincidan con los criterios seleccionados.', 'search_off'));
        return;
    }

    estadoNodo.classList.add('d-none');
    contenedorTabla.classList.remove('d-none');

    if (estado.tipo === 'turnos') {
        renderizar(thead, html`
            <tr>
                <th scope="col" style="width: 170px;">Fecha y Hora</th>
                <th scope="col">Paciente</th>
                <th scope="col">Profesional</th>
                <th scope="col" style="width: 140px;">Estado</th>
                <th scope="col" class="d-print-none text-end" style="width: 130px;">Acciones</th>
            </tr>
        `);

        renderizar(tbody, items.map((t) => {
            const fechaStr = formatearFecha(t.fecha);
            const horaStr = t.hora ? `${String(t.hora).slice(0, 5)} hs` : '—';
            const chipClase = obtenerClaseChipTurno(t.estado?.id);
            const chipIcono = obtenerIconoTurno(t.estado?.id);
            const esRealizado = t.estado?.id === 4;

            const botonAccion = esRealizado
                ? html`
                    <button type="button" class="btn btn-sm btn-outline-primary d-inline-flex align-items-center gap-1" data-accion="ver-sesion" data-turno-id="${t.id}" title="Consultar notas clínicas de la sesión">
                        <span class="ms ms-sm" aria-hidden="true">visibility</span>
                        <span>${estado.esPro ? 'Ver notas' : 'Ver sesión'}</span>
                    </button>
                `
                : html`<span class="text-muted small">—</span>`;

            return html`
                <tr>
                    <td>
                        <strong>${fechaStr}</strong>
                        <div class="text-muted small">${horaStr}</div>
                    </td>
                    <td>
                        <span class="fw-semibold">${t.paciente?.apellido}, ${t.paciente?.nombre}</span>
                    </td>
                    <td>
                        <span>${t.profesional?.apellido}, ${t.profesional?.nombre}</span>
                    </td>
                    <td>
                        <span class="eg-chip ${chipClase}">
                            ${icono(chipIcono)}${t.estado?.nombre || '—'}
                        </span>
                    </td>
                    <td class="d-print-none text-end">${botonAccion}</td>
                </tr>
            `;
        }));

    } else if (estado.tipo === 'pacientes') {
        renderizar(thead, html`
            <tr>
                <th scope="col">Paciente</th>
                <th scope="col" style="width: 110px;">DNI</th>
                <th scope="col" style="width: 120px;">F. de Alta</th>
                <th scope="col">Profesionales con asignación vigente</th>
                <th scope="col" style="width: 130px;">Edad / F. Nac.</th>
                <th scope="col">Obra Social</th>
                <th scope="col">CUD</th>
                <th scope="col" style="width: 120px;">Estado</th>
            </tr>
        `);

        renderizar(tbody, items.map((p) => {
            const edadAnios = p.fecha_nacimiento ? `${edad(p.fecha_nacimiento)} años` : '—';
            const fechaNac = p.fecha_nacimiento ? formatearFecha(p.fecha_nacimiento) : '—';
            const badgeDiscapacidad = p.cud_vencimiento
                ? badgeCud(p.cud_vencimiento)
                : html`<span class="text-muted small">Sin CUD</span>`;
            const esActivo = p.estado?.id === 1;

            const fechaAltaStr = p.fecha_alta ? formatearFecha(p.fecha_alta) : '—';
            const proHtml = html`<span>${asignacionesPaciente(p)}</span>`;

            return html`
                <tr>
                    <td>
                        <span class="fw-semibold">${p.apellido}, ${p.nombre}</span>
                        ${p.mail ? html`<div class="text-muted small">${p.mail}</div>` : ''}
                    </td>
                    <td><span class="eg-table__num">${p.dni || '—'}</span></td>
                    <td>
                        <div class="fw-medium">${fechaAltaStr}</div>
                    </td>
                    <td>
                        ${proHtml}
                    </td>
                    <td>
                        <div>${edadAnios}</div>
                        <div class="text-muted small">${fechaNac}</div>
                    </td>
                    <td>
                        <div>${p.obra_social?.nombre || 'Particular'}</div>
                        ${p.numero_afiliado ? html`<div class="text-muted small">Af: ${p.numero_afiliado}</div>` : ''}
                    </td>
                    <td>${badgeDiscapacidad}</td>
                    <td>
                        <span class="eg-chip ${esActivo ? 'eg-chip--ok' : 'eg-chip--err'}">
                            ${icono(esActivo ? 'check_circle' : 'cancel')}${p.estado?.nombre || '—'}
                        </span>
                    </td>
                </tr>
            `;
        }));

    } else if (estado.tipo === 'profesionales') {
        renderizar(thead, html`
            <tr>
                <th scope="col">Profesional</th>
                <th scope="col" style="width: 120px;">DNI</th>
                <th scope="col" style="width: 140px;">Matrícula</th>
                <th scope="col">Especialidad</th>
                <th scope="col">Contacto / Mail</th>
                <th scope="col" style="width: 130px;">Estado</th>
            </tr>
        `);

        renderizar(tbody, items.map((prof) => {
            const esActivo = prof.estado_profesional?.id === 1;

            return html`
                <tr>
                    <td>
                        <span class="fw-semibold">${prof.apellido}, ${prof.nombre}</span>
                    </td>
                    <td><span class="eg-table__num">${prof.dni || '—'}</span></td>
                    <td><span>${prof.matricula || '—'}</span></td>
                    <td>
                        <span class="eg-chip eg-chip--primary">
                            ${icono('psychology')}${prof.especialidad?.nombre || 'General'}
                        </span>
                    </td>
                    <td>
                        <div class="small">${enlaceTelefono(prof.contacto)}</div>
                        <div class="small">${enlaceMail(prof.mail)}</div>
                    </td>
                    <td>
                        <span class="eg-chip ${esActivo ? 'eg-chip--ok' : 'eg-chip--err'}">
                            ${icono(esActivo ? 'check_circle' : 'cancel')}${prof.estado_profesional?.nombre || '—'}
                        </span>
                    </td>
                </tr>
            `;
        }));
    }
}

// ============================================================
// Membrete Oficial para Impresión / PDF (CA-04)
// ============================================================
function actualizarMembreteImpresion() {
    const ahora = new Date();
    const fechaHoraEmision = `${ahora.toLocaleDateString('es-AR')} ${ahora.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })} hs`;

    const nombreUsuario = estado.usuario
        ? estado.usuario.profesional
            ? nombreCompleto(estado.usuario.profesional)
            : estado.usuario.usuario
        : 'Usuario del Sistema';
    const rolUsuario = estado.usuario?.rol?.nombre || 'Operador';

    const fechaEl = $('print-fecha');
    if (fechaEl) fechaEl.textContent = fechaHoraEmision;

    const usuarioEl = $('print-usuario');
    if (usuarioEl) usuarioEl.textContent = `${nombreUsuario} (${rolUsuario})`;

    const titulos = {
        turnos: 'Reporte Consolidado de Turnos y Sesiones',
        pacientes: estado.esPro ? 'Reporte de Mis Pacientes Autorizados' : 'Reporte de Padrón General de Pacientes',
        profesionales: 'Reporte Oficial del Equipo Profesional',
    };
    const tituloEl = $('print-reporte-titulo');
    if (tituloEl) tituloEl.textContent = titulos[estado.tipo] || 'Reporte Oficial EduGes';

    let periodoTexto = 'Histórico a la fecha';
    let resumen = `Registros: ${estado.resultados.length}`;

    if (estado.tipo === 'turnos') {
        const desde = $('filtro-turno-desde')?.value ? formatearFecha($('filtro-turno-desde').value) : null;
        const hasta = $('filtro-turno-hasta')?.value ? formatearFecha($('filtro-turno-hasta').value) : null;
        const estadoSel = $('filtro-turno-estado');
        const estadoTexto = estadoSel?.value ? estadoSel.options[estadoSel.selectedIndex].text : 'Todos';

        if (desde && hasta) {
            periodoTexto = `${desde} al ${hasta}`;
        } else if (desde) {
            periodoTexto = `Desde ${desde}`;
        } else if (hasta) {
            periodoTexto = `Hasta ${hasta}`;
        }

        resumen = `Estado: ${estadoTexto}`;
        if (!estado.esPro) {
            const proSel = $('filtro-turno-profesional');
            const proTexto = proSel?.value ? proSel.options[proSel.selectedIndex].text : 'Todos los profesionales';
            resumen += ` | Profesional: ${proTexto}`;
        }
        const tutorTurnoSel = $('filtro-turno-tutor');
        if (tutorTurnoSel?.value) {
            resumen += ` | Tutor: ${tutorTurnoSel.options[tutorTurnoSel.selectedIndex].text}`;
        }
    } else if (estado.tipo === 'pacientes') {
        const estadoSel = $('filtro-paciente-estado');
        const osSel = $('filtro-paciente-obra-social');
        const estadoTexto = estadoSel?.value ? estadoSel.options[estadoSel.selectedIndex].text : 'Todos';
        const osTexto = osSel?.value ? osSel.options[osSel.selectedIndex].text : 'Todas';
        const desde = $('filtro-paciente-alta-desde')?.value;
        const hasta = $('filtro-paciente-alta-hasta')?.value;
        periodoTexto = `Fecha de alta: ${desde ? formatearFecha(desde) : 'sin límite inicial'} al ${hasta ? formatearFecha(hasta) : 'sin límite final'}`;
        resumen = `Estado: ${estadoTexto} | Obra Social: ${osTexto}`;
        const tutorPacSel = $('filtro-paciente-tutor');
        if (tutorPacSel?.value) {
            resumen += ` | Tutor: ${tutorPacSel.options[tutorPacSel.selectedIndex].text}`;
        }
    } else if (estado.tipo === 'profesionales') {
        const espSel = $('filtro-profesional-especialidad');
        const estadoSel = $('filtro-profesional-estado');
        const espTexto = espSel?.value ? espSel.options[espSel.selectedIndex].text : 'Todas';
        const estadoTexto = estadoSel?.value ? estadoSel.options[estadoSel.selectedIndex].text : 'Todos';
        periodoTexto = 'Nómina de profesionales';
        resumen = `Especialidad: ${espTexto} | Estado: ${estadoTexto}`;
    }

    const camposBusqueda = { turnos: 'filtro-turno-busqueda', pacientes: 'filtro-paciente-q', profesionales: 'filtro-profesional-q' };
    const campoBusqueda = $(camposBusqueda[estado.tipo]);
    if (campoBusqueda?.value.trim()) {
        resumen += ` | Búsqueda: ${campoBusqueda.value.trim()}`;
        if (campoBusqueda.dataset.valor) resumen += ` (ID ${campoBusqueda.dataset.valor})`;
    }

    const periodoEl = $('print-periodo');
    if (periodoEl) periodoEl.textContent = periodoTexto;

    const criteriosEl = $('print-criterios');
    if (criteriosEl) criteriosEl.textContent = `Filtros: ${resumen} · Total: ${estado.resultados.length} registros`;

    const resumenEl = $('reporte-resumen-filtros');
    if (resumenEl) resumenEl.textContent = `${periodoTexto} | ${resumen}`;
}

// ============================================================
// Exportación a archivo CSV
// ============================================================
function asignacionesPaciente(paciente) {
    if (!Array.isArray(paciente.profesionales_asignados)) return 'Asignación no disponible';
    return paciente.profesionales_asignados.map((pro) => `${pro.apellido}, ${pro.nombre}`).join(' / ')
        || 'Sin asignación vigente';
}

function exportarCSV(tipo, resultados) {
    if (!resultados || resultados.length === 0) {
        notificar('No hay datos disponibles para exportar con los filtros actuales.', 'info');
        return;
    }

    const filas = [];
    const nombreArchivo = `EduGes_Reporte_${tipo}_${hoyISO()}.csv`;

    if (tipo === 'turnos') {
        filas.push(['ID', 'Fecha', 'Hora', 'Paciente', 'Profesional', 'Estado']);
        resultados.forEach((t) => {
            filas.push([
                t.id,
                t.fecha,
                t.hora ? String(t.hora).slice(0, 5) : '',
                `${t.paciente?.apellido || ''}, ${t.paciente?.nombre || ''}`,
                `${t.profesional?.apellido || ''}, ${t.profesional?.nombre || ''}`,
                t.estado?.nombre || '',
            ]);
        });
    } else if (tipo === 'pacientes') {
        filas.push(['ID', 'Apellido', 'Nombre', 'DNI', 'Fecha Alta', 'Profesionales con asignación vigente', 'Fecha Nacimiento', 'Obra Social', 'Nro Afiliado', 'CUD Vencimiento', 'Estado']);
        resultados.forEach((p) => {
            const proNombre = asignacionesPaciente(p);
            filas.push([
                p.id,
                p.apellido || '',
                p.nombre || '',
                p.dni || '',
                p.fecha_alta || '',
                proNombre,
                p.fecha_nacimiento || '',
                p.obra_social?.nombre || '',
                p.numero_afiliado || '',
                p.cud_vencimiento || '',
                p.estado?.nombre || '',
            ]);
        });
    } else if (tipo === 'profesionales') {
        filas.push(['ID', 'Apellido', 'Nombre', 'DNI', 'Matrícula', 'Especialidad', 'Contacto', 'Mail', 'Estado']);
        resultados.forEach((p) => {
            filas.push([
                p.id,
                p.apellido || '',
                p.nombre || '',
                p.dni || '',
                p.matricula || '',
                p.especialidad?.nombre || '',
                p.contacto || '',
                p.mail || '',
                p.estado_profesional?.nombre || '',
            ]);
        });
    }

    // Separador punto y coma (;) y marca de orden de bytes UTF-8 para compatibilidad nativa con Excel
    const escaparCelda = (valor) => `"${String(valor ?? '').replace(/"/g, '""')}"`;
    const contenidoCSV = filas.map((fila) => fila.map(escaparCelda).join(';')).join('\r\n');
    const blob = new Blob(['\uFEFF' + contenidoCSV], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = nombreArchivo;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    notificar('Reporte exportado correctamente a formato CSV.', 'exito');
}

// ============================================================
// Helpers visuales para chips de estados
// ============================================================
function obtenerClaseChipTurno(estadoId) {
    switch (estadoId) {
        case 1: // Pendiente
            return 'eg-chip--info';
        case 2: // Confirmado
            return 'eg-chip--primary';
        case 4: // Realizado
            return 'eg-chip--ok';
        case 5: // Ausente
            return 'eg-chip--warn';
        case 3: // Cancelado
            return 'eg-chip--err';
        default:
            return '';
    }
}

function obtenerIconoTurno(estadoId) {
    switch (estadoId) {
        case 1:
            return 'schedule';
        case 2:
            return 'check';
        case 4:
            return 'task_alt';
        case 5:
            return 'person_off';
        case 3:
            return 'cancel';
        default:
            return 'info';
    }
}
