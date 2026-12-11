# Implementación de paridad con v0.6

**Estado:** en curso. Esta nota registra la primera entrega vertical; no declara terminada la paridad total.

## Línea base verificada

| Elemento | Evidencia |
|---|---|
| Repositorio | `main`, commit `57f692e6b83c1cadba7ea766226de20fb234bc03`; árbol limpio al iniciar |
| Referencia | `Asistente Parte Diario_v0.6.zip`; SHA-256 `bfb2084b0ef76fc54bf9cd1dd69282f437563394b38b332799fcb6bb5247d328` |
| Supabase conectado | `dfwslamasfoscxlyzryr`, proyecto de producción. Se inspeccionó el esquema sin leer registros operativos ni aplicar cambios. |
| Migraciones | Producción tenía aplicadas las migraciones locales hasta `20261210141215_report_correction_task_removal`; la nueva migración de dosis queda pendiente. |
| Worker | La comprobación previa de línea base respondió HTTP 200 en producción. No se publicó una versión nueva. |
| Entorno SQL aislado | No disponible en esta máquina: no están instalados Docker/Podman, `psql` ni Supabase CLI; los puertos locales habituales no responden. Por instrucción del usuario, no se creará una rama paga. |

La auditoría acotada del ZIP confirmó que v0.6 persiste `selective_area`, lo edita durante revisión con paso de 0,1 Ha y lo usa para AREA B/AREA N cuando es mayor que cero. Si no se usa esa superficie, la base equivalente a la unidad de la tarea toma la cantidad declarada; una base especial de otra unidad usa el inventario del lote. La pantalla de corrección permite cambiar la superficie sin cambiar la cantidad liquidada.

## Entrega aplicada al árbol local

- Contrato TypeScript de dosis v2, conservando el cálculo legacy como versión 1.
- Base equivalente a la unidad de tarea toma la cantidad declarada; AREA B/AREA N y SURCOS con otra unidad consultan el inventario del lote. AREA B/AREA N usa manchoneo/selectivo positivo antes de esas reglas.
- Conversión TN y dosis real calculada desde el consumo guardado.
- Campo opcional `Manchoneo/selectivo (Ha)` para las tareas habilitadas por el catálogo (`HA` o avance `AREA B`/`AREA N`), paso 0,1, mínimo cero. El exceso sobre la cantidad de tarea +0,01 Ha avisa y no bloquea.
- Propagación a la tarea preparada, paso de revisión, corrección, contrato de RPC, JSON de intercambio y título de tarea en el PDF.
- Migración aditiva `20261210153000_v06_versioned_dose_contract.sql`: conserva filas existentes en v1; v2 recalcula únicamente sus propias bases e insumos. El servidor valida versión, precisión y aplicabilidad de la superficie.
- Fixture de Playwright ahora responde a `user_preferences`, que antes impedía iniciar la sesión del flujo de referencia.
- Consulta de partes ahora recorre páginas PostgREST de 500 filas con orden estable y aplica fecha/estado en servidor antes de paginar; dejó de truncar silenciosamente el historial en la fila 500.

La migración transporta la versión y superficie dentro de claves internas del contexto de costo porque las RPC actuales no aceptan esos campos directamente. Un trigger las extrae y elimina antes de persistir el contexto visible. Las pruebas SQL de esa ruta son obligatorias antes de aplicar la migración en staging.

## Verificaciones ejecutadas

- `npm test`: 6/6 pruebas de lógica aprobadas, incluidos 10 Ha × 2 L/Ha = 20 L, base selectiva 3 Ha = 6 L, consumo real 7/3, TN, SC e inventario AREA N para tareas HS.
- `npm run typecheck`: aprobado.
- `npm run build`: aprobado; genera la PWA y el service worker.
- `npm run test:ui`: 3/3 pruebas aprobadas.
- Se repitieron las verificaciones tras añadir casos explícitos de coexistencia del contrato v1 y v2: `npm test` 6/6, `typecheck` aprobado, `build` aprobado y Playwright 3/3.
- El PDF de fixture se abrió y renderizó en Chrome; el dato selectivo aparece en la tarea y en la base de dosis, sin desbordes visibles. El archivo embebido único `parte_diario_v1.json` pasó por `report_exchange.read_payload` de la referencia v0.6; la lectura confirmó 2 tareas, superficie 3 Ha, base 3, consumo 0,2 TN y contrato 2.
- Las RPC y la migración SQL no se ejecutaron en una base aislada. Se comprobó que no existe un servicio local disponible; no se modificó producción.

## Pendiente según el plan de implementación

- Repetir Playwright completo; inspeccionar el PDF renderizado y reimportar el JSON embebido con el lector v0.6.
- Instalar o iniciar Supabase local/PostgreSQL aislado (sin crear una rama paga); luego ejecutar migración, RLS y RPC con fixtures aislados y verificar creación/corrección idempotentes, rollback y coexistencia v1/v2.
- Capturar línea base visual completa de Streamlit y matriz de controles en escritorio, tablet y móvil.
- Implementar borradores durables privados en IndexedDB, reconciliación de reintentos, dos pestañas, conflictos, cuota y recuperación.
- Completar filtros relacionales en servidor, controles de paginación visibles y pruebas específicas con más de 500 partes; reproducir informes v0.6 y CSV.
- Auditar y conciliar catálogos/relaciones, validaciones restantes, corrección documental, menú y diseño responsivo.
- Verificar Workers Static Assets, cabeceras/caché y transición entre releases en preview/staging. No hay staging configurado; no publicar ni aplicar SQL en producción hasta disponer de él.
- Ejecutar pruebas de dispositivo Android, red offline/errores, más de 1000 filas de catálogo y todos los casos detallados en `Implementar_paridad_Codex.ps1`.

## Reversión de esta fase

La migración es aditiva: no cambia filas existentes ni borra columnas o registros. Para reversión, volver a la versión previa de la PWA y dejar la migración aplicada; los clientes antiguos ignoran las columnas nuevas. No eliminar columnas ni restablecer datos históricos. La migración requiere ejecución en staging y comprobación de RPC antes de cualquier pase posterior.
