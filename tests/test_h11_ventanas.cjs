const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('SistemaEduGes/Frontend/static/js/componentes/turnos.js', 'utf8').replace(/\r/g, '');
const fechas = fs.readFileSync('SistemaEduGes/Frontend/static/js/fechas.js', 'utf8').replace(/export /g, '');
function funcion(nombre, indent = '') {
    const start = source.indexOf(`function ${nombre}(`);
    return source.slice(start, source.indexOf(`\n${indent}}`, start) + indent.length + 2);
}
function entorno(instante = '2027-03-01T15:00:00Z') {
    let reloj = instante;
    const nodes = new Map(), errores = [], llamadas = [];
    const $ = id => {
        if (!nodes.has(id)) nodes.set(id, {value:'', textContent:'', innerHTML:'', handlers:{},
            addEventListener(event, fn) {this.handlers[event] = fn;}});
        return nodes.get(id);
    };
    const c = vm.createContext({Intl, Date:class extends Date {
        constructor(...args) {super(...(args.length ? args : [reloj]));}
    }, $, console, formatearFecha:x=>x, formatearFechaLarga:x=>x,
    formulario:{elements:{fecha:{value:''}},addEventListener:(e,fn)=>c.submit=fn, reset(){}},
    modoAnual:()=>c.anual, modoVarios:()=>c.varios, anual:true, varios:false,
    calendario:{fechas:()=>c.fechasSeleccionadas,limpiar(){}},
    paciente:{valor:()=>1,limpiar(){}}, hora:{valor:()=>c.horaTexto,limpiar(){}}, horaTexto:'16:00',
    deProfesional:true,profesional:null,usuario:{profesional:{id:1}},usuarioActual:{},
    turnosQueSePisan:()=>[], nombreCompleto:()=> 'Ficticio', diaSemanaPlural:()=> 'lunes',
    TURNO_DURACION_MINUTOS:40, MENSAJE_HORA_INVALIDA:'Hora invalida', MENSAJE_HORA_PASADA:'Hora pasada',
    limpiarErroresFormulario(){},mostrarErroresFormulario:(f,e)=>errores.push(e.errores),
    ApiError:class {constructor(status,errores){this.errores=errores;}},
    obtenerModalNuevo:()=>({hide(){},show(){}}),
    window:{bootstrap:{Modal:{getOrCreateInstance:()=>({show(){}}),getInstance:()=>({hide(){}})}}},
    turnos:{crear:async cuerpo=>{llamadas.push(cuerpo);return []; }},
    botonCargando(){}, esProfesional:()=>false,notificar(){},notificarError(){},alCambiar:async()=>{},
    renderizar:(n,t)=>n.textContent=t,bloqueError:x=>x, erroresEnElCalendario:e=>{throw e;},
    });
    vm.runInContext(fechas, c);
    for (const fn of ['relojAgendamiento','fechaMaximaTurno','errorDeFecha','errorDeFechas','erroresFechaYHora','normalizarHora','sumarMinutos'])
        vm.runInContext(funcion(fn),c);
    vm.runInContext("const hoyAgendamiento=()=>relojAgendamiento().fecha; const minutosDe=h=>Number(h.slice(0,2))*60+Number(h.slice(3,5));",c);
    const a=source.indexOf('const horaYaPaso =');
    vm.runInContext(source.slice(a,source.indexOf('\n};',a)+3),c);
    vm.runInContext(funcion('generarFechasSemanales','    '),c);
    const supIdx=source.indexOf('const esSuperAdministrador =');
    vm.runInContext(source.slice(supIdx,source.indexOf('\n};',supIdx)+3),c);
    for (const marker of ["formulario.addEventListener('submit'", "$('btn-confirmar-agendar')?.addEventListener('click'"]) {
        const start=source.indexOf(marker);
        vm.runInContext(source.slice(start,source.indexOf('\n    });',start)+8),c);
    }
    return {c,$,errores,llamadas,reloj:x=>reloj=x,
        submit:()=>c.submit({preventDefault(){}}),confirmar:()=>$('btn-confirmar-agendar').handlers.click()};
}

test('H11: mismo limite inclusivo en cuatro zonas y años bisiestos',()=>{
    const anterior=process.env.TZ;
    try {
        for(const zona of ['UTC','Asia/Tokyo','America/Los_Angeles','America/Argentina/Buenos_Aires']) {
            process.env.TZ=zona;
            for(const [instante,hoy,maximo] of [
                ['2026-11-18T15:00:00Z','2026-11-18','2027-11-18'],
                ['2027-03-01T15:00:00Z','2027-03-01','2028-03-01'],
                ['2028-02-29T15:00:00Z','2028-02-29','2029-02-28'],
                ['2027-03-01T01:00:00Z','2027-02-28','2028-02-28'],
            ]) {
                const {c}=entorno(instante);
                assert.equal(c.relojAgendamiento().fecha,hoy,zona);
                assert.equal(c.fechaMaximaTurno(),maximo,zona);
                assert.equal(c.errorDeFecha(maximo),null);
                assert.ok(c.errorDeFecha(c.sumarDias(maximo,1)));
                assert.equal(vm.runInContext(`horaYaPaso('${hoy}', '00:00')`,c),true);
                const serie=c.generarFechasSemanales(hoy,52);
                assert.equal(serie.length,52);
                assert.equal(serie[51],c.sumarDias(hoy,357));
            }
        }
    } finally {if(anterior===undefined) delete process.env.TZ; else process.env.TZ=anterior;}
});

test('H11: 52 fechas completas; lote fuera de ventana no llega a confirmacion ni API',async()=>{
    for(const [inicio,valido] of [['2027-03-02',true],['2027-03-11',false],['2027-04-01',false]]) {
        const e=entorno();e.$('turno-fecha-inicio-anual').value=inicio;e.submit();
        if(valido) {
            assert.equal(e.errores.length,0);
            assert.equal(e.c.turnoPendienteDeConfirmar.cuerpo.turnos.length,52);
            assert.match(e.$('resumen-turno-horario').textContent,/16:00 a 16:40/);
            await e.confirmar();assert.equal(e.llamadas.length,1);
            assert.equal(e.llamadas[0].turnos.length,52);
        } else {
            assert.ok(e.errores[0].fecha_inicio_anual[0].includes('2028-03'));
            assert.equal(e.c.turnoPendienteDeConfirmar,undefined);
            assert.equal(e.llamadas.length,0);
        }
    }
});

test('H11: individual, multiple, destino reprogramado y formatos invalidos',()=>{
    const e=entorno();
    assert.deepEqual(Object.keys(e.c.erroresFechaYHora('2028-03-01','16:00','16:00',()=>[],1)),[]);
    assert.ok(e.c.erroresFechaYHora('2028-03-02','16:00','16:00',()=>[],1).fecha);
    for(const fecha of ['2027-02-30','malformada','']) assert.ok(e.c.errorDeFecha(fecha));
    for(const hora of ['25:00','12:99','malformada']) assert.ok(e.c.erroresFechaYHora('2027-03-02',e.c.normalizarHora(hora),hora,()=>[],1).hora);
    e.c.anual=false;e.c.varios=true;e.c.fechasSeleccionadas=['2027-03-02','2028-03-02'];e.submit();
    assert.ok(e.errores[0].turnos);
    assert.equal(e.llamadas.length,0);
});

test('H11: resumen abierto no envia fecha que paso a ser anterior al dia institucional',async()=>{
    const e=entorno();e.$('turno-fecha-inicio-anual').value='2027-03-01';e.submit();
    e.reloj('2027-03-02T04:00:00Z');await e.confirmar();
    assert.equal(e.llamadas.length,0);
    assert.match(e.$('confirmar-turno-error').textContent,/anterior a hoy/);
});

test('H11: botones de Inicio y Turnos usan limites institucionales y conservan permisos',()=>{
    for(const pagina of ['dashboard','turnos']) {
        const {c}=entorno('2027-03-01T01:00:00Z');
        const src=fs.readFileSync(`SistemaEduGes/Frontend/static/js/paginas/${pagina}.js`,'utf8').replace(/\r/g,'');
        const inicio=src.indexOf('function botonAgendar(');
        const usuarioMock = pagina === 'turnos' ? { rol: { id: 3, nombre: 'SuperAdministrador' } } : { rol: { id: 2, nombre: 'Profesional' } };
        Object.assign(c,{estado:{usuario:usuarioMock},PERMISO:{TURNOS_EDITAR:'turnos.editar'},
            tienePermiso:()=>true,html:()=> 'boton',icono:()=>'',diaEnTexto:x=>x});
        vm.runInContext(src.slice(inicio,src.indexOf('\n}',inicio)+2),c);
        assert.equal(c.botonAgendar('2027-02-28'),'boton');
        assert.equal(c.botonAgendar('2028-02-28'),'boton');
        assert.equal(c.botonAgendar('2028-02-29'),null);
        c.tienePermiso=()=>false;
        assert.equal(c.botonAgendar('2027-02-28'),null);
    }
});

test('Turnos: identifica SuperAdministrador, Administrador y Profesional con formato real de /api/auth/me/ sin is_superuser',()=>{
    const layoutSrc=fs.readFileSync('SistemaEduGes/Frontend/static/js/layout.js','utf8').replace(/\r/g,'');
    const constSrc=fs.readFileSync('SistemaEduGes/Frontend/static/js/constantes.js','utf8').replace(/\r/g,'').replace(/\bexport /g,'');
    const turnosSrc=fs.readFileSync('SistemaEduGes/Frontend/static/js/paginas/turnos.js','utf8').replace(/\r/g,'');

    function extraerFn(src, firma) {
        const i=src.indexOf(firma);
        assert.ok(i>=0, `No encontrada ${firma}`);
        return src.slice(i, src.indexOf('\n}', i)+2).replace(/^export /,'');
    }

    const usuariosReales={
        SuperAdministrador:{ id:1, usuario:'eduges', rol:{ id:3, nombre:'SuperAdministrador' }, profesional:null, permisos:['turnos.ver','turnos.editar','usuarios.admin'] },
        Administrador:{ id:2, usuario:'admin', rol:{ id:1, nombre:'Administrador' }, profesional:null, permisos:['turnos.ver','turnos.editar','usuarios.admin'] },
        Profesional:{ id:3, usuario:'pro', rol:{ id:2, nombre:'Profesional' }, profesional:{ id:7, nombre:'Ana', apellido:'Demo' }, permisos:['turnos.ver','turnos.editar'] },
        SuperAdminSinPermiso:{ id:4, usuario:'super_ro', rol:{ id:3, nombre:'SuperAdministrador' }, profesional:null, permisos:['turnos.ver'] },
    };

    for (const [clave, usuario] of Object.entries(usuariosReales)) {
        assert.equal(Object.hasOwn(usuario, 'is_superuser'), false);
        const {c, $}=entorno('2027-03-01T15:00:00Z');
        const btnNuevo=$('btn-nuevo-turno'); btnNuevo.hidden=true;
        const btnPendientes=$('btn-sesiones-pendientes'); btnPendientes.hidden=true;
        const cuerpo=$('turnos-cuerpo');
        let abiertos=[];
        Object.assign(c, {
            estado:{ usuario, filtros:{ vista:'dia', fecha:'2027-03-02' }, acciones:null },
            prepararTurnos:()=>({ escuchar(){}, abrirNuevo:(d)=>abiertos.push(d), abrirPendientes(){} }),
            mostrarTurnos:async()=>{},
            html:(p,...v)=>p.reduce((s,x,i)=>s+x+(v[i]??''),''),
            icono:()=>'',
            diaEnTexto:x=>x,
        });
        vm.runInContext(constSrc, c);
        vm.runInContext(extraerFn(layoutSrc, 'export function tienePermiso('), c);
        vm.runInContext(extraerFn(layoutSrc, 'export function esAdministrador('), c);
        vm.runInContext(extraerFn(layoutSrc, 'export function esProfesional('), c);
        vm.runInContext(extraerFn(turnosSrc, 'function botonAgendar('), c);
        vm.runInContext(extraerFn(turnosSrc, 'function prepararAcciones('), c);

        c.prepararAcciones();
        const botonFecha=c.botonAgendar('2027-03-02');
        const debeCrear=clave==='SuperAdministrador'||clave==='Profesional';
        assert.equal(btnNuevo.hidden, !debeCrear, `${clave}: btn-nuevo-turno`);
        assert.equal(Boolean(botonFecha), debeCrear, `${clave}: botonAgendar`);
        if (debeCrear) {
            btnNuevo.handlers.click();
            assert.deepEqual(JSON.parse(JSON.stringify(abiertos)), [{ fecha:'2027-03-02' }]);
        }
    }
});

test('Turnos: confirmar pendientes y autoconfirmar al agendar respetan formato real de /api/auth/me/ y reglas de rol, estado, permiso y horario', async () => {
    const layoutSrc = fs.readFileSync('SistemaEduGes/Frontend/static/js/layout.js', 'utf8').replace(/\r/g, '');
    const constSrc = fs.readFileSync('SistemaEduGes/Frontend/static/js/constantes.js', 'utf8').replace(/\r/g, '').replace(/\bexport /g, '');
    const compSrc = fs.readFileSync('SistemaEduGes/Frontend/static/js/componentes/turnos.js', 'utf8').replace(/\r/g, '');

    function extraerBloque(src, inicioMarca, finMarca = '\n};') {
        const i = src.indexOf(inicioMarca);
        assert.ok(i >= 0, `No encontrado: ${inicioMarca}`);
        const fin = src.indexOf(finMarca, i);
        assert.ok(fin >= 0, `Fin no encontrado para: ${inicioMarca}`);
        return src.slice(i, fin + finMarca.length).replace(/^export /g, '');
    }

    const usuariosReales = {
        SuperAdministrador: { id: 1, usuario: 'eduges', rol: { id: 3, nombre: 'SuperAdministrador' }, profesional: null, permisos: ['turnos.ver', 'turnos.editar'] },
        Administrador: { id: 2, usuario: 'admin', rol: { id: 1, nombre: 'Administrador' }, profesional: null, permisos: ['turnos.ver', 'turnos.editar'] },
        Profesional: { id: 3, usuario: 'pro', rol: { id: 2, nombre: 'Profesional' }, profesional: { id: 7, nombre: 'Ana', apellido: 'Demo' }, permisos: ['turnos.ver', 'turnos.editar'] },
    };

    for (const usuarioActual of Object.values(usuariosReales)) {
        assert.equal(Object.hasOwn(usuarioActual, 'is_superuser'), false);
        assert.equal(Object.hasOwn(usuarioActual.rol, 'rol'), false);
    }

    // 1, 3, 4 y 5: puedeConfirmarTurno + accionesTurno según rol real y estado del turno
    function evaluarAcciones(usuarioActual, turno) {
        const ctx = vm.createContext({
            usuarioActual,
            idEstado: (t) => t.estado?.id ?? t.estado,
            yaTermino: () => false,
            yaEmpezo: () => false,
            originalNoIniciado: () => true,
            estaActivo: () => [1, 2].includes(turno.estado?.id),
            masAcciones: () => null,
            html: (p, ...v) => p.reduce((s, x, i) => s + x + (v[i] ?? ''), ''),
            icono: () => '',
            boton: (accion) => accion,
        });
        vm.runInContext(constSrc, ctx);
        vm.runInContext(extraerBloque(layoutSrc, 'export function tienePermiso(', '\n}'), ctx);
        vm.runInContext(extraerBloque(layoutSrc, 'export function esAdministrador(', '\n}'), ctx);
        vm.runInContext(extraerBloque(layoutSrc, 'export function esProfesional(', '\n}'), ctx);
        vm.runInContext(extraerBloque(compSrc, 'const puedeEditar = () =>', ';\n'), ctx);
        vm.runInContext(extraerBloque(compSrc, 'const esSuperAdministrador =', '\n};'), ctx);
        vm.runInContext(extraerBloque(compSrc, 'const puedeConfirmarTurno =', '\n};'), ctx);
        vm.runInContext(extraerBloque(compSrc, 'const puedeMarcarAsistencia =', ';\n'), ctx);
        vm.runInContext(extraerBloque(compSrc, 'function accionesTurno(', '\n}'), ctx);
        ctx.turno = turno;
        return {
            confirmable: vm.runInContext('puedeConfirmarTurno(turno)', ctx),
            acciones: ctx.accionesTurno(turno, 'Turno prueba'),
        };
    }

    const turnoPropioPendiente = { id_turno: 10, profesional_id: 7, estado: { id: 1 }, diagnostico: null, fecha: '2027-03-05' };
    const turnoAjenoPendiente = { id_turno: 11, profesional_id: 9, estado: { id: 1 }, diagnostico: null, fecha: '2027-03-05' };

    // SuperAdministrador confirma turnos pendientes de cualquier profesional, nunca estados no pendientes
    assert.equal(evaluarAcciones(usuariosReales.SuperAdministrador, turnoPropioPendiente).acciones.principales.includes('confirmar'), true);
    assert.equal(evaluarAcciones(usuariosReales.SuperAdministrador, turnoAjenoPendiente).acciones.principales.includes('confirmar'), true);
    for (const estadoId of [2, 3, 4, 5]) {
        const res = evaluarAcciones(usuariosReales.SuperAdministrador, { ...turnoPropioPendiente, estado: { id: estadoId } });
        assert.equal(res.acciones.principales.includes('confirmar'), false, `Estado ${estadoId} no debe ofrecer Confirmar`);
    }

    // Administrador nunca confirma turnos pendientes
    assert.equal(evaluarAcciones(usuariosReales.Administrador, turnoPropioPendiente).confirmable, false);
    assert.equal(evaluarAcciones(usuariosReales.Administrador, turnoPropioPendiente).acciones.principales.includes('confirmar'), false);

    // Profesional solo confirma turnos propios en estado Pendiente
    assert.equal(evaluarAcciones(usuariosReales.Profesional, turnoPropioPendiente).acciones.principales.includes('confirmar'), true);
    assert.equal(evaluarAcciones(usuariosReales.Profesional, turnoAjenoPendiente).confirmable, false);
    assert.equal(evaluarAcciones(usuariosReales.Profesional, turnoAjenoPendiente).acciones.principales.includes('confirmar'), false);

    // 2, 3, 4 y 5: btn-confirmar-agendar / puedeAutoConfirmar con formato real de /api/auth/me/ y validación de horario
    async function ejecutarAgendamiento(usuarioActual, { fecha = '2027-03-02' } = {}) {
        const estadosCambiados = [];
        const avisos = [];
        const e = entorno('2027-03-01T15:00:00Z');
        vm.runInContext(constSrc, e.c);
        vm.runInContext(extraerBloque(layoutSrc, 'export function tienePermiso(', '\n}'), e.c);
        vm.runInContext(extraerBloque(layoutSrc, 'export function esAdministrador(', '\n}'), e.c);
        vm.runInContext(extraerBloque(layoutSrc, 'export function esProfesional(', '\n}'), e.c);

        Object.assign(e.c, {
            usuarioActual,
            deProfesional: Boolean(usuarioActual.profesional),
            profesional: usuarioActual.profesional ? null : { valor: () => 7, limpiar() {} },
            anual: false,
            varios: false,
            turnos: {
                crear: async (cuerpo) => {
                    e.llamadas.push(cuerpo);
                    return { id_turno: 99, fecha: cuerpo.fecha, hora: cuerpo.hora };
                },
                cambiarEstado: async (id, estado) => {
                    estadosCambiados.push({ id, estado });
                },
            },
            notificar: (msg, tipo = 'ok') => avisos.push({ msg, tipo }),
            mensajeDeError: (err) => String(err),
        });
        e.$('turno-fecha').value = fecha;
        e.c.turnoPendienteDeConfirmar = {
            fechas: [fecha],
            varios: false,
            cuerpo: { fecha, hora: '16:00', paciente_id: 1, profesional_id: 7 },
        };
        await e.confirmar();
        return { e, estadosCambiados, avisos };
    }

    // SuperAdministrador autoconfirma al agendar dentro de ventana
    const resSuper = await ejecutarAgendamiento(usuariosReales.SuperAdministrador);
    assert.equal(resSuper.e.llamadas.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(resSuper.estadosCambiados)), [{ id: 99, estado: 2 }]);
    assert.match(resSuper.avisos[0].msg, /agendado y confirmado/);

    // Administrador agenda pero NO autoconfirma (queda Pendiente)
    const resAdmin = await ejecutarAgendamiento(usuariosReales.Administrador);
    assert.equal(resAdmin.e.llamadas.length, 1);
    assert.equal(resAdmin.estadosCambiados.length, 0);
    assert.match(resAdmin.avisos[0].msg, /pendiente de confirmación/);

    // Profesional autoconfirma al agendar dentro de ventana
    const resPro = await ejecutarAgendamiento(usuariosReales.Profesional);
    assert.equal(resPro.e.llamadas.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(resPro.estadosCambiados)), [{ id: 99, estado: 2 }]);

    // Horario inválido (fecha pasada al quedar abierto el resumen) no crea ni autoconfirma
    const resPasado = await ejecutarAgendamiento(usuariosReales.SuperAdministrador, { fecha: '2027-02-28' });
    assert.equal(resPasado.e.llamadas.length, 0);
    assert.equal(resPasado.estadosCambiados.length, 0);
    assert.match(resPasado.e.$('confirmar-turno-error').textContent, /anterior a hoy/);
});
