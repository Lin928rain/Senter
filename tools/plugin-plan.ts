import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

interface Step { read?:string; call?:string; input?:object; expect?:unknown }
export interface Interaction {
  view:string
  width:number
  fill?:Record<string,string>
  button:string
  text:string
}
interface Plan { widths?:number[]; steps?:Step[]; ui?:Interaction[] }

export async function plan(dir?:string):Promise<Plan> {
  const path = dir && join(dir,'plugin.test.json')
  if (!path || !existsSync(path)) return {}
  const raw=JSON.parse(await readFile(path,'utf8'))
  const record=(a:unknown)=>!!a && typeof a==='object' && !Array.isArray(a)
  if (!record(raw) || Object.keys(raw).some(k=>!['steps','widths','ui'].includes(k)) ||
    (raw.widths!==undefined && (!Array.isArray(raw.widths) || raw.widths.some((w:number)=>!Number.isInteger(w)||w<96||w>2048))) ||
    (raw.steps!==undefined && (!Array.isArray(raw.steps) || raw.steps.some((s:Step)=>
      !record(s) || Object.keys(s).some(k=>!['read','call','input','expect'].includes(k)) ||
      ('read' in s)===('call' in s) || typeof (s.read ?? s.call)!=='string' || ('input' in s && !record(s.input)))))) {
    throw new Error('plugin.test.json 格式错误，检查 steps 和 widths')
  }
  if (raw.ui!==undefined && (!Array.isArray(raw.ui) || raw.ui.some((s:Interaction)=>
    !record(s) || Object.keys(s).some(k=>!['view','width','fill','button','text'].includes(k)) ||
    !Number.isInteger(s.width) || s.width<96 || s.width>2048 ||
    [s.view,s.button,s.text].some(v=>typeof v!=='string'||!v.trim()) ||
    (s.fill!==undefined && (!record(s.fill) || Object.values(s.fill).some(v=>typeof v!=='string')))))) {
    throw new Error('plugin.test.json 的 ui 需要 view、width、button、text 和可选的 fill')
  }
  return raw
}
