"""BIZZWIZE SDK for Python: REST client and webhook verification (standard library only)."""
import hashlib
import hmac
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

__all__ = ["Client", "BizzwizeError", "ScorecardFailed", "verify_webhook"]
__version__ = "0.4.0"

BASE_URL = "https://us.bizzwize.cc"


class BizzwizeError(Exception):
    """An API error: .status is the HTTP status, the message is BIZZWIZE's error text."""

    def __init__(self, status, message):
        super().__init__("%s: %s" % (status, message))
        self.status = status


class ScorecardFailed(BizzwizeError):
    """A background run (Competitor Authority) ended with status failed; .run is the run as BIZZWIZE reports it."""

    def __init__(self, run):
        BizzwizeError.__init__(self, "failed", run.get("error") or "the scorecard run failed")
        self.run = run


class Client:
    """REST client for one workspace. Creating a scorecard takes 20-120 s; Competitor Authority runs in the
    background for several minutes."""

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

    def create_scorecard(self, domain, scorecard="aio", competitors=None, wait=False,
                         poll_interval=10, wait_timeout=900):
        """Create a scorecard. `cas` (Competitor Authority) needs competitors=[{"name", "domain"}, ...]
        (at most 12; without them the ones kept for the domain are used) and answers {"id", "status": "pending"}
        at once; with wait=True this polls until the scorecard is ready (see wait_for_scorecard)."""
        body = {"domain": domain, "scorecard": scorecard}
        if competitors is not None:
            body["competitors"] = list(competitors)
        card = self._call("POST", "/api/v1/scorecards", body)
        if wait and isinstance(card, dict) and card.get("status") in ("pending", "failed"):
            return self.wait_for_scorecard(card["id"], poll_interval, wait_timeout)
        return card

    def wait_for_scorecard(self, scorecard_id, poll_interval=10, wait_timeout=900):
        """Poll GET /api/v1/scorecards/{id} every poll_interval s until it is no longer pending (default: every
        10 s for up to 15 min). Returns the scorecard; raises ScorecardFailed when the run failed and TimeoutError
        when it is still pending after wait_timeout s."""
        deadline = time.monotonic() + wait_timeout
        while True:
            card = self.get_scorecard(scorecard_id)
            status = card.get("status") if isinstance(card, dict) else None
            if status == "failed":
                raise ScorecardFailed(card)
            if status != "pending":
                return card
            if time.monotonic() + poll_interval > deadline:
                raise TimeoutError("scorecard %s still pending after %d s" % (scorecard_id, wait_timeout))
            self._sleep(poll_interval)

    _sleep = staticmethod(time.sleep)

    def get_competitors(self, domain):
        """The competitors Competitor Authority compares the domain against: [{"name", "domain"}, ...]."""
        q = urllib.parse.urlencode({"domain": domain})
        return self._call("GET", "/api/v1/workspace/competitors?" + q).get("competitors") or []

    def set_competitors(self, domain, competitors):
        """Replace the domain's competitors (at most 12 {"name", "domain"}); an empty list removes them.
        Returns the list as BIZZWIZE keeps it (domains normalised)."""
        q = urllib.parse.urlencode({"domain": domain})
        return self._call("PUT", "/api/v1/workspace/competitors?" + q,
                          {"competitors": list(competitors)}).get("competitors") or []

    ACTION_FILTERS = ("assignee", "status", "scorecard", "domain")

    def list_actions(self, **filters):
        """Every action of the newest scorecards, with assignee {email, name}, status, due, note, result, history,
        baseline, outcome, assigned_by, assigned_at, brief (expected work, the leader's content, a proposal) and check.
        Filters: assignee (email or name), status (open|doing|checking|done|dropped), scorecard, domain."""
        unknown = set(filters) - set(self.ACTION_FILTERS)
        if unknown:
            raise TypeError("unknown filter(s): " + ", ".join(sorted(unknown)))
        q = urllib.parse.urlencode({k: v for k, v in filters.items() if v not in (None, "")})
        return self._call("GET", "/api/v1/workspace/actions" + ("?" + q if q else "")).get("actions") or []

    def update_action(self, key, by, **fields):
        """Change an action (key '{domain}:{scorecard}:{leaf_id}'): assignee={"email", "name"} or None,
        status=open|doing|done|dropped, due='YYYY-MM-DD', note=, result=, handover_note=, force=. `by` is the email
        of the person acting, kept in the history. Done needs an https:// link in result: the action is `checking`
        while BIZZWIZE checks the linked work, then done (and rescored) or back to doing with the reason in
        `check`. force=True skips the check. handover_note goes with an assignee change into the history only.
        Returns the action's state as BIZZWIZE keeps it."""
        if not by:
            raise ValueError("by (the acting person's email) is required")
        body = dict(fields, by=by)
        return self._call("PUT", "/api/v1/workspace/actions/" + urllib.parse.quote(key, safe=""), body)

    def list_scorecards(self):
        return self._call("GET", "/api/v1/workspace/scorecards")["scorecards"]

    def get_scorecard(self, scorecard_id):
        return self._call("GET", "/api/v1/scorecards/" + urllib.parse.quote(scorecard_id, safe=""))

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
