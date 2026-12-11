import json
import os
import re
import time
from functools import wraps
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from django.shortcuts import redirect, render
from django.urls import reverse
from django.views.decorators.cache import never_cache
from django.views.decorators.debug import sensitive_post_parameters
from django.views.decorators.http import require_http_methods

SUPABASE_URL = os.getenv("SUPABASE_URL", "http://127.0.0.1:54321").rstrip("/")
SUPABASE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY") or os.getenv("SUPABASE_LOCAL_PUBLISHABLE_KEY")
MAX_OBSERVATION_LENGTH = 4000
MAX_REASON_LENGTH = 1000
CAMPOS_PARTES = (
    "report_code,report_date,document_status,"
    "report_tasks(line_no,operation_code,quantity,notes,allocations(machine_code),"
    "part_inputs(input_code,quantity,unit))"
)


def api_request(path, *, method="GET", data=None, token=None):
    """Call Supabase Auth or PostgREST with the public key and user session."""
    if not SUPABASE_KEY:
        raise RuntimeError("Falta configurar la clave pública de Supabase.")
    headers = {"apikey": SUPABASE_KEY, "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    body = None
    if data is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    request = Request(f"{SUPABASE_URL}{path}", data=body, headers=headers, method=method)
    with urlopen(request, timeout=12) as response:
        raw = response.read()
        return json.loads(raw) if raw else None


def _clear_auth(request):
    for key in ("supabase_access_token", "supabase_refresh_token", "supabase_expires_at", "supabase_user_id"):
        request.session.pop(key, None)


def _refresh_session(request):
    refresh_token = request.session.get("supabase_refresh_token")
    if not refresh_token:
        _clear_auth(request)
        return False
    try:
        renewed = api_request("/auth/v1/token?grant_type=refresh_token", method="POST",
                              data={"refresh_token": refresh_token})
    except (HTTPError, OSError, URLError, ValueError, RuntimeError):
        _clear_auth(request)
        return False
    request.session["supabase_access_token"] = renewed["access_token"]
    request.session["supabase_refresh_token"] = renewed.get("refresh_token", refresh_token)
    request.session["supabase_expires_at"] = int(time.time()) + int(renewed.get("expires_in", 3600))
    request.session["supabase_user_id"] = renewed.get("user", {}).get("id", "")
    return True


def session_actor(request):
    """Resolve actor and permissions from Supabase Auth and profile tables."""
    token = request.session.get("supabase_access_token")
    if not token:
        return None, "login"
    if int(request.session.get("supabase_expires_at", 0)) <= int(time.time()) + 30:
        if not _refresh_session(request):
            return None, "login"
        token = request.session["supabase_access_token"]
    try:
        user = api_request("/auth/v1/user", token=token)
        user_id = user.get("id")
        if not user_id or user_id != request.session.get("supabase_user_id"):
            _clear_auth(request)
            return None, "login"
        params = urlencode({"select": "user_id,display_name,role,active", "user_id": f"eq.{user_id}"})
        profiles = api_request(f"/rest/v1/profiles?{params}", token=token)
        if not profiles or not profiles[0].get("active"):
            _clear_auth(request)
            return None, "denied"
        permission_params = urlencode({"select": "permission", "user_id": f"eq.{user_id}"})
        permissions = api_request(f"/rest/v1/user_permissions?{permission_params}", token=token)
    except HTTPError as exc:
        if exc.code in (401, 403):
            _clear_auth(request)
            return None, "login" if exc.code == 401 else "denied"
        return None, "unavailable"
    except (OSError, URLError, ValueError, KeyError, RuntimeError):
        return None, "unavailable"
    profile = profiles[0]
    grants = {row.get("permission") for row in permissions or []}
    if profile["role"] == "administrador":
        grants.add("control.work")
    return {
        "user_id": user_id,
        "display_name": profile.get("display_name") or user.get("email", "Usuario"),
        "role": profile["role"],
        "permissions": grants,
        "access_token": token,
    }, None


def _control_guard(view):
    @wraps(view)
    def wrapped(request, *args, **kwargs):
        actor, error = session_actor(request)
        if error == "login":
            return redirect(f"{reverse('login')}?next={request.path}")
        if error == "unavailable":
            return render(request, "error.html", {"error": "No se pudo verificar la sesión con Supabase."}, status=503)
        if error or "control.work" not in actor["permissions"]:
            return render(request, "error.html", {"error": "Tu usuario no tiene permiso Control de partes."}, status=403)
        request.control_actor = actor
        return view(request, *args, **kwargs)
    return wrapped


def _rpc(request, name, data=None):
    return api_request(f"/rest/v1/rpc/{name}", method="POST", data=data or {},
                       token=request.control_actor["access_token"])


def _error_payload(error):
    try:
        payload = json.loads(error.read().decode("utf-8"))
        return payload if isinstance(payload, dict) else {}
    except (ValueError, AttributeError, UnicodeDecodeError):
        return {}


@never_cache
@sensitive_post_parameters("password")
@require_http_methods(["GET", "POST"])
def login(request):
    if request.method == "POST":
        if not SUPABASE_KEY:
            return render(request, "login.html", {"error": "Configurá SUPABASE_PUBLISHABLE_KEY para iniciar."}, status=503)
        try:
            session = api_request("/auth/v1/token?grant_type=password", method="POST", data={
                "email": request.POST.get("email", "").strip(),
                "password": request.POST.get("password", ""),
            })
            request.session.cycle_key()
            request.session["supabase_access_token"] = session["access_token"]
            request.session["supabase_refresh_token"] = session["refresh_token"]
            request.session["supabase_expires_at"] = int(time.time()) + int(session.get("expires_in", 3600))
            request.session["supabase_user_id"] = session.get("user", {}).get("id", "")
            actor, error = session_actor(request)
            if error == "denied":
                _clear_auth(request)
                return render(request, "login.html", {"error": "La cuenta no tiene un perfil activo."}, status=403)
            if error:
                _clear_auth(request)
                return render(request, "login.html", {"error": "No se pudo verificar la cuenta."}, status=503)
            return redirect("control_list" if "control.work" in actor["permissions"] else "partes")
        except HTTPError as exc:
            message = "Revisá el correo y la contraseña." if exc.code in (400, 401, 422) else "Supabase rechazó el inicio de sesión."
            return render(request, "login.html", {"error": message}, status=400 if exc.code in (400, 401, 422) else 503)
        except (OSError, URLError, ValueError, KeyError, RuntimeError):
            return render(request, "login.html", {"error": "No se pudo conectar con Supabase."}, status=503)
    actor, error = session_actor(request)
    if actor:
        return redirect("control_list" if "control.work" in actor["permissions"] else "partes")
    return render(request, "login.html")


@never_cache
@require_http_methods(["GET"])
def sin_permiso(request):
    return render(request, "error.html", {"error": "Tu usuario no tiene permiso Control de partes."}, status=403)


@never_cache
@require_http_methods(["GET"])
def home(request):
    actor, error = session_actor(request)
    if error == "login":
        return redirect("login")
    if error:
        return render(request, "error.html", {"error": "No se pudo verificar la sesión con Supabase."}, status=503)
    return redirect("control_list" if "control.work" in actor["permissions"] else "partes")


@never_cache
@require_http_methods(["POST"])
def logout(request):
    token = request.session.get("supabase_access_token")
    if token and SUPABASE_KEY:
        try:
            api_request("/auth/v1/logout", method="POST", token=token)
        except (HTTPError, OSError, URLError, ValueError, RuntimeError):
            pass
    request.session.flush()
    return redirect("login")


@never_cache
@require_http_methods(["GET"])
def partes(request):
    actor, error = session_actor(request)
    if error == "login":
        return redirect(f"{reverse('login')}?next={request.path}")
    if error:
        return render(request, "error.html", {"error": "No se pudo verificar la sesión con Supabase."}, status=503)
    params = urlencode({"select": CAMPOS_PARTES, "order": "report_date.desc,id.desc", "limit": 20})
    try:
        reports = api_request(f"/rest/v1/daily_reports?{params}", token=actor["access_token"])
    except (HTTPError, OSError, URLError, ValueError, RuntimeError):
        return render(request, "error.html", {"error": "No se pudieron consultar los partes con esta sesión."}, status=503)
    return render(request, "partes.html", {"partes": reports or [], "actor": actor})


@never_cache
@_control_guard
@require_http_methods(["GET"])
def control_list(request):
    try:
        documents = _rpc(request, "control_list_documents") or []
    except (HTTPError, OSError, URLError, ValueError, RuntimeError):
        return render(request, "error.html", {"error": "No se pudo cargar la bandeja de Control."}, status=503)
    return render(request, "control_list.html", {"documents": documents, "actor": request.control_actor})


def _detail_context(document, actor, *, selected_task="", observation=None, reason="", form_error=""):
    original = document.get("original") or {}
    tasks = original.get("tasks") or []
    first_task = (tasks[0].get("task") or {}) if tasks else {}
    task_id = selected_task or document.get("working_task_id") or first_task.get("id", "")
    task = next(((row.get("task") or {}) for row in tasks if (row.get("task") or {}).get("id") == task_id), first_task)
    if observation is None:
        observation = document.get("working_observation") if document.get("working_task_id") == task_id else task.get("notes", "")
    return {
        "document": document,
        "actor": actor,
        "tasks": [row.get("task") or {} for row in tasks],
        "selected_task_id": task_id,
        "observation": observation,
        "reason": reason,
        "form_error": form_error,
        "expected_source_signature": document.get("expected_source_signature", ""),
        "expected_catalog_signature": document.get("expected_catalog_signature", ""),
        "initial_revision": document.get("revision", 0),
    }


@never_cache
@_control_guard
@require_http_methods(["GET", "POST"])
def control_detail(request, report_id):
    actor = request.control_actor
    try:
        document = _rpc(request, "control_load_document", {"p_report_id": str(report_id)})
    except HTTPError as exc:
        if exc.code in (403, 404, 409):
            return render(request, "error.html", {"error": "No se encontró un parte autorizado para Control."}, status=404)
        return render(request, "error.html", {"error": "No se pudo abrir el parte de Control."}, status=503)
    except (OSError, URLError, ValueError, RuntimeError):
        return render(request, "error.html", {"error": "No se pudo conectar con Supabase."}, status=503)

    if request.method == "GET":
        return render(request, "control_detail.html", _detail_context(document, actor))

    observation = request.POST.get("observation", "")
    reason = request.POST.get("reason", "")
    task_id = request.POST.get("task_id", "")
    form_error = ""
    response_status = 400
    if len(observation) > MAX_OBSERVATION_LENGTH:
        form_error = "La observación supera los 4000 caracteres."
    elif not reason.strip():
        form_error = "El motivo es obligatorio para guardar."
    elif len(reason) > MAX_REASON_LENGTH:
        form_error = "El motivo supera los 1000 caracteres."
    try:
        source_signature = request.POST.get("expected_source_signature", "")
        catalog_signature = request.POST.get("expected_catalog_signature", "")
        expected_revision = int(request.POST.get("expected_revision", "-1"))
        if (not re.fullmatch(r"[0-9a-f]{64}", source_signature)
                or not re.fullmatch(r"[0-9a-f]{64}", catalog_signature) or expected_revision < 0):
            form_error = form_error or "La versión del formulario no es válida. Volvé a abrir el parte."
    except (ValueError, TypeError):
        source_signature, catalog_signature, expected_revision = None, None, -1
        form_error = form_error or "La versión del formulario no es válida. Volvé a abrir el parte."
    if not form_error:
        try:
            _rpc(request, "save_control_observation", {
                "p_report_id": str(report_id),
                "p_task_id": task_id,
                "p_expected_revision": expected_revision,
                "p_expected_source_signature": source_signature,
                "p_expected_catalog_signature": catalog_signature,
                "p_observation": observation,
                "p_reason": reason,
            })
            return redirect("control_detail", report_id=report_id)
        except HTTPError as exc:
            payload = _error_payload(exc)
            backend_message = payload.get("message", "")
            sqlstate = payload.get("code", "")
            if exc.code == 403 or sqlstate == "42501":
                form_error = "Tu permiso Control fue revocado. Iniciá sesión de nuevo o contactá a Administración."
                response_status = 403
            elif exc.code == 409 or sqlstate == "40001":
                form_error = backend_message or "Hay un conflicto de revisión. El formulario se conservó; recargá para comparar."
                response_status = 409
            elif sqlstate == "55000":
                form_error = backend_message or "El original fue retirado o anulado. El historial sigue disponible."
                response_status = 409
            elif exc.code == 400 and sqlstate in {"22023", "22P02"}:
                form_error = backend_message or "Revisá los datos del formulario."
            else:
                form_error = "No se pudo guardar la revisión en Supabase."
        except (OSError, URLError, ValueError, RuntimeError):
            form_error = "No se pudo guardar la revisión. El formulario se conservó para reintentar."

    context = _detail_context(document, actor, selected_task=task_id, observation=observation, reason=reason,
                              form_error=form_error)
    return render(request, "control_detail.html", context, status=response_status)
