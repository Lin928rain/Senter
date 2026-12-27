import type {Network} from '@pc/plugin-sdk'
import {day,local,monday,type Entry} from './calendar.ts'
import {fail,field,fetchRows,type Target,type Row} from './portal.ts'

const legacy=['08:00','08:50','09:55','10:45','11:35','13:15','14:05','15:05','15:55','18:00','18:50','19:40']
const modern=['08:00','08:45','09:45','10:30','11:15','13:00','13:45','14:45','15:30','16:15','18:00','18:45','19:30']
export const code=(t:Target)=>t.year+'-'+(t.year+1)+'-'+t.term
export function firstMonday(t:Target){
  const start=Date.parse(t.monday+'T00:00:00+08:00')
  const year=t.year+t.term-1
  if(!Number.isFinite(start)||local(start).slice(0,10)!==t.monday||monday(start)!==start||
    !t.monday.startsWith(String(year)+'-') || (t.term===1?+t.monday.slice(5,7)<7:+t.monday.slice(5,7)>7))
    fail('请核对所选学期的首周周一。')
  return start
}
export function calendarRules(t:Target){
  const first=firstMonday(t)
  const original=new Set<string>()
  for(const {from,to} of t.moves??[]){
    for(const date of [from,to]){
      const ms=Date.parse(date+'T00:00:00+08:00')
      if(!Number.isFinite(ms)||local(ms).slice(0,10)!==date||ms<first-7*day||ms>=first+210*day)
        fail('调休日期无效或不在本学期范围内。')
    }
    if(from===to||original.has(from))fail('请检查重复的原上课日或相同的调休日期。')
    original.add(from)
  }
}
export function weeks(raw:string){
  const list=new Set<number>()
  for(const part of raw.split(/[,，、]/)){
    const match=/^(\d{1,2})(?:[-~至](\d{1,2}))?(单|双)?$/.exec(part.replace(/[第周()（）\s]/g,''))
    if(!match)fail('无法识别教学周次，请用日历导入。')
    const a=Number(match[1]),b=Number(match[2]||a)
    if(a<1||b<a||b>30)fail('教务返回的周次超出范围。')
    for(let i=a;i<=b;i++)if(!match[3] || i%2===(match[3]==='单'?1:0))list.add(i)
  }
  if(!list.size)fail('教学周次为空。')
  return [...list]
}
function check(e:Entry){
  if(!e.title||!Number.isFinite(e.start)||!(e.end>e.start)||
    Object.values(e).some(x=>typeof x==='string' && (x.length>200||/[\x00-\x1f]/.test(x))))
    fail('教务记录缺少有效的标题、时间或其他字段。')
  return e
}
function course(row:Row,t:Target,weekday:number,period:string,weekText:string,place:string,teacher:string){
  const nodes=t.year<2026?legacy:modern
  const match=/^(\d{1,2})(?:-(\d{1,2}))?$/.exec(period)
  const a=Number(match?.[1]),b=Number(match?.[2]||a)
  if(!Number.isInteger(weekday)||weekday<1||weekday>7||!nodes[a-1]||!nodes[b-1]||b<a)
    fail('请核对课表的星期与节次。')
  const title=field(row,'kcmc'),key=field(row,'kch','kch_id')||title
  const first=firstMonday(t)
  return weeks(weekText).map(w=>{
    const planned=local(first+((w-1)*7+weekday-1)*day).slice(0,10)
    const date=t.moves?.find(m=>m.from===planned)?.to??planned
    const at=(node:number)=>Date.parse(date+'T'+nodes[node-1]+':00+08:00')
    return check({kind:'course',uid:'jw:c:'+code(t)+':'+key+':'+w+':'+weekday+':'+a,
      start:at(a),end:at(b)+(nodes===legacy?45:40)*60000,slots:'第'+a+'-'+b+'节',week:'第'+w+'周'+(date===planned?'':' · 调休，原 '+planned),
      semester:code(t),title,place,teacher,seat:'',session:'',...date===planned&&t.off?.[planned]?{holiday:t.off[planned]}:{}})
  })
}
function parseExam(row:Row,t:Target){
  const text=field(row,'kssj','kssj_str')
  if(!text || /^(待定|未安排)$/.test(text))return []
  const m=/^(\d{4}-\d\d-\d\d)\s*[（(]?\s*(\d{1,2}:\d\d)\s*[-~至]\s*(\d{1,2}:\d\d)\s*[)）]?$/.exec(text)
  if(!m)fail('存在无法确认起止时间的考试，未保存本次结果。')
  const at=(hm:string)=>Date.parse(m[1]+'T'+hm.padStart(5,'0')+':00+08:00')
  const start=at(m[2]),end=at(m[3])
  if(!Number.isFinite(start)||!Number.isFinite(end)||local(start).slice(0,10)!==m[1]||local(end).slice(0,10)!==m[1])
    fail('考试日期无效。')
  const title=field(row,'kcmc'),key=field(row,'kch','kch_id')||title
  return [check({kind:'exam',uid:'jw:e:'+code(t)+':'+key+':'+start,start,end,semester:code(t),
    title,place:field(row,'cdmc','jsmc'),session:field(row,'ccmc','kccc'),seat:field(row,'zwh','zw'),
    week:'',teacher:'',slots:''})]
}

function parseFast(row:Row,t:Target){
  const times=field(row,'sksj').split(/[;；\n]/).map(s=>s.trim()).filter(Boolean)
  const places=field(row,'jxdd').split(/[;；\n]/)
  const info=field(row,'jsxx').split('/')
  return times.flatMap((time,i)=>{
    const match=/(?:星期|周)([一二三四五六日天])\s*第?(\d+(?:-\d+)?)节\s*\{([^}]+)\}/.exec(time)
    if(!match)fail('快速课表格式无法识别。')
    return course(row,t,'一二三四五六日'.indexOf(match[1].replace('天','日'))+1,match[2],match[3],
      (places[i]??places[0]).trim(),(info[1]??info[0]).trim())
  })
}
export function normalize(rows:Row[],t:Target,mode:'fast'|'standard'|'exam'){
  if(mode!=='exam')calendarRules(t)
  const entries:Entry[]=[]
  let unscheduled=0
  for(const row of rows){
    if(!field(row,'kcmc'))fail('教务返回的记录缺少科目。')
    const list=mode==='exam'?parseExam(row,t):mode==='fast'?parseFast(row,t):
      !field(row,'jcs')&&!field(row,'zcd')?[]:
        course(row,t,+field(row,'xqj'),field(row,'jcs'),field(row,'zcd'),field(row,'cdmc'),field(row,'xm'))
    if(!list.length)unscheduled++
    entries.push(...list)
    if(entries.length>400)fail('单次超过 400 项，请改用分批导入。')
  }
  return {entries,unscheduled}
}
export async function download(network:Network,t:Target,student:string){
  if(t.kind==='course'){
    firstMonday(t)
    const rows=await fetchRows(network,t,student,'fast')
    if(rows.length){
      try{
        const fast=normalize(rows,t,'fast')
        if(fast.entries.length)return fast
      }catch{
        // A different display format may still have a structured standard timetable.
      }
    }
    return normalize(await fetchRows(network,t,student,'standard'),t,'standard')
  }
  return normalize(await fetchRows(network,t,student,'exam'),t,'exam')
}
