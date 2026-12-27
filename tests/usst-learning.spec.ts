import { test, expect } from '@playwright/test'
import { mkdtempDisposableSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildServer } from '../apps/server/app.ts'
import { bundle } from '../tools/bundle.ts'
import { API } from '../packages/protocol/index.ts'
import type { Board } from '../plugins/usst-jwgl/learning-model.ts'

test('课程门户 · 跨平台筛选、绑定、资料、提醒与联动',async({page})=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'usst-portal-'))
  const app=await buildServer({dataDir:tmp.path,web:true,offline:true})
  try{
    const pkg=await bundle('plugins/usst-jwgl')
    const installed=await app.inject({method:'POST',url:API+'/packages/install',payload:pkg.zip,
      headers:{'content-type':'application/zip','x-pc-client':'1','x-pc-digest':pkg.bundle.digest}})
    expect(installed.statusCode).toBe(200)
    const address=await app.listen({host:'127.0.0.1',port:0})
    const state:Board={revision:0,connected:true,updated:{tron:0,cx:0},links:[],courses:[],tasks:[],notices:[]}
    const frame=page.frameLocator('iframe[sandbox]').first()
    const btn=(name:string)=>frame.getByRole('button',{name,exact:true})
    await page.route('**/plugins/campus.usst/resources/learning',r=>r.fulfill({json:{result:state}}))
    await page.route('**/plugins/campus.usst/actions/*',async r=>{
      const key=r.request().url().split('/').at(-1)
      const input=r.request().postDataJSON()
      expect(input.revision).toBe(state.revision)
      if(key==='homework')return r.fulfill({json:{result:{description:'练习',status:'已批阅',feedback:'批改意见',score:'95',questions:['第 1 题'],files:[{name:'课堂.txt',available:true}]}}})
      if(key==='work-file')return r.fulfill({json:{result:{name:'课堂.txt',token:'demo-token'}}})
      if(key==='sync-learning'){
        const src=input.source as 'tron'|'cx',tron=src==='tron'
        const course=tron?'tron:1':'cx:2:3'
        state.courses.push({id:course,courseId:tron?'1':'2',classId:tron?'':'3',name:tron?'数据结构':'数据结构实验'})
        state.updated[src]=Date.now()
        state.tasks.push({id:src+':1',course,title:tron?'栈与队列':'二叉树遍历',done:false,due:Date.now()+(tron?2:4)*86400000,minutes:0,sent:false})
        if(!tron)state.notices.push({id:'cx:3',course,title:'实验分组',body:'请在周五前确认分组。',time:Date.now()})
      }else if(key==='link-courses')state.links=input.link?[{tron:input.tron,cx:input.cx}]:[]
      else if(key==='work-reminder')state.tasks.find(t=>t.id===input.id)!.minutes=input.minutes
      else if(key==='send-homework')state.tasks.find(t=>t.id===input.id)!.sent=true
      const materials=key==='course-content'?[{id:'12',kind:'资料',title:'示例讲义',files:['第一章.pdf']},{id:'13',kind:'作业',title:'上次练习',files:[]}]:undefined
      await r.fulfill({json:{result:{revision:++state.revision,materials}}})
    })
    await page.route('**/plugins/campus.usst/network/download',r=>{
      expect(r.request().postDataJSON()).toEqual({token:'demo-token'})
      return r.fulfill({contentType:'application/octet-stream',body:Buffer.alloc(6*1024*1024,65)})
    })
    await page.goto(address+'/#/p/campus.usst/learning')
    await btn('同步一网畅学').press('Enter')
    await expect(frame.getByText('栈与队列',{exact:true})).toBeVisible()
    await btn('作业详情').click()
    await expect(frame.getByText(/批改意见/)).toBeVisible()
    const download=page.waitForEvent('download',{timeout:5000})
    await btn('下载附件').click()
    const saved=await download
    expect(saved.suggestedFilename()).toBe('课堂.txt')
    expect(statSync(await saved.path()).size).toBe(6*1024*1024)
    await btn('同步超星').click()
    await expect(frame.getByText('二叉树遍历',{exact:true})).toBeVisible()
    await frame.getByLabel('栈与队列的提醒').selectOption('60')
    await expect(frame.getByLabel('栈与队列的提醒')).toHaveValue('60')
    for(const width of [320,390,768,1024,1440,1920,2560]){
      await page.setViewportSize({width,height:830})
      await expect.poll(()=>frame.locator('body').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
    }
    await page.setViewportSize({width:1216,height:820})
    await frame.getByLabel('筛选平台课程').selectOption('tron:1')
    await expect(frame.getByText('二叉树遍历',{exact:true})).toHaveCount(0)
    await btn('课程资料').click()
    await btn('查看资料').click()
    await expect(frame.getByText(/第一章.pdf/)).toBeVisible()
    await btn('作业详情').click()
    await expect(frame.getByText(/批改意见/)).toBeVisible()
    await frame.getByLabel('一网畅学课程').selectOption('tron:1')
    await frame.getByLabel('超星课程').selectOption('cx:2:3')
    await btn('绑定课程').click()
    await expect(btn('解绑')).toBeVisible()
    await btn('公告').click()
    await frame.getByText(/实验分组/).click()
    await expect(frame.getByText('请在周五前确认分组。')).toBeVisible()
    await btn('作业').click()
    await expect(frame.getByText('二叉树遍历',{exact:true})).toBeVisible()
    if(process.env.PC_USST_SCREENSHOT)await page.screenshot({path:'docs/images/usst-learning.png'})
    await btn('发送到待办').first().click()
    await expect(btn('已发送事件')).toBeDisabled()
    await btn('课程资料').click()
    await btn('解绑').click()
    await expect(btn('解绑')).toHaveCount(0)
    await btn('作业').click()
    await expect(frame.getByText('二叉树遍历',{exact:true})).toHaveCount(0)
  }finally{await page.close();await app.close();tmp.remove()}
})
