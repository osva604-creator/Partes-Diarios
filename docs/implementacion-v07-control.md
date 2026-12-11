# Implementación v0.7 · primera revisión de Control

**Estado:** primera entrega de Control implementada en código; pendiente aplicar y probar la migración en Supabase local/PostgreSQL aislado. No está desplegada.

## Referencia y línea de base

- ZIP de referencia `../APD_v0.7.zip`, SHA-256 `3ae0792af5e1232cf1811e6bfdac14c996e7ac11dbe8b54e4cc146c7a5a19eec`.
- Se extrajeron a `%TEMP%\apd-v07-reference` únicamente los siete servicios/reglas indicados, tres módulos de prueba y dos documentos de Control/Administración. No se extrajeron bases de cuentas, credenciales, sesiones ni respaldos.
- Las interfaces del ZIP se apoyan en SQLite local: `control_service.py` implementa bandeja, snapshot, versión de trabajo, historial y conflictos; `control_rules.py` valida reportes contra catálogos; `platform_access.py` protege servicios y accesos directos; `platform_navigation.py` muestra el menú según permisos.
- Los tres módulos de pruebas del ZIP cubren permisos y suplantación, revisión concurrente, cambios de original/catálogo, anulación, contratistas, frentes, recuperación e integridad de administración. Las dos guías describen Control como una copia de trabajo independiente del original, sin actualizar PDF ni avance operativo.
- `part_service.py` es el servicio de creación transaccional de partes propios. `contractor_workflow.py` contiene revisión, estados, historial y PDF de contratistas. `admin_service.py` maneja frentes, recuperación e historial. Esta entrega no migra esos flujos.

## Implementación

- [migración de Control](../supabase/migrations/20261211173622_control_observation_review.sql): añade `user_permissions`, tablas de trabajo e historial, políticas RLS y RPC dedicadas. La cuenta conserva su perfil `usuario`; `control.work` es independiente. Administración mantiene Control por su rol actual.
- Las RPC de lectura exigen `auth.uid()` y permiso. “Parte propio” significa el tipo operativo diario, distinto de contratista: las cuentas Control habilitadas pueden revisar los partes propios enviados, independientemente de quién los cargó. Las políticas de tabla limitan la lectura directa desde la PWA a Control habilitado. Las tablas no aceptan INSERT/UPDATE/DELETE directos: el único guardado pasa por la RPC de Control, con validación explícita dentro de una función `SECURITY DEFINER` restringida a `authenticated` y sin ejecución pública/anónima.
- Cada guardado bloquea el original, las tareas, asignaciones, insumos y operaciones referenciadas; compara revisión, snapshot del documento y firma JSONB de las operaciones. La transacción crea o actualiza una versión de trabajo y guarda antes/después, usuario Auth, fecha y motivo. El actor no se recibe del formulario. La RPC no llama a `correct_daily_report` ni escribe en tablas operativas.
- [panel Django](../django_local/views.py) usa Supabase Auth, rota/refresca la sesión en servidor y vuelve a cargar perfil/permisos en cada petición. La bandeja inicial muestra partes propios enviados de todas las cuentas. Se conserva la consulta existente para perfiles de campo. La UI edita una observación de una tarea, exige motivo y conserva el formulario ante conflicto.
- La PWA no tiene pantalla de Control en este alcance. Los accesos REST directos a las nuevas tablas quedan de solo lectura y filtrados por RLS; las tres RPC rechazan rol de campo, usuario anónimo, parte ajeno, original no enviado y versiones obsoletas.

## Inventario remoto (solo lectura)

El proyecto `dfwslamasfoscxlyzryr` informa PostgreSQL 17.11.0.003. Las migraciones aplicadas llegan a `20261210141215_report_correction_task_removal`; la migración local de dosis `20261210153000` aún no figura aplicada. No existen `control_documents`, `control_changes` ni `user_permissions` en ese esquema antes de esta entrega.

Las políticas observadas dejan leer reportes y tareas a perfiles activos; las modificaciones del original quedan para Administración o para reportes propios en estados de borrador/corregidos. `report_revisions` se lee con perfil activo y sus escrituras son de Administración. Las RPC operativas de corrección son separadas y comprueban Administración en su implementación privada. La nueva autorización no amplía `profiles.role`, no cambia permisos de encargado ni se basa en `user_metadata`.

## Verificaciones y límites

- `python manage.py check`: aprobado.
- `python manage.py test django_local`: 9 pruebas aprobadas con respuestas de Supabase simuladas; cubren sesión ausente, rol de campo, permiso Control, rol de Administración, refresco de token, lectura del original, guardado por RPC dedicada y preservación del formulario ante error/conflicto.
- `npm test`: 6/6; `npm run typecheck`: aprobado; `npm run build`: aprobado; `npm run test:ui`: 3/3.
- Django arrancó con SQLite temporal solo para sesiones; `/login/` respondió HTTP 200. `pglast` aceptó los 34 statements SQL de nivel superior de la migración (validación sintáctica, no ejecución PostgreSQL).
- La prueba real de transacción, RLS y dos conexiones concurrentes quedó bloqueada: no hay `psql`, Docker/Podman ni Supabase local en escucha en esta máquina. No se usó producción para escribir ni para probar partes.
- La migración no se ha ejecutado contra PostgreSQL. La revisión de producción fue solo de catálogo, RLS, funciones, grants y registro de migraciones. No se leyó información de partes/personas.

## Recorrido manual reproducible tras iniciar Supabase local

1. Aplicar migraciones en la instancia local aislada y crear dos usuarios y un parte propio sintéticos enviado con una tarea y observación.
2. Dar `control.work` solo al primer usuario desde la base local. Iniciar Django con `SUPABASE_URL` local y `SUPABASE_PUBLISHABLE_KEY` local.
3. Abrir `/control/` sin sesión y luego con el usuario de campo: ambas solicitudes deben denegarse/ir al login y no deben llamar a RPC de escritura.
4. Ingresar con Control, abrir el parte, cambiar la observación, escribir motivo y guardar. Confirmar una fila de revisión, actor Auth correcto, revision 1 y valores antes/después; comprobar que `daily_reports`, `report_tasks`, ciclos, `sent_at`, `pdf_version` y el original no cambiaron.
5. Abrir la misma versión en dos sesiones de Control. Guardar una, y luego guardar la otra sin recargar: la segunda debe dar 409, conservar el texto y explicar el conflicto.
6. Cambiar la operación del catálogo o corregir el original en la base sintética mientras la revisión está abierta. El guardado debe bloquearse indicando cuál firma cambió.
7. Anular un parte ya revisado. El detalle y el historial deben seguir visibles, con edición bloqueada.

## Próximas entregas en orden

| Orden | Brecha | Referencia v0.7 | Aceptación |
|---|---|---|---|
| 1 · Contratistas | No hay en PWA/Django catálogo de prestadores por operación ni flujo de carga, revisión, equipo vinculado, lecturas, insumos, PDF, envío, historial y Control. | `contractor_workflow.py:60,130,196`, `CONTROL_INTEGRADO.md`, `tests/test_control_integration.py`. | Fixture sintético de habilitación 3410/3583; bloquear operación sin prestador y equipo de otro prestador; sin personal propio; exportación e historial correctos; alertas y Control incluyen contratistas. |
| 2 · Administración | No hay edición transaccional de maestros/asociaciones, responsables de frentes ni recuperación por tipo con auditoría. | `admin_service.py:56,113,160`, `ADMINISTRACION_INTEGRADA.md`, `tests/test_admin_integration.py`. | IDs estables, referencias y permisos; rollback de todo el conjunto; dry run de siete insumos 6001, 6002, 6005, 6007, 6010, 6012, 6015 y excepción 2210; investigar operación 3235 y relaciones; no importar catálogos automáticamente. |
| 3 · Regresiones de campo | Falta cerrar la matriz completa de PWA en entornos y pantallas. | `part_service.py:10,53`, `tests/test_platform_stage1.py`, `docs/implementacion-paridad-v06.md`. | Dosis v1/v2, manchoneo, reparto, horas, borrador privado recuperable, reintento idempotente, informes, PDF/JSON, más de 500 documentos, importación desktop y vistas 390/768/1440 px. Definir campañas y exportación Totus antes de implementarlas. |
