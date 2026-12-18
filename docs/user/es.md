# Guía de uso de LibreHR

[Català](ca.md) · [English](en.md)

Usa la dirección de LibreHR que te ha facilitado tu organización. La navegación muestra las secciones disponibles para tu rol. En el móvil, abre **Más** para acceder a las secciones que no caben en la barra.

## Iniciar sesión

Abre el enlace de invitación para unirte a la organización. Al aceptarla, normalmente la sesión se inicia directamente (un dispositivo de quiosco va a la pantalla del quiosco). Más adelante, entra con tu correo de inicio de sesión y contraseña o usa el inicio de sesión único si tu organización lo ofrece. Introduce el código de tu aplicación de autenticación cuando se te pida. Si has perdido el acceso, usa el enlace para restablecer la contraseña en la pantalla de inicio de sesión. Si has perdido el autenticador y los códigos de recuperación, pide a un administrador que restablezca tu autenticación en dos pasos desde tu perfil; después entra con tu contraseña y vuelve a configurarla. Para cerrar la sesión en todos los demás dispositivos, abre **Configuración > Seguridad y 2FA** y elige **Cerrar las demás sesiones**.

Si tu cuenta permite confirmar la contraseña actual, abre el **Menú de la cuenta** y elige **Cambiar el correo de inicio de sesión**. Introduce la nueva dirección y tu contraseña actual. LibreHR envía el enlace de confirmación a la nueva dirección y un aviso a la anterior. Usa el enlace en el plazo de una hora con la sesión de la misma cuenta iniciada. Si se abre en otro navegador, inicia sesión con la dirección actual y vuelve a abrir el enlace. Una vez confirmado el cambio, inicia sesión con la nueva dirección y crea nuevos tokens de acceso personal si los necesitas. El correo de contacto de recursos humanos se gestiona por separado.

## Registrar la jornada

1. Abre **Jornada** y selecciona **Fichar Entrada** al empezar a trabajar.
2. Selecciona **Iniciar Pausa** al hacer una pausa y **Reanudar Jornada** al volver.
3. Selecciona **Fichar Salida** al terminar. Comprueba el estado después de cada acción. Si aparece un error, comprueba el estado antes de repetir la acción.
4. Revisa los registros de cada día. Los días sin fichaje de salida aparecen marcados. Para corregir un fichaje, abre la página de correcciones desde **Jornada**, elige el fichaje erróneo en **Fichaje que se corrige** (o déjalo en añadir un fichaje que falta), indica la hora propuesta y explica el cambio. La solicitud queda pendiente de aprobación; una vez aprobada, la nueva hora sustituye a la original en tus totales y la original se conserva en el registro.

LibreHR solo acepta un fichaje coherente con tu estado actual: no puedes fichar la entrada dos veces ni fichar la entrada durante una pausa. En un quiosco compartido, usa **Fin pausa** al volver al trabajo; la pantalla de confirmación muestra lo que se ha registrado y tu nuevo estado. Si se rechaza un fichaje, el quiosco dice por qué: un identificador o PIN incorrectos, demasiados intentos fallidos (con cuánto hay que esperar), sin conexión de red, o un quiosco que ya no tiene la sesión iniciada y que un administrador debe volver a iniciar.

Si LibreHR no está disponible, puedes volver a abrir la aplicación instalada o visitar Inicio o Tiempo con el mismo navegador y fichar sin conexión. Abre LibreHR con conexión primero para que el navegador pueda preparar la pantalla y comprobar el estado del fichaje. El estado está disponible sin conexión durante las 24 horas posteriores a la última comprobación correcta. Los fichajes guardados se quedan en este dispositivo hasta que vuelvas a Tiempo con conexión y con la misma cuenta.

## Solicitar vacaciones o permisos

Abre **Vacaciones**, consulta el saldo del tipo de permiso correspondiente y selecciona **Solicitar Permiso**. Elige el tipo y las fechas. Si el formulario lo permite, puedes solicitar medio día. Selecciona **Enviar Solicitud** y consulta el estado en la lista de tus solicitudes. Si cambian tus planes, usa la opción de cancelar de la solicitud.

El calendario del equipo muestra las ausencias que puedes consultar. El detalle depende de tu relación con la persona y de tu rol.

## Revisar solicitudes

Si tienes permisos de aprobación, abre **Aprobaciones** para ver las solicitudes de permiso y las correcciones de jornada pendientes que puedes resolver. Lee los detalles antes de aprobar o rechazar. Indica el motivo al rechazar una solicitud. Si otra persona ya la ha resuelto, actualiza la bandeja para ver qué queda pendiente.

## Consultar documentos y tareas

Abre **Documentos** para ver los archivos compartidos contigo, incluidas las nóminas que haya subido tu organización. Selecciona **Descargar** para guardar el archivo actual. Los administradores pueden abrir el **Historial de versiones** de un documento para subir una nueva versión o descargar una anterior. En **Acogida**, si está disponible, abre tu lista de tareas para consultar los plazos y actualizar las que tengas asignadas. Usa la campana para ver las notificaciones de solicitudes, documentos y tareas.

## Administrar la organización

Usa **Equipo** para gestionar las fichas del personal y **Configuración** para las invitaciones, las políticas de permisos y otros ajustes. Configura las fechas de empleo y los horarios antes de usar los totales de jornada. En **Informes**, selecciona las fechas del informe de plantilla o del resumen de RR. HH. Para exportar datos mensuales de jornada y ausencias, elige el mes y descarga un CSV o XLSX. Consulta las guías de [alojamiento propio](../guides/self-hosting.md), [horarios y cobertura](../guides/schedules-and-coverage.md) y [exportaciones de jornada](../guides/time-exports.md) para configurar la instancia y preparar exportaciones.
