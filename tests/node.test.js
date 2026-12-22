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
