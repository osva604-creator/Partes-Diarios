# Auditoría funcional y guía de paridad — Asistente de Parte Diario v0.3

**Propósito:** describir el comportamiento comprobable del programa de encargados incluido en `Asistente Parte Diario_v0.3.zip`, compararlo con la PWA que está en `pwa/` y convertir las diferencias en una guía implementable.

**Alcance revisado:** código de Streamlit y módulos Python propios; CSV maestros incluidos; `datos_app/asistente.db` (esquema, relaciones y conteos agregados); instrucciones y notas operativas del ZIP; código actual de la PWA; migraciones SQL del repositorio hasta `20261110174334_dose_basis_and_cycle_parity.sql`.

**Límite de esta auditoría:** es una revisión estática del contenido disponible. No se ejecutaron pruebas, no se abrió una sesión autenticada de la PWA ni se consultó la base Supabase conectada. Por ello, el estado “implementado” significa que la función aparece en el código/migraciones actuales, no que se haya verificado visualmente en un entorno desplegado.

## 1. Resumen ejecutivo

La v0.3 es una aplicación de escritorio/local para encargados, construida en Streamlit, con persistencia SQLite y catálogos CSV externos. Su recorrido cubre carga de partes de una o varias tareas, configuración de frentes por tarea, avance por ciclos, captura detallada de personal y vehículos, productos/dosis, revisión y PDF, registro de envío, consulta de anulados, entrada por texto y actualización local de catálogos.

La PWA ya tiene implementado gran parte del núcleo operativo y documental: autenticación Supabase, lectura de catálogos normalizados, frentes con equipo por operación, carga multítarea transaccional e idempotente, asignaciones, insumos, objetivos/ciclos, consulta de partes, revisión/corrección, PDF con JSON, confirmación de envío y cierre de ciclo. La interfaz divide la carga en pasos y adapta su presentación a pantallas pequeñas.

Las brechas de paridad funcional de mayor impacto son:

1. **Anulación de partes enviados.** La v0.3 conserva el parte y su auditoría, excluye sus efectos operativos y puede reabrir ciclos. Supabase aún no admite el estado `Anulado` en la restricción actual de `daily_reports` ni cuenta con el flujo/RPC equivalente.
2. **Restricciones centro de costo → grupo → operación.** La v0.3 carga operaciones elegibles según centro de costo y sus grupos. La PWA tiene esas relaciones normalizadas y filtros en pantalla; debe mantenerse la validación de la asociación también en servidor, incluyendo el contexto de centro seleccionado por tarea.
3. **Entrada por texto.** El parser Python usa coincidencias aproximadas, códigos con contexto, números en palabras, vehículos, insumos y advertencias. El parser de la PWA es una extracción literal y parcial; no equivale a la función de la v0.3.
4. **Catálogos y ubicaciones.** La propia copia del ZIP contiene una discrepancia: las notas dicen 672 ubicaciones (614 vinculadas al inventario y 58 nuevas), pero el CSV empaquetado tiene 681 filas únicas y las 619 ubicaciones del inventario están presentes; por tanto, el archivo trae 62 ubicaciones sin inventario y ninguna histórica ausente. Se debe definir el catálogo de referencia antes de importar o replicar esos conteos.
5. **PDF y orden de servicio.** La v0.3 usa una plantilla ReportLab más desarrollada y permite capturar OS en el flujo documental. La PWA produce un PDF propio con `pdf-lib`, adjunta JSON v1 y muestra OS; no se verificó equivalencia visual con el formato de campo vigente.
6. **Restricciones de integridad.** SQLite mantiene varias claves de catálogos como texto sin claves foráneas ni `CHECK`; muchas reglas las valida la interfaz/controlador. En PWA, las reglas críticas deben conservarse en RPC, triggers, constraints y RLS, no depender solo del cliente.

## 2. Inventario de la versión examinada

El ZIP se llama `Asistente Parte Diario_v0.3.zip` y su fecha del archivo es 10/11/2026. El manifiesto de versión que contiene declara `app_version: 1.0.0`, `catalog_schema_version: 1` y `updater_format_version: 1`. Por lo tanto, **“v0.3” identifica el paquete entregado por su nombre; la aplicación dentro del paquete no declara formalmente 0.3**. Conviene conservar esta distinción en migraciones, importaciones y nombres de versión.

Los módulos de código propio son:

| Archivo | Responsabilidad observada |
|---|---|
| `streamlit_app.py` | Navegación, formularios, grillas, carga guiada y por texto, frentes, revisión, envío, anulación y actualización de catálogos. Incluye validaciones y operaciones de creación de partes/ciclos. |
| `app_core.py` | Lectura y normalización de catálogos; asociaciones centro/grupo/operación; filtrado de maquinaria; reparto de cantidades y búsqueda aproximada. |
| `app_store.py` | Esquema/evolución SQLite, preferencias, frentes, ciclos, partes, asignaciones, insumos, revisiones documentales y anulaciones. |
| `quick_entry.py` | Interpretación de texto libre y conversión/validación de dosis/cantidad de insumos. |
| `pdf_report.py` | Composición del PDF y presentación de tareas, personal, vehículos, lecturas e insumos. |
| `report_exchange.py` | Validación, inclusión y lectura del adjunto JSON estructurado dentro del PDF; identidad de instalación y digest. |
| `catalog_updater.py` | Empaquetado, inspección, validación, respaldo y sustitución segura de CSV maestros desde un ZIP de actualización. |

El paquete también incluye un runtime Python portable, entorno virtual, respaldos de despliegue, archivos de inicio/actualización y una base SQLite activa. Se excluyeron el runtime y las bibliotecas vendorizadas del análisis funcional.

## 3. Interfaces y recorridos

### 3.1 Partes y avance

La pantalla central muestra el parte diario y el avance de ciclos. La grilla permite filtrar por fecha, finca, lote, tarea, insumo, persona, usuario y otros campos; abrir el detalle desde el número de parte; desplegar el resumen de personal/vehículos e insumos; ver avisos y avance; seleccionar filas para acciones de borrado. Las tareas vinculadas a partes anulados se excluyen de la vista operativa y de los acumulados.

El avance se calcula por ciclo, identificado por `lote + operación + número de ciclo`. Para ciclos con objetivo, el acumulado de cantidades válidas se contrasta con el objetivo y el saldo no baja de cero. Un ciclo cerrado no se vuelve a usar en una nueva carga. En la lógica local, la carga encuentra un ciclo abierto compatible o crea el número siguiente; una carga que deja el objetivo alcanzado puede cerrarlo/abrir la pasada siguiente según el flujo.

El estado del documento y el del trabajo son conceptos distintos:

| Estado documental | Significado |
|---|---|
| `Borrador` | Parte guardado sin revisión documental vigente. |
| `Corregido` | Se corrigió un documento previamente enviado; requiere revisar una nueva versión. |
| `Revisado` | Revisión guardada y PDF vigente habilitado. |
| `Enviado` | El usuario confirmó que lo envió; registra fecha, actor, canal y destinatario. |
| `Anulado` | Parte enviado invalidado con motivo opcional y actor/fecha; se conserva el historial, pero no cuenta operativamente. |

El ciclo, en cambio, se encuentra `Abierto` o `Cerrado`. Corregir o enviar un documento no cierra por sí mismo el ciclo.

### 3.2 Nuevo parte guiado

El formulario se organiza en pasos/pestañas para ubicación, tarea, personal/vehículos y revisión. La fecha es común a todo el parte. Cada renglón/tarea conserva finca, lote, cultivo, centro de costo, operación, frente, cantidad, personal, maquinaria, observaciones e insumos.

Se puede escoger carga desde un frente configurado o selección manual. Un mismo parte admite varias tareas; se rechaza repetir el mismo par lote-operación dentro de ese parte. El flujo guarda el encabezado, todas las tareas y sus detalles dentro de una transacción: un fallo en una línea debe revertir el parte entero.

Para carga desde frente, se puede incluir un conjunto de operaciones configuradas, omitir algunas y completar secuencialmente. El equipo se recupera de la configuración frente+operación. El centro elegido filtra grupos y operaciones; la tarea seleccionada determina unidad, modo de cantidad, maquinaria compatible e inscripción de insumos.

La OS se conserva en el encabezado del parte. El centro de costo es contexto por tarea: guarda sugerido, elegido, fuente del dato y si se modificó respecto de la sugerencia. Un cambio respecto del centro sugerido se informa, pero no bloquea el guardado.

### 3.3 Cantidades, distribución y personal

Las unidades `SC`, `HA` y `TN` se tratan como **total a repartir**. Otras unidades se registran como **cantidad individual**; la suma de cantidades individuales se vuelve cantidad total de producción para el ciclo. Para unidades individuales no corresponde un objetivo de lote.

Por cada persona se conserva estado (`Presente`, `Ausente` o `Cantidad fija`), cantidad, reemplazo, horas, máquina y lecturas H/Km cuando corresponde. Reglas observadas:

- Persona ausente: cantidad asignada cero.
- Cantidad fija: se conserva y se resta del saldo distribuible.
- Presentes sin cantidad fija: comparten el saldo restante.
- Si las cantidades fijas exceden el total, se rechaza la redistribución.
- Si no hay presentes, las cantidades fijas deben sumar el total.
- SC requiere cantidades enteras y reparto entero; las otras cantidades usan precisión decimal.
- En la carga, las asignaciones deben sumar el total declarado para modos compartidos y la suma debe ser positiva.
- El reemplazo debe referir a personal activo y no puede duplicar personas en la misma tarea.
- Horas por persona se editan según operación/unidad; el valor sugerido por usuario/front es editable. La UI limita horas a 0–48.
- Las lecturas de máquina deben cargarse en pares, ser enteras y tener lectura final mayor o igual que la inicial. Se puede proponer el último valor conocido para la misma máquina.
- Tarea manual: sin maquinaria. Tarea mecanizada: exige que al menos una persona presente tenga una máquina compatible cuando la operación declara grupos de máquina.

### 3.4 Objetivos, inventario y repetición

Las ubicaciones seleccionables provienen de `CentroCosto_Finca_Lote.csv` (TOTVS); el inventario suplementa superficie, surcos, variedad, cultivo y plantación cuando hay una coincidencia por ID único. Se preservan ceros iniciales de finca/lote para presentación, pero se comparan IDs numéricos ignorando ceros iniciales. Se conserva el ID interno previo del inventario si existe para no romper vínculos históricos.

El objetivo operativo se propone con datos agronómicos según unidad/base de avance de la operación, por ejemplo hectáreas netas/brutas o surcos. Si no hay referencia disponible, se muestra como “Sin dato”; no se debe inventar objetivo a partir de la cantidad del parte. Un exceso del objetivo se advierte pero puede permitirse en la captura. Si el objetivo ya se alcanzó, la siguiente carga inicia otra pasada/ciclo, previa advertencia.

**Punto para armonizar:** la documentación del paquete dice que 58 ubicaciones nuevas carecen de inventario y 5 lotes previos son históricos; los CSV incluidos demuestran otro corte (ver §5.2). No copiar recuentos de notas anteriores sin fijar primero los CSV definitivos.

### 3.5 Insumos y dosis

Una operación puede admitir insumos; el formulario permite una o más líneas de producto con dosis teórica, unidad y cantidad real. Evita repetir un producto en la misma tarea y restringe productos según las asociaciones disponibles. Mantiene el dato de dosis en el ciclo y las cantidades reales de producto por parte.

Las bases de dosis pueden ser área bruta, área neta, surcos o una unidad de operación. Las conversiones de masa (incluida TN↔kg, con factor 1000) se calculan; volumen↔masa no se debe inferir sin una conversión explícita. La pantalla calcula referencia/cantidad teórica y dosis real, pero guarda cantidades/unidad como datos declarados. Se requiere guardar snapshot de la base/cantidad de referencia al momento del parte para que un cambio futuro del inventario no reescriba la historia.

### 3.6 Frentes

El módulo permite crear, renombrar, seleccionar y archivar/desactivar frentes, y definir personal y máquina habitual por operación. Al quitar un miembro o archivar el frente, se conserva el detalle de los partes históricos; el cambio afecta cargas nuevas. El equipo por tarea evita que la misma máquina habitual se aplique indebidamente a operaciones distintas.

Hay una configuración simple de miembros y otra granular por operación; la carga debe usar la relación granular. Las asignaciones de frente no son las asignaciones históricas de un parte: el snapshot de cada parte conserva su propio equipo y frente.

### 3.7 Carga manual por texto

`quick_entry.py` convierte lenguaje breve a un borrador editable, sin persistir nada por interpretar. Reconoce fechas relativas/formateadas, nombres/códigos, números escritos o numéricos, finca/lote/tarea, personal, frente, máquina asociada, cantidades, insumo, dosis/consumo y observaciones. Normaliza acentos y mayúsculas, usa códigos con contexto, jerarquiza coincidencias aproximadas y deja en blanco las coincidencias ambiguas/no seguras. El usuario completa y confirma el formulario antes de escribir en SQLite.

La interpretación no reemplaza la validación guiada: la carga resultante debe respetar las mismas restricciones que un parte ingresado campo por campo. La voz no aparece como una función implementada del ZIP auditado.

### 3.8 Revisión, PDF, envío y anulación

Desde el detalle se revisa y edita la cabecera y los datos de las tareas. La corrección guarda un snapshot JSON previo de cabecera, tareas, asignaciones e insumos dentro de una transacción; una corrección de un documento enviado devuelve el estado a `Corregido`, limpia la confirmación de envío y deja obsoleto el PDF anterior. Se necesita una nueva revisión para habilitar el PDF vigente.

El PDF muestra las tareas, lotes, objetivo/cantidad, centro de costo, observaciones, personal, maquinaria, lecturas e insumos. `report_exchange.py` adjunta un JSON estructurado versión 1 con IDs de fuente/instalación y los datos estructurados de tareas y catálogos. La descarga o preparación del PDF no cuenta como envío. La aplicación abre el flujo de WhatsApp/compartir y el usuario confirma el envío para guardar quién/cuándo/a quién/por qué canal.

Un parte enviado se puede anular con confirmación y motivo opcional. La anulación no elimina el encabezado ni detalles: registra estado, fecha, usuario y motivo. La vista “Partes anulados” permite consultarlo. Las consultas de avance, consumo de insumos y últimas lecturas H/Km excluyen datos anulados. Si la anulación reduce un ciclo con objetivo por debajo de su objetivo, el ciclo cerrado se reabre.

### 3.9 Configuración y actualización de catálogos

Las preferencias locales se asocian a un código de usuario: frente por defecto, horas sugeridas, teléfono y mensaje de WhatsApp (admite `{id}` y `{fecha}`). El código de usuario es una identidad de aplicación, **no** autenticación ni control de acceso.

`catalog_updater.py` permite generar/aplicar ZIPs de catálogos con manifiesto, compatibilidad por versión, conteos, codificación, tamaños y SHA-256. Rechaza rutas inseguras, miembros duplicados, archivos extras, versiones incompatibles y retrocesos. Antes de reemplazar hace staging, valida todos los CSV usando el mismo cargador funcional, copia el directorio actual a `deployment_backups` y sustituye el directorio de forma atómica con recuperación si falla. Comprueba que Streamlit no esté activo. Los CSV fuente no se editan al guardar partes.

## 4. Catálogos fuente y asociaciones

Los CSV usan `;` como separador y Windows-1252 o UTF-8. La lectura verifica columnas requeridas; una tabla con bytes nulos, columnas faltantes o filas incompatibles genera error. Las tablas maestras se leen desde `datos_fuente/base_datos` y no se alteran al registrar partes.

| Archivo | Campos/claves principales | Función y relación |
|---|---|---|
| `CentroCosto.csv` | `ID_Centro_costo`, `Centro_costo` | Catálogo de centros de costo. |
| `CentroCosto_Finca_Lote.csv` | `ID_Unico_APD`, `ID_Finca_APD`, `ID_Lote_APD`, `Finca_TTS`, `Seccion_TTS`, `ID_CentroCosto_TTS`, `CentroCosto_TTS` y columnas TOTVS | Ubicaciones seleccionables; relaciona finca/lote con centro sugerido. `ID_Unico_APD` es la clave de cruce con inventario. |
| `CentroCosto_GrupoOperacion.csv` | ID/nombre de centro + ID/nombre de grupo | Define grupos operativos permitidos por centro. |
| `GrupoOperacion_Operacion.csv` | ID/nombre de grupo + ID/código de operación | Asigna operaciones a grupos. La elegibilidad se deriva centro → grupo → operación. |
| `Operacion.csv` | ID, descripción, unidad/código y tipo de operación | Define unidad, tipo manual/mecanizada y clave principal de tarea. |
| `Operacion_AvanceDosis.csv` | Operación + `Unidad_avance` | Determina unidad/base usada para objetivo y dosis. |
| `Operacion_Maquinaria.csv` | Operación + grupo(s) de maquinaria (`Grupo_Op_Maq`) | Filtra máquinas elegibles para una operación. |
| `Operacion_Insumos.csv` | Operación + bandera `Insumos` | Señala si la tarea admite insumos; el ZIP no acredita una lista completa de productos permitidos por operación. |
| `Maquinaria.csv` | `ID_Equipo`, `Equipo`, grupo operativo, marca/modelo/patente/fecha | Catálogo de maquinaria; la clave de selección operativa es `Equipo`, se deriva `ULTIMOS_4` para búsqueda. |
| `Personal.csv` | `LEGAJO`, empleado, alta, centro de costo | Catálogo de personal, con legajo como clave. |
| `Insumos.csv` | `ID`, insumo, unidad | Catálogo de productos con unidad de medida. Para UREA se normaliza a TN si la fuente deja unidad vacía. |
| `Inventario_2026.csv` | `ID_UNICO`, finca/lote y datos agronómicos | Fuente suplementaria agronómica; no define por sí sola qué lotes son seleccionables. |

No se deben reemplazar las asociaciones por coincidencias textuales de los nombres. Los códigos y sus relaciones son la base; los nombres sirven para presentar/seleccionar.

## 5. Auditoría de datos incluidos en el ZIP

### 5.1 Base SQLite

La base `datos_app/asistente.db` tiene claves foráneas habilitadas por la conexión Python. Conteos de esta copia incluida en el ZIP:

| Tabla | Filas | Propósito |
|---|---:|---|
| `daily_reports` | 8 | Encabezado y estado documental. |
| `partial_parts` | 10 | Detalle por tarea/ciclo, fecha, cantidad, cultivo y contexto del centro. |
| `partial_allocations` | 54 | Detalle de personal, asistencia, cantidad, vehículo, reemplazo, frente, lecturas y horas. |
| `partial_inputs` | 19 | Insumos por tarea con dosis, cantidad y unidad. |
| `work_cycles` | 11 | Ciclos por lote-operación con objetivo, unidad, modo y estado. |
| `fronts` | 3 | Frentes operativos/auxiliares. |
| `front_members` | 4 | Miembros de frente. |
| `front_task_members` | 6 | Equipo por frente y operación, con máquina y horas sugeridas. |
| `report_revisions` | 6 | Snapshots de versiones previas del documento. |
| `part_sequences` | 1 | Última secuencia local por código de usuario. |
| `local_user_preferences` | 0 | Preferencias locales de usuario. |
| `app_settings` | 1 | Configuración general; incluye la instalación. |

Los 8 encabezados incluyen 5 `Enviado`, 2 `Revisado` y 1 `Anulado`; los 11 ciclos están `Abierto` en esta copia. Estos conteos describen solamente la base empaquetada, no un historial productivo completo.

### 5.2 Discrepancia de ubicaciones

El CSV empaquetado `CentroCosto_Finca_Lote.csv` tiene **681 filas de datos**, 681 `ID_Unico_APD` distintos y sin IDs únicos vacíos. `Inventario_2026.csv` tiene 619 IDs únicos y **los 619 están presentes** en esas ubicaciones. Así, en estos archivos hay 62 ubicaciones sin fila de inventario y 0 IDs de inventario ausentes del catálogo TOTVS.

Esto difiere de `CONTINUAR_DESARROLLO.md` y `README.md` del mismo ZIP, que describen 672 ubicaciones, 614 coincidencias, 58 nuevas y 5 históricas. El cargador `load_totus_lots` exige ID APD único, conserva ubicaciones sin agronomía y crea históricos solo si un ID del inventario falta en TOTVS; con los CSV incluidos produciría 681 seleccionables, 62 sin inventario y 0 históricos. **Acción necesaria antes de implantar estos datos:** confirmar cuál exportación TOTVS es la vigente y volver a generar/validar los conteos contra ella.

### 5.3 Reglas del esquema SQLite y límites

Relaciones explícitas:

- `front_members.front_id` → `fronts.id` con borrado en cascada.
- `front_task_members.front_id` → `fronts.id` con borrado en cascada.
- `partial_parts.cycle_id` → `work_cycles.id`.
- `partial_parts.front_id` → `fronts.id`.
- `partial_parts.report_id` → `daily_reports.id`.
- `partial_allocations.part_id` y `partial_inputs.part_id` → `partial_parts.id` con borrado en cascada.
- Preferencia `local_user_preferences.front_id` → `fronts.id` con `SET NULL`.
- Secuencias separadas por `user_code`; código de parte único; combinación frente-persona única; combinación frente-operación-persona única; combinación lote-operación-número de ciclo única.

El resto de claves (`lot_key`, `operation_key`, `personnel_key`, `machine_key`, `replacement_key`, `input_key`) apuntan a CSV externos y no tienen claves foráneas SQLite. El esquema no aplica `CHECK` de estados, cantidades positivas, validez de asignaciones ni unidades; esas reglas dependen del código. Varios campos de detalle replican datos del encabezado/tarea por compatibilidad y el proceso de actualización del esquema migra campos viejos.

La DB admite eliminar detalles parciales y sus asignaciones/insumos por cascada. El flujo de eliminación que use la PWA debe tomar una decisión explícita sobre el encabezado, la revisión, la secuencia y el ciclo: no portar un `DELETE` aislado que deje partes/documentos huérfanos o borre auditoría.

## 6. Modelo de datos recomendado para la PWA

El modelo Supabase existente es relacional y asigna UUIDs a documentos, tareas, ciclos y frentes. La identidad de los IDs no necesita coincidir con SQLite: la paridad debe contrastar relaciones y valores, no el número literal.

| Concepto local v0.3 | Modelo PWA actual | Relación y contexto |
|---|---|---|
| Catálogos CSV | `farms`, `lots`, `personnel`, `machines`, `operations`, `inputs` | Claves de negocio texto; `source_data` conserva campos fuente. |
| Centro/grupo/operación/máquina/insumo | `cost_centers`, `operation_groups`, `cost_center_operation_groups`, `operation_group_operations`, `operation_machines`, `operation_inputs` | Relaciones normalizadas cargadas en V1.1. Confirmar cobertura de asociaciones de insumos porque el CSV fuente solo trae una bandera de permiso. |
| `fronts` | `fronts` | UUID, creador y estado activo. |
| `front_members` | `front_members` | Personal/máquina por frente. |
| `front_task_members` | `front_task_members` | Personal/máquina/horas por frente+operación; clave única equivalente. |
| `work_cycles` | `work_cycles` | Lote+operación+ciclo; objetivo, unidad, modo, estado, actor/fechas. PWA impone máximo un ciclo abierto por par. |
| `daily_reports` | `daily_reports` | Encabezado, fecha común, OS, actor, secuencia, estado y versión PDF. PWA genera código por usuario autenticado. |
| `partial_parts` | `report_tasks` | Una línea por tarea con FK al reporte, ciclo, frente, lote y operación. |
| `partial_allocations` | `allocations` | Una persona por tarea con estado, cantidad, reemplazo, máquina, frente, horas y lecturas. |
| `partial_inputs` | `part_inputs` | Uno o más productos por tarea con cantidad/unidad/dosis y snapshot de base. |
| `report_revisions` | `report_revisions` | JSON de snapshot previo ligado al encabezado. |
| `local_user_preferences` | `user_preferences` | Preferencias propias de cuenta Auth. |
| `part_sequences` | `report_sequences` + `report_idempotency` | Secuencia por cuenta; clave de idempotencia para reintentos. |

La PWA requiere migración explícita para la anulación: extender estados permitidos, guardar quién/cuándo/motivo, exponer una RPC con autorización y concurrencia controlada, excluir el parte de acumulados/consumos/últimas lecturas y reabrir el ciclo aplicable si la regla de negocio así lo dicta. Se debe conservar el documento y sus filas de detalle para auditoría.

## 7. Matriz de paridad observada

| Área | v0.3 | PWA actual en el repositorio | Trabajo para paridad |
|---|---|---|---|
| Sesión, identidad y preferencias | Código local configurable; sin autenticación ni roles; horas, teléfono/mensaje y frente por defecto locales. | Supabase Auth; rol usuario/admin con RLS; preferencias por cuenta; horas y WhatsApp. | No copiar identidad local. Definir cómo guardar actor/auditoría si se importa un parte de escritorio. |
| Maestros y filtros operativos | CSV validados; centro→grupo→operación; selección de maquinaria e insumos a partir de operación. | Catálogos V1.1 normalizados; UI filtra por centro/grupo y SQL valida máquina/insumo. El contexto de centro se guarda, pero no encontré validación RPC que confirme que el centro/grupo elegido permite esa operación. | Mantener relaciones/códigos exactos y añadir validación de centro/grupo/operación en servidor, también para correcciones. Cerrar el mapeo de compatibilidad producto-operación. |
| Ubicación y agronomía | TOTVS define ubicaciones; inventario complementa; lote antiguo no seleccionable se conserva para mostrar historial. | `lots.selectable`, `agronomic_data_available`, suggested cost center y snapshots. | Resolver discrepancia de 681 vs 672 filas; confirmar ceros iniciales y criterios de elegibilidad. No crear agronomía ausente. |
| Frentes | Crear, mantener, configurar por tarea, archivar; sin permiso por usuario. | Gestión de propietarios/admin; RPC transaccional para reemplazar equipo por tarea; asociaciones con RLS. | La regla operativa está presente. Validación visual autenticada pendiente según la matriz del repo. |
| Parte multi-tarea | Fecha común; distinta finca/lote/centro/frente/operación por línea; guardado transaccional. | Borrador multítarea y `create_daily_report` transaccional/idempotente; rechaza duplicado lote+operación. | Comparar fallos parciales y restricciones de carga en entorno de prueba; mantener contexto por línea. |
| Reparto y asignaciones | Compartido para SC/HA/TN; individual para otras unidades; fijos/ausentes, reemplazos, horas y lecturas. | Captura/UI y validaciones SQL de asistencia, total, reemplazo, horas, lecturas, tipo manual y máquina compatible. | Revisar diferencias de precisión (SQLite redondeo local vs numeric/3 decimales en Postgres) y asegurar que la cantidad total del ciclo sea suma de asignaciones. |
| Ciclos, objetivos y avance | Lote+operación+número; objetivo agronómico/ajustable; acumulado, cierre/reapertura y aviso al completar. | RPC `get_work_cycle_context`, creación con lock/idempotencia, cálculo de bases HA/SC, cierre validado por actor/cantidad y lectura de totales. | Confirmar objetivo para todas las unidades y comportamiento de cierre/anulación; probar concurrencia con dos usuarios. |
| Insumos/dosis | Múltiples productos, dosis/cantidad/unidad; datos del producto vinculados a tarea; conversiones limitadas. | `DoseEditor`, campos de base/unidad/snapshot/dosis real, trigger en DB; importación V1.1. | Verificar referencias por producto y reglas de unidad contra CSV reales; masa↔volumen exige conversión explícita; probar redondeo con datos. |
| Entrada por texto | Parser aproximado con códigos, números en palabras, vehículos, insumos, fechas y explicación de ambigüedad. | Parser UI básico: finca/lote/tarea/frente/personas/cantidad/fecha literal; forma borrador en un solo flujo. | Ampliar usando reglas/umbrales de `quick_entry.py`; parser solo produce borrador; nunca guardar directamente; no mostrar una asociación ambigua como confirmada. |
| Consulta/resumen | Tabla con filtros, detalles de asignaciones/insumos/ciclo y acciones masivas de borrado. | Lista filtrable, detalle, avance, contexto de costo y filtros; vista Mis partes; sin borrado. | No replicar IDs. Definir retención/borrado y conservar auditoría; validar resultados bajo RLS con distintos roles. |
| Revisión/corrección | Snapshot completo; corrección de documento enviado pasa a Corregido; nueva revisión invalida versión anterior. | RPC admin-only y transaccional, snapshot, versión PDF y validaciones; UI conserva el conjunto de filas editables. | Confirmar la versión actual de `correct_daily_report` y límites para añadir/quitar detalle; mantener edición atomic y bloqueo de concurrencia. |
| PDF/WhatsApp | Plantilla ReportLab; JSON estructurado adjunto; preparar/descargar/compartir y confirmar envío por separado. | PDF `pdf-lib` con JSON v1 adjunto; revisión y envío confirmados por RPC; no lanza WhatsApp automáticamente. | Comparar PDF visual con un ejemplo aprobado; decidir OS, leyendas y metadatos mínimos; guardar versión/hash del archivo efectivamente enviado. |
| Anulación | Disponible para partes enviados; mantiene filas; excluye efectos derivados; puede reabrir ciclo. | Sin equivalente en esquema/UI; estado/check constraint solo admite Borrador/Corregido/Revisado/Enviado. | Migración de esquema + RPC/roles + UI de confirmación y consulta + filtros/contadores + reglas de ciclo. Alta prioridad. |
| Offline | SQLite local; disponibilidad local del programa, sin cola offline con sincronización. | Aplicación online; shell cacheado, sin guardado offline. | Sigue siendo mejora separada. Definir almacenamiento seguro local, idempotencia y conflictos antes de prometer sincronización. |
| Actualización de catálogos | ZIP de actualización local con manifiesto, integridad, staging, respaldo y rollback. | Herramientas/importación Supabase en migraciones/scripts, no flujo dentro de PWA para encargados. | Mantener un proceso administrativo seguro y auditable; no colocar claves secretas en cliente. |

### 7.1 Diferencias que son producto, no defectos de paridad

- El usuario de Streamlit se identifica con un código local; la PWA usa cuenta autenticada y permisos. No igualar IDs ni convertir el código local en autorización.
- SQLite genera IDs enteros y secuencia local; Supabase genera UUID y código/secuencia por cuenta. Igualar datos de negocio y auditoría, no IDs.
- El PDF de PWA no necesita copiar la interfaz de la pantalla; sí necesita coincidir en datos, estados, OS, detalles e información aprobada.
- La PWA organiza la carga en pasos móviles y consulta en línea; no necesita reproducir el layout Streamlit si conserva las restricciones y salidas.

## 8. Reglas de validación que deben vivir en servidor

La interfaz debe anticipar errores, pero el servidor tiene que bloquear una escritura inválida. Como mínimo, preservar:

1. Cuenta activa y rol permitido; autoría del encabezado y del envío/corrección.
2. Fecha, lote y operación activos; lote elegible para una carga nueva.
3. Centro de costo asociado al lote como sugerencia; si se elige otro, guardar explícitamente ambos y la marca de cambio.
4. Operación disponible para el centro/grupo elegido; grupo válido; frente activo; equipo configurado para esa operación. **La comprobación de centro/grupo/operación debe añadirse al RPC:** en las migraciones revisadas vi el filtro en React y las tablas de relación, pero no una comprobación equivalente en `create_daily_report`/`correct_daily_report`.
5. No repetir lote+operación en el mismo parte; una persona no se repite en la tarea.
6. Modo/unidad acordes a la operación/ciclo; cantidad positiva/finita; objetivo disponible distinto de “sin dato”.
7. Ausente=0; cantidad fija dentro del total; reparto exacto; SC entero; cantidad individual coherente con el total de asignaciones.
8. Personal/reemplazo/máquina activos; tarea manual sin máquina; máquina dentro del catálogo compatible. Horas dentro del rango aprobado; lecturas completas, enteras y ordenadas.
9. Operación que admite insumos; producto válido y compatible; no repetir producto; cantidad/dosis/unidad válidas; base de dosis declarada y snapshot consistente.
10. Ciclo resuelto con lock por lote-operación; evitar dos ciclos abiertos simultáneos; evitar que un borrador viejo se aplique a una pasada que cambió; `create_daily_report` idempotente.
11. Corrección y revisión atómicas; snapshot previo; transición de estado válida; invalidar envío/PDF vigente al corregir.
12. Anulación permitida solo desde Enviado; registrar motivo/actor/fecha; excluir derivaciones y manejar reapertura de ciclo en una transacción.

## 9. Secuencia recomendada de implementación

### Fase 0 — Cerrar fuente y decisiones

- Confirmar qué ZIP/código se define oficialmente como v0.3 (el manifiesto interno dice aplicación 1.0.0).
- Confirmar exportación vigente de `CentroCosto_Finca_Lote.csv` y recalcular 681/619/62 contra el archivo que se importará.
- Aprobar política de anulación: quién anula, si solo documentos Enviado, motivo opcional/obligatorio, estado final de ciclo cuando existen varios reportes, y qué sucede con el PDF/JSON anterior.
- Aprobar el ejemplo PDF que se considera vigente y el uso de OS.

### Fase 1 — Compatibilidad de catálogos y centro de costo

- Verificar IDs fuente normalizados sin perder ceros iniciales de presentación.
- Importar centros, grupos, operaciones, máquinas e insumos con relaciones estables y revisión previa del diff.
- Resolver el gap del ZIP donde hay 0 relaciones `operation_inputs` en la importación documentada aunque 37 tareas admiten insumos: distinguir “permite registrar un producto” de “productos compatibles enumerados”.
- Confirmar en RPC que centro elegido permite el grupo/operación; no fiarse solo del filtro React.
- Mantener `source_data` y snapshots de catálogo/centro en cada línea histórica.

### Fase 2 — Carga operativa completa

- Comparar cada modo/caso de distribución con la tabla de escenarios de §10.
- Comparar objetivo, pasada completada, nueva pasada, cierre manual y actualización simultánea.
- Comprobar que todas las líneas del parte completo revierten juntas ante error y que reintentar una solicitud no duplica el parte.
- Comparar cantidades de asignación y consumos con los datos guardados, no solo los valores mostrados antes de guardar.

### Fase 3 — Anulación y vistas derivadas

- Migrar restricción/columnas de `daily_reports` y registrar motivo, fecha y actor.
- Crear RPC atómica que solo admita estados autorizados y preserve el detalle.
- Excluir anulados de listado operativo, ciclos/avance/saldo, insumos acumulados, sugerencias de lectura H/Km y conteos de parte vigente; dejar consulta separada.
- Implementar lógica de reapertura de ciclo en servidor bajo lock; resolver qué pasa si luego se anula/revisa más de un parte del mismo ciclo.
- No permitir corrección, reenvío ni descarga como PDF vigente de un anulado.

### Fase 4 — Entrada manual por texto

- Portar el reconocimiento de fecha, finca/lote, operación, personal, vehículo, cantidades y producto/dosis desde las reglas de `quick_entry.py`.
- Usar matching por código y contexto; no autoseleccionar si dos candidatas no tienen una diferencia segura.
- Mostrar los campos no reconocidos/ambiguos en el formulario editable.
- Mantener interpretación como borrador local de interfaz, con guardado explícito por la misma RPC normal del parte.
- Añadir ejemplos reales anonimizados y aceptación manual antes de ampliar cobertura.

### Fase 5 — Revisión visual/documental y cierre

- Validar PDF con una muestra de referencia de escritorio y móvil; asegurar que la versión aprobada coincide con el contenido enviado.
- Si se requiere evidencia exacta del archivo enviado, guardar digest/versión del PDF en servidor al confirmar envío.
- Inspeccionar UI autenticada con rol usuario y administrador; verificar que la RLS y los estados se entienden desde la pantalla.
- Cerrar la matriz solamente tras comprobación de los efectos guardados y de las vistas derivadas.

### Fase 6 — Offline (posterior)

Definir alcance y conflictos antes de implementar: catálogo permitido sin red, cifrado/retención del dispositivo, cola durable, reintento idempotente, ciclo modificado mientras estuvo desconectado, sesión vencida y recuperación después de cerrar la PWA. La v0.3 no resuelve estas políticas.

## 10. Escenarios de aceptación de paridad

Usar datos ficticios en un entorno de prueba; comparar encabezados, renglones, ciclos, asignaciones, insumos y estado final.

| Escenario | Resultado esperado |
|---|---|
| SC, total 5, dos personas presentes | Cantidades enteras que suman 5; objetivo por surcos si hay dato. |
| HA con área neta y bruta | Prioridad según la unidad de avance; snapshot del valor usado. Sin dato: no inventa objetivo. |
| TN compartido | Total repartido con precisión decimal; insumos TN↔kg convertidos solo según factor acordado. |
| Unidad individual | Cantidad registrada por persona; suma de asignaciones aumenta producción/ciclo; sin objetivo de lote ficticio. |
| Dos presentes, uno ausente y una cantidad fija | Ausente=0, fijo preservado, saldo asignado a presentes; suma exacta. |
| Cantidades fijas mayores al total | Rechazo servidor, sin filas parciales persistidas. |
| Tarea manual y mecanizada | Manual rechaza cualquier máquina; mecanizada valida grupo, máquina y requisito mínimo. |
| Lecturas H/Km | Se aceptan ambas nulas o ambas enteras; fin≥inicio; máquina compatible. |
| Operación con insumo / sin insumo | Compatible persiste; no permitida se rechaza en servidor aunque el cliente manipule la solicitud. |
| Dos tareas dentro de un parte | Encabezado común, ubicaciones individuales, líneas distintas; duplicado lote+operación rechazado. |
| Error en segunda tarea | Se revierte encabezado y primera línea; reintento idempotente no duplica. |
| Dos personas guardan sobre el mismo ciclo | Lock impide ciclos abiertos duplicados y presenta advertencia/conflicto recuperable. |
| Parte enviado corregido | Snapshot previo; nueva revisión requerida; envío/PDF anterior deja de ser vigente. |
| Parte enviado anulado | Se conserva documento; excluye cantidades/insumos/lecturas; se registra motivo y actor; ciclo sigue regla acordada. |
| Centro elegido distinto del sugerido | Se conserva sugerido, elegido, fuente y cambio; operación sigue elegible solo por asociaciones válidas. |
| Lote sin agronomía | Se carga el parte con base/objetivo “sin dato”; no se completan valores inventados. |
| Filtro de parte anulado | No aparece en la bandeja operativa; sí aparece en consulta de anulados con detalles intactos. |
| PDF aprobado | Datos, OS, estado, versión y adjunto JSON representan la misma versión revisada. |
| Texto ambiguo | Parser deja el campo sin resolver y pide intervención; interpretar no guarda. |

## 11. Observaciones puntuales de auditoría

- El paquete v0.3 mantiene roles/seguridad por fuera del modelo local; la PWA no debe heredar esa ausencia de controles.
- El ZIP empaqueta historial y datos de instalación. Mantener cualquier prueba de guardado aislada de esa base activa, tal como indica el propio `AGENTS.md` incluido.
- La integridad de `report_id`, `report_code`, `line_no`, ciclo y renglones depende de transacciones/controlador en SQLite; en Postgres el modelo permite FK y restricciones más fuertes.
- Existe duplicación heredada de datos de insumo en `partial_parts` y normalización en `partial_inputs`; la PWA debe tratar `part_inputs` como entidad hija canónica y no mantener copias divergentes.
- En PWA el cierre de ciclo ya está protegido por RPC y se permite al creador/participante o admin, sujeto al saldo pendiente. La v0.3 local no aporta un modelo de autorización equivalente.
- La documentación funcional anterior del repositorio presenta estados de paridad parcialmente superados por migraciones/código posteriores. Esta matriz toma como referencia el código PWA actual inspeccionado y no copia sin verificar afirmaciones viejas del documento.
- La revisión de políticas Supabase del repositorio registra una advertencia de protección de contraseñas filtradas desactivada. Es una configuración de Auth fuera de la paridad funcional; debe resolverse desde la configuración del proyecto.

## 12. Referencias auditadas

**Paquete v0.3:** `Asistente Parte Diario_v0.3.zip`; módulos y archivos descritos en §2; CSV bajo `datos_fuente/base_datos`; DB `datos_app/asistente.db`; `README.md`, `CONTINUAR_DESARROLLO.md`, `AGENTS.md` y `APP_VERSION.json` incluidos en el paquete.

**PWA en el repositorio:** `pwa/src/App.tsx`, `pwa/src/lib/parity.ts`, `pwa/src/components/StaffEditor.tsx`, `pwa/src/components/DoseEditor.tsx`; `supabase/migrations/20261029192631_initial_agricultural_parts.sql` y migraciones posteriores hasta `supabase/migrations/20261110174334_dose_basis_and_cycle_parity.sql`.



## 13. Estado de implementacion de paridad (12/11/2026)

Primera tanda incorporada al codigo local: anulacion de partes enviados con motivo y auditoria; exclusion de anulados en acumulados, contexto de ciclos y lecturas de maquinaria; validacion de la relacion centro-grupo-operacion en el servidor; entrada por texto con resolucion de catalogos y conversion de unidades de masa; preferencia de frente y preferencias de usuario sincronizadas; compartir PDF por WhatsApp; y seleccion/eliminacion administrativa de partes sin envio, bloqueando en el servidor los documentos enviados, anulados o con revisiones enviadas.

La migracion `supabase/migrations/20261112172015_v03_report_annulment_and_center_validation.sql` fue aplicada al proyecto Supabase `Partes Diarios` (`dfwslamasfoscxlyzryr`) y se verificaron columnas, restricciones, funciones, triggers y permisos. La tanda no completa la paridad visual del PDF, la actualizacion de catalogos equivalente al instalador de escritorio ni todos los filtros/acciones de la grilla de Streamlit. El build de produccion fue ejecutado correctamente; no se ejecutaron suites de pruebas.


La migracion anterior se aplico al proyecto Supabase `Partes Diarios` (`dfwslamasfoscxlyzryr`) y aparece en el historial remoto como `20261112172015`. La interfaz registra la orden de servicio desde la creacion y el PDF usa una plantilla A4 apaisada con cabecera, resumen de frente/ubicaciones, franja por tarea, centro elegido/sugerido, personal/maquinaria/lecturas, insumos/dosis, observaciones y firma. El PDF conserva el adjunto JSON v1. El build de produccion genero `pwa/dist` y el service worker correctamente.

La paridad total sigue abierta: falta la inspeccion visual final del PDF contra una muestra real aprobada; no se incorporo en esta entrega un actualizador de catalogos desde la interfaz PWA ni guardado y sincronizacion completa sin conexion. Tambien queda pendiente ampliar las correcciones documentales para permitir agregar/quitar renglones. El estado de esta seccion no debe interpretarse como clonacion completa.

## 14. Continuacion de integracion (10/12/2026)

La correccion documental permite marcar tareas existentes para quitarlas. El guardado utiliza una nueva RPC transaccional, mantiene la instantanea completa previa, bloquea quitar todas las tareas o referencias ajenas al parte, elimina en cascada las asignaciones e insumos de la tarea y renumera las lineas restantes. La nueva funcion se aplico al proyecto `dfwslamasfoscxlyzryr` como migracion `20261210141215_report_correction_task_removal`; se verifico que `authenticated` puede ejecutarla y `anon` no. La compilacion de produccion fue correcta. Aun falta agregar tareas nuevas desde la pantalla de correccion y publicar este cambio en Cloudflare.
