// ============================================================
// EduGes - Endpoints de la API
// Una función por endpoint del backend. Es el único lugar del frontend
// donde aparecen las rutas: si el backend cambia una ruta, se cambia acá.
//
// Todas devuelven una Promise con el JSON de la respuesta y lanzan ApiError
// ante un error. El último parámetro "opciones" es opcional y se pasa tal cual
// a request() (ej.: { signal } para cancelar una request).
// ============================================================

import { api } from './api.js';
import { ESTADO_PACIENTE } from './constantes.js';

// ------------------------------------------------------------
// Autenticación — /api/auth/
// ------------------------------------------------------------
export const auth = {
    crearAdministrador: (datos) => api.post('/auth/administradores/', datos),
    csrf: () => api.get('/auth/csrf/', { redirigirSi401: false }),

    // 200 → { id, usuario, rol }. 400 → credenciales incorrectas. 429 → bloqueado ({ reintentar_en })
    // La sesión se cierra al cerrar el navegador o tras 20 minutos sin uso.
    login: (usuario, password) =>
        api.post('/auth/login/', { usuario, password }, { redirigirSi401: false }),

    logout: () => api.post('/auth/logout/'),

    // { id, usuario, rol: { id, nombre }, profesional: { id, nombre, apellido, especialidad } | null, permisos: [...] }
    me: (opciones) => api.get('/auth/me/', opciones),

    // La API no pide confirmación: que las dos contraseñas coincidan se valida en el formulario
    cambiarPassword: (passwordActual, passwordNueva) =>
        api.post('/auth/cambiar-password/', {
            password_actual: passwordActual,
            password_nueva: passwordNueva,
        }),
};

// ------------------------------------------------------------
// Profesionales — /api/profesionales/
// ------------------------------------------------------------
export const profesionales = {
    // Array con todos los profesionales (sin paginación ni filtros en el servidor)
    listar: (opciones) => api.get('/profesionales/', opciones),

    // Crea un nuevo profesional con su usuario y contraseña
    crear: (datos) => api.post('/profesionales/', datos),

    // Cambia solo los campos enviados y devuelve el profesional actualizado.
    // Solo el SuperAdministrador tiene permiso (403 para el resto). 400 → errores por campo (ej.: matricula).
    actualizar: (id, datos) => api.patch(`/profesionales/${id}/`, datos),


    // Cambia el estado del profesional (Activo / Inactivo).
    // Al inactivar, el backend cancela turnos futuros y cierra asignaciones.
    cambiarEstado: (id, estado) => {
        const estadoTexto = estado === 1 || estado === 'Activo' ? 'Activo' : 'Inactivo';
        return api.patch(`/profesionales/${id}/estado/`, { estado: estadoTexto });
    },
    // Lista de profesionales activos disponibles para recibir una reasignación (excluye al profesional actual).
    // Solo disponible para profesionales.
    obtenerParaReasignacion: () => api.get('/profesionales/para-reasignacion/'),
    crearEspecialidad: (datos) => api.post('/profesionales/especialidades/', datos),

    // Reasigna un paciente al profesional indicado y transfiere sus turnos futuros.
    // Solo el profesional actualmente responsable puede reasignar.
    async reasignarPaciente(pacienteId, profesionalId) {
        const resultado = await cambiarTurnos(() => api.post(`/profesionales/pacientes/${pacienteId}/reasignar/`, { profesional_id: profesionalId }));
        pacientesEnMemoria = null;
        return resultado;
    },
};

// ------------------------------------------------------------
// Pacientes — /api/pacientes/
// ------------------------------------------------------------
// La API devuelve todos los pacientes juntos (sin paginación ni búsqueda en el servidor):
// se piden una sola vez por página y se reutilizan (cantidad, CUD, buscador, listado).
let pacientesEnMemoria = null;

export const pacientes = {
    async comprobarAlta(dni) {
        const resultado = await api.get('/pacientes/alta/resultado/', { parametros: { dni } });
        if (resultado?.paciente) pacientesEnMemoria = null;
        return resultado;
    },
    async actualizar(id, datos) {
        const actualizado = await cambiarTurnos(() => api.patch(`/pacientes/${id}/`, datos));
        pacientesEnMemoria = null;
        return actualizado;
    },
    // Un profesional recibe solo los pacientes con una asignación vigente con él;
    // los administradores, todos. Ordenados por apellido y nombre:
    // [{ id_paciente, nombre, apellido, dni, fecha_nacimiento, direccion, mail, consentimiento,
    //    cud_numero, cud_vencimiento, obra_social, numero_afiliado, estado }]
    // (obra_social y estado son IDs)
    listar(buscar = '') {
        const query = buscar ? `?buscar=${encodeURIComponent(buscar)}` : '';
        if (query) {
            return api.get(`/pacientes/${query}`);
        }
        pacientesEnMemoria ??= api.get('/pacientes/').catch((error) => {
            pacientesEnMemoria = null;   // si falló, el próximo intento vuelve a pedirlos
            throw error;
        });
        return pacientesEnMemoria;
    },

    // Alta: si la crea un profesional, el paciente queda asignado a él. El estado lo exige
    // la API, así que todo paciente nuevo entra como Activo. 400 → errores por campo (ej.: dni).
    async crear(datos) {
        const creado = await api.post('/pacientes/', { ...datos, estado: ESTADO_PACIENTE.ACTIVO });
        pacientesEnMemoria = null;
        return creado;
    },

    // Cambia el estado del paciente (Activo / Inactivo).
    // Al inactivar, el backend cancela turnos futuros y cierra asignaciones, pero conserva la historia clínica.
    // Solo el Profesional responsable (o SuperAdmin) puede ejecutar esta acción.
    async cambiarEstado(id, estado) {
        const estadoTexto = estado === 1 || estado === 'Activo' ? 'Activo' : 'Inactivo';
        const actualizado = await cambiarTurnos(() => api.patch(`/pacientes/${id}/estado/`, { estado: estadoTexto }));
        pacientesEnMemoria = null;
        return actualizado;
    },
};

// ------------------------------------------------------------
// Turnos — /api/turnos/
// ------------------------------------------------------------
// La API devuelve todos los turnos juntos (sin filtros por fecha en el servidor):
// se piden una vez por página y se reutilizan; se vuelven a pedir después de un cambio.
// Reglas que valida la API: hasta 30 días hacia adelante, nunca un horario pasado,
// duración fija de 40 minutos, sin superponerse con otro turno del profesional ni del paciente,
// y solo con pacientes asignados al profesional.
let turnosEnMemoria = null;

async function listarTurnosConReloj(opciones) {
    const lista = await api.get('/turnos/', opciones);
    const referencia = performance.now();
    return lista.map(turno => ({ ...turno, referenciaTemporal: referencia }));
}

async function cambiarTurnos(llamada) {
    const resultado = await llamada();
    turnosEnMemoria = null;
    return resultado;
}

export const turnos = {
    // Un profesional recibe solo sus turnos; los administradores, todos. Ordenados por fecha y hora:
    // [{ id_turno, fecha, hora: "HH:MM:SS", paciente_id, profesional_id,
    //    estado: { ID_EstadoTurno: 1, Estado: "Pendiente" } }]
    listar(parametros = null) {
        if (parametros && (parametros.mes || parametros.anio)) {
            return listarTurnosConReloj({ parametros });
        }
        turnosEnMemoria ??= listarTurnosConReloj().catch((error) => {
            turnosEnMemoria = null;
            throw error;
        });
        return turnosEnMemoria;
    },

    // Un turno:    { paciente, fecha, hora }
    // Varios (todas las fechas o ninguna): { paciente, turnos: [{ fecha, hora }, …] }
    // Un administrador además indica { profesional }. 400 → errores por campo (fecha, hora, paciente, turnos).
    crear: (datos) => cambiarTurnos(() => api.post('/turnos/', datos)),

    // Solo turnos Pendientes o Confirmados, propios
    reprogramar: (id, { fecha, hora }) => cambiarTurnos(() => api.patch(`/turnos/${id}/`, { fecha, hora })),

    // No borra: lo pasa a Cancelado
    cancelar: (id) => cambiarTurnos(() => api.delete(`/turnos/${id}/`)),

    // Cancela varios turnos elegidos de forma atómica (TODO O NADA)
    cancelarMultiple: (turnoIds) => cambiarTurnos(() => api.post('/turnos/cancelar-multiple/', { turno_ids: turnoIds })),

    // Cambios permitidos (los valida la API): Pendiente → Confirmado; Confirmado → Ausente
    // (desde la hora del turno) o Realizado (pasados los 40 minutos de duración); Ausente → Realizado.
    // Ausente y Realizado: solo el profesional del turno o el SuperAdministrador.
    cambiarEstado: (id, estado) => cambiarTurnos(() => api.patch(`/turnos/${id}/estado/`, { ID_EstadoTurno: estado })),
};

// ------------------------------------------------------------
// Tutores (APIs/tutores/)
// ------------------------------------------------------------
export const tutores = {
    listar: (parametros, opciones = {}) => api.get('/tutores/', { ...opciones, parametros }),
    crear: (datos) => api.post('/tutores/', datos),
    obtener: (id) => api.get(`/tutores/${id}/`),
    actualizar: (id, datos) => api.patch(`/tutores/${id}/`, datos),
    actualizarRelacion: (idRelacion, datos) => api.patch(`/tutores/relaciones/${idRelacion}/`, datos),
    darDeBajaRelacion: (idRelacion) => api.delete(`/tutores/relaciones/${idRelacion}/`),
    reemplazarPrincipal: (idRelacion, nuevaRelacionId) => api.post(
        `/tutores/relaciones/${idRelacion}/reemplazar-principal/`, { nueva_relacion_id: nuevaRelacionId }),
};

// ------------------------------------------------------------
// Sesiones clinicas (APIs/sesiones/)
// ------------------------------------------------------------
export const sesiones = {
    // Sin caché de aplicación: cada lectura vuelve a comprobar la autorización.
    historial: (pacienteId) => api.get('/sesiones/', { parametros: { paciente_id: pacienteId } }),
    // Consulta turnos pendientes de registro de sesion (excluye cancelados)
    // Filtros opcionales: { fecha_desde, fecha_hasta, paciente_id }
    pendientes: (filtros = {}, opciones = {}) =>
        api.get('/sesiones/pendientes/', { ...opciones, parametros: filtros }),

    // Consulta el registro de sesion asociado al ID del turno
    // Profesional/SuperAdmin reciben { id, trabajo_sesion, resultado, nota_especial }
    // Administrador recibe solo { id, trabajo_sesion }
    obtener: (turnoId, opciones = {}) =>
        api.get(`/sesiones/${turnoId}/`, opciones),

    // Crea el registro para un turno:
    // datos: { turno_id, trabajo_sesion, resultado, nota_especial }
    crear: (datos) => api.post('/sesiones/', datos),

    // Modifica uno o varios campos del registro de sesion:
    // datos: { trabajo_sesion?, resultado?, nota_especial? }
    actualizar: (turnoId, datos) => api.patch(`/sesiones/${turnoId}/`, datos),
};

// ------------------------------------------------------------
// Sin API todavía: catálogos
// Devuelven lo mismo que la API sin datos (listas vacías). Cuando el backend tenga
// cada endpoint, se reemplaza por la llamada real (api.get) y las pantallas no cambian.
// ------------------------------------------------------------
// ------------------------------------------------------------
// Obras Sociales — /api/obras-sociales/
// ------------------------------------------------------------
export const obrasSociales = {
    // Lista todas las obras sociales o filtra por estado (?estado=1 para activas)
    listar: (filtros = {}, opciones = {}) =>
        api.get('/obras-sociales/', { ...opciones, parametros: filtros }),

    obtener: (id, opciones = {}) =>
        api.get(`/obras-sociales/${id}/`, opciones),

    // Crea una nueva obra social ({ nombre, contacto?, mail?, web? })
    crear: (datos) => api.post('/obras-sociales/', datos),

    // Modifica datos o estado ({ estado_id: 1 | 2, nombre?, contacto?, mail?, web? })
    actualizar: (id, datos) => api.patch(`/obras-sociales/${id}/`, datos),
};

// ------------------------------------------------------------
// Reportes (APIs/reportes/)
// ------------------------------------------------------------
export const reportes = {
    turnos: (filtros = {}, opciones = {}) =>
        api.get('/reportes/turnos/', { ...opciones, parametros: filtros }),
    pacientes: (filtros = {}, opciones = {}) =>
        api.get('/reportes/pacientes/', { ...opciones, parametros: filtros }),
    profesionales: (filtros = {}, opciones = {}) =>
        api.get('/reportes/profesionales/', { ...opciones, parametros: filtros }),
};

const sinDatos = async () => [];

export const catalogos = {
    // Consulta la API si está disponible; filtra solo las activas (estado: 1) para combos y formularios
    obrasSociales: () => api.get('/obras-sociales/', { parametros: { estado: 1 } }),
    parentescos: () => api.get('/tutores/parentescos/'),
    especialidades: () => api.get('/profesionales/especialidades/'),
};
