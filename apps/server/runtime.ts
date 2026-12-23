import { Worker } from 'node:worker_threads'
import type { Context, Data, MigrationInput } from '../../packages/plugin-sdk/index.ts'
import type { Bundle } from './packages.ts'
import { AppError } from './errors.ts'
import type { NetworkBroker } from './network.ts'
import type { PrivateStore } from './private-store.ts'

interface Reply { reminders?:string; emitted?: string; ready?: boolean; error?: string; data?: string; output: string }
export type ServiceBridge=(request:Record<string,unknown>,signal:AbortSignal)=>Promise<unknown>

// One worker per enabled backend. The registry serializes calls for each plugin.
// Worker owns the QuickJS instance. The parent enforces wall time even on a stalled VM.
export class Runtime {
  private worker: Worker
  private pending?: { resolve: (value: Reply) => void; reject: (err: Error) => void }
  private timeout?: NodeJS.Timeout
  private stopped = false
  private exchange?:{broker?:NetworkBroker; controller:AbortController; writable:boolean; progress?:(percent:number)=>void;service?:ServiceBridge}
  private storage:PrivateStore
  private manifest:Bundle['manifest']
  private onFailure: (message: string) => void

  private constructor(bundle: Bundle, storage:PrivateStore, onFailure: (message: string) => void) {
    this.storage=storage
    this.manifest=bundle.manifest
    this.onFailure = onFailure
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), {
      workerData: { source: bundle.backend, system: bundle.manifest.permissions.includes('system'), dataVersion: bundle.manifest.dataVersion ?? 1, contributes: bundle.manifest.contributes },
      resourceLimits: { maxOldGenerationSizeMb: 96, stackSizeMb: 4 }
    })
    this.worker.on('message', (reply: Reply | {exchange:number;payload:string}) => {
      if ('exchange' in reply) {
        const active=this.exchange
        if (!active) return
        const answer=(result:unknown)=>{
          if (active===this.exchange) this.worker.postMessage({answer:reply.exchange,payload:JSON.stringify(result)})
        }
        try {
          const payload=JSON.parse(reply.payload)
          if (payload?.area==='progress') {
            const n=payload.percent
            if (!active.progress || !Number.isInteger(n) || n<0 || n>100) return answer({error:'INVALID_PROGRESS'})
            active.progress(n)
            answer({})
          } else if (payload?.area==='services') {
            if (!active.service) return answer({error:'SERVICE_DENIED'})
            void active.service(payload,active.controller.signal).then(result=>answer({result}),
              e=>answer({error:e instanceof AppError?e.code:'SERVICE_FAILED'}))
          } else if (payload?.area) {
            answer({result:this.storage.invoke(this.manifest,active.writable,reply.payload)})
          } else if (active.broker) void active.broker.handle(reply.payload,active.controller.signal).then(answer)
          else answer({error:'NETWORK_DENIED'})
        } catch(e) { answer({error:e instanceof AppError?e.message:'无效请求'}) }
        return
      }
      const cancelled=this.exchange?.controller.signal.aborted
      this.exchange?.controller.abort()
      this.exchange=undefined
      clearTimeout(this.timeout)
      const next = this.pending
      this.pending = undefined
      if (cancelled) next?.reject(new AppError(409,'NETWORK_CANCELLED','网络操作已取消'))
      else if (reply.error) next?.reject(new AppError(422, 'PLUGIN_ERROR', reply.error))
      else next?.resolve(reply)
    })
    this.worker.on('error', error => this.fail(error.message.slice(0, 300)))
    this.worker.on('exit', () => this.fail('插件进程意外停止'))
  }

  static async start(bundle: Bundle, storage:PrivateStore, onFailure: (message: string) => void) {
    if (!bundle.backend) return
    const runtime = new Runtime(bundle, storage, onFailure)
    try {
      const reply = await runtime.wait()
      if (!reply.ready) throw new AppError(422, 'PLUGIN_ERROR', '启动失败')
      return runtime
    } catch (error) {
      runtime.stop()
      throw error
    }
  }

  cancelNetwork() { if (this.exchange?.broker) this.exchange.controller.abort() }

  private wait(timeout=10_000) {
    if (this.stopped || this.pending) throw new AppError(503, 'UNAVAILABLE', '插件暂不可用')
    this.timeout = setTimeout(() => this.fail('插件响应超时，已停止运行'), timeout)
    return new Promise<Reply>((resolve, reject) => { this.pending = { resolve, reject } })
  }

  call(kind: 'resources' | 'actions' | 'jobs' | 'search', key: string, input: Data, context: Context, broker?:NetworkBroker,
    job?:{timeout:number;progress:(percent:number)=>void},service?:ServiceBridge) {
    const result = this.wait(job?.timeout ?? (broker ? 60_000 : 10_000))
    const files=this.manifest.permissions.includes('files')
    const database=this.manifest.permissions.includes('database')
    const writable=kind==='jobs'||kind==='actions'
    const reminders=writable && this.manifest.permissions.includes('reminders')
    if (broker || files || database || job || service) this.exchange={broker,controller:new AbortController(),writable,progress:job?.progress,service}
    this.worker.postMessage({ kind, key, input, context, network:!!broker, files, database, progress:!!job,reminders,services:!!service })
    return result
  }

  migrate(input: MigrationInput) {
    const result = this.wait()
    const files=this.manifest.permissions.includes('files')
    const database=this.manifest.permissions.includes('database')
    if (files || database) this.exchange={controller:new AbortController(),writable:true}
    this.worker.postMessage({ kind: 'migrate', input,files,database })
    return result
  }

  private fail(message: string) {
    if (this.stopped) return
    this.onFailure(message)
    this.stop(message)
  }

  stop(message = '插件已停止') {
    if (this.stopped) return
    this.stopped = true
    this.exchange?.controller.abort()
    this.exchange=undefined
    clearTimeout(this.timeout)
    this.pending?.reject(new AppError(503, 'UNAVAILABLE', message))
    this.pending = undefined
    void this.worker.terminate()
  }
}
