"""Offline tests for flush progress and deadlines (#72). No network: a synthetic transport."""
import time
import unittest

from conspectus.client import Client, _Transient


class ScriptedTransport:
    """Returns (or raises) the scripted responses in order; then acknowledges everything."""

    def __init__(self, script):
        self.script = list(script)
        self.calls = 0

    def send(self, batch):
        self.calls += 1
        if self.script:
            step = self.script.pop(0)
            if isinstance(step, Exception):
                raise step
            return step(batch) if callable(step) else step
        return [{"message_id": m["message_id"], "status": "accepted"} for m in batch]

    def close(self):
        pass


def client(script, **kw):
    sleeps = []
    t = ScriptedTransport(script)
    c = Client("http://offline.invalid", "t", buffer_path=":memory:", device_id="d1", transport=t, sleep=sleeps.append, backoff_initial=0.01, backoff_max=0.05, **kw)
    return c, t, sleeps


class FlushProgressTest(unittest.TestCase):
    def test_empty_acks_count_as_failed_attempts_and_back_off(self):
        c, t, sleeps = client([[], [], [], []])
        c.record({"v": 1})
        r = c.flush(max_attempts=1)
        self.assertEqual(t.calls, 1)  # was 5 immediate requests before the fix
        self.assertEqual(r.remaining, 1)
        self.assertTrue(any("no progress" in e for e in r.errors))
        r = c.flush(max_attempts=10)
        self.assertEqual(r.remaining, 0)
        self.assertEqual(len(sleeps), 3)  # three empty responses each backed off

    def test_unmatched_and_unknown_status_acks_make_no_progress(self):
        unmatched = [{"message_id": "someone-else", "status": "accepted"}]
        weird = lambda b: [{"message_id": m["message_id"], "status": "queued"} for m in b]
        c, t, _ = client([unmatched, weird, None])
        c.record({"v": 1})
        r = c.flush(max_attempts=3)
        self.assertEqual((t.calls, r.accepted, r.remaining), (3, 0, 1))
        self.assertEqual(c.stats["accepted"], 0)

    def test_duplicate_acks_for_one_id_count_once(self):
        dup = lambda b: [{"message_id": b[0]["message_id"], "status": "accepted"}] * 3
        c, t, _ = client([dup])
        c.record({"v": 1})
        c.record({"v": 2})
        r = c.flush()
        self.assertEqual(r.accepted, 2)
        self.assertEqual(c.stats["accepted"], 2)
        self.assertEqual(t.calls, 2)

    def test_partial_acks_keep_the_rest_and_progress(self):
        partial = lambda b: [{"message_id": b[0]["message_id"], "status": "accepted"}]
        c, t, sleeps = client([partial])
        for i in range(3):
            c.record({"v": i})
        r = c.flush()
        self.assertEqual((r.accepted, r.remaining, t.calls, len(sleeps)), (3, 0, 2, 0))

    def test_deadline_stops_repeated_delays(self):
        c, t, _ = client([_Transient("HTTP 503")] * 50)
        c._sleep = lambda s: time.sleep(min(s, 0.02))
        c.record({"v": 1})
        start = time.monotonic()
        r = c.flush(max_attempts=1000, deadline_s=0.1)
        self.assertLess(time.monotonic() - start, 1.0)
        self.assertTrue(r.deadline_reached)
        self.assertEqual(r.remaining, 1)
        self.assertLess(t.calls, 50)

    def test_deadline_with_no_progress_responses(self):
        c, t, _ = client([[]] * 50)
        c._sleep = lambda s: time.sleep(min(s, 0.02))
        c.record({"v": 1})
        r = c.flush(max_attempts=1000, deadline_s=0.1)
        self.assertTrue(r.deadline_reached)
        self.assertLess(t.calls, 50)

    def test_tiny_deadline_makes_one_request(self):
        c, t, _ = client([[], [], [], []])
        c.record({"v": 1})
        r = c.flush(max_attempts=1, deadline_s=0.000001)
        self.assertEqual(t.calls, 1)
        self.assertEqual(r.remaining, 1)

    def test_outbox_retained_after_exhaustion(self):
        c, t, _ = client([_Transient("network")] * 3)
        ids = [c.record({"v": i}) for i in range(2)]
        r = c.flush(max_attempts=3)
        self.assertEqual(r.remaining, 2)
        r = c.flush()
        self.assertEqual(r.accepted, 2)
        self.assertEqual(len(ids), 2)


if __name__ == "__main__":
    unittest.main()
