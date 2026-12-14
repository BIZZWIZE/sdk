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

MIT — see [LICENSE](LICENSE). BIZZWIZE is a product of PERFORMA.CAPITAL Limited by Guarantee,
operated by CENTRAFOX CONSULTING LLC. Questions: hello@bizzwize.cc
