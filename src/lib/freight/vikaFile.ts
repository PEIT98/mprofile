import {check,count,digest,emptyCell,maxSize,pack,summary,unpackData,validate,
  type RequestVika,type Snapshot} from './vika.ts'

type Api=(id:string)=>RequestVika
type Approve=(text:string)=>boolean
type Notice=(text:string)=>void
type Attachment={token:string;name:string;size:number;mimeType:string;url?:string}
type Manifest={物流项目:string;报价附件:Attachment[];发布时间:string;渠道数:string;报价条数:string;校验值:string}
type Entry={recordId:string;fields:Manifest}
export type FileConnection={id:string;space:string;prefix:string}
const title='mprofile 物流报价附件 v1'
const layout=['物流项目','报价附件','发布时间','渠道数','报价条数','校验值'].map(name=>({
  name,type:name==='报价附件'?'Attachment':'Text'
}))
export const fileName=(prefix:string)=>prefix+'-同步附件'

export async function connectFile(api:Api,space:string,input:string,approve:Approve):Promise<FileConnection|undefined>{
  const prefix=input.trim()
  check(/^spc[A-Za-z0-9]+$/.test(space),'请选择空间站')
  check(prefix.length&&prefix.length<=30&&!/[\\/:*?"<>|\n\r]/.test(prefix),'表名前缀应为 1 至 30 个字，避免特殊符号')
  const name=fileName(prefix)
  const {nodes}=await api(space)('nodes') as {nodes:{name:string;id:string;type:string}[]}
  check(Array.isArray(nodes),'无法读取空间站目录')
  const found=nodes.filter(n=>n.name===name)
  check(found.length<=1,'存在多个「'+name+'」，请先区分重名表')
  let id:string
  if(found.length){
    check(found[0].type==='Datasheet','已有同名文件，请更换前缀')
    id=found[0].id
  }else{
    if(!approve('在空间站 '+space+' 创建「'+name+'」用于保存最新报价附件？原有表格不会被改动。'))return
    const created=await api(space)('create',{name,fields:layout}) as {id:string}
    id=created?.id
  }
  check(/^dst[a-zA-Z0-9]+$/.test(id),'附件表 ID 无效，请重新连接')
  const {fields}=await api(id)('fields') as {fields:{name:string;type:string}[]}
  check(Array.isArray(fields)&&fields.length===layout.length&&layout.every(f=>
    fields.some(actual=>actual.name===f.name&&actual.type===f.type)),
    '「'+name+'」表结构不匹配，请检查同名表或更换前缀')
  return {id,space,prefix}
}
function verifyFile(file:Attachment){
  check(typeof file?.token==='string'&&file.token.startsWith('space/')&&typeof file.name==='string'&&
    Number.isSafeInteger(file.size)&&file.size>0&&file.size<=33*1024*1024,'报价附件信息无效，请重新上传')
}

export async function latest(request:RequestVika){
  const {records,total}=await request('list',{page:1}) as {records:Entry[];total:number}
  check(Array.isArray(records)&&total===records.length,'附件表记录异常')
  const items=records.filter(r=>!Object.values(r.fields).every(emptyCell))
  check(items.length<=1,'附件表有多条记录，已停止同步，请核对')
  if(!items.length)return
  const entry=items[0],f=entry.fields
  check(/^rec[A-Za-z0-9]+$/.test(entry.recordId)&&f.物流项目===title&&/^[0-9a-f]{64}$/.test(f.校验值)&&
    Array.isArray(f.报价附件)&&f.报价附件.length===1&&Number.isFinite(Date.parse(f.发布时间)),
    '附件表有其他内容或缺失关键字段，已停止同步')
  verifyFile(f.报价附件[0])
  return entry
}

async function checkedContent(request:RequestVika,file:Attachment,hash:string){
  const content=await request('download',{token:file.token,url:file.url})
  check(typeof content==='string'&&await digest(content)===hash,'报价附件校验失败，原数据已保留')
  return content
}

export async function loadFile(request:RequestVika,entry:Entry):Promise<Snapshot>{
  const f=entry.fields
  const content=await checkedContent(request,f.报价附件[0],f.校验值)
  const packet=await unpackData(content)
  check(packet?.format===title,'请升级软件或重新上传报价附件')
  const data:Snapshot=packet.data
  validate(data)
  check(String(data.quotes.length)===f.渠道数&&String(count(data))===f.报价条数,'附件与报价条数不一致')
  return data
}

function identity(entry?:Entry){
  return entry&&[entry.recordId,entry.fields.校验值,entry.fields.发布时间,entry.fields.报价附件[0].token].join('|')
}

export async function publishFile(request:RequestVika,data:Snapshot,approve:Approve,notice:Notice){
  validate(data)
  const before=await latest(request)
  const packet={format:title,data:{companies:data.companies,quotes:data.quotes,zones:data.zones,defaults:data.defaults}}
  check(new TextEncoder().encode(JSON.stringify(packet)).length<=maxSize,'报价库过大，已取消上传')
  if(!approve('将用本机报价替换云端最新附件。\n本机 '+summary(data)+'\n云端 '+
    (before?before.fields.渠道数+' 个渠道，'+before.fields.报价条数+' 条报价':'暂无附件')+'\n确认上传？'))return
  notice('正在压缩报价、邮编分区和计算设置…')
  const content=await pack(packet)
  const hash=await digest(content)
  notice('正在上传报价附件…')
  const uploaded=await request('upload',{content}) as Attachment
  verifyFile(uploaded)
  notice('正在校验新附件…')
  await checkedContent(request,uploaded,hash)
  // Signed download URLs expire. Only store Vika's persistent attachment descriptor.
  const {token,name,size,mimeType}=uploaded
  const fields:Manifest={物流项目:title,报价附件:[{token,name,size,mimeType:mimeType||'application/gzip'}],
    发布时间:new Date().toISOString(),渠道数:String(data.quotes.length),报价条数:String(count(data)),校验值:hash}
  check(identity(await latest(request))===identity(before),'上传时云端版本已变更，已停止替换，请重新同步')
  notice('正在发布最新附件…')
  if(before)await request('update',{records:[{recordId:before.recordId,fields}]})
  else await request('add',{records:[{fields}]})
  const live=await latest(request)
  check(live&&live.fields.校验值===hash&&live.fields.报价附件[0].token===token&&
    live.fields.渠道数===fields.渠道数&&live.fields.报价条数===fields.报价条数,'云端发布结果未确认，请重新同步核对')
  return live.fields
}
