import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeOrganization, removeGroup, renameAccount, removeAccount, setAccountStyle, defaultStyle, imageIcon } from '../src/lib/organization.ts'
import { parseBackup } from '../src/lib/settingsBackup.ts'
const account = 'edge:Profile 1'
const group = { id: 'work', name: '工作', collapsed: true }
const layout = { groups: [group], accounts: { [account]: { groupId: 'work', color: '#2563eb', icon: '店' } } }
test('account style survives rename and group deletion does not remove profiles', () => {
  let org = normalizeOrganization(layout)
  assert.equal(org.groups[0].collapsed, true)
  org = renameAccount(org, account, 'edge:Profile_大号')
  assert.equal(org.accounts[account], undefined)
  assert.equal(org.accounts['edge:Profile_大号'].icon, '店')
  org = removeGroup(org, 'work')
  assert.equal(org.groups.length, 0)
  assert.equal(org.accounts['edge:Profile_大号'].groupId, null)
  assert.equal(org.accounts['edge:Profile_大号'].color, '#2563eb')
  org = removeAccount(org, 'edge:Profile_大号')
  assert.deepEqual(org.accounts, {})
})
test('validation keeps browser identities separate and rejects unsafe icons', () => {
  const org = normalizeOrganization({ groups: [group], accounts: {
    [account]: { groupId: 'missing', color: 'url(bad)', icon: '<x>' },
    'chrome:Profile 1': { groupId: 'work', color: '#FFAA00', icon: '⭐' },
    'bad:key': { groupId: 'work', icon: 'x' },
  } })
  assert.deepEqual(org.accounts[account], defaultStyle)
  assert.equal(org.accounts['chrome:Profile 1'].color, '#ffaa00')
  assert.equal(org.accounts['bad:key'], undefined)
  assert.equal(imageIcon('data:image/svg+xml;base64,AAAA'), false)
  assert.equal(imageIcon('data:image/png;base64,AAAA'), true)
  assert.equal(setAccountStyle(org, account, {groupId:'work', color:'#000000', icon:'店'}).accounts[account].groupId, 'work')
})
test('backup round trips allowed settings, ignores unrecognized credentials', () => {
  const data = {
    format: 'mprofile-settings', version: 1, exportedAt: '2026-12-27',
    organization: layout, order: [account, account, 'chrome:Default'],
    dock: { enabled: true, pinned: false, alwaysOnTop: true },
    dockPosition: { edge_x: -1920, y: 100, left: true },
    launchAtLogin: true, autoCheckUpdates: false, cookies: 'should-not-copy',
  }
  const parsed = parseBackup(data)
  assert.equal(parsed.cookies, undefined)
  assert.deepEqual(parsed.order, [account, 'chrome:Default'])
  assert.deepEqual(parsed.organization, layout)
  assert.deepEqual(parsed.dockPosition, data.dockPosition)
  assert.deepEqual(parseBackup(JSON.parse(JSON.stringify(parsed))), parsed)
  assert.throws(() => parseBackup({ version: 1 }))
  assert.throws(() => parseBackup({ ...data, dockPosition: {edge_x: 1e9, y:0,left:true} }))
})
