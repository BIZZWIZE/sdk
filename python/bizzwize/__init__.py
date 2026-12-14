"""BIZZWIZE SDK for Python: REST client and webhook verification (standard library only)."""
import hashlib
import hmac
import json
import os
import time
import urllib.error
import urllib.request

__all__ = ["Client", "BizzwizeError", "verify_webhook"]
__version__ = "0.1.0"

BASE_URL = "https://us.bizzwize.cc"


class BizzwizeError(Exception):
    """An API error: .status is the HTTP status, the message is BIZZWIZE's error text."""

    def __init__(self, status, message):
        super().__init__("%s: %s" % (status, message))
        self.status = status


class Client:
    """REST client for one workspace. Creating a scorecard takes 20-120 s."""

    def __init__(self, token=None, base_url=BASE_URL, timeout=180):
        self.token = token or os.environ.get("BIZZWIZE_API_TOKEN", "")
        if not self.token:
            raise ValueError("no API token: pass token= or set BIZZWIZE_API_TOKEN")
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def _call(self, method, path, body=None):
        req = urllib.request.Request(
            self.base_url + path, method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Authorization": "Bearer " + self.token, "Content-Type": "application/json",
                     "User-Agent": "bizzwize-sdk-python/" + __version__})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                raw = r.read()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read()).get("error", e.reason)
            except Exception:
                msg = e.reason
            raise BizzwizeError(e.code, msg) from None

    def create_scorecard(self, domain, topic="aio"):
        return self._call("POST", "/api/v1/scorecards", {"domain": domain, "topic": topic})

    def list_scorecards(self):
        return self._call("GET", "/api/v1/workspace/scorecards")["scorecards"]

    def get_scorecard(self, scorecard_id):
        return self._call("GET", "/api/v1/scorecards/" + scorecard_id)

    def delete_scorecard(self, scorecard_id):
        return self._call("DELETE", "/api/v1/workspace/scorecards/" + scorecard_id)

    @staticmethod
    def report_url(scorecard_id, base_url=BASE_URL):
        return "%s/s/%s" % (base_url.rstrip("/"), scorecard_id)


def verify_webhook(secret, header, body, tolerance=300, now=None):
    """True when the X-Bizzwize-Signature header matches the raw body and is fresh.

    header looks like 't=1797180000,v1=<hex HMAC-SHA256>'; the MAC covers '<t>.' + body."""
    try:
        parts = dict(p.split("=", 1) for p in header.split(","))
        t, sig = int(parts["t"]), parts["v1"]
    except (ValueError, KeyError, AttributeError):
        return False
    if abs((time.time() if now is None else now) - t) > tolerance:
        return False
    if isinstance(body, str):
        body = body.encode()
    mac = hmac.new(secret.encode(), b"%d." % t + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(mac, sig)
