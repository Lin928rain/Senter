import type { Frontend, ViewProps } from '@pc/plugin-sdk'
import type { History, Sample } from './types'

const css = `
.pc-mon { container:monitor / inline-size; color:var(--ink); font-variant-numeric:tabular-nums; min-width:0 }
.pc-mon.full { max-width:1120px; margin:auto; padding:var(--s5) var(--gutter) }
.pc-mon.mini { height:100%; padding:var(--s2) var(--s3); display:flex; flex-direction:column }
.pc-mon header,.pc-mon footer,.pc-mon figcaption,.pc-mon nav { display:flex; align-items:center; gap:var(--s2); flex-wrap:wrap }
.pc-mon header,.pc-mon footer,.pc-mon figcaption { justify-content:space-between }
.pc-mon header { border-bottom:1px solid var(--line); padding-bottom:var(--s3) }
.pc-mon small,.pc-mon footer,.pc-mon .axis { font-size:var(--sm); color:var(--muted); overflow-wrap:anywhere }
.pc-mon nav { gap:var(--s1) }
.pc-mon nav button { padding-inline:var(--s2); min-height:var(--control-height); font-size:var(--sm); border-radius:var(--r) }
.pc-mon nav button:hover { background:var(--background) }
.pc-mon nav button[aria-pressed=true] { background:var(--accent-bg); color:var(--accent); font-weight:600 }
.pc-mon .plots { display:grid; gap:var(--s5); margin-block:var(--s5); grid-template-columns:repeat(2,minmax(0,1fr)) }
.pc-mon figure { min-width:0; --curve:var(--accent) }
.pc-mon figure + figure { --curve:var(--ink) }
.pc-mon figcaption { font-size:var(--heading); font-weight:500 }
.pc-mon b { color:var(--curve); font-size:var(--page); font-weight:600 }
.pc-mon .plot { position:relative; margin-block:var(--s3) var(--s1); height:clamp(144px,21cqw,240px); margin-left:3em }
.pc-mon svg { width:100%; height:100%; overflow:visible }
.pc-mon .tick { position:absolute; right:calc(100% + 8px); transform:translateY(-50%); font-size:var(--xs); color:var(--muted) }
.pc-mon .axis { display:flex; justify-content:space-between; margin-left:3.25em; font-size:var(--xs) }
.pc-mon footer { border-top:1px solid var(--line); padding-top:var(--s3) }
.pc-mon.mini .plots { margin:0; gap:var(--s2); flex:1; min-height:120px; grid-template-columns:minmax(0,1fr); grid-template-rows:1fr 1fr }
.pc-mon.mini figure { display:flex; flex-direction:column }
.pc-mon.mini .plot { margin:var(--s1) 0; height:auto; flex:1; min-height:24px }
.pc-mon.mini .plot svg { position:absolute }
.pc-mon.mini figcaption { font-size:var(--body) }
.pc-mon.mini b { font-size:var(--heading) }
@container monitor (width < 42rem) {
  .pc-mon .plots { grid-template-columns:minmax(0,1fr) }
}
@container monitor (width < 12rem) {
  .pc-mon .axis { justify-content:flex-end }
  .pc-mon .axis span:first-child { display:none }
}
`
const time = (iso: string) => new Date(iso).toLocaleTimeString('zh-CN',{hour12:false})
const gib = (bytes:number) => (bytes / 1073741824).toFixed(1)
function duration(seconds:number) {
  const days = Math.floor(seconds / 86400)
  return (days ? days + ' 天 ' : '') + Math.floor(seconds % 86400 / 3600) + ' 小时 ' + Math.floor(seconds % 3600 / 60) + ' 分'
}

export default ((React) => {
  function Chart({data, metric, mini}: {data:History; metric:'cpu'|'memory'; mini:boolean}) {
    const samples = data.samples
    const latest = samples.at(-1)!
    const end = Date.parse(latest.at)
    const duration = Math.min(data.window * 1000, Math.max(10000,end - Date.parse(samples[0].at)))
    const start = end - duration
    const name = metric === 'cpu' ? '处理器' : '内存'
    const value = latest[metric]
    let last = 0
    const line = samples.map(s => {
      const at = Date.parse(s.at), v = s[metric]
      if (v == null) { last = 0; return '' }
      const command = !last || at - last > 6000 ? 'M' : 'L'
      last = at
      return command + ((at - start) / duration * 500).toFixed(2) + ' ' + (100 - v)
    }).join(' ')
    return <figure>
      <figcaption>{name}<b>{value == null ? '采样中' : value.toFixed(1) + '%'}</b></figcaption>
      {!mini && <small>{metric === 'cpu' ? data.cores + ' 个逻辑处理器' :
        '已用 ' + gib(latest.usedBytes) + ' / ' + gib(latest.totalBytes) + ' GiB'}</small>}
      <div className="plot">
        {!mini && [0,50,100].map(y => <span className="tick" key={y} style={{top:y+'%'}}>{100-y}%</span>)}
        <svg viewBox="0 0 500 100" preserveAspectRatio="none" role="img" aria-label={name+'利用率趋势，最近 '+samples.length+' 个样本'}>
          {[0,25,50,75,100].map(y => <line key={y} x1="0" x2="500" y1={y} y2={y} stroke="var(--line)" vectorEffect="non-scaling-stroke"/>)}
          <path d={line} fill="none" stroke="var(--curve)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round"/>
          {value != null && <path d={'M500 '+(100-value)+'h0'} stroke="var(--curve)" strokeWidth="5" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>}
        </svg>
      </div>
      {!mini && <div className="axis"><span>{time(new Date(start).toISOString())}</span><span>{time(latest.at)}</span></div>}
    </figure>
  }

  function Monitor({result,read,instanceId}:ViewProps) {
    const initial = result as History
    const [period,setPeriod] = React.useState('')
    const [data,setData] = React.useState(initial)
    const [error,setError] = React.useState('')
    const mini = !!instanceId
    const range = period || String(initial.window)
    React.useEffect(() => {
      let current = true, running = false
      let timer: number
      async function poll() {
        if (running || document.hidden) return
        clearTimeout(timer)
        running = true
        try {
          const next = await read('history',{window:range}) as History
          if (current) { setData(next); setError('') }
        } catch (err) { if (current) setError((err as Error).message) }
        finally {
          running = false
          if (current) timer = window.setTimeout(poll,2000)
        }
      }
      void poll()
      document.addEventListener('visibilitychange',poll)
      return () => { current=false; clearTimeout(timer); document.removeEventListener('visibilitychange',poll) }
    },[read,range])
    const latest:Sample | undefined = data.samples.at(-1)
    return <div className={'pc-mon '+(mini?'mini':'full')}>
      <style>{css}</style>
      {!mini && <header><h3>资源使用率</h3><nav aria-label="时间范围">
        {[60,300,900].map(n => <button key={n} aria-pressed={Number(range)===n} onClick={()=>setPeriod(String(n))}>{n/60} 分钟</button>)}
      </nav></header>}
      {error && <p role="alert" className="error">{error}，正在重试</p>}
      {latest ? <>
        <div className="plots"><Chart data={data} metric="cpu" mini={mini}/><Chart data={data} metric="memory" mini={mini}/></div>
        {!mini && <footer><span>{data.model} · {data.platform}</span><span>已运行 {duration(latest.uptime)}</span></footer>}
      </> : <p role="status">正在采样…</p>}
    </div>
  }
  return {pages:{overview:Monitor},widgets:{trend:Monitor}}
}) satisfies Frontend
