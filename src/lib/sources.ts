export type SourceDraft={links:string[];price:string;weight:string;extra:Record<string,unknown>}
export const mappingKey='mprofile.sourceGoods.v1'

export function parseMapping(raw:string):Record<string,string>{
  let value
  try{value=JSON.parse(raw)}catch{throw Error('请选择产品来源配置 JSON 文件')}
  const id=/^[1-9]\d{0,31}$/
  if(!value || typeof value!=='object' || Array.isArray(value) || !Object.keys(value).length || Object.keys(value).length>100 ||
    !Object.entries(value).every(([k,v])=>id.test(k)&&typeof v==='string'&&id.test(v)))throw Error('来源配置需要账号 ID 和商品 ID 的字符串映射')
  return value
}
export function mapping(){
  try{return parseMapping(localStorage.getItem(mappingKey)||'')}catch{return {} as Record<string,string>}
}

export function parseSource(raw:string):SourceDraft{
  const links=raw.split('|').map(v=>v.trim()).filter(Boolean)
  let price='',weight='',extra={}
  if(links[0]?.startsWith('{')){
    try{
      const obj=JSON.parse(links[0])
      if(Object.hasOwn(obj,'price')||Object.hasOwn(obj,'weight')){
        price=String(obj.price??'');weight=String(obj.weight??'')
        delete obj.price;delete obj.weight;extra=obj;links.shift()
      }
    }catch{ /* Keep unrecognized legacy entries as editable text. */ }
  }
  return {links:links.length?links:[''],price,weight,extra}
}

export function encodeSource({links,price,weight,extra}:SourceDraft){
  if(links.some(v=>v.includes('|')))throw Error('链接中的 | 请改用 %7C')
  price=price.trim();weight=weight.trim()
  const meta=price||weight||Object.keys(extra).length?JSON.stringify({...extra,price,weight}):''
  return [meta,...links.map(v=>v.trim())].filter(Boolean).join('|')
}

export function sourceLink(raw:string){
  try{
    const url=new URL(raw.trim())
    if(!['https:','http:'].includes(url.protocol)||url.username||url.password)return
    const buyer=url.hostname==='1688.com'||url.hostname.endsWith('.1688.com')
    if(buyer)url.protocol='https:'
    return {url:url.href,buyer}
  }catch{return}
}
