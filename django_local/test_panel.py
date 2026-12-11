import json
import time
from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError

from django.test import TestCase
from django.urls import reverse


REPORT_ID = "00000000-0000-4000-8000-000000000001"
TASK_ID = "00000000-0000-4000-8000-000000000002"
USER_ID = "00000000-0000-4000-8000-000000000003"
SOURCE = {"report": {"id": REPORT_ID, "report_code": "PD-TEST", "report_date": "2026-12-10",
                     "document_status": "Enviado", "service_order": "OS-TEST"},
          "tasks": [{"task": {"id": TASK_ID, "line_no": 1, "operation_code": "10", "quantity": "5",
                                "lot_id": "LOTE-TEST", "part_date": "2026-12-10", "notes": "Observación original"},
                      "allocations": [], "inputs": []}]}
SOURCE_SIGNATURE = "a" * 64
CATALOG_SIGNATURE = "b" * 64
DOCUMENT = {"report_id": REPORT_ID, "report_code": "PD-TEST", "status": "Enviado", "revision": 0,
            "original": SOURCE, "current_source": SOURCE, "working_task_id": None,
            "working_observation": None, "expected_source_signature": SOURCE_SIGNATURE,
            "expected_catalog_signature": CATALOG_SIGNATURE, "source_changed": False, "catalog_changed": False,
            "can_edit": True, "history": []}


class DjangoControlTests(TestCase):
    def setUp(self):
        self.api = patch("views.api_request", side_effect=self.fake_api)
        self.api_mock = self.api.start()
        self.user_id = USER_ID
        self.control_permissions = [{"permission": "control.work"}]
        self.profile = [{"user_id": USER_ID, "display_name": "Control Sintético", "role": "usuario", "active": True}]
        self.rpc_calls = []
        self.save_error = None

    def tearDown(self):
        self.api.stop()

    def login_session(self):
        session = self.client.session
        session["supabase_access_token"] = "token-sintetico"
        session["supabase_refresh_token"] = "refresh-sintetico"
        session["supabase_expires_at"] = int(time.time()) + 3600
        session["supabase_user_id"] = self.user_id
        session.save()

    def fake_api(self, path, *, method="GET", data=None, token=None):
        if path == "/auth/v1/user":
            return {"id": self.user_id, "email": "control@example.test"}
        if path.startswith("/rest/v1/profiles?"):
            return self.profile
        if path.startswith("/rest/v1/user_permissions?"):
            return self.control_permissions
        if path == "/rest/v1/rpc/control_list_documents":
            self.rpc_calls.append((path, data, token))
            return [{"report_id": REPORT_ID, "report_code": "PD-TEST", "status": "Enviado", "revision": 0}]
        if path == "/rest/v1/rpc/control_load_document":
            self.rpc_calls.append((path, data, token))
            return dict(DOCUMENT)
        if path == "/rest/v1/rpc/save_control_observation":
            self.rpc_calls.append((path, data, token))
            if self.save_error:
                raise self.save_error
            return 1
        if path == "/rest/v1/daily_reports?select=report_code%2Creport_date%2Cdocument_status%2Creport_tasks%28line_no%2Coperation_code%2Cquantity%2Cnotes%2Callocations%28machine_code%29%2Cpart_inputs%28input_code%2Cquantity%2Cunit%29%29&order=report_date.desc%2Cid.desc&limit=20":
            return []
        raise AssertionError(f"Llamada inesperada a Supabase: {path} {method} {data}")

    def test_sin_sesion_no_ve_bandeja_ni_detalle(self):
        respuesta = self.client.get(reverse("control_list"))
        self.assertRedirects(respuesta, "/login/?next=%2Fcontrol%2F")
        respuesta = self.client.get(reverse("control_detail", args=[REPORT_ID]))
        self.assertEqual(respuesta.status_code, 302)
        self.assertIn("/login/", respuesta["Location"])
        self.assertEqual(self.rpc_calls, [])

    def test_rol_de_campo_no_abre_control(self):
        self.login_session()
        self.control_permissions = []
        respuesta = self.client.get(reverse("control_list"))
        self.assertEqual(respuesta.status_code, 403)
        self.assertContains(respuesta, "no tiene permiso Control", status_code=403)
        self.assertEqual(self.rpc_calls, [])

    def test_administracion_conserva_control_por_rol_existente(self):
        self.login_session()
        self.profile = [{"user_id": USER_ID, "display_name": "Administrador", "role": "administrador", "active": True}]
        self.control_permissions = []
        respuesta = self.client.get(reverse("control_list"))
        self.assertContains(respuesta, "PD-TEST")

    def test_usuario_control_ve_bandeja_y_original(self):
        self.login_session()
        respuesta = self.client.get(reverse("control_list"))
        self.assertContains(respuesta, "PD-TEST")
        self.assertEqual(self.rpc_calls[-1][0], "/rest/v1/rpc/control_list_documents")
        detalle = self.client.get(reverse("control_detail", args=[REPORT_ID]))
        self.assertContains(detalle, "Observación original")
        self.assertContains(detalle, "Guardar revisión")
        self.assertNotContains(detalle, "token-sintetico")

    def test_guardado_usa_rpc_de_control_y_motivo(self):
        self.login_session()
        respuesta = self.client.post(reverse("control_detail", args=[REPORT_ID]), {
            "task_id": TASK_ID, "observation": "Observación revisada", "reason": "Aclaración de prueba",
            "expected_revision": "0", "expected_source_signature": SOURCE_SIGNATURE,
            "expected_catalog_signature": CATALOG_SIGNATURE,
        })
        self.assertEqual(respuesta.status_code, 302)
        self.assertEqual(respuesta["Location"], reverse("control_detail", args=[REPORT_ID]))
        path, data, token = next(call for call in self.rpc_calls if call[0].endswith("/save_control_observation"))
        self.assertEqual(path, "/rest/v1/rpc/save_control_observation")
        self.assertEqual(token, "token-sintetico")
        self.assertEqual(data["p_task_id"], TASK_ID)
        self.assertEqual(data["p_observation"], "Observación revisada")
        self.assertEqual(data["p_reason"], "Aclaración de prueba")
        self.assertEqual(data["p_expected_revision"], 0)
        self.assertNotIn("correct_daily_report", [call[0] for call in self.rpc_calls])

    def test_motivo_obligatorio_y_formulario_se_conserva(self):
        self.login_session()
        respuesta = self.client.post(reverse("control_detail", args=[REPORT_ID]), {
            "task_id": TASK_ID, "observation": "Texto que queda en pantalla", "reason": "",
            "expected_revision": "0", "expected_source_signature": SOURCE_SIGNATURE,
            "expected_catalog_signature": CATALOG_SIGNATURE,
        })
        self.assertEqual(respuesta.status_code, 400)
        self.assertContains(respuesta, "Texto que queda en pantalla", status_code=400)
        self.assertContains(respuesta, "El motivo es obligatorio", status_code=400)
        self.assertNotIn("/rest/v1/rpc/save_control_observation", [call[0] for call in self.rpc_calls])

    def test_conflicto_conserva_edicion_y_muestra_motivo(self):
        self.user_id = "00000000-0000-4000-8000-000000000004"
        self.profile = [{"user_id": self.user_id, "display_name": "Segundo revisor", "role": "usuario", "active": True}]
        self.login_session()
        body = json.dumps({"message": "Otra persona guardó una revisión. El formulario se conservó."}).encode()
        self.save_error = HTTPError("http://supabase.test", 409, "conflict", {}, BytesIO(body))
        respuesta = self.client.post(reverse("control_detail", args=[REPORT_ID]), {
            "task_id": TASK_ID, "observation": "Edición del segundo revisor", "reason": "Prueba concurrente",
            "expected_revision": "0", "expected_source_signature": SOURCE_SIGNATURE,
            "expected_catalog_signature": CATALOG_SIGNATURE,
        })
        self.assertEqual(respuesta.status_code, 409)
        self.assertContains(respuesta, "Edición del segundo revisor", status_code=409)
        self.assertContains(respuesta, "Otra persona guardó una revisión", status_code=409)

    def test_sesion_expirada_se_renueva_en_servidor(self):
        session = self.client.session
        session["supabase_access_token"] = "vencido"
        session["supabase_refresh_token"] = "refresh-sintetico"
        session["supabase_expires_at"] = 0
        session["supabase_user_id"] = USER_ID
        session.save()
        renew = {"access_token": "token-renovado", "refresh_token": "refresh-renovado", "expires_in": 3600,
                 "user": {"id": USER_ID}}
        original = self.api_mock.side_effect
        def with_refresh(path, *, method="GET", data=None, token=None):
            if path == "/auth/v1/token?grant_type=refresh_token":
                return renew
            return original(path, method=method, data=data, token=token)
        self.api_mock.side_effect = with_refresh
        respuesta = self.client.get(reverse("control_list"))
        self.assertContains(respuesta, "PD-TEST")
        self.assertEqual(self.rpc_calls[-1][2], "token-renovado")

    def test_usuario_sigue_consultando_partes_existente(self):
        self.login_session()
        self.control_permissions = []
        self.profile = [{"user_id": USER_ID, "display_name": "Encargado", "role": "usuario", "active": True}]
        respuesta = self.client.get(reverse("partes"))
        self.assertEqual(respuesta.status_code, 200)
        self.assertContains(respuesta, "Mis partes diarios")
