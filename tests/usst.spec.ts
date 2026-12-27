import { test, expect } from '@playwright/test'
import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { buildServer } from '../apps/server/app.ts'
import { bundle } from '../tools/bundle.ts'
import { calendar, course, exam } from './usst-fixtures.ts'
import { grade } from '../plugins/usst-jwgl/academic.ts'
import { API } from '../packages/protocol/index.ts'

test('教务连接 · 安装即授权、调休预览、自动刷新与学业查询',async({page})=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'usst-sync-ui-'))
  const app=await buildServer({dataDir:tmp.path,web:true,offline:true})
  try{
    const pkg=await bundle('plugins/usst-jwgl')
    const installed=await app.inject({method:'POST',url:API+'/packages/install',payload:pkg.zip,
      headers:{'content-type':'application/zip','x-pc-client':'1','x-pc-digest':pkg.bundle.digest}})
    expect(installed.statusCode).toBe(200)
    const address=await app.listen({host:'127.0.0.1',port:0})
    const state={connected:false,terms:[],active:'',revision:0,pending:null as object|null,course:null as object|null}
    const calls:string[]=[]
    const target={kind:'course',year:2026,term:1,monday:'2026-09-07',name:'2026-2027-1',moves:[{from:'2026-09-07',to:'2026-09-12'}]}
    await page.route('**/plugins/campus.usst/resources/connection',r=>r.fulfill({json:{result:state}}))
    await page.route('**/plugins/campus.usst/resources/review-sync',r=>r.fulfill({json:{result:{
      rows:[{index:0,title:'模拟数学课',place:'综合楼',start:1790000000000,end:1790003000000,mode:'add'}],
      conflicts:0,missing:0,blocked:''
    }}}))
    await page.route('**/plugins/campus.usst/actions/*',async r=>{
      const key=r.request().url().split('/').at(-1)!
      const input=r.request().postDataJSON()
      calls.push(key)
      if(key==='query-academic'){
        const result={time:Date.now(),grades:[grade({kcmc:'模拟英语',cj:'81',xf:3,jd:'3.1',ksxzmc:'重修',qmcj:80}),
          grade({kcmc:'学术英语与跨文化交流'.repeat(8),cj:'合格',xf:1,ksxzmc:'重修'})],
          credits:[{name:'专业必修',earned:3,required:6,passed:false}],
          ranks:[{term:'2026-2027 第1学期',temporary:true,points:[5,null,null],scores:[8,null,null],major:60}]}
        return r.fulfill({json:{result}})
      }
      if(key==='connect')state.connected=true
      if(key==='sync-term'){
        expect(input).toEqual(target)
        state.pending={id:'test',target,count:1,unscheduled:0,revision:0}
      }
      if(key==='apply-sync'){
        state.pending=null
        state.course={target,lastSuccess:100,auto:false,note:'已核对'}
      }
      if(key==='auto-sync'){
        expect(input).toEqual({enabled:true,confirmedAt:100,kind:'course'})
        state.course={...state.course,auto:true}
      }
      if(key==='disconnect')state.connected=false
      await r.fulfill({json:{result:{...state,written:1}}})
    })
    await page.goto(address+'/#/p/campus.usst/online')
    const frame=page.frameLocator('iframe[sandbox]').first()
    const button=(name:string)=>frame.getByRole('button',{name,exact:true})
    const prompts:string[]=[]
    page.on('dialog',d=>{prompts.push(d.message());void d.dismiss()})
    await button('登录并核对身份').click()
    await frame.locator('input[type=number]').fill('2026')
    await frame.getByRole('combobox',{name:'学期',exact:true}).selectOption('1')
    await frame.locator('input[type=date]').fill('2026-09-07')
    await frame.getByText('校历调休',{exact:true}).click()
    await button('添加调休').click()
    await expect(button('获取课表预览')).toBeDisabled()
    await frame.getByLabel('原上课日').fill('2026-09-07')
    await frame.getByLabel('实际上课日').fill('2026-09-12')
    await button('获取课表预览').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(frame.getByText('模拟数学课')).toBeVisible()
    await button('确认保存').click()
    await button('开启课表自动刷新').click()
    await expect(button('关闭课表自动刷新')).toBeVisible()
    await button('获取课表预览').click()
    await expect(frame.getByText('模拟数学课')).toBeVisible()
    await button('确认保存').click()
    await button('学业').click()
    await button('查询成绩').press('Enter')
    await frame.getByText('模拟英语').click()
    await expect(frame.getByText('80',{exact:true})).toBeVisible()
    await frame.getByLabel('筛选成绩').fill('物理')
    await expect(frame.getByText('没有匹配的成绩。')).toBeVisible()
    await frame.getByLabel('筛选成绩').fill('重修')
    await expect(frame.getByText('模拟英语')).toBeVisible()
    const size=page.viewportSize()!
    await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'})
    for(const width of [320,390,768,1024,1440,1920,2560]){
      await page.setViewportSize({width,height:750})
      await expect.poll(()=>frame.locator('body').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
    }
    await page.setViewportSize(size)
    for(const zoom of ['75%','150%','100%']){
      await frame.locator('body').evaluate((el,value)=>{el.style.zoom=value},zoom)
      expect(await frame.locator('body').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
    }
    await page.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'})
    await button('清除显示').click()
    await expect(frame.getByText('模拟英语')).toHaveCount(0)
    await button('学分进度').click()
    await button('查询学分进度').click()
    await expect(frame.getByRole('progressbar',{name:'专业必修'})).toHaveAttribute('value','3')
    await button('排名').click()
    await button('查询排名').click()
    await expect(frame.getByText(/临时排名/)).toBeVisible()
    await expect(frame.getByText('5 / 60')).toBeVisible()
    await button('教务连接').click()
    await button('学业').click()
    await expect(button('查询成绩')).toBeVisible()
    await button('教务连接').click()
    await button('断开连接').click()
    await expect(button('登录并核对身份')).toBeVisible()
    expect(prompts).toEqual([])
    expect(calls).toEqual(['connect','sync-term','apply-sync','auto-sync','sync-term','apply-sync','query-academic','query-academic','query-academic','disconnect'])
  }finally{await page.close();await app.close();tmp.remove()}
})

test('上理教务 · 隔离视图导入、切周、撤销、提醒与首页磁贴',async ({page})=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'usst-ui-'))
  const app=await buildServer({dataDir:tmp.path,web:true})
  const address=await app.listen({host:'127.0.0.1',port:0})
  const errors:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  const frame=page.frameLocator('iframe[sandbox]').first()
  const click=(name:string)=>frame.getByRole('button',{name,exact:true}).click({timeout:4500})
  const file=(buffer:string)=>({name:'example.ics',mimeType:'text/calendar',buffer:Buffer.from(buffer)})
  const upload=async(text:string)=>frame.locator('input[type=file]').setInputFiles(file(text))
  try{
    const pkg=await bundle('plugins/usst-jwgl')
    await page.goto(address)
    await page.getByRole('link',{name:'设置',exact:true}).click()
    const choosing=page.waitForEvent('filechooser')
    await page.getByRole('button',{name:'安装本地插件'}).click()
    await (await choosing).setFiles({name:'usst.zip',mimeType:'application/zip',buffer:pkg.zip})
    const details=page.getByRole('dialog')
    await expect(details.getByText('网络访问',{exact:true})).toBeVisible()
    await expect(details.getByText('凭据注入',{exact:true})).toBeVisible()
    await expect(details.getByText('独立数据库',{exact:true})).toBeVisible()
    await expect(details.getByText(/安装时默认开启/)).toBeVisible()
    const size=page.viewportSize()!
    await page.setViewportSize({width:360,height:720})
    expect(await details.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
    await page.setViewportSize(size)
    await page.getByRole('button',{name:'信任并安装'}).click()
    await page.getByRole('link',{name:'上理教务'}).click()
    await click('导入课表')
    await upload('invalid')
    await expect(frame.getByRole('alert')).toBeVisible()
    await upload(calendar(course()))
    await click('确认导入')
    await expect(frame.getByRole('status')).toContainText('已保存 1 项')
    await click('课表')
    await expect(frame.locator('.block')).toContainText('主楼 302')
    await click('下周')
    await expect(frame.getByText(/本周在已导入/)).toBeVisible()
    await click('上周')
    await click('数据管理')
    await upload(calendar(course(1,'综合楼 508')))
    await click('取消')
    await upload(calendar(course(1,'综合楼 508')))
    await click('确认导入')
    await expect(frame.getByRole('status')).toContainText('已保存 1 项')
    page.once('dialog',d=>void d.accept())
    await click('撤销最近导入')
    await expect(frame.getByRole('status')).toContainText('已撤销')
    await upload(calendar(exam()))
    await click('确认导入')
    await expect(frame.getByRole('status')).toContainText('已保存 1 项')
    await click('考试')
    await frame.locator('.row').click()
    await expect(frame.getByText('座位号')).toBeVisible()
    await click('设置提醒')
    await expect(frame.getByRole('status')).toContainText('已设提前 30 分钟')
    await click('取消提醒')
    await expect(frame.getByRole('status')).toContainText('尚未设置提醒')
    await click('课表')
    await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'})
    for(const width of [320,390,768,1024,1440,1920,2560]){
      await page.setViewportSize({width,height:850})
      await expect(frame.locator(width<900?'.row':'.block').first()).toBeVisible()
      expect(await frame.locator('#root').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
    }
    const {stdout}=await promisify(execFile)(process.execPath,['apps/cli/main.ts','read','campus.usst','next'],{
      env:{...process.env,PC_PORT:new URL(address).port}
    })
    expect(stdout).toContain('主楼 302')
    await page.getByRole('link',{name:'首页',exact:true}).click()
    for(const name of ['下一节','今日安排','近期考试','学习动态','校园总览']){
      await page.getByRole('button',{name:'添加磁贴',exact:true}).click()
      await page.getByRole('dialog').getByText(name,{exact:true}).click()
    }
    await expect(page.locator('iframe[sandbox]')).toHaveCount(5)
    const campus=page.frameLocator('iframe[title="校园总览"]')
    await campus.getByRole('button',{name:'作业',exact:true}).click()
    await expect(campus.getByText('近 7 天暂无作业')).toBeVisible()
    await page.frameLocator('iframe[title="学习动态"]').getByRole('button',{name:'公告',exact:true}).click()
    await expect(page.frameLocator('iframe[title="下一节"]').getByText('主楼 302')).toBeVisible()
    await expect(page.frameLocator('iframe[title="近期考试"]').getByText(/线性代数/)).toBeVisible()
    expect(errors).toEqual([])
  }finally{
    await page.close()
    await app.close()
    tmp.remove()
  }
})

test('校历和课程管理 · 新增重复课程、恢复节日停课与编辑',async({page})=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'usst-campus-ui-'))
  const app=await buildServer({dataDir:tmp.path,web:true,offline:true})
  try{
    const pkg=await bundle('plugins/usst-jwgl')
    const installed=await app.inject({method:'POST',url:API+'/packages/install',payload:pkg.zip,
      headers:{'content-type':'application/zip','x-pc-client':'1','x-pc-digest':pkg.bundle.digest}})
    expect(installed.statusCode).toBe(200)
    const address=await app.listen({host:'127.0.0.1',port:0})
    await page.goto(address+'/#/p/campus.usst/almanac')
    const frame=page.frameLocator('iframe[sandbox]').first()
    const click=(name:string)=>frame.getByRole('button',{name,exact:true}).click()
    await frame.getByLabel('校历学期').selectOption('2026-2027-1')
    await expect(frame.getByText('补上 10-07 的课')).toBeVisible()
    for(const width of [320,1280]){
      await page.setViewportSize({width,height:920})
      expect(await frame.locator('#root').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
    }
    if(process.env.PC_USST_SCREENSHOT)await page.screenshot({path:'docs/images/usst-calendar.png'})
    await click('课程管理')
    await click('新增课程')
    await frame.getByPlaceholder('2026-2027-1').fill('2026-2027-1')
    await frame.getByLabel('课程名').fill('程序设计')
    await frame.getByLabel('上课日期').fill('2026-09-24')
    await frame.getByLabel('每周重复次数').fill('3')
    await click('保存课程')
    await expect(frame.getByText('程序设计',{exact:true})).toHaveCount(3)
    await frame.getByLabel('只看停课').check()
    await expect(frame.getByText(/国庆节停课/)).toBeVisible()
    page.on('dialog',d=>void d.accept())
    await click('恢复上课')
    await expect(frame.getByText('程序设计',{exact:true})).toHaveCount(0)
    await frame.getByLabel('只看停课').uncheck()
    await frame.getByRole('button',{name:'编辑'}).first().click()
    await frame.getByLabel('上课地点').fill('实验楼')
    await click('保存课程')
    await expect(frame.getByText(/实验楼/)).toBeVisible()
  }finally{await app.close();tmp.remove()}
})
