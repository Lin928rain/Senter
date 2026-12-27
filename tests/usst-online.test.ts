import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposableSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes,createHash} from 'node:crypto'
import {createServer,request,type IncomingMessage} from 'node:http'
import https from 'node:https'
import {strToU8,unzipSync,zipSync} from 'fflate'
import {API} from '../packages/protocol/index.ts'
import {buildServer} from '../apps/server/app.ts'
import {bundle} from '../tools/bundle.ts'
import {bundled,resolveCalendar} from '../plugins/usst-jwgl/almanac.ts'
import {normalize,weeks} from '../plugins/usst-jwgl/timetable.ts'
import {cas,hall,portal,route,type Target} from '../plugins/usst-jwgl/portal.ts'
import {local} from '../plugins/usst-jwgl/calendar.ts'

const target:Target={kind:'course',name:'2026-2027-1',term:1,year:2026,monday:'2026-09-07'}
test('上理 · 周次语法、新旧作息、周末和跨端跳转约束',()=>{
  assert.deepEqual(weeks('1-5周(单),6-9周（双），10周'),[1,3,5,6,8,10])
  assert.throws(()=>weeks('31-99'))
  const fast=normalize([{kcmc:'实验',jsxx:'001/李老师',sksj:'星期日第1-2节{1-3周(单)}；周二第13节{2周}',jxdd:'A；B'}],target,'fast')
  assert.deepEqual(fast.entries.map(e=>local(e.start)),['2026-09-13T08:00:00','2026-09-27T08:00:00','2026-09-15T19:30:00'])
  assert.equal(fast.entries[2].place,'B')
  assert.equal(local(fast.entries[2].end),'2026-09-15T20:10:00')
  const old=normalize([{kcmc:'实验',xqj:1,jcs:'1-2',zcd:'1-2周'}],{...target,year:2025,monday:'2025-09-01'},'standard')
  assert.equal(local(old.entries[0].end),'2025-09-01T09:35:00')
  for(const url of ['https://other.example.org/','//bad.example.org',cas+'/authserver/logout',portal+'/jwglxt/../'])assert.throws(()=>route(cas,url))
  const adapter=hall+'/amp-auth-adapter/login'
  assert.equal(route(portal,adapter.replace('https:','http:')),adapter)
  for(const next of [adapter+'?service=https://other.example.org/',cas+'/authserver/login?service='+adapter,
    cas+'/authserver/login?service='+portal+'/sso/jziotlogin&service='+portal+'/sso/jziotlogin',
    'http://ehall.usst.edu.cn.other.example.org/amp-auth-adapter/login'])assert.throws(()=>route(portal,next))
  assert.equal(route(cas+'/authserver/login?test=1','login?a'),cas+'/authserver/login?a')
})

test('上理 · 登录后保留教务站内中转路径与参数，站外及退出跳转停止',()=>{
  const callback=portal+'/sso/jziotlogin?ticket=fixture'
  const menu=portal+'/jwglxt/xtgl/index_initMenu.html'
  assert.equal(route(callback,'../jwglxt/',true),portal+'/jwglxt/')
  assert.equal(route(callback,'//jwgl.usst.edu.cn:443/jwglxt/xtgl/index_initMenu.html#tab',true),menu)
  assert.equal(route(menu,'./index_new.html?q=a?b#home',true),portal+'/jwglxt/xtgl/index_new.html?q=a?b')
  assert.equal(route(callback,'http://jwgl.usst.edu.cn:80/jwglxt/xtgl/login_slogin.html;jsessionid=fixture?language=zh_CN',true),
    portal+'/jwglxt/xtgl/login_slogin.html;jsessionid=fixture?language=zh_CN')
  assert.throws(()=>route(callback,'/jwglxt/xtgl/index_new.html'))
  for(const location of ['//other.example.org/index.html',portal+'.example.org/','https://jwgl.usst.edu.cn@other.example.org/','javascript:void(0)'])
    assert.throws(()=>route(callback,location,true))
  assert.throws(()=>route(callback,'/jwglxt/xtgl/login_logout.html',true))
  for(const location of ['/jwglxt/unknown/landing.html?ticket=fixture','/unknown'])
    assert.equal(route(callback,location,true),portal+location)
})

for(const scope of ['homework','learning','academic','online'])test(scope==='homework'?'上理 ZIP · 作业详情、附件、校历与定时刷新':scope==='learning'?'上理 ZIP · 跨子域登录、课程绑定、作业改期与待办联动':scope==='academic'?'上理 ZIP · 学业按需查询与日程隔离':'上理 ZIP · 办事大厅与直接认证、身份绑定、分页、手动核对、定时刷新与过期停用',async t=>{
  if(process.platform!=='win32')process.env.PC_VAULT_KEY=randomBytes(32).toString('base64')
  const tmp=mkdtempDisposableSync(join(tmpdir(),'usst-online-'))
  const app=await buildServer({dataDir:tmp.path})
  t.after(async()=>{await app.close();tmp.remove()})
  const files=unzipSync((await bundle('plugins/usst-jwgl')).zip)
  const manifest=JSON.parse(Buffer.from(files['manifest.json']).toString())
  for(const job of manifest.contributes.jobs)if(job.id==='refresh-course'||job.id==='refresh-exam'||scope==='homework'&&job.id==='refresh-tron')job.intervalSeconds=1
  files['manifest.json']=strToU8(JSON.stringify(manifest))
  const zip=Buffer.from(zipSync(files))
  const base=API+'/plugins/campus.usst/'
  const headers={'x-pc-client':'1'}
  let mode='ok',student='2026000001',calls=0,logins=0,room='主楼',fetchCount=0
  const adapter=hall.replace('https:','http:')+'/amp-auth-adapter/login'
  const callback=adapter+'Success?sessionToken=mock-state'
  const login=cas+'/authserver/login?service='+encodeURIComponent(callback)
  const action=login.replace('?',';jsessionid=auth-fixture?')
  let forms=0,profiles=0,landings=0,bridges=0
  const server=createServer(async(req,res)=>{
    calls++
    const path=req.url!
    if(scope==='learning'||scope==='homework'){
      const send=(value:unknown)=>res.end(JSON.stringify(value))
      if(path.endsWith('app_config.json')){
        assert.equal(req.headers.cookie,undefined)
        return send({semesters:[{semester_id:'2027-2028-1',start_date:'2027-09-06',max_week:20}],adjustments:[]})
      }
      if(path.startsWith('/auth/realms/usst/protocol/openid-connect/auth?'))
        return res.writeHead(302,{location:'https://mobile-download.tronclass.com.cn/callback.html?code=mock-code'}).end()
      if(path.endsWith('/openid-connect/token')){
        let text=''
        for await(const c of req)text+=c
        assert.equal(new URLSearchParams(text).get('code'),'mock-code')
        return send({access_token:'mock-token'})
      }
      if(path==='/api/login?login=access_token'){
        let text=''
        for await(const c of req)text+=c
        assert.equal(JSON.parse(text).access_token,'mock-token')
        return res.writeHead(200,{'set-cookie':'session_id=mock-tron; Path=/'}).end('{}')
      }
      if(path.startsWith('/api/')){
        if(req.headers.cookie!=='session_id=mock-tron')return res.writeHead(401).end()
        if(path==='/api/users/me')return send({id:38,user_no:mode==='wrong'?'wrong':student})
        if(path==='/api/activities/8')return send({id:8,data:{description:'上次练习'}})
        if(path==='/api/course/activities/8/students/38/submission')return send({activity_id:8,final_score:95})
        if(path==='/api/activities/7')return send({id:7,data:{description:'<p>请计算矩阵</p>',questions:[{title:'题一'}]},uploads:[{id:19,name:'例题.txt'}]})
        if(path==='/api/course/activities/7/students/38/submission')return send({activity_id:7,score:0,instructor_comment:'请检查符号'})
        if(path==='/api/uploads/19/blob')return res.writeHead(302,{location:'/api/uploads/19/content'}).end()
        if(path==='/api/uploads/19/content'){
          res.write(Buffer.alloc(4*1024*1024,0x81))
          return res.end(Buffer.alloc(4*1024*1024,0x82))
        }
        if(path==='/api/my-courses')return send({courses:[{id:4,name:'代数'}]})
        const work={course_id:4,id:7,title:'矩阵练习',type:'homework',end_time:mode==='moved'?'2099-02-04T09:00:00+08:00':'2099-02-03T09:00:00+08:00'}
        if(path==='/api/todos')return send({todo_list:mode==='finished'?[]:[work,work]})
        if(path==='/api/courses/4/bulletins')return send({bulletins:[{id:8,title:'课程公告',content:'<b>分组</b>'}]})
        if(path==='/api/courses/4/activities')return send({activities:[{id:2,type:'material',title:'讲义',uploads:[{name:'课堂.pdf'}]},{id:8,type:'homework',title:'上次练习'}]})
      }
      if(path.includes('tyrzfw.chaoxing.com')){
        assert.equal(req.headers.cookie,'sid=auth-fixture')
        return res.writeHead(302,{location:'https://tyrzfw.chaoxing.com/auth3/usst/cas/index?ticket=mock-ticket'}).end()
      }
      if(path.startsWith('/auth3/usst/cas/index')){
        return res.writeHead(200,{'set-cookie':['session=cx-mock; Secure; Domain=.chaoxing.com; Path=/','private=login; Path=/']})
          .end('<script>window.location="https://i.chaoxing.com/home"</script>')
      }
      if(['/home','/mycourse/','/work/','/pc/','/app/files/','/file/'].some(prefix=>path.startsWith(prefix))){
        assert.equal(req.headers.cookie,'session=cx-mock')
        if(path==='/home')return res.end('ok')
        if(path.includes('backclazzdata'))return send({result:1,channelList:[{cpi:'27',content:{id:1,course:{data:[{id:4,name:'高等代数'}]}}}]})
        if(path.includes('studentcourse'))return res.end('<div class="chapter_item" id="cur22" title="第二章"></div>')
        if(path==='/app/files/cloud2/getYunFiles?key=allData')return send({data:{download:'https://contestyd.chaoxing.com/file/cloud.txt'}})
        if(path==='/file/cloud.txt')return res.end('sample')
        if(path.startsWith('/work/phone/work?'))return res.end('<div class="questionLi">题目内容<iframe objectid="cloud2" filename="课后习题.txt"></iframe></div><span class="score">98</span><p class="teacherComment">很好</p><a href="/file/1.txt?ticket=mock-token">材料.txt</a>')
        if(path==='/work/stu-work')return res.end('<ul class="stu-work-list"><li data="?workId=7&amp;courseId=4&amp;clazzId=1"><p class="title">向量</p><span class="time">2099-02-01 08:00</span></li></ul>')
        if(path.includes('getNoticeList')&&mode==='notice-down')return res.writeHead(503).end()
        if(path.includes('getNoticeList'))return send({result:1,notices:{list:[{id:1,sourceId:4,title:'通知',content:'<p>说明</p>'}]}})
      }
    }

    if(mode==='hall'){
      assert.match(req.headers['user-agent']??'',/Senter/)
      if(path==='/sso/jziotlogin')return res.writeHead(302,{location:adapter+'?service='+encodeURIComponent(portal.replace('https:','http:')+path)}).end()
      if(path.startsWith('/amp-auth-adapter/login?'))
        return res.writeHead(302,{'set-cookie':'sid=hall-fixture; Path=/',location:login}).end()
      if(path==='/amp-auth-adapter/loginSuccess?sessionToken=mock-state&ticket=stub'){
        assert.equal(req.headers.cookie,'sid=hall-fixture')
        assert.equal(req.method,'GET')
        return res.writeHead(302,{location:portal.replace('https:','http:')+'/sso/jziotlogin?ticket=stub'}).end()
      }
    }
    if(path==='/sso/jziotlogin')return res.writeHead(302,{location:cas+'/authserver/login?service='+encodeURIComponent(portal+path)}).end()
    if(path.startsWith('/authserver/login')){
      if(req.method==='GET'){
        res.setHeader('Set-Cookie','sid=auth-fixture; Path=/')
        if(mode==='hall'){
          forms++
          assert.equal(req.headers.cookie,undefined)
          return res.end('<form method="post" action="'+action+'"><input name=username><input name=password><input value="ok" name=lt><input name=execution value="exec"></form>')
        }
        return res.end(mode==='challenge'?'<form>额外验证</form>':
          '<form method="post" action="login"><input name=username><input name=password><input value="ok" name=lt><input name=execution value="exec"></form>')
      }
      assert.ok(!path.includes('auth-fixture'))
      logins++
      assert.equal(req.headers.cookie,'sid=auth-fixture')
      let text=''
      for await(const chunk of req)text+=chunk
      const form=new URLSearchParams(text)
      assert.equal(form.get('username'),'2026000001')
      assert.equal(form.get('password'),'mock-password')
      assert.equal(form.get('execution'),'exec')
      if(mode==='denied')return res.end('denied')
      if(mode==='echo')return res.end('2026000001')
      if(mode==='hall')return res.writeHead(302,{location:callback+'&ticket=stub'}).end()
      return res.writeHead(302,{location:portal+'/sso/jziotlogin?ticket=stub'}).end()
    }
    if(path==='/sso/jziotlogin?ticket=stub'){
      assert.equal(req.headers.cookie,undefined)
      if(mode==='hall'||mode==='no-session'){
        const cookie='pre=temporary; Path=/jwglxt'
        return res.writeHead(302,{'set-cookie':cookie,location:'/jwglxt/;jsessionid=portal-fixture'}).end()
      }
      return res.writeHead(302,{'set-cookie':'edu=portal-fixture; Path=/',location:'/jwglxt/xtgl/index_initMenu.html'}).end()
    }
    if(path==='/jwglxt/;jsessionid=portal-fixture'){
      assert.equal(req.headers.cookie,'pre=temporary')
      return res.writeHead(302,{location:'/custom/landing?ticket=mock-state'}).end()
    }
    if(path==='/custom/landing?ticket=mock-state'){
      assert.equal(req.method,'GET')
      assert.equal(req.headers.cookie,undefined)
      bridges++
      const issued=mode==='hall'?['edu=portal-fixture; Path=/']:[]
      return res.writeHead(302,{'set-cookie':['pre=; Max-Age=0; Path=/jwglxt',...issued],location:'/jwglxt/xtgl/login_slogin.html?language=zh_CN'}).end()
    }
    assert.ok(!path.includes('portal-fixture'))
    assert.equal(req.headers.cookie,mode==='no-session'?undefined:'edu=portal-fixture')
    if(path==='/jwglxt/xtgl/login_slogin.html?language=zh_CN'){
      assert.equal(req.method,'GET')
      landings++
      return res.writeHead(302,{location:'./index_initMenu.html#home'}).end()
    }
    if(path.includes('index_initMenu'))return res.end('ok')
    if(path.includes('xsgrxxwh')){
      profiles++
      if(mode==='expired'||mode==='no-session')return res.writeHead(302,{location:cas+'/authserver/login'}).end()
      if(mode==='hall' && !path.includes('canonical=1'))return res.writeHead(302,{location:'?canonical=1'}).end()
      return res.end('<nav>统一身份认证</nav><div class="form-group"><label>学号：</label><p class="form-control-static">'+student+'</p></div>')
    }
    if(path.includes('/xsxy/'))return res.end('<p class="title1" id="pA" yxxf="5" yqzdxf="6" sftg="0">专业模块&nbsp;</p>')
    if(path.includes('/cjcx/'))return res.end(JSON.stringify({items:[
      {xh:student,kcmc:'样例科目',kch:'c1',xf:'3',cj:'85',jd:'3.5',ksxzmc:'重修'}]}))
    if(path.includes('/cjpmtj/')){
      assert.ok(path.includes('gnmkdm=N309110'))
      let body=''
      for await(const chunk of req)body+=chunk
      const provisional=new URLSearchParams(body).get('tjlx')==='2'
      return res.end(JSON.stringify({items:provisional?[{XH:student,JQJDPM:'5',NJZYRS:60}]:[]}))
    }
    fetchCount++
    let text=''
    for await(const chunk of req)text+=chunk
    const form=new URLSearchParams(text)
    assert.equal(form.get('xnm'),'2026')
    assert.equal(form.get('xqm'),'3')
    const page=Number(form.get('queryModel.currentPage'))
    if(path.includes('kscx_')){
      if(page===2&&mode==='badpage')return res.end(JSON.stringify({currentPage:1,items:[]}))
      return res.end(JSON.stringify({currentPage:page,totalPage:2,totalCount:2,items:[
        {kcmc:'考试'+page,kssj:'2027-01-0'+page+'(09:00-11:00)',cdmc:'A',zwh:'03',xnmmc:'2026-2027',xqmmc:'1'}]}))
    }
    if(path.includes('funcData_'))return res.end(JSON.stringify({items:mode==='fast'?[{kcmc:'物理',sksj:'周一第1-2节{1周}'}]:[]}))
    assert.ok(path.includes('cxXsgrkb'))
    res.end(JSON.stringify({xsxx:{XH:student},kbList:mode==='empty'?[]:[
      {kcmc:'数学',kch:'m1',cdmc:room,xqj:'3',jcs:'3-5',zcd:'1-3周',xnm:mode==='wrong-term'?'2025':'2026'}]}))
  })
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>{server.closeAllConnections();server.close()})
  const addr=server.address()
  assert.ok(addr && typeof addr==='object')
  t.mock.method(https,'request',(url:URL,o:https.RequestOptions,cb:(res:IncomingMessage)=>void)=>{
    assert.equal(o.rejectUnauthorized,true)
    if(!['learning','homework'].includes(scope)||!['raw.githubusercontent.com','contestyd.chaoxing.com','mooc1.chaoxing.com','1906.usst.edu.cn','tyrzfw.chaoxing.com','i.chaoxing.com','mooc1-api.chaoxing.com','notice.chaoxing.com','mooc2-ans.chaoxing.com'].includes(url.hostname))
      assert.equal(url.origin,url.pathname==='/authserver/login'?cas:url.pathname.startsWith('/amp-auth-adapter/')?hall:portal)
    return request({hostname:'127.0.0.1',port:addr.port,path:url.pathname+url.search,method:o.method,headers:o.headers},cb)
  })
  const installed=await app.inject({method:'POST',url:API+'/packages/install',payload:zip,headers:{...headers,
    'content-type':'application/zip','x-pc-digest':createHash('sha256').update(zip).digest('hex')}})
  assert.equal(installed.statusCode,200,installed.body.slice(0,160))
  async function api(path:string,payload={},status=200){
    const r=await app.inject({method:'POST',url:base+path,payload,headers:{...headers,'x-pc-confirm':'external'}})
    assert.equal(r.statusCode,status,r.body.slice(0,240))
    if(mode==='no-session' && path==='actions/connect')assert.match(r.body,/本人档案返回 302，跳转至统一身份认证/)
    assert.doesNotMatch(r.body,/mock-password|2026000001|auth-fixture|portal-fixture|hall-fixture|mock-state/)
    return r.json().result
  }
  const act=(key:string,input={},status=200)=>api('actions/'+key,input,status)
  const info=()=>api('resources/connection')
  const agenda=()=>api('resources/agenda')
  const moves=[{from:'2026-09-09',to:'2026-09-12'}]
  const preview=()=>act('sync-term',{...target,moves})
  assert.equal((await info()).connected,false)
  assert.equal(calls,0)
  await act('connect',{},422)
  for(const [key,value] of [['username','2026000001'],['password','mock-password']]){
    const {revision}=(await app.inject({method:'GET',url:base+'permissions',headers})).json()
    const r=await app.inject({method:'PUT',url:base+'vault',headers:{...headers,'x-pc-confirm':'vault'},payload:{key,value,revision}})
    assert.equal(r.statusCode,200)
  }
  if(scope==='homework'){
    const cal=await act('sync-almanac')
    assert.equal(cal.terms[0].id,'2027-2028-1')
    await act('connect')
    const learn=()=>api('resources/learning')
    const run=async(key:string,input={})=>act(key,{revision:(await learn()).revision,...input})
    await run('sync-learning',{source:'tron'})
    await run('sync-learning',{source:'cx'})
    const one=await run('homework',{id:'tron:7'})
    assert.equal(one.status,'已批阅')
    assert.equal((await run('homework',{id:'tron:8',course:'tron:4'})).score,'95')
    assert.equal(one.score,'0')
    assert.equal(one.feedback,'请检查符号')
    assert.deepEqual(one.questions,['题一'])
    const download=(token:string)=>app.inject({method:'POST',url:base+'network/download',payload:{token},
      headers:{...headers,'x-pc-digest':createHash('sha256').update(zip).digest('hex')}})
    const file=await run('work-file',{id:'tron:7',index:0})
    assert.deepEqual(Object.keys(file).sort(),['name','token'])
    const large=await download(file.token)
    assert.equal(large.statusCode,200)
    assert.equal(large.rawPayload.length,8*1024*1024)
    assert.equal(large.rawPayload[0],0x81)
    assert.equal(large.rawPayload.at(-1),0x82)
    assert.equal((await download(file.token)).statusCode,410)
    const two=await run('homework',{id:'cx:7'})
    assert.deepEqual(two.questions,['题目内容'])
    assert.equal(two.score,'98')
    assert.equal(two.feedback,'很好')
    assert.equal(two.files[0].available,true)
    assert.equal(two.files[1].name,'课后习题.txt')
    const cloud=await run('work-file',{id:'cx:7',index:1})
    assert.equal((await download(cloud.token)).body,'sample')
    assert.doesNotMatch(JSON.stringify([two,await learn()]),/ticket=|mock-token/)
    assert.doesNotMatch(JSON.stringify(await learn()),/请检查符号|题目内容/)
    await run('work-reminder',{id:'tron:7',minutes:15})
    mode='moved'
    await run('auto-learning',{source:'tron',enabled:true})
    for(let i=0;i<65;i++){
      if((await learn()).tasks[1].due===Date.parse('2099-02-04T01:00:00Z'))break
      await new Promise(r=>setTimeout(r,100))
    }
    assert.equal((await learn()).tasks[1].due,Date.parse('2099-02-04T01:00:00Z'))
    assert.equal(logins,1)
    return
  }
  if(scope==='learning'){
    const todo=await bundle('plugins/todo')
    const pkg=await app.inject({method:'POST',url:API+'/packages/install',payload:todo.zip,headers:{...headers,
      'content-type':'application/zip','x-pc-digest':todo.bundle.digest}})
    assert.equal(pkg.statusCode,200)
    const flow={name:'作业',source:'campus.usst',event:'send-homework',target:'personal.todo',command:'create',input:{title:'{{title}}',project:'{{body}}'}}
    const draft=await app.inject({method:'POST',url:API+'/automations/preview',headers,payload:flow})
    assert.equal(draft.statusCode,200,draft.body.slice(0,150))
    const rule=await app.inject({method:'POST',url:API+'/automations',headers:{...headers,'x-pc-confirm':'enable','x-pc-preview':draft.json().ticket},payload:flow})
    assert.equal(rule.statusCode,200)
    await act('connect')
    const learn=()=>api('resources/learning')
    const run=async(key:string,input={},status=200)=>act(key,{revision:(await learn()).revision,...input},status)
    const sync=(source:string,status=200)=>run('sync-learning',{source},status)
    const reminders=async()=> (await app.inject({method:'GET',url:base+'reminders',headers})).json()
    await sync('tron')
    await sync('cx')
    const board=await learn()
    assert.equal(board.tasks.length,2)
    assert.equal(board.tasks[0].id,'cx:7')
    assert.equal(board.tasks[0].due,Date.parse('2099-02-01T00:00:00Z'))
    assert.equal(board.notices[0].body,'说明')
    assert.doesNotMatch(JSON.stringify(board),/mock-token|mock-code|mock-tron|cpi|cx-mock/)
    mode='notice-down'
    assert.match((await sync('cx')).notice,/保留上次公告/)
    assert.equal((await learn()).notices[0].body,'说明')
    mode='ok'
    const link={tron:'tron:4',cx:'cx:4:1'}
    await run('link-courses',{...link,link:true})
    assert.deepEqual((await learn()).links,[link])
    assert.equal((await run('course-content',{course:link.tron})).materials[0].files[0],'课堂.pdf')
    assert.equal((await run('course-content',{course:link.cx})).materials[0].title,'第二章')
    assert.equal((await learn()).notices.length,2)
    await run('work-reminder',{id:'tron:7',minutes:60})
    assert.equal((await reminders())[0].at,'2099-02-03T00:00:00.000Z')
    mode='moved'
    await sync('tron')
    assert.equal((await reminders()).length,1)
    assert.equal((await reminders())[0].at,'2099-02-04T00:00:00.000Z')
    mode='wrong'
    await sync('tron',422)
    assert.equal((await learn()).tasks.length,2)
    await run('link-courses',{...link,link:false})
    assert.deepEqual((await learn()).links,[])
    const tasks=async()=> (await app.inject({method:'POST',url:API+'/plugins/personal.todo/resources/tasks',headers,payload:{}})).json().result.items
    assert.equal((await tasks()).length,0)
    await run('send-homework',{id:'tron:7'})
    await run('send-homework',{id:'tron:7'},422)
    for(let i=0;i<30&&!(await tasks()).length;i++)await new Promise(r=>setTimeout(r,50))
    assert.equal((await tasks()).length,1)
    assert.match((await tasks())[0].title,/矩阵练习.*2099-02-04/)
    mode='finished'
    await sync('tron')
    assert.deepEqual(await reminders(),[])
    assert.equal((await learn()).tasks.length,1)
    assert.equal(logins,1)
    return
  }
  if(scope==='academic'){
    assert.equal((await act('connect')).connected,true)
    const query=(section:string)=>act('query-academic',{section})
    assert.equal((await query('grades')).grades[0].kind,'重修')
    assert.equal((await query('credits')).credits[0].earned,5)
    const rank=(await query('ranks')).ranks[0]
    assert.equal(rank.temporary,true)
    assert.equal(rank.points[0],5)
    assert.doesNotMatch(JSON.stringify([await info(),await agenda()]),/样例科目|专业模块|重修/)
    assert.equal(logins,1)
    return
  }
  for(mode of ['challenge','denied','echo'])await act('connect',{},422)
  assert.equal(logins,2)
  assert.equal(profiles,0)
  mode='no-session'
  await act('connect',{},422)
  assert.equal((await info()).connected,false)
  assert.equal(profiles,1)
  assert.equal(logins,3)
  mode='hall'
  assert.equal((await act('connect')).connected,true)
  assert.equal(forms,1)
  assert.equal(bridges,2)
  assert.equal(landings,2)
  assert.equal(profiles,3)
  assert.equal(logins,4)
  mode='fast'
  const fast=(await preview()).pending
  assert.equal(fast.count,1)
  await act('dismiss-sync',{id:fast.id})
  mode='ok'
  const batch=(await preview()).pending
  assert.equal((await agenda()).items.length,0)
  assert.equal((await api('resources/review-sync',{id:batch.id})).rows.length,3)
  assert.equal((await act('apply-sync',{id:batch.id})).written,3)
  await act('apply-sync',{id:batch.id},422)
  assert.deepEqual((await info()).course.target.moves,moves)
  assert.equal(local((await agenda()).items[0].start),'2026-09-12T09:45:00')
  mode='wrong-term'
  await act('sync-term',target,422)
  mode='empty'
  assert.match((await preview()).notice,/没有/)
  assert.equal((await agenda()).items.length,3)
  const exam={...target,kind:'exam'}
  mode='badpage'
  await act('sync-term',exam,422)
  assert.equal((await info()).pending,null)
  mode='ok'
  const exams=(await act('sync-term',exam)).pending
  assert.equal((await act('apply-sync',{id:exams.id})).written,2)
  assert.equal((await agenda()).items.length,5)
  const auto={kind:'course',enabled:true,confirmedAt:(await info()).course.lastSuccess}
  room='新教室'
  const loginsBefore=logins
  await act('auto-sync',auto)
  async function until(fn:()=>Promise<boolean>){
    for(let i=0;i<60;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100))}
    assert.fail('等待自动刷新超时')
  }
  await until(async()=>(await agenda()).items[0].place===room)
  assert.equal(local((await agenda()).items[0].start),'2026-09-12T09:45:00')
  assert.equal((await agenda()).items.length,5)
  mode='expired'
  await until(async()=>!(await info()).connected)
  assert.equal(logins,loginsBefore)
  mode='ok'
  student='2026000002'
  const before=fetchCount
  await act('connect',{},422)
  assert.equal(fetchCount,before)
  assert.equal((await agenda()).items.length,5)
})

test('上理 · 10 月 10 日补第 5 周周三，原有周六课停课，手动调休优先',()=>{
  const t=resolveCalendar({...target,monday:''},bundled)
  assert.equal(t.monday,'2026-09-07')
  const rows=[3,6,4].map(xqj=>({kcmc:'物理',xqj,jcs:'1-2',zcd:'5周'}))
  const [wed,sat,thu]=normalize(rows,t,'standard').entries
  assert.equal(local(wed.start),'2026-10-10T08:00:00')
  assert.equal(wed.holiday,undefined)
  assert.match(sat.holiday!,/国庆调休/)
  assert.equal(thu.holiday,undefined)
  const moves=[{from:'2026-10-07',to:'2026-10-11'}]
  assert.deepEqual(resolveCalendar({...target,moves},bundled).moves,moves)
  assert.equal(resolveCalendar({...target,monday:'2026-09-14'},bundled).off,undefined)
  assert.equal(resolveCalendar({...target,autoCalendar:false},bundled).moves,undefined)
})
