import {annexNames} from './zones.ts'
// Read the tabular subset of Excel OOXML used by freight rate cards. Never open
// external relationships or evaluate formula text. Only use Excel's cached values.
type Member = {offset:number; packed:number; size:number; method:number; crc:number}
const decoder = new TextDecoder('utf-8',{fatal:true})
const crcTable=Uint32Array.from({length:256},(_,v)=>{
  for(let n=0;n<8;n++) v=(v>>>1)^((v&1)?0xedb88320:0)
  return v
})
function archive(bytes:ArrayBuffer){
  const fail=()=>{throw Error('无法读取报价表，请使用未加密的标准 .xlsx 文件')}
  const data=new DataView(bytes)
  const u16=(n:number)=>data.getUint16(n,true), u32=(n:number)=>data.getUint32(n,true)
  let p=bytes.byteLength-22
  while(p>=0 && bytes.byteLength-p<=65557 && u32(p)!==0x06054b50)p--
  if(p<0 || u32(p)!==0x06054b50 || u16(p+10)>5000) return fail()
  const members=new Map<string,Member>()
  const count=u16(p+10)
  p=u32(p+16)
  for(let i=0;i<count;i++){
    if(u32(p)!==0x02014b50 || u16(p+8)&1)fail()
    const name=decoder.decode(new Uint8Array(bytes,p+46,u16(p+28)))
    if(members.has(name))fail()
    members.set(name,{offset:u32(p+42),packed:u32(p+20),size:u32(p+24),method:u16(p+10),crc:u32(p+16)})
    p+=46+u16(p+28)+u16(p+30)+u16(p+32)
  }
  let total=0
  async function xml(path:string){
    const item=members.get(path)
    if(!item || item.size>16_000_000 || (total+=item.size)>64_000_000)return fail()
    const {offset,method,packed,size}=item
    if(u32(offset)!==0x04034b50 || ![0,8].includes(method))fail()
    const start=offset+30+u16(offset+26)+u16(offset+28)
    const part=new Uint8Array(bytes,start,packed)
    let result:Uint8Array<ArrayBuffer>=part
    if(method===8){
      result=new Uint8Array(size)
      const stream=new Blob([part]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
      let written=0
      for(;;){
        const {done,value}=await stream.read()
        if(done)break
        if(written+value.length>size){await stream.cancel();fail()}
        result.set(value,written);written+=value.length
      }
      if(written!==size)fail()
    }
    let crc=-1
    for(const b of result)crc=crcTable[(crc^b)&255]^(crc>>>8)
    if(result.length!==size || ((crc^-1)>>>0)!==item.crc)fail()
    return decoder.decode(result)
  }
  return {members,xml}
}
function decode(s:string){
  return s.replace(/&(#x[\da-f]+|#\d+|lt|gt|quot|apos|amp);/gi,(_,v:string)=>
    v.startsWith('#')?String.fromCodePoint(parseInt(v.slice(v[1]==='x'?2:1),v[1]==='x'?16:10)):
    ({lt:'<',gt:'>',amp:'&',quot:'"',apos:"'"} as Record<string,string>)[v])
}
function attr(tag:string,name:string){
  return decode(new RegExp('\\s'+name+'="([^"]*)"').exec(tag)?.[1]??'')
}
function rich(xml:string){
  let s=''
  for(const m of xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g))s+=m[1]
  return decode(s).trim()
}
export type Cells=Record<string,string>
export type Sheet={name:string;rows:Map<number,Cells>}
function cells(xml:string,strings:string[]){
  const rows=new Map<number,Cells>()
  for(const m of xml.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)){
    if(!m[2])continue
    const attributes=' '+m[1]
    const pos=/^([A-Z])([0-9]+)$/.exec(attr(attributes,'r'))
    if(!pos)continue
    const n=Number(pos[2])
    const type=attr(attributes,'t')
    const raw=/<v>([^<]*)<\/v>/.exec(m[2])?.[1]
    const value=type==='inlineStr'?rich(m[2]):type==='s'&&raw!=null?strings[Number(raw)]:decode(raw??'').trim()
    if(!value)continue
    const row=rows.get(n)??{}
    row[pos[1]]=value
    rows.set(n,row)
    if(rows.size>10000)throw Error('报价行数过多，请分表处理')
  }
  // Carry labels only over explicit vertical merges, never across blank sections.
  for(const m of xml.matchAll(/<mergeCell\s+ref="([A-Z])(\d+):\1(\d+)"/g)){
    const col=m[1],start=Number(m[2]),end=Number(m[3]),v=rows.get(start)?.[col]
    if(!v||end-start>2000)continue
    for(let i=start+1;i<=end;i++){
      const row=rows.get(i)
      if(row)row[col]??=v
    }
  }
  return rows
}
export async function* sheets(bytes:ArrayBuffer){
  if(bytes.byteLength>50_000_000)throw Error('请选择小于 50 MB 的报价表')
  const {members,xml}=archive(bytes)
  const paths=new Map<string,string>()
  for(const [tag] of (await xml('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship\s[^>]+>/g)){
    const path=attr(tag,'Target').replace(/^\/?(?:xl\/)?/,'xl/')
    if(/^xl\/worksheets\/[^/]+\.xml$/.test(path))paths.set(attr(tag,'Id'),path)
  }
  const strings:string[]=[]
  if(members.has('xl/sharedStrings.xml')){
    const shared=await xml('xl/sharedStrings.xml')
    for(const m of shared.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g))strings.push(rich(m[1]||''))
  }
  for(const [tag] of (await xml('xl/workbook.xml')).matchAll(/<sheet\s[^>]+>/g)){
    const name=attr(tag,'name'),path=paths.get(attr(tag,'r:id'))
    if(!path||!name||/hidden/i.test(attr(tag,'state')))continue
    if(annexNames.includes(name)){
      yield {name,rows:cells(await xml(path),strings)}
      continue
    }
    // Exclude large postcode and tariff annexes before decompression.
    if(/目录|邮编|禁运|税率|示例图|说明|不可到|对应表|产品品牌表|注意事项|包装要求|区域表/.test(name))continue
    if((members.get(path)?.size??0)>3_000_000)continue
    yield {name,rows:cells(await xml(path),strings)}
  }
}
