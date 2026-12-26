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
__version__ = "0.5.0"

BASE_URL = "https://us.bizzwize.cc"


def _query(**params):
    """'?k=v&...' of the given values without the empty ones, '' when none is left. Encoded with %20, not '+':
    the server decodes the query with unquote, so a '+' would stay a '+' (e.g. in a competitor's or assignee's name)."""
    params = {k: ("true" if v else "false") if isinstance(v, bool) else v
              for k, v in params.items() if v not in (None, "")}
    q = urllib.parse.urlencode(params, safe="", quote_via=urllib.parse.quote)
    return "?" + q if q else ""


def _need_by(by):
    if not by:
        raise ValueError("by (the acting person's email) is required")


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

    def get_competitors(self, domain=None):
        """The competitors Competitor Authority compares the domain against: [{"name", "domain"}, ...]. Without a
        domain: every domain's competitors, {"example.com": [{"name", "domain"}, ...], ...}."""
        r = self._call("GET", "/api/v1/workspace/competitors" + _query(domain=domain)).get("competitors")
        return r or ([] if domain else {})

    def set_competitors(self, domain, competitors):
        """Replace the domain's competitors (at most 12 {"name", "domain"}); an empty list removes them.
        Returns the list as BIZZWIZE keeps it (domains normalised)."""
        q = urllib.parse.urlencode({"domain": domain})
        return self._call("PUT", "/api/v1/workspace/competitors?" + q,
                          {"competitors": list(competitors)}).get("competitors") or []

    QUESTION_FILTERS = ("status", "pillar", "branded", "coverage", "competitor")

    def list_cas_questions(self, domain=None, **filters):
        """The Competitor Authority question catalogue of a scored domain (left out: the workspace's only one):
        {domain, category, question_set, pillars, statuses, coverages, counts, proposing, adding_competitors,
        checking_coverage, questions: [{id, text, pillar, domain, branded, status, source, note, updated_by,
        updated_at, history, coverage, competitors, stability}]}; counts covers the whole catalogue.
        Filters: status (proposed|keep|rephrase|drop), pillar, branded (True|False),
        coverage (covered|partial|missing|unchecked), competitor (a competitor's name, or "any")."""
        unknown = set(filters) - set(self.QUESTION_FILTERS)
        if unknown:
            raise TypeError("unknown filter(s): " + ", ".join(sorted(unknown)))
        return self._call("GET", "/api/v1/workspace/cas/questions" + _query(domain=domain, **filters))

    def update_cas_question(self, question_id, by, **fields):
        """Review a question: text=, pillar=, domain= (its authority domain), status=proposed|keep|rephrase|drop,
        branded=, note=. There is no delete: status="drop". Returns the question with its scored_domain."""
        _need_by(by)
        return self._call("PUT", "/api/v1/workspace/cas/questions/" + urllib.parse.quote(question_id, safe=""),
                          dict(fields, by=by))

    def add_cas_question(self, text, by, scored_domain=None, **fields):
        """Add a question to the catalogue of scored_domain (left out: the only one); fields: domain= (its
        authority domain, default "General"), pillar=, branded=, status= (default keep), note=. Returns the
        question (source "owner"); 422 for a duplicate."""
        _need_by(by)
        return self._call("POST", "/api/v1/workspace/cas/questions" + _query(domain=scored_domain),
                          dict(fields, text=text, by=by))

    def propose_cas_questions(self, by, domain=None, docs_sitemap=None):
        """Draft about 130-150 proposed questions in the background (counts as 5 of the 30 a day). Returns at once
        {id, status: running, by, started_at, docs_sitemap}; progress in list_cas_questions()["proposing"]."""
        _need_by(by)
        body = {"by": by}
        if docs_sitemap:
            body["docs_sitemap"] = docs_sitemap
        return self._call("POST", "/api/v1/workspace/cas/questions/propose" + _query(domain=domain), body)

    def add_competitor_questions(self, by, domain=None):
        """Add the questions the stored competitors' pages answer, as proposed, in the background (counts as 5).
        Returns {id, status: running, by, started_at, competitors}; progress in "adding_competitors"."""
        _need_by(by)
        return self._call("POST", "/api/v1/workspace/cas/questions/competitors" + _query(domain=domain), {"by": by})

    def check_cas_coverage(self, by, domain=None, status=None):
        """Check in the background whether the company's content channels answer each question (all but drop, or
        only those of status), then bring the content actions in line (counts as 10). Returns {id, status: running,
        by, started_at, scope}; progress in "checking_coverage", results in each question's coverage."""
        _need_by(by)
        body = {"by": by}
        if status:
            body["status"] = status
        return self._call("POST", "/api/v1/workspace/cas/questions/coverage" + _query(domain=domain), body)

    def dry_run_cas_coverage(self, ids, by, domain=None):
        """The coverage judgements and candidates of at most 20 questions at once, nothing stored and no actions
        touched (counts as 1). Returns {"dry_run": True, ...}."""
        _need_by(by)
        if isinstance(ids, str) or not ids:
            raise TypeError("ids: the question ids to check")
        return self._call("POST", "/api/v1/workspace/cas/questions/coverage" + _query(domain=domain),
                          {"ids": list(ids), "dry_run": True, "by": by})

    def get_content_channels(self, domain=None):
        """Where the company publishes: {domain, channels: [{id, name, kind, url}], default (True while none are
        stored), kinds: [docs, website, blog, video, community, social]}."""
        return self._call("GET", "/api/v1/workspace/content-channels" + _query(domain=domain))

    def set_content_channels(self, domain, channels):
        """Replace the channels (at most 12 {id?, name, kind, url}; url https, empty only for video, community and
        social). Returns the same shape as get_content_channels."""
        return self._call("PUT", "/api/v1/workspace/content-channels" + _query(domain=domain),
                          {"channels": list(channels)})

    def delete_untouched_content_actions(self, domain=None):
        """Delete the content actions nobody touched (no assignee, open, no history), of one domain or all, e.g.
        after a bad coverage run; API token only. Returns {deleted: [key], kept: [key]}."""
        return self._call("DELETE", "/api/v1/workspace/actions" + _query(kind="content", untouched="true",
                                                                          domain=domain))

    ACTION_FILTERS = ("assignee", "status", "scorecard", "domain", "kind")

    def list_actions(self, **filters):
        """Every action of the newest scorecards, with assignee {email, name}, status, due, note, result, history,
        baseline, outcome, assigned_by, assigned_at, brief (expected work, the leader's content, a proposal) and check.
        Filters: assignee (email or name), status (open|doing|checking|done|dropped), scorecard, domain,
        kind (scorecard|expert|content)."""
        unknown = set(filters) - set(self.ACTION_FILTERS)
        if unknown:
            raise TypeError("unknown filter(s): " + ", ".join(sorted(unknown)))
        return self._call("GET", "/api/v1/workspace/actions" + _query(**filters)).get("actions") or []

    def update_action(self, key, by, **fields):
        """Change an action (key '{domain}:{scorecard}:{leaf_id}'): assignee={"email", "name"} or None,
        status=open|doing|done|dropped, due='YYYY-MM-DD', note=, result=, handover_note=, force=. `by` is the email
        of the person acting, kept in the history. Done needs an https:// link in result: the action is `checking`
        while BIZZWIZE checks the linked work, then done (and rescored) or back to doing with the reason in
        `check`. force=True skips the check. handover_note goes with an assignee change into the history only.
        Returns the action's state as BIZZWIZE keeps it."""
        _need_by(by)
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
