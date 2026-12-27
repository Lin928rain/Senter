import type { Frontend, ViewProps, Data } from '@pc/plugin-sdk'
import { monday, local, day, nextItems } from './calendar.ts'
import type { Summary, Preview, Status, Overview } from './calendar.ts'
import { styles } from './styles.ts'
import type { DayMove,Module,Target } from './portal.ts'
import {createCampus} from './campus-view.tsx'
import type {SchoolTerm} from './almanac.ts'
import {createLearning} from './learning-view.tsx'
import {createAcademic} from './academics-view.tsx'

const date=(ms:number)=>local(ms).slice(0,10)
const time=(ms:number)=>local(ms).slice(11,16)
const period=(e:{start:number;end:number})=>time(e.start)+'–'+(date(e.end)!==date(e.start)?'次日 ':'')+time(e.end)
const when=(ms:number,now:number)=>date(ms)===date(now)?'今天':date(ms)===date(now+day)?'明天':
  date(ms).slice(0,4)===date(now).slice(0,4)?date(ms).slice(5):date(ms)
const weekDays=['一','二','三','四','五','六','日']
const weekday=(ms:number)=>'周'+weekDays[Math.floor((ms-monday(ms))/day)]
const details=(p:ViewProps,e:Summary)=>p.openPage('detail',{ref:e.ref})
const label=(e:Summary)=>e.kind==='exam'?'考试 · '+e.title:e.title
const remaining=(e:Summary,now:number)=>e.start<=now?'进行中 · '+time(e.end)+' 结束':
  e.start-now<3600000?Math.ceil((e.start-now)/60000)+' 分钟后':when(e.start,now)+' '+time(e.start)
const message=(err:unknown)=>err instanceof Error?err.message:String(err)
const viewNames={schedule:'课表',exams:'考试',academic:'学业',learning:'课程门户',almanac:'校历',courses:'课程管理',online:'教务连接',sources:'数据管理'}
type Props=ViewProps & {view:string}

export default ((React)=>{
  const {useState,useEffect}=React
  const {Almanac,Courses,Feed}=createCampus(React)
  const Learning=createLearning(React)
  const AcademicPage=createAcademic(React)
  function useClock(refresh:ViewProps['refresh']){
    useEffect(()=>{
      const reload=()=>{if(!document.hidden) refresh()}
      const id=setInterval(reload,30000)
      document.addEventListener('visibilitychange',reload)
      return ()=>{clearInterval(id);document.removeEventListener('visibilitychange',reload)}
    },[refresh])
  }
  function useTask(){
    const [busy,setBusy]=useState(false),[error,setError]=useState('')
    async function run(task:()=>Promise<void>){
      if(busy)return
      setBusy(true);setError('')
      try{await task()}catch(e){setError(message(e))}finally{setBusy(false)}
    }
    return {run,busy,error,setError}
  }

  function Online(p:Props){
    type Config={target:Target;auto:boolean;lastSuccess:number;note:string}
    type Info=Status & {connected:boolean;course:Config|null;exam:Config|null;pending:{
      id:string;revision:number;target:Target;count:number;unscheduled:number
    }|null}
    const info=p.result as Info
    const {busy,run,error}=useTask()
    const [notice,setNotice]=useState('')
    const [kind,setKind]=useState<Module>('course')
    const now=local(Date.now())
    const second=+now.slice(5,7)>=2 && +now.slice(5,7)<=7
    const [year,setYear]=useState(String(info.course?.target.year??(+now.slice(0,4)-(+now.slice(5,7)<8?1:0))))
    const [term,setTerm]=useState<number>(info.course?.target.term??(second?2:1))
    const saved=info.course?.target
    const [cal,setCal]=useState<SchoolTerm[]>([])
    const [autoCal,setAutoCal]=useState(saved?.autoCalendar!==false)
    const [first,setFirst]=useState(saved?.monday??'')
    const known=cal.find(t=>t.id===year+'-'+(+year+1)+'-'+term)
    useEffect(()=>{let live=true
      p.read('almanac',{}).then(res=>{if(live)setCal((res as {terms:SchoolTerm[]}).terms)}).catch(()=>{})
      return ()=>{live=false}
    },[p.read])
    const firstDay=first||known?.start||''
    const [moves,setMoves]=useState<DayMove[]>(saved?.moves??[])
    function changeTerm(y:string,n:number){
      setYear(y);setTerm(n);setCustom('')
      const previous=+y===saved?.year&&n===saved.term?saved:undefined
      setAutoCal(previous?.autoCalendar!==false);setFirst(previous?.monday??'');setMoves(previous?.moves??[])
    }
    const [custom,setCustom]=useState('')
    const name=custom||year+'-'+(+year+1)+'-'+term
    const pending=info.pending
    const [diff,setDiff]=useState<Preview>()
    const [choices,setChoices]=useState<string[]>([])
    const [problem,setProblem]=useState('')
    useEffect(()=>{
      setDiff(undefined);setChoices([]);setProblem('')
      if(!pending || pending.revision!==info.revision)return
      let active=true
      p.read('review-sync',{id:pending.id}).then(value=>{if(active)setDiff(value as Preview)})
        .catch(e=>{if(active)setProblem(message(e))})
      return ()=>{active=false}
    },[pending?.id,info.revision,p.read])
    function action(id:string,input:Data={}){
      void run(async()=>{
        setNotice('')
        const res=await p.call(id,input) as Data
        setNotice(String(res.notice??(id==='apply-sync'?'已核对，写入 '+res.written+' 项。该模块自动刷新已关闭。':
          id==='connect'?'已核对本人教务档案。':id==='disconnect'?'已清除本地会话。':'')))
        p.refresh()
      })
    }
    const titles={course:'课表',exam:'考试'}
    return <section className="paper">
      <div className="line">
        <h2>{info.connected?'教务已连接':'连接上海理工大学教务系统'}</h2>
        {info.connected&&<button disabled={busy} onClick={()=>action('disconnect')}>断开连接</button>}
      </div>
      {!info.connected?<><p>在 Senter「设置 → 插件管理」中打开上理教务的权限面板，填好学号和统一身份认证密码后，点击「保存凭证」。凭据由本机保管，仅提交到 ids6.usst.edu.cn。</p>
        <p className="meta">教务系统会经学校办事大厅跳转到统一认证，登录后核对本人档案。需要验证码或其他认证时停止。课表和考试仍可从数据管理导入。</p>
        <button className="primary" disabled={busy} onClick={()=>action('connect')}>登录并核对身份</button></>:
      pending?<div>
        <h3>{pending.target.name} · {titles[pending.target.kind]}预览</h3>
        <p>已读取 {pending.count} 项，未排定 {pending.unscheduled} 项。预览暂存在本机，确认或放弃后清除。</p>
        {pending.target.moves?.map(m=><p key={m.from} className="meta">调休 · {m.from} → {m.to}</p>)}
        {pending.revision!==info.revision?<p className="warning">本地数据已变化，请放弃并重新获取。</p>:
         problem?<p className="danger">{problem}</p>:
         diff?<><p>新增 {diff.rows.filter(r=>r.mode==='add').length} · 变化 {diff.rows.filter(r=>r.mode==='change').length} · 待核对 {diff.rows.filter(r=>r.mode==='review').length} · 相同 {diff.rows.filter(r=>r.mode==='same').length}</p>
          {(diff.missing>0||diff.conflicts>0)&&<p className="warning">保留本次未返回的 {diff.missing} 条记录。合并后 {diff.conflicts} 项时间冲突。</p>}
          <div className="review">{diff.rows.map(r=><div className="diff" key={r.index}>
            {r.skipped&&<strong className="warning">{r.skipped}　</strong>}<b>{r.title}</b>　{date(r.start)} {weekday(r.start)} {period(r)}　{r.place}
            {r.mode==='change'&&<p>修改{r.changedFields.join('、')} · 原安排 {date(r.candidates[0].start)} {period(r.candidates[0])} {r.candidates[0].place}</p>}
            {r.mode==='review'&&<label>处理方式　<select value={choices[r.index]??''} disabled={busy} onChange={e=>{
              const updated=diff.rows.map((_,i)=>choices[i]??'')
              updated[r.index]=e.target.value
              void run(async()=>{
                const next=await p.read('review-sync',{id:pending.id,choices:updated}) as Preview
                setDiff(next);setChoices(updated)
              })
            }}>
              <option value="">请选择</option><option value="skip">保留旧记录，跳过此项</option>
              {r.candidates.some(c=>c.title===r.title)&&<option value="add">新增，保留两项</option>}
              {r.candidates.map(c=><option key={c.ref} value={c.ref}>替换 {c.title} {date(c.start)} {period(c)} {c.place}</option>)}
            </select></label>}
          </div>)}</div>
          {diff.blocked&&<p className="warning">{diff.blocked}</p>}
          <p className="meta">保存变化会更新相关提醒并替换最近的撤销记录，自动刷新需重新开启。</p>
         </>:<p>正在核对…</p>}
        <div className="tools-row">
          <button disabled={busy} onClick={()=>action('dismiss-sync',{id:pending.id})}>放弃预览</button>
          <button className="primary" disabled={busy||!diff||!!diff.blocked||pending.revision!==info.revision}
            onClick={()=>action('apply-sync',{id:pending.id,choices})}>确认保存</button>
        </div>
      </div>:<>
        <p>教务查询只读。预览会在本机暂存，数据可能进入工作台备份。确认后才合并到日程。</p>
        <div className="tools-row">
          <label>内容　<select value={kind} onChange={e=>setKind(e.target.value as Module)}>
            <option value="course">课表</option><option value="exam">考试</option>
          </select></label>
          <label>学年起始　<input value={year} type="number" min="2000" max="2150" onChange={e=>{changeTerm(e.target.value,term)}}/></label>
          <label>学期　<select value={term} onChange={e=>{changeTerm(year,+e.target.value)}}>
            <option value="1">第一学期</option><option value="2">第二学期</option>
          </select></label>
        </div>
        {kind==='course'&&<><label>首周周一　<input type="date" value={firstDay} onChange={e=>setFirst(e.target.value)}/></label>
          <p className="meta">按校历核对首周周一。{+year>=2026?'采用 13 节作息。':'采用 12 节作息。'}</p>
          {known&&firstDay===known.start?<label><input type="checkbox" checked={autoCal} onChange={e=>setAutoCal(e.target.checked)}/> 自动应用校历 · {known.days.length?known.days.length+' 个放假或补课日':'暂无调休数据'}</label>:
            <p className="meta">校历未匹配，请手动核对日期与调休。</p>}
          <details><summary>校历调休{moves.length?' · '+moves.length+' 天':''}</summary>
            <p className="meta">按学校通知移动整天的课程。保留原教学周，考试不变。确认保存后，后续自动刷新沿用这些日期。</p>
            {moves.map((m,i)=><div className="tools-row" key={i}>
              {(['from','to'] as const).map(k=><label key={k}>{k==='from'?'原上课日':'实际上课日'}　
                <input type="date" value={m[k]} onChange={e=>setMoves(moves.map((v,j)=>i===j?{...v,[k]:e.target.value}:v))}/>
              </label>)}
              <button onClick={()=>setMoves(moves.filter((_,j)=>i!==j))}>移除调休</button>
            </div>)}
            <button disabled={moves.length>=30} onClick={()=>setMoves([...moves,{from:'',to:''}])}>添加调休</button>
          </details></>}
        <label>保存学期　<select value={custom} onChange={e=>setCustom(e.target.value)}>
          <option value="">{year}–{+year+1} 第 {term} 学期</option>
          {info.terms.map(t=><option key={t.id} value={t.name}>合并到 {t.name}</option>)}
        </select></label>
        <button className="primary" disabled={busy||!/^\d{4}$/.test(year)||kind==='course'&&(!firstDay||moves.some(m=>!m.from||!m.to))} onClick={()=>action('sync-term',{
          kind,year:+year,term,name,...kind==='course'?{monday:firstDay,...!autoCal?{autoCalendar:false}:{},...moves.length?{moves}:{}}:{}
        })}>获取{titles[kind]}预览</button>
        {(['course','exam'] as const).map(key=>{
          const cfg=info[key]
          return cfg&&<section className="manage" key={key}>
            <h3>{titles[key]} · {cfg.target.name}</h3>
            <p>{cfg.note} · {local(cfg.lastSuccess).replace('T',' ')}</p>
            <p className="meta">每小时复用现有会话更新该学期。存在缺失、冲突、改期或会话失效时暂停。</p>
            <button disabled={busy} onClick={()=>action('auto-sync',{kind:key,enabled:!cfg.auto,confirmedAt:cfg.lastSuccess})}>
              {cfg.auto?'关闭':'开启'}{titles[key]}自动刷新</button>
          </section>
        })}
      </>}
      {busy&&<p role="status">正在处理，请稍候…</p>}
      {notice&&<p role="status" className="message">{notice}</p>}
      {error&&<p role="alert" className="danger">{error}</p>}
    </section>
  }
  function Sources(p:Props){
    const s=p.result as Status
    const [text,setText]=useState(''),[name,setName]=useState(''),[file,setFile]=useState('')
    const [preview,setPreview]=useState<Preview>(),[choices,setChoices]=useState<string[]>([])
    const [notice,setNotice]=useState(''),[drag,setDrag]=useState(false)
    const input=React.useRef<HTMLInputElement>(null)
    const {run,busy,error,setError}=useTask()
    useEffect(()=>{
      const prevent=(e:DragEvent)=>e.preventDefault()
      window.addEventListener('dragover',prevent)
      window.addEventListener('drop',prevent)
      return ()=>{window.removeEventListener('dragover',prevent);window.removeEventListener('drop',prevent)}
    },[])
    const clear=()=>{setPreview(undefined);setChoices([]);setName('');setFile('');setText('');setError('')}
    const current=s.terms.find(t=>t.id===s.active)
    function pick(files:File[]){
      void run(async()=>{
        setNotice('')
        if(files.length!==1 || !/\.ics$/i.test(files[0].name)) throw new Error('每次请选择一份 .ics 文件')
        const f=files[0]
        if(f.size>512*1024) throw new Error('文件超过 512 KiB，请分学期导出')
        const raw=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer())
        if(new Blob([JSON.stringify({text:raw})]).size>1000000) throw new Error('数据过大，请分批导入')
        const result=await p.read('preview-import',{text:raw}) as Preview
        const expected=p.params.kind
        if(expected && expected!==result.kind) throw new Error('文件类型与所选入口不一致，请核对课表或考试文件')
        const n=result.semester||current?.name||''
        const next=n && !result.semester?await p.read('preview-import',{text:raw,name:n}) as Preview:result
        setText(raw);setName(n);setPreview(next);setFile(f.name);setChoices([])
      })
    }
    function review(updated:string[]){
      void run(async()=>{
        const next=await p.read('preview-import',{text,name,choices:updated}) as Preview
        setPreview(next);setChoices(updated)
      })
    }
    const [editing,setEditing]=useState(false)
    const update=(key:string,args:Data)=>run(async()=>{
      const out=await p.call(key,{...args,revision:preview?.revision??s.revision}) as {written:number}
      clear();setEditing(false)
      setNotice(key==='apply-import'?out.written?'已保存 '+out.written+' 项':'没有需要写入的变化':key==='undo-import'?'已撤销最近一次导入':'已清空学期')
    })
    const rows=preview?.rows??[]
    const count=(mode:string)=>rows.filter(r=>r.mode===mode).length
    const undoTerm=s.terms.find(t=>t.id===s.undo?.term)
    return <section className="paper">
      <h2>{preview?'核对'+(preview.kind==='exam'?'考试':'课表')+'变更':'导入'+(p.params.kind==='exam'?'考试':p.params.kind==='course'?'课表':'日历')}</h2>
      {!preview?<><p>在上理教务 Android 客户端分别导出课表或考试日历。每份最多 512 KiB、400 项。</p>
        <div className={'drop'+(drag?' drag':'')} onDragOver={e=>{e.preventDefault();setDrag(true)}} onDragLeave={e=>{
          if(!e.currentTarget.contains(e.relatedTarget as Node|null))setDrag(false)
        }}
          onDrop={e=>{e.preventDefault();setDrag(false);pick(Array.from(e.dataTransfer.files))}}>
          <input ref={input} type="file" accept=".ics" hidden onChange={e=>{pick(Array.from(e.target.files??[]));e.target.value=''}}/>
          <button className="primary" disabled={busy} onClick={()=>input.current?.click()}>选择 .ics 文件</button>
          <p className="meta">也可以拖入一个文件，预览后再保存</p>
        </div>
        <p className="meta">仅在本机处理。日程会进入未加密的工作台备份，获准读取插件的 Agent 可查看详情。</p>
        {notice&&<p className="message" role="status">{notice}</p>}
        {s.undo&&<div className="manage line"><span>{undoTerm?.name} · 上次变更 {s.undo.count} 项</span>
          <button disabled={busy} onClick={()=>update('undo-import',{})}>撤销最近导入</button></div>}
        {current&&<div className="manage"><h3>{current.name} · {current.count} 项</h3>
          <p className="meta">最近导入 {local(current.updated).replace('T',' ')} · 上海时间</p>
          <button className="danger" disabled={busy} onClick={()=>update('clear-term',{term:current.id})}>清空此学期及提醒</button></div>}
      </>:<>
        <p className="meta">{file} · {date(Math.min(...rows.map(r=>r.start)))} 至 {date(Math.max(...rows.map(r=>r.end)))}</p>
        <label>归入学期　<input list="terms" maxLength={64} value={name} disabled={busy} placeholder="例如 2026-2027-1"
          onChange={e=>{setName(e.target.value);setEditing(true);setChoices([])}}/></label>
        <datalist id="terms">{s.terms.map(t=><option key={t.id} value={t.name}/>)}</datalist>
        {s.terms.length>0&&<div className="tools-row">已有学期 {s.terms.map(t=><button key={t.id} disabled={busy} onClick={()=>{setName(t.name);setEditing(true);setChoices([])}}>{t.name}</button>)}</div>}
        {preview.semester&&name.trim()!==preview.semester&&<p className="warning">文件标注的学期为 {preview.semester}，请核对。</p>}
        {editing||s.revision!==preview.revision?<p><button disabled={busy||!name.trim()} onClick={()=>run(async()=>{
          const result=await p.read('preview-import',{text,name}) as Preview
          setPreview(result);setChoices([]);setEditing(false)
        })}>重新预览</button></p>:<>
          <p>新增 {count('add')} · 变更 {count('change')} · 相同 {count('same')+preview.duplicates} · 需核对 {count('review')}</p>
          {preview.missing>0&&<p>文件未包含的 {preview.missing} 项旧记录将保留。</p>}
          {preview.conflicts>0&&<p className="warning">合并后有 {preview.conflicts} 项时间重叠，课表会标出冲突。</p>}
          {preview.reminderChanges>0&&<p>将更新 {preview.reminderChanges} 个提醒，已过期的提醒会取消。</p>}
          {rows.filter(r=>r.mode==='review'||r.mode==='change').map(r=><div className="diff" key={r.index}>
            <strong>{r.title}</strong> · {date(r.start)} {period(r)}　{r.place}
            {r.changedFields.length>0&&<p>变更字段　{r.changedFields.join('、')}</p>}
            {r.mode==='review'?<label>处理方式　<select disabled={busy} value={choices[r.index]??''} onChange={e=>{
              const next=Array.from({length:rows.length},(_,i)=>choices[i]??'');next[r.index]=e.target.value;review(next)
            }}><option value="">请选择</option><option value="skip">跳过，保留原记录</option>
              {r.candidates.some(c=>c.title===r.title)&&<option value="add">作为新记录保留两项</option>}
              {r.candidates.map(c=><option key={c.ref} value={c.ref}>替换 {c.title} {date(c.start)} {time(c.start)} {c.place}</option>)}
            </select></label>:<p className="meta">原安排　{date(r.candidates[0].start)} {period(r.candidates[0])}　{r.candidates[0].place}</p>}
          </div>)}
          {count('add')>0&&<details><summary>查看新增安排</summary>{rows.filter(r=>r.mode==='add').map(r=><p key={r.index}>{date(r.start)} {period(r)}　{r.title} · {r.place}</p>)}</details>}
          {preview.blocked&&<p className="warning">{preview.blocked}</p>}
          {!name.trim()&&<p className="warning">请先填写学期名称。</p>}
          {s.undo&&<p className="meta">保存新变化会替换上一次撤销记录。</p>}
        </>}
        <div className="tools-row">
          <button disabled={busy} onClick={()=>{clear();setEditing(false)}}>取消</button>
          <button className="primary" disabled={busy||editing||!name.trim()||!!preview.blocked||preview.revision!==s.revision}
            onClick={()=>update('apply-import',{name,text,choices})}>确认导入</button>
        </div>
      </>}
      {busy&&<p role="status">正在处理…</p>}{error&&<p role="alert" className="danger">{error}</p>}
    </section>
  }
  function Detail(p:Props){
    useClock(p.refresh)
    const s=p.result as Status
    const [item,setItem]=useState<(Summary & {seat:string})|null>()
    const [source,setSource]=useState('')
    const [minutes,setMinutes]=useState(0)
    const {run,busy,error,setError}=useTask()
    const ref=p.params.ref
    useEffect(()=>{
      let live=true
      if(ref) p.read('detail',{ref}).then(res=>{
        if(!live)return
        const entry=(res as {item:typeof item}).item
        setSource((res as Data).source as string)
        setItem(entry);setMinutes(entry?.minutes||(entry?.kind==='exam'?30:15))
      }).catch(err=>{if(live)setError(message(err))})
      else setItem(null)
      return ()=>{live=false}
    },[ref,p.read,s.revision,setError])
    function update(cancel:boolean){
      void run(async()=>{
        await p.call(cancel?'cancel-reminder':'set-reminder',{ref,revision:s.revision,...cancel?{}:{minutes}})
        p.refresh()
      })
    }
    return <section className="paper">
      {item?<><div className="line"><h2>{label(item)}</h2>
        {item.kind==='course'&&<button onClick={()=>p.openPage('courses',{ref:item.ref})}>编辑本次课程</button>}</div>
        <dl>{[
          ['学期',s.terms.find(t=>t.id===item.term)?.name],['日期',date(item.start)+' '+weekday(item.start)],
          ['时间',period(item)],['地点',item.place||'未注明'],['座位号',item.seat],['场次',item.session],
          ['教师',item.teacher],['节次',item.slots],['周次',item.week],
          ['来源',source+' · '+local(item.updated).replace('T',' ')],
        ].map(([key,value])=>value?<React.Fragment key={key}><dt>{key}</dt><dd>{value}</dd></React.Fragment>:null)}</dl>
        {item.start>Date.now()&&<>
          <p role="status">{item.minutes?'已设提前 '+item.minutes+' 分钟提醒':'尚未设置提醒'}</p>
          <div className="tools-row">
            <label>提前 <select value={minutes} onChange={e=>setMinutes(+e.target.value)}>
              {[...new Set([5,10,15,30,60,120,1440,minutes])].filter(Boolean).map(n=><option value={n} key={n}>{n} 分钟</option>)}
            </select></label>
            <button className="primary" disabled={busy||minutes===item.minutes} onClick={()=>update(false)}>{item.minutes?'修改提醒':'设置提醒'}</button>
            {!!item.minutes&&<button disabled={busy} onClick={()=>update(true)}>取消提醒</button>}
          </div>
          {s.undo?.term===item.term&&<p className="warning">修改提醒将清除该学期上次导入的撤销记录。</p>}
          <p className="meta">由本机服务发送站内提醒。桌面通知需在插件权限中开启，并保持工作台打开。</p>
        </>}
        <button disabled={busy} onClick={()=>run(async()=>{
          if(item.term!==s.active) await p.call('select-term',{term:item.term,revision:s.revision})
          p.openPage('schedule',{date:date(item.start)})
        })}>{item.term===s.active?'查看所在周':'切换到该学期并查看所在周'}</button>
      </>:!error&&<p>{item===null?'记录不存在或已移除':'读取详情…'}</p>}
      {error&&<p role="alert" className="danger">{error}</p>}
    </section>
  }
  function Board({rows,start,now,open,clashes,next}:{rows:Summary[];start:number;now:number;open:(e:Summary)=>void;clashes:string[];next?:Summary}){
    const days=weekDays.map((_,i)=>start+i*day)
    const byDay=days.map(d=>rows.filter(e=>e.start<d+day && e.end>d))
    const points=new Set([8*60,12*60,13*60,17*60,18*60,21*60])
    const minute=(ms:number,d:number)=>Math.max(0,Math.min(1440,(ms-d)/60000))
    byDay.forEach((list,i)=>list.forEach(e=>{points.add(minute(e.start,days[i]));points.add(minute(e.end,days[i]))}))
    const ticks=[...points].sort((a,b)=>a-b)
    const tracks=ticks.slice(1).map((t,i)=>'minmax('+Math.max(24,Math.min(96,(t-ticks[i])*.84))+'px,auto)')
    return <div className="board" style={{gridTemplateRows:'auto '+tracks.join(' ')}}>
      <div className="head">时间</div>
      {days.map((d,i)=><div className={'head '+(date(d)===date(now)?'today':'')} key={d}>
        <b>{date(d)===date(now)?'今天 · ':''}周{weekDays[i]}</b><small>{date(d).slice(5)}</small></div>)}
      {tracks.map((_,i)=><React.Fragment key={i}>
        <div className="hour" style={{gridRow:i+2,gridColumn:1}}>{time(start+ticks[i]*60000)}</div>
        {days.map((_,j)=><div className="cell" key={j} style={{gridColumn:j+2,gridRow:i+2}}/>)}
      </React.Fragment>)}
      {byDay.map((list,i)=>{
        const groups:{start:number;end:number;items:Summary[]}[]=[]
        for(const e of list){
          const last=groups.at(-1)
          if(last && last.end>e.start){last.end=Math.max(last.end,e.end);last.items.push(e)}
          else groups.push({start:e.start,end:e.end,items:[e]})
        }
        const line=(ms:number)=>ticks.indexOf(minute(ms,days[i]))+2
        return groups.map(g=><div className="blocks" key={i+'-'+g.start} style={{gridRow:line(g.start)+' / '+line(g.end),gridColumn:i+2}}>
          {g.items.map(e=><button key={e.ref} className={'block '+e.kind+(next?.ref===e.ref?' next':'')} onClick={()=>open(e)}>
            <b>{clashes.includes(e.ref)?'冲突 · ':''}{label(e)}</b><span>{period(e)}</span>{e.place&&<span>{e.place}</span>}
          </button>)}
        </div>)
      })}
    </div>
  }
  function Schedule(p:Props){
    const s=p.result as Overview
    useClock(p.refresh)
    const {items,now}=s
    const exam=p.view==='exams'
    const [manual,setManual]=useState<number>()
    const [wide,setWide]=useState(()=>window.innerWidth>=900)
    const [list,setList]=useState(false)
    useEffect(()=>{
      const resize=()=>setWide(window.innerWidth>=900)
      window.addEventListener('resize',resize)
      return ()=>window.removeEventListener('resize',resize)
    },[])
    const at=p.params.date?Date.parse(p.params.date+'T00:00:00+08:00'):NaN
    const current=monday(now)
    const start=manual??(Number.isFinite(at)?monday(at):items.length && (items.at(-1)!.end<current || items[0].start>=current+7*day)?monday(items[0].start):current)
    const week=items.filter(e=>e.start<start+7*day && e.end>start)
    const open=(e:Summary)=>details(p,e)
    const [next,later]=nextItems(items,now)
    function rows(entries:Summary[]){
      return entries.map((e,i)=><React.Fragment key={e.ref}>
        {(!i||date(entries[i-1].start)!==date(e.start))&&<div className="group">{date(e.start)}　{weekday(e.start)} {date(now)===date(e.start)&&' · 今天'}</div>}
        <button className="row" onClick={()=>open(e)}>
          <span>{period(e)}</span><strong>{s.conflicts.includes(e.ref)&&<span className="warning">冲突 · </span>}{label(e)}</strong>
          <span className="meta">{e.place}{e.minutes?' · 已设提醒':''}</span></button>
      </React.Fragment>)
    }
    const importButton=(kind:string)=><button className="primary" onClick={()=>p.openPage('sources',{kind})}>导入{kind==='course'?'课表':'考试'}</button>
    if(!items.length)return <section className="paper">
      <h2>{exam?'还没有考试安排':'导入第一份日历'}</h2>
      <p>从原客户端导出 .ics 文件，即可在这里查看已排定的{exam?'考试。':'课程和考试。'}</p>
      <div className="tools-row">{!exam&&importButton('course')}{importButton('exam')}</div>
    </section>
    const upcoming=items.filter(e=>e.end>now),past=items.filter(e=>e.end<=now)
    const earlier=week.filter(e=>date(e.end)<date(now)&&start===current)
    const source=s.terms.find(t=>t.id===s.active)
    return <>
      {next&&<section className="summary line"><div>
        <b>{next.start>now?'下一项 · ':''}{remaining(next,now)}</b>
        <h2>{label(next)}　{next.place}</h2>
        <p className="meta">{date(next.start)} {period(next)}　{next.slots}</p>
        {later&&<p>接下来　{when(later.start,now)} {time(later.start)} {later.title}　{later.place}</p>}
      </div><button onClick={()=>open(next)}>查看详情</button></section>}
      {exam?<section>
        <h2>近期考试</h2>{upcoming.length?rows(upcoming):<p>已导入的考试均已结束。</p>}
        {past.length>0&&<details><summary>已结束 · {past.length} 场</summary>{rows(past)}</details>}
      </section>:<>
        <div className="line week"><h3>{date(start)} — {date(start+6*day)}</h3>
          <div className="tools-row">
            <button onClick={()=>setManual(start-7*day)}>上周</button><button onClick={()=>setManual(current)}>本周</button>
            <button onClick={()=>setManual(start+7*day)}>下周</button>
            {wide&&<button onClick={()=>setList(!list)}>{list?'周课表':'日程列表'}</button>}
          </div>
        </div>
        {!week.length?<section>本周在已导入的记录中没有安排。 <button onClick={()=>setManual(monday((next??items[0]).start))}>前往有安排的周</button></section>:
          wide&&!list?<Board rows={week} start={start} now={now} open={open} clashes={s.conflicts} next={next}/>:<>
            {earlier.length>0&&<details><summary>本周较早的安排 · {earlier.length} 项</summary>{rows(earlier)}</details>}
            {rows(week.filter(e=>!earlier.includes(e)))}
          </>}
      </>}
      <section className="meta line"><span>上海时间 · {source&&'最近导入 '+local(source.updated).slice(0,16).replace('T',' ')} · 仅含已导入安排</span>
        {!s.courseCount&&importButton('course')}{!s.examCount&&importButton('exam')}</section>
    </>
  }
  function Page(p:Props){
    const s=p.result as Status,{error,run,busy}=useTask()
    return <div className="usst"><style>{styles}</style>
      <div className="line"><nav className="tools-row">
        {Object.entries(viewNames).map(([id,title])=><button key={id} aria-current={p.view===id?'page':undefined}
          onClick={()=>p.openPage(id)}>{title}</button>)}
      </nav>
      {['schedule','exams','sources','courses'].includes(p.view)&&s.terms.length>0&&<select aria-label="当前学期" value={s.active} disabled={busy} onChange={e=>{
        const term=e.target.value
        void run(async()=>{await p.call('select-term',{term,revision:s.revision})})
      }}>{s.terms.map(t=><option value={t.id} key={t.id}>{t.name}</option>)}</select>}</div>
      {error&&<p className="danger" role="alert">{error}</p>}
      {p.view==='almanac'?<Almanac {...p}/>:p.view==='courses'?<Courses key={s.active} {...p}/>:p.view==='learning'?<Learning {...p}/>:p.view==='academic'?<AcademicPage {...p}/>:p.view==='online'?<Online {...p}/>:p.view==='sources'?<Sources {...p}/>:p.view==='detail'?<Detail {...p}/>:<Schedule key={s.active+p.params.date} {...p}/>}
    </div>
  }
  function Tile(p:Props){
    const {items,now,courseCount,examCount}=p.result as Overview
    const next=p.view==='next',exam=p.view==='upcoming-exams'
    const [height,setHeight]=useState(window.innerHeight)
    useClock(p.refresh)
    useEffect(()=>{
      const size=()=>setHeight(window.innerHeight)
      window.addEventListener('resize',size)
      return ()=>window.removeEventListener('resize',size)
    },[])
    const limit=next?1:Math.max(1,Math.floor((height-64)/60))
    const empty=exam?!examCount:!courseCount&&!examCount
    const go=()=>p.openPage(exam?'exams':'schedule')
    return <div className="ut"><style>{styles}</style>
      {!next&&<button onClick={go}><b>{exam?'近期考试':'今日安排'} · {items.length}</b></button>}
      {!items.length?<button onClick={()=>empty?p.openPage('sources'):go}>
        {empty?'导入'+(exam?'考试':'日历'):exam?'暂无近期考试':next?'暂无后续安排':'今日暂无安排'}</button>:
      items.slice(0,limit).map(e=><button className={next?'':'mini'} key={e.ref} onClick={()=>details(p,e)}>
        <b>{next?remaining(e,now):when(e.start,now)+' '+time(e.start)}</b>
        <span>{label(e)}</span>{!exam&&e.place&&<small>{e.place}</small>}
      </button>)}
      {items.length>limit&&<button onClick={go}>{next?'接下来 '+time(items[1].start)+' '+items[1].title:'查看其余 '+(items.length-limit)+' 项'}</button>}
    </div>
  }
  const page=(view:string)=>(p:ViewProps)=><Page {...p} view={view}/>
  const widget=(view:string)=>(p:ViewProps)=><Tile {...p} view={view}/>
  return {
    pages:{almanac:page('almanac'),courses:page('courses'),schedule:page('schedule'),academic:page('academic'),learning:page('learning'),exams:page('exams'),detail:page('detail'),sources:page('sources'),online:page('online')},
    widgets:{feed:p=><><style>{styles}</style><Feed {...p} full={false}/></>,campus:p=><><style>{styles}</style><Feed {...p} full/></>,next:widget('next'),today:widget('today'),'upcoming-exams':widget('upcoming-exams')}
  }
}) satisfies Frontend
