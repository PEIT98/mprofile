import test from 'node:test'
import assert from 'node:assert/strict'
import { appendProfiles, moveVisibleProfile, orderProfiles, profileKey, renameProfileKey } from '../src/lib/profileOrder.ts'

const chrome = { browser: 'Chrome', id: 'Default' }
const personal = { browser: 'Edge', id: 'Default' }
const small = { browser: 'Edge', id: 'Profile 2' }
const large = { browser: 'Edge', id: 'Profile_大号' }
const main = { browser: 'Edge', id: 'Profile_主账号' }
const profiles = [chrome, personal, small, large, main]
const keys = profiles.map(profileKey)

test('drag order survives refresh, new profiles append, browser identities are independent', () => {
  const order = appendProfiles([], profiles)
  const moved = moveVisibleProfile(order, order, keys[3], keys[0])
  assert.deepEqual(orderProfiles([...profiles].reverse(), moved), [large, chrome, personal, small, main])
  const newProfile = { browser: 'Edge', id: 'New' }
  assert.deepEqual(appendProfiles(moved, [newProfile, ...profiles]), [...moved, profileKey(newProfile)])
  assert.deepEqual(appendProfiles(moved, [large]), moved)
  assert.notEqual(profileKey(chrome), profileKey(personal))
  assert.deepEqual(orderProfiles(profiles, JSON.parse(JSON.stringify(moved))), [large, chrome, personal, small, main])
})

test('filtered drag preserves hidden browser and search positions', () => {
  const visible = [keys[1], keys[3], keys[4]]
  assert.deepEqual(moveVisibleProfile(keys, visible, keys[4], keys[1]),
    [keys[0], keys[4], keys[2], keys[1], keys[3]])
  assert.deepEqual(moveVisibleProfile(keys, visible, keys[1], keys[4]),
    [keys[0], keys[3], keys[2], keys[4], keys[1]])
  assert.equal(moveVisibleProfile(keys, visible, keys[1], keys[2]), keys)
})

test('renaming retains the arranged position and avoids duplicate entries', () => {
  const newKey = profileKey({ browser: 'edge', id: 'Profile_重命名' })
  const renamed = renameProfileKey([...keys, newKey], keys[3], newKey)
  assert.deepEqual(renamed, [keys[0], keys[1], keys[2], newKey, keys[4]])
})
