import type {Context,Data,JobEvent} from '@pc/plugin-sdk'
import type {Board,Course,Feed,Link,Source,Task,Notice} from './learning-model.ts'
import {label,sourceOf} from './learning-model.ts'
import {local} from './calendar.ts'
import {fail} from './portal.ts'

type State={courses:Course[];tasks:Task[];notices:Notice[];links:Link[];revision:number;updated:Record<Source,number>}
export function state(ctx:Context):State{
  return (ctx.data.learning??={revision:0,courses:[],tasks:[],notices:[],links:[],updated:{tron:0,cx:0}}) as State
}
export function board(ctx:Context,connected:boolean):Board{
  const s=state(ctx)
  return {...s,connected,...ctx.data.learningAuto?{auto:ctx.data.learningAuto as Partial<Record<Source,boolean>>}:{},courses:s.courses.map(({cpi,...c})=>c),
    tasks:s.tasks.map(t=>t.minutes&&t.due&&t.due-t.minutes*60000<=Date.now()?{...t,minutes:0}:t)
      .sort((a,b)=>Number(a.done)-Number(b.done)||(a.due??Infinity)-(b.due??Infinity)),
    notices:[...s.notices].sort((a,b)=>(b.time??0)-(a.time??0))}
}
function distinct<T extends {id:string}>(items:T[]){
  return [...new Map(items.map(item=>[item.id,item])).values()]
}
function schedule(ctx:Context,t:Task){
  const id='work-'+t.id.replace(/:/g,'-')
  const at=(t.due??0)-t.minutes*60000
  if(t.minutes&&!t.done&&at>Date.now()){
    ctx.remind!(id,new Date(at).toISOString(),{type:'assignment',title:'作业即将截止',
      body:label(t.id)+' · '+t.title+' · '+local(t.due!).slice(0,16).replace('T',' '),page:'learning',ref:t.id})
  }else{
    t.minutes=0
    ctx.cancelReminder!(id)
  }
}
export function merge(ctx:Context,source:Source,feed:Feed){
  const s=state(ctx)
  const other=(v:{id:string})=>sourceOf(v.id)!==source
  const courses=distinct(feed.courses)
  if(!courses.length&&s.courses.some(c=>!other(c)))fail('课程列表意外为空，保留上次数据。')
  if(courses.length>500||feed.work.length>1000||feed.notices.length>250)fail('记录过多，保留上次数据。')
  // Delivered reminders have no pending entry in the host.
  for(const t of s.tasks)if(t.minutes&&t.due&&t.due-t.minutes*60000<=Date.now())t.minutes=0
  const old=new Map(s.tasks.filter(t=>!other(t)).map(t=>[t.id,t]))
  const tasks=distinct(feed.work).map(row=>{
    const prev=old.get(row.id)
    old.delete(row.id)
    const task={...row,minutes:prev?.minutes??0,sent:prev?.sent??false}
    if(prev?.minutes&&(prev.due!==row.due||prev.title!==row.title||row.done))schedule(ctx,task)
    return task
  })
  for(const t of old.values())if(t.minutes)schedule(ctx,{...t,minutes:0})
  s.tasks=[...s.tasks.filter(other),...tasks]
  s.courses=[...s.courses.filter(other),...courses]
  const ids=new Set(courses.map(c=>c.id))
  s.links=s.links.filter(l=>ids.has(l[source]))
  // Tron announcements are requested per course, Chaoxing returns a combined feed.
  if(!feed.notice)s.notices=source==='tron'?s.notices.filter(n=>other(n)||ids.has(n.course)):[...s.notices.filter(other),...distinct(feed.notices)]
  s.updated[source]=feed.time
  s.revision++
}
export function rememberNotices(ctx:Context,course:string,notices:Notice[]){
  const s=state(ctx)
  s.notices=[...s.notices.filter(n=>n.course!==course),...distinct(notices)]
  if(s.notices.length>500)fail('公告过多，保留上次数据。')
  s.revision++
}
export function current(ctx:Context,input:Data){
  const s=state(ctx)
  if(input.revision!==s.revision)fail('课程数据已更新，请刷新后操作。')
  return s
}
export function pair(ctx:Context,input:Data){
  const s=current(ctx,input)
  const tron=String(input.tron),cx=String(input.cx)
  if(!s.courses.some(c=>c.id===tron&&sourceOf(c.id)==='tron')||!s.courses.some(c=>c.id===cx&&sourceOf(c.id)==='cx'))
    fail('请选择两个平台的课程。')
  const match=s.links.find(l=>l.tron===tron||l.cx===cx)
  if(input.link){
    if(match)fail('该课程已绑定，请先解绑。')
    s.links.push({tron,cx})
  }else{
    if(!match||match.tron!==tron||match.cx!==cx)fail('课程绑定已变化。')
    s.links=s.links.filter(l=>l!==match)
  }
  return {revision:++s.revision}
}
export function changeTask(ctx:Context,input:Data,emit?:(event:JobEvent)=>void){
  const s=current(ctx,input),t=s.tasks.find(t=>t.id===input.id)
  if(!t||t.done)fail('作业已完成或已不在列表。')
  if(emit){
    if(t.sent&&!input.resend)fail('已发送过这项作业。')
    const due=t.due?' · '+local(t.due).slice(0,16).replace('T',' ')+' 截止':''
    const course=s.courses.find(c=>c.id===t.course)
    emit({type:'send-homework',title:t.title.slice(0,130)+due,body:(course?.name||label(t.id)).slice(0,48),ref:t.id})
    t.sent=true
  }else{
    const minutes=Number(input.minutes)
    if(minutes&&(!t.due||t.due-minutes*60000<=Date.now()))fail('提醒时间已过或截止时间未公布。')
    if(minutes&&!(t.minutes&&t.due&&t.due-t.minutes*60000>Date.now())&&s.tasks.filter(a=>a.minutes&&a.due&&a.due-a.minutes*60000>Date.now()).length>=32)
      fail('已设置 32 个作业提醒，请先取消部分提醒。')
    t.minutes=minutes
    schedule(ctx,t)
  }
  return {revision:++s.revision}
}
export function clearLearning(ctx:Context,input:Data){
  const s=current(ctx,input)
  for(const t of s.tasks)if(t.minutes&&t.due&&t.due-t.minutes*60000>Date.now())schedule(ctx,{...t,minutes:0})
  delete ctx.data.learningAuto
  delete ctx.data.learning
  const empty=state(ctx)
  empty.revision=s.revision+1
  return {revision:empty.revision}
}
