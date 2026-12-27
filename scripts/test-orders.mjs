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

export async function runSearch(json, options = {}, expected = {}) {
  const script = readFileSync('src-tauri/src/dianxiaomi_orders.js', 'utf8')
  const query = { accountKey: 'test', searchType: 'orderId', orderSearchType: '1', content: 'A,B', pageNo: 2, requestId: 'xyz', ...options }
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
      for (const [key, value] of Object.entries({pageSize:'300',pageNo:'2',content:'A,B',searchType:'orderId',orderSearchType:'1',shopId:'-1', ...expected})) {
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

import { readPicking, changeTags, tagsFor, encodePicking, parseInput } from '../src/lib/picking.ts'
import { stateNames, orderStateLabel } from '../src/lib/orderSearch.ts'

test('editable GZ tags use original product indexes, one parent and no empty template', async () => {
  const id = '123456789012345678', child = '123456789012345679'
  const raw = '[参数]' + JSON.stringify([{[id]:{0:[{name:'1234567890123456789',state:'ok'}]},OLD:{1:[{name:'产品备注',remark:'legacy'}]}}]) + '[参数]\n\npack'
  const page = await runSearch({code:0,data:{page:{list:[{
    idStr:id, parentId:id, orderState:'shipped', countryCN:'国家', agentProviderName:'物流', trackingNumber:'T1',
    orderId:'NEW', productList:[{}], commentList:[{commentType:'sys_picking',content:raw,commentColor:'8E0075'}],
    subOrderList:[{idStr:child,orderId:'OLD',productList:[{},{}]}]
  }]}}})
  const row = page.rows[0]
  assert.deepEqual([stateNames[row.state], row.country, row.shipping, row.tracking], ['发货成功','国家','物流','T1'])
  const draft = readPicking(row)
  const [first,second,third] = row.products
  assert.equal(draft.other,'pack')
  assert.equal(draft.color,'8E0075')
  assert.equal(tagsFor(draft,first)[0].name, '1234567890123456789')
  assert.equal(tagsFor(draft,third)[0].remark,'legacy')
  const next = changeTags(draft,second,[parseInput('blue')])
  const content = encodePicking({...next,other:'new'},row.products)
  const obj = JSON.parse(content.split('[参数]')[1])[0]
  assert.equal(obj[id][0][0].state,'ok')
  assert.equal(obj[child][0][0].remark,'blue')
  assert.equal(obj.OLD[1][0].remark,'legacy')
  assert.ok(content.endsWith('\n\nnew'))
  const blank = readPicking({...row,comments:[]})
  assert.equal(encodePicking(changeTags(blank,first,[]),row.products),'')
  assert.equal(encodePicking({...blank,other:'only'},row.products),'only')
})

test('save only sys_picking with one form POST, report failures without retry', async () => {
  const script = readFileSync('src-tauri/src/dianxiaomi_picking.js','utf8')
  for (const code of [0,400]) {
    let calls = 0, reply, sent
    const args = { packageId:'123456789012345678', content:'产品 & +\n配货', color:'8E0075', requestId:'test', accountKey:'edge:test' }
    await vm.runInNewContext(script, {
      __MPROFILE_QUERY__: args, location: {origin:'https://www.dianxiaomi.com'}, URLSearchParams, AbortController, setTimeout, clearTimeout,
      window:{__TAURI__:{event:{emitTo(target, event, payload){ reply = payload }}}},
      fetch:async (url,options) => {
        calls++
        sent = {url,method:options.method,form:Object.fromEntries(options.body)}
        return {ok:true,json:async()=>({code})}
      }
    })
    assert.equal(calls,1)
    assert.deepEqual(sent,{url:'/api/dxmPackageComment/add.json',method:'POST',form:{
      packageId:args.packageId, content:args.content, color:args.color, commentType:'sys_picking', history:''
    }})
    assert.equal(reply.saved,code===0)
  }
})

test('sellerComment includes both voided rows, refund products and normal approved rows', async () => {
  const list = [
    {id:'123',orderState:'refound',isVoided:1,productList:[],cancelProductList:[{productName:'cancelled'}]},
    {id:'456',orderState:'approved',isVoided:'1',productList:[{productName:'active'},{}]},
  ]
  const options = {searchType:'sellerComment',orderSearchType:'0',content:'1234567890123456789',pageNo:1}
  const page = await runSearch({code:0,data:{page:{list,totalSize:2}}},options,{
    ...options,pageNo:'1',pageSize:'100',isVoided:'-1',isRemoved:'-1',isSearch:'1',
    isFree:'-1',isBatch:'-1',orderField:'order_create_time',
  })
  assert.equal(page.rows.length,2)
  assert.equal(orderStateLabel(page.rows[0]),'已退款')
  assert.equal(page.rows[0].products[0].name,'cancelled')
  assert.equal(page.rows[0].products[0].index,0)
  assert.equal(orderStateLabel(page.rows[1]),'已搁置')
  assert.equal(page.rows[1].products.length,2)
  assert.equal(orderStateLabel({state:'approved',voided:false}),'待处理')
})
