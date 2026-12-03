#!/usr/bin/env python3
"""Raspberry Pi: CPU temperature (and optional gpsd position) to Conspectus with the Python SDK.

STATUS: uses the integration-tested Python SDK; this script has NOT been run on a physical Raspberry
Pi by the Conspectus team. Install: `pip install ./sdk/python` (add `[mqtt]` for MQTT).
Configuration via environment (see conspectus.service): CONSPECTUS_URL, CONSPECTUS_TOKEN, DEVICE_ID.
"""
import os
import signal
import time

from conspectus import Client, ConspectusAuthError

URL = os.environ["CONSPECTUS_URL"]          # https://<event>.conspectus.example
TOKEN = os.environ["CONSPECTUS_TOKEN"]      # cxd_...
DEVICE_ID = os.environ.get("DEVICE_ID", "pi-001")
INTERVAL = float(os.environ.get("INTERVAL_S", "10"))
BUFFER = os.environ.get("BUFFER_PATH", "/var/lib/conspectus/buffer.db")  # survives reboots


def cpu_temp_c() -> float:
    with open("/sys/class/thermal/thermal_zone0/temp") as f:
        return int(f.read().strip()) / 1000.0


def main() -> None:
    os.makedirs(os.path.dirname(BUFFER), exist_ok=True)
    client = Client(URL, TOKEN, device_id=DEVICE_ID, buffer_path=BUFFER)
    client.start(interval_s=INTERVAL)        # background flushing with backoff; buffers while offline
    running = True
    signal.signal(signal.SIGTERM, lambda *_: globals().__setitem__("running", False))
    try:
        while running:
            client.record({"cpu_temp": round(cpu_temp_c(), 2)})
            time.sleep(INTERVAL)
    except KeyboardInterrupt:
        pass
    finally:
        try:
            client.stop(flush=True)
        except ConspectusAuthError as e:
            print("token or event problem:", e)


if __name__ == "__main__":
    main()
