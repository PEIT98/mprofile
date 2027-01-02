import {parseRates} from './rates.ts'

self.onmessage=async({data}:MessageEvent<File>)=>{
  try{
    if(data.size>50_000_000)throw Error('请选择小于 50 MB 的报价表')
    const channels=await parseRates(await data.arrayBuffer())
    self.postMessage({channels})
  }catch(e){
    self.postMessage({error:e instanceof Error ? e.message : '读取失败，请检查文件'})
  }
}
