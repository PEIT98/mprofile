import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDxmOutcome, createDxmMonitor, runDxmAutoCheck } from '../src/lib/dianxiaomiAuto.ts';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('successful session is checked without showing a window and closed immediately', async () => {
  const monitor = createDxmMonitor(), calls = [];
  const result = await runDxmAutoCheck({
    monitor, start: async () => { monitor.push('logged_in'); return true; },
    finish: async show => { calls.push(show); return true; },
  });
  assert.equal(result, 'ready'); assert.deepEqual(calls, [false]);
});
test('expired session opens existing login window, then closes on recovered login', async () => {
  const monitor = createDxmMonitor(), calls = [];
  const result = await runDxmAutoCheck({
    monitor, start: async () => { monitor.push('needs_login'); return true; },
    finish: async show => {
      calls.push(show);
      if (show) { monitor.push('needs_login'); monitor.push('logged_in'); }
      return true;
    },
  });
  assert.equal(result, 'ready'); assert.deepEqual(calls, [true, false]);
});
test('unconfirmed network failure is not logout and does not open a login window', async () => {
  const monitor = createDxmMonitor(), calls = [];
  const result = await runDxmAutoCheck({
    monitor, start: async () => { monitor.push('unconfirmed'); return true; },
    finish: async show => { calls.push(show); return true; },
  });
  assert.equal(result, 'unconfirmed'); assert.deepEqual(calls, [false]);
  assert.equal(classifyDxmOutcome({ loggedIn: false, error: 'network' }), 'unconfirmed');
  assert.equal(classifyDxmOutcome({ loggedIn: false, error: 'redirect', needsLogin: true }), 'needs_login');
});
test('no auto close of an existing manually opened window; dismissal is not repeatedly prompted', async () => {
  const monitor = createDxmMonitor(), calls = [];
  assert.equal(await runDxmAutoCheck({
    monitor, start: async () => false,
    finish: async show => { calls.push(show); return true; },
  }), 'deferred');
  assert.deepEqual(calls, []);
  const result = await runDxmAutoCheck({
    monitor, start: async () => { monitor.push('needs_login'); return true; },
    finish: async show => { calls.push(show); if (show) monitor.push('closed'); return true; },
  });
  assert.equal(result, 'dismissed'); assert.deepEqual(calls, [true, false]);
});
test('hidden probe reuses the webview session and returns only a login indicator', async () => {
  const results = [], requests = [];
  const source = readFileSync(new URL('../src-tauri/src/dianxiaomi_probe.js', import.meta.url), 'utf8')
    .replace('__MPROFILE_ACCOUNT_KEY__', JSON.stringify('edge:Profile 1'))
    .replace('__MPROFILE_BACKGROUND__', 'true');
  const context = vm.createContext({
    location: { origin: 'https://www.dianxiaomi.com' },
    document: { hidden: true, addEventListener() {} },
    window: { addEventListener() {}, __TAURI__: { event: { emit: async (_, payload) => results.push(JSON.parse(JSON.stringify(payload))) } } },
    AbortController,
    setTimeout: () => 1, clearTimeout() {},
    async fetch(path, options) { requests.push({ path, options }); return new Response(JSON.stringify({data: {shopMap:{}, private: 'not exported'}})); },
  });
  await vm.runInContext(source, context);
  assert.equal(requests[0].options.credentials, 'include');
  assert.deepEqual(results, [{accountKey: 'edge:Profile 1', loggedIn: true, error: null}]);
});
