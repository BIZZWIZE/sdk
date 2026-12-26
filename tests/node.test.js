'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { verifyWebhook, BizzwizeClient } = require('../node');

const SECRET = 'whsec_test', BODY = Buffer.from('{"event":"scorecard.created"}'), T = 1797180000;
const header = (t = T, body = BODY, secret = SECRET) =>
  `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex')}`;

test('valid signature', () => assert.ok(verifyWebhook(SECRET, header(), BODY, { now: T + 10 })));
test('tampered body', () => assert.ok(!verifyWebhook(SECRET, header(), Buffer.concat([BODY, Buffer.from(' ')]), { now: T })));
test('wrong secret', () => assert.ok(!verifyWebhook('other', header(), BODY, { now: T })));
test('too old', () => assert.ok(!verifyWebhook(SECRET, header(), BODY, { now: T + 301 })));
test('garbage header', () => assert.ok(!verifyWebhook(SECRET, 'nonsense', BODY, { now: T })));
test('needs token', () => { delete process.env.BIZZWIZE_API_TOKEN; assert.throws(() => new BizzwizeClient()); });
test('report url', () => assert.strictEqual(BizzwizeClient.reportUrl('abc'), 'https://us.bizzwize.cc/s/abc'));

// Offline: global fetch answers the queued [status, body] pairs in order and records the requests.
const { ScorecardFailed } = require('../node');
const COMPS = [{ name: 'Mitel', domain: 'mitel.com' }, { name: '3CX', domain: '3cx.com' }];
const URL_ = 'https://us.bizzwize.cc';
function fakeFetch(...answers) {
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push([init.method, url, init.body === undefined ? undefined : JSON.parse(init.body)]);
    const [status, data] = answers.shift();
    return { ok: status < 400, status, statusText: 'x', text: async () => JSON.stringify(data) };
  };
  return requests;
}
function client() {
  const bw = new BizzwizeClient({ token: 'bzw_test' });
  bw.sleeps = [];
  bw._sleep = async (ms) => { bw.sleeps.push(ms); };
  return bw;
}

test('createScorecard sends scorecard and competitors', async () => {
  const req = fakeFetch([202, { id: 'Xk2abc', status: 'pending' }]);
  const out = await client().createScorecard('vodia.com', 'cas', { competitors: COMPS });
  assert.deepStrictEqual(out, { id: 'Xk2abc', status: 'pending' });
  assert.deepStrictEqual(req, [['POST', `${URL_}/api/v1/scorecards`, { domain: 'vodia.com', scorecard: 'cas', competitors: COMPS }]]);
});

test('createScorecard default has no competitors', async () => {
  const req = fakeFetch([200, { id: 'a1b2c3', score: 67 }]);
  await client().createScorecard('example.com');
  assert.deepStrictEqual(req[0][2], { domain: 'example.com', scorecard: 'aio' });
});

test('wait polls every 10 s until done', async () => {
  const p = { id: 'Xk2abc', status: 'pending' };
  const req = fakeFetch([202, p], [200, p], [200, p], [200, { id: 'Xk2abc', score: 66 }]);
  const bw = client();
  const out = await bw.createScorecard('vodia.com', 'cas', { competitors: COMPS, wait: true });
  assert.strictEqual(out.score, 66);
  assert.deepStrictEqual(bw.sleeps, [10000, 10000]);
  assert.deepStrictEqual(req.slice(1).map((r) => r[1]), Array(3).fill(`${URL_}/api/v1/scorecards/Xk2abc`));
});

test('wait rejects when the run failed', async () => {
  fakeFetch([202, { id: 'Xk2abc', status: 'pending' }], [200, { id: 'Xk2abc', status: 'failed', error: 'engine down' }]);
  await assert.rejects(client().createScorecard('vodia.com', 'cas', { competitors: COMPS, wait: true }),
    (e) => e instanceof ScorecardFailed && /engine down/.test(e.message) && e.run.status === 'failed');
});

test('wait times out after 15 min', async () => {
  fakeFetch(...Array(200).fill([200, { id: 'Xk2abc', status: 'pending' }]));
  const bw = client();
  const realNow = Date.now;
  let clock = 0;
  Date.now = () => clock;
  bw._sleep = async (ms) => { bw.sleeps.push(ms); clock += ms; };
  try {
    await assert.rejects(bw.waitForScorecard('Xk2abc'), (e) => e.name === 'TimeoutError');
  } finally { Date.now = realNow; }
  assert.strictEqual(bw.sleeps.length, 90); // 90 polls of 10 s = 15 min
});

test('422 without competitors', async () => {
  fakeFetch([422, { error: 'competitors required' }]);
  await assert.rejects(client().createScorecard('vodia.com', 'cas'), (e) => e.status === 422 && /competitors required/.test(e.message));
});

test('getCompetitors', async () => {
  const req = fakeFetch([200, { domain: 'vodia.com', competitors: COMPS }]);
  assert.deepStrictEqual(await client().getCompetitors('vodia.com'), COMPS);
  assert.deepStrictEqual(req, [['GET', `${URL_}/api/v1/workspace/competitors?domain=vodia.com`, undefined]]);
});

test('setCompetitors', async () => {
  const req = fakeFetch([200, { domain: 'vodia.com', competitors: COMPS.slice(0, 1) }]);
  assert.deepStrictEqual(await client().setCompetitors('vodia.com', COMPS.slice(0, 1)), COMPS.slice(0, 1));
  assert.deepStrictEqual(req, [['PUT', `${URL_}/api/v1/workspace/competitors?domain=vodia.com`, { competitors: COMPS.slice(0, 1) }]]);
});

const ACTION = {
  key: 'example.com:aio:llms_txt', title: 'Publish an llms.txt', impact: 3, rank: 1,
  assignee: { email: 'ann@example.com', name: 'Ann' }, status: 'doing', due: '2027-01-31',
  note: '', result: '', history: [], baseline: null, outcome: null, rescoring: false,
};
const KEY_PATH = `${URL_}/api/v1/workspace/actions/example.com%3Aaio%3Allms_txt`;

test('listActions without filters', async () => {
  const req = fakeFetch([200, { actions: [ACTION] }]);
  assert.deepStrictEqual(await client().listActions(), [ACTION]);
  assert.deepStrictEqual(req, [['GET', `${URL_}/api/v1/workspace/actions`, undefined]]);
});

test('listActions sends filters and drops empty ones', async () => {
  const req = fakeFetch([200, { actions: [] }]);
  assert.deepStrictEqual(await client().listActions({ assignee: 'ann@example.com', status: 'doing', scorecard: null, domain: '' }), []);
  assert.strictEqual(req[0][1], `${URL_}/api/v1/workspace/actions?assignee=ann%40example.com&status=doing`);
});

test('listActions rejects an unknown filter', async () => {
  await assert.rejects(client().listActions({ owner: 'ann' }), TypeError);
});

test('updateAction encodes the key and sends by', async () => {
  const done = { ...ACTION, status: 'done', result: 'Published', rescoring: true };
  const req = fakeFetch([200, done]);
  assert.deepStrictEqual(await client().updateAction('example.com:aio:llms_txt', { status: 'done', result: 'Published', by: 'ops@example.com' }), done);
  assert.deepStrictEqual(req, [['PUT', KEY_PATH, { status: 'done', result: 'Published', by: 'ops@example.com' }]]);
});

test('updateAction assigns and unassigns', async () => {
  const req = fakeFetch([200, ACTION], [200, { ...ACTION, assignee: null }]);
  const ann = { email: 'ann@example.com', name: 'Ann' };
  const bw = client();
  await bw.updateAction('example.com:aio:llms_txt', { assignee: ann, due: '2027-01-31', by: 'ops@example.com' });
  await bw.updateAction('example.com:aio:llms_txt', { assignee: null, by: 'ops@example.com' });
  assert.deepStrictEqual(req[0][2], { assignee: ann, due: '2027-01-31', by: 'ops@example.com' });
  assert.deepStrictEqual(req[1][2], { assignee: null, by: 'ops@example.com' });
});

test('updateAction passes handover_note and force', async () => {
  const req = fakeFetch([200, ACTION]);
  await client().updateAction('example.com:aio:llms_txt', { assignee: { email: 'bo@example.com', name: 'Bo' }, handover_note: 'Over to you', force: true, by: 'ann@example.com' });
  assert.deepStrictEqual(req, [['PUT', KEY_PATH, { assignee: { email: 'bo@example.com', name: 'Bo' }, handover_note: 'Over to you', force: true, by: 'ann@example.com' }]]);
});

test('updateAction needs by', async () => {
  await assert.rejects(client().updateAction('example.com:aio:llms_txt', { status: 'done' }), /by/);
});

test('updateAction unknown key is 404', async () => {
  fakeFetch([404, { error: 'no such action' }]);
  await assert.rejects(client().updateAction('example.com:aio:nope', { status: 'doing', by: 'ops@example.com' }), (e) => e.status === 404);
});

test('listActions filters content actions by kind and encodes spaces as %20', async () => {
  const req = fakeFetch([200, { actions: [] }]);
  await client().listActions({ kind: 'content', assignee: 'Ann Lee' });
  assert.strictEqual(req[0][1], `${URL_}/api/v1/workspace/actions?kind=content&assignee=Ann%20Lee`);
});

test('getCompetitors without a domain returns them per domain', async () => {
  const req = fakeFetch([200, { competitors: { 'vodia.com': COMPS } }]);
  assert.deepStrictEqual(await client().getCompetitors(), { 'vodia.com': COMPS });
  assert.strictEqual(req[0][1], `${URL_}/api/v1/workspace/competitors`);
});

// Competitor Authority question catalogue, coverage and content channels (0.5.0).
const Q = { id: 'q_ab12cd', text: 'How do I connect a SIP trunk?', pillar: 'integration', domain: 'SIP trunks',
  branded: false, status: 'proposed', source: 'proposed', note: '', competitors: ['3CX'], coverage: null };
const QS = `${URL_}/api/v1/workspace/cas/questions`;
const RUN = (id, extra) => ({ id, status: 'running', by: 'ops@example.com', started_at: '2026-12-26T10:00:00Z', ...extra });

test('listCasQuestions without a domain or filters', async () => {
  const cat = { domain: 'vodia.com', counts: { total: 1 }, questions: [Q] };
  const req = fakeFetch([200, cat]);
  assert.deepStrictEqual(await client().listCasQuestions(), cat);
  assert.deepStrictEqual(req, [['GET', QS, undefined]]);
});

test('listCasQuestions sends the filters, branded as true|false, names with %20', async () => {
  const req = fakeFetch([200, { questions: [] }]);
  await client().listCasQuestions('vodia.com', { status: 'keep', branded: false, coverage: 'missing', competitor: 'Ring Central', pillar: '' });
  assert.strictEqual(req[0][1], `${QS}?domain=vodia.com&status=keep&branded=false&coverage=missing&competitor=Ring%20Central`);
});

test('listCasQuestions rejects an unknown filter', async () => {
  await assert.rejects(client().listCasQuestions('vodia.com', { source: 'owner' }), TypeError);
});

test('updateCasQuestion sends the fields and by', async () => {
  const req = fakeFetch([200, { ...Q, status: 'keep', scored_domain: 'vodia.com' }]);
  const out = await client().updateCasQuestion('q_ab12cd', { status: 'keep', note: 'fine', by: 'ops@example.com' });
  assert.strictEqual(out.scored_domain, 'vodia.com');
  assert.deepStrictEqual(req, [['PUT', `${QS}/q_ab12cd`, { status: 'keep', note: 'fine', by: 'ops@example.com' }]]);
});

test('updateCasQuestion needs by', async () => {
  await assert.rejects(client().updateCasQuestion('q_ab12cd', { status: 'drop' }), /by/);
});

test('addCasQuestion sends the scored domain in the query and the authority domain in the body', async () => {
  const req = fakeFetch([201, { ...Q, source: 'owner', scored_domain: 'vodia.com' }]);
  const fields = { text: Q.text, domain: 'SIP trunks', pillar: 'integration', by: 'ops@example.com' };
  assert.strictEqual((await client().addCasQuestion('vodia.com', fields)).source, 'owner');
  assert.deepStrictEqual(req, [['POST', `${QS}?domain=vodia.com`, fields]]);
});

test('addCasQuestion duplicate is 422', async () => {
  fakeFetch([422, { error: 'This question is already in the catalogue' }]);
  await assert.rejects(client().addCasQuestion(null, { text: Q.text, by: 'ops@example.com' }),
    (e) => e.status === 422 && /already/.test(e.message));
});

test('proposeCasQuestions starts the background run', async () => {
  const run = RUN('pr_abc123', { docs_sitemap: 'https://doc.vodia.com/sitemap.xml' });
  const req = fakeFetch([202, run]);
  const body = { by: 'ops@example.com', docs_sitemap: 'https://doc.vodia.com/sitemap.xml' };
  assert.deepStrictEqual(await client().proposeCasQuestions('vodia.com', body), run);
  assert.deepStrictEqual(req, [['POST', `${QS}/propose?domain=vodia.com`, body]]);
});

test('proposeCasQuestions while one runs is 409', async () => {
  fakeFetch([409, { error: 'Questions for vodia.com are already being proposed.' }]);
  await assert.rejects(client().proposeCasQuestions('vodia.com', { by: 'ops@example.com' }), (e) => e.status === 409);
});

test('addCompetitorQuestions', async () => {
  const req = fakeFetch([202, RUN('rq_abc123', { competitors: ['3CX'] })]);
  assert.deepStrictEqual((await client().addCompetitorQuestions('vodia.com', { by: 'ops@example.com' })).competitors, ['3CX']);
  assert.deepStrictEqual(req, [['POST', `${QS}/competitors?domain=vodia.com`, { by: 'ops@example.com' }]]);
});

test('addCompetitorQuestions needs by', async () => {
  await assert.rejects(client().addCompetitorQuestions('vodia.com'), /by/);
});

test('checkCasCoverage runs in the background, never as a dry run', async () => {
  const req = fakeFetch([202, RUN('cv_abc123', { scope: 'keep' })]);
  await client().checkCasCoverage('vodia.com', { by: 'ops@example.com', status: 'keep', dry_run: true, ids: ['q_ab12cd'] });
  assert.deepStrictEqual(req, [['POST', `${QS}/coverage?domain=vodia.com`, { by: 'ops@example.com', status: 'keep' }]]);
});

test('dryRunCasCoverage sends ids and dry_run', async () => {
  const req = fakeFetch([200, { dry_run: true, results: {} }]);
  assert.strictEqual((await client().dryRunCasCoverage('vodia.com', ['q_ab12cd'], { by: 'ops@example.com' })).dry_run, true);
  assert.deepStrictEqual(req, [['POST', `${QS}/coverage?domain=vodia.com`, { by: 'ops@example.com', ids: ['q_ab12cd'], dry_run: true }]]);
});

test('dryRunCasCoverage needs ids', async () => {
  await assert.rejects(client().dryRunCasCoverage('vodia.com', [], { by: 'ops@example.com' }), TypeError);
});

const CHANNELS = [{ id: 'docs', name: 'Docs', kind: 'docs', url: 'https://doc.vodia.com' }];
const CH_VIEW = { domain: 'vodia.com', channels: CHANNELS, default: false, kinds: ['docs', 'website', 'blog', 'video', 'community', 'social'] };

test('getContentChannels', async () => {
  const req = fakeFetch([200, CH_VIEW]);
  assert.deepStrictEqual(await client().getContentChannels('vodia.com'), CH_VIEW);
  assert.deepStrictEqual(req, [['GET', `${URL_}/api/v1/workspace/content-channels?domain=vodia.com`, undefined]]);
});

test('setContentChannels', async () => {
  const req = fakeFetch([200, CH_VIEW]);
  assert.deepStrictEqual(await client().setContentChannels('vodia.com', CHANNELS), CH_VIEW);
  assert.deepStrictEqual(req, [['PUT', `${URL_}/api/v1/workspace/content-channels?domain=vodia.com`, { channels: CHANNELS }]]);
});

test('setContentChannels bad kind is 422', async () => {
  fakeFetch([422, { error: 'kind is one of docs, website, blog, video, community, social' }]);
  await assert.rejects(client().setContentChannels('vodia.com', [{ name: 'X', kind: 'tv', url: '' }]), (e) => e.status === 422);
});

test('deleteUntouchedContentActions', async () => {
  const req = fakeFetch([200, { deleted: ['vodia.com:content:a'], kept: [] }], [200, { deleted: [], kept: [] }]);
  const bw = client();
  assert.deepStrictEqual((await bw.deleteUntouchedContentActions('vodia.com')).deleted, ['vodia.com:content:a']);
  await bw.deleteUntouchedContentActions();
  assert.deepStrictEqual(req.map((r) => [r[0], r[1]]), [
    ['DELETE', `${URL_}/api/v1/workspace/actions?kind=content&untouched=true&domain=vodia.com`],
    ['DELETE', `${URL_}/api/v1/workspace/actions?kind=content&untouched=true`]]);
});
