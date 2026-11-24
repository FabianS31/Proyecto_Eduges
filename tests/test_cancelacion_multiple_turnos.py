"""Etapa 3: cancelación múltiple atómica de turnos (SQLite :memory:, sin .env ni BD externa)."""
import unittest
from datetime import datetime, time, timedelta
from unittest.mock import patch
from zoneinfo import ZoneInfo

import test_seguridad_csrf as s
from APIs.turnos.services.turno_service import TurnoService


class CancelacionMultipleTurnosTests(unittest.TestCase):
    ENDPOINT = '/api/turnos/cancelar-multiple/'

    @classmethod
    def setUpClass(cls):
        assert s.connection.settings_dict['NAME'] == ':memory:'
        s.SeguridadCSRFTests.setUpClass()

    def setUp(self):
        self.ahora = datetime(2027, 3, 1, 10, 0, tzinfo=ZoneInfo('America/Argentina/Buenos_Aires'))
        reloj = patch.object(s.timezone, 'now', return_value=self.ahora)
        reloj.start()
        self.addCleanup(reloj.stop)

        self.f = s.SeguridadCSRFTests()
        self.addCleanup(self.f.doCleanups)
        self.f.setUp()

        self.ausente, _ = s.EstadoTurno.objects.get_or_create(estado='Ausente')
        self.clientes = {actor: self.f.login(actor) for actor in ('B', 'A', 'admin', 'super', 'otro')}

        # 8 turnos futuros de un paciente distribuidos entre lunes y jueves de marzo 2027
        fechas_lunes_jueves = [
            datetime(2027, 3, 4).date(),
            datetime(2027, 3, 8).date(),
            datetime(2027, 3, 11).date(),
            datetime(2027, 3, 15).date(),
            datetime(2027, 3, 18).date(),
            datetime(2027, 3, 22).date(),
            datetime(2027, 3, 25).date(),
            datetime(2027, 3, 29).date(),
        ]
        self.turnos_mes = [
            s.Turno.objects.create(
                fecha=fecha,
                hora=time(10, 0),
                paciente=self.f.pacientes['B'],
                profesional=self.f.profesionales['B'],
                estado=self.f.estados_turno['Pendiente' if i % 2 == 0 else 'Confirmado'],
                registro_sesion=None,
            )
            for i, fecha in enumerate(fechas_lunes_jueves)
        ]

    def post_multiple(self, actor, datos):
        client = self.clientes[actor]
        return client.post(
            self.ENDPOINT,
            datos,
            content_type='application/json',
            HTTP_X_CSRFTOKEN=self.f.token(client),
        )

    def test_cancelar_4_de_8_turnos_futuros_preserva_los_otros_4_y_no_borra_filas(self):
        elegidos = [self.turnos_mes[1], self.turnos_mes[3], self.turnos_mes[5], self.turnos_mes[7]]
        restantes = [self.turnos_mes[0], self.turnos_mes[2], self.turnos_mes[4], self.turnos_mes[6]]
        estados_previos_restantes = {t.pk: t.estado_id for t in restantes}
        total_filas_antes = s.Turno.objects.count()

        r = self.post_multiple('B', {'turno_ids': [t.pk for t in elegidos]})
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body['cantidad'], 4)
        self.assertEqual(len(body['turnos']), 4)
        for item in body['turnos']:
            self.assertEqual(item['estado']['nombre'], 'Cancelado')

        self.assertEqual(s.Turno.objects.count(), total_filas_antes)
        for t in elegidos:
            t.refresh_from_db()
            self.assertEqual(t.estado.estado, 'Cancelado')
        for t in restantes:
            t.refresh_from_db()
            self.assertEqual(t.estado_id, estados_previos_restantes[t.pk])
            self.assertNotEqual(t.estado.estado, 'Cancelado')

    def test_roles_autorizados_y_rechazo_no_autenticado_o_ajeno(self):
        # Sin autenticar -> 401
        anon = s.Client(enforce_csrf_checks=True)
        anon.get('/api/auth/csrf/')
        r_anon = anon.post(
            self.ENDPOINT,
            {'turno_ids': [self.turnos_mes[0].pk]},
            content_type='application/json',
            HTTP_X_CSRFTOKEN=self.f.token(anon),
        )
        self.assertEqual(r_anon.status_code, 401)

        # Rol no autorizado ('otro') -> 400 sin modificar nada
        antes = self.f.snapshot()
        r_otro = self.post_multiple('otro', {'turno_ids': [self.turnos_mes[0].pk]})
        self.assertEqual(r_otro.status_code, 400)
        self.assertEqual(self.f.snapshot(), antes)

        # Administrador y SuperAdministrador pueden cancelar turnos válidos
        for actor, grupo in (('admin', self.turnos_mes[:2]), ('super', self.turnos_mes[2:4])):
            with self.subTest(actor=actor):
                r = self.post_multiple(actor, {'turno_ids': [t.pk for t in grupo]})
                self.assertEqual(r.status_code, 200, r.content)
                for t in grupo:
                    t.refresh_from_db()
                    self.assertEqual(t.estado.estado, 'Cancelado')

    def test_atomicidad_si_un_turno_es_ajeno_a_profesional_no_cancela_ninguno(self):
        turno_ajeno = s.Turno.objects.create(
            fecha=datetime(2027, 3, 12).date(),
            hora=time(11, 0),
            paciente=self.f.pacientes['A'],
            profesional=self.f.profesionales['A'],
            estado=self.f.estados_turno['Pendiente'],
            registro_sesion=None,
        )
        ids = [self.turnos_mes[0].pk, self.turnos_mes[1].pk, self.turnos_mes[2].pk, turno_ajeno.pk]
        antes = self.f.snapshot()

        r = self.post_multiple('B', {'turno_ids': ids})
        self.assertEqual(r.status_code, 400, r.content)
        self.assertEqual(self.f.snapshot(), antes)
        self.assertNotIn(self.f.pacientes['A'].apellido, r.json()['detail'])

    def test_atomicidad_rechaza_estados_no_cancelables_sesion_iniciado_e_inexistentes(self):
        t_realizado = s.Turno.objects.create(
            fecha=datetime(2027, 3, 5).date(), hora=time(14, 0),
            paciente=self.f.pacientes['B'], profesional=self.f.profesionales['B'],
            estado=self.f.estados_turno['Realizado'],
        )
        t_cancelado = s.Turno.objects.create(
            fecha=datetime(2027, 3, 6).date(), hora=time(14, 0),
            paciente=self.f.pacientes['B'], profesional=self.f.profesionales['B'],
            estado=self.f.estados_turno['Cancelado'],
        )
        t_ausente = s.Turno.objects.create(
            fecha=datetime(2027, 3, 7).date(), hora=time(14, 0),
            paciente=self.f.pacientes['B'], profesional=self.f.profesionales['B'],
            estado=self.ausente,
        )
        t_con_sesion = s.Turno.objects.create(
            fecha=datetime(2027, 3, 9).date(), hora=time(14, 0),
            paciente=self.f.pacientes['B'], profesional=self.f.profesionales['B'],
            estado=self.f.estados_turno['Confirmado'], registro_sesion=self.f.registro,
        )
        t_iniciado = s.Turno.objects.create(
            fecha=self.ahora.date(), hora=self.ahora.time(),
            paciente=self.f.pacientes['B'], profesional=self.f.profesionales['B'],
            estado=self.f.estados_turno['Confirmado'],
        )
        t_pasado = s.Turno.objects.create(
            fecha=(self.ahora - timedelta(days=1)).date(), hora=time(9, 0),
            paciente=self.f.pacientes['B'], profesional=self.f.profesionales['B'],
            estado=self.f.estados_turno['Pendiente'],
        )

        validos_ids = [t.pk for t in self.turnos_mes[:3]]
        casos_invalidos = [
            ('realizado', validos_ids + [t_realizado.pk]),
            ('cancelado', validos_ids + [t_cancelado.pk]),
            ('ausente', validos_ids + [t_ausente.pk]),
            ('con_sesion', validos_ids + [t_con_sesion.pk]),
            ('iniciado', validos_ids + [t_iniciado.pk]),
            ('pasado', validos_ids + [t_pasado.pk]),
            ('inexistente', validos_ids + [99999999]),
            ('duplicado', [self.turnos_mes[0].pk, self.turnos_mes[0].pk]),
            ('vacio', []),
            ('booleano', [True]),
            ('exceso_limite', list(range(1, TurnoService.MAX_CANCELACION_MULTIPLE + 2))),
        ]

        for nombre, payload_ids in casos_invalidos:
            with self.subTest(caso=nombre):
                antes = self.f.snapshot()
                r = self.post_multiple('B', {'turno_ids': payload_ids})
                self.assertEqual(r.status_code, 400, f'{nombre}: {r.content}')
                self.assertEqual(self.f.snapshot(), antes)

        # Ninguno de los 3 válidos debe haberse modificado tras los intentos fallidos
        for t in self.turnos_mes[:3]:
            t.refresh_from_db()
            self.assertNotEqual(t.estado.estado, 'Cancelado')

    def test_cancelacion_individual_sigue_funcionando_sin_cambios(self):
        t = self.turnos_mes[0]
        client = self.clientes['B']
        r = client.delete(f'/api/turnos/{t.pk}/', HTTP_X_CSRFTOKEN=self.f.token(client))
        self.assertEqual(r.status_code, 200)
        t.refresh_from_db()
        self.assertEqual(t.estado.estado, 'Cancelado')


if __name__ == '__main__':
    unittest.main(verbosity=2)
