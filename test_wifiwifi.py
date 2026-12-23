import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from agent import Outbox, summarize
from server import create_app
from storage import seed_token
from telemetry import stamp


class DashboardTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.env = patch.dict(os.environ, {
            "DATA_DIR": self.directory.name, "DATABASE_URL": "", "PROBE_CREATE_KEY": "",
            "PROBE_TOKEN_299_FREMONT": "", "PROBE_TOKEN_1218_FULTON": "", "APP_SECRET": "",
        })
        self.env.start()
        self.addCleanup(self.env.stop)
        self.client = create_app().test_client()
        self.slug = "299-fremont"
        self.now = int(time.time())
        self.token = seed_token(self.slug, Path(self.directory.name))

    def dashboard(self, period="24h"):
        return self.client.get(f"/api/probes/{self.slug}/dashboard?range={period}").json

    def ingest(self, **payload):
        return self.client.post("/api/ingest", json=payload, headers={"Authorization": f"Bearer {self.token}"})

    def rollup(self, ago, losses=(0, 0, 0, 0, 0), trace=None):
        ips = ("192.168.86.1", "192.168.100.1", "96.120.1.2", "1.1.1.1", "8.8.8.8")
        return {
            "minute_utc": stamp(self.now - ago),
            "targets": {
                key: {"ip": ip, "sent": 12, "lost": lost, "p50_ms": 2 + i, "max_ms": 3 + i} for i, (key, ip, lost) in enumerate(zip(
                    ("router", "modem", "isp_hop", "cf", "google"), ips, losses
                ))
            },
            **({"trace_snapshot": trace} if trace else {}),
        }

    def test_routes_and_empty_probe(self):
        self.assertEqual(self.client.get("/healthz").json, {"ok": True})
        probes = self.client.get("/api/probes").json
        self.assertEqual([probe["slug"] for probe in probes], ["1218-fulton", "299-fremont"])
        self.assertNotIn("token", json.dumps(probes))
        self.assertEqual(self.dashboard()["status"], "waiting")
        self.assertEqual(self.dashboard()["samples"], [])
        for url in ("/", "/demo", "/p/299-fremont", "/p/1218-fulton", "/agent.py"):
            with self.client.get(url) as response:
                self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/probes/299-fremont/dashboard?range=30d").status_code, 400)
        self.assertEqual(self.client.get("/api/probes/not-found/dashboard").status_code, 404)
        self.assertEqual(self.client.get("/storage.py").status_code, 404)

    def test_seed_tokens_stable_after_database_recreation_and_overridable(self):
        directory = Path(self.directory.name)
        client = create_app().test_client()
        self.assertEqual(client.post("/api/ingest", json={}, headers={"X-Probe-Token": self.token}).status_code, 200)
        (directory / "wifiwifi.db").unlink()
        with patch.dict(os.environ, {"APP_SECRET": "unit-test-secret-one"}):
            derived = seed_token(self.slug, directory)
            self.assertEqual(derived, seed_token(self.slug, directory / "different"))
        with patch.dict(os.environ, {"PROBE_TOKEN_299_FREMONT": "local-unit-test-override"}):
            client = create_app().test_client()
            self.assertEqual(client.post("/api/ingest", json={}, headers={"X-Probe-Token": "local-unit-test-override"}).status_code, 200)
            self.assertEqual(client.post("/api/ingest", json={}, headers={"X-Probe-Token": self.token}).status_code, 401)

    def test_creation_one_time_token_and_auth(self):
        with patch.dict(os.environ, {"PROBE_CREATE_KEY": "unit-test-key"}):
            self.assertEqual(self.client.post("/api/probes", json={"label": "Office"}).status_code, 401)
            response = self.client.post("/api/probes", json={"label": "Office & Studio", "location": "Office"}, headers={"X-Probe-Create-Key": "unit-test-key"})
        self.assertEqual(response.status_code, 201)
        probe = response.json
        self.assertEqual(probe["slug"], "office-studio")
        self.assertTrue(probe["dashboard_url"].endswith("/p/office-studio"))
        self.assertIn(probe["token"], probe["openclaw_prompt"])
        self.assertIn(probe["token"], probe["cli_command"])
        self.assertNotIn(probe["token"], self.client.get("/api/probes").get_data(as_text=True))
        self.assertEqual(self.client.post("/api/probes", json={"label": "Office & Studio"}).status_code, 409)
        self.assertEqual(self.client.post("/api/ingest", json={"slug": self.slug}, headers={"X-Probe-Token": probe["token"]}).status_code, 403)

    def test_rollups_are_idempotent_and_correlate_wan(self):
        first = self.rollup(240, (0, 0, 2, 2, 3), "measured traceroute")
        second = self.rollup(180, (0, 0, 2, 2, 3))
        payload = {"rollups": [first, second], "connection_type": "ethernet",
                   "isp_name": "Example ISP", "host_info": {"host": "private-host"}, "public_ip": "192.0.2.1"}
        for _ in range(2):
            self.assertEqual(self.ingest(**payload).status_code, 200)
        view = self.dashboard()
        self.assertTrue(view["probe"]["online"])
        self.assertEqual(view["verdict"]["cause"], "wan")
        self.assertEqual(len(view["incidents"]), 1)
        self.assertEqual(view["incidents"][0]["duration"], 120)
        self.assertEqual(view["incidents"][0]["losses"][0], 0)
        self.assertEqual(view["incidents"][0]["trace"], "measured traceroute")
        self.assertEqual(view["nodes"][0]["loss"], 0)
        self.assertIn("router loss 0%", view["drafts"]["chat"])
        self.assertNotIn("private-host", json.dumps(view))
        self.assertNotIn("192.0.2.1", json.dumps(view))

    def test_local_modem_upstream_and_range(self):
        records = [self.rollup(300, (1, 1, 1, 1, 1)), self.rollup(180, (0, 2, 1, 1, 1)),
                   self.rollup(60, (0, 0, 0, 1, 0)), self.rollup(90000, (0, 0, 1, 1, 1))]
        self.assertEqual(self.ingest(rollups=records).status_code, 200)
        self.assertEqual([event["cause"] for event in self.dashboard()["incidents"]], ["upstream", "modem", "wifi"])
        self.assertFalse(self.dashboard()["drafts"]["can_escalate"])
        self.assertEqual(len(self.dashboard("7d")["incidents"]), 4)

    def test_agent_incidents_override_overlapping_inference(self):
        first = self.rollup(240, (0, 0, 2, 2, 2))
        event = {"start_utc": first["minute_utc"], "duration_sec": 60, "cause": "ISP_WAN", "trace_snapshot": "agent snapshot"}
        self.assertEqual(self.ingest(rollups=[first], incidents=[event]).status_code, 200)
        self.assertEqual(len(self.dashboard()["incidents"]), 1)
        self.assertEqual(self.dashboard()["incidents"][0]["trace"], "agent snapshot")

    def test_no_fabricated_outage_for_invalid_or_missing_measurements(self):
        self.assertEqual(self.client.post("/api/ingest", json={}).status_code, 401)
        invalid = self.rollup(60)
        invalid["targets"]["router"]["lost"] = 14
        self.assertEqual(self.ingest(rollups=[invalid]).status_code, 400)
        self.assertEqual(self.dashboard()["status"], "waiting")
        self.assertEqual(self.ingest(rollups=[self.rollup(600), self.rollup(60)]).status_code, 200)
        view = self.dashboard()
        self.assertEqual(len(view["incidents"]), 0)
        self.assertEqual(len(view["gaps"]), 1)


class CollectorTests(unittest.TestCase):
    def test_summarize_never_invents_rtts(self):
        values = summarize({"router": ("192.168.1.1", [None, None]), "cf": ("1.1.1.1", [4, 6])}, -63)
        self.assertEqual(values["router"]["lost"], 2)
        self.assertIsNone(values["router"]["p50_ms"])
        self.assertEqual(values["router"]["wifi_rssi"], -63)
        self.assertEqual(values["cf"]["jitter_ms"], 2)

    def test_append_and_flush_buffer(self):
        from io import BytesIO
        from urllib.error import URLError

        with tempfile.TemporaryDirectory() as directory:
            buffer = Outbox(Path(directory) / "queue.jsonl", "http://127.0.0.1:1", "unit-test-token")
            buffer.append({"rollups": [], "metadata": {"isp_name": "Test"}})
            with patch.object(buffer.opener, "open", side_effect=URLError("offline")):
                self.assertFalse(buffer.flush())
            self.assertTrue(buffer.path.read_bytes())
            with patch.object(buffer.opener, "open", return_value=BytesIO(b'{"ok":true}')):
                self.assertTrue(buffer.flush())
            self.assertEqual(buffer.path.read_bytes(), b"")


if __name__ == "__main__":
    unittest.main()
