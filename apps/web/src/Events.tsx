import { useEffect, useRef, useState } from 'react'
import { type SearchHit, type JobStatus, type Notification } from '@pc/protocol'
import { Header, Skeleton } from './components'
import { destination } from './desktop'
import { messageOf, pluginPath, request, useSystem } from './system'

const time = (iso: string) => new Date(iso).toLocaleString('zh-CN')

export function Events({target}:{target?:SearchHit}) {
  const { state, mutate } = useSystem()
  const [data, setData] = useState<{ jobs: JobStatus[]; events: Notification[] }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [all, setAll] = useState(false)
  const [refresh,setRefresh]=useState(0)
  const focused=useRef<SearchHit>(undefined)
  useEffect(()=>{
    if(target?.kind!=='event' || focused.current===target) return
    if(!all) return setAll(true)
    if(!data) return
    const item=document.getElementById('event-'+target.ref)
    item?.focus({preventScroll:true})
    item?.scrollIntoView({block:'center'})
    focused.current=target
  },[target,data,all])
  const name = (id: string) => state.plugins.find(p => p.manifest.id === id)?.manifest.name ?? id
  useEffect(() => {
    let current = true
    let timer: number
    async function load() {
      try {
        const [jobs, events] = await Promise.all([request<JobStatus[]>('/jobs'), request<Notification[]>('/events')])
        if (current) { setData({ jobs, events }); setError('') }
      } catch (e) { if (current) setError(messageOf(e)) }
      if (current) timer = window.setTimeout(load, state.plugins.some(p=>p.manifest.contributes.jobs?.some(j=>j.timeoutSeconds))?1000:5000)
    }
    void load()
    return () => { current = false; clearTimeout(timer) }
  }, [state.version,refresh])
  async function control(j:JobStatus) {
    const plugin=state.plugins.find(p=>p.manifest.id===j.pluginId)
    const mode=j.running?'cancel':'run'
    if (!plugin || !window.confirm(j.running?'取消本次「'+j.title+'」？下次仍按计划运行，已发送的请求无法撤回。':
      '立即运行「'+j.title+'」？'+(j.network?'任务可访问公网、本机和局域网。':''))) return
    setBusy(true)
    try {
      await request(pluginPath(j.pluginId)+'/jobs/'+j.id+'/'+mode,'POST',{runId:j.runId},{'x-pc-confirm':mode,'x-pc-digest':plugin.digest})
      setRefresh(n=>n+1)
    } catch(e) { setError(messageOf(e)) }
    finally {setBusy(false)}
  }
  async function ack(id: number) {
    setBusy(true)
    try { await mutate('/events/' + id + '/read', 'PUT') }
    catch (e) { setError(messageOf(e)) }
    finally { setBusy(false) }
  }
  const events = data?.events.filter(e => all || !e.read)
  return <>
    <Header title="通知"><button className="btn" onClick={() => setAll(!all)}>{all ? '只看未读' : '全部记录'}</button></Header>
    <div className="scroll"><div className="event-list">
      {error && <p role="alert" className="error">{error}</p>}
      {!data && !error && <Skeleton/>}
      {events?.length === 0 && <p>{all ? '暂无通知' : '没有未读通知'}</p>}
      {events?.map(event => <article key={event.id} id={'event-'+event.id} tabIndex={-1}>
        <div><strong>{event.title}</strong>{event.body && <p>{event.body}</p>}
          <small>{name(event.pluginId)} · {time(event.createdAt)}</small></div>
        {destination(state,event) && <a className="btn" href={'#/'+destination(state,event)} onClick={()=>{if (!event.read) void ack(event.id)}}>打开详情</a>}
        {event.read ? <small>已读</small> : <button className="btn" disabled={busy} onClick={() => ack(event.id)}>标为已读</button>}
      </article>)}
      {!!data?.jobs.length && <h3>后台任务</h3>}
      {data?.jobs.map(j => <article key={j.pluginId + '/' + j.id}>
        <div><strong>{j.title}</strong><small>{name(j.pluginId)} · 每 {j.intervalSeconds} 秒 · 已运行 {j.runs} 次</small></div>
        <div>{j.running ? <small>正在运行{j.progress!==undefined?' · '+j.progress+'%':''}</small> : j.cancelled?<small>本次已取消</small>:j.error ? <p className="error">{j.error}</p> : <small>{j.lastRun ? '最近运行 ' + time(j.lastRun) : '等待首次运行'}</small>}
          {j.network && j.nextRun && <small>{j.failures?'连续失败 '+j.failures+' 次 · 重试 ':'下次同步 '}{time(j.nextRun)}</small>}</div>
        {j.timeoutSeconds && <button className="btn" disabled={busy || (j.running && !j.runId)} onClick={()=>control(j)}>{j.running?'取消本次':'立即运行'}</button>}
      </article>)}
    </div></div>
  </>
}
