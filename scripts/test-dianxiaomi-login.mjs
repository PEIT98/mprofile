import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const key = 'edge:Profile 1';
const script = readFileSync(new URL('../src-tauri/src/dianxiaomi_probe.js', import.meta.url), 'utf8')
  .replace('__MPROFILE_ACCOUNT_KEY__', JSON.stringify(key))
  .replace('__MPROFILE_BACKGROUND__', 'false');

function harness(replies, origin = 'https://www.dianxiaomi.com') {
  const results = [], requests = [], scheduled = new Map();
  let timerId = 0;
  const window = {
    __TAURI__: { event: { emit: async (name, payload) => {
      assert.equal(name, 'mprofile-dianxiaomi-login');
      results.push(JSON.parse(JSON.stringify(payload)));
    } } },
    addEventListener() {},
  };
  const document = { hidden: false, addEventListener() {} };
  const context = vm.createContext({
    window, document, location: { origin }, AbortController,
    setTimeout(fn, delay) { scheduled.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout(id) { scheduled.delete(id); },
    async fetch(url, options) {
      requests.push({ url, options });
      const response = replies.shift();
      if (response instanceof Error) throw response;
      return response;
    },
  });
  return { window, document, results, scheduled, requests, run: () => vm.runInContext(script, context) };
}
const json = data => new Response(JSON.stringify(data));

test('GZ-tools shopMap success even when account data contains login fields', async () => {
  const h = harness([json({ data: { shopMap: { 1: { name: 'Test Shop' } }, loginName: 'test', lastLoginTime: 123, privateData: 'not-exported' } })]);
  await h.run();
  assert.deepEqual(h.results, [{ accountKey: key, loggedIn: true, error: null }]);
  assert.equal(h.requests[0].url, '/api/userIn.json');
  assert.equal(h.requests[0].options.method, 'GET');
  assert.equal(h.requests[0].options.credentials, 'include');
  assert.equal(h.requests[0].options.redirect, 'manual');
  assert.equal(h.requests[0].options.headers.Accept, 'application/json');
  assert.deepEqual([...h.scheduled.values()].map(x => x.delay), [1800000]);
});
test('empty shopMap is logged in', async () => {
  const h = harness([json({ data: { shopMap: {} } })]);
  await h.run();
  assert.equal(h.results[0].loggedIn, true);
});
test('explicit logout automatically transitions after login', async () => {
  const h = harness([json({ code: 401, msg: '请先登录' }), json({ data: { shopMap: {} } })]);
  await h.run();
  assert.deepEqual(h.results[0], { accountKey: key, loggedIn: false, error: null });
  const next = [...h.scheduled.values()][0];
  assert.equal(next.delay, 10000);
  await next.fn();
  assert.deepEqual(h.results[1], { accountKey: key, loggedIn: true, error: null });
});
test('HTTP 401 without JSON is unauthenticated', async () => {
  const h = harness([new Response('unauthorized', { status: 401 })]);
  await h.run();
  assert.deepEqual(h.results[0], { accountKey: key, loggedIn: false, error: null });
});
test('redirect, invalid JSON, network failure, unknown payload remain unconfirmed', async () => {
  for (const response of [
    { type: 'opaqueredirect', status: 0, ok: false },
    new Response('<html>'),
    new Error('unavailable'),
    json({ data: { loginName: 'not-proof' } }),
    json({ data: { shopMap: null } }),
  ]) {
    const h = harness([response]);
    await h.run();
    assert.equal(h.results[0].loggedIn, false);
    assert.equal(typeof h.results[0].error, 'string');
  }
});
test('reopening triggers fresh probe, no duplicate timers', async () => {
  const h = harness([json({ data: { shopMap: {} } }), json({ data: { shopMap: {} } })]);
  await h.run();
  await h.run();
  assert.equal(h.results.length, 2);
  assert.equal(h.scheduled.size, 1);
});
test('no request outside Dianxiaomi origin or when hidden', async () => {
  const external = harness([], 'https://example.com');
  await external.run();
  assert.equal(external.requests.length, 0);
  const hidden = harness([]);
  hidden.document.hidden = true;
  await hidden.run();
  assert.equal(hidden.requests.length, 0);
});
