import type {Frontend,ViewProps,Data} from '@pc/plugin-sdk'
import {local,day,type Summary,type Status} from './calendar.ts'
import type {SchoolTerm} from './almanac.ts'
import {label,type Task,type Notice} from './learning-model.ts'

const date=(ms:number)=>local(ms).slice(0,10)
const time=(ms:number)=>local(ms).slice(11,16)
const stamp=(ms:number)=>date(ms).slice(5)+' '+time(ms)
type Lesson=Summary & {custom:boolean}
function lesson(r?:Lesson){
  return {title:r?.title??'',place:r?.place??'',teacher:r?.teacher??'',date:r?date(r.start):date(Date.now()),
    start:r?time(r.start):'08:00',end:r?time(r.end):'09:25',repeat:1,calendar:true}
}
export function createCampus(React:Parameters<Frontend>[0]){
  const {useState,useEffect}=React
  function Almanac(p:ViewProps){
    const {terms,updated}=p.result as {terms:SchoolTerm[];updated:number}
    const today=date(Date.now())
    const [id,setId]=useState((terms.find(t=>today>=t.start)??terms[0]).id)
    const [busy,setBusy]=useState(false),[msg,setMsg]=useState('')
    const term=terms.find(t=>t.id===id)??terms[0]
    const start=Date.parse(term.start+'T00:00:00+08:00')
    const week=Math.floor((Date.now()-start)/day/7)+1
    async function sync(){
      setBusy(true)
      try{await p.call('sync-almanac',{});setMsg('校历已更新，下次同步课表时应用。');p.refresh()}
      catch(e){setMsg(e instanceof Error?e.message:String(e))}
      finally{setBusy(false)}
    }
    return <section className="academic">
      <div className="line"><h2>教学日历</h2>
        <select aria-label="校历学期" value={term.id} onChange={e=>setId(e.target.value)}>
          {terms.map(t=><option key={t.id} value={t.id}>{t.id}</option>)}</select>
        <button disabled={busy} onClick={sync}>{busy?'正在更新…':'更新校历'}</button></div>
      <p>首周周一 {term.start} · 共 {term.weeks} 周{week>0&&week<=term.weeks?' · 当前第 '+week+' 周':''}</p>
      <p className="meta">原客户端校历 · {updated?'上次更新 '+date(updated):'内置数据'} · 以学校通知为准</p>
      {msg&&<p role="status">{msg}</p>}
      <h3>节假日与调休</h3>
      {!term.days.length?<p className="meta">本学期暂无调休数据，可在教务连接中手动调整。</p>:
        <div className="dates">{term.days.map(d=><div key={d.date}><b>{d.date.slice(5)}　{d.name}</b>
          <small>{d.from?'补上 '+d.from.slice(5)+' 的课':'放假停课'}</small></div>)}</div>}
      <table className="weeks"><thead><tr>{['周次','一','二','三','四','五','六','日'].map(d=><th key={d}>{d}</th>)}</tr></thead>
        <tbody>{Array.from({length:term.weeks},(_,w)=><tr key={w} className={week===w+1?'current':''}>
          <th>{w+1}</th>{Array.from({length:7},(_,i)=>{
            const value=date(start+(w*7+i)*day),event=term.days.find(d=>d.date===value)
            return <td key={i} aria-label={value+(event?' '+event.name:'')} className={event?event.from?'message':'danger':''}>
              {value.slice(5).replace('-','/')}{event&&(event.from?' 补':' 休')}{value===today?' 今':''}</td>
          })}</tr>)}</tbody></table>
    </section>
  }
  function Courses(p:ViewProps){
    const s=p.result as Status & {items:Lesson[]}
    const [filter,setFilter]=useState(''),[only,setOnly]=useState(false)
    const [edit,setEdit]=useState<Lesson|null|undefined>()
    const [form,setForm]=useState(lesson()),[term,setTerm]=useState('')
    const [busy,setBusy]=useState(false),[err,setErr]=useState(''),[msg,setMsg]=useState('')
    const active=s.terms.find(t=>t.id===s.active)?.name
    function open(r?:Lesson){
      setEdit(r??null);setForm(lesson(r));setTerm(active||'');setErr('');setMsg('')
    }
    useEffect(()=>{
      if(p.params.ref){
        const row=s.items.find(t=>t.ref===p.params.ref)
        if(row)open(row)
      }
    },[p.params.ref])
    async function act(id:string,input:Data){
      setBusy(true);setErr('');setMsg('')
      try{
        await p.call(id,{...input,revision:s.revision})
        setEdit(undefined);setMsg('课程已更新。');p.refresh()
      }catch(e){setErr(e instanceof Error?e.message:String(e))}
      finally{setBusy(false)}
    }
    const items=s.items.filter(r=>(!only||r.holiday||r.cancelled)&&(r.title+r.place+r.teacher+date(r.start)).includes(filter.trim()))
    return <section className="academic">
      <div className="line"><h2>课程管理</h2>
        <button className="primary" disabled={busy} onClick={()=>open()}>新增课程</button></div>
      {err&&<p role="alert" className="danger">{err}</p>}{msg&&<p role="status">{msg}</p>}
      {edit!==undefined?<form className="paper">
        <h3>{edit?'编辑本次课程':'自定义课程'}</h3>
        <label>学期　<input required maxLength={64} disabled={!!edit} value={term} onChange={e=>setTerm(e.target.value)} placeholder="2026-2027-1"/></label>
        {(['title','date','start','end','place','teacher'] as const).map((k,i)=><label key={k}>
          {['课程名','上课日期','开始时间','结束时间','上课地点','授课教师'][i]}　
          <input type={i===1?'date':i===2||i===3?'time':'text'} required={i<4} maxLength={160} value={form[k]}
            onChange={e=>setForm({...form,[k]:e.target.value})}/></label>)}
        {!edit&&<label>每周重复次数　<input type="number" min={1} max={30} required value={form.repeat||''}
          onChange={e=>setForm({...form,repeat:+e.target.value})}/></label>}
        {!edit&&form.repeat>1&&<label><input type="checkbox" checked={form.calendar} onChange={e=>setForm({...form,calendar:e.target.checked})}/>
          按同名学期校历自动停课和调休</label>}
        <p className="meta">{edit&&!edit.custom?'保存后恢复本次上课并锁定，解锁后下次同步可覆盖。':'单次课程按填写的日期上课。'}保存后清除本学期上次导入的撤销记录。</p>
        <div className="tools-row"><button type="button" className="primary" disabled={busy} onClick={e=>{
          if(e.currentTarget.form?.reportValidity())void act('save-course',{...form,name:term,...edit?{ref:edit.ref}:{}})
        }}>保存课程</button>
          <button type="button" disabled={busy} onClick={()=>setEdit(undefined)}>取消</button></div>
      </form>:<>
        <div className="line"><input aria-label="查找课程" type="search" placeholder="课程名、日期、地点或教师" value={filter} onChange={e=>setFilter(e.target.value)}/>
          <label className="tools-row"><input type="checkbox" checked={only} onChange={e=>setOnly(e.target.checked)}/>只看停课</label></div>
        <p className="meta">共 {items.length} 次课 · 停课会取消本次提醒。锁定后保留本次安排，教务同步不会覆盖。</p>
        {items.map(r=>{
          const off=r.holiday||r.cancelled
          const op=(key:string,title:string)=><button disabled={busy} onClick={()=>act('manage-course',{ref:r.ref,op:key})}>{title}</button>
          return <article className="week" key={r.ref}>
            <div className="line"><b>{r.title}</b><span>{date(r.start)}　{time(r.start)}–{time(r.end)}</span></div>
            <p className="meta">{[r.place,r.teacher,r.week,r.custom?'自定义':'',off?(r.holiday||'本次')+'停课':'',r.locked?'已锁定':''].filter(Boolean).join(' · ')}</p>
            <div className="tools-row"><button disabled={busy} onClick={()=>{open(r);window.scrollTo(0,0)}}>编辑</button>
              {off?op('restore','恢复上课'):op('cancel','本次停课')}
              {!r.custom&&(r.locked?op('unlock','解锁'):op('lock','锁定'))}
              {r.custom&&<details><summary>删除</summary>{op('delete','确认删除本次')}</details>}
            </div>
          </article>
        })}
      </>}
    </section>
  }
  function Feed(p:ViewProps & {full:boolean}){
    const {tasks,items,notices}=p.result as {tasks:Task[];items:Summary[];notices:Notice[]}
    const [tab,setTab]=useState(p.full?'今日':'作业')
    const [height,setHeight]=useState(window.innerHeight)
    useEffect(()=>{
      const resize=()=>setHeight(window.innerHeight)
      window.addEventListener('resize',resize)
      const timer=setInterval(p.refresh,60000)
      return ()=>{clearInterval(timer);window.removeEventListener('resize',resize)}
    },[p.refresh])
    const rows=tab==='今日'?items.map(r=>({id:r.ref,title:r.title,meta:time(r.start)+' '+r.place,page:'detail'})):
      tab==='作业'?tasks.map(t=>({id:t.id,title:t.title,meta:(t.due?stamp(t.due):'时间待定')+' · '+label(t.id),page:'learning'})):
      notices.map(n=>({id:n.id,title:n.title,meta:label(n.id),page:'learning'}))
    const limit=Math.max(1,Math.floor((height-56)/53))
    return <div className="ut campus"><div className="switch">
      {(p.full?['今日','作业','公告']:['作业','公告']).map(k=><button aria-pressed={tab===k} key={k} onClick={()=>setTab(k)}>{k}</button>)}
      </div>
      {!rows.length&&<button onClick={()=>p.openPage(tab==='今日'?'schedule':'learning',tab==='公告'?{tab:'news'}:{})}>
        {tab==='今日'?'今日暂无安排':tab==='作业'?'近 7 天暂无作业':'暂无公告'}</button>}
      {rows.slice(0,limit).map(r=><button className="mini" key={r.id}
        onClick={()=>p.openPage(r.page,tab==='公告'?{tab:'news',notice:r.id}:{ref:r.id})}>
        <span>{r.title}</span><small>{r.meta}</small></button>)}
    </div>
  }
  return {Almanac,Courses,Feed}
}
