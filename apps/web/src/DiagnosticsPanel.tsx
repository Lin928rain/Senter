import { useState } from 'react'
import type { Diagnostics } from '@pc/protocol'
import { messageOf, pluginPath, request } from './system'

export function DiagnosticsPanel({id}:{id:string}) {
  const [metrics,setMetrics]=useState<Diagnostics>()
  const [error,setError]=useState('')
  const [failed,setFailed]=useState(false)
  async function inspect() {
    try {
      setMetrics(await request<Diagnostics>(pluginPath(id)+'/diagnostics'))
      setError('')
    } catch(e) {setError(messageOf(e))}
  }
  return <details onToggle={e=>{if (e.currentTarget.open) void inspect()}}>
    <summary>运行诊断</summary>
    {error && <p className="error" role="alert">{error}</p>}
    {metrics && <>
      <div className="field"><div>{metrics.calls} 次调用 · {metrics.failures} 次失败<small>平均耗时 {metrics.meanMs} ms</small></div>
        <button type="button" className="btn" onClick={inspect}>刷新记录</button></div>
      {metrics.dependencies.map(d=><p className="panel-note" key={d.id}>{d.id} · {d.plugin} / {d.service} · {({ready:'可用',missing:'未安装',inactive:'未启用',unlinked:'未授权'})[d.status]}</p>)}
      <label className="panel-note"><input type="checkbox" checked={failed} onChange={e=>setFailed(e.target.checked)}/> 只看失败记录</label>
      <div style={{maxHeight:260,overflow:'auto'}}>
        {metrics.recent.filter(l=>!failed || l.code!=='OK').map((l,i)=><p className="panel-note" key={i}>
          {new Date(l.time).toLocaleTimeString()} · {l.kind}/{l.key} · {l.ms} ms · {l.code}</p>)}
      </div>
    </>}
  </details>
}
