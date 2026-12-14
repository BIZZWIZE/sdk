import hashlib, hmac, os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))
from bizzwize import Client, verify_webhook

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


if __name__ == "__main__":
    unittest.main()
