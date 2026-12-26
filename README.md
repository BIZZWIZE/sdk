# BIZZWIZE SDK

Small, dependency-free clients for the [BIZZWIZE](https://bizzwize.cc) AI business scorecard:
create and read scorecards over the REST API, verify signed webhooks, and connect AI assistants
through the MCP server.

Full guide: **https://bizzwize.cc/docs/integration**

| Folder | What |
|---|---|
| [`python/`](python) | `bizzwize.Client` (REST) and `bizzwize.verify_webhook` — Python 3.9+, standard library only |
| [`node/`](node) | `BizzwizeClient` (REST) and `verifyWebhook` — Node.js 18+, no dependencies |
| [`examples/`](examples) | curl calls for the REST API and the MCP server, a minimal webhook receiver |

## Credentials

Create an API token in your workspace at https://us.bizzwize.cc/workspace.html (Integration ›
API token) and keep it server-side, e.g. in `BIZZWIZE_API_TOKEN`. The webhook signing secret is
shown there too.

## Python

```python
from bizzwize import Client, verify_webhook

bw = Client()                                  # reads BIZZWIZE_API_TOKEN
card = bw.create_scorecard("example.com")      # takes 20–120 s
print(card["score"], card["actions"][0]["title"])
for c in bw.list_scorecards():
    print(c["domain"], c["score"])

# in your webhook handler, with the raw request body:
ok = verify_webhook(secret, request.headers["X-Bizzwize-Signature"], raw_body)
```

## Node.js

```js
const { BizzwizeClient, verifyWebhook } = require('./node');

const bw = new BizzwizeClient();               // reads BIZZWIZE_API_TOKEN
const card = await bw.createScorecard('example.com');
const ok = verifyWebhook(secret, req.get('X-Bizzwize-Signature'), req.body); // express.raw()
```

## Competitor Authority (`cas`)

Competitor Authority answers *what are the authority domains of the competitors, and what is our
position in them?* It needs the competitors to compare against (at most 12 `{name, domain}`) and a
workspace API token. BIZZWIZE keeps the last list per domain, so later runs and the monthly rescore
reuse it. The run takes several minutes in the background: the API answers `202 {"id", "status":
"pending"}` at once, and `wait=True` polls `GET /api/v1/scorecards/{id}` every 10 s for up to
15 min.

```python
from bizzwize import Client, ScorecardFailed

bw = Client()
rivals = [{"name": "Mitel", "domain": "mitel.com"}, {"name": "3CX", "domain": "3cx.com"}]
card = bw.create_scorecard("example.com", "cas", competitors=rivals, wait=True)
print(card["score"], card["findings"]["authority_domains"][0]["name"])

run = bw.create_scorecard("example.com", "cas")    # reuses the kept competitors, returns at once
card = bw.wait_for_scorecard(run["id"])           # ScorecardFailed if the run failed, TimeoutError after 15 min

bw.get_competitors("example.com")                  # [{"name": "Mitel", "domain": "mitel.com"}, ...]
bw.set_competitors("example.com", rivals[:1])      # replaces the list; [] removes it
```

```js
const card = await bw.createScorecard('example.com', 'cas', { competitors: rivals, wait: true });
await bw.getCompetitors('example.com');
await bw.setCompetitors('example.com', rivals);
```

Without competitors (sent or kept) the API answers 422 `competitors required`; while a run for the
same domain is pending, another one answers 409. A Competitor Authority run counts as 25 of the 30
scorecards a day.

## Delegated actions

Each action of the newest scorecards can be given to a person, worked on and set to done with a
result. Done scores the scorecard again, so everyone sees whether the points arrived. An action's
key is `{domain}:{scorecard}:{leaf_id}`, e.g. `example.com:aio:llms_txt`; the clients URL-encode it.

```python
mine = bw.list_actions(assignee="ann@example.com", status="doing")   # also scorecard=, domain=, kind=
key = mine[0]["key"]
bw.update_action(key, by="ops@example.com", assignee={"email": "ann@example.com", "name": "Ann"},
                 due="2027-01-31")
bw.update_action(key, by="ann@example.com", status="done", result="Published at https://example.com/llms.txt")
```

```js
const mine = await bw.listActions({ assignee: 'ann@example.com', status: 'doing' });
await bw.updateAction(mine[0].key, { status: 'done', result: 'Published', by: 'ann@example.com' });
```

Each action carries `assignee` (`{email, name}` or `null`), `assigned_by` and `assigned_at`, `status`
(`open`, `doing`, `checking`, `done`, `dropped`), `due` (`YYYY-MM-DD`), `note` (up to 1000 characters), `result` (up to 2000), `history`
(the last 50 changes `{at, by, change}`), `baseline` (set when the status first leaves `open`),
`outcome` (set by the first scorecard after done, with `delta_score` and `delta_leaf`) and
`rescoring` (`true` while a done action waits for its outcome). `by`, the email of the person acting,
is required with the API token and kept in the history. Rescores of the same scorecard are coalesced,
at most one an hour, and count toward the 30 scorecards a day. When `delta_leaf` is 0 or less the
action stays done: show "No measurable change yet".

Every action has a `brief`: `expected` (`deliverable`, `questions`, `acceptance`, `report`) says what
is to be delivered and how it is checked. Competitor Authority actions also carry `leader` (the
leading competitor and its content: `url`, `title`, `site`, `kind`, `questions`) and `proposal` (a
draft: `url`, `title`, `outline`, `facts`, `beat_leader`); other scorecards set both to `null`.

Done needs an `https://` link in `result`. The action is `checking` while BIZZWIZE fetches the links
and judges them against `expected`; `check` holds `{at, passed, urls, questions, summary}`. A pass
sets `done` and rescores; a fail goes back to `doing` with the reason. `force: true` (API token only)
skips the check. Pass an action on with a new `assignee` and an optional `handover_note`, which is
kept in the history only.

## Competitor Authority questions, coverage and content channels

Every Competitor Authority run asks the domain's question catalogue: questions in four pillars
(`technology`, `use_cases`, `efficiency`, `integration`), each in an authority domain (e.g. *SIP
trunks*) and with a status (`proposed`, `keep`, `rephrase`, `drop`; only `keep` is asked). A
question carries the `competitors` whose pages answer it and its `coverage` (`{status, urls, reason,
competitor_better, channel, checked_at}`, status `covered`, `partial`, `missing` or `unchecked`):
whether the company's own content channels answer it. Kept and proposed questions with missing or partial
coverage become content actions (`kind: "content"`) in the delegated actions.

`domain` in the query is the scored domain (it may be left out when the workspace has one
catalogue); `domain` in a question is its authority domain. Every change needs `by`, the acting
person's email.

```python
cat = bw.list_cas_questions("example.com", status="proposed")   # also pillar=, branded=, coverage=, competitor=
q = cat["questions"][0]
bw.update_cas_question(q["id"], by="ops@example.com", status="keep")      # no delete: status="drop"
bw.add_cas_question("How do I connect a SIP trunk?", by="ops@example.com", scored_domain="example.com",
                    domain="SIP trunks", pillar="integration")

bw.propose_cas_questions(by="ops@example.com", domain="example.com")      # ~130-150 proposed, in the background
bw.add_competitor_questions(by="ops@example.com", domain="example.com")   # the stored competitors' questions
bw.check_cas_coverage(by="ops@example.com", domain="example.com")         # coverage, then the content actions
bw.dry_run_cas_coverage([q["id"]], by="ops@example.com", domain="example.com")  # at most 20, nothing stored

bw.get_content_channels("example.com")     # {domain, channels: [{id, name, kind, url}], default, kinds}
bw.set_content_channels("example.com", [{"name": "Docs", "kind": "docs", "url": "https://docs.example.com"}])
bw.list_actions(kind="content", domain="example.com")
bw.delete_untouched_content_actions("example.com")   # {deleted, kept}; API token only
```

```js
const cat = await bw.listCasQuestions('example.com', { coverage: 'missing', competitor: 'any' });
await bw.updateCasQuestion(cat.questions[0].id, { status: 'keep', by: 'ops@example.com' });
await bw.addCasQuestion('example.com', { text: 'How do I connect a SIP trunk?', domain: 'SIP trunks', by: 'ops@example.com' });
await bw.proposeCasQuestions('example.com', { by: 'ops@example.com', docs_sitemap: 'https://docs.example.com/sitemap.xml' });
await bw.addCompetitorQuestions('example.com', { by: 'ops@example.com' });
await bw.checkCasCoverage('example.com', { by: 'ops@example.com', status: 'keep' });
await bw.dryRunCasCoverage('example.com', [cat.questions[0].id], { by: 'ops@example.com' });
await bw.setContentChannels('example.com', [{ name: 'Docs', kind: 'docs', url: 'https://docs.example.com' }]);
await bw.deleteUntouchedContentActions('example.com');
```

Proposing, adding the competitors' questions and checking coverage run in the background: they
answer `202 {id, status: "running", by, started_at, ...}` at once, and the catalogue's `proposing`,
`adding_competitors` and `checking_coverage` show their progress (`running`, `done` or `failed`
with `error`). While one runs, starting it again answers 409. They count as 5, 5 and 10 of the 30
scorecards a day, a dry run as 1. A workspace has at most 12 content channels (`docs`, `website`,
`blog`, `video`, `community`, `social`); the url is `https://`, and may be empty only for video,
community and social. Without stored channels the domain's website is used (`default: true`).
`get_competitors()` without a domain returns every domain's competitors.

## MCP

Endpoint `https://us.bizzwize.cc/mcp` (Streamable HTTP, bearer token). In Claude: Settings ›
Connectors › Add custom connector. Tools: `list_topics`, `create_scorecard`, `list_scorecards`,
`get_scorecard`, `next_actions`. See [`examples/mcp.sh`](examples/mcp.sh).

## Tests

```sh
python3 -m unittest discover -s tests
node --test
```

## License

MIT — see [LICENSE](LICENSE). BIZZWIZE is operated by CENTRAFOX CONSULTING LLC. Questions: hello@bizzwize.cc
