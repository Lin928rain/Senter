import type { Frontend, ViewProps } from '@pc/plugin-sdk'

const css = `
.pc-reading { container: reading / inline-size; width:100%; max-width:60rem; margin-inline:auto; padding:var(--s3); color:var(--ink) }
.pc-reading h2 { font-size:var(--heading); margin-bottom:var(--s3) }
.pc-reading form { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:var(--s2); align-items:center }
.pc-reading input { min-width:0; width:100% }
.pc-reading .book { grid-column:1/-1 }
.pc-reading label { display:flex; align-items:center; gap:var(--s1); white-space:nowrap; min-width:0; color:var(--muted) }
.pc-reading label input { max-width:6rem }
.pc-reading ol { list-style:none; padding:0; margin:var(--s3) 0 0 }
.pc-reading li { display:grid; gap:var(--s1) var(--s3); align-items:center; padding-block:var(--s2); border-top:1px solid var(--line) }
.pc-reading strong { overflow-wrap:anywhere }
.pc-reading small, .pc-reading p { color:var(--muted); font-size:var(--sm) }
.pc-reading p { margin-top:var(--s3) }
.pc-reading [role=alert] { color:var(--danger) }
.pc-reading .track { height:5px; border-radius:var(--r); background:var(--inset); overflow:hidden }
.pc-reading .track i { display:block; background:var(--accent); height:100% }
@container reading (width >= 336px) {
  .pc-reading form { grid-template-columns:minmax(0,1fr) 7rem auto }
  .pc-reading .book { grid-column:auto }
  .pc-reading li { grid-template-columns:minmax(0,1fr) auto }
  .pc-reading .track { grid-column:1/-1 }
}
@container reading (width >= 496px) {
  .pc-reading li { grid-template-columns:minmax(0,1fr) auto 34% }
  .pc-reading .track { grid-column:auto }
}
@container reading (width < 176px) {
  .pc-reading form { grid-template-columns:minmax(0,1fr) }
}
`

export default ((React) => {
  function Reading({result,call,settings,instanceId}:ViewProps) {
    const list = result as {title:string;minutes:number}[]
    const longest = Math.max(1,...list.map(row=>row.minutes))
    const [title,setTitle] = React.useState('')
    const [minutes,setMinutes] = React.useState('25')
    const [error,setError] = React.useState('')
    const [busy,setBusy] = React.useState(false)
    async function log() {
      if (busy || !title.trim()) return
      setBusy(true)
      setError('')
      try {
        await call('log',{title:title.trim(),minutes:Number(minutes)})
        setTitle('')
      } catch (e) { setError(e instanceof Error ? e.message : '记录失败') }
      finally { setBusy(false) }
    }
    return <section className="pc-reading">
      <style>{css}</style>
      {!instanceId && <h2>最近阅读</h2>}
      <form onSubmit={e=>{e.preventDefault();void log()}}>
        <input className="text-input book" aria-label="书名" placeholder="书名" maxLength={100}
          required disabled={busy} value={title} onChange={e=>setTitle(e.target.value)}/>
        <label><input className="text-input" type="number" required min="1" max="1440" disabled={busy}
          value={minutes} onChange={e=>setMinutes(e.target.value)}/>分钟</label>
        <button className="btn primary" disabled={busy || !title.trim()}>{busy?'记录中':'记录'}</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {!list.length && <p>还没有阅读记录</p>}
      <ol>{list.map(({title,minutes},i)=><li key={i}>
        <strong>{title}</strong><small>{minutes} 分钟</small>
        {settings.chart && <div className="track" aria-hidden><i style={{width:100*minutes/longest+'%'}}/></div>}
      </li>)}</ol>
    </section>
  }
  return {pages:{library:Reading},widgets:{summary:Reading}}
}) satisfies Frontend
