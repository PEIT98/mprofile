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
  'xl/workbook.xml':'<workbook><sheets><sheet name="样例甲" r:id="s1"/><sheet name="样例乙" r:id="s2"/><sheet name="税率表" r:id="aux"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="s1" Target="worksheets/sheet4.xml"/><Relationship Id="s2" Target="/xl/worksheets/test.xml"/><Relationship Id="aux" Target="worksheets/tax.xml"/></Relationships>',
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

test('freight window: select one channel, persist an individual adjustment and reopen',async t=>{
  const {build}=await import('vite')
  const {resolve,join}=await import('node:path')
  const {existsSync,mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {createServer}=await import('node:http')
  const {execFile}=await import('node:child_process')
  const {promisify}=await import('node:util')
  const bundle=await build({configFile:false,define:{'process.env.NODE_ENV':JSON.stringify('production')},logLevel:'error',
    esbuild:{jsx:'automatic'},build:{write:false,lib:{entry:resolve('scripts/freight-dialog-test.js'),formats:['iife'],name:'FreightTest'}}})
  const code=(Array.isArray(bundle)?bundle[0]:bundle).output[0].code
  if(process.platform!=='win32')return t.skip('Windows browser only')
  const browser=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean)
    .flatMap(dir=>['Microsoft/Edge/Application/msedge.exe','Google/Chrome/Application/chrome.exe'].map(bin=>join(dir,bin)))
    .find(file=>existsSync(file))
  const dir=mkdtempSync(join(tmpdir(),'mprofile-rates-'))
  // Virtual timers race IndexedDB and worker startup. Keep the page load open
  // until the browser completes the full transaction, with a real-time limit.
  let finish
  const done=new Promise(resolve=>{finish=resolve})
  const server=createServer((req,res)=>{
    if(req.url==='/'){
      res.setHeader('Content-Type','text/html; charset=utf-8')
      res.end('<!doctype html><body><main></main><img hidden src="/wait"><script>window.mockBook="'+Buffer.from(book).toString('base64')+'"</script><script src="/app.js"></script>')
    }else if(req.url==='/app.js'){
      res.setHeader('Content-Type','application/javascript; charset=utf-8')
      res.end(code)
    }else if(req.url==='/wait')done.then(()=>res.end())
    else if(req.url==='/done'){finish();res.end()}
    else res.writeHead(404).end()
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const timeout=setTimeout(finish,30000)
  try{
    const url='http://127.0.0.1:'+server.address().port+'/'
    const {stdout}=await promisify(execFile)(browser,['--headless','--no-first-run','--no-default-browser-check','--disable-background-networking',
      '--user-data-dir='+join(dir,'profile'),'--dump-dom',url],{encoding:'utf8',timeout:50000})
    assert.equal(stdout.match(/data-check="([^"]+)"/)?.[1],'pass',stdout.match(/<main>[\s\S]*?<\/main>/)?.[0].slice(0,500))
  }finally{
    clearTimeout(timeout);finish();server.close();server.closeAllConnections()
    rmSync(dir,{recursive:true,force:true,maxRetries:5})
  }
})
