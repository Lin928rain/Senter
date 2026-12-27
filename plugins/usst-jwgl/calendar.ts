export const day = 86400000
export function local(ms:number) {
  return new Date(ms+8*3600000).toISOString().slice(0,19)
}
export function monday(ms:number) {
  const midnight = Date.parse(local(ms).slice(0,10)+'T00:00:00+08:00')
  return midnight - (new Date(midnight+8*3600000).getUTCDay()+6)%7*day
}
export type Entry = {
  holiday?:string;uid:string; kind:'course'|'exam'; title:string; place:string; start:number; end:number
  teacher:string; slots:string; week:string; semester:string; seat:string; session:string
}
export type RecordItem = Entry & {locked?:boolean;cancelled?:boolean;ref:string; term:string; updated:number; minutes:number}
export type Summary = Omit<RecordItem,'uid'|'seat'>
export type Term = {name:string; id:string; updated:number; count:number}
export type Status = {
  revision:number; active:string; terms:Term[]
  undo:{term:string; count:number}|null
}
export type Overview = Status & {
  now:number; items:Summary[]; courseCount:number; examCount:number; conflicts:string[]
  coverage:Record<Entry['kind'],{start:number;end:number}|null>
}
export type Candidate = Pick<RecordItem,'ref'|'title'|'place'|'start'|'end'>
export type Diff = {
  index:number; title:string; start:number; end:number; place:string
  skipped?:string;mode:'add'|'change'|'review'|'same'; candidates:Candidate[]; changedFields:string[]
}
export type Preview = {
  revision:number; kind:Entry['kind']; semester:string; rows:Diff[]; missing:number
  duplicates:number; conflicts:number; reminderChanges:number; blocked:string
}

function stamp(key:string,value:string) {
  const match=/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(Z?)$/.exec(value)
  if (!match || (match[7] ? key.includes(';') : !/^DT(?:START|END);TZID=Asia\/Shanghai$/i.test(key)))
    throw new Error('时间须为上海时间或 UTC')
  const [,y,m,d,h,i,s,z]=match
  const iso=y+'-'+m+'-'+d+'T'+h+':'+i+':'+s
  const ms=Date.parse(iso+'Z')
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0,19)!==iso || +y<2000 || +y>2200)
    throw new Error('日期或时刻无效')
  return ms-(z?0:8*3600000)
}
function decode(value:string) {
  return value.replace(/\\([\\;,nN])/g,(_,c:string)=>c==='n'||c==='N'?'\n':c).trim()
}
function parseEvent(fields:Map<string,[string,string]>):Entry {
  const get=(key:string)=>decode(fields.get(key)?.[1]??'')
  const time=(name:string)=>{
    const field=fields.get(name)
    if(!field) throw new Error('缺少 '+name)
    return stamp(...field)
  }
  const uid=get('UID')
  const kind=uid.startsWith('exam_')?'exam':'course'
  const summary=get('SUMMARY')
  if(!/^(course|exam)_.+@usst\.jwgl$/.test(uid) || (kind==='exam')!==summary.startsWith('【考试】'))
    throw new Error('无法识别上理教务事件类型或编号')
  const title=summary.replace(/^【考试】/,'').trim()
  if(!title) throw new Error('缺少名称')
  const start=time('DTSTART'),end=time('DTEND')
  if(end<=start || end-start>day) throw new Error('请检查起止时间')
  const labels=new Map<string,string>()
  for(const line of get('DESCRIPTION').split('\n')){
    const m=/^([^:：]+)[:：]\s*(.*)$/.exec(line)
    if(m) labels.set(m[1].trim(),m[2].trim())
  }
  const location=get('LOCATION')
  const seat=/\s*\(座位号[:：]\s*([^)]*)\)$/
  const entry:Entry={uid,kind,title,start,end,
    place:kind==='exam'?(labels.get('考场')||location.replace(seat,'').trim()):location,
    seat:kind==='exam'?(labels.get('座位号')||location.match(seat)?.[1]||''):'',
    session:labels.get('场次')??'',teacher:labels.get('教师')??'',slots:labels.get('节次')??'',
    week:labels.get('周次')??'',semester:labels.get('学期')??''}
  for(const value of Object.values(entry)){
    if(typeof value==='string' && (value.length>200 || /[\x00-\x1f]/.test(value))) throw new Error('字段过长或包含控制符')
  }
  return entry
}

// Only the upstream single-occurrence format is supported. Never run alarms or follow URLs.
export function parseCalendar(text:string) {
  if(!text || text.length>512*1024 || encodeURIComponent(text).replace(/%../g,'x').length>512*1024)
    throw new Error('文件为空或超过 512 KiB，请分学期导出')
  const stack:string[]=[], entries:Entry[]=[]
  const fields=new Map<string,[string,string]>()
  let closed=false
  const lines=text.replace(/^\uFEFF/,'').replace(/\r?\n[ \t]/g,'').split(/\r?\n/)
  for(const [i,line] of lines.entries()){
    if(!line) continue
    const pos=line.indexOf(':')
    const bad=()=>new Error('日历第 '+(i+1)+' 行结构不完整')
    if(pos<=0 || closed) throw bad()
    const key=line.slice(0,pos),name=key.split(';',1)[0].toUpperCase(),value=line.slice(pos+1)
    const parent=stack.at(-1)
    if(name==='BEGIN'){
      const allowed:Record<string,string[]>={root:['VCALENDAR'],VCALENDAR:['VEVENT','VTIMEZONE'],VTIMEZONE:['STANDARD','DAYLIGHT'],VEVENT:['VALARM']}
      if(!allowed[parent??'root']?.includes(value)) throw bad()
      stack.push(value)
      if(value==='VEVENT') fields.clear()
    }else if(name==='END'){
      if(stack.pop()!==value) throw bad()
      if(value==='VCALENDAR') closed=true
      if(value==='VEVENT'){
        if(entries.length===400) throw new Error('每批最多 400 项，请拆分文件')
        try { entries.push(parseEvent(fields)) }
        catch(e){throw new Error('第 '+(entries.length+1)+' 项 · '+(e as Error).message)}
      }
    }else if(!parent) throw bad()
    else if(parent==='VEVENT'){
      if(['RRULE','EXRULE','RDATE','EXDATE','RECURRENCE-ID','DURATION'].includes(name) || name==='STATUS' && value==='CANCELLED')
        throw new Error('第 '+(entries.length+1)+' 项含不支持的重复规则或取消状态')
      if(['UID','SUMMARY','DTSTART','DTEND','LOCATION','DESCRIPTION'].includes(name)){
        if(fields.has(name)) throw bad()
        fields.set(name,[key,value])
      }
    }
  }
  if(!closed || !entries.length) throw new Error('请使用原客户端导出的完整课表或考试日历')
  if(new Set(entries.map(e=>e.kind)).size!==1 || new Set(entries.map(e=>e.semester).filter(Boolean)).size>1)
    throw new Error('请分学期、分课表与考试导入')
  return entries
}

export function conflicts(items:Summary[]) {
  const refs=new Set<string>()
  let last:Summary|undefined
  for(const item of [...items].sort((a,b)=>a.start-b.start)){
    if(last && last.end>item.start){refs.add(last.ref);refs.add(item.ref)}
    if(!last || item.end>last.end) last=item
  }
  return [...refs]
}
export function nextItems(items:Summary[],now:number) {
  const active=items.filter(e=>e.start<=now && e.end>now)
  const next=items.find(e=>e.start>now)
  return next?[...active,next]:active
}
