import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyOrganization, normalizeOrganization, setEdgeDisplayName, displayNameFor, matchesProfile, setAccountStyle } from '../src/lib/organization.ts'
import { parseBackup } from '../src/lib/settingsBackup.ts'
import { profileKey } from '../src/lib/profileOrder.ts'

const account = Object.freeze({ browser: 'Edge', id: 'Default', name: '个人', user_email: 'user@example.com', running_status: 'running' })
const key = profileKey(account)
test('signed-in and running Edge Default uses a local alias without changing the profile', () => {
  const saved = setEdgeDisplayName(emptyOrganization(), key, '  主店  ')
  const style = saved.accounts[key]
  assert.equal(displayNameFor(account, style), '主店')
  assert.equal(profileKey(account), 'edge:Default')
  assert.equal(account.name, '个人')
  assert.equal(displayNameFor({ ...account, browser: 'Chrome' }, style), '个人')
  assert.equal(displayNameFor({ ...account, name: 'Edge 新名称' }, style), '主店')
  for (const q of ['个人', '主店', 'USER@']) assert.equal(matchesProfile(account, style, q), true)
})
test('two signed-in Edge profiles keep independent display names through restart and backup', () => {
  const other = 'edge:Profile 2'
  let org = setEdgeDisplayName(emptyOrganization(), key, '主店')
  org = setEdgeDisplayName(org, other, '小店')
  org = normalizeOrganization(JSON.parse(JSON.stringify(org)))
  const restored = parseBackup({ format:'mprofile-settings', version:1, organization:org, order:[key,other], dock:{enabled:true,pinned:false,alwaysOnTop:false}, dockPosition:null, launchAtLogin:true, autoCheckUpdates:false })
  assert.equal(restored.organization.accounts[other].displayName, '小店')
  assert.equal(restored.organization.accounts[key].displayName, '主店')
  assert.deepEqual(restored.order,[key,other])
})
test('renaming and restoring preserve group, icon, color and Dianxiaomi', () => {
  const style = { groupId:'shop', icon:'⭐', color:'#009926', dianxiaomi:true }
  const org = setAccountStyle({groups:[{id:'shop',name:'店铺',collapsed:false}],accounts:{}}, key, style)
  const renamed = setEdgeDisplayName(org, key, '大号')
  assert.deepEqual(renamed.accounts[key], { ...style, displayName:'大号' })
  const restored = setEdgeDisplayName(renamed, key, null)
  assert.deepEqual(restored.accounts[key],style)
  assert.equal(displayNameFor(account, restored.accounts[key]), '个人')
})
test('invalid names and non-Edge keys are rejected', () => {
  for (const name of ['   ', 'ab\ncd', 'x'.repeat(65)]) assert.throws(() => setEdgeDisplayName(emptyOrganization(),key,name))
  assert.throws(() => setEdgeDisplayName(emptyOrganization(),'chrome:Default','主店'))
})
