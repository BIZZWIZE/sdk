import hashlib, hmac, io, json, os, sys, unittest
import urllib.error
from unittest import mock
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))
import bizzwize
from bizzwize import BizzwizeError, Client, ScorecardFailed, verify_webhook

SECRET, BODY, T = "whsec_test", b'{"event":"scorecard.created"}', 1797180000


def header(t=T, body=BODY, secret=SECRET):
    return "t=%d,v1=%s" % (t, hmac.new(secret.encode(), b"%d." % t + body, hashlib.sha256).hexdigest())


class VerifyWebhook(unittest.TestCase):
    def test_valid(self):
        self.assertTrue(verify_webhook(SECRET, header(), BODY, now=T + 10))

    def test_tampered_body(self):
        self.assertFalse(verify_webhook(SECRET, header(), BODY + b" ", now=T))

    def test_wrong_secret(self):
        self.assertFalse(verify_webhook("other", header(), BODY, now=T))

    def test_too_old(self):
        self.assertFalse(verify_webhook(SECRET, header(), BODY, now=T + 301))

    def test_garbage_header(self):
        self.assertFalse(verify_webhook(SECRET, "nonsense", BODY, now=T))


class ClientSetup(unittest.TestCase):
    def test_needs_token(self):
        os.environ.pop("BIZZWIZE_API_TOKEN", None)
        with self.assertRaises(ValueError):
            Client()

    def test_report_url(self):
        self.assertEqual(Client.report_url("abc"), "https://us.bizzwize.cc/s/abc")


class FakeHTTP:
    """Stands in for urllib.request.urlopen: answers the queued (status, body) pairs in order and records requests."""

    def __init__(self, *answers):
        self.answers, self.requests = list(answers), []

    def __call__(self, req, timeout=None):
        body = json.loads(req.data) if req.data else None
        self.requests.append((req.get_method(), req.full_url, body))
        status, data = self.answers.pop(0)
        raw = json.dumps(data).encode()
        if status >= 400:
            raise urllib.error.HTTPError(req.full_url, status, "err", {}, io.BytesIO(raw))
        return mock.MagicMock(**{"__enter__.return_value.read.return_value": raw})


COMPS = [{"name": "Mitel", "domain": "mitel.com"}, {"name": "3CX", "domain": "3cx.com"}]
URL = "https://us.bizzwize.cc"


class Competitors(unittest.TestCase):
    def setUp(self):
        self.bw = Client(token="bzw_test")
        self.sleeps = []
        self.bw._sleep = self.sleeps.append

    def run_with(self, http, fn):
        with mock.patch.object(bizzwize.urllib.request, "urlopen", http):
            return fn()

    def test_create_sends_scorecard_and_competitors(self):
        http = FakeHTTP((202, {"id": "Xk2abc", "status": "pending"}))
        out = self.run_with(http, lambda: self.bw.create_scorecard("vodia.com", "cas", COMPS))
        self.assertEqual(out, {"id": "Xk2abc", "status": "pending"})
        self.assertEqual(http.requests, [("POST", URL + "/api/v1/scorecards",
                                          {"domain": "vodia.com", "scorecard": "cas", "competitors": COMPS})])

    def test_create_default_has_no_competitors(self):
        http = FakeHTTP((200, {"id": "a1b2c3", "score": 67}))
        self.run_with(http, lambda: self.bw.create_scorecard("example.com"))
        self.assertEqual(http.requests[0][2], {"domain": "example.com", "scorecard": "aio"})

    def test_wait_polls_every_10_s_until_done(self):
        http = FakeHTTP((202, {"id": "Xk2abc", "status": "pending"}), (200, {"id": "Xk2abc", "status": "pending"}),
                        (200, {"id": "Xk2abc", "status": "pending"}), (200, {"id": "Xk2abc", "score": 66}))
        out = self.run_with(http, lambda: self.bw.create_scorecard("vodia.com", "cas", COMPS, wait=True))
        self.assertEqual(out["score"], 66)
        self.assertEqual(self.sleeps, [10, 10])
        self.assertEqual([r[1] for r in http.requests[1:]], [URL + "/api/v1/scorecards/Xk2abc"] * 3)

    def test_wait_raises_when_failed(self):
        http = FakeHTTP((202, {"id": "Xk2abc", "status": "pending"}),
                        (200, {"id": "Xk2abc", "status": "failed", "error": "engine down"}))
        with self.assertRaises(ScorecardFailed) as cm:
            self.run_with(http, lambda: self.bw.create_scorecard("vodia.com", "cas", COMPS, wait=True))
        self.assertIn("engine down", str(cm.exception))
        self.assertEqual(cm.exception.run["status"], "failed")

    def test_wait_times_out_after_15_min(self):
        http = FakeHTTP(*[(200, {"id": "Xk2abc", "status": "pending"})] * 200)
        clock = [0.0]
        self.bw._sleep = lambda s: (self.sleeps.append(s), clock.__setitem__(0, clock[0] + s))
        with mock.patch.object(bizzwize.time, "monotonic", lambda: clock[0]):
            with self.assertRaises(TimeoutError):
                self.run_with(http, lambda: self.bw.wait_for_scorecard("Xk2abc"))
        self.assertEqual(len(self.sleeps), 90)  # 90 polls of 10 s = 15 min

    def test_wait_is_a_no_op_for_a_finished_scorecard(self):
        http = FakeHTTP((200, {"id": "a1b2c3", "score": 67}))
        out = self.run_with(http, lambda: self.bw.create_scorecard("example.com", wait=True))
        self.assertEqual(out["score"], 67)
        self.assertEqual(len(http.requests), 1)

    def test_422_without_competitors(self):
        http = FakeHTTP((422, {"error": "competitors required"}))
        with self.assertRaises(BizzwizeError) as cm:
            self.run_with(http, lambda: self.bw.create_scorecard("vodia.com", "cas"))
        self.assertEqual(cm.exception.status, 422)
        self.assertIn("competitors required", str(cm.exception))

    def test_get_competitors(self):
        http = FakeHTTP((200, {"domain": "vodia.com", "competitors": COMPS}))
        self.assertEqual(self.run_with(http, lambda: self.bw.get_competitors("vodia.com")), COMPS)
        self.assertEqual(http.requests, [("GET", URL + "/api/v1/workspace/competitors?domain=vodia.com", None)])

    def test_set_competitors(self):
        http = FakeHTTP((200, {"domain": "vodia.com", "competitors": COMPS[:1]}))
        self.assertEqual(self.run_with(http, lambda: self.bw.set_competitors("vodia.com", COMPS[:1])), COMPS[:1])
        self.assertEqual(http.requests, [("PUT", URL + "/api/v1/workspace/competitors?domain=vodia.com",
                                          {"competitors": COMPS[:1]})])


ACTION = {"key": "example.com:aio:llms_txt", "title": "Publish an llms.txt", "impact": 3, "rank": 1,
          "assignee": {"email": "ann@example.com", "name": "Ann"}, "status": "doing", "due": "2027-01-31",
          "note": "", "result": "", "history": [], "baseline": None, "outcome": None, "rescoring": False}
KEY_PATH = URL + "/api/v1/workspace/actions/example.com%3Aaio%3Allms_txt"


class Actions(unittest.TestCase):
    setUp, run_with = Competitors.setUp, Competitors.run_with

    def test_list_actions_without_filters(self):
        http = FakeHTTP((200, {"actions": [ACTION]}))
        self.assertEqual(self.run_with(http, self.bw.list_actions), [ACTION])
        self.assertEqual(http.requests, [("GET", URL + "/api/v1/workspace/actions", None)])

    def test_list_actions_sends_filters_and_drops_empty_ones(self):
        http = FakeHTTP((200, {"actions": []}))
        out = self.run_with(http, lambda: self.bw.list_actions(assignee="ann@example.com", status="doing",
                                                               scorecard=None, domain=""))
        self.assertEqual(out, [])
        self.assertEqual(http.requests[0][1],
                         URL + "/api/v1/workspace/actions?assignee=ann%40example.com&status=doing")

    def test_list_actions_rejects_unknown_filter(self):
        with self.assertRaises(TypeError):
            self.bw.list_actions(owner="ann")

    def test_update_action_encodes_key_and_sends_by(self):
        done = dict(ACTION, status="done", result="Published", rescoring=True)
        http = FakeHTTP((200, done))
        out = self.run_with(http, lambda: self.bw.update_action("example.com:aio:llms_txt", by="ops@example.com",
                                                                status="done", result="Published"))
        self.assertEqual(out, done)
        self.assertEqual(http.requests, [("PUT", KEY_PATH,
                                          {"status": "done", "result": "Published", "by": "ops@example.com"})])

    def test_update_action_passes_handover_note_and_force(self):
        http = FakeHTTP((200, ACTION))
        bo = {"email": "bo@example.com", "name": "Bo"}
        self.run_with(http, lambda: self.bw.update_action("example.com:aio:llms_txt", "ann@example.com", assignee=bo,
                                                          handover_note="Over to you", force=True))
        self.assertEqual(http.requests, [("PUT", KEY_PATH, {"assignee": bo, "handover_note": "Over to you",
                                                            "force": True, "by": "ann@example.com"})])

    def test_update_action_assignee_and_unassign(self):
        http = FakeHTTP((200, ACTION), (200, dict(ACTION, assignee=None)))
        ann = {"email": "ann@example.com", "name": "Ann"}
        self.run_with(http, lambda: self.bw.update_action("example.com:aio:llms_txt", "ops@example.com",
                                                          assignee=ann, due="2027-01-31"))
        self.run_with(http, lambda: self.bw.update_action("example.com:aio:llms_txt", "ops@example.com",
                                                          assignee=None))
        self.assertEqual(http.requests[0][2], {"assignee": ann, "due": "2027-01-31", "by": "ops@example.com"})
        self.assertEqual(http.requests[1][2], {"assignee": None, "by": "ops@example.com"})

    def test_update_action_needs_by(self):
        with self.assertRaises(ValueError):
            self.bw.update_action("example.com:aio:llms_txt", by="", status="done")

    def test_update_action_unknown_key_is_404(self):
        http = FakeHTTP((404, {"error": "no such action"}))
        with self.assertRaises(BizzwizeError) as cm:
            self.run_with(http, lambda: self.bw.update_action("example.com:aio:nope", by="ops@example.com",
                                                              status="doing"))
        self.assertEqual(cm.exception.status, 404)


if __name__ == "__main__":
    unittest.main()
