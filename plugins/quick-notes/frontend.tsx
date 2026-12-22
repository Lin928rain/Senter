import type { Frontend, ViewProps } from '@pc/plugin-sdk'

type Note = { id: string; body: string; pinned: boolean; createdAt: string; color: string }

const css = `
.qn { min-width:0; color:var(--ink); font-size:var(--body); container:notes / inline-size }
.qn [data-paper=butter] { --edge:light-dark(#d8a236,#d6ad5a); --paper:light-dark(#fffbef,#302c21) }
.qn [data-paper=mint] { --edge:light-dark(#40a586,#6dbfa5); --paper:light-dark(#f1fbf6,#1d302c) }
.qn [data-paper=lilac] { --edge:light-dark(#8794a2,#9aa7b6); --paper:light-dark(#f4f6f8,#272e36) }
.qn [data-paper=sky] { --edge:light-dark(#549cee,#81b8f7); --paper:light-dark(#f1f7ff,#202e3c) }
.qn form { --pad:var(--s3); display:flex; flex-direction:column; gap:var(--s2); padding:var(--pad); padding-inline-start:calc(var(--pad) - 3px); background:var(--paper);
  border-inline-start:3px solid var(--edge); height:100%; transition:background-color var(--motion-hover) var(--out) }
.qn textarea { color:inherit; background:transparent; resize:none; flex:1; min-height:48px; width:100%;
  font:inherit; line-height:1.7; border:none; padding:0; outline:none }
.qn form:focus-within { outline:2px solid var(--accent); outline-offset:-2px }
.qn textarea:focus-visible { outline:none }
.qn footer { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap;
  gap:var(--s2); color:var(--muted); font-size:var(--xs); line-height:1.5 }
.qn footer span { overflow-wrap:anywhere }
.qn footer button[type=submit] { margin-left:auto }
.qn article { padding:var(--s2) 0; display:flex; align-items:baseline;
  justify-content:space-between; gap:var(--s4); border-top:1px solid var(--line) }
.qn article .qn-meta { display:flex; gap:var(--s2); align-items:center; min-width:0 }
.qn article .qn-meta::before { content:""; width:8px; height:8px; background:var(--edge); border-radius:2px; flex:none }
.qn article p { white-space:pre-wrap; overflow-wrap:anywhere; margin:0; min-width:0 }
.qn article footer { flex:none; justify-content:flex-start; gap:var(--s2) }
.qn article footer div { display:flex; margin-left:auto; gap:var(--s1) }
.qn article button[aria-pressed=true] { color:var(--accent) }
.qn .qn-empty { text-align:center; padding:var(--s5) var(--s2); color:var(--muted) }
.qn .qn-empty button { display:block; margin:var(--s2) auto 0 }
.qn.qn-widget { height:100%; overflow:auto }
.qn.qn-widget .qn-list { padding-inline:var(--s3) }
.qn.qn-widget article:first-child { border-top:none }
.qn.qn-widget .error { padding:var(--s2) var(--s3) }
.qn.qn-page { max-width:calc(960px + 2 * var(--gutter)); margin-inline:auto; padding:var(--s5) var(--gutter) }
.qn.qn-page form { min-height:136px; border-radius:var(--r) }
.qn.qn-page h2 { display:flex; gap:var(--s2); align-items:baseline; font-size:var(--heading); letter-spacing:0 }
.qn.qn-page h2 span { font-size:var(--sm); font-weight:400; color:var(--muted) }
.qn .qn-tools { display:flex; justify-content:space-between; align-items:center; gap:var(--s3); margin:var(--s5) 0 var(--s2) }
.qn .qn-tools input { width:min(240px,50%) }
@container notes (width < 32rem) {
  .qn article { display:block; padding-bottom:var(--s1) }
  .qn article footer { gap:var(--s1) }
  .qn article .qn-meta { flex:1 1 6rem }
  .qn time { word-break:keep-all }
}
@container notes (width < 18.75rem) {
  .qn .qn-shortcut { display:none }
}
@container notes (width < 16rem) {
  .qn .qn-tools { flex-wrap:wrap }
  .qn .qn-tools input { width:100% }
}
@media(pointer:coarse) { .qn .qn-shortcut { display:none } }
`

export default ((React) => {
  function Composer({ call, settings }: ViewProps) {
    const [body, setBody] = React.useState('')
    const [busy, setBusy] = React.useState(false)
    const [message, setMessage] = React.useState('')
    async function submit() {
      if (!body.trim() || busy) return
      setBusy(true)
      try {
        await call('create', { body })
        setBody('')
        setMessage('已保存')
      } catch (error) { setMessage((error as Error).message) }
      finally { setBusy(false) }
    }
    return <form data-paper={settings.paper} onSubmit={e => { e.preventDefault(); void submit() }}>
      <textarea value={body} maxLength={2000} placeholder="写点什么…" aria-label="便笺内容" disabled={busy}
        onChange={e => { setBody(e.target.value); setMessage('') }}
        onKeyDown={e => {
          if (!e.nativeEvent.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            void submit()
          }
        }}/>
      <footer>
        <span role="status">{message || <span className="qn-shortcut">Ctrl + Enter 保存</span>}</span>
        <button className="btn primary" type="submit" disabled={!body.trim() || busy}><span>{busy ? '保存中' : '保存便笺'}</span></button>
      </footer>
    </form>
  }

  function Notes(props: ViewProps) {
    const [query, setQuery] = React.useState('')
    const [error, setError] = React.useState('')
    const [busy, setBusy] = React.useState(false)
    const list = (props.result as Note[]).filter(note => note.body.toLowerCase().includes(query.trim().toLowerCase()))
    const page = !props.instanceId
    const selected = React.useRef<HTMLElement>(null)
    React.useEffect(()=>{
      if (!props.searchTarget) return
      setQuery('')
      const frame = requestAnimationFrame(()=>{
        selected.current?.focus({preventScroll:true})
        selected.current?.scrollIntoView({block:'center'})
      })
      return ()=>cancelAnimationFrame(frame)
    },[props.searchTarget])
    async function change(note: Note, remove: boolean) {
      if (busy) return
      setBusy(true)
      setError('')
      try {
        if (remove) await props.call('remove', { id: note.id })
        else await props.call('pin', { id: note.id, pinned: !note.pinned })
      } catch (err) { setError((err as Error).message) }
      finally { setBusy(false) }
    }
    return <div className={page ? 'qn qn-page' : 'qn qn-widget'}>
      <style>{css}</style>
      {page && <>
        <Composer {...props}/>
        <div className="qn-tools">
          <h2>我的便笺 <span>{list.length}</span></h2>
          <input className="text-input" type="search" placeholder="搜索便笺" aria-label="搜索便笺" value={query} onChange={e => setQuery(e.target.value)}/>
        </div>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      {list.length === 0 && <div className="qn-empty">
        {query.trim() ? '没有符合条件的便笺' : props.config.scope === 'pinned' ? '暂无置顶便笺' : '还没有便笺'}
        {!page && <button className="link" onClick={() => props.openPage('notes')}>打开随手记</button>}
      </div>}
      <div className="qn-list">
        {list.map(note => <article key={note.id} data-paper={note.color} tabIndex={-1}
          ref={note.id===props.searchTarget?.ref ? selected : undefined}
          style={note.id===props.searchTarget?.ref ? {background:'var(--accent-bg)'} : undefined}>
          <p>{note.body}</p>
          <footer>
            <span className="qn-meta">
              {props.settings.timestamps && <time dateTime={note.createdAt}>{new Date(note.createdAt).toLocaleString('zh-CN', { dateStyle:'medium',timeStyle:'short' })}</time>}
            </span>
            <div>
              <button className="icon-btn" aria-label={note.pinned ? '取消置顶' : '置顶'} aria-pressed={note.pinned} title={note.pinned ? '取消置顶' : '置顶'} disabled={busy} onClick={() => change(note, false)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill={note.pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"><path d="m14 3 7 7-3 1-4 5-1 4-9-9 4-1 5-4zM9 15l-6 6"/></svg>
              </button>
              <button className="icon-btn danger" aria-label="删除便笺" title="删除便笺" disabled={busy} onClick={() => change(note, true)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg>
              </button>
            </div>
          </footer>
        </article>)}
      </div>
    </div>
  }

  function Capture(props: ViewProps) {
    return <div className="qn qn-widget"><style>{css}</style><Composer {...props}/></div>
  }
  return { pages: { notes: Notes }, widgets: { list: Notes, capture: Capture } }
}) satisfies Frontend
