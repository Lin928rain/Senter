import {DomUtils,parseDocument} from 'htmlparser2'
import {fail,object,field,type Row} from './portal.ts'
import type {Course,Work,Notice,Material} from './learning-model.ts'

export function rows(value:unknown){
  if(!Array.isArray(value))fail('课程平台返回的列表格式异常，已保留上次数据。')
  return value.map(object)
}
function key(id:string){
  if(!/^[0-9]{1,24}$/.test(id)||id==='0')fail('课程平台缺少有效编号，已保留上次数据。')
  return id
}
const clean=(s:string)=>s.replace(/\s+/g,' ').trim()
function title(s:string){
  if(!clean(s))fail('课程平台缺少标题，已保留上次数据。')
  return clean(s).slice(0,200)
}
function plain(raw:string){
  const doc=parseDocument(raw)
  for(const el of DomUtils.findAll(n=>['script','style','noscript'].includes(n.name),doc.children))DomUtils.removeElement(el)
  return clean(DomUtils.textContent(doc)).slice(0,1200)
}
export function deadline(raw:string):number|null{
  if(!raw)return null
  if(/^\d{10}(\d{3})?$/.test(raw))return +raw*(raw.length===10?1000:1)
  // Only absolute dates with a time can drive reminders. Unzoned times are in Shanghai.
  const times=[...raw.matchAll(/(\d{4})[-/.年](\d\d?)[-/.月](\d\d?)日?[T\s]+(\d\d?):(\d\d)(?::(\d\d))?(?:\.\d+)?(Z|[+-]\d\d:?\d\d)?/g)]
  const m=times.at(-1)
  if(!m)return null
  const stamp=m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0')+'T'+m[4].padStart(2,'0')+':'+m[5]+':'+(m[6]||'00')
  const utc=Date.parse(stamp+'Z')
  if(!Number.isFinite(utc)||new Date(utc).toISOString().slice(0,19)!==stamp)return null
  const ms=Date.parse(stamp+(m[7]||'+08:00').replace(/^([+-]\d\d)(\d\d)$/,'$1:$2'))
  return Number.isFinite(ms)?ms:null
}
export function tronCourses(data:Row):Course[]{
  return rows(data.courses).map(row=>{
    const courseId=key(field(row,'id'))
    return {id:'tron:'+courseId,courseId,name:title(field(row,'name')),classId:'',cpi:''}
  })
}
export function tronWork(data:Row):Work[]{
  return rows(data.todo_list).filter(r=>!field(r,'type')||/homework|assignment|exam|quiz|test|discussion|questionnaire/i.test(field(r,'type'))).map(row=>({
    id:'tron:'+key(field(row,'id')),title:title(field(row,'title')),course:'tron:'+key(field(row,'course_id')),
    due:deadline(field(row,'end_time')),done:row.is_submitted===true||row.completed===true
  }))
}
export function tronNotices(data:Row,course:string):Notice[]{
  return rows(data.bulletins).map(r=>({id:'tron:'+key(field(r,'id')),course,title:title(field(r,'title')||'课程公告'),
    time:deadline(field(r,'created_at')),body:plain(field(r,'content'))}))
}
export function tronMaterials(data:Row):Material[]{
  const kinds:Record<string,string>={material:'资料',online_video:'视频',lesson:'课程',homework:'作业',lecture_live:'直播',interaction:'互动'}
  return rows(data.activities).map(r=>{
    const files=rows(r.uploads??[]).map(u=>clean(field(u,'name','file_name')).slice(0,160)).filter(Boolean).slice(0,12)
    return {id:key(field(r,'id')),title:title(field(r,'title')||files[0]||'课程活动'),kind:kinds[field(r,'type')]||'课程活动',files}
  })
}
export function cxCourses(data:Row):Course[]{
  if(String(data.result)!=='1')fail('超星未返回课程，请重新连接。')
  return rows(data.channelList).flatMap(channel=>{
    if(!channel.content)return []
    const c=object(channel.content)
    if(!c.course&&!field(c,'name'))return []
    const classId=key(field(c,'id')),cpi=field(channel,'cpi')
    const list=c.course?rows(object(c.course).data??[]):[]
    return (list.length?list:[c]).map(row=>{
      const courseId=key(field(row,'id'))
      return {id:'cx:'+courseId+':'+classId,courseId,classId,cpi:/^\d+$/.test(cpi)?cpi:'',name:title(field(row,'name')||field(c,'name'))}
    })
  })
}
function matchCourse(courses:Course[],id:string,cls:string,name:string){
  const candidates=courses.filter(c=>id&&id!=='0'?c.courseId===id:c.name===name)
  return candidates.find(c=>cls&&c.classId===cls)?.id || (candidates.length===1?candidates[0].id:'')
}
export function cxWork(html:string,courses:Course[]):Work[]{
  const doc=parseDocument(html)
  const items=DomUtils.getElementsByTagName('li',doc.children)
  const result:Work[]=[]
  for(const el of items){
    const find=(re:RegExp)=>DomUtils.findOne(n=>re.test(n.attribs.class??''),el.children)
    const text=(re:RegExp)=>{const n=find(re);return n?clean(DomUtils.textContent(n)):''}
    const link=el.attribs.data||DomUtils.getElementsByTagName('a',el.children)[0]?.attribs.href||el.attribs.onclick||''
    const id=/(?:workid|taskrefid)=(\d+)/i.exec(link)?.[1]||el.attribs.id?.match(/\d+/)?.[0]
    const parent=el.parent && 'attribs' in el.parent?el.parent.attribs.class??'':''
    if(!/work-list/.test(parent)&&!/workid|taskrefid|gotask/i.test(link))continue
    const course=matchCourse(courses,/courseid=(\d+)/i.exec(link)?.[1]??'',/cla(?:ss|zz)id=(\d+)/i.exec(link)?.[1]??'',text(/course/).replace(/[《》]/g,''))
    const subject=text(/\b(title|item-title|overHidden2)\b/)||DomUtils.textContent(DomUtils.findOne(n=>['p','h3'].includes(n.name),el.children)??el)
    const status=text(/\b(status|state)\b/)
    const due=text(/\b(time|end-time|status-time|date)\b/)||el.attribs['aria-label']||DomUtils.textContent(el).split(/截止时间|截止日期/).slice(1).join(' ')
    result.push({id:'cx:'+key(id??''),course,title:title(subject),due:deadline(due),done:/已提交|已完成|已批阅|已评分/.test(status)})
  }
  if(!result.length&&!/stu-work-list|work-list|暂无作业|没有作业/.test(html))fail('超星作业列表无法识别，请先核对登录状态。')
  return result
}
export function cxNotices(data:Row,courses:Course[]):Notice[]{
  if(String(data.result)!=='1')fail('超星未返回公告列表。')
  return rows(object(data.notices).list).map(r=>({
    id:'cx:'+key(field(r,'id')),course:matchCourse(courses,field(r,'sourceId'),'',field(r,'sourceName')),
    title:title(field(r,'title')||'课程通知'),body:plain(field(r,'content')),time:deadline(field(r,'completeTime'))
  }))
}
export function cxMaterials(html:string):Material[]{
  const list=DomUtils.findAll(n=>/^cur\d+$/.test(n.attribs.id??'')&&/\bchapter_item\b/.test(n.attribs.class??''),parseDocument(html).children)
  if(!list.length&&!/chapter_unit|暂无章节/.test(html))fail('未识别到超星课程章节。')
  return list.map(n=>({id:n.attribs.id.slice(3),title:title(n.attribs.title||DomUtils.textContent(n)),kind:'章节',files:[]}))
}
