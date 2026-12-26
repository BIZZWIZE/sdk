'use strict';
// BIZZWIZE SDK for Node.js 18+: REST client and webhook verification, no dependencies.
const crypto = require('crypto');

const BASE_URL = 'https://us.bizzwize.cc';
const VERSION = '0.5.0';

class BizzwizeError extends Error {
  constructor(status, message) {
    super(`${status}: ${message}`);
    this.status = status;
  }
}

// A background run (Competitor Authority) ended with status failed; .run is the run as BIZZWIZE reports it.
class ScorecardFailed extends BizzwizeError {
  constructor(run) {
    super('failed', (run && run.error) || 'the scorecard run failed');
    this.run = run;
  }
}

const ACTION_FILTERS = ['assignee', 'status', 'scorecard', 'domain', 'kind'];
const QUESTION_FILTERS = ['status', 'pillar', 'branded', 'coverage', 'competitor'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// '?k=v&…' of the given values without the empty ones, '' when none is left. Encoded with %20, not '+': the server
// decodes the query with unquote, so a '+' would stay a '+' (e.g. in a competitor's or an assignee's name).
function query(params) {
  const q = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  return q ? `?${q}` : '';
}

function needBy(fields) {
  if (!fields || !fields.by) throw new Error("by (the acting person's email) is required");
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

  // `cas` (Competitor Authority) needs competitors [{ name, domain }] (at most 12; without them the ones kept for
  // the domain are used) and answers { id, status: 'pending' } at once; { wait: true } polls until it is ready.
  async createScorecard(domain, scorecard = 'aio', { competitors, wait = false, pollIntervalMs = 10000, waitTimeoutMs = 900000 } = {}) {
    const body = { domain, scorecard };
    if (competitors !== undefined && competitors !== null) body.competitors = [...competitors];
    const card = await this._call('POST', '/api/v1/scorecards', body);
    if (wait && card && (card.status === 'pending' || card.status === 'failed')) {
      return this.waitForScorecard(card.id, { pollIntervalMs, waitTimeoutMs });
    }
    return card;
  }

  // Polls every 10 s for up to 15 min (by default) until the scorecard is no longer pending. Rejects with
  // ScorecardFailed when the run failed and with an Error named TimeoutError when it is still pending.
  async waitForScorecard(id, { pollIntervalMs = 10000, waitTimeoutMs = 900000 } = {}) {
    const deadline = Date.now() + waitTimeoutMs;
    for (;;) {
      const card = await this.getScorecard(id);
      const status = card && card.status;
      if (status === 'failed') throw new ScorecardFailed(card);
      if (status !== 'pending') return card;
      if (Date.now() + pollIntervalMs > deadline) {
        const e = new Error(`scorecard ${id} still pending after ${Math.round(waitTimeoutMs / 1000)} s`);
        e.name = 'TimeoutError';
        throw e;
      }
      await this._sleep(pollIntervalMs);
    }
  }

  _sleep(ms) { return sleep(ms); }

  // The competitors Competitor Authority compares the domain against: [{ name, domain }]. Without a domain:
  // every domain's competitors, { 'example.com': [{ name, domain }], … }.
  async getCompetitors(domain) {
    const r = await this._call('GET', `/api/v1/workspace/competitors${query({ domain })}`);
    return (r && r.competitors) || (domain ? [] : {});
  }

  // Replaces the domain's competitors; an empty list removes them. Resolves to the list as BIZZWIZE keeps it.
  async setCompetitors(domain, competitors) {
    const r = await this._call('PUT', `/api/v1/workspace/competitors?domain=${encodeURIComponent(domain)}`, { competitors: [...competitors] });
    return (r && r.competitors) || [];
  }

  // The Competitor Authority question catalogue of a scored domain (left out: the workspace's only one):
  // { domain, category, question_set, pillars, statuses, coverages, counts, proposing, adding_competitors,
  // checking_coverage, questions: [{ id, text, pillar, domain, branded, status, source, note, updated_by,
  // updated_at, history, coverage, competitors, stability }] }. `counts` covers the whole catalogue.
  // Filters: { status, pillar, branded (true|false), coverage (covered|partial|missing|unchecked),
  // competitor (a competitor's name, or 'any') }.
  async listCasQuestions(domain, filters = {}) {
    for (const k of Object.keys(filters)) {
      if (!QUESTION_FILTERS.includes(k)) throw new TypeError(`unknown filter: ${k}`);
    }
    return this._call('GET', `/api/v1/workspace/cas/questions${query({ domain, ...filters })}`);
  }

  // Reviews a question: { text, pillar, domain (its authority domain), status (proposed|keep|rephrase|drop),
  // branded, note, by }. There is no delete: set status 'drop'. Resolves to the question with its scored_domain.
  async updateCasQuestion(id, fields = {}) {
    needBy(fields);
    return this._call('PUT', `/api/v1/workspace/cas/questions/${encodeURIComponent(id)}`, { ...fields });
  }

  // Adds a question to the catalogue of the scored domain `scoredDomain` (left out: the only one):
  // { text, domain (its authority domain, default 'General'), pillar, branded, status (default keep), note, by }.
  // Resolves to the question (source 'owner'); 422 for a duplicate.
  async addCasQuestion(scoredDomain, fields = {}) {
    needBy(fields);
    return this._call('POST', `/api/v1/workspace/cas/questions${query({ domain: scoredDomain })}`, { ...fields });
  }

  // Drafts about 130-150 proposed questions in the background (counts as 5 of the 30 a day): { by, docs_sitemap }.
  // Resolves at once to { id, status: 'running', by, started_at, docs_sitemap }; progress in listCasQuestions().proposing.
  async proposeCasQuestions(domain, fields = {}) {
    needBy(fields);
    return this._call('POST', `/api/v1/workspace/cas/questions/propose${query({ domain })}`, { ...fields });
  }

  // Adds the questions the stored competitors' pages answer, as proposed, in the background (counts as 5): { by }.
  // Resolves to { id, status: 'running', by, started_at, competitors }; progress in adding_competitors.
  async addCompetitorQuestions(domain, fields = {}) {
    needBy(fields);
    return this._call('POST', `/api/v1/workspace/cas/questions/competitors${query({ domain })}`, { ...fields });
  }

  // Checks in the background whether the company's content channels answer each question (all but drop, or only
  // those of `status`), then brings the content actions in line (counts as 10): { by, status }. Resolves to
  // { id, status: 'running', by, started_at, scope }; progress in checking_coverage, results in each question's coverage.
  async checkCasCoverage(domain, fields = {}) {
    needBy(fields);
    const body = { ...fields };
    delete body.dry_run;
    delete body.ids;
    return this._call('POST', `/api/v1/workspace/cas/questions/coverage${query({ domain })}`, body);
  }

  // The coverage judgements and candidates of at most 20 questions at once, nothing stored and no actions touched
  // (counts as 1): resolves to { dry_run: true, … }.
  async dryRunCasCoverage(domain, ids, fields = {}) {
    needBy(fields);
    if (!Array.isArray(ids) || ids.length === 0) throw new TypeError('ids: the question ids to check');
    return this._call('POST', `/api/v1/workspace/cas/questions/coverage${query({ domain })}`,
      { ...fields, ids: [...ids], dry_run: true });
  }

  // Where the company publishes: { domain, channels: [{ id, name, kind, url }], default (true while none are
  // stored), kinds: ['docs', 'website', 'blog', 'video', 'community', 'social'] }.
  getContentChannels(domain) {
    return this._call('GET', `/api/v1/workspace/content-channels${query({ domain })}`);
  }

  // Replaces the channels (at most 12 { id?, name, kind, url }; url https, empty only for video, community and
  // social). Resolves to the same shape as getContentChannels.
  setContentChannels(domain, channels) {
    return this._call('PUT', `/api/v1/workspace/content-channels${query({ domain })}`, { channels: [...channels] });
  }

  // Deletes the content actions nobody touched (no assignee, open, no history), of one domain or all, e.g. after a
  // bad coverage run; API token only. Resolves to { deleted: [key], kept: [key] }.
  deleteUntouchedContentActions(domain) {
    return this._call('DELETE', `/api/v1/workspace/actions${query({ kind: 'content', untouched: 'true', domain })}`);
  }

  // Every action of the newest scorecards. Filters: { assignee (email or name), status, scorecard, domain,
  // kind (scorecard|expert|content) }.
  async listActions(filters = {}) {
    for (const k of Object.keys(filters)) {
      if (!ACTION_FILTERS.includes(k)) throw new TypeError(`unknown filter: ${k}`);
    }
    const r = await this._call('GET', `/api/v1/workspace/actions${query(filters)}`);
    return (r && r.actions) || [];
  }

  // Changes an action (key '{domain}:{scorecard}:{leaf_id}'): { assignee: { email, name } | null, status, due,
  // note, result, handover_note, force, by }. `by`, the acting person's email, is required and kept in the
  // history. Done needs an https:// link in `result`: the action becomes `checking` while BIZZWIZE checks the
  // linked work, then `done` (and is rescored) or back to `doing` with the reason in `check`. `force: true`
  // skips the check. `handover_note` goes with an assignee change into the history only.
  // Resolves to the action's state as BIZZWIZE keeps it.
  async updateAction(key, fields = {}) {
    needBy(fields);
    return this._call('PUT', `/api/v1/workspace/actions/${encodeURIComponent(key)}`, { ...fields });
  }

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

module.exports = { BizzwizeClient, BizzwizeError, ScorecardFailed, verifyWebhook, BASE_URL };
