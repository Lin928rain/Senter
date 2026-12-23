import { useContext, useId, useRef, useLayoutEffect, type ReactNode } from 'react'
import { SystemContext } from './system'
import { Search, Blocks, StickyNote, ListChecks, ChartNoAxesCombined, Clock3, Rss, Folder, BookOpen, Terminal, Globe, Image, Music, X, Check, ChevronDown } from 'lucide-react'
import type { Field, IconName, Options } from '@pc/protocol'

const icons = { blocks: Blocks, 'sticky-note': StickyNote, check: ListChecks, chart: ChartNoAxesCombined,
  clock: Clock3, rss: Rss, folder: Folder, book: BookOpen, terminal: Terminal, globe: Globe, image: Image, music: Music }

export function PluginIcon({ name, size = 20, src }: { name: IconName; size?: number; src?:string }) {
  if (src) return <img src={src} width={size} height={size} alt="" style={{objectFit:'contain',borderRadius:4}}/>
  const Icon = icons[name] ?? Blocks
  return <Icon size={size} aria-hidden/>
}

export function Badge({ name,src }: { name: IconName;src?:string }) {
  return <span className="badge"><PluginIcon name={name} src={src} size={24}/></span>
}

export function Mark() {
  return <div className="logo" title="Senter" aria-hidden>
    <svg width="28" height="28" viewBox="0 0 28 28" fill="currentColor">
      <rect width="28" height="11" rx="2"/><rect y="15" width="12" height="13" rx="2"/>
      <rect x="16" y="15" width="12" height="13" rx="2" fill="var(--rail-accent)"/>
    </svg>
  </div>
}

export function Skeleton({ shell = false }: { shell?: boolean }) {
  return <div role="status" aria-busy="true" className={'skeleton' + (shell ? ' shell-loading' : '')}>
    <span className="sr-only">正在加载</span><i/><i/><i/>
  </div>
}

export function Header({ title, heading, children, editing }: { editing?: boolean; title: string; heading?: ReactNode; children?: ReactNode }) {
  const open = useContext(SystemContext)?.openSearch
  return <header className="topbar" data-editing={editing || undefined}>
    <div className="location"><span className="wordmark"><span>Senter</span></span><h1 title={title} aria-label={title}>{heading ?? title}</h1></div>
    <div className="tools">
      {open && !editing && <button type="button" className="search-trigger" title="全局搜索 (Ctrl / ⌘ K)"
        aria-label="全局搜索" aria-keyshortcuts="Control+k Meta+k" onClick={open}>
        <Search size={17}/><kbd>{/Mac|iPhone|iPad/.test(navigator.platform)?'⌘ K':'Ctrl K'}</kbd>
      </button>}
      {children}
    </div>
  </header>
}

export function Modal({ title, close, children, wide = false, busy = false }: {
  title: string; close: () => void; children: ReactNode; wide?: boolean; busy?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const label = useId()
  useLayoutEffect(() => {
    const node = dialog.current!
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const target = trigger?.getBoundingClientRect()
    node.showModal()
    if (target && target.width && trigger !== document.body) {
      const x = Math.max(0, Math.min(node.offsetWidth, target.left + target.width / 2 - node.offsetLeft))
      node.style.transformOrigin = x + 'px ' + (target.top < innerHeight / 2 ? 'top' : 'bottom')
    }
    return () => {
      node.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])
  return <dialog ref={dialog} className={wide ? 'dialog-wide' : ''} aria-labelledby={label}
    onCancel={e => { e.preventDefault(); if (!busy) close() }}
    onClick={e => { if (e.target === dialog.current && !busy) close() }}>
    <div className="dialog-inner" aria-busy={busy}>
      <div className="dialog-top"><h2 id={label}>{title}</h2><button aria-label="关闭" className="icon-btn" disabled={busy} onClick={close}><X/></button></div>
      {children}
    </div>
  </dialog>
}

export function Toggle({ label, checked, onChange, disabled }: {
  label: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean
}) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled}
    className="switch" onClick={() => onChange(!checked)}><span/></button>
}

export function Fields({ fields, values, change }: {
  fields: Field[]; values: Options; change: (name: string, value: string | boolean) => void
}) {
  return fields.map(field => <div className="field" key={field.id}>
    <div><strong>{field.title}</strong>{field.description && <p>{field.description}</p>}</div>
    {field.type === 'toggle' ? <Toggle label={field.title} checked={!!values[field.id]} onChange={v => change(field.id, v)}/>
      : field.type === 'choice' ? <div className="select">
        <select aria-label={field.title} value={String(values[field.id])} onChange={e => change(field.id, e.target.value)}>
          {field.choices.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select><ChevronDown size={16}/></div>
        : <input className="text-input" maxLength={512} aria-label={field.title} value={String(values[field.id])}
          onChange={e => change(field.id, e.target.value)}/>}
  </div>)
}

export function SaveButton({ busy, label = '保存', disabled = false }: { busy: boolean; label?: string; disabled?: boolean }) {
  return <button type="submit" disabled={busy || disabled} className="btn primary"><Check/><span>{busy ? '保存中…' : label}</span></button>
}
