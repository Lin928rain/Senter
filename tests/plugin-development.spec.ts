import { test, expect } from '@playwright/test'
import { mkdtempDisposableSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { buildServer } from '../apps/server/app.ts'
import { openPreview, testPlugin } from '../tools/plugin-runner.ts'
import { bundle } from '../tools/bundle.ts'

function client(address:string) {
  const env={...process.env,PC_PORT:new URL(address).port}
  return async (...args:string[])=>{
    const {stdout}=await promisify(execFile)(process.execPath,['apps/cli/main.ts',...args],{env})
    return JSON.parse(stdout)
  }
}

test('独立资源、动态模块、私有附件、路由参数及全屏返回保留草稿',async ({page})=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'pc-assets-'))
  const app=await buildServer({dataDir:join(tmp.path,'data'),web:true})
  const dir=join(tmp.path,'demo')
  const id='demo.assets'
  try {
    const address=await app.listen({host:'127.0.0.1',port:0})
    const cli=client(address)
    mkdirSync(join(dir,'assets'),{recursive:true})
    writeFileSync(join(dir,'assets','label.json'),'{"name":"旅途"}')
    writeFileSync(join(dir,'assets','mark.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
    writeFileSync(join(dir,'lazy.ts'),'export const title="详情"')
    writeFileSync(join(dir,'manifest.json'),JSON.stringify({
      id,name:'文件',version:'1.0.0',description:'测试包',apiVersion:1,permissions:['files'],icon:'folder',iconAsset:'assets/mark.png',
      contributes:{pages:[{id:'main',title:'文件',navigation:true,keepAlive:true,fullscreen:true},{id:'detail',title:'内容'}]}
    }))
    writeFileSync(join(dir,'frontend.tsx'),`
      import type {Frontend,ViewProps} from '@pc/plugin-sdk'
      export default ((React)=>{
        function Main({files,assetUrl,openPage}:ViewProps){
          const [status,setStatus]=React.useState('')
          return <section>
            <input aria-label="草稿"/>
            <button onClick={async()=>{
              const label=await (await fetch(assetUrl('assets/label.json'))).json()
              const lazy=await import('./lazy')
              openPage('detail',{title:label.name+' & '+lazy.title})
            }}>查看内容</button>
            <button onClick={async()=>{
              await files!.upload('cache/item',new Blob(['文件正文']))
              setStatus(await (await files!.download('cache/item')).text())
            }}>上传附件</button>
            <span>{status}</span>
          </section>
        }
        return {pages:{main:Main,detail:({params})=><p>{params.title}</p>}}
      }) satisfies Frontend
    `)
    const checked=await cli('plugin','check',dir)
    expect(checked.assets).toContain('assets/label.json')
    expect(checked.assets.some((a:string)=>a.startsWith('assets/chunks/'))).toBe(true)
    const zip=await cli('plugin','pack',dir)
    await cli('install',zip.path,zip.digest)
    await page.goto(address+'/#/p/'+id+'/main')
    await page.getByLabel('草稿').fill('需保留')
    await page.getByRole('button',{name:'上传附件'}).click()
    await expect(page.getByText('文件正文')).toBeVisible()
    expect((await cli('usage',id)).cacheBytes).toBe(12)
    await page.getByRole('button',{name:'全屏显示'}).click()
    await expect(page.locator('.rail')).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(page.locator('.rail')).toBeVisible()
    await page.getByRole('button',{name:'查看内容'}).click()
    await expect(page.getByText('旅途 & 详情')).toBeVisible()
    await page.goBack()
    await expect(page.getByLabel('草稿')).toHaveValue('需保留')
    await page.getByRole('navigation',{name:'主导航'}).getByText('设置').click()
    await page.getByRole('button',{name:'文件权限',exact:true}).click()
    page.once('dialog',dialog=>dialog.accept())
    await page.getByRole('button',{name:'清除缓存'}).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect((await cli('usage',id)).cacheBytes).toBe(0)
  } finally {await page.close();await app.close()}
})

test('开发工具在隔离框架内验收动态导入和交互，并提供诊断记录',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'pc-frame-'))
  const source=dir.path
  writeFileSync(join(source,'manifest.json'),JSON.stringify({
    id:'demo.isolated',name:'隔离测试',version:'1.0.0',description:'测试包',apiVersion:1,permissions:[],sandbox:true,icon:'folder',
    contributes:{pages:[{id:'main',title:'测试',navigation:true,resource:'get'}],
      resources:[{id:'get',title:'读取',description:'读取',inputSchema:{type:'object'},outputSchema:{type:'object'}}]}
  }))
  writeFileSync(join(source,'backend.ts'),'export const resources={get(){return {text:"测试"}}}')
  writeFileSync(join(source,'lazy.ts'),'export const title="已切换"')
  writeFileSync(join(source,'frontend.tsx'),`
    export default React=>({pages:{main:({result})=>{
      const [text,set]=React.useState(result.text)
      return <button onClick={async()=>set((await import('./lazy')).title)}>{text}</button>
    }}})`)
  writeFileSync(join(source,'plugin.test.json'),JSON.stringify({
    ui:[{view:'page/main',width:320,button:'测试',text:'已切换'}]
  }))
  const result=await testPlugin(await bundle(source),source)
  expect(result.interactions).toBe(1)
  expect(result.diagnostics.calls).toBeGreaterThan(0)
})

test('完整模板从创建到验收和安装，网页与 CLI 共用数据、设置和启停状态',async ({page})=>{
  test.setTimeout(80000)
  const tmp=mkdtempDisposableSync(join(tmpdir(),'pc-build-'))
  const app=await buildServer({dataDir:join(tmp.path,'data'),web:true})
  try {
    const address=await app.listen({host:'127.0.0.1',port:0})
    const cli=client(address)
    const id='trial.library'
    const dir=join(tmp.path,'自定义插件')
    await cli('plugin','new',id,dir,'--name','书房')
    const checked=await cli('plugin','test',dir)
    expect(checked).toMatchObject({temporary:true,passed:true,interactions:1,skipped:[]})
    expect(checked.widths).toEqual(expect.arrayContaining([240,359,360,361,720]))
    expect(await cli('catalog')).toEqual([])
    const packed=await cli('plugin','pack',dir)
    const {digest}=await cli('inspect',packed.path)
    expect(digest).toBe(checked.digest)
    await cli('install',packed.path,digest)
    const schema=await cli('schema',id,'call','log')
    expect(schema.risk).toBe('write')
    await expect(cli('validate',id,'call','log','{}')).rejects.toThrow(/INVALID_INPUT/)
    const input=JSON.stringify(schema.example)
    expect(await cli('validate',id,'call','log',input)).toMatchObject({valid:true,executed:false})
    expect((await cli('read',id,'recent')).result).toEqual([])
    await cli('call',id,'log',input)
    await page.goto(address)
    await expect(page.locator('.tile')).toHaveCount(0)
    await page.getByRole('button',{name:'添加磁贴'}).click()
    await page.getByText('最近阅读',{exact:true}).click()
    await expect(page.getByText(schema.example.title)).toBeVisible()
    await page.getByLabel('书名').fill('新书')
    await page.getByRole('button',{name:'记录',exact:true}).click()
    await expect(page.getByText('新书')).toBeVisible()
    const {widgets}=await cli('dashboard')
    expect((await cli('widget',widgets[0].id)).result[0].title).toBe('新书')
    const settings=await cli('settings',id)
    settings.settings.chart=false
    const updated=await cli('settings',id,JSON.stringify(settings))
    expect(updated.settings.chart).toBe(false)
    await expect(cli('settings',id,JSON.stringify(settings))).rejects.toThrow(/CONFLICT/)
    await expect(page.locator('.track')).toHaveCount(0,{timeout:6000})
    await cli('disable',id)
    expect(await cli('catalog')).toEqual([])
    await cli('enable',id)
    expect((await cli('read','pc://'+id+'/recent')).result).toHaveLength(2)
    await expect(cli('uninstall',id)).rejects.toThrow(/confirm/)
    await cli('uninstall',id,'--confirm','uninstall')
    expect((await cli('state')).plugins).toHaveLength(0)
  } finally { await app.close(); tmp.remove() }
})

test('自动验收能指出缺失视图、错误宽度和塌缩输入框',async ()=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'pc-invalid-ui-'))
  try {
    writeFileSync(join(tmp.path,'manifest.json'),JSON.stringify({
      apiVersion:1,id:'trial.invalid',name:'布局检查',version:'0.1.0',description:'宽度错误测试',icon:'blocks',
      permissions:[],contributes:{widgets:[{id:'bad',title:'测试',description:'测试',size:[9,6],minSize:[5,4]}]}
    }))
    const file=join(tmp.path,'frontend.tsx')
    writeFileSync(file,'export default ()=>({widgets:{}})')
    await expect(testPlugin(await bundle(tmp.path))).rejects.toThrow(/widget\/bad @ 240 px.*缺少视图/)
    writeFileSync(file,'export default React=>({widgets:{bad:()=> <div style={{width:900}}>宽内容</div>}})')
    await expect(testPlugin(await bundle(tmp.path))).rejects.toThrow(/widget\/bad @ 240 px.*横向溢出/)
    writeFileSync(file,'export default React=>({widgets:{bad:()=> <input style={{width:16}}/>}})')
    await expect(testPlugin(await bundle(tmp.path))).rejects.toThrow(/输入框宽度不足/)
  } finally {tmp.remove()}
})

test('开发预览并排显示独立实例，尺寸变化保留输入，窄屏能提交并反映全局设置',async ({page})=>{
  const lab=await openPreview(await bundle('templates/full'))
  try {
    const cli=client(lab.url)
    await page.goto(lab.url)
    const name=page.getByLabel('书名').first()
    await name.fill('未提交的草稿')
    await page.getByRole('button',{name:'并排对照'}).click()
    const frames=page.locator('.lab-frame')
    await expect(frames).toHaveCount(2)
    const width=page.getByLabel('宽度',{exact:true})
    for (const size of [240,280,320,360,480,720]) {
      await width.fill(String(size))
      await expect(frames.first()).toHaveCSS('width',size+'px')
      await expect(name).toHaveValue('未提交的草稿')
      expect((await name.boundingBox())!.width).toBeGreaterThan(80)
    }
    await page.getByLabel('高度',{exact:true}).fill('216')
    await expect(frames.first()).toHaveCSS('height','216px')
    await expect(page.getByLabel('书名').last()).toHaveValue('')
    await page.getByLabel('书名').last().fill('来自窄磁贴')
    await frames.last().getByRole('button',{name:'记录',exact:true}).click()
    await expect(frames.first()).toContainText('来自窄磁贴')
    await expect(name).toHaveValue('未提交的草稿')
    expect((await cli('read','demo.reading','recent')).result[0].title).toBe('来自窄磁贴')
    await page.getByRole('button',{name:'插件设置'}).click()
    await page.getByRole('switch',{name:'显示时长图'}).click()
    await page.getByRole('button',{name:'保存'}).click()
    await expect(page.locator('.track')).toHaveCount(0)
    await page.getByRole('button',{name:'并排对照'}).click()
    await width.fill('240')
    await page.getByRole('button',{name:'切换明暗'}).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
    for (const w of [320,390,768,1024,1366,1920]) {
      await page.setViewportSize({width:w,height:720})
      expect(await page.evaluate(()=>document.body.scrollWidth<=innerWidth)).toBe(true)
    }
    await page.getByRole('button',{name:'刷新数据'}).click()
    await expect(name).toHaveValue('未提交的草稿')
  } finally {await page.close(); await lab.close()}
})
