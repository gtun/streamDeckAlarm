"""Local control for a Qolsys IQ Panel: a small HTTPS API on top of QolsysController.

Reads door/window sensors, arms, disarms, and has the panel read open sensors aloud.
Emergency (police/fire/auxiliary) commands are deliberately not exposed.
"""

import asyncio
import base64
import datetime
import hmac
import http.client
import json
import logging
import os
import ssl
import sys
from pathlib import Path

from aiohttp import web
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from qolsys_controller.controller import QolsysController
from qolsys_controller.enum_qolsys import (
    ControllerState,
    PartitionArmingType,
    PartitionQuickExitState,
    ZoneSensorType,
    ZoneStatus,
)
from qolsys_controller.errors import QolsysOperationTimeoutError, QolsysZoneBypassError
from qolsys_controller.partition import QolsysPartition

log = logging.getLogger("local-alarm")

CONTACT_TYPES = {ZoneSensorType.DOOR_WINDOW, ZoneSensorType.DOOR_WINDOW_M, ZoneSensorType.TILT}
ARM_MODES = {"stay": PartitionArmingType.ARM_STAY, "away": PartitionArmingType.ARM_AWAY}
PAIRING_WINDOW_S = 3600
RETRY_S = 10
MAX_SPEECH = 500

# Workaround for QolsysController issue 124: connecting while an alarm is active reads these
# before __init__ sets them, which kills the controller just when disarming matters most.
QolsysPartition._quick_exit_state = PartitionQuickExitState.NONE
QolsysPartition._quick_exit_delay = 0
QolsysPartition._quick_exit_start_time = 0


class Panel:
    """Keeps a QolsysController running, pairing first if needed."""

    def __init__(self, data_dir: Path, service_ip: str, panel_ip: str = "") -> None:
        self.data_dir = data_dir
        self.service_ip = service_ip
        self.panel_ip = panel_ip
        self.controller: QolsysController | None = None

    @property
    def connected(self) -> bool:
        return self.controller is not None and self.controller.controller_state == ControllerState.CONNECTED

    def _create_controller(self) -> QolsysController:
        ip_file = self.data_dir / "panel_ip"
        controller = QolsysController()
        s = controller.settings
        s.config_directory = str(self.data_dir / "qolsys")
        s.plugin_ip = self.service_ip
        s.panel_ip = self.panel_ip or (ip_file.read_text().strip() if ip_file.exists() else "")
        s.auto_discover_pki = True
        s.pairing_resume = True
        s.pairing_timeout = PAIRING_WINDOW_S
        s.mqtt_bridge_enabled = False
        # These check a list kept by the library, not the panel's codes. The API token guards access.
        s.check_user_code_on_arm = False
        s.check_user_code_on_disarm = False
        return controller

    async def _remember_panel_ip(self, controller: QolsysController) -> None:
        """The panel's address is learned while pairing; the library doesn't save it."""
        ip_file = self.data_dir / "panel_ip"
        while not controller.settings.panel_ip:
            await asyncio.sleep(0.5)
        ip_file.write_text(controller.settings.panel_ip)

    async def run(self) -> None:
        while True:
            self.controller = self._create_controller()
            remember = asyncio.create_task(self._remember_panel_ip(self.controller))
            try:
                await self.controller.run_forever(reconnect=True, start_pairing=True)
            except Exception as e:
                log.warning("panel connection stopped: %s", e)
            finally:
                remember.cancel()
            # run_forever swallows cancellation, so check for it here.
            if asyncio.current_task().cancelling():
                return
            await asyncio.sleep(RETRY_S)


def contact_sensors(controller: QolsysController) -> list[dict]:
    return [
        {
            "id": z.zone_id,
            "name": z.sensorname,
            "partition": z.partition_id,
            "open": z.sensorstatus == ZoneStatus.OPEN,
            "unknown": z.sensorstatus not in (ZoneStatus.OPEN, ZoneStatus.CLOSED),
        }
        for z in controller.state.zones
        if z.sensortype in CONTACT_TYPES
    ]


def join_names(names: list[str]) -> str:
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


def announcement(sensors: list[dict]) -> str:
    if not sensors:
        return "No door or window sensors found."
    opened = [s["name"] for s in sensors if s["open"]]
    unknown = [s["name"] for s in sensors if s["unknown"]]
    parts = []
    if opened:
        parts.append(f"{join_names(opened)} {'is' if len(opened) == 1 else 'are'} open.")
    if unknown:
        parts.append(f"Status unknown for {join_names(unknown)}.")
    return " ".join(parts) or "All doors and windows are closed."


PANEL = web.AppKey("panel", Panel)
TOKEN = web.AppKey("token", str)
SPEAK_TOKEN = web.AppKey("speak_token", str)


@web.middleware
async def guard(request: web.Request, handler):
    given = request.headers.get("Authorization", "").encode()
    tokens = [request.app[TOKEN]]
    if request.path == "/v1/speak" and request.app[SPEAK_TOKEN]:
        tokens.append(request.app[SPEAK_TOKEN])
    if not any(hmac.compare_digest(given, f"Bearer {t}".encode()) for t in tokens):
        return web.json_response({"error": "unauthorized"}, status=401)
    if not request.app[PANEL].connected:
        return web.json_response({"error": "panel_not_connected"}, status=503)
    try:
        return await handler(request)
    except web.HTTPException:
        raise
    except QolsysZoneBypassError:
        return web.json_response({"error": "sensors_open"}, status=409)
    except QolsysOperationTimeoutError:
        return web.json_response({"error": "panel_timeout"}, status=504)
    except Exception:
        log.exception("%s failed", request.path)
        return web.json_response({"error": "failed"}, status=502)


async def read_partition(request: web.Request) -> tuple[dict, QolsysPartition]:
    try:
        body = await request.json()
        partition = request.app[PANEL].controller.state.partition(str(body["partition"]))
    except (ValueError, KeyError, TypeError):
        raise web.HTTPBadRequest(text="expected JSON with a partition") from None
    if partition is None:
        raise web.HTTPNotFound(text="unknown partition")
    return body, partition


async def get_state(request: web.Request) -> web.Response:
    c = request.app[PANEL].controller
    return web.json_response(
        {
            "partitions": [
                {"id": p.id, "name": p.name, "status": p.system_status.value, "alarm": p.alarm_state.value}
                for p in c.state.partitions
            ],
            "sensors": contact_sensors(c),
        }
    )


async def post_arm(request: web.Request) -> web.Response:
    body, partition = await read_partition(request)
    mode = ARM_MODES.get(body.get("mode"))
    if mode is None:
        raise web.HTTPBadRequest(text="mode must be stay or away")
    # Keywords matter: the library's own MQTT bridge passes these in the wrong order,
    # which turns the entry delay off.
    await request.app[PANEL].controller.commands.panel.arm(
        partition.id,
        mode,
        exit_sounds=True,
        instant_arm=False,
        entry_delay=True,
        force_arm=body.get("bypass") is True,
    )
    return web.json_response({"ok": True})


async def post_disarm(request: web.Request) -> web.Response:
    _, partition = await read_partition(request)
    await request.app[PANEL].controller.commands.panel.disarm(partition.id)
    return web.json_response({"ok": True})


async def post_announce(request: web.Request) -> web.Response:
    c = request.app[PANEL].controller
    text = announcement(contact_sensors(c))
    await c.commands.panel.speak(text)
    return web.json_response({"ok": True, "text": text})


async def post_speak(request: web.Request) -> web.Response:
    try:
        text = (await request.json())["text"].strip()
    except (ValueError, KeyError, TypeError, AttributeError):
        raise web.HTTPBadRequest(text="expected JSON with text") from None
    if not 0 < len(text) <= MAX_SPEECH:
        raise web.HTTPBadRequest(text=f"text must be 1 to {MAX_SPEECH} characters")
    await request.app[PANEL].controller.commands.panel.speak(text)
    return web.json_response({"ok": True})


def create_app(panel: Panel, token: str, speak_token: str = "") -> web.Application:
    app = web.Application(middlewares=[guard], client_max_size=4096)
    app[PANEL] = panel
    app[TOKEN] = token
    app[SPEAK_TOKEN] = speak_token
    app.add_routes(
        [
            web.get("/v1/state", get_state),
            web.post("/v1/arm", post_arm),
            web.post("/v1/disarm", post_disarm),
            web.post("/v1/announce", post_announce),
            web.post("/v1/speak", post_speak),
        ]
    )
    return app


def tls_context(data_dir: Path) -> ssl.SSLContext:
    """Self-signed certificate, created once. Clients pin its fingerprint."""
    pem = data_dir / "tls.pem"
    if not pem.exists():
        key = ec.generate_private_key(ec.SECP256R1())
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "local-alarm")])
        now = datetime.datetime.now(datetime.UTC)
        cert = (
            x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=7300))
            .sign(key, hashes.SHA256())
        )
        pem.write_bytes(
            key.private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
            )
            + cert.public_bytes(serialization.Encoding.PEM)
        )
    fingerprint = x509.load_pem_x509_certificate(pem.read_bytes()).fingerprint(hashes.SHA256()).hex()
    log.info("certificate SHA-256 fingerprint: %s", fingerprint)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(pem)
    return ctx


def connection_code(data_dir: Path) -> str:
    """Everything the Stream Deck plugin needs, as one string to paste. Treat it like a password."""
    cert = x509.load_pem_x509_certificate((data_dir / "tls.pem").read_bytes())
    code = {
        "host": os.environ["SERVICE_IP"],
        "port": int(os.environ.get("PORT", "8790")),
        "token": os.environ["API_TOKEN"],
        "cert": base64.b64encode(cert.public_bytes(serialization.Encoding.DER)).decode(),
    }
    return base64.urlsafe_b64encode(json.dumps(code).encode()).decode().rstrip("=")


def say(data_dir: Path, text: str) -> None:
    """Command-line shortcut for /v1/speak."""
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname = False  # only this service's own certificate is trusted
    ctx.load_verify_locations(data_dir / "tls.pem")
    port = int(os.environ.get("PORT", "8790"))
    conn = http.client.HTTPSConnection(os.environ["SERVICE_IP"], port, context=ctx, timeout=40)
    headers = {"Authorization": f"Bearer {os.environ['API_TOKEN']}", "Content-Type": "application/json"}
    conn.request("POST", "/v1/speak", json.dumps({"text": text}), headers)
    response = conn.getresponse()
    if response.status != 200:
        raise SystemExit(f"failed ({response.status}): {response.read().decode()}")


def main() -> None:
    if sys.argv[1:] == ["code"]:
        print(connection_code(Path(os.environ.get("DATA_DIR", "/data"))))
        return
    if sys.argv[1:2] == ["say"]:
        say(Path(os.environ.get("DATA_DIR", "/data")), " ".join(sys.argv[2:]))
        return
    os.umask(0o077)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # Debug level only here: these lines show pairing progress and contain no secrets.
    logging.getLogger("qolsys_controller.pairing_server").setLevel(logging.DEBUG)

    token = os.environ["API_TOKEN"]
    if len(token) < 32:
        raise SystemExit("API_TOKEN must be at least 32 characters")
    speak_token = os.environ.get("SPEAK_TOKEN", "")
    if speak_token and len(speak_token) < 32:
        raise SystemExit("SPEAK_TOKEN must be at least 32 characters")
    data_dir = Path(os.environ.get("DATA_DIR", "/data"))
    service_ip = os.environ["SERVICE_IP"]
    panel = Panel(data_dir, service_ip, os.environ.get("PANEL_IP", ""))
    app = create_app(panel, token, speak_token)

    async def keep_panel_running(_app: web.Application):
        task = asyncio.create_task(panel.run())
        yield
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    app.cleanup_ctx.append(keep_panel_running)
    web.run_app(
        app,
        host=service_ip,
        port=int(os.environ.get("PORT", "8790")),
        ssl_context=tls_context(data_dir),
        access_log=None,
    )


if __name__ == "__main__":
    main()
