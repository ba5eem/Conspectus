"""Conspectus device SDK for Python (standard library only; MQTT needs paho-mqtt).

Reliability model, matching the platform's acknowledgement semantics:

* ``record()`` stamps each measurement with its own timestamp and a unique ``message_id`` at the
  moment it is taken, and stores it in a persistent SQLite buffer before anything is sent.
* ``flush()`` sends buffered messages in batches. A message leaves the buffer only when the platform
  acknowledges it as ``accepted`` or ``duplicate`` (both mean "durably stored"). Rejected messages
  move to a dead-letter table with the validation errors, so one bad message never blocks the rest.
* Network errors, 429 and 5xx keep the data and back off exponentially with jitter (honouring
  ``Retry-After``). Retries reuse the same ``message_id``, so nothing is stored twice.
* 401/403/404 raise :class:`ConspectusAuthError` (the data stays buffered for when it is fixed).

The platform cannot recover measurements a device never recorded; the buffer protects only what was
recorded. Bound the buffer with ``max_buffered`` (oldest dropped first, counted in ``stats``).
"""
from __future__ import annotations

import json
import random
import sqlite3
import threading
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Iterable

__all__ = ["Client", "ConspectusError", "ConspectusAuthError", "FlushResult", "enroll", "ping"]

USER_AGENT = "conspectus-sdk-python/0.1"


class ConspectusError(Exception):
    """A request failed in a way that retrying won't fix without a change (see ``.status``)."""

    def __init__(self, message: str, status: int | None = None, body: Any = None):
        super().__init__(message)
        self.status = status
        self.body = body


class ConspectusAuthError(ConspectusError):
    """Missing, invalid or revoked token, wrong network (403) or unknown event (404)."""


@dataclass
class FlushResult:
    accepted: int = 0
    duplicates: int = 0
    rejected: int = 0
    remaining: int = 0
    requests: int = 0
    errors: list[str] = field(default_factory=list)
    #: True when the flush ended because ``deadline_s`` passed (data may remain buffered).
    deadline_reached: bool = False


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _request(method: str, url: str, token: str | None, body: Any = None, timeout: float = 15.0) -> tuple[int, Any, dict]:
    data = None if body is None else json.dumps(body, separators=(",", ":")).encode()
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("User-Agent", USER_AGENT)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None), dict(resp.headers)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            parsed = json.loads(raw) if raw else None
        except ValueError:
            parsed = raw.decode(errors="replace")
        return e.code, parsed, dict(e.headers or {})


def endpoint(base_url: str, name: str) -> str:
    """URL of a device endpoint. Accepts the event host (``https://<slug>.<domain>``) or the path form
    (``https://<domain>/api/v1/ingest/<slug>``)."""
    base = base_url.rstrip("/")
    return f"{base}/{name}" if "/api/v1/ingest/" in base else f"{base}/api/v1/{name}"


def ping(base_url: str, token: str, timeout: float = 10.0) -> dict:
    """Connectivity test: authenticates the device token, stores nothing."""
    status, body, _ = _request("GET", endpoint(base_url, "ping"), token, timeout=timeout)
    if status == 200:
        return body
    raise (ConspectusAuthError if status in (401, 403, 404) else ConspectusError)(f"ping failed: HTTP {status}", status, body)


def enroll(base_url: str, enrollment_token: str, device_id: str, name: str = "", **extra: Any) -> dict:
    """Self-registration with an enrollment token or QR provisioning code. Returns ``{device_id, token, ...}``.

    Store the returned token securely: it is shown only once.
    """
    status, body, _ = _request("POST", endpoint(base_url, "enroll"), enrollment_token, {"deviceId": device_id, "name": name, **extra})
    if status == 201:
        return body
    raise (ConspectusAuthError if status in (401, 403, 404) else ConspectusError)(f"enrollment failed: HTTP {status} {body}", status, body)


class Client:
    """Buffered, retrying telemetry client for one device.

    :param base_url: the event host, e.g. ``https://coastal.conspectus.example``, or the path form
        ``https://conspectus.example/api/v1/ingest/coastal``.
    :param token: the device token.
    :param buffer_path: SQLite file for the persistent buffer (``":memory:"`` keeps it in RAM only).
    """

    def __init__(self, base_url: str, token: str, buffer_path: str = "conspectus-buffer.db", device_id: str | None = None,
                 max_batch: int = 100, max_buffered: int = 100_000, timeout: float = 15.0,
                 backoff_initial: float = 1.0, backoff_max: float = 60.0, transport: "Transport | None" = None,
                 sleep: Callable[[float], None] = time.sleep):
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.device_id = device_id
        self.max_batch = max(1, min(max_batch, 500))
        self._batch = self.max_batch
        self.max_buffered = max_buffered
        self.timeout = timeout
        self.backoff_initial = backoff_initial
        self.backoff_max = backoff_max
        self._sleep = sleep
        self._lock = threading.RLock()
        self._db = sqlite3.connect(buffer_path, check_same_thread=False, isolation_level=None)
        self._db.execute("PRAGMA journal_mode=WAL") if buffer_path != ":memory:" else None
        self._db.execute("CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT UNIQUE NOT NULL, body TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)")
        self._db.execute("CREATE TABLE IF NOT EXISTS dead_letter (message_id TEXT PRIMARY KEY, body TEXT NOT NULL, errors TEXT NOT NULL, at TEXT NOT NULL)")
        self.stats = {"recorded": 0, "accepted": 0, "duplicates": 0, "rejected": 0, "dropped": 0, "retries": 0}
        self._transport = transport or HttpTransport(self)
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # ---- recording ----
    def record(self, values: dict[str, Any], timestamp: str | datetime | None = None, message_id: str | None = None) -> str:
        """Buffers one measurement durably. The timestamp is the measurement time (now by default)."""
        if isinstance(timestamp, datetime):
            ts = (timestamp if timestamp.tzinfo else timestamp.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        else:
            ts = timestamp or _now_iso()
        mid = message_id or f"{self.device_id or 'dev'}-{uuid.uuid4().hex}"
        msg = {"message_id": mid, "timestamp": ts, **values}
        if self.device_id:
            msg["device_id"] = self.device_id
        with self._lock:
            self._db.execute("INSERT OR IGNORE INTO outbox (message_id, body) VALUES (?, ?)", (mid, json.dumps(msg, separators=(",", ":"))))
            over = self.buffered() - self.max_buffered
            if over > 0:  # bounded buffer: drop the oldest, and say so
                self._db.execute("DELETE FROM outbox WHERE seq IN (SELECT seq FROM outbox ORDER BY seq LIMIT ?)", (over,))
                self.stats["dropped"] += over
        self.stats["recorded"] += 1
        return mid

    def buffered(self) -> int:
        with self._lock:
            return self._db.execute("SELECT count(*) FROM outbox").fetchone()[0]

    def dead_letters(self) -> list[dict]:
        with self._lock:
            return [{"message_id": m, "message": json.loads(b), "errors": json.loads(e), "at": a} for m, b, e, a in self._db.execute("SELECT message_id, body, errors, at FROM dead_letter ORDER BY at")]

    # ---- sending ----
    def flush(self, max_attempts: int = 8, deadline_s: float | None = None) -> FlushResult:
        """Sends everything buffered. Retries transient failures with exponential backoff and jitter.

        Returns when the buffer is empty, after ``max_attempts`` consecutive failed attempts, or at
        ``deadline_s`` (checked before every request after the first, and before every wait). A response that acknowledges
        none of the messages sent (empty, unknown IDs or unknown statuses) counts as a failed attempt and
        backs off like a transient error, so a misbehaving server or adapter cannot cause a hot resend
        loop. Unsent messages stay buffered. Raises :class:`ConspectusAuthError` for credential/event problems.
        """
        res = FlushResult()
        failures = 0
        deadline = time.monotonic() + deadline_s if deadline_s else None

        def past_deadline() -> bool:
            if deadline is not None and time.monotonic() >= deadline:
                res.deadline_reached = True
                return True
            return False

        def back_off(retry_after: float | None) -> bool:
            """Counts a failed attempt and waits; False means stop (attempts or deadline exhausted)."""
            nonlocal failures
            failures += 1
            self.stats["retries"] += 1
            if failures >= max_attempts or past_deadline():
                return False
            delay = retry_after if retry_after is not None else min(self.backoff_max, self.backoff_initial * (2 ** (failures - 1))) * (0.5 + random.random() / 2)
            if deadline is not None:
                delay = min(delay, max(0.0, deadline - time.monotonic()))
            self._sleep(delay)
            return not past_deadline()

        while True:
            if res.requests and past_deadline():  # the first request is always made; the deadline bounds retrying
                break
            with self._lock:
                rows = self._db.execute("SELECT message_id, body FROM outbox ORDER BY seq LIMIT ?", (self._batch,)).fetchall()
            if not rows:
                break
            batch = [json.loads(b) for _, b in rows]
            res.requests += 1
            try:
                outcome = self._transport.send(batch)
            except _Transient as t:
                res.errors.append(str(t))
                if t.limit:  # a batch bigger than the allowance would never fit: send smaller ones
                    self._batch = max(1, min(self._batch, t.limit // 2))
                if not back_off(t.retry_after):
                    break
                continue
            if self._apply(outcome, {m["message_id"] for m in batch}, res) == 0:
                res.errors.append("no progress: the response acknowledged none of the messages sent")
                if not back_off(None):
                    break
                continue
            failures = 0
        res.remaining = self.buffered()
        return res

    def _apply(self, results: Iterable[dict] | None, sent: set[str], res: FlushResult) -> int:
        """Applies acknowledgements for messages in ``sent``; returns how many left the outbox.

        Results for IDs that were not sent, repeated results for one ID and unknown statuses are ignored.
        """
        handled: set[str] = set()
        with self._lock:
            for r in results or []:
                if not isinstance(r, dict):
                    continue
                mid = r.get("message_id")
                if mid is None or mid not in sent or mid in handled:
                    continue
                status = r.get("status")
                if status in ("accepted", "duplicate"):
                    handled.add(mid)
                    self._db.execute("DELETE FROM outbox WHERE message_id = ?", (mid,))
                    key = "accepted" if status == "accepted" else "duplicates"
                    setattr(res, key, getattr(res, key) + 1)
                    self.stats[key] += 1
                elif status == "rejected":
                    handled.add(mid)
                    row = self._db.execute("SELECT body FROM outbox WHERE message_id = ?", (mid,)).fetchone()
                    if row:
                        self._db.execute("INSERT OR REPLACE INTO dead_letter (message_id, body, errors, at) VALUES (?, ?, ?, ?)", (mid, row[0], json.dumps(r.get("errors", [])), _now_iso()))
                        self._db.execute("DELETE FROM outbox WHERE message_id = ?", (mid,))
                    res.rejected += 1
                    self.stats["rejected"] += 1
        return len(handled)

    # ---- background sending ----
    def start(self, interval_s: float = 5.0) -> None:
        """Flushes in a background thread every ``interval_s`` seconds (and keeps buffering offline)."""
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()

        def loop() -> None:
            while not self._stop.is_set():
                try:
                    self.flush(max_attempts=3)
                except ConspectusAuthError:
                    pass  # keep buffering; the owner sees the refusal in the dashboard diagnostics
                self._stop.wait(interval_s)

        self._thread = threading.Thread(target=loop, name="conspectus-flush", daemon=True)
        self._thread.start()

    def stop(self, flush: bool = True) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=self.timeout + 5)
        if flush:
            try:
                self.flush(max_attempts=2)
            except ConspectusError:
                pass

    def close(self) -> None:
        self.stop(flush=False)
        self._transport.close()
        self._db.close()


class _Transient(Exception):
    def __init__(self, message: str, retry_after: float | None = None, limit: int | None = None):
        super().__init__(message)
        self.retry_after = retry_after
        self.limit = limit  # server's per-window allowance (429): batches must not exceed it


class Transport:
    def send(self, batch: list[dict]) -> list[dict]:  # pragma: no cover - interface
        raise NotImplementedError

    def close(self) -> None:
        pass


class HttpTransport(Transport):
    """HTTPS REST (POST /api/v1/telemetry). A 200 means every "accepted" message is committed."""

    def __init__(self, client: Client):
        self.c = client

    def send(self, batch: list[dict]) -> list[dict]:
        try:
            status, body, headers = _request("POST", endpoint(self.c.base_url, "telemetry"), self.c.token, {"messages": batch}, self.c.timeout)
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            raise _Transient(f"network: {e}") from e
        if status == 200:
            return body["results"]
        retry_after = headers.get("Retry-After") or headers.get("retry-after")
        if status in (429, 502, 503, 504) or status >= 500:
            limit = body.get("limitPer10s") if status == 429 and isinstance(body, dict) else None
            raise _Transient(f"HTTP {status}", float(retry_after) if retry_after else None, limit)
        if status == 409:  # event not accepting data yet/any more: keep it, try later
            raise _Transient(f"event not accepting data: {body}", 30.0)
        if status in (401, 403, 404):
            raise ConspectusAuthError(f"HTTP {status}: {body}", status, body)
        raise ConspectusError(f"HTTP {status}: {body}", status, body)


class MqttTransport(Transport):
    """MQTT over TLS with QoS 1 (requires ``paho-mqtt``). Per-message results come on the ack topic.

    The broker sends PUBACK only after the batch is committed; results on
    ``conspectus/v1/<event>/devices/<device_id>/ack`` tell which messages were accepted.
    """

    def __init__(self, host: str, port: int, event_slug: str, device_id: str, token: str, ca_file: str | None = None,
                 tls: bool = True, timeout: float = 15.0):
        import paho.mqtt.client as mqtt  # optional dependency

        self.timeout = timeout
        self.topic = f"conspectus/v1/{event_slug}/devices/{device_id}/telemetry"
        self.ack_topic = f"conspectus/v1/{event_slug}/devices/{device_id}/ack"
        self._acks: list[dict] = []
        self._cv = threading.Condition()
        self._mqtt = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=device_id, clean_session=True)
        self._mqtt.username_pw_set(event_slug, token)
        if tls:
            self._mqtt.tls_set(ca_certs=ca_file)
        self._mqtt.on_message = self._on_message
        self._mqtt.reconnect_delay_set(min_delay=1, max_delay=60)  # automatic reconnection with backoff
        self._mqtt.connect(host, port, keepalive=30)
        self._mqtt.subscribe(self.ack_topic, qos=1)
        self._mqtt.loop_start()

    def _on_message(self, _client, _userdata, msg) -> None:
        with self._cv:
            self._acks.append(json.loads(msg.payload))
            self._cv.notify_all()

    def send(self, batch: list[dict]) -> list[dict]:
        with self._cv:
            self._acks.clear()
        info = self._mqtt.publish(self.topic, json.dumps({"messages": batch}), qos=1)
        try:
            info.wait_for_publish(timeout=self.timeout)
        except (RuntimeError, ValueError) as e:
            raise _Transient(f"mqtt publish: {e}") from e
        if not info.is_published():
            raise _Transient("mqtt: no PUBACK (not committed); will resend")
        with self._cv:
            self._cv.wait_for(lambda: self._acks, timeout=self.timeout)
            if not self._acks:
                raise _Transient("mqtt: no results on the ack topic")
            ack = self._acks.pop(0)
        if "error" in ack:
            raise _Transient(f"mqtt: {ack['error']}", ack.get("retry_after_s"))
        return ack["results"]

    def close(self) -> None:
        self._mqtt.loop_stop()
        self._mqtt.disconnect()
