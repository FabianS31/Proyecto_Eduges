
from collections.abc import Mapping

from rest_framework import serializers

from turnos.models import Turno, EstadoTurno
from APIs.turnos.services.turno_service import TurnoService


# Modelos relacionados obtenidos desde las relaciones de Turno.
Paciente = (
    Turno._meta.get_field('paciente')
    .remote_field.model
)

Profesional = (
    Turno._meta.get_field('profesional')
    .remote_field.model
)


# ---------------------------------------------------------
# SERIALIZERS DE CLAVES FORÁNEAS
# ---------------------------------------------------------

class PacienteTurnoSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(
        source='id_paciente',
        read_only=True,
    )

    class Meta:
        model = Paciente
        fields = [
            'id',
            'nombre',
            'apellido',
        ]


class ProfesionalTurnoSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(
        source='id_profesional',
        read_only=True,
    )

    class Meta:
        model = Profesional
        fields = [
            'id',
            'nombre',
            'apellido',
        ]


class EstadoTurnoSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(
        source='id_estado_turno',
        read_only=True,
    )

    nombre = serializers.CharField(
        source='estado',
        read_only=True,
    )

    class Meta:
        model = EstadoTurno
        fields = [
            'id',
            'nombre',
        ]


# ---------------------------------------------------------
# CAMPO QUE RECIBE UN ID Y DEVUELVE UN OBJETO DESCRIPTIVO
# ---------------------------------------------------------

class RelatedObjectField(serializers.PrimaryKeyRelatedField):

    def __init__(self, *args, serializer_class=None, **kwargs):
        self.serializer_class = serializer_class
        super().__init__(*args, **kwargs)

    def use_pk_only_optimization(self):
        return False

    def to_representation(self, value):
        return self.serializer_class(value).data


# ---------------------------------------------------------
# SERIALIZER DE TURNO
# ---------------------------------------------------------

class TurnoSerializer(serializers.ModelSerializer):

    fecha = serializers.DateField(required=False)
    hora = serializers.TimeField(required=False)

    paciente = RelatedObjectField(
        queryset=Paciente.objects.all(),
        serializer_class=PacienteTurnoSerializer,
    )

    profesional = RelatedObjectField(
        queryset=Profesional.objects.all(),
        serializer_class=ProfesionalTurnoSerializer,
        required=False,
    )

    turnos = serializers.ListField(
        child=serializers.DictField(),
        write_only=True,
        required=False,
    )

    estado = EstadoTurnoSerializer(
        read_only=True,
    )

    diagnostico = serializers.SerializerMethodField()

    tiene_conflicto_horario = serializers.SerializerMethodField()

    conflictos_horario = serializers.SerializerMethodField()
    ventana_modificacion = serializers.SerializerMethodField()

    def get_ventana_modificacion(self, obj):
        return {
            'inicio': TurnoService.inicio_institucional(obj).isoformat(),
            'ahora': TurnoService.ahora_institucional().isoformat(),
        }

    class Meta:
        model = Turno

        fields = [
            'id_turno',
            'fecha',
            'hora',
            'paciente',
            'profesional',
            'estado',
            'diagnostico',
            'tiene_conflicto_horario',
            'conflictos_horario',
            'ventana_modificacion',
            'turnos',
        ]

        read_only_fields = [
            'id_turno',
            'estado',
            'diagnostico',
            'tiene_conflicto_horario',
            'conflictos_horario',
        ]

    # -----------------------------------------------------
    # DIAGNÓSTICO DE LA SESIÓN
    # -----------------------------------------------------

    def get_diagnostico(self, obj):
        registro = obj.registro_sesion

        if registro is None:
            return None

        return registro.diagnostico

    # -----------------------------------------------------
    # INFORMACIÓN DE CONFLICTOS
    # -----------------------------------------------------

    def get_conflictos_horario(self, obj):
        return TurnoService.obtener_conflictos_horario(obj)

    def get_tiene_conflicto_horario(self, obj):
        return bool(
            TurnoService.obtener_conflictos_horario(obj)
        )

    # -----------------------------------------------------
    # VALIDACIONES GENERALES
    # -----------------------------------------------------

    def validate(self, attrs):

        if self.instance is not None:

            if 'turnos' in attrs:
                raise serializers.ValidationError({
                    'turnos': (
                        'La edición permite modificar un solo turno '
                        'por solicitud.'
                    )
                })

            if not self.partial:
                campos_requeridos = [
                    'fecha',
                    'hora',
                    'paciente',
                ]

                faltantes = [
                    campo
                    for campo in campos_requeridos
                    if campo not in attrs
                ]

                if faltantes:
                    raise serializers.ValidationError({
                        campo: 'Este campo es obligatorio para PUT.'
                        for campo in faltantes
                    })

            else:
                campos_editables = {
                    'fecha',
                    'hora',
                    'paciente',
                    'profesional',
                }

                if not campos_editables.intersection(attrs):
                    raise serializers.ValidationError({
                        'detail': (
                            'Debés enviar al menos un campo '
                            'para modificar el turno.'
                        )
                    })

            return attrs

        tiene_lista = 'turnos' in attrs
        tiene_fecha = 'fecha' in attrs
        tiene_hora = 'hora' in attrs

        if tiene_lista:
            if tiene_fecha or tiene_hora:
                raise serializers.ValidationError({
                    'detail': (
                        'Enviá turnos o fecha y hora, '
                        'pero no ambas modalidades.'
                    )
                })

        elif not tiene_fecha or not tiene_hora:
            raise serializers.ValidationError({
                'detail': (
                    'Debés enviar una lista turnos o '
                    'los campos fecha y hora para un turno.'
                )
            })

        return attrs

    # -----------------------------------------------------
    # VALIDAR LISTA DE TURNOS
    # -----------------------------------------------------

    def validate_turnos(self, value):
        if not value:
            raise serializers.ValidationError(
                'Debés indicar al menos un turno.'
            )

        turnos_validados = []

        for indice, turno in enumerate(value):
            if 'fecha' not in turno or 'hora' not in turno:
                raise serializers.ValidationError({
                    indice: (
                        'Cada turno debe incluir fecha y hora.'
                    )
                })

            fecha = serializers.DateField().run_validation(
                turno['fecha']
            )

            hora = serializers.TimeField().run_validation(
                turno['hora']
            )

            turnos_validados.append({
                'fecha': fecha,
                'hora': hora,
            })

        return turnos_validados

    # -----------------------------------------------------
    # CREAR TURNO O VARIOS TURNOS
    # -----------------------------------------------------

    def create(self, validated_data):
        usuario = self.context['request'].user

        paciente = validated_data.pop('paciente')

        profesional = validated_data.pop(
            'profesional',
            None,
        )

        turnos = validated_data.pop('turnos', None)

        profesional_id = (
            profesional.pk
            if profesional is not None
            else None
        )

        if turnos is not None:
            return TurnoService.crear_turnos(
                turnos=turnos,
                paciente_id=paciente.pk,
                usuario=usuario,
                profesional_id=profesional_id,
            )

        return TurnoService.crear_turno(
            fecha=validated_data['fecha'],
            hora=validated_data['hora'],
            paciente_id=paciente.pk,
            usuario=usuario,
            profesional_id=profesional_id,
        )

    # -----------------------------------------------------
    # MODIFICAR TURNO
    # -----------------------------------------------------

    def update(self, instance, validated_data):
        usuario = self.context['request'].user

        fecha = validated_data.get(
            'fecha',
            instance.fecha,
        )

        hora = validated_data.get(
            'hora',
            instance.hora,
        )

        paciente = validated_data.get(
            'paciente',
            instance.paciente,
        )

        profesional = validated_data.get('profesional')

        profesional_id = (
            profesional.pk
            if profesional is not None
            else None
        )

        return TurnoService.editar_turno(
            turno_id=instance.pk,
            fecha=fecha,
            hora=hora,
            paciente_id=paciente.pk,
            usuario=usuario,
            profesional_id=profesional_id,
        )


class TurnoCancelacionMultipleSerializer(serializers.Serializer):
    turno_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1, max_value=2147483647),
        allow_empty=False,
        max_length=TurnoService.MAX_CANCELACION_MULTIPLE,
        error_messages={
            'required': 'Debés indicar al menos un turno para cancelar.',
            'empty': 'Debés indicar al menos un turno para cancelar.',
            'max_length': (
                f'Podés cancelar hasta {TurnoService.MAX_CANCELACION_MULTIPLE} '
                f'turnos por operación.'
            ),
            'not_a_list': 'Debés enviar una lista válida de identificadores de turnos.',
        },
    )

    def to_internal_value(self, data):
        if isinstance(data, Mapping) and isinstance(data.get('turno_ids'), list):
            for item in data['turno_ids']:
                if isinstance(item, bool):
                    raise serializers.ValidationError({
                        'turno_ids': 'Cada identificador de turno debe ser un entero positivo.'
                    })
        return super().to_internal_value(data)

    def validate_turno_ids(self, value):
        if len(value) != len(set(value)):
            raise serializers.ValidationError(
                'La selección contiene turnos duplicados.'
            )
        return value
