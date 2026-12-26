import { createHash } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import type { AutomationRule, Manifest, PluginInfo, RetainKind, UpdateImpact } from '@pc/protocol'
import type { Bundle } from './packages.ts'
import { ensure } from './errors.ts'

export interface Retention {
  credentials:Set<string>
  keepSessions:boolean
  links:Set<string>
  rules:Set<string>
}

function service(m:Manifest,id:string) {
  const s=m.contributes.services?.find(s=>s.id===id)
  if(!s)return
  if(s.file)return {file:s.file}
  const resource=m.contributes.resources?.find(r=>r.id===s.resource)
  return resource && {id:resource.id,input:resource.inputSchema,output:resource.outputSchema}
}
function command(m:Manifest,id:string) {
  const c=m.contributes.commands?.find(c=>c.id===id)
  const a=c?.automatable && m.contributes.actions?.find(a=>a.id===c.action)
  return a && a.risk==='write' ? {action:a.id,fields:c.fields,input:a.inputSchema,output:a.outputSchema}:undefined
}

// Compute from live grants, never from the incoming package alone. No secret values in previews.
export function planUpdate(before:PluginInfo,bundle:Bundle,plugins:PluginInfo[],rules:AutomationRule[]) {
  const old=before.manifest,next=bundle.manifest,id=next.id
  const items:UpdateImpact['items']=[]
  const compatible:Retention={credentials:new Set(),links:new Set(),rules:new Set(),
    keepSessions:!!old.network && same(old.network,next.network)}
  const dependencies:unknown[]=[]
  function add(kind:RetainKind,key:string,label:string,ok:boolean){
    items.push({kind,label,compatible:ok})
    if(ok)compatible[kind].add(key)
  }
  for(const field of old.network?.secrets??[]){
    const replacement=next.network?.secrets?.find(f=>f.id===field.id)
    const ok=!!replacement && replacement.origin===field.origin && replacement.title===field.title &&
      same(replacement.oauth,field.oauth) && old.network?.purpose===next.network?.purpose
    add('credentials',field.id,field.title+' · '+field.origin+(field.oauth?' · OAuth':' · 手动'),ok)
  }
  if(old.network)items.push({kind:'credentials',label:'登录会话',compatible:compatible.keepSessions})
  for(const p of plugins)for(const link of p.access?.links??[]){
    if(link.consumer!==before.digest && link.provider!==before.digest)continue
    const spec=p.manifest.contributes.imports?.find(i=>i.id===link.id)
    const provider=plugins.find(q=>q.manifest.id===spec?.plugin)
    if(!spec||!provider||link.consumer!==p.digest||link.provider!==provider.digest)continue
    const afterImport=p.manifest.id===id?next.contributes.imports?.find(i=>i.id===link.id):spec
    const afterProvider=provider.manifest.id===id?next:provider.manifest
    const prior=service(provider.manifest,spec.service)
    dependencies.push(link)
    add('links',p.manifest.id+'/'+link.id,p.manifest.name+' → '+provider.manifest.name+' · '+spec.service,
      !!prior && same(spec,afterImport) && same(prior,service(afterProvider,spec.service)))
  }
  for(const rule of rules){
    if(!rule.enabled || rule.source!==id && rule.target!==id)continue
    const source=plugins.find(p=>p.manifest.id===rule.source)
    const target=plugins.find(p=>p.manifest.id===rule.target)
    const event=(m:Manifest)=>m.contributes.events?.find(e=>e.id===rule.event)
    const changed=rule.source===id ? !event(old)||!same(event(old),event(next))
      : !command(old,rule.command)||!same(command(old,rule.command),command(next,rule.command))
    dependencies.push(rule)
    add('rules',rule.id,rule.name+' · '+rule.source+' → '+rule.target,!changed &&
      source?.digest===rule.sourceDigest && target?.digest===rule.targetDigest && !!source.enabled && !!target.enabled)
  }
  const token=createHash('sha256').update(JSON.stringify([before.digest,before.revision,bundle.digest,dependencies,items])).digest('hex')
  const preview:UpdateImpact={items,token,keepSessions:compatible.keepSessions}
  return {preview,select(header:string):Retention {
    const [provided,...kinds]=header.split(',')
    ensure(provided===token,'更新涉及的授权已变化，请重新预览',409,'CONFLICT')
    ensure(kinds.length && kinds.every(k=>['credentials','links','rules'].includes(k)),'请选择可保留的授权类型')
    for(const kind of ['credentials','links','rules'] as const) if(!kinds.includes(kind))compatible[kind].clear()
    if(!kinds.includes('credentials'))compatible.keepSessions=false
    return compatible
  }}
}
