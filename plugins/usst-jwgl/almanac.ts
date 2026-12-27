import {day,local,monday} from './calendar.ts'
import type {Context} from '@pc/plugin-sdk'
import {object,fail,type Target} from './portal.ts'

export type SchoolTerm={id:string;start:string;weeks:number;days:{date:string;name:string;from:string}[]}
export const calendarUrl='https://raw.githubusercontent.com/BigSilverFish/usst-jwgl-client/main/app_config.json'
const date=(ms:number)=>local(ms).slice(0,10)
export function midnight(raw:string){
  const ms=Date.parse(raw+'T00:00:00+08:00')
  if(!Number.isFinite(ms)||date(ms)!==raw)fail('校历日期不正确。')
  return ms
}
export function parseTerms(json:unknown):SchoolTerm[]{
  const data=object(json)
  if(!Array.isArray(data.semesters)||!data.semesters.length||data.semesters.length>60||
    !Array.isArray(data.adjustments)||data.adjustments.length>500)fail('校历格式无法识别。')
  const terms=new Map<string,SchoolTerm>()
  for(const item of data.semesters){
    const r=object(item),id=String(r.semester_id),start=String(r.start_date),weeks=Number(r.max_week)
    const [year,end,n]=id.split('-').map(Number)
    const ms=midnight(start)
    if(!/^\d{4}-\d{4}-[12]$/.test(id)||end!==year+1||!start.startsWith(String(year+n-1)+'-')||
      monday(ms)!==ms||!Number.isInteger(weeks)||weeks<1||weeks>30||terms.has(id))fail('校历学期信息异常。')
    terms.set(id,{id,start,weeks,days:[]})
  }
  for(const item of data.adjustments){
    const r=object(item),t=terms.get(String(r.semester_id))
    if(!t)continue
    const name=String(r.name||'校历调整').slice(0,60)
    const first=midnight(t.start)
    function add(at:number,from=''){
      if(at<first-7*day||at>=first+210*day||t!.days.length>=100)fail('校历日期超出学期范围。')
      const value=date(at)
      if(t!.days.some(d=>d.date===value||from&&d.from===from))fail('校历中有重复的调休日期。')
      t!.days.push({date:value,name,from})
    }
    if(r.type==='SWAP_WEEKDAY'){
      const w=Number(r.target_week),d=Number(r.target_weekday)
      if(!Number.isInteger(w)||!Number.isInteger(d)||w<1||w>t.weeks||d<1||d>7)fail('补课周次或星期无效。')
      add(midnight(String(r.date)),date(first+((w-1)*7+d-1)*day))
    }else if(r.type==='HOLIDAY_OFF'){
      if(Array.isArray(r.dates))for(const value of r.dates)add(midnight(String(value)))
      else{
        const range=object(r.date_range),a=midnight(String(range.start)),b=midnight(String(range.end))
        if(a>b||b-a>60*day)fail('假期起止日期异常。')
        for(let at=a;at<=b;at+=day)add(at)
      }
    }else fail('出现尚未支持的校历规则，保留原校历。')
  }
  for(const t of terms.values())t.days.sort((a,b)=>a.date.localeCompare(b.date))
  return [...terms.values()].sort((a,b)=>b.start.localeCompare(a.start))
}
// Semester dates and schedule facts from the upstream app_config.json at bcb9bb1.
export const bundled=parseTerms({
  semesters:['2027-02-22','2026-09-07','2026-03-02','2025-09-08','2025-02-17','2024-09-02','2024-02-26','2023-08-28'].map(start_date=>{
    const y=Number(start_date.slice(0,4)),spring=+start_date.slice(5,7)<7
    return {semester_id:spring?(y-1)+'-'+y+'-2':y+'-'+(y+1)+'-1',start_date,max_week:20}
  }),
  adjustments:[
    {name:'中秋节',type:'HOLIDAY_OFF',dates:['2026-09-25']},
    {name:'国庆节',type:'HOLIDAY_OFF',date_range:{start:'2026-10-01',end:'2026-10-07'}},
    {name:'国庆调休',type:'SWAP_WEEKDAY',date:'2026-10-10',target_week:5,target_weekday:3},
    {name:'元旦节',type:'HOLIDAY_OFF',dates:['2027-01-01']}
  ].map(r=>({...r,semester_id:'2026-2027-1'}))
})
export function almanac(ctx:Context){
  return {terms:(ctx.data.schoolTerms as SchoolTerm[]|undefined)??bundled,updated:Number(ctx.data.calendarTime??0)}
}
export async function syncAlmanac(ctx:Context){
  if(!ctx.network)fail('离线模式无法更新校历。')
  try{
    const res=await ctx.network.request({url:calendarUrl,timeoutMs:7000,redirect:'error'})
    if(res.status!==200)throw Error()
    const fresh=parseTerms(JSON.parse(res.body))
    const kept=almanac(ctx).terms.filter(old=>!fresh.some(t=>t.id===old.id))
    ctx.data.schoolTerms=[...fresh,...kept].sort((a,b)=>b.start.localeCompare(a.start)).slice(0,60)
    ctx.data.calendarTime=Date.now()
  }catch{fail('校历更新失败，已保留原校历。')}
  return almanac(ctx)
}

export function resolveCalendar(t:Target,terms:SchoolTerm[]):Target{
  if(t.kind!=='course'||t.autoCalendar===false)return t
  const term=terms.find(v=>v.id===t.year+'-'+(t.year+1)+'-'+t.term)
  if(!term||t.monday&&term.start!==t.monday)return t
  const moves=[...t.moves??[]]
  const off:Record<string,string>={}
  for(const d of term.days){
    if(d.from){
      if(!moves.some(m=>m.from===d.from||m.to===d.date)){
        moves.push({from:d.from,to:d.date})
        off[d.date]=d.name+' · 改上 '+d.from+' 的课'
      }
    }else off[d.date]=d.name
  }
  return {...t,monday:term.start,off,moves}
}
