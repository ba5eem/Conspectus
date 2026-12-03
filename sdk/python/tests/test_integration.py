"""Integration tests: run against a real Conspectus stack in Docker (never on the host).

    docker compose --profile sdk run --rm sdk-python
"""
import json
import os
import re
import sys
import tempfile
import time
import unittest
import urllib.request
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from conspectus import Client, ConspectusAuthError, MqttTransport, enroll, ping  # noqa: E402

API = os.environ.get("API_URL", "http://api:3000")
MAILPIT = os.environ.get("MAILPIT_URL", "http://mailpit:8025")
MQTT_HOST = os.environ.get("MQTT_HOST", "api")


def http(method, path, body=None, cookie=None, base=API):
    req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), method=method)
    req.add_header("Content-Type", "application/json")
    if cookie:
        req.add_header("Cookie", cookie)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None), r.headers
    except urllib.error.HTTPError as e:
        raw = e.read()
        return e.code, (json.loads(raw) if raw else None), e.headers


def login(email):
    t = time.time()
    http("POST", "/api/auth/request-code", {"email": email})
    for _ in range(60):
        _, found, _ = http("GET", "/api/v1/search?query=" + urllib.request.quote(f'to:"{email}"'), base=MAILPIT)
        for m in found.get("messages", []):
            created = time.mktime(time.strptime(m["Created"][:19], "%Y-%m-%dT%H:%M:%S")) - time.timezone
            code = re.search(r"\b(\d{6})\b", m.get("Snippet", ""))
            if code and created >= t - 5:
                status, _, headers = http("POST", "/api/auth/verify", {"email": email, "code": code.group(1)})
                assert status == 200, status
                return headers["Set-Cookie"].split(";")[0]
        time.sleep(0.5)
    raise RuntimeError("no login code")


class SdkIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cookie = login(f"sdk-python-{uuid.uuid4().hex[:6]}@example.test")
        slug = f"sdkpy-{uuid.uuid4().hex[:6]}"
        now = time.time()
        iso = lambda s: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(s))
        status, body, _ = http("POST", "/api/events", {"name": "Python SDK", "slug": slug, "startsAt": iso(now + 3), "endsAt": iso(now + 3600), "preflightSeconds": 600}, cls.cookie)
        assert status == 201, body
        cls.ev = body["event"]
        for _ in range(240):
            _, b, _ = http("GET", f"/api/events/{cls.ev['id']}", cookie=cls.cookie)
            if b["event"]["state"] in ("preflight", "active"):
                break
            time.sleep(0.5)
        # Dense test data: move the event to the operator-only internal tier (no minimum reporting interval,
        # ADR 0034), as the JavaScript SDK tests do. The free tier allows one reading per device every 10 s.
        admin = login(os.environ.get("PLATFORM_ADMIN_EMAIL", "platform-admin@example.test"))
        status, body, _ = http("PUT", f"/api/admin/events/{cls.ev['id']}/tier", {"tier": "internal"}, admin)
        assert status == 200, body
        http("PUT", f"/api/events/{cls.ev['id']}/schema", {"fields": [{"name": "temp", "type": "number", "max": 60}, {"name": "lat", "type": "number"}, {"name": "lon", "type": "number"}], "mapping": {"latitude": "lat", "longitude": "lon"}}, cls.cookie)
        _, d, _ = http("POST", f"/api/events/{cls.ev['id']}/devices", {"deviceId": "py-1"}, cls.cookie)
        cls.token = d["device"]["token"]
        cls.base = f"{API}/api/v1/ingest/{slug}"  # path routing; on an event host the base is https://<slug>.<domain>
        cls.tmp = tempfile.mkdtemp()

    @classmethod
    def tearDownClass(cls):
        http("POST", f"/api/events/{cls.ev['id']}/destroy", {"confirmSlug": cls.ev["slug"]}, cls.cookie)

    def stored(self, device="py-1"):
        _, b, _ = http("GET", f"/api/events/{self.ev['id']}/telemetry?device={device}&limit=500", cookie=self.cookie)
        return {m["messageId"]: m for m in b["messages"]}

    def test_01_ping(self):
        self.assertEqual(ping(self.base, self.token)["device_id"], "py-1")
        with self.assertRaises(ConspectusAuthError):
            ping(self.base, "cxd_wrong")

    def test_02_batches_and_timestamp_preservation(self):
        c = Client(self.base, self.token, buffer_path=os.path.join(self.tmp, "a.db"), device_id="py-1")
        ts = "2026-12-02T00:00:00.000Z"
        ids = [c.record({"temp": 20 + i % 10}) for i in range(249)]
        measured_at = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(time.time() - 30)) + ".123Z"
        ids.append(c.record({"temp": 25}, timestamp=measured_at))
        r = c.flush()
        self.assertEqual((r.accepted, r.remaining, r.requests), (250, 0, 3))
        stored = self.stored()
        self.assertTrue(all(i in stored for i in ids))
        self.assertTrue(stored[ids[-1]]["measuredAt"].startswith(measured_at[:23]))
        del ts

    def test_03_offline_buffer_survives_restart_and_retries_with_backoff(self):
        path = os.path.join(self.tmp, "offline.db")
        delays = []
        offline = Client("http://api:3999/unreachable", self.token, buffer_path=path, device_id="py-1", sleep=delays.append, timeout=2)
        ids = [offline.record({"temp": 30 + i}) for i in range(5)]
        r = offline.flush(max_attempts=4)
        self.assertEqual(r.remaining, 5)
        self.assertEqual(len(delays), 3)
        self.assertTrue(delays[0] <= 1.0 and delays[2] >= 1.0)  # exponential with jitter: ~1, ~2, ~4 s
        offline.close()  # "power loss"
        back = Client(self.base, self.token, buffer_path=path, device_id="py-1")
        self.assertEqual(back.buffered(), 5)
        self.assertEqual(back.flush().accepted, 5)
        self.assertTrue(all(i in self.stored() for i in ids))

    def test_04_duplicates_and_dead_letters(self):
        c = Client(self.base, self.token, buffer_path=":memory:", device_id="py-1")
        mid = c.record({"temp": 1})
        c.flush()
        c.record({"temp": 1}, message_id=mid)       # resent after a lost acknowledgement
        c.record({"temp": 99})                      # above the schema maximum (60)
        r = c.flush()
        self.assertEqual((r.duplicates, r.rejected, r.remaining), (1, 1, 0))
        self.assertIn("above maximum", " ".join(c.dead_letters()[0]["errors"]))

    def test_05_enrollment(self):
        _, t, _ = http("POST", f"/api/events/{self.ev['id']}/enrollment-tokens", {"name": "py", "maxDevices": 1}, self.cookie)
        dev = enroll(self.base, t["secret"], "py-enrolled", name="Enrolled by SDK")
        self.assertTrue(dev["token"].startswith("cxd_"))
        self.assertEqual(ping(self.base, dev["token"])["device_id"], "py-enrolled")

    def test_06_rate_limit_retry_after(self):
        c = Client(self.base, self.token, buffer_path=":memory:", device_id="py-1", max_batch=500)
        for i in range(450):
            c.record({"temp": 10})
        started = time.time()
        r = c.flush(max_attempts=5)
        self.assertEqual((r.accepted, r.remaining), (450, 0))
        self.assertGreaterEqual(c.stats["retries"], 1)  # 429 with Retry-After, then accepted
        self.assertLess(time.time() - started, 30)

    def test_07_mqtt(self):
        _, d, _ = http("POST", f"/api/events/{self.ev['id']}/devices", {"deviceId": "py-mqtt"}, self.cookie)
        transport = MqttTransport(MQTT_HOST, 1883, self.ev["slug"], "py-mqtt", d["device"]["token"], tls=False)
        c = Client(self.base, d["device"]["token"], buffer_path=":memory:", device_id="py-mqtt", transport=transport)
        ids = [c.record({"temp": 22}) for _ in range(3)]
        self.assertEqual(c.flush().accepted, 3)
        c.close()
        self.assertTrue(all(i in self.stored("py-mqtt") for i in ids))


if __name__ == "__main__":
    unittest.main()
