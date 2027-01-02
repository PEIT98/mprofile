import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deflateRawSync,crc32} from 'node:zlib'
import {convert,parseRates,adjust,weight} from '../src/lib/freight/rates.ts'
import {revised} from '../src/lib/freight/storage.ts'

// Synthetic files only. No customer rate cards or workbook metadata are shipped.
function zip(files){
  const data=[],directory=[]
  let offset=0
  for(const [name,s] of Object.entries(files)){
    const bytes=Buffer.from(s),packed=deflateRawSync(bytes),file=Buffer.from(name)
    const local=Buffer.alloc(30),central=Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20,4)
    local.writeUInt16LE(8,8)
    local.writeUInt32LE(crc32(bytes),14)
    local.writeUInt32LE(packed.length,18)
    local.writeUInt32LE(bytes.length,22)
    local.writeUInt16LE(file.length,26)
    central.writeUInt32LE(0x02014b50)
    local.copy(central,6,4)
    central.writeUInt32LE(offset,42)
    data.push(local,file,packed)
    directory.push(central,file)
    offset+=local.length+file.length+packed.length
  }
  const tail=Buffer.alloc(22)
  tail.writeUInt32LE(0x06054b50)
  tail.writeUInt16LE(directory.length/2,8)
  tail.writeUInt16LE(directory.length/2,10)
  tail.writeUInt32LE(Buffer.concat(directory).length,12)
  tail.writeUInt32LE(offset,16)
  return Uint8Array.from(Buffer.concat([...data,...directory,tail])).buffer
}
const book=zip({
  'xl/workbook.xml':'<workbook><sheets><sheet name="样例甲" r:id="s1"/><sheet name="样例乙" r:id="s2"/><sheet name="税率表" r:id="aux"/><sheet name="澳大利亚分区邮编" r:id="post"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="s1" Target="worksheets/sheet4.xml"/><Relationship Id="s2" Target="/xl/worksheets/test.xml"/><Relationship Id="aux" Target="worksheets/tax.xml"/><Relationship Id="post" Target="worksheets/post.xml"/></Relationships>',
  'xl/worksheets/post.xml':'<worksheet><sheetData><row r="1"><c r="B1" t="str"><v>样例甲</v></c></row>'+
    '<row r="2"><c r="B2" t="str"><v>邮编</v></c><c r="C2" t="str"><v>YT分区</v></c></row>'+
    '<row r="3"><c r="B3" t="str"><v>0200</v></c><c r="C3" t="str"><v>2区</v></c></row></sheetData></worksheet>',
  'xl/sharedStrings.xml':'<sst><si><t>国家</t></si><si><r><t>意大</t></r><r><t>利</t></r></si></sst>',
  ...Object.fromEntries(['sheet4','test','tax'].map(key=>['xl/worksheets/'+key+'.xml',
    '<worksheet><sheetData><row r="2"><c r="B2" t="s"><v>0</v></c><c r="G2" t="inlineStr"><is><t>操作费</t></is></c><c r="H2" t="inlineStr"><is><t>运费</t></is></c></row>'+
    '<row r="4"><c r="B4" t="s"><v>1</v></c><c r="C4" t="str"><v>'+key+'</v></c><c r="F4" t="str"><v>0&lt;W≤0.5</v></c><c r="G4"><v>6</v></c><c r="H4"><f>2*10</f><v>20</v></c></row>'+
    '<row r="5"><c r="B5"/><c r="F5"><v>0.5-1KG</v></c><c r="G5"><v>7</v></c><c r="H5"><v>21</v></c></row></sheetData><mergeCells><mergeCell ref="B4:B5"/></mergeCells></worksheet>']))
})

test('rate card: ZIP relationships, cached formulas, shared strings, merges, separate channels',async()=>{
  const list=await parseRates(book)
  assert.equal(list.length,2)
  assert.notEqual(list[0].key,list[1].key)
  const [a,b]=list[0].rates
  assert.deepEqual([a.price,a.fee,a.low,a.high,b.country],[20,6,0,500,'意大利'])
  assert.deepEqual(weight('４.000kg-30kg'),{low:4000,high:30000})
  const broken=book.slice(0)
  new Uint8Array(broken)[58]^=8
  await assert.rejects(parseRates(broken))
})
test('rate card: independent regional, end carrier and weight billing data',()=>{
  const sheet=rows=>convert({name:'示例',rows:new Map(rows)})[0]
  const yun=sheet([[4,{B:'国家/地区',C:'参考时效',E:'重量(KG)',H:'运费',I:'挂号费'}],
    [5,{B:'甲',D:'1区',E:'0＜W≤2',H:'10',I:'3'}],
    [6,{B:'国家/地区',E:'重量(KG)',H:'首重',I:'续重'}],
    [7,{B:'乙',E:'0＜W≤1',H:'16',I:'4'}],[8,{B:'乙',E:'1＜W≤3',I:'4'}]])
  assert.deepEqual(yun.rates.map(r=>r.stepped),[false,true])
  assert.equal(yun.issues.length,1)
  const px=sheet([[4,{C:'国家/地区',E:'报价区域'}],[5,{G:'运费',H:'挂号费'}],
    [6,{C:'丙',D:'T',E:'华东',F:'0<W≤2',G:'20',H:'4'}]])
  assert.equal(px.rates[0].region,'华东')
  const ywd=sheet([[2,{C:'二字代码',D:'重量区间',E:'运费',F:'操作费'}],
    [3,{B:'测试（A）',C:'XX',D:'0-3KG',E:'9',F:'1',H:'A'}],
    [4,{B:'测试（B）',C:'XX',D:'0-3KG',E:'9',F:'2',H:'B'}]])
  assert.notEqual(ywd.rates[0].region,ywd.rates[1].region)
})
test('rate card: latest SF table, distinct discounted Amazon rate and reversible adjustments',()=>{
  const header={A:'序号',B:'Country',C:'国家名称',H:'折让率',I:'折后价',K:'折后价',L:'操作费',M:'重量'}
  const row={C:'甲',I:'8',K:'9',L:'2',M:'0-1kg'}
  const list=convert({name:'服装专线',rows:new Map([[1,{A:'2025.1.1日生效'}],[2,{A:'服装专线'}],[3,header],[4,row],
    [5,{A:'2025-3-1日生效'}],[6,{A:'服装专线/服装专线-Amazon'}],[7,header],[8,row]])})
  assert.deepEqual(list.map(c=>c.rates[0].price),[8,9])
  assert.ok(list.every(c=>c.date==='2025-03-01'&&c.rates.length===1))
  const previous=revised(list[0],'mock.xlsx')
  const a=adjust(previous.active.rates[0],'adjusted','percent',-5)
  const next=revised({...list[0],rates:[a]},'mock.xlsx',previous.active)
  assert.equal(next.previous.rates[0].price,8)
  assert.equal(next.active.rates[0].adjusted,7.6)
  assert.equal(adjust(a,'adjusted','reset',0).adjusted,undefined)
  assert.throws(()=>adjust(a,'adjustedFee','add',-20))
})

test('freight window: two columns, direct prices and persistent defaults across browser restart',async t=>{
  const {build}=await import('vite')
  const {resolve,join}=await import('node:path')
  const {existsSync,mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {createServer}=await import('node:http')
  const {execFile}=await import('node:child_process')
  const {promisify}=await import('node:util')
  const bundle=await build({configFile:false,define:{'process.env.NODE_ENV':JSON.stringify('production')},logLevel:'error',
    esbuild:{jsx:'automatic'},build:{write:false,lib:{entry:resolve('scripts/freight-dialog-test.js'),formats:['iife'],name:'FreightTest'}}})
  const output=(Array.isArray(bundle)?bundle[0]:bundle).output
  const code=output[0].code
  const css=output.find(item=>item.fileName.endsWith('.css')).source
  if(process.platform!=='win32')return t.skip('Windows browser only')
  const browser=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean)
    .flatMap(dir=>['Microsoft/Edge/Application/msedge.exe','Google/Chrome/Application/chrome.exe'].map(bin=>join(dir,bin)))
    .find(file=>existsSync(file))
  const dir=mkdtempSync(join(tmpdir(),'mprofile-rates-'))
  // Virtual timers race IndexedDB and worker startup. Keep the page load open
  // until the browser completes the full transaction, with a real-time limit.
  let finish
  let done
  const server=createServer((req,res)=>{
    if(req.url==='/'||req.url==='/?reopen'||req.url==='/?manual'){
      res.setHeader('Content-Type','text/html; charset=utf-8')
      res.end('<!doctype html><style>'+css+'</style><body><main></main><img hidden src="/wait"><script>window.mockBook="'+Buffer.from(book).toString('base64')+'"</script><script src="/app.js"></script>')
    }else if(req.url==='/app.js'){
      res.setHeader('Content-Type','application/javascript; charset=utf-8')
      res.end(code)
    }else if(req.url==='/wait')done.then(()=>res.end())
    else if(req.url==='/done'){finish();res.end()}
    else res.writeHead(404).end()
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  let timeout
  try{
    const url='http://127.0.0.1:'+server.address().port+'/'
    for(const suffix of ['','?reopen','?manual']){
      done=new Promise(resolve=>{finish=resolve})
      timeout=setTimeout(finish,40000)
      const {stdout}=await promisify(execFile)(browser,['--headless','--window-size=1164,860','--no-first-run','--no-default-browser-check','--disable-background-networking',
        '--user-data-dir='+join(dir,'profile'),'--dump-dom',url+suffix],{encoding:'utf8',timeout:50000})
      assert.equal(stdout.match(/data-check="([^"]+)"/)?.[1],'pass',stdout.match(/<main>[\s\S]*?<\/main>/)?.[0].slice(0,500))
      clearTimeout(timeout)
    }
  }finally{
    clearTimeout(timeout);finish();server.close();server.closeAllConnections()
    rmSync(dir,{recursive:true,force:true,maxRetries:5})
  }
})

import {normalize,compare,cost,interval,category,pxRules,weightInput} from '../src/lib/freight/quote.ts'
import {destination} from '../src/lib/freight/countries.ts'
function legacy(bands,country='美国',region='',note=''){
  return {carrier:'云途',code:'sample',name:'普货',rates:bands.map((band,i)=>({
    row:i+1,band,country,region,price:20,fee:4,note,stepped:false
  }))}
}
test('freight: closed gram bands, strict inequalities, mixed units, shared and inclusive boundaries',()=>{
  for(const [raw,lo,hi] of [['0 ＜ W ≤ 0.1',1,100],['0.101-0.2KG',101,200],['0.2<W≤0.45',201,450],
    ['1.501kg-30kg',1501,30000],['2 < W <= 10',2001,10000],['0.5≤W<1',500,999],['1g-0.1kg',1,100]]){
    const v=interval(raw)
    assert.deepEqual([v.fromG,v.toG],[lo,hi])
  }
  assert.equal(interval('4<W≤2'),undefined)
  const c=normalize(legacy(['0.3-2KG','0-0.3KG','2-30KG']))
  for(const [g,row] of [[1,2],[300,2],[301,1],[2000,1],[2001,3],[30000,3]]){
    assert.deepEqual(compare([c],'us','',g).results.map(x=>x.r.row),[row])
  }
  assert.equal(compare([c],'US','',30001).results.length,0)
  assert.equal(weightInput('0.101',true),101)
  assert.equal(weightInput('0.1011',true),102)
})
test('freight: DXM codes, aliases, source mismatches, multiple delivery regions and overlaps',()=>{
  assert.equal(destination('aland island').code,'AX')
  assert.equal(destination('英国').code,'GB')
  assert.equal(destination('UNITED kingdom').code,'GB')
  const c=normalize(legacy(['0-1KG'],'捷克','CK · carrier'))
  assert.equal(c.rates[0].code,'CZ')
  assert.match(c.rates[0].warning,/CK/)
  for(const q of ['捷克共和国','捷克','cz','CZECH REPUBLIC'])assert.equal(compare([c],q,'',100).results.length,1)
  assert.equal(compare([c],'CK','',100).results.length,0)
  const au=legacy(['0-1KG','0-1KG'],'澳大利亚/1区','华东')
  au.rates[1].country='澳大利亚/2区'
  assert.equal(compare([normalize(au)],'AU','',100).results.length,2)
  const overlap=compare([normalize(legacy(['0-1KG','0-30KG']))],'US','',500)
  assert.equal(overlap.results.length,0)
  assert.equal(overlap.conflicts.length,1)
})
test('freight: adjusted prices, minimum and step, optional purchase, sorting and unavailable lanes',()=>{
  const c=legacy(['0<W≤2'],'美国','','最低 0.1 kg · 进位 0.05 kg')
  c.rates[0].adjusted=30
  c.rates[0].adjustedFee=2
  const [r]=normalize(c).rates
  assert.equal(cost(r,1).shipping,5)
  assert.equal(cost(r,101).shipping,6.5)
  assert.equal(cost(r,101).total,undefined)
  assert.equal(cost(r,101,0).total,6.5)
  assert.equal(cost(r,101,20.55).total,27.05)
  const stepped={...r,stepped:true,minimum:500,increment:500}
  assert.equal(cost(stepped,500).shipping,30)
  assert.equal(cost(stepped,501).shipping,32)
  assert.equal(cost(stepped,1001).shipping,34)
  assert.equal(cost({...stepped,blocked:true},100),undefined)
  assert.equal(cost({...stepped,factor:0.5,pack:50},451).shipping,16)
  const c2=normalize(legacy(['0-2KG']))
  assert.deepEqual(compare([normalize(c),c2],'US','',101).results.map(v=>v.shipping),[6.02,6.5])
  assert.equal(compare([c2],'US','带电',101).results.length,0)
})
test('freight: cargo labels and 4PX notes respect country scope',()=>{
  assert.deepEqual(['标快普货','带电','服装专线','敏感货','化妆品类','其他'].map(category),['普货','带电','服装','特货','化妆品','待确认'])
  const lines=['美国、加拿大：最低重量为50G，不足50G按50G计费，超过50G按1G进位；','日本：最低计费重0.5KG，超过0.5KG后按每0.5KG进位；']
  assert.deepEqual(pxRules(lines,'美国'),{minimum:50,increment:1})
  assert.deepEqual(pxRules(lines,'日本'),{minimum:500,increment:500})
  assert.deepEqual(pxRules(lines,'英国'),{minimum:0,increment:1})
})

import {attachZones,zoneTables,postalKey,lookup} from '../src/lib/freight/zones.ts'
import {withLabels,labelsOf,pricing} from '../src/lib/freight/quote.ts'
import {parseBook} from '../src/lib/freight/rates.ts'
test('freight: workbook reads only supported postcode annexes, preserving leading zeros',async()=>{
  const result=await parseBook(book)
  assert.equal(result.tables.length,1)
  assert.equal(result.tables[0].map[200],'2')
  assert.equal(postalKey('AU','０８００'),'0800')
  assert.equal(postalKey('AU','800'),'')
  assert.equal(postalKey('AR','C1001abc'),'1001')
  assert.equal(postalKey('AR','1001'),'1001')
  assert.equal(postalKey('AR','C1001A'),'')
})
test('freight: same postcode resolves per AU matrix including other carriers, preserving unzoned prices',()=>{
  const tables=zoneTables({name:'澳大利亚分区邮编',rows:new Map([
    [1,{B:'样例甲',E:'样例乙'}],[2,{B:'邮编',C:'YT分区',E:'邮编',F:'YT分区'}],
    [3,{B:'0800',C:'2区',E:'0800',F:'3区'}],[4,{B:'1000',C:'1区',E:'1000',F:'1区'}],
    [5,{E:'2000',F:'2区'}]])})
  const make=(sheet,n,carrier='云途')=>{
    const c=legacy(Array(n||1).fill('0<W≤2'),'澳大利亚')
    Object.assign(c,{sheet,carrier})
    c.rates.forEach((r,i)=>{r.region=n?(i+1)+'区':'华东'})
    return normalize(c)
  }
  const all=attachZones([make('样例甲',2),make('样例乙',3),make('例丙',3,'4PX'),make('不分区',0)],tables)
  const check=(postal,zone='')=>compare(all,'澳大利亚','',500,undefined,{postal,zone}).results.map(x=>x.r.area)
  assert.deepEqual(check('0800'),['2区','3区','3区','华东'])
  assert.deepEqual(check('','2区'),['2区','2区','2区','华东'])
  assert.deepEqual(check('9999'),['华东'])
  assert.equal(check('').length,9)
  assert.equal(lookup(all[2],'AU','0800'),'3区')
})
test('freight: AR names, CPA, manual zone and missing coverage',()=>{
  const tables=zoneTables({name:'阿根廷分区邮编',rows:new Map([
    [2,{B:'专线(带电)'}],[3,{B:'邮编',E:'分区'}],[4,{B:'1001',E:'一区'}],[5,{B:'2000',E:'二区'}]])})
  const c=legacy(['0-3KG','0-3KG','0-3KG'],'阿根廷')
  c.sheet='专线（带电）'
  c.rates[0].region='1区'
  c.rates[1].region='2区'
  const check=(postal,zone='')=>compare(attachZones([normalize(c)],tables),'AR','',300,undefined,{postal,zone}).results.map(x=>x.r.area)
  assert.deepEqual(check('C1001ABC'),['1区',''])
  assert.deepEqual(check('','2区'),['2区',''])
  assert.deepEqual(check('9999'),[''])
})
test('freight: tags, Japanese first and extra steps, and markup on converted cost',()=>{
  const c=legacy(['0-2KG'],'日本','','最低 0.5 kg · 进位 0.5 kg')
  Object.assign(c.rates[0],{stepped:true,price:40,fee:5})
  const updated=withLabels(normalize(c),['普货','服装','店铺 A','店铺 A'])
  assert.deepEqual(labelsOf(updated),['普货','服装','店铺 A'])
  for(const tag of labelsOf(updated)){
    for(const [g,expected] of [[1,40],[500,40],[501,45],[1000,45],[1001,50]]){
      const [{shipping,total}]=compare([updated],'JP',tag,g,30).results
      assert.equal(shipping,expected)
      assert.equal(total,expected+30)
    }
  }
  assert.deepEqual(pricing(70,7,20),{cost:10,profit:2,selling:12})
  assert.equal(pricing(70,0,20),undefined)
  assert.equal(pricing(70,7,-1),undefined)
})

import {readPrice,editPrice} from '../src/lib/freight/prices.ts'
test('freight price editor: explicit zero, decimals, invalid entries and original values',()=>{
  for(const bad of [' ','','NaN','1e4','1.2345678','-2','1000001','1,234','+5'])assert.equal(readPrice(bad),undefined)
  assert.equal(readPrice('０．５'),0.5)
  assert.equal(readPrice('0'),0)
  assert.equal(readPrice('.123456'),0.123456)
  const c=normalize(legacy(['0-1KG','1-2KG']))
  c.key='mock'
  const initial=revised(c,'mock.xlsx')
  const a=editPrice(initial,1,{adjusted:25.5})
  const b=editPrice(a,1,{adjustedFee:0})
  const rate=b.active.rates[0]
  assert.equal(cost(rate,500).shipping,12.75)
  assert.equal(b.previous.rates[0].adjusted,25.5)
  assert.equal(b.previous.rates[0].adjustedFee,undefined)
  assert.equal(initial.active.rates[0].adjusted,undefined)
  assert.equal(b.active.rates[1],initial.active.rates[1])
  assert.equal(editPrice(b,1,{adjusted:25.5}),b)
  const restored=editPrice(b,1,{adjusted:rate.price,adjustedFee:rate.fee})
  assert.equal(restored.active.rates[0].adjusted,undefined)
  assert.equal(restored.active.rates[0].adjustedFee,undefined)
  assert.throws(()=>editPrice(initial,99,{adjusted:3}))
  assert.throws(()=>editPrice(initial,1,{adjusted:3,adjustedFee:-1}))
  assert.equal(initial.active.rates[0].price,20)
})
test('freight price editor: first and additional units remain separate',()=>{
  const raw=legacy(['0-2KG'],'日本','','最低 0.5 kg · 进位 0.5 kg')
  raw.rates[0].stepped=true
  const saved=revised(normalize(raw),'mock.xlsx')
  const next=editPrice(saved,1,{adjusted:31,adjustedFee:6})
  assert.equal(cost(next.active.rates[0],500).shipping,31)
  assert.equal(cost(next.active.rates[0],501).shipping,37)
})

import {initializeEmpty,verifySheet,listSpaces,sheetId,columns,createSheet,publish,decode,head,readSheet,revision} from '../src/lib/freight/vika.ts'
function vikaMock(){
  let seq=0,rows=[]
  const fields=columns.map(name=>['物流项目','报价数据'].includes(name)
    ? {name,type:'Text'} : {name,type:'SingleText',property:{}})
  const request=async(action,payload={})=>{
    if(action==='create'){assert.deepEqual(payload.fields,fields);return {id:'dstTest'}}
    if(action==='fields')return {fields}
    if(action==='list')return {total:rows.length,records:structuredClone(rows).reverse()}
    if(action==='remove'){
      const ids=payload.ids.split(',')
      assert.ok(ids.length<=10)
      rows=rows.filter(r=>!ids.includes(r.recordId))
      return
    }
    assert.ok(payload.records.length<=10)
    for(const row of structuredClone(payload.records)){
      if(action==='add')rows.push({...row,recordId:'rec'+(++seq)})
      else if(action==='update')Object.assign(rows.find(r=>r.recordId===row.recordId).fields,row.fields)
      else assert.fail(action)
    }
  }
  return request
}
test('Vika: checked whole-library replacement, interrupted upload, cleanup and bad data',async()=>{
  const request=vikaMock()
  assert.equal(await createSheet(request),'dstTest')
  const {channels,tables}=await parseBook(book)
  const first=withLabels(channels[0],['特货','测试'])
  first.rates[1].adjustedFee=0
  const quotes=Array.from({length:14},(_,i)=>revised({...first,key:'channel'+i},'mock.xlsx').active)
  const data={quotes,zones:tables,defaults:{exchange:'7.12345',margin:'0'}}
  const send=(req,local)=>publish(req,local,()=>true,()=>{})
  await send(request,data)
  const read=async()=>decode(await readSheet(request))
  assert.deepEqual(await read(),JSON.parse(JSON.stringify(data)))
  const next={...data,quotes:quotes.slice(0,1),defaults:{exchange:'',margin:'18.5'}}
  const failOn=operation=>(action,payload)=>{
    if(action===operation)throw Error('offline')
    return request(action,payload)
  }
  await assert.rejects(send(failOn('update'),next),/offline/)
  assert.equal((await read()).quotes.length,14)
  await assert.rejects(send(failOn('remove'),next),/清理/)
  assert.deepEqual(await read(),JSON.parse(JSON.stringify(next)))
  await send(request,next)
  const rows=await readSheet(request)
  assert.equal(rows.length,6)
  assert.equal(head(rows).fields.渠道数,'1')
  const rate=rows.find(r=>r.fields.分片==='R0.1')
  const dir=rows.filter(r=>r.fields.记录类型==='渠道目录')
  assert.equal(dir.length,1)
  assert.equal(dir[0].fields.报价条数,'2')
  assert.equal(dir[0].fields.物流商,quotes[0].carrier)
  const updates=[{recordId:rate.recordId,fields:{公斤价:'33.5',每票费:'0'}},
    {recordId:head(rows).recordId,fields:{汇率:'7.17',利润率百分比:'0'}}]
  await request('update',{records:updates})
  assert.notEqual(await revision(rows),await revision(await readSheet(request)))
  const online=await read()
  assert.equal(online.quotes[0].rates[1].adjusted,33.5)
  assert.equal(online.quotes[0].rates[1].adjustedFee,0)
  assert.deepEqual(online.defaults,{exchange:'7.17',margin:'0'})
  await request('update',{records:[{recordId:rate.recordId,fields:{公斤价:'-5'}}]})
  await assert.rejects(read(),/公斤价/)
  await send(request,next)
  assert.deepEqual(await read(),JSON.parse(JSON.stringify(next)))
  await assert.rejects(send(request,{...data,quotes:[]}))
  await publish(request,data,()=>false,()=>{})
  assert.equal((await read()).quotes.length,1)
  for(const r of rows)if(r.fields.报价数据)r.fields.报价数据+='a'
  await assert.rejects(decode(rows),/校验/)
  await request('add',{records:[{fields:{物流项目:'other'}}]})
  await assert.rejects(send(request,data),/非报价/)
})
test('Vika: identify target, initialize a default blank sheet, resume after 400 and sync using original title',async()=>{
  assert.equal(sheetId('https://api.vika.cn/fusion/v1/datasheets/dstTest/records?viewId=viwAny'),'dstTest')
  assert.equal(sheetId('spcExample'),'')
  const space={id:'spcDemo',name:'样例空间站'}
  assert.deepEqual(await listSpaces(async()=>({spaces:[space]})),[space])
  const fields=[{name:'标题',type:'Text',isPrimary:true},{name:'选项',type:'SingleSelect'},{name:'附件',type:'Attachment'}]
  const storage=vikaMock()
  let stop=true
  const request=async(action,payload)=>{
    if(action==='fields')return {fields}
    if(action==='addField'){
      assert.equal(payload.space,space.id)
      if(payload.field.type==='Text')assert.ok(!Object.hasOwn(payload.field,'property'))
      else assert.deepEqual(payload.field.property,{})
      if(stop&&fields.length===6)throw Error('400 invalid field')
      assert.ok(!fields.some(f=>f.name===payload.field.name))
      fields.push(payload.field)
      return {}
    }
    if(action==='update'||action==='add')for(const r of payload.records){
      assert.ok(!Object.hasOwn(r.fields,'物流项目'))
      assert.ok(r.fields.标题)
    }
    return storage(action,payload)
  }
  await storage('add',{records:[{fields:{附件:[]}}, {fields:{}},{fields:{标题:null}}]})
  await assert.rejects(verifySheet(request),/初始化空表/)
  assert.equal(await initializeEmpty(request,space.id,()=>false,()=>{}),false)
  assert.equal(fields.length,3)
  await assert.rejects(initializeEmpty(request,space.id,()=>true,()=>{}),/400 invalid field/)
  stop=false
  await initializeEmpty(request,space.id,()=>true,()=>{})
  assert.equal(fields.length,26)
  assert.equal(await verifySheet(request),true)
  const {channels,tables}=await parseBook(book)
  const local={quotes:channels.map(c=>revised(c,'mock.xlsx').active),zones:tables,defaults:{margin:'0',exchange:'7.25'}}
  for(let i=0;i<2;i++){
    await publish(request,local,()=>true,()=>{})
    assert.deepEqual(await decode(await readSheet(request)),JSON.parse(JSON.stringify(local)))
  }
})
test('Vika: ordinary data or extra fields must never be initialized or cleared',async()=>{
  for(const cells of [{标题:'现有资料'},{附件:[{name:'keep.pdf'}]},{选项:'保留'},{标题:0}]){
    const req=async(action)=>{
      if(action==='fields')return {fields:[{name:'标题',type:'Text'}]}
      if(action==='list')return {total:1,records:[{recordId:'recTest',fields:cells}]}
      assert.fail('write attempted')
    }
    await assert.rejects(initializeEmpty(req,'spcDemo',()=>true,()=>{}),/已有内容|存在数据/)
  }
  await assert.rejects(verifySheet(async()=>({fields:[{name:'客户资料',type:'Text'}]})),/其他用途/)
})

test('Vika: resume the final multiline column after Text not support set property',async()=>{
  const fields=[{name:'标题',type:'Text',isPrimary:true},{name:'选项',type:'SingleSelect'},{name:'附件',type:'Attachment'},
    ...columns.slice(1,-1).map(name=>({name,type:'SingleText'}))]
  const added=[]
  const request=async(action,payload)=>{
    if(action==='fields')return {fields}
    if(action==='list')return {records:[{recordId:'recEmpty',fields:{}}],total:1}
    assert.equal(action,'addField')
    const field=JSON.parse(JSON.stringify(payload.field))
    if(field.type==='Text'&&Object.hasOwn(field,'property'))throw Error('Text not support set property')
    added.push(field)
    fields.push(field)
  }
  await initializeEmpty(request,'spcExample',msg=>msg.includes('补齐 1 个'),()=>{})
  assert.deepEqual(added,[{name:'报价数据',type:'Text'}])
  assert.equal(await verifySheet(request),true)
  await initializeEmpty(request,'spcExample',()=>assert.fail('already initialized'),()=>{})
  assert.equal(added.length,1)
})

import {connectGroup,tableNames,publishGroup,readGroup} from '../src/lib/freight/vikaGroup.ts'
function mockGroup(){
  const nodes=[],db=new Map()
  const api=id=>async(action,payload={})=>{
    if(action==='nodes')return {nodes}
    if(action==='create'){
      const {name,fields}=payload
      assert.equal(id,'spcTest')
      assert.ok(!nodes.some(n=>n.name===name))
      for(const f of fields)if(f.type==='Text')assert.ok(!Object.hasOwn(f,'property'))
      const sheet='dst'+db.size
      db.set(sheet,{fields,request:vikaMock()})
      nodes.unshift({id:sheet,type:'Datasheet',name})
      return {id:sheet}
    }
    const {fields,request}=db.get(id)
    if(action==='fields')return {fields}
    for(const r of payload.records||[])assert.ok(Object.keys(r.fields).every(key=>fields.some(f=>f.name===key)))
    return request(action,payload)
  }
  return {nodes,db,api}
}
const connect=(api,approve=()=>true)=>connectGroup(api,'spcTest','物流报价',approve,()=>{})
test('Vika: create only missing sheets, resume, reuse, reject ambiguous names and mismatched schemas',async()=>{
  const {nodes,api,db}=mockGroup()
  assert.equal(await connect(api,()=>false),undefined)
  assert.equal(nodes.length,0)
  await assert.rejects(connect(id=>(action,p)=>{
    if(action==='create'&&db.size===3)throw Error('offline')
    return api(id)(action,p)
  }),/offline/)
  assert.equal(nodes.length,3)
  const group=await connect(api)
  assert.deepEqual(nodes.map(n=>n.name),tableNames('物流报价'))
  assert.deepEqual(await connect(api,()=>assert.fail('duplicate creation')),group)
  nodes.push(nodes[0])
  await assert.rejects(connect(api),/重名/)
  nodes.pop()
  db.get(group.ids[0]).fields.pop()
  nodes.pop()
  await assert.rejects(readGroup(api,group,()=>{}),/列结构/)
  await assert.rejects(connect(api),/列结构/)
  assert.equal(nodes.length,5)
})
test('Vika: editable directory + five carrier tables, interrupted replacement, cleanup and online edits',async()=>{
  const {api}=mockGroup()
  const group=await connect(api)
  const {channels,tables}=await parseBook(book)
  const quotes=['云途','急速','YWD','顺丰','4PX'].map((carrier,i)=>
    revised({...channels[0],carrier,key:'test'+i},'file.xlsx').active)
  const data={quotes,zones:tables,defaults:{exchange:'7.12',margin:'20'}}
  const send=(d,request=api)=>publishGroup(request,group,d,()=>true,()=>{})
  const read=()=>readGroup(api,group,()=>{})
  const result=await send(data)
  assert.deepEqual(await decode(await read()),JSON.parse(JSON.stringify(data)))
  const [dir,first,...others]=group.ids.map(api)
  const catalog=await readSheet(dir)
  assert.equal(catalog.length,6)
  assert.equal(catalog.find(r=>r.fields.物流商==='云途').fields.明细表,'物流报价-01-云途')
  const rates=await readSheet(first)
  assert.equal(rates.length,2)
  await first('update',{records:[{recordId:rates.find(r=>r.fields.分片==='R0.1').recordId,fields:{公斤价:'0.12',每票费:'0'}}]})
  await dir('update',{records:[{recordId:head(catalog).recordId,fields:{汇率:'7.25',利润率百分比:'0'}}]})
  const edited=await read()
  assert.notEqual(result.revision,await revision(edited))
  const online=await decode(edited)
  assert.equal(online.quotes[0].rates[1].adjusted,0.12)
  assert.equal(online.quotes[0].rates[1].adjustedFee,0)
  assert.deepEqual(online.defaults,{exchange:'7.25',margin:'0'})
  const reduced={...data,quotes:quotes.slice(0,1),defaults:{exchange:'',margin:''}}
  await assert.rejects(send(reduced,id=>(action,p)=>{
    if(action==='remove')throw Error('offline')
    return api(id)(action,p)
  }),/offline/)
  await assert.rejects(read(),/版本不一致/)
  await send(reduced)
  for(const request of others)assert.equal((await readSheet(request)).length,0)
  assert.deepEqual(await decode(await read()),JSON.parse(JSON.stringify(reduced)))
  await others[0]('add',{records:[{fields:{物流项目:'手动备注'}}]})
  await assert.rejects(send(data),/其他用途/)
  assert.equal((await readSheet(dir)).length,2)
})

import {connectFile,publishFile,latest,loadFile} from '../src/lib/freight/vikaFile.ts'
function fileMock(){
  const nodes=[],files=new Map(),calls=[],storage=vikaMock()
  let fields
  const api=id=>async(action,payload={})=>{
    calls.push(action)
    if(action==='nodes')return {nodes}
    if(action==='create'){
      assert.equal(id,'spcTest')
      assert.equal(payload.name,'物流报价-同步附件')
      fields=payload.fields
      assert.equal(fields.filter(f=>f.type==='Attachment').length,1)
      assert.ok(fields.every(f=>!Object.hasOwn(f,'property')))
      nodes.push({id:'dstAttachment',name:payload.name,type:'Datasheet'})
      return {id:'dstAttachment'}
    }
    assert.equal(id,'dstAttachment')
    if(action==='fields')return {fields}
    if(action==='upload'){
      const token='space/2027/01/02/'+files.size
      const binary=Buffer.from(payload.content,'base64')
      assert.equal(binary.readUInt16BE(),0x1f8b)
      files.set(token,payload.content)
      return {name:'mprofile-freight.json.gz',size:binary.length,mimeType:'application/gzip',token,url:'https://s4.vika.cn/'+token}
    }
    if(action==='download')return files.get(payload.token)
    if(action==='add'||action==='update'){
      assert.equal(payload.records.length,1)
      const record=payload.records[0].fields
      assert.equal(record.报价附件.length,1)
      assert.equal(record.报价附件[0].url,undefined)
      assert.ok(Object.keys(record).every(k=>fields.some(f=>f.name===k)))
    }
    return storage(action,payload)
  }
  return {api,calls,files,nodes}
}
const openFile=(api,approve=()=>true)=>connectFile(api,'spcTest','物流报价',approve)
test('Vika attachment: one file, constant calls, exact roundtrip and one live record after replacement',async()=>{
  const {api,calls,nodes}=fileMock()
  assert.equal(await openFile(api,()=>false),undefined)
  const file=await openFile(api)
  assert.deepEqual(await openFile(api,()=>assert.fail('duplicate')),file)
  assert.equal(nodes.length,1)
  const request=api(file.id)
  assert.equal(await latest(request),undefined)
  const {channels,tables}=await parseBook(book)
  const first=withLabels(channels[0],['特货','定制'])
  first.rates[1].adjustedFee=0
  const quotes=Array.from({length:48},(_,i)=>revised({...first,key:'q'+i},'mock.xlsx').active)
  for(const n of [48,1]){
    const data={quotes:quotes.slice(0,n),zones:tables,defaults:{exchange:'7.12345',margin:'0'}}
    calls.length=0
    await publishFile(request,data,()=>true,()=>{})
    assert.deepEqual(calls,['list','upload','download','list',n===48?'add':'update','list'])
    calls.length=0
    const entry=await latest(request)
    assert.deepEqual(calls,['list'])
    assert.deepEqual(await loadFile(request,entry),JSON.parse(JSON.stringify(data)))
    assert.deepEqual(calls,['list','download'])
    assert.equal((await request('list')).total,1)
  }
  nodes.push(nodes[0])
  await assert.rejects(openFile(api),/多个/)
})
test('Vika attachment: cancellation, broken uploads, concurrent replacement and damaged downloads',async()=>{
  const {api,files}=fileMock()
  const request=api((await openFile(api)).id)
  const {channels,tables}=await parseBook(book)
  const data={quotes:[revised(channels[0],'mock.xlsx').active],zones:tables,defaults:{exchange:'',margin:''}}
  const send=req=>publishFile(req,data,()=>true,()=>{})
  await publishFile(request,data,()=>false,()=>{})
  assert.equal(files.size,0)
  await send(request)
  const before=await latest(request)
  for(const stop of ['upload','download','update']){
    await assert.rejects(send((action,p)=>{
      if(action===stop)throw Error('offline')
      return request(action,p)
    }),/offline/)
    assert.deepEqual(await latest(request),before)
  }
  let reads=0
  await assert.rejects(send(async(a,p)=>{
    const response=await request(a,p)
    if(a==='list'&&++reads===2)response.records[0].fields.校验值='a'.repeat(64)
    return response
  }),/变更/)
  files.set(before.fields.报价附件[0].token,'corrupt')
  await assert.rejects(loadFile(request,before),/校验失败/)
  await assert.rejects(send((a,p)=>a==='download'?'corrupt':request(a,p)),/校验失败/)
  assert.deepEqual(await latest(request),before)
})

import {buildManual,draft,newEntry,companyName} from '../src/lib/freight/manual.ts'
test('manual: company and multiple tables, adjacent bands, pricing, edits and file sync',async()=>{
  const name=companyName('  样例快运  ',[])
  assert.equal(name,'样例快运')
  assert.throws(()=>companyName('４px',['4PX']),/同名/)
  assert.throws(()=>companyName(' ',[]))
  const form=draft(name)
  form.name='经济小包'
  form.labels=['服装','定制']
  Object.assign(form.rows[0],{country:'US',to:'500',price:'80',fee:'15'})
  form.rows.push({...newEntry(false,form.rows[0]),to:'2000',price:'65',fee:'18'})
  assert.equal(form.rows[1].from,'501')
  const c=buildManual(form,[])
  assert.equal(cost(c.rates[0],500).shipping,55)
  assert.equal(cost(c.rates[1],501).shipping,50.57)
  assert.throws(()=>buildManual(form,[c]),/同名/)
  const second=buildManual({...form,name:'标准小包'},[c])
  assert.notEqual(second.key,c.key)
  const updated=draft('',c)
  updated.rows[1].fee='19'
  const changed=buildManual(updated,[c],c)
  assert.equal(changed.key,c.key)
  assert.equal(compare([changed],'美国','定制',1000).results[0].shipping,84)
  const {api}=fileMock()
  const request=api((await openFile(api)).id)
  const data={quotes:[changed,second].map(v=>revised(v,'手动建表').active),zones:[],companies:[name,'备用物流'],
    defaults:{exchange:'7.1',margin:'20'}}
  await publishFile(request,data,()=>true,()=>{})
  const restored=await loadFile(request,await latest(request))
  assert.deepEqual(restored,JSON.parse(JSON.stringify(data)))
  assert.equal(compare(restored.quotes,'US','服装',1000).results.length,2)
})
test('manual: zones, first and subsequent weights, validation and duplicate rows',()=>{
  const form=draft('样例公司')
  form.name='分区专线'
  form.stepped=true
  form.rows=[{...newEntry(true),country:'AU',area:'1',to:'2000',price:'25',fee:'5',minimum:'500',increment:'200'}]
  form.rows.push({...form.rows[0],country:'澳大利亚',area:'2区',fee:'0'})
  const c=buildManual(form,[])
  assert.equal(c.rates[0].area,'1区')
  assert.deepEqual([500,501,700,701].map(g=>cost(c.rates[0],g).shipping),[25,30,30,35])
  assert.equal(compare([c],'AU','',701,undefined,{zone:'2区',postal:''}).results[0].shipping,25)
  for(const bad of [{area:'1区'},{increment:'0'},{country:'unknown'},{price:'-1'},{fee:''},{from:'2200'},{from:'3.5'}])
    assert.throws(()=>buildManual({...form,rows:[form.rows[0],{...form.rows[1],...bad}]},[]))
})

import {offerId,reference,inputs,orderCountry} from '../src/lib/sourceQuote.ts'
test('source: 1688 reference, zero freight, incomplete results and distinct SKU ranges',()=>{
  assert.equal(offerId('https://detail.1688.com/offer/112233.html?sku=x'),'112233')
  for(const link of ['23.4','https://example.com/offer/112233.html','https://detail.1688.com.evil.example/offer/1.html'])
    assert.equal(offerId(link),'')
  const value={id:'112233',prices:[31,62],weights:[0.48,0.68],shipping:0}
  assert.throws(()=>reference(value,'33'))
  const item=reference(value,'112233')
  assert.equal(item.purchase,'62.00')
  assert.equal(item.weight,0.68)
  assert.equal(item.multiple,true)
  assert.equal(reference({...value,shipping:3.25},value.id).purchase,'65.25')
  assert.equal(reference({...value,prices:[],shipping:null},value.id).purchase,'')
  assert.equal(orderCountry('AU'),'澳大利亚')
  assert.equal(inputs('0.68','62.00','7.2','20').grams,680)
  assert.equal(inputs('0.68','','','').purchase,undefined)
})
test('source: Australian and Argentinian postcodes filter only zoned rates; no remote fee elsewhere',()=>{
  for(const [code,postcode,key] of [['AU','0800',800],['AR','C1001ABC',1001]]){
    const form=draft('云途')
    form.name='测试专线'
    form.rows=['1区','2区',''].map(area=>({...newEntry(false),country:code,area,to:'2000',price:'100',fee:'10'}))
    const c=buildManual(form,[])
    const map='0'.repeat(10000).split('')
    map[key]='2'
    const channels=attachZones([c],[{code,keys:[form.name],zones:2,map:map.join('')}])
    const v=inputs('0.68','62','7','20')
    const match=postal=>compare(channels,code,'',v.grams,v.purchase,{postal,zone:''}).results
    assert.deepEqual(match(postcode).map(m=>m.r.area).sort(),['','2区'])
    assert.deepEqual(match('9999').map(m=>m.r.area),[''])
    assert.equal(pricing(match(postcode)[0].total,v.fx,v.pct).selling,24)
  }
})
