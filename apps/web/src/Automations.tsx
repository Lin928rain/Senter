import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, Pencil, Plus, Trash2 } from 'lucide-react'
import { active, type AutomationRule, type AutomationState, type Data, type PluginInfo, type RulePreview, type RuleSpec } from '@pc/protocol'
import { Modal, Skeleton, Toggle } from './components'
import { messageOf, request, useSystem } from './system'
import './automations.css'

const resultLabels={success:'成功',failed:'失败',pending:'等待中',cancelled:'已取消'}
const variables={title:'事件标题',body:'事件正文',ref:'记录 ID'}

function choices(plugins:PluginInfo[]) {
  const enabled=plugins.filter(active)
  const targets=enabled.flatMap(({manifest:m})=>(m.contributes.commands??[])
    .filter(c=>c.automatable).map(c=>({id:m.id+'/'+c.id,name:m.name+' · '+c.title,
      plugin:m.id,command:c,action:m.contributes.actions!.find(a=>a.id===c.action)!})))
  const sources=enabled.filter(p=>targets.some(t=>t.plugin!==p.manifest.id))
    .flatMap(({manifest:m})=>(m.contributes.events??[]).map(e=>({id:m.id+'/'+e.id,name:m.name+' · '+e.title})))
  return {sources,targets}
}

function RuleEditor({rule,close,saved}:{rule?:AutomationRule;close:()=>void;saved:()=>void}) {
  const {state}=useSystem()
  const {sources,targets}=choices(state.plugins)
  const [trigger,setTrigger]=useState(rule ? rule.source+'/'+rule.event : sources[0]?.id??'')
  const [source,event]=trigger.split('/')
  const options=targets.filter(t=>t.plugin!==source)
  const [operation,setOperation]=useState(rule ? rule.target+'/'+rule.command : options[0]?.id??'')
  const target=options.find(o=>o.id===operation)
  const origin=sources.find(s=>s.id===trigger)
  const [name,setName]=useState(rule?.name??'')
  const [acceptAutomated,setAcceptAutomated]=useState(rule?.acceptAutomated??false)
  const [contains,setContains]=useState(rule?.contains??'')
  const [values,setValues]=useState<RuleSpec['input']>(rule?.input??{})
  const [preview,setPreview]=useState<{body:RuleSpec;result:RulePreview}>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const heading=useRef<HTMLParagraphElement>(null)
  const fields=target?.command.fields??[]
  const schema=target?.action.inputSchema
  const properties=schema?.properties as Record<string,Data>|undefined
  const firstText=fields.find(f=>properties?.[f.id]?.type==='string' && !properties[f.id].enum)?.id
  function value(id:string) {return values[id]??(id===firstText?'{{title}}':'')}
  function set(id:string,next:boolean|string) {setValues(old=>({...old,[id]:next}))}
  function switchCommand(id:string) {setOperation(id);setValues({});setError('')}
  useEffect(()=>{if(preview) heading.current?.focus()},[preview])
  async function submit() {
    if(busy || !target || !origin) return
    setBusy(true)
    setError('')
    try {
      if(preview) {
        await request('/automations','POST',preview.body,{'x-pc-confirm':'enable','x-pc-preview':preview.result.ticket})
        saved()
        return
      }
      const input:RuleSpec['input']={}
      for(const {id} of fields) {
        const type=properties![id].type
        const raw=value(id)
        if(type==='boolean') input[id]=!!raw
        else if(raw!=='') input[id]=type==='string'?String(raw):Number(raw)
      }
      const body={name:name.trim(),source,event,acceptAutomated,contains:contains.trim(),target:target.plugin,command:target.command.id,input,
        ...(rule ? {id:rule.id,revision:rule.revision}:{})}
      const result=await request<RulePreview>('/automations/preview','POST',body)
      setPreview({body,result})
    } catch(e){setError(messageOf(e))}
    finally{setBusy(false)}
  }
  return <Modal title={preview?'预览规则':rule?'编辑规则':'新建规则'} wide busy={busy} close={close}>
    <form className="flow-form" onSubmit={e=>{e.preventDefault();void submit()}}>
      <div className="modal-body">
        {preview ? <>
          <p tabIndex={-1} ref={heading}>以下为示例数据，尚未执行操作。</p>
          <dl className="details">
            <div><dt>规则</dt><dd>{preview.body.name}</dd></div>
            <div><dt>触发时机</dt><dd>{origin?.name}{contains.trim() && '，标题或正文包含「'+contains.trim()+'」'}</dd></div>
            <div><dt>触发来源</dt><dd>{acceptAutomated?'包括其他规则产生的事件':'仅直接操作和后台任务'}</dd></div>
            <div><dt>执行操作</dt><dd>{target?.name}</dd></div>
            {fields.map(f=><div key={f.id}><dt>{f.title}</dt><dd>{typeof preview.result.input[f.id]==='boolean'
              ? preview.result.input[f.id]?'是':'否' : String(preview.result.input[f.id]??'未填写')}</dd></div>)}
          </dl>
          <p className="panel-note">启用后，服务会在每次匹配时自动写入目标插件。关闭网页后仍会运行。</p>
        </> : <fieldset disabled={busy}>
          <label>规则名称<input required className="text-input" value={name} maxLength={64} onChange={e=>setName(e.target.value)}/></label>
          <label>触发事件<select className="text-input" required value={trigger} onChange={e=>{
            const id=e.target.value
            setTrigger(id)
            if(id.split('/')[0]===target?.plugin) switchCommand(targets.find(t=>t.plugin!==target.plugin)?.id??'')
          }}>
            {!origin && <option value={trigger}>原事件不可用，请重新选择</option>}
            {sources.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
          </select></label>
          <label>包含关键词<input className="text-input" value={contains} maxLength={120} placeholder="可选，匹配标题或正文" onChange={e=>setContains(e.target.value)}/></label>
          <div className="field">接收其他规则产生的事件
            <Toggle label="接收其他规则产生的事件" checked={acceptAutomated} onChange={setAcceptAutomated}/>
          </div>
          <label className="flow-action">执行操作<select required className="text-input" value={operation} onChange={e=>switchCommand(e.target.value)}>
            {!target && <option value={operation}>原操作不可用，请重新选择</option>}
            {options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
          </select></label>
          {fields.map(field=>{
            const {id,title}=field
            const spec=properties![id]
            const required=Array.isArray(schema?.required) && schema.required.includes(id)
            const common={className:'text-input',required,value:String(value(id)),'aria-label':title,
              onChange:(e:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement>)=>set(id,e.target.value)}
            if(spec.type==='boolean') return <div className="field" key={id}>{title}
              <Toggle label={title} checked={!!value(id)} onChange={v=>set(id,v)}/></div>
            return <div key={id}>
              <label>{title+(required?'':'（可选）')}
                {Array.isArray(spec.enum)?<select {...common}><option value="">请选择</option>
                  {spec.enum.map(v=><option key={String(v)} value={String(v)}>{String(v)}</option>)}</select>
                  : spec.type!=='string'?<input {...common} type="number" step={spec.type==='integer'?1:'any'}/>
                  : field.multiline?<textarea {...common} rows={3} maxLength={2048}/>:<input {...common} maxLength={2048}/>}
              </label>
              {spec.type==='string' && !spec.enum && <div className="flow-vars">插入
                {Object.entries(variables).map(([key,label])=><button key={key} className="link" type="button"
                  onClick={()=>set(id,String(value(id))+'{{'+key+'}}')}>{label}</button>)}
              </div>}
            </div>
          })}
        </fieldset>}
        {(!target || !origin) && <p role="alert" className="error">请检查关联插件是否已安装并启用。</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer">
        {preview?<button type="button" className="btn" disabled={busy} onClick={()=>{setPreview(undefined);setError('')}}><ArrowLeft/>修改</button>
          :<button type="button" className="btn" disabled={busy} onClick={close}>取消</button>}
        <button className="btn primary" type="submit" disabled={busy||!target||!origin}>
          {busy?'处理中…':preview?<><Check/>保存并启用</>:<>预览规则<ArrowRight/></>}
        </button>
      </footer>
    </form>
  </Modal>
}

export function Automations(){
  const {state,notify,reload}=useSystem()
  const [data,setData]=useState<AutomationState>()
  const [editing,setEditing]=useState<AutomationRule|'new'>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [refresh,setRefresh]=useState(0)
  useEffect(()=>{
    let current=true
    request<AutomationState>('/automations').then(result=>{
      if(current){setData(result);setError('')}
    }).catch(e=>{if(current) setError(messageOf(e))})
    return ()=>{current=false}
  },[state.version,refresh])
  function sync() {setRefresh(v=>v+1);void reload()}
  async function change(rule:AutomationRule,mode:'remove'|'pause'|'resume'){
    if(mode==='remove' && !window.confirm('删除「'+rule.name+'」？已写入的内容会保留。')) return
    if(mode==='resume' && !window.confirm('恢复「'+rule.name+'」？匹配后将自动写入目标插件。')) return
    setBusy(true)
    try {
      await request('/automations/'+rule.id+'/'+mode,'POST',{revision:rule.revision},{'x-pc-confirm':mode})
      sync()
    } catch(e) {notify(messageOf(e),true);sync()}
    finally {setBusy(false)}
  }
  const ready=choices(state.plugins).sources.length>0
  return <>
    <div className="panel-head"><h2>自动化</h2>
      {ready && <button className="btn primary" onClick={()=>setEditing('new')}><Plus/>新建规则</button>}
    </div>
    {error?<p className="error" role="alert">{error} <button className="link" onClick={sync}>重试</button></p>:!data?<Skeleton/>:<>
      {!ready && <div className="uninstalled">
        <div className="grow"><h3>需要两个支持联动的插件</h3>
          <p>一个提供触发事件，另一个提供自动写入操作。请先安装、更新或启用插件。</p></div>
        <a className="btn" href="#/settings">插件管理</a>
      </div>}
      {ready && !data.rules.length && <p className="panel-note">还没有规则。选择一个插件的事件，触发另一个插件的操作。</p>}
      {data.rules.map(rule=>{
        const source=state.plugins.find(p=>p.manifest.id===rule.source)
        const target=state.plugins.find(p=>p.manifest.id===rule.target)
        const event=source?.manifest.contributes.events?.find(e=>e.id===rule.event)
        const operation=target?.manifest.contributes.commands?.find(c=>c.id===rule.command)
        const available=active(source) && active(target)
        const changed=available && (source.digest!==rule.sourceDigest || target.digest!==rule.targetDigest)
        return <div className="flow-row plugin-row" key={rule.id}>
          <div className="grow"><h3>{rule.name}</h3>
            <p>{source?.manifest.name??rule.source} · {event?.title??rule.event} → {target?.manifest.name??rule.target} · {operation?.title??rule.command}</p>
            {rule.contains && <p>包含「{rule.contains}」</p>}
            {rule.acceptAutomated && <p>接收其他规则产生的事件</p>}
            {!available?<p>关联插件不可用</p>:changed?<p>插件已更改，请编辑后重新启用</p>:null}
          </div>
          <div className="tools">
            <button className="icon-btn" aria-label={'编辑'+rule.name} title="编辑规则" disabled={busy||!ready} onClick={()=>setEditing(rule)}><Pencil/></button>
            <button className="icon-btn danger" aria-label={'删除'+rule.name} title="删除规则" disabled={busy} onClick={()=>change(rule,'remove')}><Trash2/></button>
            <Toggle label={'启用'+rule.name} checked={rule.enabled} disabled={busy || !rule.enabled && (!available || changed)}
              onChange={enable=>change(rule,enable?'resume':'pause')}/>
          </div>
        </div>
      })}
      {data.runs.length>0 && <><h3 className="group-label">运行记录</h3>
        {data.runs.map(run=><div className="flow-run" key={run.id}>
          <div className="grow">{run.name}{run.reason && <p>{run.reason}</p>}</div>
          <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString('zh-CN')}</time>
          <span data-status={run.status}>{resultLabels[run.status]}</span>
        </div>)}
      </>}
    </>}
    {editing && <RuleEditor rule={editing==='new'?undefined:editing} close={()=>setEditing(undefined)} saved={()=>{
      setEditing(undefined);sync();notify('自动化规则已启用')
    }}/>}
  </>
}
