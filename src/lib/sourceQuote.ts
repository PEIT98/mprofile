import {sourceLink} from './sources.ts'
import {destination} from './freight/countries.ts'
import {pricing,weightInput} from './freight/quote.ts'

export type OfferData={id:string;prices:number[];weights:number[];shipping:number|null;fallback?:boolean}
export function offerId(link:string){
  const parsed=sourceLink(link)
  if(!parsed?.buyer)return ''
  const url=new URL(parsed.url)
  return url.hostname==='detail.1688.com'&&!url.port?url.pathname.match(/^\/offer\/([1-9]\d{0,17})\.html\/?$/)?.[1]||'':''
}
export function reference(data:OfferData,id:string){
  if(data.id!==id)throw Error('返回的商品与当前链接不符')
  const prices=data.prices.filter(v=>Number.isFinite(v)&&v>=0)
  const weights=data.weights.filter(v=>Number.isFinite(v)&&v>0)
  const price=prices.length?Math.max(...prices):undefined
  const weight=weights.length?Math.max(...weights):undefined
  if(price==null&&weight==null)throw Error('未获取到价格和重量')
  const shipping=data.shipping
  return {id,shipping,price,weight,low:prices.length?Math.min(...prices):undefined,
    multiple:new Set(weights).size>1||new Set(prices).size>1,fallback:data.fallback,
    purchase:price==null?'':(Math.round((price+(shipping??0))*100)/100).toFixed(2)}
}
export function orderCountry(code?:string,country?:string){
  return (destination(code||'')??destination(country||''))?.countryCh||country||code||''
}
export function inputs(weight:string,price:string,exchange:string,margin:string){
  const grams=weightInput(weight,true)
  const purchase=price.trim()===''?undefined:Number(price)
  const fx=exchange.trim()?Number(exchange):1,pct=Number(margin)
  const error=!grams?'请填写单件重量（kg）':purchase!=null&&(!Number.isFinite(purchase)||purchase<0||purchase>1e8)?
    '请检查进货价':!pricing(1,fx,pct)?'请检查汇率和利润率':''
  return {grams,purchase,fx,pct,error}
}
