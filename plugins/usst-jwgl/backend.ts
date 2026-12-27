import {almanac,resolveCalendar,syncAlmanac,midnight} from './almanac.ts'
import { randomUUID } from 'node:crypto'
import type { Backend, Context, Data } from '@pc/plugin-sdk'
import { parseCalendar, local, conflicts, nextItems } from './calendar.ts'
import type { RecordItem, Term, Status, Entry, Preview, Diff, Summary, Overview } from './calendar.ts'
import { authenticate, identity, session, safeError, stop, type Module, type Target } from './portal.ts'
import { code, download, calendarRules } from './timetable.ts'
import {state,board,changeTask,clearLearning,current,merge,pair,rememberNotices} from './learning.ts'
import {homework,fetchFeed,fetchCourse} from './learning-api.ts'
import type {Source} from './learning-model.ts'
import { academic } from './academic.ts'
import type { Section } from './grades.ts'

type Undo = { term:string; count:number; previous:Term|null; active:string; chunks:number }
type History = { ref:string; before:RecordItem|null }
function status({data}:Context):Status {
  const undo=data.undo as Undo|null
  return {revision:Number(data.revision??0),active:String(data.active??''),terms:(data.terms??[]) as Term[],
    undo:undo?{term:undo.term,count:undo.count}:null}
}
function check(input:Data,ctx:Context) {
  if(input.revision!==status(ctx).revision) throw new Error('数据已变化，请重新预览或刷新页面')
}
function touch(ctx:Context) { ctx.data.revision=status(ctx).revision+1 }
function findTerm(input:Data,ctx:Context) {
  const {terms,active}=status(ctx)
  const id=String(input.term??active)
  if(id && !terms.some(t=>t.id===id)) throw new Error('该学期已移除')
  return id
}
async function records(ctx:Context,term:string) {
  const list:RecordItem[]=[]
  if(term) for(;;){
    const rows=await ctx.db!.query('occurrences',{prefix:term+'/',offset:list.length,limit:200})
    list.push(...rows.map(r=>r.value as RecordItem))
    if(rows.length<200) break
  }
  return list
}
function save(ctx:Context,item:RecordItem) {
  return ctx.db!.put('occurrences',item.term+'/'+item.ref,item,{index:local(item.start)})
}
async function get(ctx:Context,ref:string) {
  for(const term of status(ctx).terms){
    const found=await ctx.db!.get('occurrences',term.id+'/'+ref)
    if(found) return found as RecordItem
  }
  return null
}
function visible(item:RecordItem,now:number) {
  return {...item,minutes:item.start-item.minutes*60000>now?item.minutes:0}
}
const activeClass=(r:RecordItem)=>!r.cancelled&&!r.holiday
function summary(item:RecordItem,now:number):Summary {
  const {seat,uid,holiday,locked,cancelled,...rest}=visible(item,now)
  return rest
}
async function query(input:Data,ctx:Context,view:string):Promise<Overview>{
  const now=Date.now(),term=findTerm(input,ctx)
  const all=(await records(ctx,term)).filter(activeClass).map(e=>summary(e,now))
  const course=all.filter(e=>e.kind==='course'),exam=all.filter(e=>e.kind==='exam')
  const range=(rows:Summary[])=>rows.length?{start:rows[0].start,end:Math.max(...rows.map(e=>e.end))}:null
  const from=input.from?Date.parse(String(input.from)):-Infinity
  const to=input.to?Date.parse(String(input.to)):Infinity
  if(!(from<to)) throw new Error('结束时间须晚于开始时间')
  let items=all.filter(e=>(!input.kind || e.kind===input.kind) && e.end>from && e.start<to)
  if(view==='today') items=items.filter(e=>local(e.start).slice(0,10)===local(now).slice(0,10) || e.start<now && e.end>now)
  if(view==='next') items=nextItems(items,now)
  if(view==='exams') items=exam
  if(view==='upcoming-exams') items=exam.filter(e=>e.end>now)
  const overlapping=new Set(conflicts(all))
  return {...status(ctx),active:term,now,items,courseCount:course.length,examCount:exam.length,
    coverage:{course:range(course),exam:range(exam)},conflicts:items.filter(e=>overlapping.has(e.ref)).map(e=>e.ref)}
}

function schedule(ctx:Context,item:RecordItem) {
  const at=item.start-item.minutes*60000
  if(activeClass(item)&&item.minutes && at>Date.now()){
    ctx.remind!(item.ref,new Date(at).toISOString(),{type:'due',title:item.kind==='exam'?'考试即将开始':'课程即将开始',
      body:local(item.start).slice(11,16)+' · '+item.title,page:'detail',ref:item.ref})
  }else{
    item.minutes=0
    ctx.cancelReminder!(item.ref)
  }
}
function same(a:Entry,b:Entry) {
  return a.holiday===b.holiday && (Object.keys(a) as (keyof Entry)[]).every(key=>a[key]===b[key])
}
function termName(value:unknown) {
  const name=String(value??'').trim()
  if(!name || name.length>64 || /[\x00-\x1f]/.test(name)) throw new Error('请核对学期名称，限 64 字')
  return name
}
async function plan(input:Data,ctx:Context,entries=parseCalendar(String(input.text))) {
  const kind=entries[0].kind,semester=entries.find(e=>e.semester)?.semester??''
  const current=status(ctx)
  const name=termName(input.name || semester || '未选学期')
  const previous=current.terms.find(t=>t.name===name)??null
  const term=previous?.id??randomUUID()
  const before=await records(ctx,previous?term:'')
  const byUid=new Map(before.map(r=>[r.uid,r]))
  const file=new Map<string,Entry>()
  for(const item of entries){
    const dupe=file.get(item.uid)
    if(dupe && !same(item,dupe)) throw new Error('同一编号在文件中出现不同内容，请检查源文件')
    file.set(item.uid,item)
  }
  const now=Date.now(),after=new Map(before.map(r=>[r.ref,r]))
  const choices=(input.choices??[]) as string[]
  const history:History[]=[],writes:RecordItem[]=[],rows:Diff[]=[]
  let reminderChanges=0,blocked=''
  const used=new Set<string>()
  for(const item of file.values()){
    const index=rows.length
    const exact=byUid.get(item.uid)
    if(exact?.locked||exact?.cancelled){
      const {title,start,end,place}=exact
      rows.push({index,title,start,end,place,mode:'same',skipped:exact.cancelled?'已停课':'已锁定',changedFields:[],candidates:[]})
      continue
    }
    const candidates=exact?[exact]:before.filter(r=>!r.locked&&!r.cancelled&&!r.uid.startsWith('local:')&&!file.has(r.uid) && r.kind===kind && r.title===item.title &&
      (kind==='exam' || local(r.start).slice(0,10)===local(item.start).slice(0,10) && (r.start===item.start || (!!r.slots && r.slots===item.slots))))
    const mode=exact && same(item,exact)?'same':exact && exact.title===item.title?'change':candidates.length?'review':'add'
    const {title,start,end,place}=item
    const labels:Record<keyof Entry,string>={holiday:'校历停课',uid:'编号',title:'名称',kind:'类型',start:'开始时间',end:'结束时间',
      place:'地点',week:'周次',slots:'节次',teacher:'教师',seat:'座位',session:'场次',semester:'学期'}
    const changedFields=exact?(Object.keys(labels) as (keyof Entry)[]).filter(k=>item[k]!==exact[k]).map(k=>labels[k]):[]
    rows.push({index,title,start,end,place,mode,changedFields,...item.holiday?{skipped:item.holiday+'停课'}:{},
      candidates:candidates.slice(0,10).map(({ref,title,start,end,place})=>({ref,title,start,end,place}))})
    if(mode==='same') continue
    let old=exact
    if(mode==='review'){
      const choice=choices[index]
      if(choice==='skip') continue
      if(!exact && choice==='add') old=undefined
      else {
        old=candidates.find(r=>r.ref===choice)
        if(!old){blocked='请逐项核对疑似重复的记录';continue}
      }
    }
    const ref=old?.ref??randomUUID()
    if(used.has(ref)) throw new Error('同一条旧记录只能替换一次')
    used.add(ref)
    const minutes=old?visible(old,now).minutes:0
    const value={...item,term,ref,minutes,updated:now}
    if(minutes && old && (item.holiday || old.start!==start || old.title!==title)) reminderChanges++
    history.push({ref,before:old?visible(old,now):null})
    writes.push(value)
    after.set(ref,value)
  }
  if(after.size>800) blocked='每学期最多 800 项'
  if(!previous && current.terms.length>=24) blocked='最多保留 24 个学期'
  if(reminderChanges>32) blocked='受影响提醒超过 32 项，请先取消部分提醒'
  const preview:Preview={kind,semester,rows,revision:current.revision,blocked,reminderChanges,
    missing:before.filter(r=>!r.locked&&!r.cancelled&&!r.uid.startsWith('local:')&&r.kind===kind && !file.has(r.uid) && !used.has(r.ref)).length,
    duplicates:entries.length-file.size,conflicts:conflicts([...after.values()].filter(activeClass)).length}
  const meta:Term={id:term,name,updated:now,count:after.size}
  return {preview,history,writes,meta,previous}
}

async function discardUndo(ctx:Context){
  const undo=ctx.data.undo as Undo|null
  for(let i=0;i<(undo?.chunks??0);i++) await ctx.db!.remove('changes',String(i))
  ctx.data.undo=null
}
async function apply(input:Data,ctx:Context,entries?:Entry[],background=false){
  check(input,ctx)
  termName(input.name)
  const {preview,history,writes,meta,previous}=await plan(input,ctx,entries)
  if(preview.blocked) throw new Error(preview.blocked)
  const {terms,active}=status(ctx)
  if(writes.length){
    await discardUndo(ctx)
    for(const [i,item] of writes.entries()){
      const old=history[i].before
      if(item.minutes && old && (item.holiday || old.start!==item.start || old.title!==item.title)) schedule(ctx,item)
      await save(ctx,item)
    }
    const chunks=Math.ceil(history.length/20)
    for(let i=0;i<chunks;i++) await ctx.db!.put('changes',String(i),{rows:history.slice(i*20,i*20+20)})
    ctx.data.undo={term:meta.id,count:writes.length,previous,active,chunks}
    ctx.data.terms=[meta,...terms.filter(t=>t.id!==meta.id)]
    if(!background)ctx.data.active=meta.id
    touch(ctx)
  }
  return {written:writes.length,revision:status(ctx).revision}
}

async function undoImport(input:Data,ctx:Context){
  check(input,ctx)
  const undo=ctx.data.undo as Undo|null
  if(!undo) throw new Error('没有可撤销的导入')
  const {terms}=status(ctx)
  const rows=new Map((await records(ctx,undo.term)).map(e=>[e.ref,e]))
  for(let i=0;i<undo.chunks;i++){
    const changes=await ctx.db!.get('changes',String(i))
    for(const {ref,before} of changes!.rows as History[]){
      const current=rows.get(ref)!
      if(before){
        if((before.minutes || current.minutes) && (before.start!==current.start || before.title!==current.title || before.minutes!==current.minutes)) schedule(ctx,before)
        await save(ctx,before)
      }else{
        if(current.minutes) ctx.cancelReminder!(ref)
        await ctx.db!.remove('occurrences',undo.term+'/'+ref)
      }
    }
  }
  const rest=terms.filter(t=>t.id!==undo.term)
  ctx.data.terms=undo.previous?[undo.previous,...rest]:rest
  ctx.data.active=undo.active
  await discardUndo(ctx)
  touch(ctx)
  return {written:undo.count}
}
async function reminder(input:Data,ctx:Context) {
  check(input,ctx)
  const item=await get(ctx,String(input.ref))
  if(!item||!activeClass(item)) throw new Error('该安排已停课或移除')
  item.minutes=Number(input.minutes??0)
  if(item.minutes && item.start-item.minutes*60000<=Date.now()) throw new Error('提醒时间已经过去')
  schedule(ctx,item)
  await save(ctx,item)
  if(status(ctx).undo?.term===item.term) await discardUndo(ctx)
  touch(ctx)
  return {minutes:item.minutes}
}
async function finishCourseEdit(ctx:Context,term:Term,delta=0){
  if(status(ctx).undo?.term===term.id)await discardUndo(ctx)
  term.count+=delta
  term.updated=Date.now()
  touch(ctx)
  return {revision:status(ctx).revision}
}
async function saveCourse(input:Data,ctx:Context){
  check(input,ctx)
  const name=termName(input.name),s=status(ctx)
  let term=s.terms.find(t=>t.name===name)
  const old=input.ref?await get(ctx,String(input.ref)):null
  if(input.ref&&(!old||old.kind!=='course'||old.term!==term?.id))throw new Error('找不到该学期的课程。')
  if(!term){
    if(s.terms.length>=24)throw new Error('最多保留 24 个学期')
    term={name,id:randomUUID(),updated:Date.now(),count:0}
    ctx.data.terms=[term,...s.terms]
  }
  const count=Number(input.repeat??1)
  if(old&&count!==1)throw new Error('只能编辑单次课程。')
  if(term.count+(old?0:count)>800)throw new Error('每学期最多 800 项')
  const title=String(input.title).trim()
  const at=(date:string,time:string)=>Date.parse(date+'T'+time+':00+08:00')
  const date=String(input.date),start=String(input.start),end=String(input.end)
  if(!title||!(at(date,end)>at(date,start)))throw new Error('请核对课程名称和起止时间。')
  const first=midnight(date)
  const school=almanac(ctx).terms.find(t=>t.id===name)
  for(let i=0;i<count;i++){
    const planned=local(first+7*i*86400000).slice(0,10)
    const days=count>1&&input.calendar!==false?school?.days??[]:[]
    const actual=days.find(d=>d.from===planned)?.date??planned
    const off=actual===planned?days.find(d=>d.date===actual)?.name:undefined
    const item:RecordItem={kind:'course',term:term.id,semester:old?.semester||name,
      uid:old?.uid??'local:'+randomUUID(),ref:old?.ref??randomUUID(),title,
      start:at(actual,start),end:at(actual,end),place:String(input.place??'').trim(),
      teacher:String(input.teacher??'').trim(),slots:'',week:actual!==planned?'调休，原 '+planned:'',seat:'',session:'',
      minutes:old?.minutes??0,updated:Date.now(),locked:!!old&&!old.uid.startsWith('local:'),
      ...off?{holiday:off}:{}}
    if(item.minutes)schedule(ctx,item)
    await save(ctx,item)
  }
  ctx.data.active=term.id
  return finishCourseEdit(ctx,term,old?0:count)
}
async function manageCourse(input:Data,ctx:Context){
  check(input,ctx)
  const row=await get(ctx,String(input.ref))
  if(!row||row.kind!=='course')throw new Error('课程已移除。')
  const term=status(ctx).terms.find(t=>t.id===row.term)!
  if(input.op==='delete'){
    if(!row.uid.startsWith('local:'))throw new Error('同步课程请使用单次停课。')
    if(row.minutes)ctx.cancelReminder!(row.ref)
    await ctx.db!.remove('occurrences',row.term+'/'+row.ref)
    return finishCourseEdit(ctx,term,-1)
  }
  if(input.op==='cancel'){
    row.cancelled=true
    if(row.minutes)schedule(ctx,row)
  }else if(input.op==='restore'){
    row.cancelled=false
    if(row.holiday){delete row.holiday;row.locked=!row.uid.startsWith('local:')}
  }else row.locked=input.op==='lock'
  row.updated=Date.now()
  await save(ctx,row)
  return finishCourseEdit(ctx,term)
}
export const resources:Backend['resources']={
  sources:(_,ctx)=>status(ctx),
  almanac:(_,ctx)=>almanac(ctx),
  async campus(_,ctx){
    const {items,now}=await query({},ctx,'today'),s=board(ctx,online(ctx).connected)
    return {now,items,tasks:s.tasks.filter(t=>!t.done&&(!t.due||t.due>=now&&t.due<=now+7*86400000)).slice(0,30),
      notices:s.notices.slice(0,12).map(({body,...n})=>n)}
  },
  async courses(input,ctx){
    const term=findTerm(input,ctx)
    const items=(await records(ctx,term)).filter(r=>r.kind==='course').map(({uid,seat,...r})=>({...r,custom:uid.startsWith('local:')}))
    return {...status(ctx),active:term,items}
  },
  agenda:(input,ctx)=>query(input,ctx,'agenda'),
  exams:(input,ctx)=>query(input,ctx,'exams'),
  next:(input,ctx)=>query(input,ctx,'next'),
  today:(input,ctx)=>query(input,ctx,'today'),
  'upcoming-exams':(input,ctx)=>query(input,ctx,'upcoming-exams'),
  async detail({ref},ctx){
    const item=ref?await get(ctx,String(ref)):null
    if(!item||!activeClass(item)) return {...status(ctx),item:null}
    const {uid,locked,cancelled,holiday,...value}=visible(item,Date.now())
    return {...status(ctx),item:value,source:uid.startsWith('jw:')?'教务系统':uid.startsWith('local:')?'自定义课程':'上理教务日历'}
  },
  async 'preview-import'(input,ctx){return (await plan(input,ctx)).preview},
  connection:(_,ctx)=>connection(ctx),
  learning:(_,ctx)=>board(ctx,online(ctx).connected),
  async 'review-sync'(input,ctx){
    const batch=pending(ctx,input)
    return (await plan({name:batch.target.name,choices:input.choices??[]},ctx,batch.entries)).preview
  }
}
export const actions:Backend['actions']={
  connect:(_,ctx)=>connect(ctx),
  'sync-almanac':(_,ctx)=>syncAlmanac(ctx),
  'save-course':saveCourse,
  'manage-course':manageCourse,
  'auto-learning'(input,ctx){
    const s=current(ctx,input),src=input.source as Source
    if(input.enabled&&(!s.updated[src]||!online(ctx).connected))throw new Error('请先手动同步该平台。')
    ctx.data.learningAuto={...ctx.data.learningAuto as Data,[src]:!!input.enabled}
    return {revision:++s.revision}
  },
  'homework':(input,ctx)=>readHomework(input,ctx),
  'work-file':(input,ctx)=>readHomework(input,ctx,Number(input.index)),
  'link-courses':(input,ctx)=>pair(ctx,input),
  'work-reminder':(input,ctx)=>changeTask(ctx,input),
  'send-homework':(input,ctx)=>changeTask(ctx,input,ctx.emit),
  'clear-learning':(input,ctx)=>clearLearning(ctx,input),
  async 'sync-learning'(input,ctx){
    const s=current(ctx,input)
    const source=input.source as Source
    const feed=await learningRequest(ctx,(net,student)=>fetchFeed(net,student,source))
    merge(ctx,source,feed)
    return {revision:s.revision,...feed.notice?{notice:feed.notice}:{}}
  },
  async 'course-content'(input,ctx){
    const s=current(ctx,input),course=s.courses.find(c=>c.id===input.course)
    if(!course)throw new Error('课程已不在列表，请刷新。')
    const result=await learningRequest(ctx,(net,student)=>fetchCourse(net,student,course))
    if(result.notices)rememberNotices(ctx,course.id,result.notices)
    return {revision:s.revision,materials:result.materials}
  },
  async 'query-academic'(input,ctx){
    try{
      const {network,student}=await verified(ctx)
      return await academic(network,student,input.section as Section)
    }catch(e){
      const err=safeError(e)
      if(!err.pause)throw new Error(err.message)
      reset(ctx)
      return {time:Date.now(),grades:[],credits:[],ranks:[],notice:err.message}
    }
  },
  async disconnect(_,ctx){
    if(!ctx.network)throw new Error('离线预览不可连接教务')
    await ctx.network.clearSession(session)
    reset(ctx)
    return connection(ctx)
  },
  'sync-term':(input,ctx)=>stage(input,ctx),
  'apply-sync':(input,ctx)=>confirmSync(input,ctx),
  'dismiss-sync'(input,ctx){
    pending(ctx,input)
    delete ctx.data.pending
    return connection(ctx)
  },
  'auto-sync'(input,ctx){
    const kind=input.kind as Module
    const cfg=online(ctx)[kind]
    if(input.enabled && (!cfg?.target || !online(ctx).connected || input.confirmedAt!==cfg.lastSuccess))
      throw new Error('请先手动核对一次该模块的同步结果')
    if(cfg)cfg.auto=!!input.enabled
    return connection(ctx)
  },
  'apply-import':apply,
  'undo-import':undoImport,
  'set-reminder':reminder,
  'cancel-reminder':reminder,
  'select-term'(input,ctx){
    check(input,ctx)
    ctx.data.active=findTerm(input,ctx)
    touch(ctx)
    return {active:ctx.data.active}
  },
  async 'clear-term'(input,ctx){
    check(input,ctx)
    const term=findTerm(input,ctx),{terms,active}=status(ctx)
    const rows=await records(ctx,term)
    if(rows.filter(r=>visible(r,Date.now()).minutes).length>32) throw new Error('请先取消部分提醒，单次最多取消 32 项')
    for(const row of rows){
      if(visible(row,Date.now()).minutes) ctx.cancelReminder!(row.ref)
      await ctx.db!.remove('occurrences',term+'/'+row.ref)
    }
    const rest=terms.filter(t=>t.id!==term)
    ctx.data.terms=rest
    ctx.data.active=term===active?rest[0]?.id??'':active
    const net=online(ctx)
    for(const kind of ['course','exam'] as const)if(net[kind]?.target.name===terms.find(t=>t.id===term)?.name)delete net[kind]
    delete ctx.data.pending
    if(!rest.length)reset(ctx)
    await discardUndo(ctx)
    touch(ctx)
    return {written:rows.length}
  }
}

type Subscription={target:Target;auto:boolean;lastSuccess:number;note:string}
type Account={connected:boolean;sessionScope?:'calendar';owner?:string;salt?:string;course?:Subscription;exam?:Subscription}
type Batch={id:string;target:Target;entries:Entry[];unscheduled:number;revision:number}
function online(ctx:Context){
  const net=(ctx.data.online??={connected:false}) as Account
  // Senter drops prior credentials and cookies on this change of network purpose.
  if(net.connected && net.sessionScope!=='calendar'){
    net.connected=false
    if(net.course)net.course.auto=false
    if(net.exam)net.exam.auto=false
  }
  return net
}
function bound(ctx:Context){
  const learning=ctx.data.learning as {updated:Record<string,number>}|undefined
  return status(ctx).terms.length || learning?.updated.tron || learning?.updated.cx
}
function reset(ctx:Context){
  delete ctx.data.learningAuto
  const old=online(ctx)
  ctx.data.online={connected:false}
  if(bound(ctx) && old.owner && old.salt){
    ctx.data.online={connected:false,owner:old.owner,salt:old.salt}
  }
  delete ctx.data.pending
}
function connection(ctx:Context){
  const {connected,course,exam}=online(ctx)
  const batch=ctx.data.pending as Batch|undefined
  const {terms,revision,active}=status(ctx)
  return {connected,course:course??null,exam:exam??null,terms,active,revision,
    pending:batch?{id:batch.id,target:batch.target,revision:batch.revision,count:batch.entries.length,
      unscheduled:batch.unscheduled}:null}
}
function pending(ctx:Context,input:Data){
  const batch=ctx.data.pending as Batch|undefined
  if(!batch || batch.id!==input.id)throw new Error('预览已失效，请重新同步。')
  return batch
}
async function connect(ctx:Context){
  const net=online(ctx)
  if(!ctx.network)throw new Error('离线预览不支持登录。')
  if(net.connected)throw new Error('如需重新登录，请先断开连接。')
  try{
    const salt=net.salt??randomUUID()
    const {owner}=await authenticate(ctx.network,salt)
    if(net.owner && owner!==net.owner && bound(ctx))stop('登录账号与本地绑定账号不符，请使用原账号。')
    ctx.data.online={connected:true,salt,owner,sessionScope:'calendar'}
    delete ctx.data.pending
    return connection(ctx)
  }catch(e){
    await ctx.network.clearSession(session).catch(()=>{})
    throw new Error(safeError(e).message)
  }
}
async function verified(ctx:Context){
  const net=online(ctx)
  if(!net.connected||!ctx.network||!net.salt||!net.owner)stop('请先连接教务系统。')
  const {student,owner}=await identity(ctx.network,net.salt)
  if(owner!==net.owner)stop('当前教务身份不符，请重新连接。')
  return {network:ctx.network,student}
}
async function learningRequest<T>(ctx:Context,run:(net:NonNullable<Context['network']>,student:string)=>Promise<T>){
  try{
    const {network,student}=await verified(ctx)
    return await run(network,student)
  }catch(e){throw new Error(safeError(e).message)}
}
async function readHomework(input:Data,ctx:Context,index?:number){
  const s=current(ctx,input),task=s.tasks.find(t=>t.id===input.id)
  const course=s.courses.find(c=>c.id===(task?.course??input.course))
  if(!task&&(!course?.id.startsWith('tron:')||!/^tron:\d+$/.test(String(input.id))))throw new Error('作业已不在列表，请刷新。')
  return learningRequest(ctx,(net,student)=>homework(net,student,String(input.id),course,index,!task))
}
async function fetchModule(ctx:Context,target:Target){
  const {network,student}=await verified(ctx)
  return download(network,resolveCalendar(target,almanac(ctx).terms),student)
}
async function stage(input:Data,ctx:Context){
  const target:Target={name:termName(input.name),year:Number(input.year),term:input.term as 1|2,
    kind:input.kind as Module,monday:input.kind==='course'?String(input.monday??''):''}
  const match=/^(\d{4})[-~](\d{4})\D*([12])$/.exec(target.name.replace(/学期$/,''))
  if(match && [match[1],match[2],match[3]].join('-')!==code(target))throw new Error('学期名称与查询条件不一致。')
  if(ctx.data.pending)throw new Error('请先确认或放弃上一批预览。')
  try{
    if(target.kind==='course'){
      if(input.moves)target.moves=input.moves as Target['moves']
      if(input.autoCalendar===false)target.autoCalendar=false
      const resolved=resolveCalendar(target,almanac(ctx).terms)
      target.monday=resolved.monday
      calendarRules(resolved)
    }else if(input.moves)throw new Error('考试日期以教务系统为准，无需设置调休。')
    const result=await fetchModule(ctx,target)
    if(!result.entries.length) return {...connection(ctx),notice:'没有可排定的记录，原数据未变。'}
    ctx.data.pending={...result,target,id:randomUUID(),revision:status(ctx).revision}
    return connection(ctx)
  }catch(e){
    const err=safeError(e)
    if(err.pause){
      reset(ctx)
      return {...connection(ctx),notice:err.message}
    }
    throw new Error(err.message)
  }
}
async function confirmSync(input:Data,ctx:Context){
  const batch=pending(ctx,input)
  check(batch,ctx)
  const {target,entries}=batch
  const result=await apply({revision:batch.revision,name:target.name,choices:input.choices??[]},ctx,entries)
  const net=online(ctx)
  net[target.kind]={target,auto:false,lastSuccess:Date.now(),note:'手动核对完成'}
  delete ctx.data.pending
  return result
}

async function refresh(ctx:Context,kind:Module){
  const net=online(ctx),cfg=net[kind]
  if(!cfg?.auto || !net.connected || ctx.data.pending)return []
  const {target}=cfg
  const title=kind==='course'?'课表':'考试'
  function pause(reason:string){
    cfg!.auto=false
    cfg!.note=reason
    return [{type:'sync',title:title+'自动刷新已暂停',body:reason,page:'online'}]
  }
  if(!status(ctx).terms.some(t=>t.name===target.name))return pause('当前学期已移除。')
  let result
  try{
    result=await fetchModule(ctx,target)
  }catch(e){
    const err=safeError(e)
    if(err.pause){
      reset(ctx)
      return [{type:'sync',title:'请重新连接教务系统',body:err.message,page:'online'}]
    }
    throw new Error(err.message)
  }
  if(!result.entries.length)return pause('没有取得已排定记录，已保留原数据。')
  const input={revision:status(ctx).revision,name:target.name}
  const {preview}=await plan(input,ctx,result.entries)
  if(preview.blocked||preview.missing||preview.conflicts || preview.duplicates ||
      preview.rows.some(row=>row.changedFields.some(key=>['开始时间','结束时间','名称'].includes(key))))
    return pause('存在缺失、冲突或改期，请手动核对。')
  const {written}=await apply(input,ctx,result.entries,true)
  cfg.lastSuccess=Date.now()
  cfg.note=written?'已更新 '+written+' 项':'没有变化'
  return written?[{type:'sync',title:title+'已更新',body:cfg.note,page:'online'}]:[]
}

async function refreshLearning(ctx:Context,src:Source){
  const auto=ctx.data.learningAuto as Data|undefined
  if(!auto?.[src]||!online(ctx).connected)return []
  const s=state(ctx),title=src==='tron'?'一网畅学':'超星'
  const previous=new Map(s.tasks.map(t=>[t.id,t.due]))
  let feed
  try{
    const {network,student}=await verified(ctx)
    feed=await fetchFeed(network,student,src)
  }catch(e){
    const err=safeError(e)
    if(err.pause)reset(ctx)
    else auto[src]=false
    s.revision++
    return [{type:'sync',title:title+'自动刷新已暂停',body:err.message,page:'learning'}]
  }
  merge(ctx,src,feed)
  const changed=s.tasks.filter(t=>t.id.startsWith(src+':')&&!t.done&&previous.get(t.id)!==t.due)
  return changed.length?[{type:'sync',title:title+'作业更新',body:changed.length+' 项新增或改期',page:'learning'}]:[]
}
export const jobs:Backend['jobs']={
  'refresh-tron':(_,ctx)=>refreshLearning(ctx,'tron'),
  'refresh-cx':(_,ctx)=>refreshLearning(ctx,'cx'),
  async 'refresh-calendar'(_,ctx){
    if(!online(ctx).course?.auto||!online(ctx).connected||Date.now()-almanac(ctx).updated<86400000)return []
    await syncAlmanac(ctx)
    return []
  },
  'refresh-course':(_,ctx)=>refresh(ctx,'course'),
  'refresh-exam':(_,ctx)=>refresh(ctx,'exam')
}
