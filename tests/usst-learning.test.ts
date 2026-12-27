import test from 'node:test'
import assert from 'node:assert/strict'
import type {Context} from '../packages/plugin-sdk/index.ts'
import {deadline,cxWork,cxCourses,cxNotices,tronWork} from '../plugins/usst-jwgl/learning-parse.ts'
import {board,changeTask,clearLearning,merge,pair} from '../plugins/usst-jwgl/learning.ts'
import {resources} from '../plugins/usst-jwgl/backend.ts'

test('门户 · 截止时间取区间末尾，缺少日期或时间时不猜测',()=>{
  const due=Date.parse('2099-02-02T09:30:00+08:00')
  for(const t of ['2099-02-02T01:30:00Z','2099年2月2日 9:30','2099-02-01 09:30 至 2099-02-02 09:30',String(due)])
    assert.equal(deadline(t),due)
  for(const text of ['剩余 30 分钟','2099-02-29 09:00','2099-02-01',''])assert.equal(deadline(text),null)
})

test('门户 · 只识别稳定编号，区分班级，不将登录页解释为空作业',()=>{
  const courses=cxCourses({result:1,channelList:[1,2].map(id=>({content:{id,course:{data:[{name:'示例课',id:33}]}}}))})
  const html='<ul class="stu-work-list"><li data="?workid=33&amp;courseid=33&amp;classid=2"><p>习题</p><span class="status">已批阅</span></li></ul>'
  const t=cxWork(html,courses)[0]
  assert.equal(t.course,'cx:33:2')
  assert.equal(t.done,true)
  assert.equal(t.due,null)
  assert.throws(()=>cxWork(html.replace('workid','unknown'),courses))
  assert.throws(()=>cxWork('<form>登录</form>',courses))
  assert.throws(()=>tronWork({todo_list:[{id:0,title:'未知'}]}))
  const news=cxNotices({result:1,notices:{list:[{id:1,sourceId:33,content:'<div>内容</div><script>ignored()</script>'}]}},courses)
  assert.equal(news[0].course,'')
  assert.equal(news[0].body,'内容')
})

test('门户 · 旧版会话失效，升级后不能继续显示已登录',async()=>{
  const ctx={data:{online:{connected:true,sessionScope:'academic',course:{auto:true}}}} as unknown as Context
  const info=await resources!.connection({},ctx) as {connected:boolean;course:{auto:boolean}}
  assert.equal(info.connected,false)
  assert.equal(info.course.auto,false)
})

test('门户 · 过时操作、空课程、提醒取消和清空不影响课表',()=>{
  const cancelled:string[]=[]
  const ctx={data:{terms:[{name:'个人学期'}]},settings:{},remind:()=>{},cancelReminder:(id:string)=>cancelled.push(id)} as Context
  const course={id:'tron:1',name:'实验课',classId:'',courseId:'1',cpi:''}
  const row={id:'tron:77',title:'实验',course:course.id,due:Date.now()+86400000,done:false}
  const feed={time:Date.now(),courses:[course],work:[row],notices:[]}
  merge(ctx,'tron',feed)
  assert.throws(()=>merge(ctx,'tron',{...feed,courses:[]}),/意外为空/)
  assert.throws(()=>pair(ctx,{revision:0,link:true}),/已更新/)
  changeTask(ctx,{revision:1,id:row.id,minutes:60})
  merge(ctx,'tron',{...feed,work:[{...row,done:true}]})
  assert.deepEqual(cancelled,['work-tron-77'])
  assert.equal(board(ctx,false).tasks[0].minutes,0)
  clearLearning(ctx,{revision:3})
  assert.deepEqual(board(ctx,false).tasks,[])
  assert.deepEqual(ctx.data.terms,[{name:'个人学期'}])
})
