import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { prepare, orderTotal } from '../src/lib/orderSearch.ts'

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

export async function runSearch(json, options = {}, expected = {}, exact = false) {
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
      const browsing = query.filters?.mode === 'list'
      assert.equal(url, browsing ? '/api/package/list.json' : '/api/package/searchPackage.json')
      assert.equal(method, 'POST')
      assert.equal(credentials, 'include')
      if (exact) assert.deepEqual([...body], Object.entries(expected))
      for (const [key, value] of Object.entries({pageSize:browsing?'100':'300',pageNo:'2',...(!browsing && {content:'A,B',searchType:'orderId',orderSearchType:'1',shopId:'-1'}), ...expected})) {
        assert.equal(body.get(key), value)
      }
      return { ok: true, text: async () => JSON.stringify(json) }
    },
  })
  return result
}

test('order total uses the parent amount and currency, including zero', async () => {
  const list = [
    { id: '123', orderAmount: 65.98, orderUnit: 'USD', subOrderList: [{ id: '124', orderAmount: 25 }] },
    { id: '125', orderAmount: 0, orderUnit: 'MXN' },
    { id: '126', orderAmount: '32.5', orderUnit: 'AUD' },
    { id: '127', orderUnit: 'USD' },
  ]
  const { rows } = await runSearch({ code: 0, data: { page: { list } } })
  assert.deepEqual(Array.from(rows, orderTotal), ['USD 65.98', 'MXN 0.00', 'AUD 32.50', '—'])
})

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

import { readPicking, pickingMark, pickingQueue, changeTags, tagsFor, encodePicking, parseInput } from '../src/lib/picking.ts'
import { stateNames, orderStateLabel, markShipped, showOrderActions } from '../src/lib/orderSearch.ts'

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

test('picking mark reflects the live note or product tags and clears with the last entry', () => {
  const product = {packageId:'123', orderId:'OLD', index:0}
  const mark = draft => pickingMark(draft, [product])
  const blank = readPicking({packageId:'123',hasParent:true,comments:[]})
  assert.equal(mark(blank),'无')
  assert.equal(mark({...blank,other:'  ',color:'8E0075'}),'无')
  assert.equal(mark({...blank,other:'check size'}),'拣')
  const item = changeTags(blank,product,[parseInput('1234567890123456789')])
  assert.equal(mark(item),'拣')
  assert.equal(mark(changeTags(item,product,[])),'无')
  assert.equal(mark(changeTags(blank,product,[parseInput('gift')])),'拣')
  assert.equal(mark(changeTags(blank,product,[{name:'产品备注',remark:' '}])),'无')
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

test('merged items keep separate package keys, one picking note, original image and timestamps', async () => {
  const img = 'https://example.org/large.jpg'
  const parent = { id:'100', parentId:'100', orderId:'A', orderCreateTimeStr:'2026-01-01 09:00',
    approvedTime:1767229200000, latestDeliveryDateStr:'2026-01-09 12:00',
    productList:[{id:'10',productImg:'https://example.org/s.jpg',oriProductImg:img}],
    commentList:[{packageId:'100',commentType:'sys_picking',content:'shared'}],
    subOrderList:[
      {id:'101',parentId:'100',orderId:'A',productList:[{id:'10'}]},
      {id:'102',parentId:'100',orderId:'B',productList:[{id:'20'}]},
    ] }
  const page = await runSearch({code:0,data:{page:{list:[parent,parent.subOrderList[0]]}}})
  assert.equal(page.rows.length,1)
  const [row] = page.rows
  assert.equal(row.childCount,2)
  assert.equal(row.products.length,3)
  assert.equal(row.products[0].original,img)
  assert.equal(row.times.map(t=>t.time).join(','),'2026-01-01 09:00,2026-01-01 09:00,2026-01-09 12:00')
  const draft = changeTags(readPicking(row),row.products[1],[parseInput('child note')])
  assert.equal(tagsFor(draft,row.products[0]).length,0)
  assert.equal(tagsFor(draft,row.products[1])[0].remark,'child note')
  assert.equal(row.packageId,'100')
  assert.equal(draft.other,'shared')
})

test('successive blur snapshots are written in sequence, never in parallel',async () => {
  const written = []
  let release
  const first = new Promise(resolve => { release = resolve })
  const send = pickingQueue(async value=>{
    written.push(value)
    await first
  },assert.fail)
  const complete=send('first')
  void send('first + child')
  void send('first + child + color')
  assert.deepEqual(written,['first'])
  release()
  await complete
  assert.deepEqual(written,['first','first + child + color'])
})

test('label uses parent auth and package, while submission only follows commitPlatformTime', async () => {
  const page = await runSearch({code:0,data:{page:{list:[
    {idStr:'123456789012345678',authIdStr:'112233445566778',commitPlatformTimeStr:'2026-01-02 12:34',
      subOrderList:[{id:'456',parentId:'123456789012345678',authId:'888'}]},
    {idStr:'124',authId:'321',approvedTime:1767229200000,commitPlatformTime:null},
    {idStr:'125',authId:'0',commitPlatformTime:1767229200000}
  ]}}})
  const [parent, approved, missing] = page.rows
  assert.equal(parent.packageId,'123456789012345678')
  assert.equal(parent.authId,'112233445566778')
  assert.equal(parent.submitted,true)
  assert.equal(approved.authId,'321')
  assert.equal(approved.submitted,false)
  assert.equal(missing.authId,'')
  assert.equal(missing.submitted,true)
})

test('only active allocated_has rows offer shipment, update the confirmed package in place', () => {
  const row = { packageId:'123456789012345678', state:'allocated_has', voided:false, removed:false }
  assert.equal(showOrderActions(row),true)
  for (const state of ['paid','approved','processed','allocated_out','shipped','refound','']) {
    assert.equal(showOrderActions({...row,state}),false)
  }
  assert.equal(showOrderActions({...row,voided:true}),false)
  assert.equal(showOrderActions({...row,removed:true}),false)
  const second = {...row,packageId:'222'}
  const page = markShipped({rows:[row,second], total:2, pages:1},row.packageId)
  assert.equal(orderStateLabel(page.rows[0]),'发货成功')
  assert.equal(showOrderActions(page.rows[0]),false)
  assert.equal(page.rows[1],second)
  assert.equal(orderStateLabel(page.rows[1]),'待打单有货')
})

test('shipGoods posts one packageId, accepts code 0 with null data, never retries', async () => {
  const script = readFileSync('src-tauri/src/dianxiaomi_ship.js','utf8')
  const args = {accountKey:'edge:Mock',packageId:'123456789012345678',requestId:'test'}
  for (const [json,shipped,uncertain] of [
    [{code:0,msg:'发货成功！',msgCode:null,data:null},true,false],
    [{code:1,msg:'模拟失败'},false,false],
    [{msg:'缺少状态码'},false,true],
    [null,false,true],
  ]) {
    const calls = []
    let reply
    await vm.runInNewContext(script,{
      __MPROFILE_QUERY__:args, location:{origin:'https://www.dianxiaomi.com'},
      URLSearchParams, AbortController, clearTimeout, setTimeout,
      fetch: async (url,options) => {
        calls.push([url, options.method, options.credentials, options.body.toString()])
        if (!json) throw Error('offline')
        return {ok:true, json:async()=>json}
      },
      window:{__TAURI__:{event:{emitTo(target,event,payload){
        assert.equal(target,'main')
        assert.equal(event,'dxm-orders-test')
        reply = payload
      }}}},
    })
    assert.deepEqual(calls,[['/api/package/shipGoods.json','POST','include','packageId='+args.packageId]])
    assert.equal(reply.packageId,args.packageId)
    assert.equal(reply.accountKey,args.accountKey)
    assert.equal(reply.shipped,shipped)
    assert.equal(reply.uncertain,uncertain)
  }
})

import { dateRange, defaults, mergePage, groupFilters, savedGroupFilters, readPageSize, savePageSize, nextSort, compareRows, locatePage } from '../src/lib/orderDesk.ts'

test('desk list forwards group, country, sort, shop and inclusive date boundaries', async () => {
  const today = new Date(2026, 11, 28)
  const dates = { startTime: '2026-09-30', endTime: '2026-12-28' }
  assert.deepEqual(dateRange('-1', today), { startTime: '', endTime: '' })
  assert.deepEqual(dateRange('shipped', today), dates)
  assert.deepEqual(dateRange('paid', today), { startTime: '', endTime: '' })
  const filters = { ...defaults, ...dates, state:'shipped', country:'CA', shopId:'111', ascending:true, orderField:'order_timeout_time' }
  const result = await runSearch({ code: 0, data: {page:{list:[{id: '100', orderTimeoutTime:12345}]}} }, { filters, content:'' },
    { ...dates, country:'CA', state:'shipped', commitPlatform:'success', shopId:'111', isSearch:'0', orderField:'order_timeout_time', orderId:'', authId:'-1' })
  assert.equal(result.rows[0].order_timeout_time, 12345)
})

test('per-group page sizes survive restart, isolate searches and reject bad preferences', async () => {
  const data = new Map()
  const storage = { getItem:key=>data.get(key) ?? null, setItem:(key,value)=>data.set(key,value) }
  assert.equal(savedGroupFilters('-1',storage).pageSize,300)
  assert.equal(savedGroupFilters('paid',storage).pageSize,100)
  for (const size of [20,50,100,200,300]) {
    assert.ok(savePageSize('paid',size,storage))
    assert.equal(savedGroupFilters('paid',storage).pageSize,size)
  }
  assert.ok(savePageSize('-1',100,storage))
  assert.ok(savePageSize('search',20,storage))
  assert.ok(savePageSize('shipped',50,storage))
  assert.equal(savePageSize('-1',999,storage),false)
  const snapshot = JSON.parse(JSON.stringify(Object.fromEntries(data)))
  const reopened = { getItem:key=>snapshot[key] ?? null }
  assert.equal(savedGroupFilters('paid',reopened).pageSize,300)
  assert.equal(savedGroupFilters('shipped',reopened).pageSize,50)
  assert.equal(savedGroupFilters('approved',reopened).pageSize,100)
  assert.equal(readPageSize('search',300,reopened),20)
  assert.equal(savedGroupFilters('-1',{getItem:()=> '999'}).pageSize,300)
  assert.equal(savedGroupFilters('paid',{getItem:()=> {throw Error()}}).pageSize,100)
  const filters = { ...defaults, ...savedGroupFilters('-1',reopened) }
  assert.equal(filters.pageSize,100)
  const result = await runSearch({code:0,data:{page:{list:[]}}},{filters},
    {pageSize:'100',orderField:'order_create_time',isSearch:'1',startTime:'',endTime:''})
  assert.ok(result.rows,result.error)
})

test('all orders matches the browser form after switching groups, paging and returning from search', async () => {
  const shipped = { ...defaults, ...groupFilters('shipped'), shopId: '111' }
  const all = { ...shipped, ...groupFilters('-1') }
  assert.equal(all.startTime, '')
  assert.equal(all.endTime, '')
  assert.equal(all.pageSize, 300)
  const page = { code: 0, data: { page: { list: [{ id: '123' }] } } }
  const browser = {
    pageNo:'1', pageSize:'300', shopId:'111', state:'', platform:'', isSearch:'1', searchType:'orderId',
    authId:'-1', startTime:'', endTime:'', country:'', orderField:'order_create_time',
    isVoided:'-1', isRemoved:'-1', ruleId:'-1', sysRule:'', applyType:'', applyStatus:'',
    printJh:'-1', printMd:'-1', commitPlatform:'', productStatus:'', jhComment:'-1', storageId:'0',
    isOversea:'-1', isFree:'-1', isBatch:'-1', history:'', custom:'-1', timeOut:'0',
    refundStatus:'0', buyerAccount:'', forbiddenStatus:'-1', forbiddenReason:'0', behindTrack:'-1',
    orderId:'', axios_cancelToken:'true',
  }
  const search = { ...all, mode:'search', pageSize:100, ascending:false, orderField:'order_pay_time' }
  const searched = await runSearch(page, { filters:search }, { pageSize:'100', shopId:'111', startTime:null, endTime:null })
  assert.ok(searched.rows, searched.error)
  for (const [filters, pageNo] of [[all,1],[all,2],[{...all,shopId:'222'},1],[{...search,...groupFilters('-1')},1]]) {
    const result = await runSearch(page, { filters, content:'', pageNo },
      { ...browser, pageNo:String(pageNo), shopId:filters.shopId }, true)
    assert.ok(result.rows, result.error)
    assert.equal(result.pageSize, 300)
  }
  const manual = { ...all, country:'CA', pageSize:50, orderField:'sku', ascending:true }
  const result = await runSearch(page, { filters:manual, pageNo:1, content:'' },
    { ...browser, country:'CA', pageSize:'50', orderField:'sku', isSearch:'0' }, true)
  assert.ok(result.rows, result.error)
})

test('desk merges three independent cursors across pages and retains each account', async () => {
  const keys = ['a','b','c']
  const input = keys.map(key => ({key, page:1, offset:0}))
  const read = async (key, page) => {
    const times = {a:[[10,9],[8,1]], b:[[7,5]], c:[[6,4]]}[key]
    return { rows:times[page-1].map(order_pay_time => ({packageId:'same',order_pay_time})), pages:times.length, total:2*times.length }
  }
  const descending = { ...defaults, ascending:false }
  const a = await mergePage(input, descending, read, 4)
  assert.deepEqual(a.hits.map(h=>h.key), ['a','a','a','b'])
  assert.equal(a.total, 8)
  const b = await mergePage(a.next, descending, read, 4)
  assert.deepEqual(b.hits.map(h=>h.row.order_pay_time), [6,5,4,1])
  assert.equal(b.more, false)
  const partial = await mergePage(input, descending, (k,p)=> k==='a' ? Promise.reject(Error('offline')) : read(k,p))
  assert.equal(partial.errors[0].key, 'a')
  assert.equal(partial.hits.length, 4)
})

test('desk catalog projects only shop labels and order counts', async () => {
  const source = readFileSync('src-tauri/src/dianxiaomi_catalog.js','utf8')
  let result
  await vm.runInNewContext(source, {
    __MPROFILE_QUERY__: { accountKey:'a', requestId:'x' }, location:{origin:'https://www.dianxiaomi.com'},
    URLSearchParams, AbortController, setTimeout, clearTimeout,
    fetch: async (url, opts) => {
      if (url === '/api/package/getCountNum.json') {
        assert.equal(opts.method, 'POST')
        assert.deepEqual(Object.fromEntries(opts.body), { state:'processed',storageId:'0',isOversea:'0',commitPlatform:'',axios_cancelToken:'true' })
        return {ok:true,json:async()=>({code:0,data:{applySuccessNum:2259,applyFailNum:69,extra:'private'}})}
      }
      if (url === '/api/shopGroup/getList.json?type=1&platform=') {
        assert.equal(opts.method,'GET')
        return {ok:true,json:async()=>({code:0,data:{code:0,shopGroupList:[{idStr:'123456789012345678',shopIds:'11,12',name:'UK',extra:'private'}]}})}
      }
      const user = url === '/api/userIn.json'
      if (!user) {
        assert.equal(url,'/api/package/getStateCount.json')
        assert.equal(opts.body.get('getType'),'')
      }
      assert.equal(opts.method, user?'GET':'POST')
      const data = user ? {account:'a', shopMap:{11:{id:11,name:'test',extra:'private'},12:{isDel:1}}}
        : {orderCount:{paidCount:23,commitSuccessNum:0,extra:'private'}}
      return {ok:true, json:async()=>({code:0,data})}
    },
    window:{__TAURI__:{event:{emitTo:(_t,_e,p)=>{result=p}}}},
  })
  assert.equal(result.shops.length,1)
  assert.equal(result.shops[0].id,'11')
  assert.equal(result.counts.applySuccessNum,2259)
  assert.equal(result.counts.applyFailNum,69)
  assert.deepEqual(JSON.parse(JSON.stringify(result.shopGroups)),[{id:'123456789012345678',shopIds:['11','12'],name:'UK'}])
  assert.equal(result.counts.paidCount,23)
  assert.equal(result.counts.commitSuccessNum,0)
  assert(!JSON.stringify(result).includes('private'))
})

test('desk list group presets keep distinct shipping outcomes and platform flags', async () => {
  for (const [key, expected, label] of [
    ['-1', { pageSize:'300', startTime:'', endTime:'', state:'', isVoided:'-1', isRemoved:'-1', isFree:'-1', isBatch:'-1', orderField:'order_create_time', isSearch:'1' }],
    ['processed', { state:'processed', applyStatus:'success', isOversea:'0' }],
    ['allocated_has', { state:'allocated_has', isFree:'0', isBatch:'0', orderField:'order_timeout_time', isSearch:'0' }],
    ['allocated_out', { state:'allocated_out', isFree:'0', isBatch:'0', orderField:'order_timeout_time', isSearch:'0' }],
    ['ship_failed', { state:'shipped', commitPlatform:'fail', behindTrack:'0', isFree:'-1', isBatch:'-1', orderField:'order_pay_time', isSearch:'0' }, '发货失败'],
    ['shipped', { state:'shipped', commitPlatform:'success', behindTrack:'-1', isFree:'-1', isBatch:'-1', orderField:'shipped_time', isSearch:'1' }, '发货成功'],
    ['risk_control', { state:'risk_control', orderField:'order_create_time', isSearch:'0' }, '风控中'],
    ['refound', { state:'refound', orderField:'refunded_time', isSearch:'1', isFree:'-1', isBatch:'-1' }, '已退款'],
    ['voided', { state:'', isVoided:'1', isRemoved:'0', orderField:'id', isSearch:'1' }, '已搁置'],
  ]) {
    const filters = { ...defaults, ...groupFilters(key) }
    const page = await runSearch({code:0,data:{page:{list:[{ id:'23',orderState:expected.state }]}}}, { filters, content:'' }, expected)
    assert.ok(page.rows, key + ': ' + page.error)
    if (label) assert.equal(orderStateLabel(page.rows[0]), label)
    assert.equal(showOrderActions(page.rows[0]), key === 'allocated_has')
  }
  for (const state of ['allocated_has','allocated_out']) {
    const filters = groupFilters(state)
    const soon = {order_timeout_time: 1798000000000}, later = {order_timeout_time: 1798003600000}
    assert.ok(compareRows(soon,later,filters) < 0)
    assert.ok(compareRows(later,{order_timeout_time:0},filters) < 0)
    assert.ok(compareRows(soon,later,{...filters,ascending:false}) > 0)
  }
  const order = groupFilters('voided')
  assert(compareRows({id:'220111329261322034'}, {id:'220111329261322035'}, order) > 0)
})

test('one pager merges accounts across repeated timestamps, direct jumps and a short last page', async () => {
  const input = ['a','b','c'].map(key => ({ key, page:1, offset:0 }))
  const data = Object.fromEntries(input.map(({key},i)=>[key,Array.from({length:[123,74,8][i]},(_,n)=>({
    id:key+n,order_pay_time:500-Math.floor(n*(i+1)/2),
  }))]))
  const expected = Object.values(data).flat().sort((a,b)=>b.order_pay_time-a.order_pay_time)
  for (const pageSize of [20, 50, 100, 200, 300]) {
    const filters = { ...defaults, pageSize, ascending:false }
    const read = async (key,page) => {
      const all = data[key]
      return {rows:all.slice((page-1)*pageSize,page*pageSize),total:all.length,pageSize,pages:Math.ceil(all.length/pageSize)}
    }
    const first = await mergePage(input,filters,read)
    assert.equal(first.total,205)
    for (let n = Math.ceil(first.total/pageSize); n >= 1; n--) {
      const cursors = await locatePage(first.next,filters,read,n)
      const current = await mergePage(cursors,filters,read)
      assert.deepEqual(current.hits.map(h=>h.row.id),expected.slice((n-1)*pageSize,n*pageSize).map(r=>r.id))
    }
  }
})

import { pickingEdits, pickingChanges, withPicking } from '../src/lib/batchPicking.ts'

test('batch picking preserves product data and scopes changes to each profile and parent', () => {
  const block = '[参数][{"338":{"0":[{"name":"5127924492137056247","remark":"  keep  "}]}}][参数]'
  const hit = (key, packageId, content = '') => ({key, row:{packageId, hasParent:true,
    comments:[{packageId, picking:true, content, color:'009926'}, {picking:false,content:'unrelated'}]}})
  const edits = pickingEdits([hit('A','333',block+'\n\nold'),hit('B','333'),hit('A','222'),hit('A','333'), hit('B','444','[参数]bad')])
  assert.equal(edits.length,4)
  assert.equal(edits[0].text,'old')
  assert.equal(pickingChanges(edits).count,0)
  edits.forEach((e,i)=>{e.text=['','other','99','blocked'][i]})
  edits[2].color='8E0075'
  const {groups,clears} = pickingChanges(edits)
  assert.equal(clears,1)
  assert.deepEqual(groups.get('A'),[{packageId:'333',content:block,color:'009926'},{packageId:'222',content:'99',color:'8E0075'}])
  assert.deepEqual(groups.get('B'),[{packageId:'333',content:'other',color:'009926'}])
  const row = withPicking(edits[0].row,groups.get('A')[0])
  assert.equal(row.comments[1].content,'unrelated')
  assert.equal(readPicking(row).other,'')
  edits[0].saved=true
  assert.equal(pickingChanges(edits).groups.get('A').length,1)
  edits[2].text='[参数]'
  assert.throws(()=>pickingChanges(edits))
})

test('batch picking posts ordered repeated fields once, trusts only acknowledged ids', async () => {
  const script = readFileSync('src-tauri/src/dianxiaomi_batch_picking.js','utf8')
  const ids = ['220111329270292336','220111329270790286','220111329271428792']
  const items = ids.map((packageId,i)=>({packageId,content:['1 & +\n行','','88'][i],color:['009926','009926','8E0075'][i]}))
  let calls=0, reply
  const run = async code => vm.runInNewContext(script,{
    __MPROFILE_QUERY__:{items,accountKey:'edge:A',requestId:'test'}, location:{origin:'https://www.dianxiaomi.com'},
    URLSearchParams, AbortController, setTimeout, clearTimeout,
    window:{__TAURI__:{event:{emitTo(target,event,payload){reply=payload}}}},
    fetch:async (url,options)=>{
      calls++
      assert.equal(url,'/api/dxmPackageComment/batchUpdateComment.json')
      assert.equal(options.method,'POST')
      assert.deepEqual([...options.body],['packageId','content','color'].flatMap(k=>items.map(item=>[k,item[k]])))
      return {ok:true,text:async()=>JSON.stringify({code:0,data:{code,bor:{
        successList:[{id:ids[2]}],failList:[{id:ids[0],msg:'拒绝'}]}}})}
    }
  })
  await run(0)
  assert.equal(calls,1)
  assert.equal(reply.accountKey,'edge:A')
  assert.equal(reply.results[0].message,'拒绝')
  assert.equal(reply.results[1].saved,false)
  assert.equal(reply.results[2].saved,true)
  await run(1)
  assert.equal(calls,2)
  assert.ok(reply.error)
  assert.equal(reply.results,undefined)
})

import { contactEntries, editContact, contactBatches, contactLabels, runContactJobs, applyContactResult } from '../src/lib/batchContacts.ts'

test('contact plane fills only its column, preserving phone vs mobile and skipping unchanged rows', async () => {
  const list = ['900719925474090012','900719925474090013','900719925474090014','900719925474090015'].map((id,i) => ({
    id, orderId:'external-'+i, packageNumber:'XM'+i, orderState:i===3?'approved':'paid',
    dxmPackageAddr: { id, ...Object.fromEntries(Object.keys(contactLabels).map(k => [k,k+i])),
      phoneNumber:'010'+i, mobile:'020'+i, country:'CA', address2:i===1 ? null : 'unit '+i, other:'not-projected' },
  }))
  const {rows} = await runSearch({code:0,data:{page:{list}}})
  assert(!JSON.stringify(rows).includes('not-projected'))
  const entries = contactEntries(Array.from(rows,(row,i)=>({key:i===2?'B':'A',row})))
  assert.equal(entries[1].contact.address2,'')
  assert.equal(contactBatches(entries).count,0)
  for (const k of Object.keys(contactLabels)) {
    const value = k==='country'?'US':'sample'
    const filled = editContact(entries,k,value)
    filled.forEach((e,i)=> assert.deepEqual(e.contact,{...entries[i].original,[k]:value}))
  }
  const filled = editContact(entries,'phoneNumber',entries[0].contact.phoneNumber)
  const plan = contactBatches(filled)
  assert.equal(plan.count,3)
  assert.equal(plan.accounts.get('A').get('paid')[0].id,list[1].id)
  assert.equal(plan.accounts.get('A').get('approved')[0].id,list[3].id)
  assert.equal(plan.accounts.get('B').get('paid')[0].contact.mobile,'0202')
  assert.equal(plan.accounts.get('B').get('paid')[0].contact.phoneNumber,'0100')
  filled[1].saved=true
  assert.equal(contactBatches(filled).count,2)
  assert.equal(contactBatches(editContact(filled,'phoneNumber','')).cleared,3)
})

test('contact form includes empty positions and one orderState, matches results by XM number',async()=>{
  const script=readFileSync('src-tauri/src/dianxiaomi_batch_contacts.js','utf8')
  const items=[0,1,2].map(i=>({id:'22000000000000000'+i,number:'XM'+i,contact:{
    contactPerson:'Name'+i,phoneNumber:'0100',mobile:'080'+i,email:'a+'+i+'@example.org',companyName:'',
    taxNumber:'',country:'CA',province:'ON',city:'City'+i,district:'',zip:'00'+i,
    detailAddress:'Unit & '+i,address2:i===1?'suite':'',apartmentNumber:'',shortAddress:'',
  }}))
  let sent,reply,calls=0
  await vm.runInNewContext(script,{
    __MPROFILE_QUERY__:{items,orderState:'paid',accountKey:'edge:test',requestId:'test'},
    location:{origin:'https://www.dianxiaomi.com'},URLSearchParams,AbortController,setTimeout,clearTimeout,
    window:{__TAURI__:{event:{emitTo(target,event,payload){reply=payload}}}},
    fetch:async(url,opts)=>{
      calls++
      assert.equal(url,'/api/order/batchUpdateContactMsg.json')
      assert.equal(opts.method,'POST')
      sent=new URLSearchParams(opts.body.toString())
      return {ok:true,json:async()=>({code:0,data:{successList:[{id:'XM2'}],failList:[{id:'XM0',msg:'failed'}]}})}
    }
  })
  assert.equal(calls,1)
  assert.deepEqual([...new Set(sent.keys())],['orderIds','detailAddresses','contactPersons','address2s','cities','provinces','countries','zips','phoneNumbers','mobiles','taxNumber','apartmentNumber','companyName','emails','orderState','districts','shortAddresses'])
  for (const name of new Set(sent.keys())) assert.equal(sent.getAll(name).length,name==='orderState'?1:3)
  assert.deepEqual(sent.getAll('orderIds'),items.map(i=>i.id))
  assert.deepEqual(sent.getAll('address2s'),['','suite',''])
  assert.deepEqual(sent.getAll('phoneNumbers'),['0100','0100','0100'])
  assert.deepEqual(sent.getAll('mobiles'),items.map(item=>item.contact.mobile))
  assert.deepEqual(sent.getAll('orderState'),['paid'])
  assert.equal(reply.results[0].message,'failed')
  assert.equal(reply.results[1].saved,false)
  assert.equal(reply.results[2].saved,true)
})

test('contact routing separates submitted, warehouse, voided and active across profiles', async () => {
  const list = [
    {orderState:'paid'}, {orderState:'processed'}, {orderState:'approved'}, {orderState:'paid'},
    {orderState:'paid',commitPlatformTimeStr:'2026-12-01 10:00'},
    {orderState:'approved',commitPlatformStatus:'success'}, {orderState:'approved',isVoided:1},
    {orderState:'allocated_has'}, {orderState:'shipped'}, {orderState:'paid'},
  ].map((o,i) => ({id:String(123+i), packageNumber:'XM'+i, commitPlatformStatus:'uncommit', ...o,
    dxmPackageAddr:{...Object.fromEntries(Object.keys(contactLabels).map(k=>[k,'x'])),country:'US'}}))
  const {rows} = await runSearch({code:0,data:{page:{list}}})
  const entries = contactEntries(Array.from(rows,(row,i)=>({key:i<5?'A':'B',row})))
  assert.deepEqual(entries.map(e=>e.route),['paid','single','approved','paid','single','single','single','single','single','paid'])
  const emailed = editContact(entries,'email','new@example.org')
  assert.equal(emailed[1].contact.email,'new@example.org')
  assert.equal(contactBatches(emailed).count,10)
  assert.equal(contactBatches(emailed).jobs.filter(j=>j.route==='email').length,6)
  const {jobs,singles} = contactBatches(editContact(entries,'phoneNumber','0123'))
  assert.equal(singles,6)
  assert.deepEqual(jobs[0].items.map(x=>x.number),['XM0','XM3'])
  assert.deepEqual(jobs.filter(j=>j.route==='single').map(j=>[j.key,j.items.length,j.items[0].number]),
    [['A',1,'XM1'],['A',1,'XM4'],['B',1,'XM5'],['B',1,'XM6'],['B',1,'XM7'],['B',1,'XM8']])
  let pending=0, peak=0, pauses=0
  const done=[]
  const send=async (key,route,items)=>{
    peak=Math.max(peak,++pending)
    await new Promise(resolve=>setImmediate(resolve))
    pending--
    if(items[0].number==='XM4') throw Error('test failure')
    return items.map(item=>({number:item.number,saved:true,message:''}))
  }
  await runContactJobs(jobs,send,(_,r)=>done.push(...r),()=>false,async()=>{pauses++})
  assert.equal(peak,2)
  assert.equal(pauses,7)
  assert.equal(done.length,10)
  assert.deepEqual(done.filter(x=>!x.saved).map(x=>x.number),['XM4'])
  let stopped=false, calls=0
  await runContactJobs(jobs,send,()=>calls++,()=>stopped,async()=>{stopped=true})
  assert.equal(calls,2)
})

test('single contact form sends packageId, preserves leading spaces, omits email, accepts code 0 with null data',async()=>{
  const script=readFileSync('src-tauri/src/dianxiaomi_batch_contacts.js','utf8')
  const item={id:'220000000000000001',number:'XM1',contact:{
    contactPerson:'Example',phoneNumber:' 01234',mobile:'',email:'skip@example.org',companyName:'Co & Co',
    country:'US',zip:'01900',province:'State',city:'City',detailAddress:'1 + 2',address2:'2',
    taxNumber:'',district:'',shortAddress:'',apartmentNumber:'',
  }}
  for (const code of [0,1]) {
    let reply,calls=0
    await vm.runInNewContext(script,{
      __MPROFILE_QUERY__:{items:[item],orderState:'single',accountKey:'edge:test',requestId:'test'},
      location:{origin:'https://www.dianxiaomi.com'},URLSearchParams,AbortController,setTimeout,clearTimeout,
      window:{__TAURI__:{event:{emitTo(target,event,payload){reply=payload}}}},
      fetch:async(url,opts)=>{
        calls++
        assert.equal(url,'/api/dxmPackageAddr/update.json')
        assert.equal(opts.method,'POST')
        assert.deepEqual(Object.fromEntries(opts.body),{
          packageId:item.id,zip:'01900',phone:' 01234',country:'US',province:'State',city:'City',
          contact:'Example',mobile:'',detailAddr:'1 + 2',address2:'2',companyName:'Co & Co',
          apartmentNumber:'',taxNumber:'',district:'',shortAddress:'',
        })
        return {ok:true,json:async()=>({code,msg:code?'failed':'succeed',data:null})}
      }
    })
    assert.equal(calls,1)
    assert.equal(reply.results[0].number,'XM1')
    assert.equal(reply.results[0].saved,code===0)
    if (code) assert.equal(reply.results[0].message,'failed')
  }
})

test('contact email posts only packageId and buyerEmail and checks code even with null data', async () => {
  const script=readFileSync('src-tauri/src/dianxiaomi_batch_contacts.js','utf8')
  const item={id:'220000000000000001',number:'XM1',contact:{email:'a+b@example.org',city:'not sent'}}
  for (const code of [0,1]) {
    let reply,calls=0
    await vm.runInNewContext(script,{
      __MPROFILE_QUERY__:{items:[item],orderState:'email',accountKey:'edge:test',requestId:'test'},
      location:{origin:'https://www.dianxiaomi.com'},URLSearchParams,AbortController,setTimeout,clearTimeout,
      window:{__TAURI__:{event:{emitTo(target,event,payload){reply=payload}}}},
      fetch:async(url,opts)=>{
        calls++
        assert.equal(url,'/api/package/updateBuyerEmail.json')
        assert.equal(opts.method,'POST')
        assert.deepEqual([...opts.body],[['packageId',item.id],['buyerEmail',item.contact.email]])
        return {ok:true,json:async()=>({code,msg:code?'failed':'succeed',msgCode:null,data:null})}
      }
    })
    assert.equal(calls,1)
    assert.equal(reply.results[0].number,'XM1')
    assert.equal(reply.results[0].saved,code===0)
    if (code) assert.equal(reply.results[0].message,'failed')
  }
})

test('contact address and email have independent confirmations and retries', async()=>{
  const original={...Object.fromEntries(Object.keys(contactLabels).map(k=>[k,'x'])),country:'US',email:'old@example.org'}
  const entries=contactEntries([{key:'A',row:{id:'123',packageId:'123',number:'XM1',hasParent:true,contactState:'processed',state:'processed',contact:original}}])
  const emailOnly=editContact(entries,'email','new@example.org')
  assert.deepEqual(contactBatches(emailOnly).jobs.map(j=>j.route),['email'])
  const both=editContact(emailOnly,'city','London')
  const {jobs,count}=contactBatches(both)
  assert.equal(count,1)
  assert.deepEqual(jobs.map(j=>j.route),['single','email'])
  for (const failed of ['single','email']) {
    let snapshot=both, pauses=0
    await runContactJobs(jobs,async(_,route)=>[{number:'XM1',saved:route!==failed,message:'error'}],
      (job,results)=>{snapshot=applyContactResult(snapshot,job,results).next},
      ()=>false,async()=>{pauses++})
    assert.equal(pauses,1)
    assert.equal(snapshot[0].saved,false)
    assert.equal(snapshot[0].original.city,failed==='single'?'x':'London')
    assert.equal(snapshot[0].original.email,failed==='email'?'old@example.org':'new@example.org')
    const retry=contactBatches(snapshot).jobs
    assert.deepEqual(retry.map(j=>j.route),[failed])
    const {next}=applyContactResult(snapshot,retry[0],[{number:'XM1',saved:true}])
    assert.equal(next[0].saved,true)
    assert.equal(contactBatches(next).count,0)
  }
})

import { packagePlan, packageActionFor, singleActionFor, singlePackagePlan } from '../src/lib/batchAudit.ts'
test('single buttons require the matching group, shipping method and successful application tab', () => {
  for (const [state,action] of [['paid','audit'],['approved','applyTracking'],['processed','moveAllocated']]) {
    const view = { ...defaults, ...groupFilters(state) }
    const row = { state, packageId:'123', hasParent:true, shipping:'云途物流' }
    assert.equal(singleActionFor(view,row),action)
    for (const patch of [{mode:'search'}, {state:'-1'}, {state:'voided'}, {state:'allocated_has'}]) {
      assert.equal(singleActionFor({...view,...patch},row),undefined)
    }
    for (const patch of [{removed:true},{voided:true},{hasParent:false},{packageId:''},{state:'shipped'}]) {
      assert.equal(singlePackagePlan(view,{key:'A',row:{...row,...patch}}),undefined)
    }
    if (state === 'processed') assert.equal(singleActionFor({...view,applyStatus:'fail'},row),undefined)
    for (const shipping of ['', '  ', '未选物流方式', '未选择物流方式', '--']) {
      assert.equal(singleActionFor(view,{...row,shipping}),state === 'approved' ? undefined : action)
    }
  }
})

test('single actions post only the clicked account and parent via the corresponding batch endpoint', async () => {
  for (const [state,endpoint] of [['paid','batchAudit'],['approved','batchMoveProcessed'],['processed','batchMoveAllocated']]) {
    const filters = {...defaults,...groupFilters(state)}
    const id = '220111329308700034'
    const list = [{id:'31',orderState:state},
      {idStr:id,orderState:state,agentProviderName:'云途物流',subOrderList:[{id:'32',parentId:id}]}]
    const { rows } = await runSearch({code:0,data:{page:{list}}}, {filters,content:''},
      state === 'processed' ? {isOversea:'0',applyStatus:'success'} : {state})
    const plan = singlePackagePlan(filters,{key:'B',row:rows[1]})
    assert.deepEqual([...plan.groups],[['B',[id]]])
    const bor = {successList:[{id:state === 'paid' ? '' : state === 'processed' ? 'XM1' : id}], failList:[]}
    const {call,reply} = await logisticsRequest('audit',{accountKey:'B',action:plan.action,packageIds:plan.groups.get('B')},
      state === 'paid' ? bor : {bor})
    const form = [['packageIds',id]]
    if (state === 'processed') form.push(['fieldType','1'])
    assert.deepEqual(call,['/api/package/'+endpoint+'.json','POST',form])
    assert.equal(reply.success,1)
  }
})

test('audit scopes selected paid parent packages by account and excludes other views',()=>{
  const hit=(key,id,extra={})=>({key,row:{state:'paid',packageId:id,hasParent:true,...extra}})
  const hits=[hit('A','123'),hit('A','123'),hit('A','124'),hit('B','123'),hit('A','125',{state:'approved'}),
    hit('A','126',{voided:true}),hit('A','127',{hasParent:false}),hit('A','128',{removed:true}),hit('B','222')]
  const selected=new Set([7,6,5,4,3,2,1,0])
  const view={mode:'list',state:'paid'}
  const plan=packagePlan('audit',view,hits,selected)
  assert.equal(plan.count,3)
  assert.equal(plan.skipped,5)
  assert.deepEqual([...plan.groups],[['A',['123','124']],['B',['123']]])
  assert.equal(packagePlan('audit',{...view,mode:'search'},hits,selected).count,0)
  assert.equal(packagePlan('audit',{...view,state:'approved'},hits,selected).count,0)
  assert.equal(packagePlan('audit',view,hits,new Set()).count,0)
})

test('audit sends comma-separated packageIds once and counts blank success ids without guessing',async()=>{
  const script=readFileSync('src-tauri/src/dianxiaomi_audit.js','utf8')
  const packageIds=['220000000000000001','220000000000000002']
  for (const [data,counts] of [
    [{successList:[{id:''},{id:''}],failList:[]},[2,0,0]],
    [{successList:[{id:''}],failList:[{id:'XM2',msg:'failed'}]},[1,1,0]],
    [{successList:[{id:''}],failList:[]},[1,0,1]],
    [null,null],
  ]) {
    let calls=0,reply
    await vm.runInNewContext(script,{
      __MPROFILE_QUERY__:{packageIds,action:'audit',accountKey:'A',requestId:'test'},
      location:{origin:'https://www.dianxiaomi.com'},URLSearchParams,AbortController,setTimeout,clearTimeout,
      window:{__TAURI__:{event:{emitTo(target,event,payload){reply=payload}}}},
      fetch:async(url,opts)=>{
        calls++
        assert.equal(url,'/api/package/batchAudit.json')
        assert.equal(opts.method,'POST')
        assert.deepEqual([...opts.body],[['packageIds',packageIds.join(',')]])
        return {ok:true,json:async()=>({code:0,msg:'Successful',data})}
      }
    })
    assert.equal(calls,1)
    if (!counts) assert.ok(reply.error)
    else assert.deepEqual([reply.success,reply.failed,reply.unknown],counts)
    if (counts?.[1]) assert.match(reply.reason,/XM2 failed/)
  }
})

test('move allocated is only available in the self-operated warehouse and groups selected parents by profile',()=>{
  const view={mode:'list',state:'processed'}
  const hit=(key,id,extra={})=>({key,row:{state:'processed',packageId:id,hasParent:true,...extra}})
  const hits=[hit('A','100'),hit('B','100'),hit('A','300'),hit('A','100'),hit('A','400',{state:'paid'}),
    hit('A','500',{removed:true}),hit('A','600',{voided:true}),hit('A','700',{hasParent:false}),hit('A','800')]
  const selected=new Set([7,6,5,4,3,2,1,0])
  assert.equal(packageActionFor(view),'moveAllocated')
  assert.equal(packageActionFor({...view,mode:'search'}),undefined)
  assert.equal(packageActionFor({...view,state:'paid'}),'audit')
  assert.equal(packageActionFor({...view,state:'allocated_has'}),undefined)
  const plan=packagePlan('moveAllocated',view,hits,selected)
  assert.deepEqual([...plan.groups],[['A',['100','300']],['B',['100']]])
  assert.equal(plan.count,3)
  assert.equal(plan.skipped,5)
  assert.equal(packagePlan('audit',view,hits,selected).count,0)
  assert.equal(packagePlan('moveAllocated',{...view,state:'paid'},hits,selected).count,0)
  assert.equal(packagePlan('moveAllocated',view,hits,new Set()).count,0)
})

test('move allocated uses one fieldType=1 request, reads data.bor and reports incomplete responses',async()=>{
  const script=readFileSync('src-tauri/src/dianxiaomi_audit.js','utf8')
  const packageIds=['184800000000000001','184800000000000002']
  for (const [code,data,counts] of [
    [0,{bor:{successList:[{id:'XM2'},{id:'XM1'}],failList:[]}},[2,0,0]],
    [0,{bor:{successList:[{id:'XM1'}],failList:[{id:'XM2',msg:'failed'}]}},[1,1,0]],
    [0,{bor:{successList:[{id:'XM1'},{id:'XM1'}],failList:[]}},[1,0,1]],
    [0,{successList:[{id:'XM1'}],failList:[]},null],
    [1,{bor:{successList:[],failList:[]}},null],
  ]) {
    let calls=0,reply
    await vm.runInNewContext(script,{
      __MPROFILE_QUERY__:{packageIds,action:'moveAllocated',accountKey:'A',requestId:'test'},
      location:{origin:'https://www.dianxiaomi.com'},URLSearchParams,AbortController,setTimeout,clearTimeout,
      window:{__TAURI__:{event:{emitTo(target,event,payload){reply=payload}}}},
      fetch:async(url,opts)=>{
        calls++
        assert.equal(url,'/api/package/batchMoveAllocated.json')
        assert.equal(opts.method,'POST')
        assert.deepEqual([...opts.body],[['packageIds',packageIds.join(',')],['fieldType','1']])
        return {ok:true,json:async()=>({code,msg:code?'failed':'Successful',data})}
      }
    })
    assert.equal(calls,1)
    assert.equal(reply.accountKey,'A')
    if (!counts) assert.ok(reply.error)
    else assert.deepEqual([reply.success,reply.failed,reply.unknown],counts)
    if (counts?.[1]) assert.match(reply.reason,/XM2 failed/)
  }
})

test('hold and recovery use separate controls, filter mixed results and deduplicate per account',()=>{
  const hit=(key,packageId,state,extra={})=>({key,row:{packageId,state,hasParent:true,...extra}})
  const hits=[hit('A','111','paid'),hit('B','111','approved'),hit('A','111','paid'),
    hit('B','222','approved',{voided:true}),hit('A','333','voided'),hit('A','444','processed',{removed:true}),
    hit('B','555','voided',{hasParent:false}),hit('B','666','shipped')]
  const selected=new Set([6,5,4,3,2,1,0])
  const held={mode:'list',state:'voided'}
  assert.equal(packageActionFor(held),'recovery')
  assert.equal(packagePlan('setVoided',held,hits,selected).count,0)
  const recovery=packagePlan('recovery',held,hits,selected)
  assert.deepEqual([...recovery.groups],[['B',['222']],['A',['333']]])
  assert.equal(recovery.skipped,5)
  for(const view of [{mode:'search',state:'voided'},...['-1','paid','approved','processed','allocated_has',
    'allocated_out','ship_failed','shipped','risk_control','refound'].map(state=>({state,mode:'list'}))]){
    const hold=packagePlan('setVoided',view,hits,selected)
    assert.deepEqual([...hold.groups],[['A',['111']],['B',['111']]])
    assert.equal(packagePlan('recovery',view,hits,selected).count,0)
  }
})

test('hold and recovery submit only packageIds once and match unordered results at the correct depth',async()=>{
  const script=readFileSync('src-tauri/src/dianxiaomi_audit.js','utf8')
  const packageIds=['184800000000000001','184800000000000002']
  const [a,b]=packageIds
  for(const [action,path] of [['setVoided','batchSetVoided.json?extralGroupItem='],['recovery','batchRecovery.json']]){
    for(const [successList,failList,counts] of [
      [[{id:b},{id:a}],[],[2,0,0]],
      [[{id:b}],[{id:a,msg:'拒绝'}],[1,1,0]],
      [[{id:b},{id:b},{id:'other'}],[],[1,0,1]],
      [[{id:a}],[{id:a,msg:'拒绝'}],[0,1,1]],
      [null,[],null],
    ]){
      const payload={successList,failList}
      const data=action==='recovery'?{bor:payload}:payload
      let calls=0,reply
      await vm.runInNewContext(script,{
        __MPROFILE_QUERY__:{packageIds,action,accountKey:'A',requestId:'test'},
        location:{origin:'https://www.dianxiaomi.com'},URLSearchParams,AbortController,setTimeout,clearTimeout,
        window:{__TAURI__:{event:{emitTo(target,event,payload){reply=payload}}}},
        fetch:async(url,opts)=>{
          calls++
          assert.equal(url,'/api/package/'+path)
          assert.equal(opts.method,'POST')
          assert.deepEqual([...opts.body],[['packageIds',a+','+b]])
          return {ok:true,json:async()=>({code:0,msg:'Successful',data})}
        }
      })
      assert.equal(calls,1)
      if(!counts) assert.ok(reply.error)
      else assert.deepEqual([reply.success,reply.failed,reply.unknown],counts)
      if(counts?.[1]) assert.ok(reply.reason.includes(a+' 拒绝'))
    }
  }
})

import { providerChanges } from '../src/lib/batchAudit.ts'

async function logisticsRequest(file, query, data) {
  const script = readFileSync('src-tauri/src/dianxiaomi_' + file + '.js', 'utf8')
  const calls = []
  let reply
  await vm.runInNewContext(script, {
    __MPROFILE_QUERY__: { requestId: 'test', ...query },
    location: { origin: 'https://www.dianxiaomi.com' }, URLSearchParams, AbortController, setTimeout, clearTimeout,
    window: { __TAURI__: { event: { emitTo(target, event, payload) { reply = payload } } } },
    fetch: async (url, opts) => {
      calls.push([url, opts.method, [...opts.body]])
      return { ok: true, json: async () => ({ code: 0, data }) }
    },
  })
  assert.equal(reply.accountKey, query.accountKey)
  assert.equal(calls.length, 1)
  return { call: calls[0], reply }
}

test('logistics isolates identical provider names across three approved accounts, for both save modes', async () => {
  const hit = (key, packageId, extra) => ({ key, row: { state: 'approved', packageId, hasParent: true, ...extra } })
  const hits = [hit('A','101'),hit('B','202'),hit('A','102'),hit('C','303'),hit('A','101'),
    hit('C','304',{voided:true}),hit('B','203',{state:'paid'}),hit('A','103',{hasParent:false}),hit('C','305')]
  const view = { mode: 'list', state: 'approved' }
  assert.equal(packageActionFor(view),'applyTracking')
  assert.equal(packageActionFor({...view,mode:'search'}),undefined)
  const plan = packagePlan('applyTracking',view,hits,new Set([0,1,2,3,4,5,6,7]))
  assert.deepEqual([...plan.groups],[['A',['101','102']],['B',['202']],['C',['303']]])
  const ids = { A:'123456789012345671', B:'123456789012345672', C:'123456789012345673' }
  const selections = new Map()
  for (const [accountKey, id] of Object.entries(ids)) {
    const auth = { idStr:id, providerName:'同名物流', isEnable:1, isDelete:0, extra:'private' }
    const { call, reply } = await logisticsRequest('providers',{accountKey},{ code:0, authList:[
      auth, {...auth,idStr:'91',isEnable:0}, {...auth,idStr:'92',isDelete:1}, auth,
    ]})
    assert.deepEqual(call,['/api/providerAuth/getList.json','POST',[['code','0']]])
    assert.deepEqual(JSON.parse(JSON.stringify(reply.providers)),[{id,name:'同名物流'}])
    selections.set(accountKey,{options:reply.providers,selected:id,skip:false})
  }
  for (const saveType of ['0','1']) {
    const changes = providerChanges(plan,selections,saveType)
    for (const [accountKey, packageIds] of plan.groups) {
      const provider = changes.get(accountKey)
      const { call, reply } = await logisticsRequest('audit',{ accountKey, action:'saveProvider', provider, packageIds },
        { bor:{successList:packageIds.map(id=>({id})),failList:[]} })
      assert.deepEqual(call,['/api/order/batchUpdateProvider.json','POST',[
        ['packageIds',packageIds.join(',')],['authId',ids[accountKey]],['orderState','approved'],['saveType',saveType],['isAll','0'],
      ]])
      assert.equal(reply.success,packageIds.length)
    }
  }
  selections.get('B').selected = ids.A
  assert.equal(providerChanges(plan,selections,'0'),undefined)
  selections.get('B').skip = true
  assert.deepEqual([...providerChanges(plan,selections,'1').keys()],['A','C'])
})

test('tracking application submits one CSV and verifies nested status and partial results', async () => {
  const packageIds = ['123456789012345671','123456789012345672']
  const query = { accountKey:'B', action:'applyTracking', packageIds }
  const bor = { successList:[{id:packageIds[1]}], failList:[{id:packageIds[0],msg:'渠道不可用'}] }
  const { call, reply } = await logisticsRequest('audit',query,{code:0,bor})
  assert.deepEqual(call,['/api/package/batchMoveProcessed.json','POST',[['packageIds',packageIds.join(',')]]])
  assert.deepEqual([reply.success,reply.failed,reply.unknown],[1,1,0])
  assert.match(reply.reason,/渠道不可用/)
  assert.ok((await logisticsRequest('audit',query,{code:1,bor})).reply.error)
})

import { combinations, shopOperations, shopStreams, savedGroup } from '../src/lib/shopGroups.ts'

test('tracking filters: fail and success are scoped to the processed group', async () => {
  for (const state of ['processed','paid']) {
    for (const applyStatus of ['success','fail']) {
      const filters = {...defaults,...groupFilters(state),applyStatus}
      const page = await runSearch({code:0,data:{page:{list:[]}}},{filters},{state,applyStatus:state==='processed'?applyStatus:''})
      assert.ok(page.rows,page.error)
    }
  }
  for (const state of ['processed','allocated_has','allocated_out','ship_failed','shipped','paid','approved','voided']) {
    const hit = {key:'a',row:{state,packageId:'13',hasParent:true}}
    const plan = packagePlan('reapply',{mode:'list',state},[hit],new Set([0]))
    assert.equal(plan.count,['paid','approved','voided'].includes(state)?0:1)
    assert.equal(packagePlan('reapply',{mode:'search',state},[hit],new Set([0])).count,0)
  }
  const { reply } = await logisticsRequest('providers',{accountKey:'A'}, {authList:[
    {id:'11',isEnable:1,agentName:'京东国际-英国',providerName:'京东国际-英国-专线'},
  ]})
  assert.equal(reply.providers[0].agent,'京东国际-英国')
})

async function mockEdit(edit, responses) {
  const calls = []
  let result
  await vm.runInNewContext(readFileSync('src-tauri/src/dianxiaomi_edit.js','utf8'), {
    __MPROFILE_QUERY__: { accountKey:'A', requestId:'test', edit },
    location: {origin:'https://www.dianxiaomi.com'}, URLSearchParams, AbortController, setTimeout, clearTimeout,
    window:{__TAURI__:{event:{emitTo:(_t,_e,p)=>{result=p}}}},
    fetch:async(path,opts)=>{
      calls.push([path,opts.method,Object.fromEntries(opts.body)])
      return {ok:true,json:async()=>responses.shift()}
    },
  })
  return { calls,result }
}

test('tracking change: open, reapply, commit only previously submitted packages and stop on failure', async () => {
  const packageId = '123456789012345678', authId = '900'
  const ok = {code:0}, apply = {code:0,data:{trackNum:'NEW',forwardOrderId:'F',agentTrackNum:'A'}}
  const bad = {code:1,msg:'failed'}
  for (const committed of [true,false]) {
    const edit = {kind:'reapply',packageId,authId,committed}
    const {calls,result} = await mockEdit(edit,[ok,apply,ok])
    assert.deepEqual(calls,[
      ['/api/package/showPackaegDetail.json','POST',{packageId}],
      ['/api/order/reApply.json','POST',{packageId,authId,n:committed?'0':'1',expressId:'-1',isBattery:'0'}],
      ...(committed ? [['/api/package/updateTrackNum.json','POST',{packageId,authId,trackNum:'NEW',fCode:'F',agentTrackNum:'A',isCommit:'1'}]] : []),
    ])
    assert.equal(result.trackNum,'NEW')
    assert.equal(result.saved,true)
    for (const responses of [[bad],[ok,bad],[ok,ok],...(committed ? [[ok,apply,bad]] : [])]) {
      const length = responses.length
      const test = await mockEdit(edit,responses)
      assert.equal(test.calls.length,length)
      assert.ok(test.result.error)
      if (length === 3) assert.match(test.result.error,/NEW/)
    }
  }
})

test('shop combinations: isolate equal IDs and group names, update only the intended profiles', async () => {
  const accounts = ['A','B','C'].map(key=>({key,label:key,catalog:{shops:[{id:'1'},{id:'2'}],shopGroups:[]}}))
  const selected = new Map([['A',new Set(['1','2'])],['B',new Set(['1'])]])
  const edits = shopOperations(accounts,undefined,'UK',selected,false)
  assert.equal(edits.size,2)
  const add = await mockEdit(edits.get('A'),[{code:0,data:''}])
  assert.deepEqual(add.calls,[['/api/shopGroup/add.json','POST',{id:'',name:'UK',shopIds:'1,2',platform:'',type:'1'}]])
  for (const a of accounts) a.catalog.shopGroups.push({id:'789',name:'UK',shopIds:a.key==='A'?['1','2']:['1']})
  const links = [{uid:'link',refs:[{key:'A',id:'789'},{key:'B',id:'789'}]}]
  const combos = combinations(accounts,links)
  assert.equal(combos.length,2)
  const combo = combos[0]
  assert.deepEqual([...shopStreams(['A','B','C'],combo).values()],[{key:'A',shopId:'1'},{key:'A',shopId:'2'},{key:'B',shopId:'1'}])
  assert.equal(savedGroup(accounts[1].catalog.shopGroups,edits.get('B')).id,'789')
  selected.delete('B')
  const changes = shopOperations(accounts,combo,'US',selected,false)
  assert.equal(changes.get('A').id,'789')
  assert.equal(changes.get('B').kind,'deleteGroup')
  const del = await mockEdit(changes.get('B'),[{code:0,data:{code:'0'}}])
  assert.deepEqual(del.calls,[['/api/shopGroup/deleteById.json','POST',{id:'789',type:'1'}]])
  assert.equal(shopOperations(accounts,combo,'US',selected,true).size,2)
  assert.throws(()=>shopOperations(accounts,combinations(accounts.slice(0,1),links)[0],'US',selected,true))
})

import { OrderRuntime, ttl } from '../src/lib/dxm/runtime.ts'
import { runSeries } from '../src/lib/dxm/queue.ts'
import { readCatalog } from '../src/lib/dxm/catalog.ts'

test('runtime: independent catalog TTLs, partial failures and selective API requests', async t => {
  let time = 0
  const runtime = new OrderRuntime(() => time)
  t.after(() => runtime.reset('A'))
  const calls = []
  let fail = false
  const read = () => readCatalog(runtime,'A', async parts => {
    let result
    await vm.runInNewContext(readFileSync('src-tauri/src/dianxiaomi_catalog.js','utf8'),{
      __MPROFILE_QUERY__:{accountKey:'A',requestId:'test',filters:{catalogParts:parts}},
      location:{origin:'https://www.dianxiaomi.com'},URLSearchParams,AbortController,setTimeout,clearTimeout,
      window:{__TAURI__:{event:{emitTo:(_,__,payload)=>{result=payload}}}},
      fetch:async path=>{
        const name = path.split('/').pop().split('.')[0]
        calls.push(name)
        const data = {
          userIn:{account:'A',shopMap:{1:{name:'test'}}},
          getList:{shopGroupList:[]},
          getCountNum:{applySuccessNum:11,applyFailNum:0},
          getStateCount:{orderCount:{paidCount:7}},
        }[name]
        return {ok:!(fail && name==='getList'),json:async()=>({code:0,data})}
      }
    })
    return result
  })
  const both = await Promise.all([read(),read()])
  assert.equal(both[1].counts.applySuccessNum,11)
  assert.equal(calls.length,4)
  await read()
  assert.equal(calls.length,4)
  time += 60000
  const fresh = await read()
  assert.equal(fresh.shops[0].name,'test')
  assert.deepEqual(calls.splice(4).sort(),['getCountNum','getStateCount'])
  await runtime.write('A',['groups'],async()=>{})
  fail=true
  assert.equal((await read()).warnings.length,1)
  fail=false
  assert.equal((await read()).warnings.length,0)
  assert.deepEqual(calls.splice(4),['getList','getList'])
  time += 1800000
  await read()
  assert.deepEqual(calls.splice(4).sort(),['getCountNum','getList','getStateCount'])
  time += 43200000
  await read()
  assert.equal(calls.length,8)
})

test('runtime: deduplicate reads by profile and page, limit pages, reject stale responses and retry failed reads',async t=>{
  let time=0, calls=0
  const runtime=new OrderRuntime(()=>time)
  t.after(()=>{runtime.reset('A');runtime.reset('B')})
  const read=(key,id)=>runtime.read(key,'pages',id,async()=>++calls)
  assert.deepEqual(await Promise.all([read('A','1'),read('A','1'),read('B','1')]),[1,1,2])
  assert.equal(await read('A','2'),3)
  time+=ttl.pages
  assert.equal(await read('A','1'),4)
  for(let i=2;i<=13;i++) await read('A',String(i))
  assert.equal(runtime.fresh('A','pages','1'),false)
  let resolve
  const stale=runtime.read('A','pages','stale',()=>new Promise(r=>{resolve=r}))
  await Promise.resolve()
  runtime.invalidate('A')
  resolve('old')
  await assert.rejects(stale,/数据已变更/)
  await assert.rejects(runtime.read('A','providers','',async()=>{throw Error('offline')}),/offline/)
  await runtime.read('A','providers','',async()=>['id'])
  time+=43200000
  assert.equal(runtime.fresh('A','providers'),false)
})

test('runtime: ordered writes per account, no write retries and no read of pre-write data',async t=>{
  const runtime=new OrderRuntime()
  t.after(()=>{runtime.reset('A');runtime.reset('B')})
  const trace=[]
  await runtime.read('A','pages','1',async()=>'old')
  await runtime.read('B','pages','1',async()=>'other')
  const fail=runtime.write('A',['pages'],async()=>{
    trace.push('A1')
    await new Promise(resolve=>setImmediate(resolve))
    trace.push('timeout')
    throw Error('timeout')
  })
  const next=runtime.write('A',['pages'],async()=>{trace.push('A2')})
  const parallel=runtime.write('B',['groups'],async()=>{trace.push('B')})
  const read=runtime.read('A','pages','1',async()=>{trace.push('read');return 'fresh'})
  await Promise.all([next,parallel,assert.rejects(fail,/timeout/)])
  assert.equal(await read,'fresh')
  assert.deepEqual(trace,['A1','B','timeout','A2','read'])
  assert.equal(await runtime.read('B','pages','1',async()=>'wrong'),'other')
  const queued=runtime.write('A',[],async()=>trace.push('stale'))
  runtime.reset('A')
  await assert.rejects(queued,/账号状态已改变/)
  assert.ok(!trace.includes('stale'))
})

test('runtime: three profile workers process independent sequences and stop before the next package',async()=>{
  const groups=new Map(['A','B','C'].map(key=>[key,[1,2,3]]))
  const active=new Set(), calls=[], gaps=[]
  let peak=0,stop=false
  const work=async(key,id)=>{
    assert.ok(!active.has(key))
    active.add(key)
    calls.push(key+id)
    peak=Math.max(peak,active.size)
    await new Promise(r=>setImmediate(r))
    active.delete(key)
  }
  await runSeries(groups,work,()=>stop,async()=>gaps.push(true))
  assert.equal(peak,3)
  assert.equal(gaps.length,6)
  for(const key of groups.keys()) assert.deepEqual(calls.filter(v=>v.startsWith(key)),[key+'1',key+'2',key+'3'])
  calls.length=0
  await runSeries(groups,work,()=>stop,async()=>{stop=true})
  assert.deepEqual(calls,['A1','B1','C1'])
})

test('runtime: an overlapping shipment is rejected while other profiles may use the same ID', async t=>{
  const runtime=new OrderRuntime()
  t.after(()=>{runtime.reset('A');runtime.reset('B')})
  let calls=0
  const submit=async()=>{calls++}
  const first=runtime.write('A',['pages'],submit,['1','2'])
  const other=runtime.write('B',['pages'],submit,['2'])
  await assert.rejects(runtime.write('A',['pages'],submit,['2','3']),/重复提交/)
  await Promise.all([first,other])
  assert.equal(calls,2)
  await runtime.write('A',['pages'],submit,['2'])
  assert.equal(calls,3)
})

test('picking textarea fits long URLs and newlines, reflows on resize and shrinks on deletion',
  {skip:process.platform !== 'win32'}, async () => {
    const { existsSync, mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { pathToFileURL } = await import('node:url')
    const { execFileSync } = await import('node:child_process')
    const browser = [process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean)
      .flatMap(root => ['Microsoft/Edge/Application/msedge.exe','Google/Chrome/Application/chrome.exe'].map(bin => join(root,bin)))
      .find(file => existsSync(file))
    assert.ok(browser, 'A Chromium browser is needed for this Windows layout test')
    const folder = mkdtempSync(join(tmpdir(),'mprofile-note-'))
    try {
      const file = join(folder,'note.html')
      const css = readFileSync('src/styles.css','utf8').replace('@import "tailwindcss";','')
      writeFileSync(file,`<!doctype html><meta charset="utf-8">
        <style>*{box-sizing:border-box;margin:0}button,input,textarea{font:inherit}${css}</style>
        <article class="order-card compact-order" style="width:1400px">
          <div class="package-grid"><fieldset class="package-editor"><div></div>
            <div class="picker-editor"><textarea rows="3" wrap="soft"></textarea></div>
          </fieldset><div></div></div>
        </article><script>
          const card = document.querySelector('article'), note = document.querySelector('textarea')
          const failures = []
          const fit = () => note.scrollHeight <= note.clientHeight + 1 && note.scrollWidth <= note.clientWidth + 1
          const initial = note.offsetHeight
          if (getComputedStyle(note).fontSize !== '12px') failures.push('font')
          note.value = 'https://example.org/products/' + 'abcdefghijklmn'.repeat(32)
          const long = note.offsetHeight
          if (!fit() || long <= initial) failures.push('url')
          card.style.width = '940px'
          if (!fit() || note.offsetHeight <= long) failures.push('resize')
          note.value = Array(14).fill('配货员备注').join(String.fromCharCode(10))
          if (!fit() || note.offsetHeight <= initial) failures.push('multiline')
          note.value = ''
          if (!fit() || note.offsetHeight !== initial) failures.push('shrink')
          document.body.setAttribute('data-layout', failures.join(',') || 'pass')
        </script>`)
      const html = execFileSync(browser, ['--headless','--no-first-run','--no-default-browser-check',
        '--disable-background-networking','--user-data-dir='+join(folder,'profile'),'--window-size=1500,900',
        '--dump-dom',pathToFileURL(file).href],{encoding:'utf8',timeout:25000,stdio:['ignore','pipe','pipe']})
      assert.equal(html.match(/<body[^>]*data-layout="([^"]+)"/)?.[1],'pass')
    } finally {
      rmSync(folder,{recursive:true,force:true,maxRetries:3})
    }
  })

import { detailNumberUpdate, applyLogisticsUpdate, detailContact, detailLines, customsChange, logisticsAction } from '../src/lib/orderDetail.ts'

async function detailRequest(data, action='detail', fields={}, code=0) {
  let result, sent
  const script=readFileSync('src-tauri/src/dianxiaomi_detail.js','utf8')
  await vm.runInNewContext(script,{
    __MPROFILE_QUERY__:{requestId:'xyz',accountKey:'edge:one',packageId:'123456789012345678',action,fields},
    location:{origin:'https://www.dianxiaomi.com'},URLSearchParams,AbortController,setTimeout,clearTimeout,
    window:{__TAURI__:{event:{emitTo(target,event,payload) {
      assert.equal(event,'dxm-orders-xyz')
      assert.equal(target,'main')
      assert.equal(payload.accountKey,'edge:one')
      result=payload
    }}}},
    fetch:async(url,{method,body,credentials})=>{
      sent={url,method,body,credentials}
      return {ok:true,text:async()=>JSON.stringify({code,data}).replace('"id":"123456789012345678"','"id":123456789012345678')}
    },
  })
  return {result,sent}
}

test('detail checks identity, strips shop credentials and uses the contact route for the active account and state',async()=>{
  const id='123456789012345678'
  const address={...Object.fromEntries(Object.keys(contactLabels).map(k=>[k,''])),contactPerson:'Test',country:'GB',detailAddress:'Example'}
  const data={parentOrder:{id,orderState:'approved',packageNumber:'XM1'},address,buyerEmail:'test@example.org',
    wishShop:{name:'Example',token:'secret'},apAuth:{key:'secret'}}
  const {result,sent}=await detailRequest(data)
  assert.equal(sent.url,'/api/package/detail.json')
  assert.equal(sent.body.toString(),'packageId='+id+'&history=')
  assert.equal(sent.credentials,'include')
  assert.equal(JSON.stringify(result).includes('secret'),false)
  const d=result.detail
  assert.equal(d.complete,true)
  assert.equal(d.address.email,data.buyerEmail)
  for(const state of ['paid','approved','allocated_has','processed','shipped']){
    const row={state,packageId:id}
    const entry=detailContact('edge:one',row,{...d,orderState:state})
    assert.equal(entry.issue,'')
    assert.equal(entry.route,['paid','approved'].includes(state)?state:'single')
    assert.equal(detailContact('edge:one',row,{...d,orderState:state,submitted:true}).route,'single')
    assert.equal(detailContact('edge:one',{...row,submitted:true},{...d,orderState:state}).route,'single')
    assert.equal(detailContact('edge:one',row,{...d,orderState:state,voided:true}).route,'single')
  }
  assert.ok((await detailRequest({parentOrder:{id:'999'}})).result.error)
  assert.equal((await detailRequest({...data,address:{...address,hasAsterisk:true}})).result.detail.complete,false)
})

test('identical merged products stay separate, even with missing or reordered customs rows',async()=>{
  const p={productSku:'same',quantity:1,price:10}
  const parent={id:'10',isMerge:1,orderId:'A',productList:[{...p,id:'101'}],subOrderList:[
    {id:'11',orderId:'A',productList:[{...p,id:'102'}]},
    {id:'12',orderId:'B',productList:[{...p,id:'103'}]}]}
  const {rows:[row]}=await runSearch({code:0,data:{page:{list:[parent]}}})
  const goods=[{id:'103',sku:'same',source:'12'},{id:'102',sku:'same',source:'11'}]
  assert.deepEqual(detailLines(row,[]).map(l=>l.index),[0,1,2])
  const lines=detailLines(row,goods)
  assert.deepEqual(lines.map(l=>[l.order,l.index,l.good]),[['A',0,-1],['A',1,1],['B',2,0]])
  assert.deepEqual(detailLines(row,goods.map(g=>({...g,id:''}))).map(l=>l.good),[-1,1,0])
  assert.deepEqual(detailLines(row,[...goods,{id:'101',source:'10',sku:'same'}]).map(l=>l.good),[2,1,0])
  assert.deepEqual(detailLines(row,[{sku:'same',source:'',id:''}]).map(l=>l.good),[-1,-1,-1])
  assert.equal(detailLines(row,[...goods,{id:'101',source:'10',sku:'same'},{id:'104',source:'13',sku:'same'}]).length,4)
  let draft=readPicking(row)
  for(const l of lines) draft=changeTags(draft,row.products[l.index],[parseInput('note '+l.index)])
  assert.deepEqual(lines.map(l=>tagsFor(draft,row.products[l.index])[0].remark),['note 0','note 1','note 2'])
})

test('customs templates, per-SKU edits and whole-package declarations use distinct request bodies',async()=>{
  const raw={nameCh:'棉衣',nameEn:"Men's shirt",weight:20,declaredValue:2,isBattery:2,token:'secret'}
  const {result,sent}=await detailRequest([raw],'templates')
  assert.equal(sent.method,'GET')
  assert.equal(sent.url,'/api/package/getDefaultCFList.json')
  const f=result.templates[0].form
  const p={sku:'A & B',subSku:'S',displaySku:'D'}
  for(const all of [false,true]){
    const {action,fields}=customsChange(f,p,all)
    const {result,sent}=await detailRequest(null,action,fields)
    assert.equal(result.saved,true)
    assert.equal(sent.method,'POST')
    assert.equal(sent.url,'/api/customsForm/updateCustomForm.json')
    assert.equal(sent.body.get('orderId'),'123456789012345678')
    assert.equal(sent.body.get('isAddProduct'),all?'1':'0')
    assert.equal(sent.body.get('sku'),p.sku)
    assert.equal(sent.body.get('nameEn'),raw.nameEn)
    assert.equal(sent.body.has('token'),false)
    assert.equal(sent.body.has('declaredCurr'),false)
  }
  const manual=customsChange({...f,declaredCurr:'2'})
  const m=await detailRequest(null,manual.action,manual.fields)
  assert.equal(m.sent.url,'/api/customsForm/updatePackCustomForm.json')
  assert.equal(m.sent.body.get('declaredCurr'),'2')
  assert.equal(m.sent.body.has('sku'),false)
  assert.equal((await detailRequest(null,'manual',manual.fields,1)).result.saved,undefined)
  const cancel=await detailRequest(null,'cancel')
  assert.equal(cancel.sent.url,'/api/customsForm/updatePackCfUsed.json')
  assert.deepEqual([...cancel.sent.body.keys()],['orderId'])
})

test('detail and print dialogs handle blur, cancellation, confirmation and label tooltip positioning', async t=>{
  const {build}=await import('vite')
  const {resolve,join}=await import('node:path')
  const entry=resolve('scripts/detail-dialog-test.js')
  const bundle=await build({configFile:false,define:{'process.env.NODE_ENV':JSON.stringify('production')},logLevel:'error',esbuild:{jsx:'automatic'},
    plugins:[{name:'mock-detail',enforce:'pre',load(id){
      if(id.replaceAll('\\','/').endsWith('/dxm/transport.ts'))return 'export const request=(...args)=>window.mockRequest(...args)'
    }}],
    build:{write:false,lib:{entry,formats:['iife'],name:'DialogTest'},minify:'esbuild'}})
  const code=(Array.isArray(bundle)?bundle[0]:bundle).output[0].code
  assert.ok(code.includes('window.mockRequest'))
  if(process.platform!=='win32')return t.skip('Windows browser only')
  const {existsSync,mkdtempSync,writeFileSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {pathToFileURL}=await import('node:url')
  const {execFileSync}=await import('node:child_process')
  const browser=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean)
    .flatMap(dir=>['Microsoft/Edge/Application/msedge.exe','Google/Chrome/Application/chrome.exe'].map(bin=>join(dir,bin)))
    .find(file=>existsSync(file))
  const dir=mkdtempSync(join(tmpdir(),'mprofile-detail-'))
  try {
    const file=join(dir,'detail.html')
    writeFileSync(join(dir,'app.js'),code)
    const css=readFileSync('src/styles.css','utf8').replace('@import "tailwindcss";','')
    writeFileSync(file,`<!doctype html><meta charset="utf-8"><style>${css}</style><body><main></main><script src="app.js"></script>`)
    const html=execFileSync(browser,['--headless','--no-first-run','--no-default-browser-check','--disable-background-networking',
      '--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=6000','--dump-dom',pathToFileURL(file).href],
      {encoding:'utf8',timeout:25000,stdio:['ignore','pipe','pipe']})
    assert.equal(html.match(/data-check="([^"]+)"/)?.[1],'pass',html.slice(0,1200))
  }finally{rmSync(dir,{recursive:true,force:true,maxRetries:3})}
})

test('detail: paid and approved save one package without requesting a tracking number',async()=>{
  const packageId='123456789012345678'
  for(const state of ['paid','approved']){
    const action=logisticsAction({state},{orderState:state})
    assert.deepEqual(action,{kind:'save',state})
    const {call,reply}=await logisticsRequest('audit',{accountKey:'A',action:'saveProvider',packageIds:[packageId],
      provider:{authId:'900',saveType:'0',orderState:action.state}},{bor:{successList:[{id:packageId}],failList:[]}})
    assert.deepEqual(call,['/api/order/batchUpdateProvider.json','POST',[
      ['packageIds',packageId],['authId','900'],['orderState',state],['saveType','0'],['isAll','0']]])
    assert.equal(reply.success,1)
  }
})

test('detail: only a previously submitted package may be recommitted',()=>{
  for(const state of ['processed','allocated_has','allocated_out','ship_failed','shipped','voided','refound','risk_control']){
    const orderState=state==='voided'?'approved':state
    for (const status of ['success','fail','uncommit','committing','']){
      const row={state,commitStatus:status?'success':'',submitted:!!status}
      assert.deepEqual(logisticsAction(row,{orderState,commitPlatformStatus:status}),{kind:'reapply',committed:status==='success'})
    }
    assert.equal(logisticsAction({state},{orderState,submitted:true}).committed,true)
  }
  assert.equal(logisticsAction({state:'approved',voided:true},{orderState:'approved'}).kind,'reapply')
})

test('detail milestones skip picking and retain the shipping label and shipment flags',async()=>{
  const parentOrder={id:'123456789012345678',isPrintPl:1,isPrintMd:0,shippedTime:123}
  const d=(await detailRequest({parentOrder})).result.detail
  assert.deepEqual([...d.progress],[false,false,false,false,true])
  const printed=(await detailRequest({parentOrder:{...parentOrder,isPrintPl:0,isPrintMd:1,shippedTime:null}})).result.detail
  assert.deepEqual([...printed.progress],[false,false,false,true,false])
})


test('reopening the same package after tracking changes updates its XM number without touching child packages or issuing writes',async()=>{
  const id='123456789012345678'
  const parentOrder={id,packageNumber:'XMC2',shopId:'7',orderState:'processed',trackingNumber:'NEW'}
  const address={...Object.fromEntries(Object.keys(contactLabels).map(k=>[k,''])),contactPerson:'Test',country:'GB',detailAddress:'Road'}
  const {result,sent}=await detailRequest({parentOrder,address})
  const d=result.detail
  const child={packageId:'22',subNumber:'XMCHILD',child:true}
  const row={id,packageId:id,state:'processed',shopId:'7',hasParent:true,number:'XMC1',tracking:'NEW',
    products:[{packageId:id,subNumber:'XMC1',child:false},child]}
  assert.equal(sent.url,'/api/package/detail.json')
  assert.equal(sent.body.get('packageId'),id)
  const update=detailNumberUpdate(row,d)
  assert.deepEqual(update,{number:'XMC2'})
  const next=applyLogisticsUpdate(row,update)
  assert.equal(next.number,'XMC2')
  assert.equal(next.tracking,'NEW')
  assert.equal(next.products[0].subNumber,'XMC2')
  assert.equal(next.products[1],child)
  assert.equal(row.number,'XMC1')
  assert.equal(detailNumberUpdate(next,d),undefined)
  assert.equal(detailNumberUpdate(row,{...d,packageNumber:''}),undefined)
  assert.equal(detailNumberUpdate({...row,hasParent:false},d),undefined)
  assert.throws(()=>detailNumberUpdate(row,{...d,shopId:'8'}),/店铺/)
  const entry=detailContact('edge:one',row,d)
  assert.equal(entry.number,next.number)
  assert.equal(entry.id,id)
  assert.equal(entry.issue,'')
  const {result:wrong}=await detailRequest({parentOrder:{...parentOrder,id:'42'},address})
  assert.ok(wrong.error)
  assert.equal(wrong.detail,undefined)
})

import { canPrintLabel, labelStatusText, showLabelStatus } from '../src/lib/orderSearch.ts'

test('label actions: require the active parent, logistics authorization and successful application, independently of shipment',async()=>{
  const source={orderState:'shipped',commitPlatformStatus:'success',isPrintMd:false}
  const {rows}=await runSearch({code:0,data:{page:{list:[
    {...source,id:'11',authId:'0',applyTrackNumStatus:null},
    {...source,id:'12',authIdStr:'0',trackingNumber:'T1',applyTrackNumStatus:'success'},
    {...source,id:'13',authIdStr:'909',trackingNumber:'T2',applyTrackNumStatus:'success'},
    {...source,id:'14',authId:'909',commitPlatformStatus:'fail',applyTrackNumStatus:'success',isPrintMd:true,mdSignTimeStr:'2027-01-01 21:43'},
  ]}}})
  assert.deepEqual(Array.from(rows,canPrintLabel),[false,false,true,true])
  assert.ok(rows.every(r=>!showOrderActions(r) && showLabelStatus(r)))
  assert.equal(labelStatusText(rows[2]),'未打印面单')
  assert.equal(labelStatusText(rows[3]),'已打印面单\n2027-01-01 21:43')
  const row=rows[2]
  for (const patch of [{state:'approved'},{state:'processed'},{state:'refound'},{hasParent:false},{removed:true},
    {voided:true},{authId:'0'},{packageId:'0'},{applyTrackNumStatus:'fail'},{applyTrackNumStatus:'applying'}]){
    assert.equal(canPrintLabel({...row,...patch}),false)
  }
  assert.equal(canPrintLabel({...row,state:'allocated_has'}),true)
  assert.equal(showLabelStatus({...row,state:'allocated_out'}),true)
  assert.equal(showLabelStatus({...row,state:'processed'}),false)
  const changed=applyLogisticsUpdate(rows[3],{shipping:'New',tracking:'T3',authId:'999'})
  assert.equal(labelStatusText(changed),'未打印面单')
  assert.equal(canPrintLabel(changed),true)
})

test('print confirmation posts once with the correct IDs and only accepts an explicit matching success',async()=>{
  const packageId='123456789012345678',authId='123456789012345'
  const edit={kind:'confirmLabel',packageId,authId}
  const ok={id:packageId},bad={id:packageId,msg:'denied'}
  for(const [data,success] of [
    [{successList:[ok],failList:[]},true],
    [{successList:[],failList:[bad]},false],
    [{successList:[ok],failList:[bad]},false],
    [{successList:[{id:'another'}],failList:[]},false],
    [{successList:[],failList:[]},false],
    [null,false],
  ]){
    const {calls,result}=await mockEdit(edit,[{code:0,data}])
    assert.deepEqual(calls,[['/api/package/batchSetPrint.json?extralGroupItem=','POST',
      {packageIds:packageId,type:'1',isPrint:'1',authId}]])
    assert.equal(result.saved===true,success)
    if(success)assert.equal(result.packageId,packageId)
    else assert.ok(result.error)
  }
})

import { labelGroups, waitForLabel } from '../src/lib/labelJobs.ts'
import { retryIds } from '../src/lib/batchAudit.ts'

test('label groups isolate authorizations, preserve order and reject invalid or duplicate jobs',()=>{
  const hit=(key,authId,packageId,state='shipped')=>({key,row:{authId,packageId,state,hasParent:true,applyTrackNumStatus:'success'}})
  const a=hit('A','17','81'), b=hit('B','17','81'), c=hit('A','18','82'), d=hit('A','17','84')
  const list=labelGroups([a,b,c,d,a,hit('B','0','11'),hit('C','17','1','allocated_out')])
  assert.deepEqual(list,[[a,d],[b],[c]])
})

test('stop or timeout unblocks a stuck printer without accepting a late result',async()=>{
  for(const cancel of [true,false]){
    const signal=new AbortController()
    let done
    const pending=waitForLabel(new Promise(resolve=>{done=resolve}),signal.signal,10)
    if(cancel)signal.abort()
    await assert.rejects(pending,/打印队列/)
    done('Late printer')
    assert.equal(await waitForLabel(Promise.resolve('Next'),new AbortController().signal,50),'Next')
  }
})

test('retry selects only unambiguous failures from this account and chunk',async()=>{
  const rows=[{packageId:'21',number:'XM1'},{packageId:'22',number:'XM2'}]
  const packageIds=['21','22']
  const query={action:'audit',accountKey:'A',packageIds}
  const {reply}=await logisticsRequest('audit',query,{successList:[{id:''}],failList:[{id:'XM2'}]})
  assert.deepEqual(retryIds(reply,packageIds,rows),['22'])
  assert.deepEqual(retryIds(reply,['21'],rows),[])
  assert.deepEqual(retryIds(reply,packageIds,[...rows,{packageId:'21',number:'XM2'}]),[])
  const mixed=await logisticsRequest('audit',{...query,action:'applyTracking'},{bor:{successList:[{id:'22'}],failList:[{id:'22'},{id:'21'}]}})
  assert.deepEqual(retryIds(mixed.reply,packageIds,rows),['21'])
  assert.deepEqual(retryIds({failed:1,failedIds:['']},packageIds,rows),[])
})

import {parseSource,encodeSource,sourceLink} from '../src/lib/sources.ts'
test('GZ source format preserves multiple links, zeroes, unknown metadata',()=>{
  const data='{"price":"0","weight":"180"}|https://detail.1688.com/offer/1.html|https://example.org/2'
  assert.equal(encodeSource(parseSource(data)),data)
  assert.equal(encodeSource(parseSource('{"note":"a","weight":"2"}')),'{"note":"a","price":"","weight":"2"}')
  assert.equal(encodeSource(parseSource('legacy|other')),'legacy|other')
  assert.throws(()=>encodeSource({...parseSource(''),links:['a|b']}))
  assert.equal(sourceLink('http://detail.1688.com/offer/1.html').buyer,true)
  assert.equal(sourceLink('https://evil1688.com').buyer,false)
  assert.equal(sourceLink('javascript:alert(1)'),undefined)
})

test('buyer workbench separates login, authenticated, challenge and unknown pages',()=>{
  for(const [innerText,expected] of [['买家工作台 待付款 2','in'],['请登录','out'],['安全验证 请登录','unknown'],['网络异常','unknown'],['','unknown']]){
    const document={body:{innerText},querySelector:()=>null}
    vm.runInNewContext(readFileSync('src-tauri/src/buyer_check.js','utf8'),{location:{origin:'https://work.1688.com'},document,setTimeout:f=>f()})
    assert.equal(document.title,'mprofile:buyer:'+expected)
  }
})

const sourceScript=readFileSync('src-tauri/src/dianxiaomi_source.js','utf8')
const indexPath='/api/dxmCommodityProduct/index.json'
const readPath='/api/order/getProductAndGoodsSourceUrl.json'
const savePath='/api/comm/updateAllSourceUrl.json'
const sourcePage=(...items)=>({code:0,data:{page:{list:items.map(item=>({dxmCommodityProductList:[item]}))}}})
const sourceOk={code:0,data:{platformProductIdStr:'123456789012345678',productSourceUrl:'url'}}
const missingProduct={code:-1,msg:'配对商品不存在',data:null}
function sourceClient(handle,storage=new Map()){
  const calls=[],replies=new Map()
  const window={__TAURI__:{event:{emitTo(_,id,value){replies.set(id,value)}}}}
  async function run(args={},accountKey='edge:1'){
    const source={orderProductId:'21',owner:'9',platform:'woocomm',...args}
    const requestId=String(replies.size)+'-'+source.orderProductId
    await vm.runInNewContext(sourceScript,{
      location:{origin:'https://www.dianxiaomi.com'},URLSearchParams,AbortController,setTimeout,clearTimeout,window,
      __MPROFILE_QUERY__:{requestId,accountKey,source},
      localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
      fetch:async(url,opts)=>{
        const params=Object.fromEntries(opts.body||[])
        calls.push({url,params,method:opts.method})
        const reply=await handle(url,params,source)
        return {ok:true,text:async()=>typeof reply==='string'?reply:JSON.stringify(reply)}
      }
    })
    return replies.get('dxm-orders-'+requestId)
  }
  return {calls,run,storage}
}

test('warehouse lookup is lazy, coalesced and persistent, with exact per-owner product IDs',async()=>{
  const id='222222222222222222'
  const handle=(path,params,source)=>path===indexPath?
    sourcePage({id:'18',isDel:1},{id:'19',puid:7},{id:'9'.repeat(33)},{idStr:source.owner==='9'?id:'31',id:99,puid:+source.owner}):sourceOk
  const a=sourceClient(handle)
  const results=await Promise.all([a.run(),a.run({orderProductId:'22'})])
  assert.ok(results.every(r=>r.id==='123456789012345678' && r.raw==='url'))
  assert.deepEqual(a.calls[0],{url:indexPath,params:{id:''},method:'POST'})
  assert.equal(a.calls.length,3)
  assert.deepEqual(a.calls.slice(1).map(c=>c.params.goodsId),[id,id])
  assert.deepEqual([...a.storage.values()],[id])
  const b=sourceClient(handle,a.storage)
  await b.run()
  assert.deepEqual(b.calls,[{url:readPath,method:'POST',params:{orderProductId:'21',platform:'woocomm',goodsId:id}}])
  await b.run({owner:'8'})
  assert.equal(b.calls.at(-1).params.goodsId,'31')
  assert.equal(b.storage.size,2)
})

test('deleted warehouse product is replaced once even for simultaneous stale reads',async()=>{
  let stale=false
  const c=sourceClient((url,p)=>url===indexPath?sourcePage({id:'61'},{id:62}):
    stale && p.goodsId==='61'?missingProduct:sourceOk)
  await c.run()
  stale=true
  c.calls.length=0
  const results=await Promise.all([c.run(),c.run({orderProductId:'23'})])
  assert.ok(results.every(r=>r.raw==='url'))
  assert.equal(c.calls.filter(c=>c.url===indexPath).length,1)
  assert.deepEqual(c.calls.filter(c=>c.url===readPath).map(c=>c.params.goodsId),['61','61','62','62'])
  assert.deepEqual([...c.storage.values()],['62'])
})

test('no empty goodsId, no unbounded retries and no rotation for unrelated failures',async()=>{
  const empty=sourceClient(()=>sourcePage({idStr:'0',id:null},{isDel:'1',id:'22'}))
  assert.match((await empty.run()).error,/没有可用的仓库商品/)
  assert.equal(empty.calls.length,1)
  for(const error of [missingProduct,{code:-1,msg:'登录失效'}]){
    const c=sourceClient(url=>url===indexPath?sourcePage({id:'61'},{id:'62'}):error)
    assert.equal((await c.run()).error,error.msg)
    assert.equal(c.calls.length,error===missingProduct?4:2)
    assert.equal(c.storage.size,error===missingProduct?0:1)
  }
})

test('source saves use the platform ID from the loaded row with no preflight or mutation retry',async()=>{
  const c=sourceClient(path=>path===indexPath?sourcePage({id:'87'}):sourceOk)
  const {id}=await c.run()
  c.calls.length=0
  const change={id,sourceUrl:'new'}
  assert.equal((await c.run({change})).saved,true)
  assert.deepEqual(c.calls,[{url:savePath,params:{id,platform:'woocomm',sourceUrl:'new'},method:'POST'}])
  const failed=sourceClient(()=>missingProduct)
  assert.equal((await failed.run({change})).error,missingProduct.msg)
  assert.equal(failed.calls.length,1)
})

test('warehouse product numeric JSON tokens retain their digits even without idStr',async()=>{
  const c=sourceClient(url=>url===indexPath?
    '{"code":0,"data":{"page":{"list":[{"dxmCommodityProductList":[{"id":9007199254740993}]}]}}}':
    url==='/api/userIn.json'?{code:0,data:{puid:9}}:sourceOk)
  assert.equal((await c.run({owner:''})).raw,'url')
  assert.equal(c.calls.at(-1).params.goodsId,'9007199254740993')
})

test('171 orders, 50 per page: list directions, toggles and jumps are global in all orders and pending review', async () => {
  for (const [state,field,firstFlag] of [['-1','order_create_time','1'],['paid','order_pay_time','0']]) {
    let filters={...defaults,...groupFilters(state),pageSize:50}
    assert.equal(filters.orderField,field)
    for (const flag of [firstFlag,firstFlag==='1'?'0':'1',firstFlag]) {
      assert.equal(filters.ascending,flag==='0')
      const expected=Array.from({length:171},(_,i)=>flag==='1'?171-i:i+1)
      for (const keys of [['a'],['a','b','c']]) {
        const input=keys.map(key=>({key,page:1,offset:0}))
        const read=async(key,pageNo)=>{
          const stream=expected.filter(n=>keys[n%keys.length]===key)
          const list=stream.slice((pageNo-1)*50,pageNo*50).map(n=>({
            id:String(n),orderCreateTime:1700000000000+n*1000,orderPayTime:1700000000000+n*1000,
          }))
          const response=await runSearch({code:0,data:{page:{list,pageSize:50,totalSize:stream.length}}},
            {filters,pageNo,content:''},{state:state==='-1'?'':state,orderField:field,isSearch:flag,pageSize:'50',pageNo:String(pageNo)})
          assert.ok(response.rows,response.error)
          return response
        }
        const first=await mergePage(input,filters,read)
        assert.equal(first.total,171)
        const ids=batch=>batch.hits.map(hit=>Number(hit.row.id))
        const actual=ids(first)
        let current=first
        while(current.more && actual.length<171){
          current=await mergePage(current.next,filters,read)
          assert.equal(current.errors.length,0)
          assert.ok(current.hits.length)
          actual.push(...ids(current))
        }
        assert.deepEqual(actual,expected)
        assert.equal(current.more,false)
        for(const page of [4,2,3]){
          const cursor=await locatePage(first.next,filters,read,page)
          const jumped=await mergePage(cursor,filters,read)
          assert.deepEqual(ids(jumped),expected.slice((page-1)*50,page*50))
        }
      }
      filters={...filters,...nextSort(filters,field)}
    }
  }
})

test('one shop keeps server ordering even when displayed SKU differs from the server sort key',async()=>{
  const rows=['Z9','A1','Z1'].map(sku=>({products:[{sku}]}))
  const filters={...defaults,orderField:'sku',ascending:true}
  const result=await mergePage([{key:'one',page:1,offset:0}],filters,async()=>({rows,total:3,pages:1}))
  assert.deepEqual(result.hits.map(h=>h.row.products[0].sku),['Z9','A1','Z1'])
})
