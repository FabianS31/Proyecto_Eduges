// Ejecutar: node --test tests/test_reportes_autocompletados.cjs
// Código real con DOM y API ficticios; no realiza conexiones de red.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const base = path.join(__dirname, '../SistemaEduGes/Frontend/static/js');
const leer = (archivo) => fs.readFileSync(path.join(base, archivo), 'utf8');
const sinImports = (fuente) => fuente.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/\bexport /g, '');
const diferida = () => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
};

function entorno() {
    const nodos = new Map();
    function crear(id = '') {
        const clases = new Set();
        return {
            id, value: '', textContent: '', innerHTML: '', disabled: false,
            dataset: {}, style: {}, hidden: false, children: [], eventos: {},
            options: [{ text: 'Todos' }], selectedIndex: 0,
            classList: {
                add: (...items) => items.forEach((x) => clases.add(x)),
                remove: (...items) => items.forEach((x) => clases.delete(x)),
                contains: (x) => clases.has(x),
                toggle: (x, on) => on ? clases.add(x) : clases.delete(x),
            },
            addEventListener(nombre, fn) { (this.eventos[nombre] ??= []).push(fn); },
            async emitir(nombre, evento = {}) {
                for (const fn of this.eventos[nombre] || []) await fn({ target: this, preventDefault() {}, ...evento });
            },
            setAttribute(nombre, valor) { this[nombre] = valor; },
            removeAttribute(nombre) { delete this[nombre]; },
            append(...hijos) { this.children.push(...hijos); },
            appendChild(hijo) { this.children.push(hijo); },
            replaceWith(padre) { this.parent = padre; },
            querySelectorAll() { return []; },
            click() {}, remove() {}, reset() {},
        };
    }
    const nodo = (id) => {
        if (!nodos.has(id)) nodos.set(id, crear(id));
        return nodos.get(id);
    };
    const radios = ['turnos', 'pacientes', 'profesionales'].map((tipo) => {
        const radio = nodo(`tab-${tipo}`); radio.value = tipo; return radio;
    });
    const contexto = {
        console: { warn() {}, error() {} }, AbortController,
        document: {
            getElementById: nodo, createElement: () => crear(),
            querySelector: () => null,
            querySelectorAll: (selector) => selector.includes('tipo_reporte') ? radios : [],
            addEventListener() {}, body: crear(), activeElement: null,
        },
        window: {
            eventos: {},
            addEventListener(nombre, fn, opciones = {}) {
                (this.eventos[nombre] ??= []).push({ fn, once: Boolean(opciones?.once) });
            },
            emitir(nombre, evento = {}) {
                const pendientes = this.eventos[nombre] || [];
                this.eventos[nombre] = pendientes.filter((item) => !item.once);
                for (const item of pendientes) item.fn(evento);
            },
            print() { contexto.impresiones++; },
        },
        impresiones: 0, descargas: [], avisos: [],
        Blob: class { constructor(partes) { contexto.descargas.push(partes.join('')); } },
        URL: { createObjectURL: () => 'blob:ficticio', revokeObjectURL() {} },
        pacientes: { listar: async () => [] }, profesionales: { listar: async () => [] },
        tutores: { listar: async () => [] },
        reportes: Object.fromEntries(['turnos', 'pacientes', 'profesionales'].map((tipo) => [tipo, async () => ({ total: 0, resultados: [] })])),
        crearCombobox: () => ({ limpiar() {} }),
        buscarEnLista: (opciones) => async (texto) => opciones.filter((p) => p.texto.toLowerCase().includes(texto.toLowerCase())),
        coincideBusqueda: (campos, texto) => campos.join(' ').toLowerCase().includes(texto.toLowerCase()),
        normalizarTexto: (texto) => texto.toLowerCase(),
        html: (partes, ...valores) => partes.reduce((s, p, i) => s + p + (valores[i] ?? ''), ''),
        renderizar: (el, contenido) => { el.innerHTML = String(contenido); },
        botonCargando: (el, on) => { el.disabled = on; },
        bloqueCargando: () => 'CARGANDO', bloqueError: (m) => `ERROR: ${m}`,
        bloqueVacio: (m) => `VACIO: ${m}`, icono: () => '',
        notificar: (m) => contexto.avisos.push(m), notificarError: (e) => contexto.avisos.push(e.message),
        mensajeDeError: (e) => e.message, demorar: (fn) => fn,
        edad: () => 10, estadoCud: () => 'vigente', badgeCud: () => '',
        enlaceMail: (v) => v || '', enlaceTelefono: (v) => v || '',
        formatearFecha: (v) => v || '', nombreCompleto: () => 'Persona ficticia',
        hoyISO: () => '2026-11-10',
    };
    vm.createContext(contexto);
    return { c: contexto, nodo, ejecutar: (s) => vm.runInContext(s, contexto) };
}

function reportesEntorno() {
    const e = entorno();
    e.ejecutar(sinImports(leer('paginas/reportes.js')));
    e.ejecutar('globalThis.estadoPrueba = estado; conectarEventos(); invalidarReporte();');
    return e;
}

const turno = (id) => ({ id, fecha: '2026-11-10', hora: '09:00', paciente: { nombre: 'Ana', apellido: 'Ficticia' }, profesional: { nombre: 'Luis', apellido: 'Prueba' }, estado: { id: 1, nombre: 'Pendiente' } });

test('Turnos: catálogo autorizado completo, único, normalizado y compartido entre teclas', async () => {
    const e = reportesEntorno();
    e.ejecutar(sinImports(leer('texto.js')));
    e.ejecutar(sinImports(leer('componentes/combobox.js')));
    e.c.pacientes.listar = async () => { assert.fail('No consultar directorio'); };
    const pendiente = diferida();
    let llamadas = 0;
    e.c.reportes.turnos = () => { llamadas++; return pendiente.promise; };
    const a = e.c.sugerirPacientesTurnos('BENI');
    const b = e.c.sugerirPacientesTurnos('Bení');
    pendiente.resolve({ resultados: [
        { paciente: { id: 1, nombre: 'Actual', apellido: 'Propia' } },
        { paciente: { id: 2, nombre: 'Histórica', apellido: 'Benítez' }, nota_sesion: 'Privada' },
        { paciente: { id: 2, nombre: 'Histórica', apellido: 'Benítez' } },
        { paciente: { id: 3, nombre: 'SoloNombre' } }, { paciente: {} },
    ] });
    assert.equal((await a).length, 1);
    assert.equal((await b)[0].valor, 2);
    assert.equal((await e.c.sugerirPacientesTurnos('Actual'))[0].valor, 1);
    assert.equal((await e.c.sugerirPacientesTurnos('Ajeno')).length, 0);
    assert.equal((await e.c.sugerirPacientesTurnos('SoloNombre'))[0].texto, 'SoloNombre');
    assert.deepEqual(Object.keys((await a)[0]).sort(), ['texto', 'valor']);
    assert.equal(llamadas, 1);
});

test('Turnos: reutiliza carga completa, renueva tras filtros y reintenta errores', async () => {
    const e = reportesEntorno();
    let llamadas = 0;
    const fila = { ...turno(1), paciente: { id: 9, nombre: 'Histórica', apellido: 'Propia' } };
    e.c.reportes.turnos = async (f = {}) => {
        llamadas++;
        return { resultados: f.estado_id ? [] : [fila] };
    };
    await e.c.consultarReporte();
    assert.equal((await e.c.sugerirPacientesTurnos('Histórica')).length, 1);
    assert.equal(llamadas, 1);
    e.nodo('filtro-turno-estado').value = '3';
    await e.c.consultarReporte();
    assert.equal(e.c.estadoPrueba.resultados.length, 0);
    assert.equal((await e.c.sugerirPacientesTurnos('Histórica')).length, 1);
    assert.equal(llamadas, 3);
    assert.equal(e.c.estadoPrueba.resultados.length, 0); // sugerencias no cambian tabla/KPIs
    e.ejecutar('pacientesTurnosCache = null');
    e.c.reportes.turnos = async () => { throw new Error('Sin conexión'); };
    await assert.rejects(e.c.sugerirPacientesTurnos('Histórica'), /Sin conexión/);
    e.c.reportes.turnos = async () => ({ resultados: [] });
    assert.equal((await e.c.sugerirPacientesTurnos('Histórica')).length, 0);
});

test('Turnos: una respuesta anterior pendiente no restaura opciones obsoletas', async () => {
    const e = reportesEntorno();
    const antigua = diferida();
    e.c.reportes.turnos = () => antigua.promise;
    const busqueda = e.c.sugerirPacientesTurnos('Anterior');
    e.c.reportes.turnos = async () => ({ resultados: [] });
    await e.c.consultarReporte();
    antigua.resolve({ resultados: [{ paciente: { id: 1, nombre: 'Anterior' } }] });
    assert.equal((await busqueda).length, 0);
});

for (const profesional of [false, true]) {
    test(`Ficha y mensajes de pacientes: ${profesional ? 'Profesional' : 'Administrador'}`, () => {
        const e = entorno();
        e.c.$ = e.nodo;
        e.c.estado = { todos: [], filtros: { q: '' }, usuario: {}, acciones: false };
        e.c.esProfesional = () => profesional;
        e.c.esAdministrador = () => !profesional;
        e.c.ESTADO_PACIENTE = { ACTIVO: 1 };
        e.c.historialClinico = { cerrar() {}, abrir() {} };
        e.c.guardarEstadoEnUrl = () => {};
        e.c.panelFicha = () => ({ show() {} });
        e.c.cargarTurnosFicha = e.c.cargarTutoresFicha = () => {};
        e.c.textoEdad = () => '10 años';
        const fuente = leer('paginas/pacientes.js');
        e.ejecutar(fuente.slice(fuente.indexOf('function mensajeVacio()'), fuente.indexOf('function mostrarListado()')));
        e.ejecutar(fuente.slice(fuente.indexOf('function abrirFicha('), fuente.indexOf('const puedeAgendar')));
        const ui = leer('ui.js');
        e.ejecutar(sinImports(ui.slice(ui.indexOf('class HtmlSeguro'), ui.indexOf('const FORMATO_FECHA_LARGA'))));
        assert.match(e.c.mensajeVacio(), profesional ? /asignados/ : /cargados/);
        e.c.estado.filtros.q = 'Inexistente';
        assert.match(e.c.mensajeVacio(), /búsqueda y los filtros actuales/);
        e.c.estado.filtros.q = '';
        const p = { id_paciente: 1, estado: 1, numero_afiliado: 'AF123', cud_numero: 'CUD456',
            cud_vencimiento: '2027-01-01', fecha_alta: '2026-01-01', cud: { clave: 'vigente' } };
        e.c.CUD = { VENCIDO: 'vencido', POR_VENCER: 'por_vencer' };
        e.c.ALERTA = 'alerta';
        e.c.CRITERIOS = { apellido: () => 0 };
        e.c.coincide = () => false;
        e.ejecutar(fuente.slice(fuente.indexOf('function filtrados()'), fuente.indexOf('// Presentación')));
        e.c.estado.todos = [p];
        for (const filtros of [{ estado: 'Inactivo' }, { obraSocial: '99' }, { cud: 'vencido' },
            { altaDesde: '2028-01-01' }, { altaHasta: '2000-01-01' }, { estado: 'Inactivo', cud: 'vencido' }]) {
            e.c.estado.filtros = { q: '', orden: 'apellido', ...filtros };
            assert.equal(e.c.filtrados().length, 0);
            assert.equal(e.c.mensajeVacio(), 'No hay pacientes que coincidan con los filtros seleccionados');
        }
        e.c.estado.filtros = { q: '', orden: 'apellido' };
        assert.equal(e.c.filtrados().length, 1); // limpiar recupera el conjunto original
        assert.equal(e.c.estado.todos.length, 1);
        for (const cobertura of [undefined, { nombre: 'Cobertura existente' }, { nombre: '<OS> & "Salud"' }]) {
            p.obra_social = cobertura;
            e.c.abrirFicha(1);
            const ficha = e.nodo('ficha-cuerpo').innerHTML;
            assert.match(ficha, /AF123/);
            assert.match(ficha, /CUD456/);
            assert.match(ficha, /2027-01-01/);
            assert.match(ficha, !cobertura ? /<dd>—<\/dd>/ : cobertura.nombre.startsWith('<')
                ? /&lt;OS&gt; &amp; &quot;Salud&quot;/ : /Cobertura existente/);
            assert.doesNotMatch(ficha, /<OS>/);
        }
    });
}

test('Profesional: pacientes autorizados en pestaña, filtros, indicadores, CSV e impresión', async () => {
    const e = reportesEntorno();
    e.c.estadoPrueba.esPro = true;
    e.c.estadoPrueba.usuario = { rol: { nombre: 'Profesional' } };
    e.c.configurarPermisosYRoles();
    assert.equal(e.nodo('tab-pacientes').hidden, false);
    assert.equal(e.nodo('tab-profesionales').hidden, true);
    e.c.estadoPrueba.tipo = 'pacientes';
    e.c.pacientes.listar = async () => { throw new Error('No usar listado auxiliar'); };
    const filas = [
        { id: 1, nombre: 'Activa', apellido: 'Propia', estado: { id: 1, nombre: 'Activo' },
          obra_social: { id: 8, nombre: 'Obra A' }, profesionales_asignados: [{ id: 1, nombre: 'Luis', apellido: 'Prueba' }] },
        { id: 2, nombre: 'Inactiva', apellido: 'Propia', estado: { id: 2, nombre: 'Inactivo' },
          obra_social: { id: 9, nombre: 'Obra B' }, profesionales_asignados: [] },
    ];
    e.c.reportes.pacientes = async (f = {}) => {
        const resultados = filas.filter(p => (!f.estado_id || p.estado.id === f.estado_id)
            && (!f.obra_social_id || p.obra_social.id === f.obra_social_id));
        return { total: resultados.length, resultados };
    };
    await e.c.consultarReporte();
    assert.equal(e.c.estadoPrueba.resultados.length, 2);
    assert.match(e.nodo('reporte-kpis').innerHTML, /eg-stat__value">2<\/span>/);
    assert.equal((e.nodo('reporte-kpis').innerHTML.match(/eg-stat__value">1<\/span>/g) || []).length, 2);
    assert.match(e.nodo('reporte-cuerpo').innerHTML, /Prueba, Luis/);
    assert.match(e.nodo('reporte-cuerpo').innerHTML, /Sin asignación vigente/);
    const sugerencias = await e.c.sugerirPacientes('Inactiva');
    assert.equal(sugerencias[0].valor, 2);
    e.nodo('filtro-paciente-estado').value = '2';
    e.nodo('filtro-paciente-obra-social').value = '9';
    await e.c.consultarReporte();
    assert.equal(e.nodo('reporte-total').textContent, '1 registro');
    assert.doesNotMatch(e.nodo('reporte-cuerpo').innerHTML, />Activa/);
    await e.nodo('btn-exportar-csv').emitir('click');
    assert.equal(e.c.descargas[0].split('\r\n').length, 2);
    assert.match(e.c.descargas[0], /Inactiva/);
    assert.doesNotMatch(e.c.descargas[0], /"Activa"|diagnostico|nota_sesion/);
    await e.nodo('btn-imprimir').emitir('click');
    assert.equal(e.c.impresiones, 1);
    assert.match(e.nodo('print-reporte-titulo').textContent, /Mis Pacientes Autorizados/);
    e.c.reportes.pacientes = async () => { throw new Error('Fallo controlado'); };
    await e.c.consultarReporte();
    sinResultados(e);
    assert.equal(e.c.asignacionesPaciente({}), 'Asignación no disponible');
});

test('Profesional carga obras sociales y tutores para pacientes sin catálogo de profesionales', async () => {
    const e = reportesEntorno();
    e.c.estadoPrueba.esPro = true;
    e.c.catalogos = { obrasSociales: async () => [{ id: 8, nombre: 'Obra ficticia' }] };
    e.c.tutores.listar = async () => [{ id: 7, nombre: 'Tutor autorizado' }];
    e.c.profesionales.listar = async () => { assert.fail('No corresponde'); };
    await e.c.cargarCatalogos();
    assert.match(e.nodo('filtro-paciente-obra-social').innerHTML, /Obra ficticia/);
    assert.match(e.nodo('filtro-paciente-tutor').innerHTML, /Tutor autorizado/);
});

for (const esPro of [true, false]) {
    test(`H03: tabla, totales, indicadores, CSV e impresion usan respuesta autorizada (${esPro ? 'Profesional' : 'Administrador'})`, async () => {
        const e = reportesEntorno();
        e.c.estadoPrueba.esPro = esPro;
        e.c.estadoPrueba.usuario = { rol: { nombre: esPro ? 'Profesional' : 'Administrador' } };
        const propio = { ...turno(101), trabajo_sesion: 'Trabajo propio', nota_sesion: 'Nota privada' };
        const anterior = { ...turno(202), profesional: { nombre: 'Anterior', apellido: 'Otro' } };
        const autorizados = esPro ? [propio] : [turno(101), anterior];
        e.c.reportes.turnos = async () => ({ total: autorizados.length, resultados: autorizados });
        await e.c.consultarReporte();
        assert.equal(e.c.estadoPrueba.resultados.length, autorizados.length);
        assert.equal(e.nodo('reporte-total').textContent, `${autorizados.length} ${esPro ? 'registro' : 'registros'}`);
        assert.match(e.nodo('reporte-kpis').innerHTML, new RegExp(`eg-stat__value">${autorizados.length}</span>`));
        const tabla = e.nodo('reporte-cuerpo').innerHTML;
        if (esPro) assert.doesNotMatch(tabla, /Anterior/);
        else assert.match(tabla, /Anterior/);
        await e.nodo('btn-exportar-csv').emitir('click');
        assert.equal(e.c.descargas[0].split('\r\n').length, autorizados.length + 1);
        assert.doesNotMatch(e.c.descargas[0], /Nota privada/);
        if (esPro) assert.doesNotMatch(e.c.descargas[0], /Anterior/);
        else assert.doesNotMatch(e.c.descargas[0], /Trabajo propio|Nota privada/);
        await e.nodo('btn-imprimir').emitir('click');
        assert.equal(e.c.impresiones, 1);
        assert.equal(e.nodo('reporte-cuerpo').innerHTML, tabla);
    });
}

function sinResultados(e) {
    assert.equal(e.c.estadoPrueba.resultados.length, 0);
    assert.equal(e.c.estadoPrueba.resultadosVigentes, false);
    assert.equal(e.nodo('btn-exportar-csv').disabled, true);
    assert.equal(e.nodo('btn-imprimir').disabled, true);
    assert.equal(e.nodo('reporte-cuerpo').innerHTML, '');
    assert.equal(e.nodo('reporte-kpis').innerHTML, '');
    assert.equal(e.nodo('reporte-tabla-contenedor').classList.contains('d-none'), true);
    assert.equal(e.c.estadoPrueba.cargando, false);
    assert.equal(e.nodo('btn-aplicar-filtros').disabled, false);
}

test('H4: éxito conserva resultados, filtros, CSV e impresión', async () => {
    const e = reportesEntorno();
    let filtros;
    e.c.reportes.turnos = async (params) => { filtros = params; return { total: 1, resultados: [turno(1)] }; };
    e.nodo('filtro-turno-desde').value = '2026-11-01';
    e.nodo('filtro-turno-estado').value = '1';
    await e.c.consultarReporte();
    assert.deepEqual(JSON.parse(JSON.stringify(filtros)), { fecha_desde: '2026-11-01', estado_id: 1 });
    assert.equal(e.c.estadoPrueba.resultados[0].id, 1);
    assert.equal(e.nodo('reporte-tabla-contenedor').classList.contains('d-none'), false);
    assert.equal(e.nodo('btn-exportar-csv').disabled, false);
    await e.nodo('btn-exportar-csv').emitir('click');
    await e.nodo('btn-imprimir').emitir('click');
    assert.equal(e.c.descargas.length, 1);
    assert.match(e.c.descargas[0], /Ficticia/);
    assert.equal(e.c.impresiones, 1);
});

for (const tipo of ['turnos', 'pacientes']) {
    test(`H4: rango inválido de ${tipo} limpia datos y no consulta`, async () => {
        const e = reportesEntorno();
        e.c.reportes.turnos = async () => ({ total: 1, resultados: [turno(1)] });
        await e.c.consultarReporte();
        e.c.estadoPrueba.tipo = tipo;
        const prefijo = tipo === 'turnos' ? 'filtro-turno' : 'filtro-paciente-alta';
        e.nodo(`${prefijo}-desde`).value = '2026-11-20';
        e.nodo(`${prefijo}-hasta`).value = '2026-11-01';
        e.c.reportes[tipo] = async () => { assert.fail('No debe consultar'); };
        await e.c.consultarReporte();
        sinResultados(e);
        assert.match(e.nodo('reporte-estado').innerHTML, /ERROR.*Desde/);
        await e.nodo('btn-exportar-csv').emitir('click');
        await e.nodo('btn-imprimir').emitir('click');
        assert.equal(e.c.descargas.length, 0);
        assert.equal(e.c.impresiones, 0);
    });
}

for (const tipo of ['turnos', 'pacientes', 'profesionales']) {
    test(`H4: error y recuperación de ${tipo}, incluyendo vacío válido`, async () => {
        const e = reportesEntorno();
        e.c.reportes.turnos = async () => ({ total: 1, resultados: [turno(1)] });
        await e.c.consultarReporte();
        e.c.estadoPrueba.tipo = tipo;
        e.c.reportes[tipo] = async () => { throw new Error('Sin conexión'); };
        await e.c.consultarReporte();
        sinResultados(e);
        assert.match(e.nodo('reporte-estado').innerHTML, /ERROR/);
        e.c.reportes[tipo] = async () => ({ total: 0, resultados: [] });
        await e.c.consultarReporte();
        assert.equal(e.c.estadoPrueba.resultadosVigentes, true);
        assert.equal(e.c.estadoPrueba.cargando, false);
        assert.match(e.nodo('reporte-estado').innerHTML, /VACIO/);
        await e.nodo('btn-exportar-csv').emitir('click');
        assert.equal(e.c.descargas.length, 0);
    });
}

test('H4: cambiar filtros invalida la respuesta que todavía está en vuelo', async () => {
    const e = reportesEntorno();
    const pendiente = diferida();
    e.c.reportes.turnos = () => pendiente.promise;
    const consulta = e.c.consultarReporte();
    assert.equal(e.nodo('btn-exportar-csv').disabled, true);
    await e.nodo('filtros-reporte').emitir('input');
    pendiente.resolve({ total: 1, resultados: [turno(1)] });
    await consulta;
    sinResultados(e);
    assert.match(e.nodo('reporte-estado').innerHTML, /Aplicá/);
});

for (const falla of [false, true]) {
    test(`H4: respuesta anterior ${falla ? 'fallida' : 'exitosa'} no pisa una consulta nueva`, async () => {
        const e = reportesEntorno();
        const vieja = diferida();
        e.c.reportes.turnos = () => vieja.promise;
        const anterior = e.c.consultarReporte();
        e.c.reportes.profesionales = async () => ({ total: 1, resultados: [{ id: 9, nombre: 'Nuevo', apellido: 'Ficticio' }] });
        await e.nodo('tab-profesionales').emitir('change');
        if (falla) vieja.reject(new Error('Fallo viejo'));
        else vieja.resolve({ total: 1, resultados: [turno(1)] });
        await anterior;
        assert.equal(e.c.estadoPrueba.tipo, 'profesionales');
        assert.equal(e.c.estadoPrueba.resultados[0].id, 9);
        assert.equal(e.c.estadoPrueba.resultadosVigentes, true);
        assert.equal(e.nodo('btn-exportar-csv').disabled, false);
    });
}

const proveedores = [
    ['pacientes en reportes', 'pacientes', 'sugerirPacientes', () => sinImports(leer('paginas/reportes.js'))],
    ['profesionales en reportes', 'profesionales', 'sugerirProfesionales', () => sinImports(leer('paginas/reportes.js'))],
    ['tutores en alta', 'tutores', 'sugerirTutores', () => sinImports(leer('componentes/formulario-paciente.js'))],
    ['tutores en ficha', 'tutores', 'sugerirTutoresAgregar', () => {
        const s = leer('paginas/pacientes.js');
        const inicio = s.indexOf('    let tutoresDisponibles', s.indexOf('function prepararGestionTutores'));
        return 'const estado = { fichaId: 100 };\n' + s.slice(inicio, s.indexOf('    const comboboxAddTutor', inicio));
    }],
    ['tutores en turnos', 'tutores', 'sugerirTutoresConPacientes', () => {
        const s = leer('componentes/turnos.js');
        const inicio = s.indexOf('async function sugerirTutoresConPacientes');
        return s.slice(inicio, s.indexOf('// Horarios', inicio));
    }],
];

for (const [nombre, api, funcion, fuente] of proveedores) {
    function preparar() {
        const e = entorno();
        e.c.$ = e.nodo;
        e.ejecutar(fuente());
        return e;
    }
    test(`H6: ${nombre} propaga error y reintenta la siguiente búsqueda`, async () => {
        const e = preparar();
        let llamadas = 0;
        e.c[api].listar = async () => {
            llamadas++;
            if (llamadas === 1) throw new Error('Sin conexión');
            return [{ id: 1, id_paciente: 1, id_profesional: 1, nombre: 'Ana', apellido: 'Ficticia' }];
        };
        await assert.rejects(e.c[funcion]('Ana'), /Sin conexión/);
        const opciones = await e.c[funcion]('Ana');
        assert.equal(opciones.length, 1);
        assert.equal(llamadas, 2);
    });
    test(`H6: ${nombre} acepta vacío válido sin mostrar error`, async () => {
        const e = preparar();
        let llamadas = 0;
        e.c[api].listar = async () => { llamadas++; return []; };
        assert.equal((await e.c[funcion]('Ana')).length, 0);
        assert.equal((await e.c[funcion]('Ana')).length, 0);
        assert.equal(llamadas, nombre === 'tutores en turnos' ? 2 : 1);
    });
}

test('H6: combobox distingue error de vacío y no permite elegir opciones anteriores', async () => {
    const e = entorno();
    e.ejecutar(sinImports(leer('componentes/combobox.js')));
    const input = e.nodo('busqueda');
    e.c.document.activeElement = input;
    let modo = 'exito', elegidas = 0;
    e.c.crearCombobox(input, {
        buscar: async () => {
            if (modo === 'error') throw new Error('Sin conexión');
            return modo === 'vacio' ? [] : [{ valor: 1, texto: 'Ana' }];
        },
        mensajeVacio: 'Sin coincidencias', alElegir: () => elegidas++,
    });
    const lista = input.parent.children[1];
    await input.emitir('keydown', { key: 'ArrowDown' });
    await new Promise(setImmediate);
    modo = 'error';
    await input.emitir('input');
    await new Promise(setImmediate);
    assert.match(lista.innerHTML, /Sin conexión/);
    await input.emitir('keydown', { key: 'Enter' });
    assert.equal(elegidas, 0);
    modo = 'vacio';
    await input.emitir('input');
    await new Promise(setImmediate);
    assert.match(lista.innerHTML, /Sin coincidencias/);
    modo = 'exito';
    await input.emitir('input');
    await new Promise(setImmediate);
    assert.match(lista.innerHTML, /Ana/);
});

for (const [tipo, campo, combo, parametro] of [
    ['turnos', 'filtro-turno-busqueda', 'turnos', 'paciente_id'],
    ['pacientes', 'filtro-paciente-q', 'pacientes', 'paciente_id'],
    ['profesionales', 'filtro-profesional-q', 'profesionales', 'profesional_id'],
]) {
    test(`Selección exacta, edición, limpieza y exportación: ${tipo}`, async () => {
        const e = entorno();
        e.ejecutar(sinImports(leer('componentes/combobox.js')));
        e.ejecutar(sinImports(leer('paginas/reportes.js')));
        e.ejecutar('globalThis.estadoPrueba = estado; globalThis.combosPrueba = combos; conectarEventos();');
        e.c.estadoPrueba.tipo = tipo;
        const filas = [1, 2].map(id => tipo === 'turnos' ? turno(id) :
            { id, nombre: 'Ana', apellido: 'Ficticia', dni: `SINTETICO-${id}` });
        let parametros;
        e.c.reportes[tipo] = async params => {
            parametros = params;
            const resultados = params[parametro] ? filas.filter(f => f.id === params[parametro]) : filas;
            return { total: resultados.length, resultados };
        };
        e.c.combosPrueba[combo].elegir({ valor: 2, texto: 'Ficticia, Ana' });
        await new Promise(setImmediate);
        assert.equal(parametros[parametro], 2);
        assert.equal(e.c.estadoPrueba.resultados.length, 1);
        assert.equal(e.c.estadoPrueba.resultados[0].id, 2);
        await e.nodo('btn-exportar-csv').emitir('click');
        assert.equal(e.c.descargas[0].split('\r\n').length, 2);
        await e.nodo('btn-imprimir').emitir('click');
        assert.match(e.nodo('print-criterios').textContent, /ID 2/);
        assert.match(e.nodo('print-criterios').textContent, /Total: 1/);
        e.nodo(campo).value = 'Ana';
        await e.nodo(campo).emitir('input');
        assert.equal(e.nodo(campo).dataset.valor, '');
        assert.equal(e.c.estadoPrueba.resultadosVigentes, false);
        await e.c.consultarReporte();
        assert.equal(parametros[parametro], undefined);
        assert.equal(e.c.estadoPrueba.resultados.length, 2);
        e.c.combosPrueba[combo].elegir({ valor: 1, texto: 'Ficticia, Ana' });
        await new Promise(setImmediate);
        await e.nodo('btn-limpiar-filtros').emitir('click');
        assert.equal(e.nodo(campo).value, '');
        assert.equal(e.nodo(campo).dataset.valor, '');
        assert.equal(parametros[parametro], undefined);
        assert.equal(e.c.estadoPrueba.resultados.length, 2);
    });
}

test('Catálogos: tres especialidades, error visible, reintento y selección conservada', async () => {
    const e = reportesEntorno();
    let falla = true;
    e.c.catalogos = {
        obrasSociales: async () => [],
        especialidades: async () => {
            if (falla) throw new Error('Fallo sintético');
            return [{ id: 7, nombre: 'Especialidad A' }, { id: 8, nombre: 'Especialidad B' }, { id: 9, nombre: 'Especialidad C' }];
        },
    };
    e.nodo('filtro-turno-profesional').value = '42';
    await e.c.cargarCatalogos();
    assert.equal(e.nodo('reportes-catalogos-error').hidden, false);
    assert.match(e.nodo('reportes-catalogos-mensaje').textContent, /especialidades/);
    falla = false;
    await e.nodo('btn-reintentar-catalogos').emitir('click');
    assert.equal(e.nodo('reportes-catalogos-error').hidden, true);
    for (const id of [7, 8, 9]) assert.match(e.nodo('filtro-profesional-especialidad').innerHTML, new RegExp(`value="${id}"`));
    assert.equal(e.nodo('filtro-turno-profesional').value, '42');
    e.c.estadoPrueba.tipo = 'profesionales';
    e.nodo('filtro-profesional-especialidad').value = '8';
    e.c.reportes.profesionales = async params => {
        assert.equal(params.especialidad_id, 8);
        return { total: 0, resultados: [] };
    };
    await e.c.consultarReporte();
});

test('Impresión refleja inactivos, fechas de alta y búsqueda', async () => {
    const e = reportesEntorno();
    e.c.estadoPrueba.tipo = 'pacientes';
    e.nodo('filtro-paciente-estado').value = '2';
    e.nodo('filtro-paciente-estado').options = [{ text: 'Inactivo' }];
    e.nodo('filtro-paciente-alta-desde').value = '2026-01-01';
    e.nodo('filtro-paciente-alta-hasta').value = '2026-11-01';
    e.nodo('filtro-paciente-q').value = 'Ana';
    await e.c.consultarReporte();
    assert.match(e.nodo('print-periodo').textContent, /2026-01-01.*2026-11-01/);
    assert.match(e.nodo('print-criterios').textContent, /Inactivo.*Búsqueda: Ana/);
    assert.doesNotMatch(e.nodo('print-periodo').textContent, /Padrón activo/);
    e.c.estadoPrueba.tipo = 'profesionales';
    e.nodo('filtro-profesional-estado').value = '2';
    e.nodo('filtro-profesional-estado').options = [{ text: 'Inactivo' }];
    await e.c.consultarReporte();
    assert.match(e.nodo('print-criterios').textContent, /Inactivo/);
    assert.doesNotMatch(e.nodo('print-periodo').textContent, /Nómina activa/);
});

test('Etapa 1: reportes.html elimina filtro trabajo_sesion y alinea grilla e impresión', () => {
    const template = fs.readFileSync(path.join(base, '../../templates/reportes.html'), 'utf8');
    assert.doesNotMatch(template, /id="campo-turno-trabajo"/);
    assert.doesNotMatch(template, /id="filtro-turno-trabajo"/);
    assert.doesNotMatch(template, /name="trabajo_sesion"/);
    assert.doesNotMatch(template, /#campo-turno-trabajo/);
    assert.match(template, /#filtros-reporte\[data-tipo="turnos"\] #campo-turno-profesional\[hidden\] ~ #campo-turno-tutor \{[\s\S]*?grid-column:\s*span 2;/);

    const bloquePrint = template.match(/#filtros-reporte\[data-tipo="turnos"\] ~ \.eg-card th:nth-child[\s\S]*?(?=#filtros-reporte\[data-tipo="profesionales"\])/)?.[0] || '';
    const anchos = [...bloquePrint.matchAll(/th:nth-child\((\d+)\)\s*\{\s*width:\s*(\d+)%/g)].map((m) => [Number(m[1]), Number(m[2])]);
    assert.deepEqual(anchos.map(([col]) => col), [1, 2, 3, 4]);
    assert.equal(anchos.reduce((s, [, pct]) => s + pct, 0), 100);
});

for (const rol of ['Profesional', 'Administrador', 'SuperAdministrador']) {
    test(`Etapa 1 (${rol}): sin filtro ni columna clínica/Evolución y CSV unificado`, async () => {
        const e = reportesEntorno();
        const rolesId = { Administrador: 1, Profesional: 2, SuperAdministrador: 3 };
        e.c.estadoPrueba.usuario = { id: 1, usuario: 'demo', rol: { id: rolesId[rol], nombre: rol }, profesional: rol === 'Profesional' ? { id: 7 } : null, permisos: [] };
        e.c.estadoPrueba.esPro = rol === 'Profesional';
        e.c.configurarPermisosYRoles();

        const fila = {
            ...turno(15),
            estado: { id: 4, nombre: 'Realizado' },
            trabajo_sesion: 'Trabajo clínico confidencial',
            nota_sesion: 'Nota privada',
            diagnostico: 'Diagnóstico reservado',
        };
        let paramsRecibidos = null;
        e.c.reportes.turnos = async (params) => {
            paramsRecibidos = params;
            return { total: 1, resultados: [fila] };
        };

        await e.c.consultarReporte();
        assert.equal(paramsRecibidos.trabajo_sesion, undefined);

        const thead = e.nodo('reporte-thead').innerHTML;
        const thMatches = [...thead.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)];
        assert.equal(thMatches.length, 5);
        assert.equal(thMatches.filter((m) => !m[0].includes('d-print-none')).length, 4);
        assert.match(thMatches[4][0], /d-print-none/);
        assert.doesNotMatch(thead, /Trabajo de Sesión|Evolución/);
        assert.match(thead, /Fecha y Hora[\s\S]*Paciente[\s\S]*Profesional[\s\S]*Estado[\s\S]*Acciones/);

        const tbody = e.nodo('reporte-cuerpo').innerHTML;
        const tdMatches = [...tbody.matchAll(/<td\b[^>]*>/g)];
        assert.equal(tdMatches.length, 5);
        assert.doesNotMatch(tbody, /Trabajo clínico confidencial|Nota privada|Sesión registrada|text-truncate/);
        assert.match(tbody, new RegExp(rol === 'Profesional' ? 'Ver notas' : 'Ver sesión'));

        await e.nodo('btn-exportar-csv').emitir('click');
        const lineas = e.c.descargas[0].replace(/^\uFEFF/, '').split('\r\n');
        assert.equal(lineas.length, 2);
        assert.equal(lineas[0], '"ID";"Fecha";"Hora";"Paciente";"Profesional";"Estado"');
        assert.doesNotMatch(e.c.descargas[0], /Trabajo de Sesión|Trabajo clínico confidencial|Nota privada|Diagnóstico reservado/);

        await e.nodo('btn-imprimir').emitir('click');
        assert.equal(e.c.impresiones, 1);
        assert.doesNotMatch(e.nodo('print-criterios').textContent, /Trabajo de Sesión/);
    });
}

test('Etapa 1: botón Ver notas / Ver sesión sigue funcionando sin modificar datos de la tabla', async () => {
    for (const rol of ['Profesional', 'Administrador']) {
        const e = reportesEntorno();
        e.c.estadoPrueba.usuario = { id: 1, usuario: 'demo', rol: { id: rol === 'Profesional' ? 2 : 1, nombre: rol }, profesional: rol === 'Profesional' ? { id: 7 } : null, permisos: [] };
        e.c.estadoPrueba.esPro = rol === 'Profesional';
        let modalMostrado = 0;
        e.c.window.bootstrap = { Modal: { getOrCreateInstance: () => ({ show: () => { modalMostrado++; } }) } };
        e.c.sesiones = {
            obtener: async (id) => {
                assert.equal(String(id), '44');
                return rol === 'Profesional'
                    ? { diagnostico: 'Diag Clínico', trabajo_sesion: 'Trabajo Privado', nota_sesion: 'Nota Secreta' }
                    : { diagnostico: 'Diag Clínico' };
            },
        };
        const t = { ...turno(44), estado: { id: 4, nombre: 'Realizado' } };
        e.c.reportes.turnos = async () => ({ total: 1, resultados: [t] });
        await e.c.consultarReporte();

        await e.nodo('reporte-cuerpo').emitir('click', {
            target: { closest: (sel) => (sel === '[data-accion="ver-sesion"]' ? { dataset: { turnoId: '44' } } : null) },
        });
        await new Promise(setImmediate);

        assert.equal(modalMostrado, 1);
        assert.equal(e.nodo('det-sesion-resultado').textContent, 'Diag Clínico');
        assert.equal(Object.hasOwn(t, 'trabajo_sesion'), false);
        if (rol === 'Profesional') {
            assert.equal(e.nodo('det-sesion-trabajo').textContent, 'Trabajo Privado');
            assert.equal(e.nodo('det-sesion-nota-especial').textContent, 'Nota Secreta');
            assert.equal(e.nodo('det-sesion-aviso-admin').classList.contains('d-none'), true);
        } else {
            assert.equal(e.nodo('det-sesion-seccion-trabajo').classList.contains('d-none'), true);
            assert.equal(e.nodo('det-sesion-seccion-clinica').classList.contains('d-none'), true);
            assert.equal(e.nodo('det-sesion-aviso-admin').classList.contains('d-none'), false);
        }
    }
});

test('Etapa 1: cambio entre tipos de reporte y limpieza de filtros sin errores ni regresiones', async () => {
    const e = reportesEntorno();
    e.c.estadoPrueba.usuario = { id: 1, usuario: 'eduges', rol: { id: 3, nombre: 'SuperAdministrador' }, profesional: null, permisos: [] };
    e.c.reportes.turnos = async () => ({ total: 1, resultados: [turno(1)] });
    e.c.reportes.pacientes = async () => ({
        total: 1,
        resultados: [{ id: 2, nombre: 'Ana', apellido: 'Ficticia', dni: '12345678', estado: { id: 1, nombre: 'Activo' }, profesionales_asignados: [] }],
    });
    e.c.reportes.profesionales = async () => ({
        total: 1,
        resultados: [{ id: 3, nombre: 'Luis', apellido: 'Prueba', dni: '22334455', matricula: 'MP-1', estado_profesional: { id: 1, nombre: 'Activo' } }],
    });

    await e.nodo('tab-pacientes').emitir('change', { target: e.nodo('tab-pacientes') });
    assert.equal(e.c.estadoPrueba.tipo, 'pacientes');
    assert.equal(e.nodo('filtros-reporte').dataset.tipo, 'pacientes');
    assert.match(e.nodo('reporte-cuerpo').innerHTML, /Ficticia, Ana/);

    await e.nodo('tab-profesionales').emitir('change', { target: e.nodo('tab-profesionales') });
    assert.equal(e.c.estadoPrueba.tipo, 'profesionales');
    assert.match(e.nodo('reporte-cuerpo').innerHTML, /Prueba, Luis/);

    await e.nodo('tab-turnos').emitir('change', { target: e.nodo('tab-turnos') });
    assert.equal(e.c.estadoPrueba.tipo, 'turnos');
    await e.nodo('btn-limpiar-filtros').emitir('click');
    assert.equal(e.c.estadoPrueba.resultadosVigentes, true);
    assert.equal(e.c.avisos.length, 0);
});
test('Etapa 2: reportes.html incluye botón y contenedor independiente de impresión de sesión clínica', () => {
    const template = fs.readFileSync(path.join(base, '../../templates/reportes.html'), 'utf8');
    assert.match(template, /id="btn-imprimir-detalle-sesion"[^>]*disabled/);
    assert.match(template, /Imprimir \/ Guardar en PDF/);
    assert.match(template, /id="sesion-detalle-print"[^>]*class="[^"]*d-none/);
    assert.match(template, /EduGes — Detalle de Sesión Clínica/);
    for (const id of [
        'print-sesion-paciente',
        'print-sesion-fecha-hora',
        'print-sesion-profesional',
        'print-sesion-estado',
        'print-sesion-fecha-emision',
        'print-sesion-diagnostico',
        'print-sesion-trabajo',
        'print-sesion-nota',
        'print-sesion-seccion-trabajo',
        'print-sesion-seccion-nota',
    ]) {
        assert.match(template, new RegExp(`id="${id}"`));
    }
    assert.match(template, /body\.eg-print-sesion-modal[\s\S]*#sesion-detalle-print[\s\S]*display:\s*block\s*!important/);
    assert.match(template, /body\.eg-print-sesion-modal[\s\S]*\.modal-backdrop[\s\S]*display:\s*none\s*!important/);
});

const ROLES_AUTH_ME = {
    Administrador: { id: 1, nombre: 'Administrador' },
    Profesional: { id: 2, nombre: 'Profesional' },
    SuperAdministrador: { id: 3, nombre: 'SuperAdministrador' },
};

function prepararDetalleEntorno(rol) {
    const e = reportesEntorno();
    e.c.estadoPrueba.usuario = {
        id: 1,
        usuario: `usuario_${rol.toLowerCase()}`,
        rol: ROLES_AUTH_ME[rol],
        profesional: rol === 'Profesional' ? { id: 7, nombre: 'Luis', apellido: 'Prueba' } : null,
        permisos: ['turnos.ver', 'reportes.ver'],
    };
    assert.equal(Object.hasOwn(e.c.estadoPrueba.usuario, 'is_superuser'), false);
    e.c.estadoPrueba.esPro = rol === 'Profesional';
    e.c.window.bootstrap = { Modal: { getOrCreateInstance: () => ({ show() {}, hide() {} }) } };
    return e;
}

test('Etapa 2: Profesional autor imprime diagnóstico, trabajo y nota con texto seguro y estado real', async () => {
    const e = prepararDetalleEntorno('Profesional');
    const sesionCompleta = {
        id: 10,
        diagnostico: 'Diagnóstico <script>seguro</script>\nLínea 2',
        trabajo_sesion: 'Actividades de atención sostenida',
        nota_sesion: 'Nota clínica privada del autor',
    };
    e.c.sesiones = { obtener: async () => sesionCompleta };
    e.c.reportes.turnos = async () => ({
        total: 1,
        resultados: [{
            ...turno(10),
            hora: '14:30:00',
            estado: { id: 2, nombre: 'Confirmado' },
        }],
    });

    await e.c.consultarReporte();
    await e.c.abrirDetalleSesion(10);

    const btn = e.nodo('btn-imprimir-detalle-sesion');
    assert.equal(btn.disabled, false);
    assert.equal(e.nodo('det-sesion-estado').textContent, 'Confirmado');
    assert.equal(e.nodo('print-sesion-estado').textContent, 'Confirmado');
    assert.equal(e.nodo('print-sesion-paciente').textContent, 'Ficticia, Ana');
    assert.equal(e.nodo('print-sesion-fecha-hora').textContent, '2026-11-10 · 14:30 hs');
    assert.equal(e.nodo('print-sesion-profesional').textContent, 'Prueba, Luis');
    assert.equal(e.nodo('print-sesion-diagnostico').textContent, sesionCompleta.diagnostico);
    assert.equal(e.nodo('print-sesion-trabajo').textContent, sesionCompleta.trabajo_sesion);
    assert.equal(e.nodo('print-sesion-nota').textContent, sesionCompleta.nota_sesion);
    assert.equal(e.nodo('print-sesion-diagnostico').innerHTML, '');
    assert.equal(e.nodo('print-sesion-seccion-trabajo').classList.contains('d-none'), false);
    assert.equal(e.nodo('print-sesion-seccion-nota').classList.contains('d-none'), false);

    let claseDurantePrint = false;
    const printOrig = e.c.window.print;
    e.c.window.print = () => {
        claseDurantePrint = e.c.document.body.classList.contains('eg-print-sesion-modal');
        printOrig();
    };
    await btn.emitir('click');
    assert.equal(e.c.impresiones, 1);
    assert.equal(claseDurantePrint, true);
    assert.equal(e.c.document.body.classList.contains('eg-print-sesion-modal'), true);

    e.c.window.emitir('afterprint');
    assert.equal(e.c.document.body.classList.contains('eg-print-sesion-modal'), false);
    assert.equal(e.nodo('print-sesion-trabajo').textContent, sesionCompleta.trabajo_sesion);
});

test('Etapa 2: SuperAdministrador (rol real de /api/auth/me/) imprime los campos autorizados por la API', async () => {
    const e = prepararDetalleEntorno('SuperAdministrador');
    e.c.sesiones = {
        obtener: async () => ({
            id: 21,
            diagnostico: 'Diagnóstico SuperAdmin',
            trabajo_sesion: 'Trabajo autorizado por API',
            nota_sesion: 'Nota clínica autorizada por API',
        }),
    };
    e.c.reportes.turnos = async () => ({
        total: 2,
        resultados: [
            { ...turno(21), estado: { id: 4, nombre: 'Realizado' } },
            { ...turno(22), estado: { id: 4, nombre: 'Realizado' } },
        ],
    });
    await e.c.consultarReporte();
    await e.c.abrirDetalleSesion(21);

    assert.equal(e.nodo('btn-imprimir-detalle-sesion').disabled, false);
    assert.equal(e.nodo('det-sesion-aviso-admin').classList.contains('d-none'), true);
    assert.equal(e.nodo('print-sesion-diagnostico').textContent, 'Diagnóstico SuperAdmin');
    assert.equal(e.nodo('print-sesion-trabajo').textContent, 'Trabajo autorizado por API');
    assert.equal(e.nodo('print-sesion-nota').textContent, 'Nota clínica autorizada por API');
    assert.equal(e.nodo('print-sesion-seccion-trabajo').classList.contains('d-none'), false);
    assert.equal(e.nodo('print-sesion-seccion-nota').classList.contains('d-none'), false);
    await e.nodo('btn-imprimir-detalle-sesion').emitir('click');
    assert.equal(e.c.impresiones, 1);

    // Respuesta parcial de la API: nunca fabrica campos omitidos
    e.c.sesiones = { obtener: async () => ({ id: 22, diagnostico: 'Solo Diag', trabajo_sesion: 'Trabajo 22' }) };
    await e.c.abrirDetalleSesion(22);
    assert.equal(e.nodo('print-sesion-seccion-trabajo').classList.contains('d-none'), false);
    assert.equal(e.nodo('print-sesion-seccion-nota').classList.contains('d-none'), true);
    assert.equal(e.nodo('det-sesion-seccion-clinica').classList.contains('d-none'), true);
    assert.equal(e.nodo('print-sesion-nota').textContent, '');
});

test('Etapa 2: Administrador imprime solo Diagnóstico aunque lleguen campos privados', async () => {
    const e = prepararDetalleEntorno('Administrador');
    e.c.sesiones = {
        obtener: async () => ({
            id: 30,
            diagnostico: 'Diagnóstico visible para Admin',
            trabajo_sesion: 'SECRETO NO VISIBLE',
            nota_sesion: 'NOTA NO VISIBLE',
        }),
    };
    e.c.reportes.turnos = async () => ({ total: 1, resultados: [{ ...turno(30), estado: { id: 4, nombre: 'Realizado' } }] });
    await e.c.consultarReporte();
    await e.c.abrirDetalleSesion(30);

    assert.equal(e.nodo('btn-imprimir-detalle-sesion').disabled, false);
    assert.equal(e.nodo('print-sesion-diagnostico').textContent, 'Diagnóstico visible para Admin');
    assert.equal(e.nodo('det-sesion-aviso-admin').classList.contains('d-none'), false);
    for (const id of ['det-sesion-seccion-trabajo', 'det-sesion-seccion-clinica', 'print-sesion-seccion-trabajo', 'print-sesion-seccion-nota']) {
        assert.equal(e.nodo(id).classList.contains('d-none'), true);
    }
    for (const id of ['det-sesion-trabajo', 'det-sesion-nota-especial', 'print-sesion-trabajo', 'print-sesion-nota']) {
        assert.equal(e.nodo(id).textContent, '');
    }
    await e.nodo('btn-imprimir-detalle-sesion').emitir('click');
    assert.equal(e.c.impresiones, 1);
});

test('Etapa 2: Profesional con historial ajeno restringido no ve ni imprime trabajo/nota y limpia datos residuales', async () => {
    const e = prepararDetalleEntorno('Profesional');
    e.c.reportes.turnos = async () => ({
        total: 2,
        resultados: [
            { ...turno(41), estado: { id: 4, nombre: 'Realizado' } },
            { ...turno(42), estado: { id: 4, nombre: 'Realizado' } },
        ],
    });
    await e.c.consultarReporte();

    // 1. Sesión propia completa
    e.c.sesiones = {
        obtener: async () => ({
            id: 41,
            diagnostico: 'Diag Propio',
            trabajo_sesion: 'Trabajo Confidencial Propio',
            nota_sesion: 'Nota Confidencial Propia',
        }),
    };
    await e.c.abrirDetalleSesion(41);
    assert.equal(e.nodo('print-sesion-trabajo').textContent, 'Trabajo Confidencial Propio');
    assert.equal(e.nodo('print-sesion-nota').textContent, 'Nota Confidencial Propia');

    // 2. Cambio a sesión histórica ajena (API devuelve solo diagnostico)
    const pendiente = diferida();
    e.c.sesiones = { obtener: async () => pendiente.promise };
    const cargaAjena = e.c.abrirDetalleSesion(42);
    // Durante la carga: botón deshabilitado y cero datos previos
    assert.equal(e.nodo('btn-imprimir-detalle-sesion').disabled, true);
    assert.equal(e.nodo('det-sesion-trabajo').textContent, '');
    assert.equal(e.nodo('print-sesion-trabajo').textContent, '');
    assert.equal(e.nodo('print-sesion-nota').textContent, '');

    pendiente.resolve({ id: 42, diagnostico: 'Diag Histórico Compartido' });
    await cargaAjena;

    assert.equal(e.nodo('btn-imprimir-detalle-sesion').disabled, false);
    assert.equal(e.nodo('det-sesion-resultado').textContent, 'Diag Histórico Compartido');
    assert.equal(e.nodo('print-sesion-diagnostico').textContent, 'Diag Histórico Compartido');
    for (const id of ['det-sesion-seccion-trabajo', 'det-sesion-seccion-clinica', 'det-sesion-aviso-admin', 'print-sesion-seccion-trabajo', 'print-sesion-seccion-nota']) {
        assert.equal(e.nodo(id).classList.contains('d-none'), true);
    }
    for (const id of ['det-sesion-trabajo', 'det-sesion-nota-especial', 'print-sesion-trabajo', 'print-sesion-nota']) {
        assert.equal(e.nodo(id).textContent, '');
    }

    // 3. Cierre y reapertura limpian todo
    await e.nodo('modal-detalle-sesion-reporte').emitir('hidden.bs.modal');
    assert.equal(e.nodo('btn-imprimir-detalle-sesion').disabled, true);
    assert.equal(e.nodo('print-sesion-diagnostico').textContent, '');
    await e.nodo('btn-imprimir-detalle-sesion').emitir('click');
    assert.equal(e.c.impresiones, 0);
});

test('Etapa 2: errores 403/404 deshabilitan impresión, limpian rastros y no interfieren con impresión general', async () => {
    const e = prepararDetalleEntorno('Profesional');
    e.c.reportes.turnos = async () => ({
        total: 2,
        resultados: [
            { ...turno(51), estado: { id: 4, nombre: 'Realizado' } },
            { ...turno(52), estado: { id: 4, nombre: 'Realizado' } },
        ],
    });
    await e.c.consultarReporte();

    e.c.sesiones = {
        obtener: async () => ({ id: 51, diagnostico: 'Diag 51', trabajo_sesion: 'Trabajo 51', nota_sesion: 'Nota 51' }),
    };
    await e.c.abrirDetalleSesion(51);
    await e.nodo('btn-imprimir-detalle-sesion').emitir('click');
    assert.equal(e.c.impresiones, 1);
    assert.equal(e.c.document.body.classList.contains('eg-print-sesion-modal'), true);

    for (const status of [403, 404]) {
        e.c.sesiones = {
            obtener: async () => {
                const err = new Error('Denegado');
                err.status = status;
                throw err;
            },
        };
        await e.c.abrirDetalleSesion(52);
        assert.equal(e.nodo('btn-imprimir-detalle-sesion').disabled, true);
        assert.equal(e.nodo('det-sesion-error').classList.contains('d-none'), false);
        for (const id of ['print-sesion-diagnostico', 'print-sesion-trabajo', 'print-sesion-nota', 'det-sesion-trabajo', 'det-sesion-nota-especial']) {
            assert.equal(e.nodo(id).textContent, '');
        }
        await e.nodo('btn-imprimir-detalle-sesion').emitir('click');
        assert.equal(e.c.impresiones, 1);
    }

    // Impresión general del reporte limpia eg-print-sesion-modal si quedó activa y funciona normalmente
    await e.nodo('btn-imprimir').emitir('click');
    assert.equal(e.c.document.body.classList.contains('eg-print-sesion-modal'), false);
    assert.equal(e.c.impresiones, 2);
});
