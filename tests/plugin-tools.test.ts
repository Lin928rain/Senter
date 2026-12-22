import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { bundle } from '../tools/bundle.ts'
import { testPlugin } from '../tools/plugin-runner.ts'

async function dev(...args:string[]) {
  const {stdout}=await promisify(execFile)(process.execPath,['apps/cli/main.ts','plugin',...args],{
    env:{...process.env,PC_PORT:'0'}
  })
  return JSON.parse(stdout)
}

test('无界面插件从空目录生成，离线检查和 ZIP 验收无需个人服务',async t=>{
  const temp=mkdtempDisposableSync(join(tmpdir(),'pc-headless-'))
  t.after(()=>temp.remove())
  const dir=join(temp.path,'新插件')
  await assert.rejects(dev('new','invalid',dir),/插件清单/)
  const result=await dev('new','demo.time',dir,'--template','headless','--name','本地时钟')
  assert.equal(result.files.includes('frontend.tsx'),false)
  await assert.rejects(dev('new','demo.other',dir),/目录非空/)
  const checked=await dev('check',dir)
  const packed=await dev('pack',dir)
  assert.equal(packed.name,'本地时钟')
  assert.equal(checked.digest,packed.digest)
  const tested=await dev('test',packed.path)
  assert.equal(tested.id,'demo.time')
  assert.deepEqual(tested.checks,['resources/now'])
  assert.deepEqual(tested.views,[])
  assert.equal(tested.typechecked,false)
  writeFileSync(join(dir,'backend.ts'),'export const resources = {now: () => 1 as string}')
  await assert.rejects(dev('check',dir),/TS2352/)
})

test('静态检查不加载入口，运行验收拒绝错误导出、输出、期望及高风险测试',async t=>{
  const temp=mkdtempDisposableSync(join(tmpdir(),'pc-contract-'))
  t.after(()=>temp.remove())
  const dir=temp.path
  await dev('new','demo.time',dir,'--template','headless')
  const backend=join(dir,'backend.ts')
  writeFileSync(backend,"import 'node:fs'; export const resources={}")
  await assert.rejects(bundle(dir),/后端不支持导入 node:fs/)
  writeFileSync(backend,"import 'node:os'; export const resources={}")
  await assert.rejects(bundle(dir),/后端不支持导入 node:os/)
  writeFileSync(backend,'throw new Error("入口运行了")')
  assert.equal((await dev('check',dir)).valid,true)
  await assert.rejects(testPlugin(await bundle(dir),dir),/入口运行了/)
  writeFileSync(backend,'export const resources={}')
  await assert.rejects(testPlugin(await bundle(dir),dir),/未实现/)
  writeFileSync(backend,'export const resources={now:()=>5}')
  await assert.rejects(testPlugin(await bundle(dir),dir),/返回值不符合/)
  const plan=join(dir,'plugin.test.json')
  writeFileSync(plan,'{"steps":[{"read":"now","expect":"文本"}]}')
  writeFileSync(backend,'export const resources={now:()=>new Date().toISOString()}')
  await assert.rejects(testPlugin(await bundle(dir),dir),/expect/)
  const path=join(dir,'manifest.json')
  const manifest=JSON.parse(readFileSync(path,'utf8'))
  manifest.contributes.actions=[{...manifest.contributes.resources[0],id:'erase',risk:'destructive'}]
  writeFileSync(path,JSON.stringify(manifest))
  writeFileSync(backend,'export const resources={now:()=>new Date().toISOString()}, actions={erase:()=>new Date().toISOString()}')
  writeFileSync(plan,'{"steps":[{"call":"erase"}]}')
  await assert.rejects(testPlugin(await bundle(dir),dir),/高风险/)
  writeFileSync(plan,'{"steps":[{"call":"erase","read":"now"}]}')
  await assert.rejects(testPlugin(await bundle(dir),dir),/格式错误/)
})
