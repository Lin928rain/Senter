import { Ajv } from 'ajv'
import addFormats from 'ajv-formats'
import type { DatabaseSync } from 'node:sqlite'
import type { AutomationRule, AutomationRun, JobEvent, RuleSpec, Data } from '@pc/protocol'
import schema from '../../packages/protocol/manifest.schema.json' with {type:'json'}
import { ensure } from './errors.ts'

const ajv=new Ajv({strict:true,ownProperties:true})
addFormats(ajv)
const uuid={type:'string',format:'uuid'}
const revision={type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER-1}
const digest={type:'string',pattern:'^[0-9a-f]{64}$'}
const properties={
  name:{type:'string',minLength:1,maxLength:64,pattern:'\\S'},
  source:schema.properties.id, event:schema.definitions.id, target:schema.properties.id,command:schema.definitions.id,
  contains:{type:'string',maxLength:120},acceptAutomated:{type:'boolean'},
  input:{type:'object',maxProperties:12,propertyNames:schema.definitions.id,
    additionalProperties:{anyOf:[{type:'string',maxLength:2048},{type:'number'},{type:'boolean'}]}}
}
const required=['name','source','event','target','command','input']
export type RuleDraft=RuleSpec & {id?:string; revision?:number}
export const validDraft=ajv.compile<RuleDraft>({
  type:'object',properties:{...properties,id:uuid,revision},required,additionalProperties:false,
  dependencies:{id:['revision'],revision:['id']}
})
export const savedRulesSchema={type:'array',maxItems:64,items:{
  type:'object',properties:{...properties,id:uuid,revision,sourceDigest:digest,targetDigest:digest,enabled:{type:'boolean'}},
  required:[...required,'id','revision','sourceDigest','targetDigest','enabled'],additionalProperties:false
}}

// Only the template is parsed. An event value can never add variables or supply code.
export function renderInput(spec:RuleSpec,event:JobEvent):Data {
  const values:Record<string,string>={title:event.title,body:event.body??'',ref:event.ref??''}
  return Object.fromEntries(Object.entries(spec.input).map(([key,value])=>{
    if (typeof value!=='string') return [key,value]
    const pattern=/\{\{(title|body|ref)\}\}/g
    ensure(!/\{\{|\}\}/.test(value.replace(pattern,'')),'仅支持 {{title}}、{{body}} 和 {{ref}}')
    const rendered=value.replace(pattern,(_,field:string)=>values[field])
    ensure(rendered.length<=32768,'生成的参数过长')
    return [key,rendered]
  }))
}
export type Delivery={id:number; rule:AutomationRule; event:JobEvent; path:string[]}

// Source commits enqueue deliveries. Target commits erase their payload and mark success atomically.
export class AutomationStore {
  private db:DatabaseSync
  constructor(db:DatabaseSync) {
    this.db=db
    db.exec(`
      CREATE TABLE IF NOT EXISTS automation_rules (id TEXT PRIMARY KEY, definition TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS automation_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, ruleId TEXT NOT NULL, name TEXT NOT NULL, createdAt TEXT NOT NULL,
        status TEXT NOT NULL, reason TEXT, payload TEXT
      );
    `)
  }
  rules():AutomationRule[] {
    return this.db.prepare('SELECT definition FROM automation_rules ORDER BY rowid').all()
      .map(r=>JSON.parse(String(r.definition)))
  }
  list() {
    const runs=this.db.prepare('SELECT id,ruleId,name,createdAt,status,reason FROM automation_runs ORDER BY id DESC LIMIT 200').all()
      .map(r=>({...r,reason:r.reason || undefined})) as unknown as AutomationRun[]
    return {rules:this.rules(),runs}
  }
  check(id:string,revision:number) {
    const current=this.rules().find(r=>r.id===id)
    ensure(current,'规则不存在',404,'NOT_FOUND')
    ensure(current.revision===revision,'规则已更改，请重新打开',409,'CONFLICT')
    return current
  }
  put(rule:AutomationRule, remove=false) {
    this.db.prepare("UPDATE automation_runs SET status='cancelled',payload=NULL,reason='规则已更改或暂停' WHERE ruleId=? AND status='pending'").run(rule.id)
    if (remove) this.db.prepare('DELETE FROM automation_rules WHERE id=?').run(rule.id)
    else this.db.prepare('INSERT INTO automation_rules VALUES(?,?) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition')
      .run(rule.id,JSON.stringify(rule))
    this.prune()
  }
  pauseFor(pluginId:string) { this.reconcile(pluginId) }
  reconcile(pluginId:string,digest?:string,keep?:Set<string>) {
    for(const rule of this.rules()) if(rule.enabled && (rule.source===pluginId || rule.target===pluginId)) {
      if(digest && keep?.has(rule.id)) {
        // Keep queued deliveries bound to the same compatible rule. In-flight calls recheck the digest.
        const updated={...rule,revision:rule.revision+1,[rule.source===pluginId?'sourceDigest':'targetDigest']:digest}
        this.db.prepare('UPDATE automation_rules SET definition=? WHERE id=?').run(JSON.stringify(updated),rule.id)
      } else this.put({...rule,enabled:false,revision:rule.revision+1})
    }
  }
  restore(rules:AutomationRule[]) {
    const previous=this.rules()
    this.db.exec('DELETE FROM automation_runs; DELETE FROM automation_rules')
    for(const rule of rules) this.put({...rule,enabled:false,
      revision:Math.max(rule.revision,previous.find(r=>r.id===rule.id)?.revision??0)+1})
  }
  enqueue(source:string,events:JobEvent[],ancestors:string[]=[]) {
    if(!events.length) return
    const path=[...ancestors,source]
    const rules=this.rules().filter(r=>r.enabled && r.source===source && (!ancestors.length || r.acceptAutomated))
    let remaining=4
    if(!rules.length) return
    let room=500-Number(this.db.prepare("SELECT count(*) AS n FROM automation_runs WHERE status='pending'").get()!.n)
    const insert=this.db.prepare('INSERT INTO automation_runs(ruleId,name,createdAt,status,reason,payload) VALUES(?,?,?,?,?,?)')
    const now=new Date().toISOString()
    for(const event of events) for(const rule of rules) {
      if(rule.event!==event.type || (rule.contains && ![event.title,event.body].some(v=>v?.toLowerCase().includes(rule.contains!.toLowerCase())))) continue
      const stop=path.includes(rule.target)?'已阻止循环触发':path.length>3?'已达到三步上限':
        ancestors.length && remaining--<=0?'后续操作过多':room--<=0?'队列已满':undefined
      if(stop) insert.run(rule.id,rule.name,now,'failed',stop,null)
      else insert.run(rule.id,rule.name,now,'pending',null,JSON.stringify({event,path}))
    }
    this.prune()
  }
  next():Delivery|undefined {
    const row=this.db.prepare("SELECT id,ruleId,payload FROM automation_runs WHERE status='pending' ORDER BY id LIMIT 1").get()
    if(!row) return
    const rule=this.rules().find(r=>r.id===row.ruleId)!
    return {id:Number(row.id),rule,...JSON.parse(String(row.payload))}
  }
  finish(id:number,reason?:string) {
    const result=this.db.prepare("UPDATE automation_runs SET status=?,reason=?,payload=NULL WHERE id=? AND status='pending'")
      .run(reason?'failed':'success',reason??null,id)
    if(!reason) ensure(result.changes===1,'规则已取消',409,'CONFLICT')
    this.prune()
  }
  private prune() {
    this.db.exec("DELETE FROM automation_runs WHERE id IN (SELECT id FROM automation_runs WHERE status!='pending' ORDER BY id DESC LIMIT -1 OFFSET 200)")
  }
}
