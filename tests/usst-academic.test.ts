import test from 'node:test'
import assert from 'node:assert/strict'
import {academic,credits,grade} from '../plugins/usst-jwgl/academic.ts'
import {summarize} from '../plugins/usst-jwgl/grades.ts'
import {calendarRules,normalize} from '../plugins/usst-jwgl/timetable.ts'
import {conflicts,local} from '../plugins/usst-jwgl/calendar.ts'
import {resources} from '../plugins/usst-jwgl/backend.ts'
import type {Context,Network} from '../packages/plugin-sdk/index.ts'
import type {Target} from '../plugins/usst-jwgl/portal.ts'

test('0.2.7 升级 · 旧会话不显示已连接，停用自动请求，保留账号绑定和学期',async()=>{
  const data={online:{connected:true,owner:'fixture',course:{auto:true}},terms:[{name:'旧学期'}]}
  const info=await resources!.connection({},{data} as unknown as Context) as {connected:boolean;course:{auto:boolean}}
  assert.equal(info.connected,false)
  assert.equal(info.course.auto,false)
  assert.equal(data.online.owner,'fixture')
  assert.equal(data.terms.length,1)
})

test('成绩 · 补考和重修保留明细，同名异号独立计算，缺失与零分分开处理',()=>{
  const base={kcmc:'数学',kch:'M',xf:'3',xnm:'2025',xqm:'12'}
  const rows=[
    grade({...base,cj:'45',jd:'0'}),
    grade({...base,cj:'60',jd:1,ksxzmc:'补考'}),
    grade({...base,cj:'80',jd:3,ksxzmc:'重修',pscj:'90'}),
    grade({...base,kch:'M2',cj:'合格',xf:1}),
    grade({...base,kch:'M3',cj:0,jd:0,xf:1})
  ]
  const result=summarize(rows)
  assert.equal(rows[0].term,'2025-2026 第2学期')
  assert.deepEqual([...result.chosen],rows.slice(2))
  assert.equal(result.credit,4)
  assert.equal(result.point,2.25)
  assert.equal(result.score,60)
  assert.equal(summarize(rows.slice(0,2)).credit,3)
  assert.equal(summarize([rows[3]]).point,null)
  assert.equal(summarize([rows[3]]).score,null)
})

test('培养方案 · 解析文本和脚本内分类，不重复计算，不猜测缺失学分',()=>{
  const first='<p id="a" class="title1" yxxf="3" yqzdxf="6" sftg="0">通识&nbsp;说明</p>'
  const html=first+first+`<script>var category="<p class='title1' id='b' sftg='1' yqzdxf='8'>"+
    "专业必修&nbsp;详情</p>"</script>`
  assert.deepEqual(credits(html),[
    {name:'通识',earned:3,required:6,passed:false},
    {name:'专业必修',earned:null,required:8,passed:true}
  ])
  assert.throws(()=>credits('<html></html>'))
})

test('学业 · 分页一致性、账号匹配与正式排名优先',async()=>{
  const fake=(...pages:object[])=>({request:async()=>({status:200,body:JSON.stringify(pages.shift())})}) as unknown as Network
  const first={items:[{kcmc:'数学'}],totalPage:2}
  const second={items:[{kcmc:'实验'}],currentPage:2}
  assert.equal((await academic(fake(first,second),'s','grades')).grades.length,2)
  await assert.rejects(academic(fake(first,first),'s','grades'),/重复/)
  await assert.rejects(academic(fake({...second,currentPage:1,totalCount:3,totalPage:1}),'s','grades'),/不完整/)
  await assert.rejects(academic(fake({items:[{XH:'t',kcmc:'数学'}]}),'s','grades'),/账号/)
  const ranks=(await academic(fake({items:[{PM:'9',NJZYRS:100}]}),'s','ranks')).ranks
  assert.equal(ranks[0].temporary,false)
  assert.deepEqual(ranks[0].scores,[9,null,null])
})

test('校历 · 调休沿用原课次标识，只移动一次，重叠可见，考试保持原时间',()=>{
  const t:Target={year:2026,term:1,kind:'course',name:'2026-2027-1',monday:'2026-09-07'}
  const m={from:'2026-09-07',to:'2026-09-08'}
  const row={kcmc:'数学',xqj:'1',jcs:'1-2',zcd:'1周'}
  const other={...row,kcmc:'物理',xqj:'2'}
  const planned=normalize([row],t,'standard').entries[0]
  const moved=normalize([row,other],{...t,moves:[m]},'standard').entries
  assert.equal(moved[0].uid,planned.uid)
  assert.equal(local(moved[0].start),'2026-09-08T08:00:00')
  assert.match(moved[0].week,/原 2026-09-07/)
  assert.equal(conflicts(moved.map(e=>({...e,term:'t',ref:e.uid,minutes:0,updated:0}))).length,2)
  const swap=normalize([row,other],{...t,moves:[m,{from:m.to,to:m.from}]},'standard')
  assert.equal(swap.entries[0].start,moved[0].start)
  assert.equal(swap.entries[1].start,planned.start)
  const exam=normalize([{kcmc:'数学',kssj:m.from+'(09:00-11:00)'}],{...t,moves:[m]},'exam')
  assert.equal(local(exam.entries[0].start),'2026-09-07T09:00:00')
  for(const moves of [[m,m],[{...m,to:m.from}],[{...m,to:'2026-09-31'}],[{...m,to:'2027-09-30'}]])
    assert.throws(()=>calendarRules({...t,moves}))
})
