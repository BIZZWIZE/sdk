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
