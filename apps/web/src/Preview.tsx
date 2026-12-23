// Standalone development entry. Only the temporary plugin runner serves this page.
import { createRoot } from 'react-dom/client'
import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { Columns2, Moon, Sun, Settings2, RotateCw } from 'lucide-react'
import { defaults, GAP, STEP, layoutFor, type Options, type Snapshot, type Widget } from '@pc/protocol'
import { Fields, Modal, PluginIcon, SaveButton } from './components'
import { PluginView } from './PluginView'
import { DiagnosticsPanel } from './DiagnosticsPanel'
import { messageOf, pluginPath, request, SystemContext, type System } from './system'
import { applyPreferences, decodePreferences } from './theme'
import { bindInteractions } from './motion'
import './base.css'
import './settings.css'
import './home.css'
import './motion.css'
import './preview.css'

const presets = [240,280,320,360,480,720]
const ids = [crypto.randomUUID(),crypto.randomUUID()]

function Dimension({label,value,change}: {label:string;value:number;change:(n:number)=>void}) {
  const [text,setText]=useState(String(value))
  useEffect(()=>setText(String(value)),[value])
  const min=label==='高度'?92:96, max=label==='高度'?48*STEP-GAP:2048
  return <label className="lab-dimension">{label}
    <input aria-label={label+'滑块'} type="range" min={min} max={max} value={value} onChange={e=>change(e.target.valueAsNumber)}/>
    <input className="text-input" type="number" aria-label={label} min={min} max={max} value={text}
      onBlur={()=>setText(String(value))} onChange={e=>{
        setText(e.target.value)
        if (e.target.value && e.target.validity.valid) change(e.target.valueAsNumber)
      }}/>
  </label>
}

function Lab({initial}:{initial:Snapshot}) {
  const [state,setState]=useState(initial)
  const [preferences,setPrefs]=useState(()=>decodePreferences(null))
  const [message,setMessage]=useState('')
  const [width,setWidth]=useState(Math.min(480,Math.max(240,innerWidth-48)))
  const [height,setHeight]=useState(300)
  const [compare,setCompare]=useState(false)
  const [configure,setConfigure]=useState(false)
  const [busy,setBusy]=useState(false)
  const [config,setConfig]=useState<Record<string,Options>>({})
  const [settings,setSettings]=useState(initial.plugins[0].settings)
  const [refreshId,setRefreshId]=useState(0)
  const plugin=state.plugins[0]
  const {id,name,icon,contributes:defs}=plugin.manifest
  const views = [
    ...(defs.widgets ?? []).map(def=>({key:'widget/'+def.id,kind:'磁贴',def})),
    ...(defs.pages ?? []).map(def=>({key:'page/'+def.id,kind:'页面',def}))
  ]
  const [key,setKey]=useState(views[0]?.key)
  const [query,setQuery]=useState('')
  const selected=views.find(v=>v.key===key)
  const widget = selected && 'size' in selected.def ? selected.def as Widget : undefined
  const reload=useCallback(async()=>setState(await request<Snapshot>('/state')),[])
  const dark=preferences.theme==='dark'
  const system:System={state,preferences,reload,notify:setMessage,
    updatePreferences:values=>setPrefs(old=>({...old,...values})),
    mutate:async(path,method,data,extra)=>{await request(path,method,data,extra);await reload()}}
  useLayoutEffect(()=>applyPreferences(preferences),[preferences])
  useEffect(()=>{
    function route(){
      if (location.hash.startsWith('#/p/'+id+'/')) {
        const [page,params]=location.hash.slice(5+id.length).split('?')
        setKey('page/'+page)
        setQuery(params ?? '')
      }
      if (location.hash==='#/settings/plugin/'+id) setConfigure(true)
      history.replaceState(null,'',location.pathname)
    }
    window.addEventListener('hashchange',route)
    const timer=window.setInterval(async()=>{
      try { if ((await request<{version:string}>('/version')).version!==state.version) await reload() }
      catch (e) {setMessage(messageOf(e))}
    },1500)
    return ()=>{window.removeEventListener('hashchange',route);clearInterval(timer)}
  },[id,state.version,reload])
  useEffect(()=>{setSettings(plugin.settings)},[plugin.revision])
  async function save(){
    setBusy(true)
    try{
      await system.mutate(pluginPath(id)+'/settings','PUT',{settings,revision:plugin.revision})
      setConfigure(false)
      setMessage('')
    }catch(e){setMessage(messageOf(e))}
    finally{setBusy(false)}
  }
  return <SystemContext.Provider value={system}>
    <main className="lab">
      <header className="lab-line">
        <h1><PluginIcon name={icon} size={20}/>{name}</h1><small>临时库 · {id}</small>
        <div className="tools">
          <button className="icon-btn" aria-label="刷新数据" title="刷新数据" onClick={()=>void reload().then(()=>{setRefreshId(v=>v+1);setMessage('')}).catch(e=>setMessage(messageOf(e)))}><RotateCw/></button>
          <button className="icon-btn" aria-label="切换明暗" title="切换明暗" onClick={()=>system.updatePreferences({theme:dark?'light':'dark'})}>{dark?<Sun/>:<Moon/>}</button>
          {!!defs.settings?.length && <button className="btn" onClick={()=>setConfigure(true)}><Settings2/>插件设置</button>}
        </div>
      </header>
      {selected && <div className="lab-line">
        <select className="text-input" aria-label="视图" value={key} onChange={e=>{setKey(e.target.value);setQuery('')}}>
          {views.map(v=><option value={v.key} key={v.key}>{v.kind} · {v.def.title}</option>)}
        </select>
        <Dimension label="宽度" value={width} change={setWidth}/>
        <Dimension label="高度" value={height} change={setHeight}/>
        <button className="btn" aria-pressed={compare} onClick={()=>setCompare(!compare)}><Columns2/>并排对照</button>
      </div>}
      {message && !configure && <p className="error" role="alert">{message}</p>}
      <DiagnosticsPanel id={id}/>
      {selected ? <>
        <div className="lab-sizes" aria-label="常用宽度">
          {presets.map(n=><button key={n} aria-pressed={width===n} onClick={()=>setWidth(n)}>{n}</button>)}
          {widget?.responsive && (['compact','medium'] as const).map(mode => {
            const rows = (mode === 'compact' ? widget.responsive?.compactRows : widget.responsive?.mediumRows) ?? widget.size[1]
            return <button key={mode} onClick={() => {
              const sample = {id:ids[0], pluginId:id, type:widget.id, config:{}, x:0, y:0, w:widget.size[0], h:widget.size[1]}
              const [box] = layoutFor([sample],[plugin],mode === 'compact' ? 358 : 676).boxes
              setWidth(box.width)
              setHeight(box.height)
            }}>{mode === 'compact' ? '单列' : '双列'} · {rows} 行</button>
          })}
        </div>
        <div className="lab-stage">
          {(compare ? [width,width>320?280:720] : [width]).map((w,i)=>{
            const code=key+'/'+i
            const values=config[code] ?? defaults(widget?.config)
            const instance=widget ? {id:ids[i],pluginId:id,type:widget.id,config:values,x:0,y:0,w:widget.size[0],h:widget.size[1]} : undefined
            return <section className="lab-sample" key={code} style={{width:w}}>
              <small>{w} × {height} px</small>
              <div className="lab-frame" data-view={key} style={{height}}>
                <PluginView plugin={plugin} definition={selected.def} query={query} instance={instance} refreshId={refreshId}/>
              </div>
              {!!widget?.config?.length && <div className="lab-config"><Fields fields={widget.config} values={values}
                change={(field,value)=>setConfig(prev=>({...prev,[code]:{...values,[field]:value}}))}/></div>}
            </section>
          })}
        </div>
      </> : <div className="lab-empty">
        <h2>此插件没有页面或磁贴</h2>
        <p>在终端中连接这个临时库，查看资源、操作和后台任务。</p>
        <code>$env:PC_PORT='{location.port}'</code>
        <code>node apps/cli/main.ts describe {id}</code>
      </div>}
      {configure && <Modal title="插件设置" busy={busy} close={()=>{setConfigure(false);setSettings(plugin.settings)}}>
        <form onSubmit={e=>{e.preventDefault();void save()}}>
          <div className="modal-body"><Fields fields={defs.settings ?? []} values={settings} change={(k,v)=>setSettings({...settings,[k]:v})}/>
            {message && <p className="error" role="alert">{message}</p>}</div>
          <footer className="modal-footer"><SaveButton busy={busy}/></footer>
        </form>
      </Modal>}
    </main>
  </SystemContext.Provider>
}

bindInteractions()
const root=createRoot(document.getElementById('root')!)
request<Snapshot>('/state').then(initial=>root.render(<Lab initial={initial}/>))
  .catch(e=>root.render(<p role="alert">{messageOf(e)}</p>))
