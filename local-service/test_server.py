"""Run with: python -m unittest test_server (needs requirements.txt installed).

Uses the library's real command code, stopping just before anything is sent to a panel.
"""

import json
import unittest
from pathlib import Path
from unittest.mock import patch

from aiohttp.test_utils import TestClient, TestServer
from qolsys_controller.controller import QolsysController
from qolsys_controller.enum_qolsys import (
    ControllerState,
    PartitionAlarmState,
    PartitionAlarmType,
    PartitionQuickExitState,
)
from qolsys_controller.panel import QolsysPanel
from qolsys_controller.partition import QolsysPartition
from qolsys_controller.zone import QolsysZone

import server

TOKEN = "t" * 32
SPEAK = "s" * 32


def zone(controller, zone_id, name, status, kind="Door_Window"):
    data = {"zoneid": zone_id, "sensorname": name, "sensorstatus": status, "sensortype": kind, "partition_id": "0"}
    return QolsysZone(data, controller.settings)


def partition(controller, alarms=()):
    state = PartitionAlarmState.ALARM if alarms else PartitionAlarmState.NONE
    return QolsysPartition(
        controller,
        {"partition_id": "0", "name": "Home"},
        {"SYSTEM_STATUS": "DISARM"},
        state,
        list(alarms),
        PartitionQuickExitState.NONE,
    )


class ServerTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.controller = c = QolsysController()
        c.settings.check_user_code_on_disarm = False
        c._controller_state = ControllerState.CONNECTED
        c.state._partitions.append(partition(c))
        c.state._zones.extend(
            [
                zone(c, "1", "Front Door", "Open"),
                zone(c, "2", "Kitchen Window", "Closed"),
                zone(c, "3", "Hall Motion", "Open", "Motion"),
            ]
        )
        panel = server.Panel(Path("/nonexistent"), "127.0.0.1")
        panel.controller = c

        self.sent = []

        async def fake_send(command):
            self.sent.append(json.loads(command._payload["ipcRequest"][0]["dataValue"]))
            return {}

        self.auto_bypass = "true"
        for p in (
            patch("qolsys_controller.mqtt_command.MQTTCommand.send_command", fake_send),
            patch.object(QolsysPanel, "AUTO_BYPASS", property(lambda _: self.auto_bypass)),
        ):
            p.start()
            self.addCleanup(p.stop)

        self.client = TestClient(TestServer(server.create_app(panel, TOKEN, SPEAK)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def post(self, path, body=None, token=TOKEN):
        r = await self.client.post(path, json=body or {}, headers={"Authorization": f"Bearer {token}"})
        return r.status

    async def test_wrong_token_sends_nothing(self):
        self.assertEqual(await self.post("/v1/disarm", {"partition": "0"}, "wrong"), 401)
        self.assertEqual(self.sent, [])

    async def test_disconnected_panel(self):
        self.controller._controller_state = ControllerState.RECONNECTING
        self.assertEqual(await self.post("/v1/announce"), 503)

    async def test_arm_keeps_entry_delay_and_follows_auto_bypass(self):
        for mode, op in (("stay", "ui_armstay"), ("away", "ui_armaway")):
            self.sent.clear()
            self.assertEqual(await self.post("/v1/arm", {"partition": "0", "mode": mode}), 200)
            cmd = self.sent[0]
            self.assertEqual(cmd["operation_name"], op)
            self.assertEqual(cmd["entryDelayValue"], "ON")
            self.assertIs(cmd["instant_arming"], False)
            self.assertIn("1", cmd["bypass_zoneid_set"])

    async def test_arm_without_auto_bypass(self):
        self.auto_bypass = "false"
        self.assertEqual(await self.post("/v1/arm", {"partition": "0", "mode": "away"}), 409)
        self.assertEqual(self.sent, [])
        self.assertEqual(await self.post("/v1/arm", {"partition": "0", "mode": "away", "bypass": True}), 200)

    async def test_bad_requests(self):
        self.assertEqual(await self.post("/v1/arm", {"partition": "0", "mode": "x"}), 400)
        self.assertEqual(await self.post("/v1/disarm"), 400)
        self.assertEqual(await self.post("/v1/disarm", {"partition": "9"}), 404)
        self.assertEqual(self.sent, [])

    async def test_disarm(self):
        self.assertEqual(await self.post("/v1/disarm", {"partition": "0"}), 200)
        self.assertTrue(self.sent)

    async def test_announce_reads_only_open_contacts(self):
        self.assertEqual(await self.post("/v1/announce"), 200)
        self.assertEqual(self.sent[0]["tts_text"], "Front Door is open.")

    async def test_speak_token_only_speaks(self):
        self.assertEqual(await self.post("/v1/speak", {"text": "Dinner's ready"}, SPEAK), 200)
        self.assertEqual(self.sent[0]["tts_text"], "Dinner's ready")
        self.assertEqual(await self.post("/v1/speak", {"text": "hi"}), 200)
        self.sent.clear()
        for path in ("/v1/disarm", "/v1/arm", "/v1/announce"):
            self.assertEqual(await self.post(path, {"partition": "0", "mode": "stay"}, SPEAK), 401)
        for body in ({}, {"text": " "}, {"text": 5}, {"text": "x" * 501}, ["text"]):
            self.assertEqual(await self.post("/v1/speak", body, SPEAK), 400)
        self.assertEqual(self.sent, [])

    async def test_unset_speak_token_grants_nothing(self):
        self.client.app[server.SPEAK_TOKEN] = ""
        for token in ("", SPEAK):
            self.assertEqual(await self.post("/v1/speak", {"text": "hi"}, token), 401)

    async def test_connecting_during_an_alarm(self):
        # QolsysController issue 124
        partition(self.controller, [next(iter(PartitionAlarmType))])

    def test_wording(self):
        def s(name, open=False, unknown=False):
            return {"name": name, "open": open, "unknown": unknown}

        self.assertEqual(server.announcement([s("A")]), "All doors and windows are closed.")
        self.assertEqual(server.announcement([s("A", True), s("B", True), s("C", True)]), "A, B and C are open.")
        self.assertEqual(server.announcement([s("A", unknown=True)]), "Status unknown for A.")


if __name__ == "__main__":
    unittest.main()
