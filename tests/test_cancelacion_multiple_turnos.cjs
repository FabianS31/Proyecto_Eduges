// Ejecutar: node --test tests/test_cancelacion_multiple_turnos.cjs
// Código real con DOM y API ficticios; sin conexión de red ni base de datos.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const baseJs = path.join(__dirname, '../SistemaEduGes/Frontend/static/js');
const leer = (rel) => fs.readFileSync(path.join(baseJs, rel), 'utf8').replace(/\r\n/g, '\n');
const sinImports = (fuente) =>
    fuente.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/\bexport /g, '');

function entornoPaginaTurnos(usuario) {
    const nodos = new Map();
    const avisos = [];
    const confirmaciones = [];
    const llamadasMultiple = [];
    let turnosServidor = [];
    let aceptarConfirmacion = true;

    function crearNodo(id = '') {
        const clases = new Set();
        const attrs = {};
        return {
            id,
            value: '',
            textContent: '',
            innerHTML: '',
            disabled: false,
            hidden: false,
            checked: false,
            dataset: {},
            style: {},
            options: [],
            eventos: {},
            children: [],
            classList: {
                add: (...c) => c.forEach((x) => clases.add(x)),
                remove: (...c) => c.forEach((x) => clases.delete(x)),
                contains: (x) => clases.has(x),
                toggle: (x, on) => (on ? clases.add(x) : clases.delete(x)),
            },
            setAttribute(k, v) { attrs[k] = String(v); },
            getAttribute(k) { return attrs[k] ?? null; },
            append(...hijos) { this.children.push(...hijos); },
            addEventListener(nombre, fn) { (this.eventos[nombre] ??= []).push(fn); },
            async emitir(nombre, ev = {}) {
                for (const fn of this.eventos[nombre] || []) {
                    await fn({ target: this, preventDefault() {}, ...ev });
                }
            },
            querySelector(sel) {
                if (sel === 'span:last-child') {
                    return (this._spanLast ??= crearNodo(`${this.id}-span`));
                }
                if (sel.startsWith('[data-seleccion-turno="')) {
                    const m = sel.match(/"(\d+)"/);
                    const tid = m ? Number(m[1]) : null;
                    return this._casillas?.find((c) => Number(c.dataset.seleccionTurno) === tid) ?? null;
                }
                return null;
            },
            querySelectorAll(sel) {
                if (sel === '[data-seleccion-turno]') return this._casillas || [];
                return [];
            },
            closest() { return null; },
        };
    }

    const $ = (id) => {
        if (!nodos.has(id)) nodos.set(id, crearNodo(id));
        return nodos.get(id);
    };

    const radiosVista = ['dia', 'semana', 'mes'].map((v) => {
        const r = $(`vista-${v}`);
        r.value = v;
        return r;
    });

    const constSrc = sinImports(leer('constantes.js'));
    const fechasSrc = sinImports(leer('fechas.js'));
    const layoutSrc = sinImports(leer('layout.js'));
    const compSrc = sinImports(leer('componentes/turnos.js'));
    const pagSrc = sinImports(leer('paginas/turnos.js'));

    // Quitar ejecución automática iniciar() al final de paginas/turnos.js
    const pagSinAuto = pagSrc.replace(/\niniciar\(\);\s*$/, '\n');

    const contexto = {
        console,
        performance: { now: () => 1000 },
        URLSearchParams,
        Intl,
        document: {
            getElementById: $,
            querySelectorAll: (sel) => (sel.includes('vista') ? radiosVista : []),
            body: crearNodo('body'),
        },
        window: { location: { search: '', pathname: '/turnos/', reload() {} }, history: { replaceState() {} } },
        enteroDeUrl: (v) => (v ? Number(v) : null),
        guardarEnUrl() {},
        leerUrl: () => new URLSearchParams(''),
        auth: { me: async () => usuario },
        obtenerUsuario: async () => usuario,
        profesionales: { listar: async () => [{ id_profesional: 10, nombre: 'Luis', apellido: 'Prueba' }] },
        turnos: {
            listar: async () => turnosServidor,
            cancelarMultiple: async (ids) => {
                llamadasMultiple.push(ids);
                return { cantidad: ids.length, turnos: [] };
            },
        },
        html: (partes, ...valores) =>
            partes.reduce((s, p, i) => {
                const v = valores[i];
                return s + p + (Array.isArray(v) ? v.join('') : (v ?? ''));
            }, ''),
        renderizar: (el, contenido) => { el.innerHTML = String(contenido); },
        icono: (n) => `[${n}]`,
        formatearFecha: (iso) => {
            const [a, m, d] = iso.split('-');
            return `${d}/${m}/${a}`;
        },
        hoyISO: () => '2027-03-01',
        bloqueCargando: () => 'CARGANDO',
        bloqueVacio: (m) => `VACIO:${m}`,
        mostrarError: (el, e) => { el.innerHTML = `ERROR:${e.message}`; },
        nombreCompleto: (p, { apellidoPrimero = false } = {}) =>
            (apellidoPrimero ? `${p.apellido}, ${p.nombre}` : `${p.nombre} ${p.apellido}`),
        botonCargando: (b, on) => {
            b.disabled = on;
            if (on) b.dataset.contenidoOriginal = 'orig';
            else delete b.dataset.contenidoOriginal;
        },
        confirmar: async (cfg) => {
            confirmaciones.push(cfg);
            return aceptarConfirmacion;
        },
        notificar: (msg, tipo = 'exito') => avisos.push({ msg, tipo }),
        notificarError: (err) => avisos.push({ msg: err.message, tipo: 'error' }),
    };

    vm.createContext(contexto);
    vm.runInContext(constSrc, contexto);
    vm.runInContext(fechasSrc, contexto);
    contexto.hoyISO = () => '2027-03-01';

    // Funciones mínimas de layout
    for (const fn of ['tienePermiso', 'esAdministrador', 'esProfesional']) {
        const i = layoutSrc.indexOf(`function ${fn}(`);
        vm.runInContext(layoutSrc.slice(i, layoutSrc.indexOf('\n}', i) + 2), contexto);
    }

    // Extraer helpers reales de componentes/turnos.js necesarios para render y elegibilidad
    const extraerComp = (firma) => {
        const i = compSrc.indexOf(firma);
        assert.ok(i >= 0, `No encontrada ${firma}`);
        return compSrc.slice(i, compSrc.indexOf('\n}', i) + 2);
    };
    vm.runInContext(`
        let usuarioActual = null;
        const formatearHora = (h) => (h ? h.slice(0, 5) : '—');
        const hoyAgendamiento = () => '2027-03-01';
        const fechaMaximaTurno = () => '2028-03-01';
        const idEstado = (t) => t.estado?.id ?? t.estado?.ID_EstadoTurno;
        const estaActivo = (t) => [1, 2].includes(idEstado(t));
        const estaCancelado = (t) => idEstado(t) === 3;
        const originalNoIniciado = (t) => !t._iniciado;
        const yaEmpezo = (t) => Boolean(t._iniciado);
        const yaTermino = (t) => Boolean(t._terminado);
        const proximaDeHoy = () => null;
        const actualizarConLaHora = () => {};
        const prepararTurnos = ({ usuario }) => { usuarioActual = usuario; return { escuchar() {}, abrirNuevo() {}, abrirPendientes() {} }; };
        const conMayuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);
        const diaEnTexto = (f) => f;
        const nombrePaciente = (t) => \`\${t.paciente.apellido}, \${t.paciente.nombre}\`;
        const nombreProfesional = (t) => \`\${t.profesional.apellido}, \${t.profesional.nombre}\`;
        const claseTurno = (t) => (idEstado(t) === 3 ? 'is-cancelled' : 'is-pending');
        const badgeEstadoTurno = (e) => \`<span>\${e?.nombre ?? e?.Estado}</span>\`;
        const edadPaciente = () => '';
        const urlPaciente = (id) => '/pacientes/' + id;
        const accionesTurno = () => ({ principales: [], secundarias: [] });
        const masAcciones = () => '';
    `, contexto);
    vm.runInContext(extraerComp('function esTurnoCancelable('), contexto);
    vm.runInContext(extraerComp('function itemTurno('), contexto);
    vm.runInContext(extraerComp('function listaTurnos('), contexto);

    // Simular obtenerTurnos consumiendo el mock de servidor
    vm.runInContext(`
        async function obtenerTurnos() {
            const lista = await turnos.listar();
            return lista.map((t) => ({
                ...t,
                paciente_id: t.paciente?.id,
                profesional_id: t.profesional?.id,
                referenciaTemporal: 1000,
            }));
        }
    `, contexto);

    vm.runInContext(pagSinAuto, contexto);
    vm.runInContext('globalThis.estadoPagina = estado; globalThis.iniciarPagina = iniciar; globalThis.renderBarra = actualizarBarraSeleccion;', contexto);

    return {
        c: contexto,
        $,
        avisos,
        confirmaciones,
        llamadasMultiple,
        setTurnos: (l) => { turnosServidor = l; },
        setAceptarConfirmacion: (v) => { aceptarConfirmacion = v; },
    };
}

function turnoMock(id, fecha, { estadoId = 1, estadoNombre = 'Pendiente', diagnostico = null, iniciado = false, proId = 10 } = {}) {
    return {
        id_turno: id,
        fecha,
        hora: '10:00:00',
        paciente: { id: 50, nombre: 'Ana', apellido: 'Ficticia' },
        profesional: { id: proId, nombre: 'Luis', apellido: 'Prueba' },
        estado: { id: estadoId, nombre: estadoNombre },
        diagnostico,
        _iniciado: iniciado,
    };
}

test('Etapa 3 HTML y endpoints: controles de selección múltiple y método cancelarMultiple', () => {
    const html = fs.readFileSync(path.join(__dirname, '../SistemaEduGes/Frontend/templates/turnos.html'), 'utf8');
    for (const id of [
        'btn-modo-cancelacion',
        'barra-seleccion-multiple',
        'seleccion-contador',
        'btn-limpiar-seleccion',
        'btn-cancelar-seleccionados',
        'seleccion-resumen',
    ]) {
        assert.match(html, new RegExp(`id="${id}"`));
    }

    const endpointsSrc = leer('endpoints.js');
    assert.match(endpointsSrc, /cancelarMultiple:\s*\(turnoIds\)\s*=>\s*cambiarTurnos\(\(\)\s*=>\s*api\.post\('\/turnos\/cancelar-multiple\/',\s*\{\s*turno_ids:\s*turnoIds\s*\}\)\)/);
});

test('Etapa 3 componente itemTurno: sin seleccionable no altera dashboard/ficha; con seleccionable bloquea no cancelables', async () => {
    const usuarioPro = {
        id: 1, rol: { id: 2, nombre: 'Profesional' },
        profesional: { id: 10 }, permisos: ['turnos.ver', 'turnos.editar'],
    };
    const env = entornoPaginaTurnos(usuarioPro);
    const tFuturo = turnoMock(101, '2027-03-04');
    const tRealizado = turnoMock(102, '2027-03-08', { estadoId: 4, estadoNombre: 'Realizado' });
    const tConSesion = turnoMock(103, '2027-03-11', { estadoId: 2, estadoNombre: 'Confirmado', diagnostico: 'Nota' });
    const tIniciado = turnoMock(104, '2027-03-01', { estadoId: 2, estadoNombre: 'Confirmado', iniciado: true });

    // Dashboard / ficha (por defecto seleccionable=false)
    const sinCheck = env.c.listaTurnos([tFuturo, tRealizado]);
    assert.doesNotMatch(sinCheck, /data-seleccion-turno/);

    // Agenda en modo selección
    const conCheck = env.c.listaTurnos([tFuturo, tRealizado, tConSesion, tIniciado], {
        seleccionable: true,
        seleccionados: new Map([[101, tFuturo]]),
        usuario: usuarioPro,
    });
    assert.match(conCheck, /data-seleccion-turno="101"[^>]*checked/);
    assert.match(conCheck, /data-seleccion-turno="102"[^>]*disabled/);
    assert.match(conCheck, /data-seleccion-turno="103"[^>]*disabled/);
    assert.match(conCheck, /data-seleccion-turno="104"[^>]*disabled/);
});

test('Etapa 3: seleccionar 4 de 8 turnos de distintas fechas en el mes, confirmar y cancelar solo esos 4', async () => {
    const usuarioPro = {
        id: 1, usuario: 'pro',
        rol: { id: 2, nombre: 'Profesional' },
        profesional: { id: 10, nombre: 'Luis', apellido: 'Prueba' },
        permisos: ['turnos.ver', 'turnos.editar'],
    };
    const env = entornoPaginaTurnos(usuarioPro);
    const fechas = ['2027-03-04', '2027-03-08', '2027-03-11', '2027-03-15', '2027-03-18', '2027-03-22', '2027-03-25', '2027-03-29'];
    const ochoTurnos = fechas.map((f, i) => turnoMock(200 + i, f, { estadoId: i % 2 === 0 ? 1 : 2, estadoNombre: i % 2 === 0 ? 'Pendiente' : 'Confirmado' }));
    const tNoCancelable = turnoMock(299, '2027-03-02', { estadoId: 4, estadoNombre: 'Realizado' });
    env.setTurnos([...ochoTurnos, tNoCancelable]);

    await env.c.iniciarPagina();
    await new Promise(setImmediate);
    assert.equal(env.$('btn-modo-cancelacion').hidden, false);

    // Cambiar a vista Mes y activar modo selección múltiple
    env.$('vista-mes').checked = true;
    await env.$('vista-mes').emitir('change');
    await new Promise(setImmediate);
    await env.$('btn-modo-cancelacion').emitir('click');
    await new Promise(setImmediate);
    assert.equal(env.c.estadoPagina.modoSeleccion, true);
    assert.equal(env.$('barra-seleccion-multiple').hidden, false);

    // En modo selección en vista Mes se muestran todas las fechas con checkboxes
    const cuerpoMes = env.$('turnos-cuerpo').innerHTML;
    for (const t of ochoTurnos) {
        assert.match(cuerpoMes, new RegExp(`data-seleccion-turno="${t.id_turno}"`));
    }
    assert.match(cuerpoMes, /data-seleccion-turno="299"[^>]*disabled/);

    // Seleccionar 4 turnos distribuidos en diferentes fechas (lunes y jueves)
    const elegidosIds = [201, 203, 205, 207];
    for (const id of elegidosIds) {
        await env.$('turnos-cuerpo').emitir('change', {
            target: {
                closest: (s) => (s === '[data-seleccion-turno]' ? { checked: true, dataset: { seleccionTurno: String(id) }, closest: () => null } : null),
            },
        });
    }
    // Intentar marcar un turno no cancelable (299): debe quedar rechazado
    const casillaBloqueada = { checked: true, dataset: { seleccionTurno: '299' }, closest: () => null };
    await env.$('turnos-cuerpo').emitir('change', {
        target: { closest: (s) => (s === '[data-seleccion-turno]' ? casillaBloqueada : null) },
    });
    assert.equal(casillaBloqueada.checked, false);

    assert.equal(env.c.estadoPagina.seleccionados.size, 4);
    assert.equal(env.$('seleccion-contador').textContent, '4 turnos seleccionados');
    assert.equal(env.$('btn-cancelar-seleccionados').querySelector('span:last-child').textContent, 'Cancelar seleccionados (4)');
    const resumenHtml = env.$('seleccion-resumen').innerHTML;
    assert.match(resumenHtml, /08\/03\/2027.*15\/03\/2027.*22\/03\/2027.*29\/03\/2027/s);
    assert.match(resumenHtml, /Ficticia, Ana/);
    assert.match(resumenHtml, /Prueba, Luis/);

    // Navegar a vista Día en el mismo mes mantiene las selecciones de los 4 días
    env.$('vista-dia').checked = true;
    await env.$('vista-dia').emitir('change');
    await new Promise(setImmediate);
    assert.equal(env.c.estadoPagina.seleccionados.size, 4);
    await env.$('btn-siguiente').emitir('click');
    await new Promise(setImmediate);
    assert.equal(env.c.estadoPagina.seleccionados.size, 4);

    // Quitar uno desde el resumen -> queda 3; volver a marcar -> 4
    await env.$('seleccion-resumen').emitir('click', {
        target: { closest: (s) => (s === '[data-quitar-turno]' ? { dataset: { quitarTurno: '207' } } : null) },
    });
    assert.equal(env.c.estadoPagina.seleccionados.size, 3);
    assert.equal(env.$('seleccion-contador').textContent, '3 turnos seleccionados');

    await env.$('turnos-cuerpo').emitir('change', {
        target: { closest: (s) => (s === '[data-seleccion-turno]' ? { checked: true, dataset: { seleccionTurno: '207' }, closest: () => null } : null) },
    });
    assert.equal(env.c.estadoPagina.seleccionados.size, 4);

    // Cancelar en el diálogo de confirmación NO envía API ni borra selección
    env.setAceptarConfirmacion(false);
    await env.$('btn-cancelar-seleccionados').emitir('click');
    assert.equal(env.confirmaciones.length, 1);
    assert.match(env.confirmaciones[0].titulo, /4 turnos seleccionados/);
    assert.match(env.confirmaciones[0].mensaje, /08\/03\/2027.*15\/03\/2027.*22\/03\/2027.*29\/03\/2027/s);
    assert.equal(env.llamadasMultiple.length, 0);
    assert.equal(env.c.estadoPagina.seleccionados.size, 4);

    // Confirmar cancelación -> actualiza lista y limpia selección
    env.setAceptarConfirmacion(true);
    env.setTurnos(ochoTurnos.map((t) => (elegidosIds.includes(t.id_turno) ? { ...t, estado: { id: 3, nombre: 'Cancelado' } } : t)));
    await env.$('btn-cancelar-seleccionados').emitir('click');
    await new Promise(setImmediate);

    assert.equal(env.llamadasMultiple.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(env.llamadasMultiple[0])), [201, 203, 205, 207]);
    assert.equal(env.c.estadoPagina.seleccionados.size, 0);
    assert.equal(env.c.estadoPagina.modoSeleccion, false);
    assert.equal(env.$('barra-seleccion-multiple').hidden, true);
    assert.ok(env.avisos.some((a) => a.tipo === 'exito' && a.msg.includes('4 turnos')));
});

test('Etapa 3: error de API conserva selección y limpiar selección o cambiar profesional vacía sin residuales', async () => {
    const usuarioAdmin = {
        id: 2, usuario: 'admin',
        rol: { id: 1, nombre: 'Administrador' },
        profesional: null,
        permisos: ['turnos.ver', 'turnos.editar'],
    };
    const env = entornoPaginaTurnos(usuarioAdmin);
    const t1 = turnoMock(301, '2027-03-04', { proId: 10 });
    const t2 = turnoMock(302, '2027-03-08', { proId: 10 });
    env.setTurnos([t1, t2]);
    await env.c.iniciarPagina();
    await new Promise(setImmediate);
    await env.$('btn-modo-cancelacion').emitir('click');
    await new Promise(setImmediate);

    for (const id of [301, 302]) {
        await env.$('turnos-cuerpo').emitir('change', {
            target: { closest: (s) => (s === '[data-seleccion-turno]' ? { checked: true, dataset: { seleccionTurno: String(id) }, closest: () => null } : null) },
        });
    }
    assert.equal(env.c.estadoPagina.seleccionados.size, 2);

    // Simular fallo atómico del servidor -> no limpia la selección ni muestra éxito
    env.c.turnos.cancelarMultiple = async () => {
        throw new Error('No se canceló ningún turno.');
    };
    await env.$('btn-cancelar-seleccionados').emitir('click');
    await new Promise(setImmediate);
    assert.equal(env.c.estadoPagina.seleccionados.size, 2);
    assert.equal(env.c.estadoPagina.modoSeleccion, true);
    assert.equal(env.$('btn-cancelar-seleccionados').disabled, false);
    assert.ok(env.avisos.some((a) => a.tipo === 'error' && a.msg.includes('No se canceló ningún turno')));

    // Cambiar de profesional limpia la selección para evitar cancelaciones ocultas
    env.$('filtro-profesional').value = '10';
    await env.$('filtro-profesional').emitir('change');
    assert.equal(env.c.estadoPagina.seleccionados.size, 0);

    // Limpiar selección explícito
    await env.$('turnos-cuerpo').emitir('change', {
        target: { closest: (s) => (s === '[data-seleccion-turno]' ? { checked: true, dataset: { seleccionTurno: '301' }, closest: () => null } : null) },
    });
    assert.equal(env.c.estadoPagina.seleccionados.size, 1);
    await env.$('btn-limpiar-seleccion').emitir('click');
    assert.equal(env.c.estadoPagina.seleccionados.size, 0);
    assert.equal(env.$('btn-cancelar-seleccionados').disabled, true);
});

function entornoFichaPacientes(usuario) {
    const nodos = new Map();
    const avisos = [];
    const confirmaciones = [];
    const llamadasMultiple = [];
    let turnosServidor = [];
    let pacientesServidor = [];
    let aceptarConfirmacion = true;
    let historialRecargas = 0;

    function crearNodo(id = '') {
        const clases = new Set();
        const attrs = {};
        return {
            id,
            value: '',
            textContent: '',
            innerHTML: '',
            disabled: false,
            hidden: false,
            checked: false,
            dataset: {},
            style: {},
            options: [],
            eventos: {},
            children: [],
            classList: {
                add: (...c) => c.forEach((x) => clases.add(x)),
                remove: (...c) => c.forEach((x) => clases.delete(x)),
                contains: (x) => clases.has(x),
                toggle: (x, on) => (on ? clases.add(x) : clases.delete(x)),
            },
            setAttribute(k, v) { attrs[k] = String(v); },
            getAttribute(k) { return attrs[k] ?? null; },
            append(...hijos) { this.children.push(...hijos); },
            addEventListener(nombre, fn) { (this.eventos[nombre] ??= []).push(fn); },
            async emitir(nombre, ev = {}) {
                for (const fn of this.eventos[nombre] || []) {
                    await fn({ target: this, preventDefault() {}, ...ev });
                }
            },
            querySelector(sel) {
                if (sel === 'span:last-child') {
                    return (this._spanLast ??= crearNodo(`${this.id}-span`));
                }
                return null;
            },
            querySelectorAll(sel) {
                if (sel === '[data-seleccion-turno]') return this._casillas || [];
                return [];
            },
            closest(sel) {
                if (this.id && `#${this.id}` === sel) return this;
                return null;
            },
        };
    }

    const $ = (id) => {
        if (!nodos.has(id)) nodos.set(id, crearNodo(id));
        return nodos.get(id);
    };

    const constSrc = sinImports(leer('constantes.js'));
    const fechasSrc = sinImports(leer('fechas.js'));
    const layoutSrc = sinImports(leer('layout.js'));
    const compSrc = sinImports(leer('componentes/turnos.js'));
    const pacSrc = sinImports(leer('paginas/pacientes.js')).replace(/\niniciar\(\);\s*$/, '\n');

    const contexto = {
        console,
        performance: { now: () => 1000 },
        URLSearchParams,
        Intl,
        document: {
            getElementById: $,
            querySelector: () => null,
            querySelectorAll: () => [],
            body: crearNodo('body'),
        },
        window: {
            location: { search: '', pathname: '/pacientes/', reload() {} },
            history: { replaceState() {} },
            bootstrap: { Modal: { getOrCreateInstance: () => ({ show() {}, hide() {} }) } },
        },
        enteroDeUrl: (v) => (v ? Number(v) : null),
        guardarEnUrl() {},
        leerUrl: () => new URLSearchParams(''),
        mostrarPaginacion() {},
        paginar: (lista) => ({ items: lista, pagina: 1 }),
        prepararPaginacion() {},
        textoTotal: (n) => `${n} pacientes`,
        obtenerUsuario: async () => usuario,
        crearHistorialClinico: () => ({ abrir() {}, cerrar() {}, recargar: async () => { historialRecargas++; } }),
        cargarParentescos: async () => [],
        prepararFormularioPaciente: () => () => {},
        crearCombobox: () => ({ limpiar() {}, valor() { return null; } }),
        errorDomicilio: () => null,
        guardar() {},
        validarCamposPreventivos: () => ({}),
        validarNombrePersonal: () => null,
        prepararEdicionPaciente: () => () => {},
        catalogos: { obrasSociales: async () => [] },
        pacientes: {
            listar: async () => pacientesServidor,
            cambiarEstado: async (_id, e) => ({ estado: e === 'Activo' ? 1 : 2 }),
        },
        profesionales: { obtenerParaReasignacion: async () => [] },
        tutores: { listar: async () => [] },
        turnos: {
            listar: async () => turnosServidor,
            cancelarMultiple: async (ids) => {
                llamadasMultiple.push(ids);
                return { cantidad: ids.length, turnos: [] };
            },
        },
        coincideBusqueda: () => true,
        compararTexto: (a, b) => String(a).localeCompare(String(b)),
        badgeCud: () => '',
        bloqueError: (m) => `ERR:${m}`,
        botonCargando: (b, on) => {
            b.disabled = on;
            if (on) b.dataset.contenidoOriginal = 'orig';
            else delete b.dataset.contenidoOriginal;
        },
        bloqueCargando: () => 'CARGANDO',
        bloqueVacio: (m) => `VACIO:${m}`,
        capitalizar: (s) => s,
        celdaCud: () => '',
        confirmar: async (cfg) => {
            confirmaciones.push(cfg);
            return aceptarConfirmacion;
        },
        CUD: { VIGENTE: 'vigente', POR_VENCER: 'por_vencer', VENCIDO: 'vencido', SIN_CUD: 'sin_cud' },
        demorar: (fn) => fn,
        enlaceMail: (m) => m || '',
        estadoCud: () => ({ clave: 'vigente' }),
        formatearFecha: (iso) => {
            if (!iso) return '—';
            const [a, m, d] = iso.split('-');
            return `${d}/${m}/${a}`;
        },
        html: (partes, ...valores) =>
            partes.reduce((s, p, i) => {
                const v = valores[i];
                return s + p + (Array.isArray(v) ? v.join('') : (v ?? ''));
            }, ''),
        icono: (n) => `[${n}]`,
        iniciales: () => 'AF',
        mostrarError: (el, e) => { el.innerHTML = `ERROR:${e.message}`; },
        nombreCompleto: (p, { apellidoPrimero = false } = {}) =>
            (apellidoPrimero ? `${p.apellido}, ${p.nombre}` : `${p.nombre} ${p.apellido}`),
        notificar: (msg, tipo = 'exito') => avisos.push({ msg, tipo }),
        notificarError: (err) => avisos.push({ msg: err.message, tipo: 'error' }),
        renderizar: (el, contenido) => { el.innerHTML = String(contenido); },
    };

    vm.createContext(contexto);
    vm.runInContext(constSrc, contexto);
    vm.runInContext(fechasSrc, contexto);
    contexto.hoyISO = () => '2027-03-01';
    for (const fn of ['tienePermiso', 'esAdministrador', 'esProfesional']) {
        const i = layoutSrc.indexOf(`function ${fn}(`);
        vm.runInContext(layoutSrc.slice(i, layoutSrc.indexOf('\n}', i) + 2), contexto);
    }

    const extraerComp = (firma) => {
        const i = compSrc.indexOf(firma);
        assert.ok(i >= 0, `No encontrada ${firma}`);
        return compSrc.slice(i, compSrc.indexOf('\n}', i) + 2);
    };
    vm.runInContext(`
        let usuarioActual = null;
        const formatearHora = (h) => (h ? h.slice(0, 5) : '—');
        const idEstado = (t) => t.estado?.id ?? t.estado?.ID_EstadoTurno;
        const estaActivo = (t) => [1, 2].includes(idEstado(t));
        const originalNoIniciado = (t) => !t._iniciado;
        const yaEmpezo = (t) => Boolean(t._iniciado);
        const yaTermino = (t) => Boolean(t._terminado);
        const actualizarConLaHora = () => {};
        const prepararTurnos = ({ usuario }) => { usuarioActual = usuario; return { escuchar() {}, abrirNuevo() {}, abrirPendientes() {} }; };
        const conMayuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);
        const diaEnTexto = (f) => f;
        const nombrePaciente = (t) => \`\${t.paciente.apellido}, \${t.paciente.nombre}\`;
        const nombreProfesional = (t) => \`\${t.profesional.apellido}, \${t.profesional.nombre}\`;
        const claseTurno = (t) => (idEstado(t) === 3 ? 'is-cancelled' : 'is-pending');
        const badgeEstadoTurno = (e) => \`<span>\${e?.nombre ?? e?.Estado}</span>\`;
        const edadPaciente = () => '';
        const urlPaciente = (id) => '/pacientes/' + id;
        const accionesTurno = () => ({ principales: [], secundarias: [] });
        const masAcciones = () => '';
    `, contexto);
    vm.runInContext(extraerComp('function esTurnoCancelable('), contexto);
    vm.runInContext(extraerComp('function itemTurno('), contexto);
    vm.runInContext(extraerComp('function listaTurnos('), contexto);
    vm.runInContext(`
        async function obtenerTurnos() {
            const lista = await turnos.listar();
            return lista.map((t) => ({
                ...t,
                paciente_id: t.paciente?.id,
                profesional_id: t.profesional?.id,
                referenciaTemporal: 1000,
            }));
        }
    `, contexto);

    vm.runInContext(pacSrc, contexto);
    vm.runInContext(`
        globalThis.estadoPacientes = estado;
        globalThis.iniciarPacientes = iniciar;
        globalThis.abrirFichaPaciente = abrirFicha;
        globalThis.cargarTurnosFichaPaciente = cargarTurnosFicha;
        globalThis.renderBarraFicha = actualizarBarraSeleccionFicha;
    `, contexto);

    return {
        c: contexto,
        $,
        avisos,
        confirmaciones,
        llamadasMultiple,
        getHistorialRecargas: () => historialRecargas,
        setTurnos: (l) => { turnosServidor = l; },
        setPacientes: (l) => { pacientesServidor = l; },
        setAceptarConfirmacion: (v) => { aceptarConfirmacion = v; },
    };
}

test('Ficha de paciente: selección múltiple con Seleccionar todo solo en Próximos turnos cancelables', async () => {
    const usuarioPro = {
        id: 1, usuario: 'pro',
        rol: { id: 2, nombre: 'Profesional' },
        profesional: { id: 10, nombre: 'Luis', apellido: 'Prueba' },
        permisos: ['pacientes.ver', 'turnos.ver', 'turnos.editar'],
    };
    const env = entornoFichaPacientes(usuarioPro);
    env.setPacientes([
        { id_paciente: 50, nombre: 'Ana', apellido: 'Ficticia', dni: '40111222', fecha_nacimiento: '2010-05-05', direccion: 'Calle 1', numero_afiliado: '1', estado: 1, profesional_responsable: { id: 10 } },
        { id_paciente: 51, nombre: 'Juan', apellido: 'Otro', dni: '40333444', fecha_nacimiento: '2011-06-06', direccion: 'Calle 2', numero_afiliado: '2', estado: 1, profesional_responsable: { id: 10 } },
    ]);

    const tFut1 = turnoMock(401, '2027-03-04', { estadoId: 1, estadoNombre: 'Pendiente' });
    const tFut2 = turnoMock(402, '2027-03-08', { estadoId: 2, estadoNombre: 'Confirmado' });
    const tFutConSesion = turnoMock(403, '2027-03-11', { estadoId: 2, estadoNombre: 'Confirmado', diagnostico: 'Ya registrada' });
    const tRealizado = turnoMock(404, '2027-02-10', { estadoId: 4, estadoNombre: 'Realizado', iniciado: true });
    const tCancelado = turnoMock(405, '2027-02-15', { estadoId: 3, estadoNombre: 'Cancelado', iniciado: true });
    const tOtroPac = { ...turnoMock(499, '2027-03-09'), paciente: { id: 51, nombre: 'Juan', apellido: 'Otro' } };
    env.setTurnos([tFut1, tFut2, tFutConSesion, tRealizado, tCancelado, tOtroPac]);

    await env.c.iniciarPacientes();
    await new Promise(setImmediate);

    env.c.abrirFichaPaciente(50);
    await new Promise(setImmediate);

    // Sin activar modo selección no hay checkboxes ni barra
    let htmlTurnos = env.$('ficha-turnos').innerHTML;
    assert.match(htmlTurnos, /id="btn-ficha-modo-cancelacion"/);
    assert.doesNotMatch(htmlTurnos, /data-seleccion-turno/);

    // Activar modo selección en la ficha
    await env.$('ficha-cuerpo').emitir('click', {
        target: { closest: (s) => (s === '#btn-ficha-modo-cancelacion' ? env.$('btn-ficha-modo-cancelacion') : null) },
    });
    assert.equal(env.c.estadoPacientes.modoSeleccionFicha, true);
    htmlTurnos = env.$('ficha-turnos').innerHTML;
    assert.match(htmlTurnos, /id="btn-ficha-seleccionar-todo"[^>]*>[\s\S]*Seleccionar todo \(2\)/);

    // Checkboxes solo en Próximos turnos; Turnos anteriores (404, 405) sin checkboxes; 403 bloqueado
    assert.match(htmlTurnos, /data-seleccion-turno="401"/);
    assert.match(htmlTurnos, /data-seleccion-turno="402"/);
    assert.match(htmlTurnos, /data-seleccion-turno="403"[^>]*disabled/);
    assert.doesNotMatch(htmlTurnos, /data-seleccion-turno="404"/);
    assert.doesNotMatch(htmlTurnos, /data-seleccion-turno="405"/);
    assert.doesNotMatch(htmlTurnos, /data-seleccion-turno="499"/);

    // Poblar casillas simuladas y probar Seleccionar todo (2) -> Deseleccionar todo -> Seleccionar todo (2)
    const casillasDom = [
        { dataset: { seleccionTurno: '401' }, disabled: false, checked: false, closest: () => null },
        { dataset: { seleccionTurno: '402' }, disabled: false, checked: false, closest: () => null },
        { dataset: { seleccionTurno: '403' }, disabled: true, checked: false, closest: () => null },
    ];
    env.$('ficha-turnos')._casillas = casillasDom;

    await env.$('ficha-cuerpo').emitir('click', {
        target: { closest: (s) => (s === '#btn-ficha-seleccionar-todo' ? env.$('btn-ficha-seleccionar-todo') : null) },
    });
    assert.deepEqual([...env.c.estadoPacientes.seleccionadosFicha.keys()], [401, 402]);
    assert.equal(casillasDom[0].checked, true);
    assert.equal(casillasDom[1].checked, true);
    assert.equal(casillasDom[2].checked, false);
    assert.equal(env.$('ficha-seleccion-contador').textContent, '2 turnos seleccionados');
    assert.equal(env.$('btn-ficha-seleccionar-todo').textContent, 'Deseleccionar todo');
    assert.equal(env.$('btn-ficha-seleccionar-todo').getAttribute('aria-pressed'), 'true');
    assert.equal(env.$('btn-ficha-cancelar-seleccionados').disabled, false);
    assert.equal(env.$('btn-ficha-cancelar-seleccionados').querySelector('span:last-child').textContent, 'Cancelar seleccionados (2)');

    // Deseleccionar todo
    await env.$('ficha-cuerpo').emitir('click', {
        target: { closest: (s) => (s === '#btn-ficha-seleccionar-todo' ? env.$('btn-ficha-seleccionar-todo') : null) },
    });
    assert.equal(env.c.estadoPacientes.seleccionadosFicha.size, 0);
    assert.equal(casillasDom[0].checked, false);
    assert.equal(casillasDom[1].checked, false);
    assert.equal(env.$('btn-ficha-seleccionar-todo').textContent, 'Seleccionar todo (2)');
    assert.equal(env.$('btn-ficha-cancelar-seleccionados').disabled, true);

    // Re-seleccionar todo, recargar silenciosamente cuando 402 inicia -> reconcilia y deja solo 401
    await env.$('ficha-cuerpo').emitir('click', {
        target: { closest: (s) => (s === '#btn-ficha-seleccionar-todo' ? env.$('btn-ficha-seleccionar-todo') : null) },
    });
    assert.equal(env.c.estadoPacientes.seleccionadosFicha.size, 2);
    env.setTurnos([tFut1, { ...tFut2, _iniciado: true }, tFutConSesion, tRealizado, tCancelado, tOtroPac]);
    await env.c.cargarTurnosFichaPaciente({ silencioso: true });
    assert.deepEqual([...env.c.estadoPacientes.seleccionadosFicha.keys()], [401]);

    // Confirmar cancelación desde la ficha -> llama API y refresca historial + turnos
    env.setTurnos([
        { ...tFut1, estado: { id: 3, nombre: 'Cancelado' } },
        { ...tFut2, _iniciado: true },
        tFutConSesion, tRealizado, tCancelado, tOtroPac,
    ]);
    await env.$('ficha-cuerpo').emitir('click', {
        target: { closest: (s) => (s === '#btn-ficha-cancelar-seleccionados' ? env.$('btn-ficha-cancelar-seleccionados') : null) },
    });
    await new Promise(setImmediate);

    assert.equal(env.confirmaciones.length, 1);
    assert.equal(env.llamadasMultiple.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(env.llamadasMultiple[0])), [401]);
    assert.equal(env.c.estadoPacientes.modoSeleccionFicha, false);
    assert.equal(env.c.estadoPacientes.seleccionadosFicha.size, 0);
    assert.ok(env.getHistorialRecargas() >= 1);
});

test('Ficha de paciente: limpia selección al cerrar modal o cambiar paciente, respeta tope 100 y no toca /turnos/', async () => {
    const usuarioAdmin = {
        id: 2, usuario: 'admin',
        rol: { id: 1, nombre: 'Administrador' },
        profesional: null,
        permisos: ['pacientes.ver', 'turnos.ver', 'turnos.editar'],
    };
    const env = entornoFichaPacientes(usuarioAdmin);
    env.setPacientes([
        { id_paciente: 50, nombre: 'Ana', apellido: 'Ficticia', dni: '40111222', fecha_nacimiento: '2010-05-05', direccion: 'Calle 1', numero_afiliado: '1', estado: 1 },
        { id_paciente: 51, nombre: 'Juan', apellido: 'Otro', dni: '40333444', fecha_nacimiento: '2011-06-06', direccion: 'Calle 2', numero_afiliado: '2', estado: 1 },
    ]);
    const muchosTurnos = Array.from({ length: 102 }, (_, i) => turnoMock(500 + i, '2027-04-01'));
    env.setTurnos(muchosTurnos);

    await env.c.iniciarPacientes();
    await new Promise(setImmediate);

    env.c.abrirFichaPaciente(50);
    await new Promise(setImmediate);
    await env.$('ficha-cuerpo').emitir('click', {
        target: { closest: (s) => (s === '#btn-ficha-modo-cancelacion' ? env.$('btn-ficha-modo-cancelacion') : null) },
    });
    await env.$('ficha-cuerpo').emitir('click', {
        target: { closest: (s) => (s === '#btn-ficha-seleccionar-todo' ? env.$('btn-ficha-seleccionar-todo') : null) },
    });
    assert.equal(env.c.estadoPacientes.seleccionadosFicha.size, 102);

    // Superar el tope de 100 bloquea antes de confirmar y sin llamar a la API
    await env.$('ficha-cuerpo').emitir('click', {
        target: { closest: (s) => (s === '#btn-ficha-cancelar-seleccionados' ? env.$('btn-ficha-cancelar-seleccionados') : null) },
    });
    assert.equal(env.confirmaciones.length, 0);
    assert.equal(env.llamadasMultiple.length, 0);
    assert.ok(env.avisos.some((a) => a.tipo === 'error' && a.msg.includes('100 turnos')));

    // Cambiar de paciente limpia selección y modo
    env.c.abrirFichaPaciente(51);
    await new Promise(setImmediate);
    assert.equal(env.c.estadoPacientes.modoSeleccionFicha, false);
    assert.equal(env.c.estadoPacientes.seleccionadosFicha.size, 0);

    // Sin turnos cancelables para paciente 51 no aparece el botón de selección múltiple
    assert.doesNotMatch(env.$('ficha-turnos').innerHTML, /btn-ficha-modo-cancelacion/);

    // Cerrar modal #ficha-paciente limpia selección si estaba activa
    env.c.abrirFichaPaciente(50);
    await new Promise(setImmediate);
    await env.$('ficha-cuerpo').emitir('click', {
        target: { closest: (s) => (s === '#btn-ficha-modo-cancelacion' ? env.$('btn-ficha-modo-cancelacion') : null) },
    });
    await env.$('ficha-cuerpo').emitir('click', {
        target: { closest: (s) => (s === '#btn-ficha-seleccionar-todo' ? env.$('btn-ficha-seleccionar-todo') : null) },
    });
    assert.equal(env.c.estadoPacientes.seleccionadosFicha.size, 102);
    await env.$('ficha-paciente').emitir('hidden.bs.modal');
    assert.equal(env.c.estadoPacientes.modoSeleccionFicha, false);
    assert.equal(env.c.estadoPacientes.seleccionadosFicha.size, 0);

    // Confirmar que /turnos/ mantiene selección manual sin botón Seleccionar todo
    const turnosHtml = fs.readFileSync(path.join(__dirname, '../SistemaEduGes/Frontend/templates/turnos.html'), 'utf8');
    const turnosJs = leer('paginas/turnos.js');
    assert.doesNotMatch(turnosHtml, /seleccionar-todo|Seleccionar todo/);
    assert.doesNotMatch(turnosJs, /Seleccionar todo|seleccionarTodo/);
});
