import type { Frontend, ViewProps, Data } from '@pc/plugin-sdk'
import type { Task, List } from './types'
import { css } from './style'

const priorities = {high:'高优先级',normal:'普通',low:'低优先级'}
const dates = {any:'不限日期',today:'今天',overdue:'已逾期',next7:'未来七天',none:'无截止时间'}
const states = {open:'待完成',done:'已完成',all:'全部'}
const order = {due:'截止时间',priority:'优先级',newest:'最新创建'}
function local(iso?:string|null) {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,16)
}
function display(iso:string) {
  return new Date(iso).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
}

export default ((React) => {
  function options(entries:Record<string,string>) {
    return Object.entries(entries).map(([key,title]) => <option key={key} value={key}>{title}</option>)
  }
  function Editor({item,projects,initialProject,close,call,settings}: {
    item: Task|null; projects:string[]; initialProject:string; close:()=>void
    call:ViewProps['call']; settings: ViewProps['settings']
  }) {
    const ref = React.useRef<HTMLDialogElement>(null)
    const list = React.useId()
    const [busy,setBusy] = React.useState(false)
    const [error,setError] = React.useState('')
    React.useLayoutEffect(()=>{
      const el = ref.current!
      el.showModal()
      el.querySelector('input')?.focus()
      return () => el.close()
    },[])
    async function submit(remove=false) {
      if (busy) return
      setBusy(true)
      setError('')
      try {
        const form = new FormData(ref.current!.querySelector('form')!)
        const input:Data = item ? {id:item.id,revision:item.revision} : {}
        if (!remove) {
          for (const key of ['title','project','priority','notes']) input[key]=String(form.get(key))
          for (const key of ['dueAt','remindAt'] as const) {
            const value = String(form.get(key))
            if (!item || value !== local(item[key])) input[key]=value ? new Date(value).toISOString() : null
          }
        }
        await call(remove ? 'remove' : item ? 'update' : 'create',input)
        close()
      } catch (err) { setError((err as Error).message); setBusy(false) }
    }
    const label = item ? '编辑待办' : '新建待办'
    return <dialog ref={ref} className="pc-edit dialog-wide" aria-label={label}
      onCancel={e=>{ e.preventDefault(); if(!busy) close() }}>
      <h2>{label}</h2>
      <form onSubmit={e=>{e.preventDefault(); void submit()}}>
        <label className="wide">任务名称<input name="title" required pattern=".*\S.*" maxLength={160} defaultValue={item?.title}/></label>
        <label>所属项目<input name="project" list={list} defaultValue={item?.project ?? initialProject} maxLength={48}/></label>
        <datalist id={list}>{projects.map(p=><option value={p} key={p}/>)}</datalist>
        <label>优先级<select name="priority" defaultValue={item?.priority ?? 'normal'}>{options(priorities)}</select></label>
        <label>截止时间<input type="datetime-local" name="dueAt" defaultValue={local(item?.dueAt)}/></label>
        <label>提醒时间<input type="datetime-local" name="remindAt" defaultValue={local(item?.remindAt)}/></label>
        {!settings.reminders && <small className="wide">站内提醒已在插件设置中关闭。</small>}
        <label className="wide">备注<textarea name="notes" rows={3} maxLength={2000} defaultValue={item?.notes}/></label>
        {error && <p className="error" role="alert">{error}</p>}
        <footer>{item && <button type="button" className="link delete" disabled={busy} onClick={()=>submit(true)}>删除待办</button>}
          <button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
          <button className="btn primary" disabled={busy}>{busy?'保存中…':'保存待办'}</button></footer>
      </form>
    </dialog>
  }
  function Tasks(props:ViewProps) {
    const {read,call,config,instanceId,result,settings} = props
    const mini = !!instanceId
    const [filter,setFilter] = React.useState({query:'',status:'open',project:'',priority:'',due:'any',sort:''})
    const [offset,setOffset] = React.useState(0)
    const [editor,setEditor] = React.useState<Task|null>()
    const [data,setData] = React.useState(result as List)
    const [error,setError] = React.useState('')
    const [busy,setBusy] = React.useState(false)
    React.useEffect(()=>{
      const ref = props.searchTarget?.ref ?? props.params.ref
      if (!ref || mini) return
      let current = true
      void read('detail',{id:ref}).then(value=>{ if (current) setEditor(value as Task) })
        .catch(err=>{ if (current) setError((err as Error).message) })
      return ()=>{ current=false }
    },[props.searchTarget,props.params.ref,read,mini])
    const [tick,retry] = React.useReducer(n=>n+1,0)
    const query = JSON.stringify({...(mini ? config : Object.fromEntries(Object.entries(filter).filter(([,v])=>v))),offset})
    function change(key:keyof typeof filter,value:string) {
      setOffset(0)
      setFilter(prev=>({...prev,[key]:value}))
    }
    React.useEffect(()=>{
      let current = true
      let timer:number
      async function load() {
        try {
          const next = await read('tasks',JSON.parse(query)) as List
          if (!current) return
          if (!next.items.length && offset) setOffset(0)
          setData(next)
          setError('')
        } catch(err) { if(current) setError((err as Error).message) }
        if(current) timer=window.setTimeout(load,30000)
      }
      timer=window.setTimeout(load,120)
      return ()=>{ current=false; clearTimeout(timer) }
    },[read,result,query,offset,tick])
    async function toggle(t:Task) {
      if (busy) return
      setBusy(true)
      const replace = (task:Task) => setData(current=>({...current,items:current.items.map(it=>it.id===task.id ? task : it)}))
      replace({...t,completedAt:t.completedAt ? null : new Date().toISOString()})
      try { replace(await call('complete',{id:t.id,revision:t.revision,done:!t.completedAt}) as Task) }
      catch(err) { replace(t); setError((err as Error).message) }
      finally { setBusy(false) }
    }
    const add = <button className={mini?'link':'btn primary'} onClick={()=>setEditor(null)}>新建待办</button>
    return <div className={'pc-todo '+(mini?'mini':'full')}>
      <style>{css}</style>
      {!mini && <>
        <header><nav aria-label="完成状态">{Object.entries(states).map(([key,title])=>
          <button aria-pressed={filter.status===key} key={key} onClick={()=>change('status',key)}>{title}</button>)}</nav>{add}</header>
        <div className="filters">
          <input type="search" aria-label="搜索待办" placeholder="搜索任务、备注或项目" maxLength={160} value={filter.query} onChange={e=>change('query',e.target.value)}/>
          <select aria-label="筛选项目" value={filter.project} onChange={e=>change('project',e.target.value)}>
            <option value="">所有项目</option>{Array.from(new Set([...data.projects,filter.project].filter(Boolean))).map(p=><option key={p}>{p}</option>)}</select>
          <select aria-label="筛选优先级" value={filter.priority} onChange={e=>change('priority',e.target.value)}>
            <option value="">所有优先级</option>{options(priorities)}</select>
          <select aria-label="筛选日期" value={filter.due} onChange={e=>change('due',e.target.value)}>{options(dates)}</select>
          <select aria-label="排序" value={filter.sort || String(settings.order)} onChange={e=>change('sort',e.target.value)}>{options(order)}</select>
        </div>
      </>}
      {error && <p className="error" role="alert">{error} <button className="link" onClick={retry}>刷新</button></p>}
      {!error && !data.items.length && <p className="empty">没有符合条件的待办</p>}
      {data.items.map(t => {
        const late = !t.completedAt && t.dueAt && Date.parse(t.dueAt)<Date.now()
        return <article key={t.id}>
          <input type="checkbox" checked={!!t.completedAt} disabled={busy} aria-label={(t.completedAt?'恢复 ':'完成 ')+t.title} onChange={()=>toggle(t)}/>
          <button className="task" onClick={()=>setEditor(t)}>
            <strong>{t.title}</strong>
            <small>
              {t.project && <span>{t.project}</span>}
              {t.priority!=='normal' && <span className={t.priority}>{priorities[t.priority]}</span>}
              {t.remindAt && !t.completedAt && <span>{t.notifiedAt?'已提醒':'提醒 '+display(t.remindAt)}</span>}
              {t.dueAt && <time className={late?'late':''} dateTime={t.dueAt}>{late?'已逾期 ':'截止 '}{display(t.dueAt)}</time>}
            </small>
          </button>
        </article>
      })}
      <footer>{mini && add}<span>共 {data.total} 条</span>
        {data.total>data.limit && <nav aria-label="翻页">
          <button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-data.limit))}>上一页</button>
          <span>{1+Math.floor(offset/data.limit)} / {Math.ceil(data.total/data.limit)}</span>
          <button disabled={offset+data.limit>=data.total} onClick={()=>setOffset(offset+data.limit)}>下一页</button></nav>}
      </footer>
      {editor!==undefined && <Editor item={editor} projects={data.projects} initialProject={mini?String(config.project):filter.project}
        settings={settings} call={call} close={()=>setEditor(undefined)}/>}
    </div>
  }
  return {pages:{tasks:Tasks}, widgets:{list:Tasks}}
}) satisfies Frontend
