import test from 'node:test';
import assert from 'node:assert/strict';
import { readDxmCheck, saveDxmCheck, updateDxmState, displayDxmStatus } from '../src/lib/dianxiaomiStatus.ts';

const account = 'edge:Profile_大号';
const check = { status: 'logged_in', checkedAt: 1000 };
const initial = { last: null, phase: 'idle' };
const storage = () => {
  const map = new Map();
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), map };
};

test('closing a logged-in child keeps the green login result', () => {
  let state = updateDxmState(initial, { type: 'start' });
  state = updateDxmState(state, { type: 'result', check });
  state = updateDxmState(state, { type: 'closed' });
  assert.equal(displayDxmStatus(state), 'logged_in');
  assert.deepEqual(state.last, check);
});
test('closing during recheck or an uncertain result restores the last known result', () => {
  let state = updateDxmState(initial, { type: 'result', check });
  state = updateDxmState(state, { type: 'start' });
  assert.equal(displayDxmStatus(state), 'checking');
  state = updateDxmState(state, { type: 'closed' });
  assert.equal(displayDxmStatus(state), 'logged_in');
  state = updateDxmState(state, { type: 'unconfirmed' });
  assert.equal(displayDxmStatus(state), 'unconfirmed');
  assert.equal(displayDxmStatus(updateDxmState(state, { type: 'closed' })), 'logged_in');
});
test('reopening and explicitly detecting logout replaces the old login result', () => {
  let state = updateDxmState(initial, { type: 'result', check });
  state = updateDxmState(state, { type: 'start' });
  state = updateDxmState(state, { type: 'result', check: { status: 'logged_out', checkedAt: 2000 } });
  assert.equal(displayDxmStatus(updateDxmState(state, { type: 'closed' })), 'logged_out');
});
test('no definite result remains unknown on close', () => {
  assert.equal(displayDxmStatus(updateDxmState(updateDxmState(initial, { type: 'start' }), { type: 'closed' })), 'unknown');
});
test('last result survives card remount and app restart, isolated by account', () => {
  const store = storage();
  saveDxmCheck(account, { ...check, privateData: 'must not be persisted' }, store);
  assert.deepEqual(readDxmCheck(account, store), check);
  assert.equal(displayDxmStatus({ last: readDxmCheck(account, store), phase: 'idle' }), 'logged_in');
  assert.equal(readDxmCheck('edge:Profile_小号', store), null);
  assert.equal(readDxmCheck('chrome:Profile_大号', store), null);
  assert.equal([...store.map.values()][0], JSON.stringify(check));
});
