import type {Frontend,ViewProps,Data} from '@pc/plugin-sdk'
import {platforms,label,sourceOf,type Board,type Source,type Material} from './learning-model.ts'
import {local} from './calendar.ts'
const stamp=(n:number)=>local(n).slice(0,16).replace('T',' ')
const tabs={tasks:'作业',courses:'课程资料',news:'公告'}
export function createLearning(React:Parameters<Frontend>[0]){
  return function Learning(p:ViewProps){
    const s=p.result as Board
    const [tab,setTab]=React.useState<keyof typeof tabs>(p.params.tab==='news'?'news':'tasks')
    const [course,setCourse]=React.useState('')
    const [busy,setBusy]=React.useState('')
    const [error,setError]=React.useState('')
    const [message,setMessage]=React.useState('')
    const [erase,setErase]=React.useState(false)
    const [content,setContent]=React.useState<{course:string;items:Material[]}>()
    const [tron,setTron]=React.useState('')
    const [cx,setCx]=React.useState('')
    const [all,setAll]=React.useState(false)
    type Detail={description:string;questions:string[];files:{name:string;available:boolean}[];status:string;score:string;feedback:string}
    const [detail,setDetail]=React.useState<{id:string;result:Detail}>()
    const focus=p.params.ref
    React.useEffect(()=>{setDetail(undefined)},[s.connected,s.revision])
    React.useEffect(()=>{
      if(p.params.notice)document.getElementById('news-'+p.params.notice)?.scrollIntoView({block:'center'})
    },[p.params.notice])
    async function inspect(id:string,index?:number,courseId?:string){
      if(busy)return
      setBusy('homework');setError('');setMessage('')
      try{
        const input={id,revision:s.revision,...courseId?{course:courseId}:{}}
        if(index===undefined){
          const result=await p.call('homework',input) as Detail
          setDetail({id,result})
        }else{
          if(!p.downloadResponse)throw new Error('请更新 Senter 本体后再下载附件。')
          const result=await p.call('work-file',{...input,index}) as {name:string;token:string}
          const file=await p.downloadResponse(result.token)
          const url=URL.createObjectURL(file),a=document.createElement('a')
          a.href=url;a.download=result.name.replace(/[\\/:*?"<>|]/g,'_')
          document.body.appendChild(a);a.click();a.remove()
          setTimeout(()=>URL.revokeObjectURL(url),30000)
        }
      }catch(e){setError(e instanceof Error?e.message:String(e))}
      finally{setBusy('')}
    }
    const displayDetail=(id:string,courseId?:string)=>detail?.id===id&&<section className="homework">
      <h3>{detail.result.status}　成绩 {detail.result.score||'—'}</h3>
      {detail.result.feedback&&<p>教师评语　{detail.result.feedback}</p>}
      <p>{detail.result.description||'平台未提供作业说明。'}</p>
      {!!detail.result.questions.length&&<><h3>题目</h3><ol>{detail.result.questions.map((q,i)=><li key={i}>{q}</li>)}</ol></>}
      {detail.result.files.map((f,i)=><p key={i}>{f.name}　{f.available?
        <button disabled={!!busy} onClick={()=>inspect(id,i,courseId)}>下载附件</button>:'请在原平台查看'}</p>)}
      <small>仅查看本次返回的内容。提交和撤回请在原平台处理。</small>
    </section>
    const name=(id:string)=>s.courses.find(c=>c.id===id)?.name??'未匹配课程'
    const link=s.links.find(l=>l.tron===course||l.cx===course)
    const accepts=(id:string)=>!course||id===course||!!link&&(link.tron===id||link.cx===id)
    const tasks=s.tasks.filter(t=>accepts(t.course)&&(all||!t.done||t.id===focus))
    const notices=s.notices.filter(n=>accepts(n.course))
    const unpaired=(src:Source)=>s.courses.filter(c=>sourceOf(c.id)===src&&!s.links.some(l=>l[src]===c.id))
    React.useEffect(()=>{
      if(focus)document.getElementById('work-'+focus)?.scrollIntoView({block:'center'})
    },[focus])
    async function act(id:string,input:Data={},success=''){
      if(busy)return
      setBusy(id);setMessage('');setError('')
      try{
        const res=await p.call(id,{...input,revision:s.revision}) as {materials?:Material[];notice?:string}
        if(res.materials)setContent({course:String(input.course),items:res.materials})
        if(id==='sync-learning'||id==='clear-learning'){
          setContent(undefined);setCourse('');setErase(false)
        }
        if(id==='sync-learning'||id==='clear-learning'||id==='link-courses'){setTron('');setCx('')}
        setMessage(res.notice||success)
        p.refresh()
      }catch(e){setError(e instanceof Error?e.message:String(e))}
      finally{setBusy('')}
    }
    const sources=Object.keys(platforms) as Source[]
    return <section className="academic learning">
      <div className="line">
        <h2>课程门户</h2>
        {!s.connected&&<button className="primary" onClick={()=>p.openPage('online')}>连接教务系统</button>}
      </div>
      <div className="feeds">{sources.map(src=><div key={src} className="line">
        <div><b>{platforms[src]}</b><small>{s.updated[src]?stamp(s.updated[src])+' 更新':'尚未同步'}</small></div>
        {s.connected&&!!s.updated[src]&&<label className="tools-row"><input type="checkbox" disabled={!!busy}
          checked={!!s.auto?.[src]} onChange={e=>act('auto-learning',{source:src,enabled:e.target.checked})}/>每小时刷新</label>}
        <button disabled={!!busy||!s.connected} onClick={()=>act('sync-learning',{source:src},platforms[src]+' 已更新。')}>
          {s.updated[src]?'刷新':'同步'}{platforms[src]}</button>
      </div>)}</div>
      {busy&&<p role="status">{busy==='homework'||busy==='sync-learning'||busy==='course-content'?'正在核对身份并读取课程平台…':'正在保存…'}</p>}
      {error&&<p role="alert" className="danger">{error}</p>}
      {message&&<p role="status">{message}</p>}
      <div className="line">
        <div className="tools-row">{(Object.keys(tabs) as (keyof typeof tabs)[]).map(k=>
          <button key={k} aria-pressed={tab===k} onClick={()=>setTab(k)}>{tabs[k]}</button>)}</div>
        <select aria-label="筛选平台课程" value={course} onChange={e=>setCourse(e.target.value)}>
          <option value="">全部课程</option>
          {s.courses.map(c=><option key={c.id} value={c.id}>{label(c.id)} · {c.name}</option>)}
        </select>
      </div>
      {link&&<p className="meta">已合并查看 {name(link.tron)} 与 {name(link.cx)}</p>}
      {tab==='tasks'&&<>
        <div className="line"><p className="meta">按截止时间排序 · 上海时间</p>
          <label className="tools-row"><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/> 显示已完成</label></div>
        {focus&&!s.tasks.some(t=>t.id===focus)&&<p role="status">这项作业已不在当前列表。</p>}
        {!tasks.length&&<p>{s.updated.tron||s.updated.cx?'当前筛选下没有作业。':'同步任一平台后，在这里查看作业和截止时间。'}</p>}
        {tasks.map(t=><article id={'work-'+t.id} key={t.id} className={'week'+(focus===t.id?' summary':'')}>
          <div className="line"><b>{t.title}</b><span className={!t.done&&t.due&&t.due<Date.now()?'danger':''}>
            {t.done?'已完成':t.due?stamp(t.due)+(t.due<Date.now()?' 已截止':' 截止'):'截止时间待定'}</span></div>
          <div className="line"><small>{label(t.id)} · {name(t.course)}</small>
            <button disabled={!!busy||!s.connected} onClick={()=>detail?.id===t.id?setDetail(undefined):inspect(t.id)}>
              {detail?.id===t.id?'收起详情':'作业详情'}</button>
            {!t.done&&<div className="tools-row">
              {t.due&&t.due>Date.now()&&<select aria-label={t.title+'的提醒'} value={t.minutes} disabled={!!busy}
                onChange={e=>act('work-reminder',{id:t.id,minutes:Number(e.target.value)})}>
                <option value="0">不提醒</option>
                {[15,60,1440].map((v,i)=><option key={v} value={v} disabled={t.due!<=Date.now()+v*60000}>
                  提前{['15 分钟','1 小时','1 天'][i]}</option>)}
              </select>}
              <button disabled={!!busy||t.sent} onClick={()=>act('send-homework',{id:t.id},'已发送联动事件。请在「设置 → 自动化」查看执行结果。')}>
                {t.sent?'已发送事件':'发送到待办'}</button>
            </div>}
          </div>
          {displayDetail(t.id)}
          {t.sent&&!t.done&&<details className="meta"><summary>没有收到待办？</summary>
            请先检查自动化规则。再次发送可能产生重复待办。{' '}
            <button disabled={!!busy} onClick={()=>act('send-homework',{id:t.id,resend:true},'已再次发送，请在自动化中查看执行结果。')}>重新发送</button>
          </details>}
        </article>)}
        <details className="meta"><summary>如何联动待办</summary>
          先在「设置 → 自动化」新建规则，选择「上理教务 · 发送作业到待办」和「待办 · 新建待办」，任务名称填 {'{{title}}'}，项目填 {'{{body}}'}。
          未启用规则时不会创建待办。截止时间写入标题，后续改期只更新这里的提醒。
        </details>
      </>}
      {tab==='courses'&&<>
        <p className="meta">选择课程查看一网畅学活动、附件名称与公告，或超星章节目录。已移出待办的作业可从一网畅学课程活动查看，提交请前往原平台。</p>
        {s.courses.filter(c=>accepts(c.id)).map(c=><article key={c.id} className="week">
          <div className="line"><div><b>{c.name}</b><small>{label(c.id)} · {c.courseId}{c.classId?' · 班级 '+c.classId:''}</small></div>
            <button disabled={!!busy||!s.connected} onClick={()=>act('course-content',{course:c.id},
              sourceOf(c.id)==='tron'?'课程公告已同步至「公告」。':'')}>查看资料</button></div>
          {content?.course===c.id&&(!content.items.length?<p>平台暂未返回资料。</p>:<ol>
            {content.items.map(m=><li key={m.id}>{m.title} <small>{[m.kind,...m.files].join(' · ')}</small>
              {m.kind==='作业'&&sourceOf(c.id)==='tron'&&<>
                <button disabled={!!busy||!s.connected} onClick={()=>detail?.id==='tron:'+m.id?setDetail(undefined):inspect('tron:'+m.id,undefined,c.id)}>
                  {detail?.id==='tron:'+m.id?'收起详情':'作业详情'}</button>
                {displayDetail('tron:'+m.id,c.id)}
              </>}
            </li>)}
          </ol>)}
        </article>)}
        <h3>跨平台课程绑定</h3>
        <p className="meta">绑定后，筛选其中一门课会同时显示两边的内容。解绑保留所有作业。</p>
        <div className="tools-row">{sources.map(src=>
          <select key={src} aria-label={platforms[src]+'课程'} value={src==='tron'?tron:cx}
            onChange={e=>(src==='tron'?setTron:setCx)(e.target.value)}>
            <option value="">选择{platforms[src]}课程</option>
            {unpaired(src).map(c=><option key={c.id} value={c.id}>{c.name} · {c.classId||c.courseId}</option>)}
          </select>)}
          <button disabled={!!busy||!tron||!cx} onClick={()=>act('link-courses',{tron,cx,link:true})}>绑定课程</button>
        </div>
        {s.links.map(l=><div className="line week" key={l.tron}><span>{name(l.tron)} ↔ {name(l.cx)}</span>
          <button disabled={!!busy} onClick={()=>act('link-courses',{...l,link:false})}>解绑</button></div>)}
      </>}
      {tab==='news'&&<>
        <p className="meta">超星公告随平台同步。一网畅学公告在「课程资料」中点击对应课程的「查看资料」后更新。</p>
        {!notices.length&&<p>暂无公告。</p>}
        {notices.map(n=><details id={"news-"+n.id} key={n.id} open={p.params.notice===n.id||undefined} className="week"><summary>{n.title}
          <small>{label(n.id)} · {name(n.course)}{n.time?' · '+stamp(n.time):''}</small></summary><p>{n.body||'请在平台查看详情。'}</p></details>)}
      </>}
      <details className="meta"><summary>本地数据</summary>
        <p>同步结果可离线查看，会随工作台备份。清空门户会一并移除课程绑定和作业提醒，保留课表与考试。</p>
        {erase?<div className="tools-row"><button onClick={()=>setErase(false)}>取消</button>
          <button disabled={!!busy} onClick={()=>act('clear-learning',{},'课程门户已清空。')}>确认清空</button></div>:
          <button onClick={()=>setErase(true)}>清空课程门户</button>}
      </details>
    </section>
  }
}
