import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Bell, ChevronRight, FileText, House, LayoutGrid, Search, Settings2, Zap } from 'lucide-react'
import { active, API, allowedOrigins, type Action, type Data, type SearchHit, type SearchResponse } from '@pc/protocol'
import { Modal, PluginIcon } from './components'
import { messageOf, pluginPath, request, useSystem } from './system'

const labels = {board:'主页',widget:'磁贴',settings:'设置',event:'通知',content:'内容',page:'页面',command:'快捷操作',host:'快捷操作'}
const icons = {board:House,widget:LayoutGrid,settings:Settings2,event:Bell,content:FileText,page:FileText,command:Zap,host:Zap}
const risks = {write:'写入数据',destructive:'删除或覆盖数据',external:'向外部服务发送数据',system:'执行系统操作'}

function CommandForm({hit,back,close,busy,setBusy}:{
  hit:SearchHit; back:()=>void; close:()=>void; busy:boolean; setBusy:(value:boolean)=>void
}) {
  const {state,notify,reload} = useSystem()
  const plugin = state.plugins.find(p=>active(p) && p.manifest.id===hit.pluginId && p.digest===hit.digest)
  const command = plugin?.manifest.contributes.commands?.find(c=>c.id===hit.ref)
  const action = plugin?.manifest.contributes.actions?.find(a=>a.id===command?.action)
  const [error,setError]=useState('')
  const form = useRef<HTMLFormElement>(null)
  useLayoutEffect(()=>{
    form.current?.querySelector<HTMLElement>('input,textarea,select,button[type=submit]')?.focus()
  },[])
  const fields = command?.fields ?? []
  const properties = action?.inputSchema.properties as Record<string,Data> | undefined
  const required = action?.inputSchema.required
  async function execute(target:HTMLFormElement,action:Action) {
    if (busy || !hit.pluginId || !command || !hit.digest) return
    const data = new FormData(target)
    const payload:Data = {}
    for (const field of fields) {
      const type = properties![field.id].type
      const value = String(data.get(field.id) ?? '').trim()
      if (!value && type!=='boolean') {
        if (Array.isArray(required) && required.includes(field.id)) return setError('请填写'+field.title)
        continue
      }
      payload[field.id] = type==='boolean' ? data.has(field.id) : type==='string' ? value : Number(value)
    }
    const scope=action.risk==='external' && plugin?.manifest.network?'\n可访问地址\n'+allowedOrigins(plugin).join('\n'):''
    if (action.risk!=='write' && !window.confirm('「'+hit.title+'」将'+risks[action.risk]+'。确认执行？'+scope)) return
    setBusy(true)
    setError('')
    try {
      await request(pluginPath(hit.pluginId)+'/commands/'+command.id,'POST',payload,
        {'x-pc-confirm':action.risk,'x-pc-digest':hit.digest})
      close()
      notify('已执行「'+hit.title+'」')
      await reload()
    } catch (e) { setError(messageOf(e)) }
    finally {setBusy(false)}
  }
  return <form ref={form} className="quick-form" onSubmit={e=>{e.preventDefault();if(action) void execute(e.currentTarget,action)}}>
    <div className="modal-body">
      {!action ? <p className="error" role="alert">插件已变更，请返回后重新选择。</p> : <>
        <p className="panel-note">{hit.detail} · {risks[action.risk]}</p>
        {action.risk!=='write' && <p className="warning">{action.description}</p>}
        {fields.map(field=>{
          const spec = properties![field.id]
          const common = {name:field.id,disabled:busy,required:Array.isArray(required) && required.includes(field.id),
            className:'text-input', 'aria-label':field.title}
          const maxLength = typeof spec.maxLength==='number' ? spec.maxLength : undefined
          return <label key={field.id} className={'quick-field'+(spec.type==='boolean'?' boolean':'')}>
            <span>{field.title}{!common.required && spec.type!=='boolean' && <small>可选</small>}</span>
            {spec.type==='boolean' ? <input name={field.id} disabled={busy} type="checkbox"/> :
              Array.isArray(spec.enum) ? <select {...common}><option value="">请选择</option>
                {spec.enum.map(v=><option key={String(v)} value={String(v)}>{String(v)}</option>)}</select> :
              field.multiline ? <textarea {...common} maxLength={maxLength} rows={4}/> :
              spec.type==='string' ? <input {...common} maxLength={maxLength}/> :
              <input {...common} type="number" step={spec.type==='integer'?1:'any'}
                min={typeof spec.minimum==='number'?spec.minimum:undefined} max={typeof spec.maximum==='number'?spec.maximum:undefined}/>}
          </label>
        })}
        {error && <p className="error" role="alert">{error}</p>}
      </>}
    </div>
    <footer className="modal-footer">
      <button type="button" className="btn" disabled={busy} onClick={back}><ArrowLeft/>返回</button>
      {action && <button type="submit" className={'btn '+(action.risk==='write'?'primary':'destructive')} disabled={busy}>
        {busy?'执行中…':action.risk==='write'?'确认执行':'检查并确认'}<ArrowRight/></button>}
    </footer>
  </form>
}

export function Palette({close,select,commandsOnly}:{
  close:()=>void; select:(hit:SearchHit)=>void; commandsOnly:boolean
}) {
  const {state} = useSystem()
  const [text,setText] = useState(commandsOnly ? '>' : '')
  const [response,setResponse] = useState<SearchResponse>()
  const [error,setError] = useState('')
  const [composing,setComposing] = useState(false)
  const [index,setIndex] = useState(0)
  const [selected,setSelected] = useState<SearchHit>()
  const [busy,setBusy] = useState(false)
  const input=useRef<HTMLInputElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const panel=useRef<HTMLDivElement>(null)
  // Mobile keyboards may shrink only the visual viewport, leaving dvh unchanged.
  useLayoutEffect(()=>{
    const viewport=window.visualViewport
    const dialog=panel.current?.closest('dialog')
    if (!viewport || !dialog) return
    function align() {
      const keyboard=viewport!.scale===1 && viewport!.height < window.innerHeight-100
      dialog!.style.maxHeight=keyboard ? Math.max(100,viewport!.height-16)+'px' : ''
      dialog!.style.top=keyboard ? viewport!.offsetTop+8+'px' : ''
      dialog!.style.marginBlock=keyboard ? '0' : ''
      dialog!.style.setProperty('--search-height',keyboard ? Math.max(98,viewport!.height-18)+'px' : 'calc(100dvh - 36px)')
    }
    align()
    viewport.addEventListener('resize',align)
    viewport.addEventListener('scroll',align)
    return ()=>{
      viewport.removeEventListener('resize',align)
      viewport.removeEventListener('scroll',align)
    }
  },[])
  const commands=text.startsWith('>')
  const query=(commands ? text.slice(1) : text).trim()
  useLayoutEffect(()=>{
    if (selected || composing) return
    const controller = new AbortController()
    setError('')
    setResponse(undefined)
    setIndex(0)
    const timer = window.setTimeout(async()=>{
      try {
        const reply=await fetch(API+'/search',{method:'POST',headers:{'content-type':'application/json','x-pc-client':'1'},
          body:JSON.stringify({query,scope:commands?'commands':'all',limit:50}),
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6000)])})
        const value=await reply.json()
        if (!reply.ok) throw new Error(value.error?.message || '搜索失败')
        if (!controller.signal.aborted) setResponse(value)
      } catch(e) {if (!controller.signal.aborted) setError(messageOf(e))}
    },query ? 160 : 0)
    return ()=>{controller.abort();clearTimeout(timer)}
  },[query,commands,state.version,selected,composing])
  useLayoutEffect(()=>{ if(!selected) input.current?.focus() },[selected])
  useLayoutEffect(()=>{
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})
  },[index,response])
  function choose(hit:SearchHit) {
    if (hit.kind==='command') setSelected(hit)
    else select(hit)
  }
  const results=response?.results ?? []
  const back=()=>setSelected(undefined)
  return <Modal title={selected?.title ?? '全局搜索'} wide close={close} busy={busy}>
    {selected ? <CommandForm hit={selected} busy={busy} setBusy={setBusy} close={close} back={back}/> :
    <div className="palette" ref={panel}>
      <div className="palette-input">
        <Search size={20}/>
        <input ref={input} type="text" role="combobox" aria-autocomplete="list" aria-label="搜索工作台"
          aria-expanded="true" aria-controls="pc-results" aria-activedescendant={results[index]?'hit-'+index:undefined}
          autoComplete="off" placeholder="搜索内容、磁贴和页面" maxLength={commands?161:160}
          onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)}
          value={text} onChange={e=>setText(e.target.value)} onKeyDown={e=>{
            if(composing || e.nativeEvent.isComposing || !results.length) return
            if(e.key==='ArrowDown'||e.key==='ArrowUp'){
              e.preventDefault()
              setIndex(i=>(i+(e.key==='ArrowDown'?1:-1)+results.length)%results.length)
            } else if(e.key==='Enter' && results[index]) {e.preventDefault();choose(results[index])}
          }}/>
        <button type="button" className="btn" aria-pressed={commands} title="输入 > 只看快捷操作"
          onClick={()=>{setText(commands?text.slice(1):'>'+text);input.current?.focus()}}><Zap/>操作</button>
      </div>
      <div className="scroll palette-scroll">
        <div id="pc-results" ref={list} role="listbox" aria-label="搜索结果" aria-busy={!response && !error}>
          {results.map((hit,i)=>{
            const Icon=icons[hit.kind]
            const plugin=state.plugins.find(p=>p.manifest.id===hit.pluginId)
            const detail=[hit.kind==='content' && plugin?.manifest.name,hit.detail!==hit.title && hit.detail].filter(Boolean).join(' · ')
            return <div id={'hit-'+i} role="option" key={i} aria-selected={index===i} className="palette-hit"
              onMouseDown={e=>e.preventDefault()} onMouseMove={e=>{if(e.movementX || e.movementY) setIndex(i)}} onClick={()=>choose(hit)}>
              {plugin && hit.kind!=='command' ? <PluginIcon name={plugin.manifest.icon} size={16}/> : <Icon size={16}/>}
              <div><span>{hit.title}</span>{detail && <small>{detail}</small>}</div>
              <small>{labels[hit.kind]}</small><ChevronRight size={16}/>
            </div>
          })}
        </div>
        <div role="status" className="palette-status">
          {error || (!response ? '正在搜索…' : !results.length ? '没有匹配的结果' : response.more ? '还有更多结果，请缩小搜索范围' : '')}
          {response?.issues.map(issue=><p key={issue.pluginId+issue.source}>{issue.pluginId} · {issue.message}</p>)}
        </div>
      </div>
      <div className="palette-help"><span>↑ ↓ 选择</span><span>Enter 打开</span><span>Esc 关闭</span></div>
    </div>}
  </Modal>
}
