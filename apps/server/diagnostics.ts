import type { TraceEntry } from '@pc/protocol'
import { AppError } from './errors.ts'

// Never retain input, output, user text, remote URLs or exception messages.
export class Metrics {
  private recent:TraceEntry[]=[]
  private calls=0
  private failures=0
  private total=0

  async measure<T>(kind:string,key:string,work:()=>Promise<T>) {
    const start=performance.now()
    let code='OK'
    try {return await work()}
    catch (e) {
      code=e instanceof AppError?e.code:'FAILED'
      this.failures++
      throw e
    } finally {
      const ms=Math.round((performance.now()-start)*10)/10
      this.total+=ms
      this.calls++
      this.recent.unshift({kind,key,code,ms,time:new Date().toISOString()})
      if (this.recent.length>100) this.recent.pop()
    }
  }

  snapshot() {
    return {calls:this.calls,failures:this.failures,meanMs:this.calls?Math.round(this.total*10/this.calls)/10:0,recent:this.recent}
  }
}
