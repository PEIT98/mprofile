import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, verifySession, scheduleAfter } from '../src/lib/dianxiaomiAuto.ts';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

async function run(outcomes) {
  const calls = [], delays = [];
  const result = await verifySession(async (n, refresh) => {
    calls.push([n, refresh]);
    return outcomes.shift();
  }, async ms => { delays.push(ms); }, () => false);
  return { calls, delays, result };
}

test('valid login stays ready for reuse, idle release and next check are independent', async () => {
  const { result, calls } = await run(['ready']);
  assert.equal(result, 'ready');
  assert.deepEqual(calls, [[1, false]]);
  assert.deepEqual(scheduleAfter(result, 500), { release: 1200500, check: 1800500 });
});
test('failed login gets at most two page refreshes, then pauses until manual action', async () => {
  const { result, calls, delays } = await run(['expired','expired','expired','ready']);
  assert.equal(result, 'expired');
  assert.deepEqual(calls, [[1, false], [2, true], [3, true]]);
  assert.deepEqual(delays, [2000, 4000]);
  assert.equal(scheduleAfter(result, 0).check, Infinity);
  assert.equal(scheduleAfter('ready', 0).check, 1800000);
});
test('success on retry ends the loop and network problems never imply logout', async () => {
  const second = await run(['expired','ready','expired']);
  assert.equal(second.calls.length, 2);
  assert.equal(second.result, 'ready');
  const network = classify({ loggedIn: false, error: 'network' });
  assert.equal(network, 'unconfirmed');
  const {result} = await run([network,network,network]);
  assert.equal(result, 'unconfirmed');
  assert.equal(scheduleAfter(result, 0).check, Infinity);
});
test('manual takeover interrupts retries and accounts are isolated', async () => {
  let stopped = false, calls = 0;
  const [first, second] = await Promise.all([
    verifySession(async () => { ++calls; return 'expired'; }, async () => { stopped = true; }, () => stopped),
    run(['ready']),
  ]);
  assert.equal(first, 'cancelled');
  assert.equal(calls, 1);
  assert.equal(second.result, 'ready');
});
test('background probe is single-shot, reuses session, and forwards only status and ticket', async () => {
  const results = [], requests = [], timers = new Set();
  const source = readFileSync(new URL('../src-tauri/src/dianxiaomi_probe.js', import.meta.url), 'utf8')
    .replace('__MPROFILE_ACCOUNT_KEY__', JSON.stringify('edge:Profile 1'));
  const context = vm.createContext({
    location: { origin: 'https://www.dianxiaomi.com' },
    document: { hidden: true },
    window: { __TAURI__: { event: { emit: async (_, payload) => results.push(JSON.parse(JSON.stringify(payload))) } } },
    AbortController,
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    async fetch(path, options) { requests.push({path,options}); return new Response(JSON.stringify({data:{shopMap:{},private:'not exported'}})); },
  });
  for (const ticket of ['a','b']) {
    await vm.runInContext(source.replace('__MPROFILE_BACKGROUND__', JSON.stringify(ticket)), context);
    assert.equal(timers.size, 0);
  }
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.credentials, 'include');
  assert.equal(requests[0].path, '/api/userIn.json');
  assert.deepEqual(results, ['a','b'].map(ticket => ({accountKey:'edge:Profile 1',loggedIn:true,error:null,ticket})));
});
