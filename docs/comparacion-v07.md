# Comparación funcional · APD v0.7 frente a la PWA y Django
11 de diciembre de 2026. Referencia: APD_v0.7.zip, SHA-256 3ae0792af5e1232cf1811e6bfdac14c996e7ac11dbe8b54e4cc146c7a5a19eec. El manifiesto interno todavía indica 1.0.0. Comparación con el ZIP v0.6 y el checkout main 57f692e6, incluidos sus cambios locales de dosis, PDF y paginación. Producción se consultó en modo lectura.

## Qué cambia para cada persona

| Área | Referencia v0.7 | Situación en el proyecto web y criterio de aceptación |
|---|---|---|
| Encargado · carga propia | Conserva el parte multitarea y separa la creación transaccional en part_service.py:10. | La PWA ya guarda por RPC. Mantener numeración, idempotencia, horas, reparto, bases, selectivo y consumo real. La migración local de dosis v2 aún no figura en producción. Probar cliente anterior y nuevo antes de publicar. |
| Encargado · contratistas | Nuevo destino Parte contratistas. Flujo con prestador habilitado por operación, equipo del prestador, lecturas e insumos, revisión, PDF, envío, historial y anulación. No admite asignaciones de personal propio. contractor_workflow.py:60, :130 y :196. | No encontré flujo equivalente en React ni tabla pública contractor_reports en producción. Modelar la relación operación–prestador y la propiedad del equipo. El ZIP contiene una habilitación explícita: 3410/3583. Probarla y probar un equipo de otro prestador. |
| Identidad | Usuario, Control y Administrador, permisos editables, dueño del parte, responsable del frente y revocación de sesiones. La instalación admite preparación local con require_login=false. | La web ya usa Supabase Auth. Mapear identidad autenticada a permisos y códigos históricos. Ejercer permisos en Django y en los caminos de acceso directo a Supabase que conserva la PWA. La preparación abierta del escritorio no corresponde al servidor. |
| Control | Lista de enviados propios y de contratistas. Original, copia de trabajo e historial. Guardado con motivo, actor, revisión esperada, firma del original y firma del catálogo. Un retiro/anulación conserva evidencia y bloquea nuevas correcciones. control_service.py:79, :94, :125 y :169. | La RPC existente de corrección modifica el documento operativo e invalida su revisión para el PDF. Control necesita una acción distinta. Dos operadores que abren la misma revisión: solo el primero puede confirmarla, y el segundo conserva lo editado para resolver el conflicto. |
| Alertas | Más de 24 horas por legajo/fecha, jornales sin equivalencia, SC de una tarea mayores que los surcos del lote, incompatibilidades de catálogo y original modificado. Usa la última versión de trabajo de enviados activos. control_service.py:174. | Implementar consultas sobre una única versión por documento. Excluir retirados/anulados. Un contratista sin legajos es válido. Una cantidad de jornales sin equivalencia queda informada por separado. |
| Administración | Seis secciones: datos base, tareas y operaciones, usuarios y perfiles, frentes de usuarios, recuperación de anulados e historial. Los cambios de catálogos requieren motivo, control de referencias y publicación conjunta de operación, grupos, equipos, insumos y avance/dosis. | Django local solo consulta partes. El admin genérico necesitaría servicios propios para bloquear modificaciones parciales. Conservar claves de negocio, ceros iniciales, descripciones históricas y una auditoría antes/después. |
| Frentes | Responsable activo, permiso fronts.work, asignaciones por tarea, horas de 0 a 48, control de versión y limpieza de preferencias en reasignación. admin_service.py:56. | La PWA ya gestiona frentes y miembros. Completar las diferencias en permisos, reasignación y concurrencia. El cambio de responsable debe conservar las asignaciones históricas. |
| Recuperación | Propios vuelven a Enviado y se revisan ciclos. Contratistas recuperan el estado previo o se usa la evidencia histórica de envío. Se conservan revisiones y se audita el motivo. admin_service.py:113. | La PWA tiene anulación. Implementar y probar la operación inversa con permiso específico, sin duplicar filas ni inventar fecha de envío. Probar dos solicitudes concurrentes y una versión de Control preexistente. |
| Intercambio | report_exchange.py es idéntico al de v0.6. pdf_report.py cambió y aparece pdf_share_component.py. Contratistas tienen una ruta propia para armar PDF. | La PWA ya exporta PDF/JSON de propios. Probar el archivo resultante con el lector del escritorio, tanto claves históricas como unidades y dosis. Verificar contratistas por separado y mantener confirmación humana del envío. |
| Informes, borrador, navegación y actualización | Continúan las necesidades de comparar resumen por tarea, filtros, informes por unidad, catálogos versionados y menú por perfil. La referencia describe sincronización sin señal y Totus como pendientes. | La primera entrega v0.6 incorporó paginación estable y fecha/estado en servidor. Quedan como controles de regresión la recuperación del borrador tras recarga, respuesta perdida, cambio de usuario, actualización del service worker y accesibilidad móvil. No inferir paridad visual a partir de los controles estáticos. |

## Conciliación de datos

Checks de integridad SQLite correctos en ambas bases incluidas. La operativa contiene 11 partes propios, 13 líneas, 59 asignaciones, 21 líneas de insumo, 14 ciclos y 4 frentes. Además hay 4 partes contratistas y 7 líneas de insumo de contratistas. Las tablas de documentos y cambios de Control están vacías. La base de acceso contiene 3 perfiles y 1 cuenta. Los datos locales y los 3 documentos remotos son poblaciones distintas. La presencia de una cuenta en el ZIP hace especialmente importante usar fixtures sintéticos para desarrollo y excluir bases de acceso, sesiones y respaldos del repositorio.

| Maestro | v0.7 | Supabase / decisión |
|---|---:|---|
| Personal | 522 claves en el CSV sin cambios respecto de v0.6 | 561 activos. Conciliar vigencia por código. |
| Máquinas propias | 504 claves, CSV sin cambios | 504 activas. Separar el catálogo de equipos contratistas. |
| Operaciones | 304 claves, CSV sin cambios | 303 activas. La 3235 continúa ausente de la tabla remota. |
| Insumos | 149 claves, CSV sin cambios | 149 activos. La habilitación de una operación es un dato diferente de la lista de productos. |
| Operaciones que admiten insumos | 44 códigos SI, antes 37 | 38 códigos con allows_inputs en nube (consulta sin filtro de actividad). Siete solo en el ZIP: 6001, 6002, 6005, 6007, 6010, 6012 y 6015. Solo en nube: 2210. Revisar vigencia y tratamiento histórico antes de sincronizar. |
| Equipos de contratistas | 1.323 filas del CSV | Una fila representa equipamiento. El catálogo de vínculos contiene una habilitación, 3410/3583. |

La huella de Operacion_Insumos.csv coincide con la registrada en ADMINISTRACION_INTEGRADA.md: 507a4552eaf522d304f72f569f2244b4613d200f376f9eec296fef81c37ba7f5. Quedan pendientes de medición visual las pantallas a 1440, 768 y 390 px, la paridad PDF con documentos de varias páginas y el comportamiento tras un cambio de versión instalado. La consulta remota comprobó la ausencia de public.control_documents y public.contractor_reports con esos nombres. El panel Django actual usa Supabase Auth y REST locales para lectura de 20 partes y no tiene pantallas de Control ni Administración.

## Orden propuesto

1. Confirmar esquema y contrato de dosis en una base aislada. Fijar mapa de permisos y propietarios para las dos vías de acceso, PWA y Django.
2. Implementar en Django la primera revisión de Control sobre un enviado propio. Demostrar independencia del original con dos usuarios de Control, un usuario de campo y un PDF histórico.
3. Incorporar carga y revisión de contratistas con sus dos maestros, PDF e historial. Extender la misma bandeja de Control y sus alertas.
4. Incorporar administración transaccional y recuperación por tipo. Cerrar regresiones de la auditoría v0.6 con pruebas de campo y actualización.

## Navegación y evidencia de prueba

El menú de v0.7 en platform_navigation.py ofrece Partes y avance, Frentes, Parte contratistas, Mis partes, Informes, Partes anulados, Control de partes y Administración según permisos. Carga manual ya no figura como módulo independiente en ese menú. La PWA conserva su acceso de carga rápida/manual. Conviene conservar esa función web mientras se comprueba cómo la usan los encargados. El inventario HTML anexo localiza 296 llamadas de interfaz en 8 módulos del ZIP, incluidas funciones legadas y controles condicionales.

Los 11 propios del ZIP se distribuyen en 6 anulados, 2 borradores y 3 enviados. Los 4 contratistas se distribuyen en 2 guardados, 1 revisado y 1 enviado. Para pruebas reproducibles se pueden representar los cuatro estados con datos sintéticos.

Se ejecutaron las 30 pruebas del ZIP con su propio runtime y dependencias sobre una copia temporal. Pasaron las 30. En la PWA pasaron los 6 tests de lógica, TypeScript y la compilación de producción. Ninguna de estas pruebas sustituye un ensayo integrado entre Django y PostgreSQL.
