from django.urls import path
from views import control_detail, control_list, home, login, logout, partes, sin_permiso

urlpatterns = [
    path("", home, name="home"),
    path("login/", login, name="login"),
    path("logout/", logout, name="logout"),
    path("partes/", partes, name="partes"),
    path("control/", control_list, name="control_list"),
    path("sin-permiso/", sin_permiso, name="sin_permiso"),
    path("control/<uuid:report_id>/", control_detail, name="control_detail"),
]
