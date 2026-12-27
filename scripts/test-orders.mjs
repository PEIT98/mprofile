import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { prepare } from '../src/lib/orderSearch.ts'

test('order limits and free text', () => {
  for (const [orderSearchType, limit] of [['1', 1000], ['0', 30], ['2', 200]]) {
    const query = { searchType: 'orderId', orderSearchType, content: 'A， B \nC' }
    assert.equal(prepare(query).content, 'A,B,C')
    query.content = 'A '.repeat(limit)
    assert.equal(prepare(query).content.split(',').length, limit)
    assert.throws(() => prepare({ ...query, content: query.content + 'B' }))
    assert.equal(prepare({ ...query, searchType: 'sellerComment', content: 'hello, world' }).content, 'hello, world')
  }
})

export async function runSearch(json) {
  const script = readFileSync('src-tauri/src/dianxiaomi_orders.js', 'utf8')
  const query = { accountKey: 'test', searchType: 'orderId', orderSearchType: '1', content: 'A,B', pageNo: 2, requestId: 'xyz' }
  let result
  await vm.runInNewContext(script, {
    __MPROFILE_QUERY__: query, location: { origin: 'https://www.dianxiaomi.com' },
    URLSearchParams, AbortController, clearTimeout, setTimeout,
    window: { __TAURI__: { event: { emitTo(target, event, payload) {
      assert.equal(target, 'main')
      assert.equal(event, 'dxm-orders-xyz')
      assert.equal(payload.accountKey, 'test')
      result = payload
    } } } },
    fetch: async (url, { body, method, credentials }) => {
      assert.equal(url, '/api/package/searchPackage.json')
      assert.equal(method, 'POST')
      assert.equal(credentials, 'include')
      for (const [key, value] of Object.entries({pageSize:'300',pageNo:'2',content:'A,B',searchType:'orderId',orderSearchType:'1',shopId:'-1'})) {
        assert.equal(body.get(key), value)
      }
      return { ok: true, text: async () => JSON.stringify(json) }
    },
  })
  return result
}

test('map products and sibling remarks, keep zero prices and exclude customer details', async () => {
  const row = { shopPlatform: 'test', orderId: 'A', contactName: 'private', otherProductList: [],
    productList: [{ productCount: 2, price: 0, productImg: 'https://example.org/test.jpg', attrList: [{pName:'Size',pValue:'M'}] }],
    commentList: [{ content: 'test note', commentType: 'sys_picking', commentColor: '8E0075' }] }
  const result = await runSearch({code:0,data:{page:{list:[row],totalPage:2,totalSize:301}}})
  const [order] = result.rows
  assert.equal(result.pages, 2)
  assert.equal(order.products[0].price, '0')
  assert.equal(order.products[0].attrs[0], 'Size：M')
  assert.equal(order.comments[0].color, '8E0075')
  assert.equal(order.comments[0].picking, true)
  assert.equal(order.comments[0].content, 'test note')
  assert(!JSON.stringify(result).includes('private'))
  assert((await runSearch({ code: 401, msg: '登录失效' })).error)
})
