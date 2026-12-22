import { createRoot } from 'react-dom/client'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, Settings as SettingsIcon } from 'lucide-react'
import { Events } from './Events'
import { active, type SearchTarget, type SearchHit, type Snapshot } from '@pc/protocol'
import { Palette } from './Palette'
import { boardPath } from './Boards'
import { goto, messageOf, request, SystemContext, type Preferences, type System } from './system'
import { Header, Mark, Skeleton } from './components'
import { applyPreferences, decodePreferences, PREFS_KEY } from './theme'
import { bindInteractions } from './motion'
import { PluginView } from './PluginView'
import { Home } from './Home'
import { Settings } from './Settings'
import './base.css'
import './home.css'
import './settings.css'
import './appearance.css'
import './motion.css'
import './responsive.css'
import './palette.css'
import { Navigation } from './Navigation'

function loadPreferences(): Preferences {
  try { return decodePreferences(localStorage.getItem(PREFS_KEY)) }
  catch { return decodePreferences(null) }
}

function App() {
  const [prefs, setPrefs] = useState(loadPreferences)
  const [path, setRoute] = useState(location.hash.slice(2))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<{ text: string; error: boolean }>()
  const [state, setState] = useState<Snapshot>()
  const [palette,setPalette] = useState<'all'|'commands'>()
  const [target,setTarget] = useState<{path:string; hit:SearchHit; search?:SearchTarget}>()
  const latest = useRef(0)
  const toastTimer = useRef<number>(0)
  const seen = useRef<number | undefined>(undefined)
  const notify = useCallback((text: string, error = false) => {
    setNotice({ text, error })
    clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setNotice(undefined), error ? 5200 : 2500)
  }, [])
  const reload = useCallback(async () => {
    const id = ++latest.current
    try {
      const snapshot = await request<Snapshot>('/state')
      if (id !== latest.current) return
      setState(snapshot)
      setError('')
    } catch (e) { if (id === latest.current) setError(messageOf(e)) }
  }, [])
  const mutate = useCallback<System['mutate']>(async (...args) => {
    const snapshot = await request<Snapshot>(...args)
    latest.current++
    setState(snapshot)
    setError('')
  }, [])

  useEffect(() => {
    const routeChange = () => {
      const next = location.hash.slice(2)
      setRoute(next)
      setTarget(old=>old?.path===next ? old : undefined)
      setPalette(undefined)
    }
    window.addEventListener('hashchange', routeChange)
    void reload()
    return () => window.removeEventListener('hashchange', routeChange)
  }, [reload])

  useEffect(()=>{
    function shortcut(e:KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing || e.key.toLowerCase()!=='k') return
      if (document.querySelector('dialog[open], .topbar[data-editing]')) return
      e.preventDefault()
      if (!e.repeat) setPalette(e.shiftKey?'commands':'all')
    }
    window.addEventListener('keydown',shortcut)
    return ()=>window.removeEventListener('keydown',shortcut)
  },[])

  useEffect(() => {
    if (!state) return
    const newest = state.notifications?.[0]
    if (newest && seen.current !== undefined && newest.id > seen.current) {
      const title = Array.from(newest.title)
      notify(title.length > 48 ? title.slice(0,48).join('') + '…' : newest.title)
    }
    seen.current = Math.max(seen.current ?? 0, newest?.id ?? 0)
  }, [state, notify])
  useEffect(bindInteractions, [])
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if ((event.key === PREFS_KEY || event.key === null) && event.storageArea === localStorage) setPrefs(loadPreferences())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  useLayoutEffect(() => applyPreferences(prefs), [prefs])

  useEffect(() => {
    let active = true
    const check = async () => {
      if (document.hidden) return
      try {
        const { version } = await request<{ version: string }>('/version')
        if (active && (version !== state?.version || error)) await reload()
      } catch (e) { if (active) setError(messageOf(e)) }
    }
    const timer = window.setInterval(check, 2500)
    window.addEventListener('focus', check)
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', check) }
  }, [reload, state?.version, error])

  if (!state) return <div className="shell">
    <div className="rail"><Mark/></div>
    <main>
      <Header title=""/>
      {error ? <div className="problem" role="alert"><p>{error}</p><button className="btn" onClick={reload}>重新连接</button></div>
        : <Skeleton shell/>}
    </main>
  </div>

  const all = path.startsWith('all/')
  const route = all ? path.slice(4) : path
  const [section, pluginId, pageId] = route.split('/')
  const plugin = state.plugins.find(p => p.manifest.id === pluginId)
  const page = active(plugin) ? plugin.manifest.contributes.pages?.find(p => p.id === pageId) : undefined
  const inPlugin = section === 'p' && page && plugin
  const inSettings = section === 'settings'
  const unread = state.notifications?.length ?? 0
  const current = target?.path===route ? target : undefined
  const hasEvents = current?.path==='events' || unread > 0 || state.plugins.some(p => p.manifest.contributes.jobs?.length)
  const inEvents = section === 'events' && hasEvents
  const board = (section === 'home' && state.dashboards?.find(b => b.id === pluginId)) || state.dashboard
  const onHome = !inPlugin && !inSettings && !inEvents
  const updatePreferences = (update: Partial<Preferences>) => {
    const next = { ...prefs, ...update }
    setPrefs(next)
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)) }
    catch { notify('浏览器禁止本地存储，外观设置仅在当前页面生效', true) }
  }
  const select = (hit:SearchHit) => {
    let next=hit.path ?? ''
    if (hit.kind==='host') {
      const destination = hit.ref==='edit' && !board.widgets.length
        ? state.dashboards.find(b=>b.widgets.length) ?? board : board
      next=boardPath(destination.id)
    }
    const search=hit.kind==='content' && hit.source && hit.ref ? {source:hit.source,ref:hit.ref} : undefined
    setPalette(undefined)
    setTarget({path:next,hit,search})
    if (next!==path) goto(next)
  }
  return <SystemContext.Provider value={{ openSearch:()=>setPalette('all'), state, reload, mutate, preferences: prefs, updatePreferences, notify }}>
    <div className="shell">
      <Navigation route={route} all={all} home={onHome} settings={inSettings} events={inEvents} hasEvents={hasEvents}/>
      <main>
        {inEvents ? <Events target={current?.hit}/> : inSettings ? <Settings section={pluginId} id={pageId}/> : inPlugin ? <>
          <Header title={page!.title}>{plugin!.manifest.contributes.settings?.length ? <a className="btn" href={'#/settings/plugin/' + pluginId}>
            <SettingsIcon/><span>插件设置</span></a> : null}</Header>
          <div className="scroll" key={route}><PluginView searchTarget={current?.search} plugin={plugin!} definition={page!}/></div>
        </> : <Home key={board.id} board={board} target={current?.hit}/>}
      </main>
      {palette && <Palette commandsOnly={palette==='commands'} close={()=>setPalette(undefined)} select={select}/>}
      {(error || notice) && <div className="toast" role="status">
        {error || notice?.error ? <CircleAlert/> : <CircleCheck/>}{error || notice?.text}</div>}
    </div>
  </SystemContext.Provider>
}

createRoot(document.getElementById('root')!).render(<App/>)
