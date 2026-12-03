# Raspberry Pi example

`conspectus_pi.py` records the CPU temperature every 10 s with the Python SDK (persistent SQLite buffer, background sending with backoff) and runs as a systemd service (`conspectus.service`). Map `cpu_temp` in your event schema, or change the fields. Status: uses the tested SDK; not run on a physical Pi by us.
