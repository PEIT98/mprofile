import type { Hit } from './orderDesk'
import { canPrintLabel } from './orderSearch.ts'

export function labelGroups(hits:Hit[]) {
  const seen=new Set<string>()
  const groups=new Map<string,Hit[]>()
  for(const hit of hits){
    const {key,row}=hit
    const id=key+'/'+row.packageId
    if(!canPrintLabel(row) || seen.has(id)) continue
    seen.add(id)
    const group=key+'/'+row.authId
    if(!groups.has(group)) groups.set(group,[])
    groups.get(group)!.push(hit)
  }
  return [...groups.values()]
}

// Stopping a wait never cancels a Windows spooler job. Consume late results
// without letting them change the status or launch the next package.
export function waitForLabel<T>(task:Promise<T>,signal:AbortSignal,limit=105000):Promise<T>{
  return new Promise((resolve,reject)=>{
    const stop=()=>{clean();reject(Error('已停止等待，任务可能仍在运行，请先检查 Windows 打印队列和出纸情况'))}
    const timer=setTimeout(stop,limit)
    function clean(){clearTimeout(timer);signal.removeEventListener('abort',stop)}
    signal.addEventListener('abort',stop,{once:true})
    task.then(value=>{clean();resolve(value)},error=>{clean();reject(error)})
    if(signal.aborted) stop()
  })
}
