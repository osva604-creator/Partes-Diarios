# Panel Django para consulta y Control

Django reutiliza Supabase Auth y envía las consultas y escrituras con el token de la persona. Los tokens quedan en la sesión del servidor; el navegador recibe una cookie `HttpOnly`. Django vuelve a consultar el perfil y los permisos en Supabase en cada petición. El permiso `control.work` se agrega a un usuario sin cambiar su perfil existente de encargado (`usuario`). Administración tiene Control por su rol actual.

## Preparar desarrollo local

Desde la raíz del repositorio, con la instancia local de Supabase activa y la migración de Control aplicada a esa instancia:

```powershell
.\.venv\Scripts\python.exe -m pip install -r django_local\requirements.txt
$env:SUPABASE_URL = "http://127.0.0.1:54321"
$env:SUPABASE_PUBLISHABLE_KEY = "clave-publica-de-la-instancia-local"
.\.venv\Scripts\python.exe django_local\manage.py migrate
.\.venv\Scripts\python.exe django_local\manage.py check
.\.venv\Scripts\python.exe django_local\manage.py runserver 127.0.0.1:8000
```

Abrir `http://127.0.0.1:8000/`. Un usuario `usuario` conserva la pantalla de consulta de sus partes. Para Control, un administrador agrega `control.work` a `public.user_permissions`; también puede hacerlo desde SQL local con el usuario administrador autenticado. Nunca se modifica el perfil ni se usa `user_metadata` para autorizar.

La primera iteración limita la bandeja de Control a partes propios enviados (no contratistas), sin filtrar por quién los cargó. Permite revisar la observación de una tarea enviada, con motivo obligatorio. El original, cantidades, ciclos, estado, tareas, insumos, asignaciones y versión PDF no se escriben. La RPC guarda el snapshot inicial, copia de trabajo e historial en una sola transacción. No se llama a `correct_daily_report`.

## Pruebas locales

```powershell
.\.venv\Scripts\python.exe django_local\manage.py test django_local
```

Las pruebas Django usan mocks de Supabase y comprueban acceso sin sesión, rol de campo, perfil Control, motivo obligatorio, conflicto y preservación del formulario. Para comprobar transacciones y RLS, aplicar la migración y usar una base Supabase local aislada con cuentas y partes sintéticos. La conexión local no está incluida en el ZIP de referencia ni debe reemplazarse por producción.

Si se usa un host distinto de local, definir `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `DJANGO_SECRET_KEY` y `DJANGO_COOKIE_SECURE=1` tras terminar la configuración TLS. La clave publicable es apta para el cliente; no guardar una clave `service_role` en Django ni en la PWA.
