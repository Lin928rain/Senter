import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposableSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildServer} from '../apps/server/app.ts'
import {bundle} from '../tools/bundle.ts'
import {API} from '../packages/protocol/index.ts'
import {calendar,course,exam} from './usst-fixtures.ts'
import {parseCalendar,local,nextItems} from '../plugins/usst-jwgl/calendar.ts'

const pkg=await bundle('plugins/usst-jwgl')
const name='2099-2100-1'
async function setup(t:TestContext){
  const dir=mkdtempDisposableSync(join(tmpdir(),'usst-test-'))
  let app=await buildServer({dataDir:dir.path})
  t.after(async()=>{await app.close();dir.remove()})
  const headers={'x-pc-client':'1'}
  const installed=await app.inject({method:'POST',url:API+'/packages/install',payload:pkg.zip,
    headers:{...headers,'content-type':'application/zip','x-pc-digest':pkg.bundle.digest}})
  assert.equal(installed.statusCode,200,installed.body.slice(0,180))
  async function req(path:string,payload?:object,code=200){
    const reply=await app.inject({method:payload?'POST':'GET',url:API+'/plugins/campus.usst/'+path,payload,
      headers:{...headers,'x-pc-confirm':'destructive'}})
    assert.equal(reply.statusCode,code,reply.body.slice(0,240))
    return payload?reply.json().result:reply.json()
  }
  return {
    read:(id:string,input={},code=200)=>req('resources/'+id,input,code),
    call:(id:string,input:object,code=200)=>req('actions/'+id,input,code),
    reminders:()=>req('reminders'),
    async events(){return (await app.inject({method:'GET',url:API+'/events',headers})).json()},
    async restart(){await app.close();app=await buildServer({dataDir:dir.path})}
  }
}

test('上理日历折行、转义、嵌套提醒、跨年及异常文件',()=>{
  const [a,b]=parseCalendar('\uFEFF'+calendar(course(),course(2,'A','21000114T094500','21000114T115500')).replaceAll('\n','\r\n'))
  assert.equal(a.title,'数据结构 1')
  assert.equal(a.teacher,'李老师,王老师')
  assert.equal(local(a.start),'2099-12-31T09:45:00')
  assert.equal(b.start-a.start,14*86400000)
  assert.equal(local(parseCalendar(calendar(exam()))[0].start),'2100-01-02T09:00:00')
  for(const bad of ['21000229T121000','21000102T300000','20010101T010000']){
    assert.throws(()=>parseCalendar(calendar(course(1,'a','20991231T094500',bad))))
  }
  for(const bad of [calendar(course()).replace('END:VCALENDAR',''),calendar(course(),exam()),
    calendar(course().replace('DTEND','RRULE:FREQ=DAILY\nDTEND')),calendar(course().replace('Asia/Shanghai:','Asia/Tokyo:')),
    calendar(...Array.from({length:401},()=>course()))]) assert.throws(()=>parseCalendar(bad))
  const rows=[a,b].map((e,i)=>({...e,ref:String(i),term:name,updated:0,minutes:0}))
  assert.deepEqual(nextItems(rows,a.start),rows)
  assert.deepEqual(nextItems(rows,a.end),rows.slice(1))
})

test('课表合并、区间冲突、失败不改库、跨学期切换与撤销',async t=>{
  const {read,call,restart,reminders}=await setup(t)
  assert.deepEqual(pkg.bundle.manifest.permissions,['storage','database','reminders','network','secrets'])
  assert.deepEqual(pkg.bundle.manifest.network?.origins,['https://jwgl.usst.edu.cn','https://ehall.usst.edu.cn','https://ids6.usst.edu.cn',
    'https://1906.usst.edu.cn','https://1906.usst.edu.cn:8600','https://tyrzfw.chaoxing.com','https://i.chaoxing.com',
    'https://passport2.chaoxing.com','https://mooc1-api.chaoxing.com','https://notice.chaoxing.com','https://mooc2-ans.chaoxing.com',
    'https://mooc1.chaoxing.com','https://contestyd.chaoxing.com','https://raw.githubusercontent.com'])
  const text=calendar(course(),course(2),course())
  const preview=await read('preview-import',{text,name})
  assert.equal(preview.conflicts,2)
  assert.equal(preview.duplicates,1)
  assert.equal((await read('agenda')).items.length,0)
  await call('apply-import',{text,name,revision:0})
  assert.deepEqual(await reminders(),[])
  const first=await read('agenda')
  assert.equal(first.items.length,2)
  assert.equal((await read('next')).items[0].ref,first.items[0].ref)
  assert.equal((await read('today')).items.length,0)
  assert.equal((await read('agenda',{from:'2099-12-31T11:55:00+08:00'})).items.length,0)
  assert.equal((await read('agenda',{to:'2099-12-31T09:45:00+08:00'})).items.length,0)
  await call('apply-import',{text:calendar(course(1,'B')),name,revision:0},422)
  await call('apply-import',{text:calendar(course(1,'B'),course(3).replace('DTEND','XXX')),name,revision:1},422)
  assert.equal((await read('sources')).revision,1)
  const update=calendar(course(1,'B'))
  assert.equal((await read('preview-import',{text:update,name})).missing,1)
  await call('apply-import',{text:update,name,revision:1})
  await restart()
  assert.equal((await read('agenda')).items.find((e:{title:string})=>e.title==='数据结构 1').place,'B')
  await call('undo-import',{revision:2})
  assert.deepEqual((await read('agenda')).items,first.items)
  await call('apply-import',{text,name:'第二学期',revision:3})
  const other=await read('agenda')
  assert.notEqual(other.active,first.active)
  await call('select-term',{term:first.active,revision:4})
  assert.deepEqual((await read('agenda')).items,first.items)
  await call('clear-term',{term:other.active,revision:5})
  assert.equal((await read('sources')).terms.length,1)
})

test('考试改期人工核对、座位隔离、提醒跟随并可撤销',async t=>{
  const {read,call,reminders}=await setup(t)
  await call('apply-import',{text:calendar(exam()),revision:0,name})
  const [item]=(await read('exams')).items
  assert.equal(item.place,'综合楼')
  assert.equal('seat' in item,false)
  assert.equal((await read('detail',{ref:item.ref})).item.seat,'18')
  assert.deepEqual((await read('upcoming-exams')).items,[item])
  await call('set-reminder',{ref:item.ref,minutes:30,revision:1})
  const original=await reminders()
  assert.equal(original[0].event.page,'detail')
  assert.equal(original[0].event.ref,item.ref)
  assert.equal(original[0].at,'2100-01-02T00:30:00.000Z')
  const data={name,text:calendar(exam('21000103')),revision:2}
  assert.equal((await read('preview-import',{text:data.text,name})).rows[0].mode,'review')
  await call('apply-import',data,422)
  await call('apply-import',{...data,choices:[item.ref]})
  assert.equal((await reminders())[0].at,'2100-01-03T00:30:00.000Z')
  await call('undo-import',{revision:3})
  assert.deepEqual(await reminders(),original)
  await call('cancel-reminder',{ref:item.ref,revision:4})
  assert.deepEqual(await reminders(),[])
})

test('单批 400 项分页读取、幂等重导和撤销',async t=>{
  const {read,call}=await setup(t)
  const text=calendar(...Array.from({length:400},(_,i)=>course(i)))
  assert.equal((await call('apply-import',{text,name,revision:0})).written,400)
  assert.equal((await read('agenda')).items.length,400)
  assert.equal((await call('apply-import',{text,name,revision:1})).written,0)
  await call('undo-import',{revision:1})
  assert.deepEqual((await read('agenda')).items,[])
})

test('今日安排与单次站内投递指向同一详情，清空后旧链接失效',async t=>{
  const {read,call,events,reminders}=await setup(t)
  const stamp=(ms:number)=>local(ms).replace(/[-:]/g,'')
  const start=Date.now()+64000
  const text=calendar(course(4,'南楼',stamp(start),stamp(start+5400000)))
  await call('apply-import',{name,text,revision:0})
  const [next]=(await read('next')).items
  if(local(Date.now()).slice(0,10)===local(start).slice(0,10))
    assert.deepEqual((await read('today')).items,[next])
  await call('set-reminder',{ref:next.ref,minutes:1,revision:1})
  const deadline=Date.now()+9000
  while(!(await events()).length && Date.now()<deadline) await new Promise(r=>setTimeout(r,200))
  const sent=await events()
  assert.equal(sent.length,1)
  assert.equal(sent[0].ref,next.ref)
  assert.equal(sent[0].page,'detail')
  assert.deepEqual(await reminders(),[])
  await call('clear-term',{term:next.term,revision:2})
  assert.equal((await read('detail',{ref:next.ref})).item,null)
})

test('上理 · 重复课程按校历停课、恢复与删除，停课时撤回提醒',async t=>{
  const {call,read,reminders}=await setup(t)
  const row={name:'2026-2027-1',title:'课程设计',date:'2026-09-24',start:'08:00',end:'09:30'}
  await call('save-course',{...row,revision:0,repeat:3})
  assert.equal((await read('agenda')).items.length,2)
  const {items}=await read('courses')
  assert.equal(items.length,3)
  assert.equal(items[1].holiday,'国庆节')
  await call('manage-course',{ref:items[1].ref,op:'restore',revision:1})
  assert.equal((await read('agenda')).items.length,3)
  await call('manage-course',{ref:items[1].ref,op:'delete',revision:2})
  assert.equal((await read('courses')).items.length,2)
  await call('save-course',{...row,revision:3,date:'2099-12-31'})
  const ref=(await read('agenda')).items[2].ref
  await call('set-reminder',{revision:4,ref,minutes:30})
  assert.equal((await reminders()).length,1)
  await call('manage-course',{ref,op:'cancel',revision:5})
  assert.deepEqual(await reminders(),[])
  assert.equal((await read('agenda')).items.length,2)
  assert.equal((await read('courses')).items[2].cancelled,true)
})
test('上理 · 编辑导入的课程后锁定，解锁后可重新同步',async t=>{
  const {call,read}=await setup(t)
  const text=calendar(course(1,'A'))
  await call('apply-import',{name,text,revision:0})
  const {title,ref}=(await read('agenda')).items[0]
  await call('save-course',{revision:1,name,ref,title,date:'2099-12-31',start:'09:45',end:'11:55',place:'B'})
  assert.equal((await read('courses')).items[0].locked,true)
  const preview=await read('preview-import',{name,text})
  assert.equal(preview.rows[0].mode,'same')
  await call('apply-import',{revision:2,name,text})
  const agenda=await read('agenda')
  assert.equal(agenda.items[0].place,'B')
  await call('manage-course',{revision:agenda.revision,ref,op:'unlock'})
  await call('apply-import',{revision:agenda.revision+1,name,text})
  assert.equal((await read('agenda')).items[0].place,'A')
})
