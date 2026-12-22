import { Worker } from 'node:worker_threads'
import type { Context, Data, MigrationInput } from '../../packages/plugin-sdk/index.ts'
import type { Bundle } from './packages.ts'
import { AppError } from './errors.ts'

interface Reply { emitted?: string; ready?: boolean; error?: string; data?: string; output: string }

// One worker per enabled backend. The registry serializes calls for each plugin.
// Worker owns the QuickJS instance. The parent enforces wall time even on a stalled VM.
export class Runtime {
  private worker: Worker
  private pending?: { resolve: (value: Reply) => void; reject: (err: Error) => void }
  private timeout?: NodeJS.Timeout
  private stopped = false
  private onFailure: (message: string) => void

  private constructor(bundle: Bundle, onFailure: (message: string) => void) {
    this.onFailure = onFailure
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), {
      workerData: { source: bundle.backend, system: bundle.manifest.permissions.includes('system'), dataVersion: bundle.manifest.dataVersion ?? 1, contributes: bundle.manifest.contributes },
      resourceLimits: { maxOldGenerationSizeMb: 96, stackSizeMb: 4 }
    })
    this.worker.on('message', (reply: Reply) => {
      clearTimeout(this.timeout)
      const next = this.pending
      this.pending = undefined
      if (reply.error) next?.reject(new AppError(422, 'PLUGIN_ERROR', reply.error))
      else next?.resolve(reply)
    })
    this.worker.on('error', error => this.fail(error.message.slice(0, 300)))
    this.worker.on('exit', () => this.fail('插件进程意外停止'))
  }

  static async start(bundle: Bundle, onFailure: (message: string) => void) {
    if (!bundle.backend) return
    const runtime = new Runtime(bundle, onFailure)
    try {
      const reply = await runtime.wait()
      if (!reply.ready) throw new AppError(422, 'PLUGIN_ERROR', '启动失败')
      return runtime
    } catch (error) {
      runtime.stop()
      throw error
    }
  }

  private wait() {
    if (this.stopped || this.pending) throw new AppError(503, 'UNAVAILABLE', '插件暂不可用')
    this.timeout = setTimeout(() => this.fail('插件响应超时，已停止运行'), 10_000)
    return new Promise<Reply>((resolve, reject) => { this.pending = { resolve, reject } })
  }

  call(kind: 'resources' | 'actions' | 'jobs' | 'search', key: string, input: Data, context: Context) {
    const result = this.wait()
    this.worker.postMessage({ kind, key, input, context })
    return result
  }

  migrate(input: MigrationInput) {
    const result = this.wait()
    this.worker.postMessage({ kind: 'migrate', input })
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
    clearTimeout(this.timeout)
    this.pending?.reject(new AppError(503, 'UNAVAILABLE', message))
    this.pending = undefined
    void this.worker.terminate()
  }
}
