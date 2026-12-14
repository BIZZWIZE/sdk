'use strict';
// BIZZWIZE SDK for Node.js 18+: REST client and webhook verification, no dependencies.
const crypto = require('crypto');

const BASE_URL = 'https://us.bizzwize.cc';
const VERSION = '0.1.0';

class BizzwizeError extends Error {
  constructor(status, message) {
    super(`${status}: ${message}`);
    this.status = status;
  }
}

class BizzwizeClient {
  // Creating a scorecard takes 20-120 s; the default timeout is 180 s.
  constructor({ token = process.env.BIZZWIZE_API_TOKEN, baseUrl = BASE_URL, timeoutMs = 180000 } = {}) {
    if (!token) throw new Error('no API token: pass { token } or set BIZZWIZE_API_TOKEN');
    this.token = token;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  async _call(method, path, body) {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
        'User-Agent': `bizzwize-sdk-node/${VERSION}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw new BizzwizeError(res.status, (data && data.error) || res.statusText);
    return data;
  }

  createScorecard(domain, topic = 'aio') { return this._call('POST', '/api/v1/scorecards', { domain, topic }); }
  async listScorecards() { return (await this._call('GET', '/api/v1/workspace/scorecards')).scorecards; }
  getScorecard(id) { return this._call('GET', `/api/v1/scorecards/${encodeURIComponent(id)}`); }
  deleteScorecard(id) { return this._call('DELETE', `/api/v1/workspace/scorecards/${encodeURIComponent(id)}`); }
  static reportUrl(id, baseUrl = BASE_URL) { return `${baseUrl.replace(/\/+$/, '')}/s/${id}`; }
}

// True when the X-Bizzwize-Signature header matches the raw body (Buffer or string) and is fresh.
function verifyWebhook(secret, header, body, { toleranceSec = 300, now = Date.now() / 1000 } = {}) {
  if (typeof header !== 'string') return false;
  const p = Object.fromEntries(header.split(',').map((x) => { const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1)]; }));
  const t = Number(p.t);
  if (!Number.isInteger(t) || typeof p.v1 !== 'string') return false;
  if (Math.abs(now - t) > toleranceSec) return false;
  const mac = crypto.createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex');
  return mac.length === p.v1.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(p.v1));
}

module.exports = { BizzwizeClient, BizzwizeError, verifyWebhook, BASE_URL };
