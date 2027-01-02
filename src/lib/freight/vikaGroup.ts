import {carriers} from './rates.ts'
import {check,decode,emptyCell,encode,fieldFor,head,owned,readSheet,revision,sameRows,sheetRows,summary,
  type Fields,type RequestVika,type Row,type Snapshot} from './vika.ts'

type Api=(id:string)=>RequestVika
type Notice=(message:string)=>void
type Approve=(message:string)=>boolean
export type Group={space:string;prefix:string;ids:string[]}
export const defaultPrefix='物流报价'
const names=['目录',...carriers]
export const tableNames=(prefix:string)=>names.map((n,i)=>prefix+'-'+String(i).padStart(2,'0')+'-'+n)
const directory=['物流项目','汇率','利润率百分比','物流商','渠道代码','报价条数','货物标签','明细表','生效日期',
  '渠道数','发布时间','记录类型','发布版本','分片','校验值','报价数据']
const detail=['物流项目','国家地区','国家码','分区末端','重量区间','公斤价','每票费','首重费','续重费',
  '参考时效','渠道代码','生效日期','物流商','记录类型','发布版本','分片','报价数据']
const schema=(index:number)=>(index?detail:directory).map(fieldFor)
const isId=(v:string)=>/^dst[a-zA-Z0-9]+$/.test(v)
const blank=(r:Row)=>Object.values(r.fields).every(emptyCell)

async function lookup(api:Api,space:string,prefix:string){
  check(/^spc[A-Za-z0-9]+$/.test(space),'请先选择空间站')
  check(prefix.length&&prefix.length<=30&&!/[\\/:*?"<>|\n\r]/.test(prefix),'请填写 1 至 30 个字的表名前缀，避免特殊符号')
  const {nodes}=await api(space)('nodes') as {nodes:{id:string;name:string;type:string}[]}
  check(Array.isArray(nodes),'空间站文件列表异常，已停止建表')
  return tableNames(prefix).map(name=>{
    const found=nodes.filter(n=>n.name===name)
    check(found.length<=1,'找到多个「'+name+'」，请先在空间站区分重名表')
    if(!found.length)return ''
    check(found[0].type==='Datasheet'&&isId(found[0].id),'「'+name+'」被其他文件占用，请更换前缀')
    return found[0].id
  })
}

async function verify(api:Api,group:Group){
  for(const [i,id] of group.ids.entries()){
    if(!id)continue
    const {fields}=await api(id)('fields') as {fields:{name:string;type:string}[]}
    const expected=schema(i)
    check(Array.isArray(fields)&&fields.length===expected.length&&expected.every(f=>
      fields.some(actual=>actual.name===f.name&&actual.type===f.type)),
      '「'+tableNames(group.prefix)[i]+'」列结构不匹配，请检查表格或更换前缀')
  }
}
function valid(group:Group){
  check(group.ids.length===names.length&&group.ids.every(isId)&&new Set(group.ids).size===names.length,
    '报价表连接不完整，请重新连接空间站')
}

export async function connectGroup(api:Api,space:string,input:string,approve:Approve,notice:Notice){
  const prefix=input.trim()
  const titles=tableNames(prefix)
  const ids=await lookup(api,space,prefix)
  const group={space,prefix,ids}
  await verify(api,group)
  const missing=titles.filter((_,i)=>!ids[i])
  if(missing.length){
    if(!approve('在空间站 '+space+' 的最外层创建以下 '+missing.length+' 张表？已有表格和数据会保留。\n'+missing.join('\n')))return
    // New sheets appear above earlier ones in the workspace.
    for(let i=titles.length-1;i>=0;i--){
      if(ids[i])continue
      const name=titles[i]
      notice('正在创建「'+name+'」…')
      try{
        const result=await api(space)('create',{name,fields:schema(i)}) as {id:string}
        check(isId(result?.id),'未返回有效表 ID')
        ids[i]=result.id
      }catch(e){throw Error('创建「'+name+'」失败，重试只会补建缺少的表。'+(e instanceof Error?e.message:String(e)))}
    }
    await verify(api,group)
  }
  valid(group)
  return group
}

async function readTables(api:Api,group:Group,notice:Notice){
  valid(group)
  const tables:Row[][]=[]
  for(const [i,id] of group.ids.entries()){
    notice('正在读取'+names[i]+' · '+(i+1)+' / '+names.length)
    const rows=await readSheet(api(id))
    for(const r of rows){
      const f=r.fields
      if(blank(r))continue
      check(owned(r)&&(i?f.记录类型==='报价明细'&&f.物流商===names[i]&&/^R\d+\.\d+$/.test(f.分片):
        f.记录类型==='计算设置'||f.记录类型==='渠道目录'&&/^C\d+$/.test(f.分片)),
        '「'+tableNames(group.prefix)[i]+'」含其他用途的记录，已停止操作')
    }
    tables.push(rows)
  }
  return tables
}

// Keep the original rules and postcode maps in the last column, without
// inserting technical rows between the editable channels and prices.
function unpack(tables:Row[][]){
  const current=head(tables[0])
  check(current?.fields.发布版本,'目录还没有完整报价，请先在有报价的电脑上传')
  const rows:Row[]=[]
  tables.forEach((table,i)=>{
    for(const row of table){
      if(blank(row))continue
      const fields=row.fields
      check(fields.发布版本===current.fields.发布版本,'六张表的版本不一致，请等待上传完成或重新上传')
      const recordId=i+'-'+row.recordId
      rows.push({recordId,fields})
      if(!fields.报价数据)continue
      const part=/^(\d+\.\d+):([a-zA-Z0-9+/=]+)$/.exec(fields.报价数据)
      check(part,'报价数据已变化，请重新上传')
      rows.push({recordId:'part-'+recordId,fields:{记录类型:'同步数据',发布版本:fields.发布版本,分片:part[1],报价数据:part[2]}})
    }
  })
  return rows
}
export async function readGroup(api:Api,group:Group,notice:Notice){
  valid(group)
  // A deleted exchange/margin column must not be mistaken for an intentional blank.
  await verify(api,{...group,ids:group.ids.slice(0,1)})
  return unpack(await readTables(api,group,notice))
}

function arrange(data:Snapshot,group:Group,version:string,parts:Fields[]){
  const tables=names.map(():Fields[]=>[])
  const titles=tableNames(group.prefix)
  const rows=sheetRows(data,version)
  check(parts.length<=rows.length,'分区数据过大，无法完整保存，请增加报价后重试')
  for(const [i,row] of rows.entries()){
    const index=names.indexOf(row.物流商)
    check(index>0,'无法识别物流商')
    if(parts[i])row.报价数据=parts[i].分片+':'+parts[i].报价数据
    if(row.记录类型==='渠道目录'){
      row.明细表=titles[index]
      tables[0].push(row)
    }else tables[index].push(row)
  }
  const compare=new Intl.Collator('zh-CN',{numeric:true})
  for(const table of tables.slice(1))table.sort((a,b)=>
    compare.compare(a.物流项目,b.物流项目)||compare.compare(a.国家地区,b.国家地区)||
    compare.compare(a.分区末端,b.分区末端)||compare.compare(a.重量区间,b.重量区间))
  check(tables.every(t=>t.length<20000),'单表报价过多，已停止上传')
  return tables
}

export async function publishGroup(api:Api,group:Group,data:Snapshot,approve:Approve,notice:Notice){
  valid(group)
  const {fields,parts}=await encode(data)
  const wanted=arrange(data,group,fields.发布版本,parts)
  const ids=await lookup(api,group.space,group.prefix)
  check(ids.every((id,i)=>id===group.ids[i]),'空间站中的报价表已改名、移动或被替换，请先核对连接')
  await verify(api,group)
  const tables=await readTables(api,group,notice)
  let current=head(tables[0])
  if(!approve('确认用本机数据替换「'+group.prefix+'」目录和五张物流商明细表？\n云端 '+
    (current?.fields.渠道数||0)+' 个渠道，本机 '+summary(data)+'\n'+
    names.slice(1).map((n,i)=>n+' '+wanted[i+1].length+' 条').join(' · ')+
    '\n云端旧报价和在线修改会被覆盖。上传期间请勿关闭软件或同时编辑。'))return

  try{
    const dir=api(ids[0])
    if(!current){
      await dir('add',{records:[{fields:{物流项目:'汇率和利润率',记录类型:'计算设置'}}]})
      current=head(await readSheet(dir))
      check(current&&!current.fields.发布版本,'目录设置行异常，请检查是否有其他电脑在上传')
    }
    const old=tables.map((t,i)=>i?t:t.filter(r=>r.recordId!==current?.recordId))
    // Grow first, so quota failures do not destroy previous prices.
    for(const action of ['add','update','remove'] as const){
      for(const [i,requestId] of ids.entries()){
        const request=api(requestId)
        const rows=wanted[i],previous=old[i]
        const length=action==='add'?rows.length-previous.length:action==='remove'?
          previous.length-rows.length:Math.min(rows.length,previous.length)
        for(let j=0;j<length;j+=10){
          const end=Math.min(j+10,length)
          notice(names[i]+' · '+({add:'新增',update:'更新',remove:'清理'})[action]+' '+end+' / '+length)
          if(action==='remove'){
            await request(action,{ids:previous.slice(rows.length+j,rows.length+end).map(r=>r.recordId).join(',')})
          }else if(action==='add'){
            await request(action,{records:rows.slice(previous.length+j,previous.length+end).map(fields=>({fields}))})
          }else{
            const records=previous.slice(j,end).map((r,k)=>{
              const next:Record<string,string|null>={...rows[j+k]}
              for(const key of i?detail:directory)if(r.fields[key]&&!next[key])next[key]=null
              return {recordId:r.recordId,fields:next}
            })
            await request(action,{records})
          }
        }
      }
    }
    const staged=await readTables(api,group,notice)
    const marker=head(staged[0])
    check(marker&&marker.recordId===current.recordId&&marker.fields.发布版本===current.fields.发布版本,
      '目录已变化，请检查是否有其他电脑在上传')
    for(const [i,table] of staged.entries()){
      check(sameRows(table.filter(r=>r!==marker),wanted[i]),names[i]+'写入不完整或在线数据发生变化')
    }
    marker.fields=fields
    await decode(unpack(staged))
    // The directory settings row commits all six sheets as one version.
    await dir('update',{records:[{recordId:current.recordId,fields:{...fields,
      汇率:fields.汇率||null,利润率百分比:fields.利润率百分比||null}}]})
    const live=await readGroup(api,group,notice)
    const online=await revision(live)
    check(online===await revision(unpack(staged)),'发布后云端数据发生变化，请核对')
    return {fields,revision:online}
  }catch(e){throw Error((e instanceof Error?e.message:String(e))+'。本机报价已保留，请核对后重新上传。')}
}
