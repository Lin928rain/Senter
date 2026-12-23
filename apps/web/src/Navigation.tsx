import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Bell, Grid2X2, House, Pin, PinOff, Search, Settings } from 'lucide-react'
import { active, type IconName } from '@pc/protocol'
import { Mark, Modal, PluginIcon } from './components'
import { assetUrl, pagePath, useSystem } from './system'

type Entry = { path: string; title: string; icon: IconName; plugin: string; id: string;src?:string }
function read(key: string): string[] | null {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? 'null')
    return Array.isArray(data) && data.every(s => typeof s === 'string') ? data : null
  } catch { return null }
}
function remember(key: string, paths: string[]) {
  try { localStorage.setItem(key, JSON.stringify(paths)) } catch { /* private browser */ }
}
const pinsKey = 'pc.pinned'
const recentKey = 'pc.recent'

export function Navigation({ route:fullRoute, all, home, settings, events, hasEvents }: {
  route: string; all: boolean; home: boolean; settings: boolean; events: boolean; hasEvents: boolean
}) {
  const { state } = useSystem()
  const route=fullRoute.split('?')[0]
  const entries: Entry[] = state.plugins.filter(active).flatMap(({manifest:m,digest}) =>
    m.contributes.pages?.filter(p => p.navigation).map(p => ({
      src:m.iconAsset?assetUrl(m.id,digest,m.iconAsset):undefined,
      path:pagePath(m.id,p.id), title:p.title, icon:m.icon, plugin:m.name, id:m.id
    })) ?? [])
  const unread = state.notifications?.length ?? 0
  const badge = unread > 0 && <b className="unread">{unread > 99 ? '99+' : unread}</b>
  const [pinned, setPinned] = useState(() => read(pinsKey))
  const [recent, setRecent] = useState(() => read(recentKey) ?? [])
  const [query, setQuery] = useState('')
  const [replace, setReplace] = useState<Entry>()
  const rail = useRef<HTMLElement>(null)
  const [capacity, setCapacity] = useState(-1)
  useLayoutEffect(() => {
    const nav = rail.current!
    const measure = () => {
      const unit = Math.max(68,parseFloat(getComputedStyle(nav.querySelector('a')!).fontSize)*5.2)
      setCapacity(getComputedStyle(nav).flexDirection === 'row' ? Math.max(0,Math.min(2,Math.floor(nav.clientWidth/unit)-3)) : -1)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(nav)
    measure()
    return () => observer.disconnect()
  }, [])
  const present = entries.some(e => e.path === route)
  useEffect(() => {
    if (!present) return
    const paths = [route, ...(read(recentKey) ?? []).filter(s => s !== route)].slice(0,4)
    remember(recentKey,paths)
    setRecent(paths)
  }, [route,present])
  useEffect(() => { setQuery(''); setReplace(undefined) }, [all])
  const resolve = (paths: string[]) => paths.flatMap(path => entries.filter(e => e.path === path))
  const fixed = pinned ? resolve(pinned) : entries.slice(0,2)
  const shortcuts = fixed.slice(0,Math.max(0,capacity))
  const others = entries.filter(e => !fixed.includes(e))
  const match = (e:Entry) => (e.plugin+' '+e.title).toLowerCase().includes(query.trim().toLowerCase())
  const recentPages = resolve(recent).filter(e => !fixed.includes(e))
  const groups = new Map<string, Entry[]>()
  for (const e of entries.filter(e => query ? match(e) : !fixed.includes(e))) {
    if (!groups.has(e.id)) groups.set(e.id,[])
    groups.get(e.id)!.push(e)
  }
  function commit(next: Entry[]) {
    const paths = next.map(e => e.path)
    setPinned(paths)
    remember(pinsKey,paths)
    setReplace(undefined)
  }
  function pin(entry: Entry) {
    if (fixed.includes(entry)) commit(fixed.filter(e => e !== entry))
    else if (fixed.length < 2) commit([...fixed,entry])
    else setReplace(entry)
  }
  const link = (e: Entry) => <a key={e.path} href={'#/'+e.path} title={e.title} aria-current={e.path === route ? 'page' : undefined}>
    <PluginIcon name={e.icon} src={e.src}/><span>{e.title}</span></a>
  const go = (path: string) => location.replace('#/' + path)
  function row(e: Entry, toggle = true) {
    const chosen = fixed.includes(e)
    const label = (chosen ? '取消固定 ' : '固定 ') + e.title
    return <div className="nav-row" key={e.path}>
      <a href={'#/'+e.path} onClick={event => { event.preventDefault(); go(e.path) }} aria-current={e.path === route ? 'page' : undefined}>
        <PluginIcon name={e.icon} src={e.src} size={17}/><span>{e.title}</span></a>
      {toggle && <button className="icon-btn" aria-pressed={chosen} aria-label={label} title={label} onClick={() => pin(e)}>
        {chosen ? <PinOff/> : <Pin/>}</button>}
    </div>
  }
  return <>
    <nav ref={rail} className="rail" aria-label="主导航">
      <Mark/>
      <a href="#/" aria-current={home ? 'page' : undefined}><House/><span>首页</span></a>
      <div className="plugin-nav">{[...fixed,...others].map(link)}</div>
      <div className="shortcuts">{shortcuts.map(link)}</div>
      {(entries.length > 0 || hasEvents) && <a className="directory-link" href={'#/all/'+fullRoute} aria-haspopup="dialog" aria-label="全部"
        aria-current={all || (capacity >= 0 && !home && !settings && !shortcuts.some(e => e.path === route)) ? 'page' : undefined}>
        <Grid2X2/><span>全部</span>{badge}</a>}
      {hasEvents && <a className="event-link" href="#/events" aria-current={events ? 'page' : undefined} aria-label="通知" title={unread + ' 条未读通知'}>
        <Bell/><span>通知</span>{badge}</a>}
      <a href="#/settings" aria-current={settings ? 'page' : undefined}><Settings/><span>设置</span></a>
    </nav>
    {all && <Modal title="全部" close={() => go(fullRoute)}>
      <div className="directory">
        <label className="directory-search"><Search size={17}/><input type="search" placeholder="搜索插件或页面" aria-label="搜索插件或页面"
          value={query} onChange={e => { setQuery(e.target.value); setReplace(undefined) }}/></label>
        {replace && <div className="replace-pin">
          <p>将「{replace.title}」固定到哪个位置？</p>
          {fixed.map(e => <button className="btn" key={e.path} onClick={() => commit(fixed.map(a => a === e ? replace : a))}>替换 {e.title}</button>)}
          <button className="link" onClick={() => setReplace(undefined)}>取消</button>
        </div>}
        <div className="scroll directory-list">
          {hasEvents && <div className="nav-row"><a href="#/events" onClick={e => {e.preventDefault();go('events')}}><Bell size={17}/>通知{unread > 0 && <small>{unread} 条未读</small>}</a></div>}
          {!query && !!fixed.length && <section><h3>已固定</h3>{fixed.map(e => row(e))}</section>}
          {!query && !!recentPages.length && <section><h3>最近使用</h3>{recentPages.map(e => row(e,false))}</section>}
          {Array.from(groups, ([id,pages]) => <section key={id}><h3>{pages[0].plugin}</h3>{pages.map(e => row(e))}</section>)}
          {!groups.size && query && <p>没有匹配的页面</p>}
        </div>
      </div>
    </Modal>}
  </>
}
