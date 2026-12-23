import { parentPort, workerData } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { getQuickJS, type QuickJSHandle } from 'quickjs-emscripten'
import { messageOf } from './errors.ts'

const port = parentPort!
const { source, contributes, dataVersion, system } = workerData
const MiB = 1024 * 1024

async function start() {
  const vm = (await getQuickJS()).newContext()
  vm.runtime.setMemoryLimit(96 * MiB)
  vm.runtime.setMaxStackSize(512 * 1024)
  // Only primitives cross this boundary. In particular no general-purpose import,
  // filesystem path, URL, or property name supplied by a plugin reaches Node.
  function expose(name:string, callback:()=>string) {
    using fn = vm.newFunction(name, () => vm.newString(callback()))
    vm.setProp(vm.global,name,fn)
  }
  expose('randomUUID', randomUUID)
  vm.unwrapResult(vm.evalCode(`
    globalThis.crypto = Object.freeze({ randomUUID })
    globalThis.structuredClone = value => value === undefined ? value : JSON.parse(JSON.stringify(value))
  `)).dispose()
  const metrics = ['cpus','totalmem','freemem','uptime','platform','arch'] as const
  if (system) for (const name of metrics) expose('__'+name, () => JSON.stringify(os[name]()))
  vm.runtime.setModuleLoader(name => {
    if (name === 'pc:backend') return source
    if (name === 'node:crypto') return 'export const randomUUID = globalThis.crypto.randomUUID'
    if (name === 'node:os' && system) return metrics.map(key =>
      'export const '+key+' = () => JSON.parse(globalThis.__'+key+'())'
    ).join('\n') + '\nexport default {'+metrics.join(',')+'}'
    throw new Error('插件后端不允许导入 '+name.slice(0,100))
  })

  const timers = new Map<number,{timer:NodeJS.Timeout;fn:QuickJSHandle}>()
  let seq = 0
  function clear(id:number) {
    const entry = timers.get(id)
    if (entry) { clearTimeout(entry.timer); entry.fn.dispose(); timers.delete(id) }
  }
  function drain() { vm.unwrapResult(vm.runtime.executePendingJobs()) }
  using schedule = vm.newFunction('setTimeout', (callback, delay) => {
    if (!callback || timers.size >= 64) throw new Error('定时器不可用')
    const id = ++seq
    const fn = callback.dup()
    const timer = setTimeout(() => {
      vm.unwrapResult(vm.callFunction(fn,vm.undefined)).dispose()
      clear(id)
      drain()
    },delay ? vm.getNumber(delay) : 0)
    timers.set(id,{timer,fn})
    return vm.newNumber(id)
  })
  using cancel = vm.newFunction('clearTimeout', id => { if (id) clear(vm.getNumber(id)) })
  vm.setProp(vm.global,'setTimeout',schedule)
  vm.setProp(vm.global,'clearTimeout',cancel)
  async function settle(value:QuickJSHandle) {
    const pending = vm.resolvePromise(value)
    drain()
    return vm.unwrapResult(await pending)
  }
  const entry = readFileSync(new URL('./guest.mjs',import.meta.url),'utf8')
  using module = vm.unwrapResult(vm.evalCode(entry,'entry.mjs',{type:'module'}))
  using exports = await settle(module)
  using validate = vm.getProp(exports,'validate')
  using schema = vm.newString(JSON.stringify({contributes,dataVersion}))
  vm.unwrapResult(vm.callFunction(validate,vm.undefined,schema)).dispose()
  const invoke = vm.getProp(exports,'invoke')
  const callbacks=new Map<number,QuickJSHandle>()
  let current=0
  port.on('message', async request => {
    if (request.answer!==undefined) {
      const resolve=callbacks.get(request.answer)
      if (!resolve) return
      callbacks.delete(request.answer)
      try {
        using raw=vm.newString(request.payload)
        vm.unwrapResult(vm.callFunction(resolve,vm.undefined,raw)).dispose()
        drain()
      } finally { resolve.dispose() }
      return
    }
    const token=++current
    let requests=0
    try {
      using bridge=request.network || request.files || request.database || request.progress || request.services ? vm.newFunction('send',(raw,resolve)=>{
        if (current!==token || !raw || vm.typeof(raw)!=='string' || !resolve || vm.typeof(resolve)!=='function')
          throw new Error('NETWORK_DENIED')
        const payload=vm.getString(raw)
        if (++requests>1024 || callbacks.size>=16 || Buffer.byteLength(payload)>1024*1024) throw new Error('REQUEST_LIMIT')
        const id=++seq
        callbacks.set(id,resolve.dup())
        port.postMessage({exchange:id,payload})
      }) : undefined
      using input = vm.newString(JSON.stringify(request))
      using result = vm.unwrapResult(vm.callFunction(invoke,vm.undefined,input,bridge ?? vm.undefined))
      using reply = await settle(result)
      const {output,data,emitted,reminders} = JSON.parse(vm.getString(reply))
      if (typeof output !== 'string') throw new Error('必须返回 JSON')
      if (request.kind === 'migrate') {
        if (Buffer.byteLength(output) > 32 * MiB) throw new Error('迁移结果超过 32 MiB')
        port.postMessage({output})
        return
      }
      const writes = request.kind === 'actions' || request.kind === 'jobs'
      if (writes && typeof data !== 'string') throw new Error('必须返回 JSON')
      if (Buffer.byteLength(output) > 4 * MiB || (data && Buffer.byteLength(data) > 8 * MiB)) {
        throw new Error('单次结果不能超过 4 MiB，插件数据不能超过 8 MiB')
      }
      if (emitted && Buffer.byteLength(emitted)>128*1024) throw new Error('事件过大')
      if (reminders && Buffer.byteLength(reminders)>128*1024) throw new Error('提醒过大')
      port.postMessage({output,data,emitted,reminders})
    } catch (error) {
      port.postMessage({ error: messageOf(error).slice(0, 300) || '插件调用失败' })
    } finally {
      current++
      for (const cb of callbacks.values()) cb.dispose()
      callbacks.clear()
      for (const id of timers.keys()) clear(id)
    }
  })
  for (const id of timers.keys()) clear(id)
  port.postMessage({ ready: true })
}

start().catch(error => port.postMessage({ error: messageOf(error).slice(0, 300) || '插件加载失败' }))
