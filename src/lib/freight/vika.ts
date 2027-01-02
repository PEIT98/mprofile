import {normalize} from './quote.ts'
import {carriers} from './rates.ts'
import type {Table} from './zones.ts'
import {acceptable, type Defaults, type Quote} from './storage.ts'

export type Snapshot={quotes:Quote[];zones:Table[];defaults:Defaults}
export type RequestVika=(action:'list'|'add'|'update'|'remove'|'fields'|'create',payload?:unknown)=>Promise<unknown>
type Fields=Record<string,string>
type Row={recordId:string;fields:Fields}
export const columns=['物流项目','发布版本','发布时间','渠道数','报价条数','汇率','利润率百分比','分片','校验值','报价数据']
const manifest='mprofile 物流报价 v1'
const chunk=6000
const maxRows=1000
const maxSize=32*1024*1024
const encoder=new TextEncoder()
const validId=(s:string)=>/^rec[a-zA-Z0-9]+$/.test(s)
function check(condition:unknown,reason='报价不完整或格式不正确，请重新上传'):asserts condition{
  if(!condition)throw Error(reason)
}
export async function createSheet(request:RequestVika){
  const result=await request('create',{name:'mprofile 物流报价',description:'专用同步表。上传时全量替换，请勿添加其他数据。',
    fields:columns.map(name=>({name,type:name==='报价数据'?'Text':'SingleText'}))}) as {id:string}
  check(/^dst[a-zA-Z0-9]+$/.test(result?.id),'建表结果异常，请在维格表确认是否已创建')
  return result.id
}
export async function verifySheet(request:RequestVika){
  const {fields}=await request('fields') as {fields:{name:string;type:string}[]}
  check(Array.isArray(fields)&&fields.length===columns.length&&columns.every(name=>
    fields.some(f=>f.name===name&&f.type===(name==='报价数据'?'Text':'SingleText'))),
    '表结构不匹配，请使用软件创建的物流报价专用表')
}
export async function readSheet(request:RequestVika){
  const rows:Row[]=[]
  for(let page=1;page<=4;page++){
    const {records,total}=await request('list',{page}) as {records:Row[];total:number}
    check(Array.isArray(records)&&Number.isSafeInteger(total)&&total>=0,'维格表记录响应异常')
    rows.push(...records)
    if(rows.length===total)break
    check(records.length&&rows.length<total&&page<4,'表格读取不完整或记录过多')
  }
  check(new Set(rows.map(r=>r.recordId)).size===rows.length&&rows.every(r=>validId(r.recordId)&&r.fields),
    '表格在读取期间发生变化，请重试')
  return rows
}
export function head(rows:Row[]){
  const found=rows.filter(r=>r.fields.物流项目===manifest)
  check(found.length<=1,'云端存在多个版本标记，请检查专用表')
  return found[0]
}
function owned({fields:f}:Row){
  return Object.values(f).every(v=>!v)||f.物流项目===manifest||
    (/^MP · /.test(f.物流项目)&&/^[0-9a-f-]{36}$/.test(f.发布版本)&&/^\d+\.\d+$/.test(f.分片))
}
function validate(data:Snapshot){
  const {quotes,zones,defaults}=data
  check(Array.isArray(quotes)&&quotes.length,'本地或云端报价为空，已停止替换')
  check(new Set(quotes.map(c=>c.key)).size===quotes.length)
  for(const key of ['margin','exchange'] as const)
    check(typeof defaults[key]==='string'&&acceptable(key,defaults[key]),'汇率或利润率无效')
  check(Array.isArray(zones)&&zones.every(t=>['AU','AR'].includes(t.code)&&/^\d{10000}$/.test(t.map)&&
    Array.isArray(t.keys)&&t.keys.every(k=>typeof k==='string')&&Number.isInteger(t.zones)))
  for(const c of quotes){
    check(c.key&&c.name&&c.version&&carriers.includes(c.carrier)&&Number.isFinite(c.updated)&&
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
async function digest(value:string){
  const bytes=await crypto.subtle.digest('SHA-256',encoder.encode(value))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}
async function pack(value:unknown){
  const binary=await new Response(new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
  const bytes=new Uint8Array(binary)
  let s=''
  for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(s)
}
const count=(data:Snapshot)=>data.quotes.reduce((s,c)=>s+c.rates.length,0)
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
      parts.push({物流项目:'MP · '+g.label,发布版本:version,分片:i+'.'+offset/chunk,
        报价条数:String(g.size),报价数据:encoded.slice(offset,offset+chunk)})
    }
  }
  check(parts.length<maxRows,'报价分片过多，暂不支持上传')
  const fields:Fields={物流项目:manifest,发布版本:version,发布时间:new Date().toISOString(),
    渠道数:String(data.quotes.length),报价条数:String(count(data)),汇率:data.defaults.exchange,
    利润率百分比:data.defaults.margin,分片:String(parts.length)}
  fields.校验值=await checksum(fields,parts)
  return {fields,parts}
}
function checksum(f:Fields,parts:Fields[]){
  return digest(JSON.stringify([f.发布版本,f.发布时间,f.渠道数,f.报价条数,f.汇率||'',f.利润率百分比||'',
    parts.map(p=>[p.分片,p.报价数据])]))
}
export async function decode(rows:Row[],f=head(rows)?.fields):Promise<Snapshot>{
  check(f&&f.发布版本,'云端尚未发布报价')
  const parts=rows.map(r=>r.fields).filter(p=>p.发布版本===f.发布版本&&p.物流项目!==manifest)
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
  let remaining=maxSize
  const unpack=async (group:string[])=>{
    const binary=Uint8Array.from(atob(group.join('')),c=>c.charCodeAt(0))
    const reader=new Blob([binary]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
    const decoder=new TextDecoder('utf-8',{fatal:true})
    let text=''
    while(true){
      const {value,done}=await reader.read()
      if(done)break
      remaining-=value.byteLength
      if(remaining<0){await reader.cancel();throw Error('云端报价数据过大')}
      text+=decoder.decode(value,{stream:true})
    }
    return JSON.parse(text+decoder.decode())
  }
  const data:Snapshot={zones:await unpack(groups[0]),quotes:[],defaults:{exchange:f.汇率||'',margin:f.利润率百分比||''}}
  for(const group of groups.slice(1))data.quotes.push(await unpack(group))
  validate(data)
  check(String(count(data))===f.报价条数)
  return data
}

// Stage an immutable set, verify it, switch the one live marker, then purge
// ONLY the IDs seen before upload. Incomplete uploads never become current.
export async function publish(request:RequestVika,data:Snapshot,confirm:(text:string)=>boolean,notice:(text:string)=>void){
  const {fields,parts}=await encode(data)
  await verifySheet(request)
  const before=await readSheet(request),current=head(before)
  check(before.every(owned),'发现非报价记录，已停止覆盖，请重新创建专用表')
  if(!confirm('确认清空专用表的旧数据，完全替换为本地报价？\n云端 '+(current?.fields.发布时间||'尚未发布')+
    ' · '+(current?.fields.渠道数||0)+' 个渠道\n本地 '+summary(data)+'\n本地没有的渠道、调价和分区将从云端移除。'))return
  for(let i=0;i<parts.length;i+=10){
    notice('上传报价 '+Math.min(i+10,parts.length)+' / '+parts.length)
    await request('add',{records:parts.slice(i,i+10).map(fields=>({fields}))})
  }
  notice('正在回读并校验报价…')
  const staged=await readSheet(request)
  await decode(staged,fields)
  const identity=(rows:Row[])=>rows.map(r=>r.recordId+':'+r.fields.发布版本).sort().join('|')
  check(identity(staged.filter(r=>r.fields.发布版本!==fields.发布版本))===identity(before)&&staged.every(owned),
    '其他电脑正在修改云端，请稍后重试')
  await request(current?'update':'add',{records:[current?{recordId:current.recordId,fields}:{fields}]})
  const live=await readSheet(request)
  check(head(live)?.fields.发布版本===fields.发布版本,'云端版本已变化，请刷新核对')
  await decode(live)
  const old=before.filter(r=>r.recordId!==current?.recordId)
  try{
    for(let i=0;i<old.length;i+=10){
      notice('正在清理云端旧数据 '+Math.min(i+10,old.length)+' / '+old.length)
      await request('remove',{ids:old.slice(i,i+10).map(r=>r.recordId).join(',')})
    }
    if(old.length){
      const final=await readSheet(request)
      check(final.length===parts.length+1&&head(final)?.fields.发布版本===fields.发布版本)
      await decode(final)
    }
  }catch{throw Error('新版已发布，但旧数据清理未确认完成，请检查网络后重新上传')}
  return fields
}
