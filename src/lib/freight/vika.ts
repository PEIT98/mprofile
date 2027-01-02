import {readPrice} from './prices.ts'
import {normalize,labelsOf,grams} from './quote.ts'
import {carriers} from './rates.ts'
import type {Table} from './zones.ts'
import {acceptable, type Defaults, type Quote} from './storage.ts'

export type Snapshot={companies?:string[];quotes:Quote[];zones:Table[];defaults:Defaults}
export type RequestVika=(action:'list'|'add'|'update'|'remove'|'fields'|'create'|'spaces'|'nodes'|'addField'|'upload'|'download',payload?:unknown)=>Promise<unknown>
export type Fields=Record<string,string>
export type Row={recordId:string;fields:Fields}
const legacyColumns=['物流项目','发布版本','发布时间','渠道数','报价条数','汇率','利润率百分比','分片','校验值','报价数据']
export const columns=['物流项目','记录类型','物流商','渠道代码','报价条数','国家地区','国家码','分区末端','重量区间',
  '公斤价','每票费','首重费','续重费','汇率','利润率百分比','货物标签','参考时效','生效日期','渠道数','发布时间','发布版本','分片','校验值','报价数据']
const legacyManifest='mprofile 物流报价 v1'
const manifest='汇率和利润率'
const detail='报价明细',catalog='渠道目录',settings='计算设置'
const chunk=6000
const maxRows=1000
export const maxSize=32*1024*1024
const encoder=new TextEncoder()
const validId=(s:string)=>/^rec[a-zA-Z0-9]+$/.test(s)
export function check(condition:unknown,reason='报价不完整或格式不正确，请重新上传'):asserts condition{
  if(!condition)throw Error(reason)
}
type Field={name:string;type:string;isPrimary?:boolean}
export type Space={id:string;name:string}
export function sheetId(input:string){
  return input.trim().match(/(?:^|\/)(dst[A-Za-z0-9]+)(?:$|[/?#])/)?.[1]||''
}
export async function listSpaces(request:RequestVika){
  const response=await request('spaces') as {spaces:Space[]}
  check(Array.isArray(response?.spaces),'空间站列表响应异常')
  const spaces=response.spaces.filter(s=>/^spc[A-Za-z0-9]+$/.test(s.id))
  check(spaces.length,'当前账号没有可用的空间站，请核对 Token')
  return spaces
}
export function fieldFor(name:string){
  // Vika rejects even an empty property object on multiline Text fields.
  if(name===columns[0]||name==='报价数据')return {name,type:'Text'}
  return {name,type:'SingleText',property:{}}
}
export async function createSheet(request:RequestVika){
  const result=await request('create',{name:'mprofile 物流报价',fields:columns.map(fieldFor)}) as {id:string}
  check(/^dst[a-zA-Z0-9]+$/.test(result?.id),'建表结果异常，请在维格表确认是否已创建')
  return result.id
}
const defaultColumns=['选项','附件']
async function schema(request:RequestVika){
  const {fields}=await request('fields') as {fields:Field[]}
  check(Array.isArray(fields)&&fields.length,'维格表未返回字段，请检查权限和表 ID')
  const primary=fields.find(f=>f.isPrimary)??fields[0]
  const alias=primary.name==='标题'&&!fields.some(f=>f.name===columns[0])
  const mapped=fields.map(f=>alias&&f.name==='标题'?{...f,name:columns[0]}:f)
  const extra=mapped.find(f=>!columns.includes(f.name)&&!(alias&&defaultColumns.includes(f.name)))
  check(!extra,'发现其他用途的列「'+extra?.name+'」，请使用新的空白表')
  for(const f of mapped){
    if(!columns.includes(f.name))continue
    check(f.type==='Text'||(f.name!=='报价数据'&&f.type==='SingleText'),
      '「'+f.name+'」列类型不匹配，需要'+(f.name==='报价数据'?'多行文本':'文本'))
  }
  const names=new Set(mapped.map(f=>f.name))
  const missing=columns.filter(k=>!names.has(k))
  const legacy=!alias&&names.size===legacyColumns.length&&legacyColumns.every(k=>names.has(k))
  return {missing,legacy,alias}
}
export async function verifySheet(request:RequestVika){
  const {missing,legacy}=await schema(request)
  check(legacy||!missing.length,'缺少 '+missing.length+' 个报价字段。若这是新建的空表，请选择空间站后点「初始化空表」')
  return !legacy
}
export async function initializeEmpty(request:RequestVika,space:string,approve:(text:string)=>boolean,notice:(text:string)=>void){
  check(/^spc[A-Za-z0-9]+$/.test(space),'请先选择空间站')
  const {missing,legacy}=await schema(request)
  check(!legacy,'旧版报价表请保留，请新建一张空表')
  if(!missing.length)return true
  const rows=await readSheet(request)
  check(rows.every(r=>Object.values(r.fields).every(emptyCell)),'该表已有内容，已停止初始化。请使用空白表')
  if(!approve('将为这张空表补齐 '+missing.length+' 个报价字段，保留原有列和视图。确认初始化？'))return false
  for(const [i,name] of missing.entries()){
    notice('正在添加「'+name+'」 '+(i+1)+' / '+missing.length)
    try{await request('addField',{space,field:fieldFor(name)})}
    catch(e){throw Error('添加「'+name+'」失败，可再次初始化续建。'+(e instanceof Error?e.message:String(e)))}
  }
  return true
}
export function emptyCell(value:unknown){
  return value==null||value===''||Array.isArray(value)&&!value.length
}
// Keep the original primary column of a user-created blank table. Never delete
// default fields or silently replace values someone has since entered there.
function writable(request:RequestVika,alias:boolean):RequestVika{
  if(!alias)return request
  return (action,body)=>{
    if(action!=='add'&&action!=='update')return request(action,body)
    const {records}=body as {records:Row[]}
    return request(action,{records:records.map(({fields,...rest})=>{
      const {物流项目,...others}=fields
      return {...rest,fields:{...others,标题:物流项目}}
    })})
  }
}
export async function readSheet(request:RequestVika){
  const rows:Row[]=[]
  for(let page=1;page<=20;page++){
    const {records,total}=await request('list',{page}) as {records:Row[];total:number}
    check(Array.isArray(records)&&Number.isSafeInteger(total)&&total>=0,'维格表记录响应异常')
    rows.push(...records)
    if(rows.length===total)break
    check(records.length&&rows.length<total&&page<20,'表格读取不完整或记录过多')
  }
  check(new Set(rows.map(r=>r.recordId)).size===rows.length&&rows.every(r=>validId(r.recordId)&&r.fields),
    '表格在读取期间发生变化，请重试')
  for(const r of rows){
    const f=r.fields
    if(Object.hasOwn(f,'标题')&&!Object.hasOwn(f,'物流项目')){
      f.物流项目=f.标题
      delete f.标题
    }
    for(const k of defaultColumns){
      check(emptyCell(f[k]),'默认列「'+k+'」存在数据，已停止同步以避免误删')
      delete f[k]
    }
  }
  return rows
}
export function head(rows:Row[]){
  const found=rows.filter(r=>r.fields.物流项目===legacyManifest||r.fields.物流项目===manifest&&r.fields.记录类型===settings)
  check(found.length<=1,'云端存在多个版本标记，请检查专用表')
  return found[0]
}
export function owned({fields:f}:Row){
  return Object.values(f).every(emptyCell)||f.物流项目===manifest&&f.记录类型===settings||
    (/^[0-9a-f-]{36}$/.test(f.发布版本)&&(
      (/^MP · /.test(f.物流项目)&&/^\d+\.\d+$/.test(f.分片))||
      ([detail,catalog].includes(f.记录类型)&&/^[CR]\d+(?:\.\d+)?$/.test(f.分片))))
}
export function validate(data:Snapshot){
  const {quotes,zones,defaults}=data
  if(data.companies!==undefined)check(Array.isArray(data.companies)&&
    data.companies.every(s=>typeof s==='string'&&s.trim()&&s.length<=60)&&
    new Set(data.companies).size===data.companies.length,'物流商名称无效')
  check(Array.isArray(quotes)&&quotes.length,'本地或云端报价为空，已停止替换')
  check(new Set(quotes.map(c=>c.key)).size===quotes.length)
  for(const key of ['margin','exchange'] as const)
    check(typeof defaults[key]==='string'&&acceptable(key,defaults[key]),'汇率或利润率无效')
  check(Array.isArray(zones)&&zones.every(t=>['AU','AR'].includes(t.code)&&/^\d{10000}$/.test(t.map)&&
    Array.isArray(t.keys)&&t.keys.every(k=>typeof k==='string')&&Number.isInteger(t.zones)))
  for(const c of quotes){
    check(c.key&&c.name&&c.version&&typeof c.carrier==='string'&&
      (carriers.includes(c.carrier)||c.manual===true&&c.carrier.trim()&&c.carrier.length<=60)&&Number.isFinite(c.updated)&&
      [c.name,c.key,c.sheet,c.version,c.tag,c.source,c.code,c.date].every(s=>typeof s==='string')&&
      (!c.labels||Array.isArray(c.labels)&&c.labels.every(l=>typeof l==='string'))&&
      Array.isArray(c.issues)&&!c.issues.length&&Array.isArray(c.rates)&&c.rates.length)
    for(const r of c.rates){
      check([r.country,r.region,r.note,r.band,r.eta].every(s=>typeof s==='string')&&
        Number.isInteger(r.row)&&typeof r.stepped==='boolean'&&
        [r.price,r.fee,r.adjusted??0,r.adjustedFee??0].every(v=>Number.isFinite(v)&&v>=0&&v<=1e6))
    }
    normalize(c)
  }
}
export async function digest(value:string){
  const bytes=await crypto.subtle.digest('SHA-256',encoder.encode(value))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}
export async function pack(value:unknown){
  const binary=await new Response(new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
  const bytes=new Uint8Array(binary)
  let s=''
  for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(s)
}
export const count=(data:Snapshot)=>data.quotes.reduce((s,c)=>s+c.rates.length,0)
export function summary(data:Snapshot){
  return data.quotes.length+' 个渠道，'+count(data)+' 条报价，汇率 '+(data.defaults.exchange||'留空')+
    '，利润率 '+(data.defaults.margin?data.defaults.margin+'%':'留空')
}
export async function encode(data:Snapshot){
  validate(data)
  check(encoder.encode(JSON.stringify(data)).length<=maxSize,'报价数据过大')
  const version=crypto.randomUUID(),parts:Fields[]=[]
  const groups=[{label:'邮编分区',value:data.zones,size:0},...data.quotes.map(c=>({
    label:c.carrier+' · '+c.name,value:c,size:c.rates.length
  }))]
  for(const [i,g] of groups.entries()){
    const encoded=await pack(g.value)
    for(let offset=0;offset<encoded.length;offset+=chunk){
      parts.push({物流项目:'MP · '+g.label,记录类型:'同步数据',发布版本:version,分片:i+'.'+offset/chunk,
        报价数据:encoded.slice(offset,offset+chunk)})
    }
  }
  check(parts.length<maxRows,'报价分片过多，暂不支持上传')
  const fields:Fields={物流项目:manifest,记录类型:settings,发布版本:version,发布时间:new Date().toISOString(),
    渠道数:String(data.quotes.length),报价条数:String(count(data)),汇率:data.defaults.exchange,
    利润率百分比:data.defaults.margin,分片:String(parts.length)}
  fields.校验值=await checksum(fields,parts)
  return {fields,parts}
}
function checksum(f:Fields,parts:Fields[]){
  return digest(JSON.stringify([f.发布版本,f.发布时间,f.渠道数,f.报价条数,...(f.记录类型===settings?[]:[f.汇率||'',f.利润率百分比||'']),
    parts.map(p=>[p.分片,p.报价数据])]))
}
export async function unpackData(content:string,budget={remaining:maxSize}){
  const binary=Uint8Array.from(atob(content),c=>c.charCodeAt(0))
  const reader=new Blob([binary]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let text=''
  while(true){
    const {value,done}=await reader.read()
    if(done)break
    budget.remaining-=value.byteLength
    if(budget.remaining<0){await reader.cancel();throw Error('云端报价数据过大')}
    text+=decoder.decode(value,{stream:true})
  }
  return JSON.parse(text+decoder.decode())
}
export async function decode(rows:Row[],f=head(rows)?.fields):Promise<Snapshot>{
  check(f&&f.发布版本,'云端尚未发布报价')
  const parts=rows.map(r=>r.fields).filter(p=>p.发布版本===f.发布版本&&p.物流项目!==manifest&&p.物流项目!==legacyManifest&&!/^[CR]/.test(p.分片))
    .sort((a,b)=>{
      const [i,j]=a.分片.split('.').map(Number),[x,y]=b.分片.split('.').map(Number)
      return i-x||j-y
    })
  check(parts.length&&parts.length<maxRows&&String(parts.length)===f.分片&&
    await checksum(f,parts)===f.校验值,'云端数据不完整或校验失败，已停止同步')
  const groups:string[][]=[]
  for(const part of parts){
    const [i,j]=part.分片.split('.').map(Number)
    if(i===groups.length)groups.push([])
    check(groups[i]?.length===j&&part.报价数据.length<=chunk)
    groups[i].push(part.报价数据)
  }
  check(groups.length===Number(f.渠道数)+1)
  const budget={remaining:maxSize}
  const unpack=(group:string[])=>unpackData(group.join(''),budget)
  const data:Snapshot={zones:await unpack(groups[0]),quotes:[],defaults:{exchange:f.汇率||'',margin:f.利润率百分比||''}}
  for(const group of groups.slice(1))data.quotes.push(await unpack(group))
  if(f.记录类型===settings)applyOnline(data,rows,f.发布版本)
  validate(data)
  check(String(count(data))===f.报价条数)
  return data
}

// Visible cells are the price source. The compressed base preserves original rates,
// weight rules, import metadata and postcode maps even after a manual price change.
const money=['公斤价','每票费','首重费','续重费']
export function sheetRows(data:Snapshot,version:string){
  const list:Fields[]=[],rates:Fields[]=[]
  const sorted=data.quotes.map((c,i)=>({c,i})).sort((a,b)=>
    carriers.indexOf(a.c.carrier)-carriers.indexOf(b.c.carrier)||a.c.name.localeCompare(b.c.name,'zh-CN'))
  for(const {c,i} of sorted){
    const shared={物流项目:c.name,物流商:c.carrier,渠道代码:c.code,发布版本:version,生效日期:c.date}
    list.push({...shared,记录类型:catalog,分片:'C'+i,报价条数:String(c.rates.length),货物标签:labelsOf(c).join('、')})
    c.rates.forEach((r,j)=>{
      const n=r.stepped?2:0
      rates.push({...shared,记录类型:detail,分片:'R'+i+'.'+j,国家地区:r.countryCh,国家码:r.code,分区末端:r.area,
        重量区间:grams(r),参考时效:r.eta,[money[n]]:String(r.adjusted??r.price),[money[n+1]]:String(r.adjustedFee??r.fee)})
    })
  }
  return [...list,...rates]
}
function applyOnline(data:Snapshot,rows:Row[],version:string){
  const list=rows.filter(r=>r.fields.发布版本===version&&/^[CR]/.test(r.fields.分片))
  const expected=sheetRows(data,version)
  const byIndex=new Map(list.map(r=>[r.fields.分片,r.fields]))
  check(list.length===expected.length&&list.length===byIndex.size,'目录或报价明细缺失、重复或正在更新，请稍后重试')
  for(const base of expected){
    const f=byIndex.get(base.分片)
    check(f,'云端缺少 '+base.物流项目+' 的报价行')
    const [i,j]=base.分片.slice(1).split('.').map(Number)
    const channel=data.quotes[i]
    const label=base.物流商+' · '+base.物流项目+' '+(base.国家地区||'')+' '+(base.重量区间||'')
    for(const key of Object.keys(base)){
      if(money.includes(key))continue
      check((f[key]??'')===base[key],label+' 的「'+key+'」已变化，请仅修改价格、汇率和利润率')
    }
    if(base.记录类型===catalog)continue
    const rate=channel.rates[j]
    const n=rate.stepped?2:0
    for(const [k,name] of money.entries()){
      if(k!==n&&k!==n+1){
        check(!f[name],label+' 的「'+name+'」应留空')
        continue
      }
      const value=readPrice(String(f[name]??''))
      check(value!==undefined,label+' 的「'+name+'」无效，请填写非负金额，最多 6 位小数')
      const field=k===n?'adjusted':'adjustedFee'
      if(value!==(rate[field]??(k===n?rate.price:rate.fee))){
        if(value===(k===n?rate.price:rate.fee))delete rate[field]
        else rate[field]=value
      }
    }
  }
}
export async function revision(rows:Row[]){
  const f=head(rows)?.fields
  check(f,'云端尚未发布报价')
  // Direct edits do not bump the software's publish version.
  return digest(JSON.stringify(rows.filter(r=>r.fields.发布版本===f.发布版本)
    .map(r=>[r.recordId,...columns.map(c=>r.fields[c]||'')]).sort((a,b)=>a[0].localeCompare(b[0]))))
}
export function sameRows(rows:Row[],wanted:Fields[]){
  const found=new Map(rows.map(r=>[r.fields.分片,r.fields]))
  return found.size===wanted.length&&rows.length===wanted.length&&wanted.every(f=>{
    const actual=found.get(f.分片)
    return actual&&columns.every(k=>(actual[k]??'')===(f[k]??''))
  })
}

// Reuse old detail slots so a full replacement does not need twice the row
// quota. Only publish the new marker after all edited cells have been verified.
// A partially written version is rejected at download, never merged locally.
export async function publish(request:RequestVika,data:Snapshot,confirm:(text:string)=>boolean,notice:(text:string)=>void){
  const {fields,parts}=await encode(data)
  const layout=await schema(request)
  check(!layout.missing.length,'缺少报价字段，请在连接设置中初始化空表，或创建新版专用表')
  request=writable(request,layout.alias)
  const before=await readSheet(request)
  let current=head(before)
  check(before.every(owned),'发现非报价记录，已停止覆盖，请重新创建专用表')
  const wanted=[...sheetRows(data,fields.发布版本),...parts]
  check(wanted.length<20000,'本地明细过多，已停止上传')
  if(!confirm('确认清空专用表的旧数据，完全替换为本地报价？\n云端 '+(current?.fields.发布时间||'尚未发布')+
    ' · '+(current?.fields.渠道数||0)+' 个渠道\n本地 '+summary(data)+'\n在线改价也会被覆盖。上传期间请勿关闭软件或同时编辑。'))return
  if(!current){
    await request('add',{records:[{fields:{物流项目:manifest,记录类型:settings}}]})
    current=head(await readSheet(request))
    check(current&&!current.fields.发布版本,'无法确认专用表的计算设置行，请检查其他设备是否正在上传')
  }
  const old=before.filter(r=>r.recordId!==current?.recordId)
  const slots=old.slice(0,wanted.length)
  const batches=async (action:'add'|'update',records:unknown[],start:number)=>{
    for(let i=0;i<records.length;i+=10){
      notice('上传目录和报价 '+(start+Math.min(i+10,records.length))+' / '+wanted.length)
      await request(action,{records:records.slice(i,i+10)})
    }
  }
  try{
    // Grow before overwriting so an insufficient row quota leaves live cells alone.
    await batches('add',wanted.slice(slots.length).map(fields=>({fields})),0)
    await batches('update',slots.map(({recordId,fields:previous},i)=>{
      const row:Record<string,string|null>={...wanted[i]}
      for(const k of columns)if(previous[k]&&!row[k])row[k]=null
      return {recordId,fields:row}
    }),wanted.length-slots.length)
    notice('正在回读并校验报价…')
    const staged=await readSheet(request)
    check(head(staged)?.recordId===current.recordId&&head(staged)?.fields.发布版本===current.fields.发布版本&&
      sameRows(staged.filter(r=>r.fields.发布版本===fields.发布版本),wanted),'云端发生变化或写入不完整')
    await decode(staged,fields)
    await request('update',{records:[{recordId:current.recordId,fields:{...fields,
      汇率:fields.汇率||null,利润率百分比:fields.利润率百分比||null}}]})
  }catch(e){throw Error((e instanceof Error?e.message:String(e))+'。本机报价保留，请检查后重新全量上传，完成前请勿下载。')}
  const live=await readSheet(request)
  check(head(live)?.fields.发布版本===fields.发布版本,'云端版本已变化，请刷新核对')
  await decode(live)
  const extra=old.slice(slots.length)
  try{
    for(let i=0;i<extra.length;i+=10){
      notice('正在清理云端旧数据 '+Math.min(i+10,extra.length)+' / '+extra.length)
      await request('remove',{ids:extra.slice(i,i+10).map(r=>r.recordId).join(',')})
    }
    const final=extra.length?await readSheet(request):live
    check(final.length===wanted.length+1&&head(final)?.fields.发布版本===fields.发布版本)
    await decode(final)
    return {fields,revision:await revision(final)}
  }catch{throw Error('新版已发布，但旧数据清理未确认完成，请检查网络后重新上传')}
}
