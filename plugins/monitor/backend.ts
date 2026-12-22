import os from 'node:os'
import type { Backend, JobEvent } from '@pc/plugin-sdk'
import type { Sample } from './types'

const samples: Sample[] = []
const states = { cpu: alarm(), memory: alarm() }
function alarm() { return { limit: 0, consecutive: 0, active: false } }
function ticks() {
  const cores = os.cpus()
  let total = 0, idle = 0
  for (const {times} of cores) {
    total += times.user + times.nice + times.sys + times.irq + times.idle
    idle += times.idle
  }
  return {total,idle,cores:cores.length,model:cores[0]?.model ?? '未知处理器'}
}
let previous = ticks()
const percent = (n: number) => Math.min(100, Math.max(0,Math.round(n * 1000) / 10))
function sample() {
  const next = ticks()
  const delta = next.total - previous.total
  const cpu = delta > 0 && next.cores === previous.cores ? percent(1 - (next.idle - previous.idle) / delta) : null
  previous = next
  const totalBytes = os.totalmem(), usedBytes = Math.max(0, totalBytes - os.freemem())
  const now = Date.now()
  const value = {at:new Date(now).toISOString(),cpu,memory:percent(usedBytes / totalBytes),usedBytes,totalBytes,uptime:os.uptime()}
  const cutoff = new Date(now - 900000).toISOString()
  if (samples.length && samples.at(-1)!.at > value.at) samples.length = 0
  samples.push(value)
  while (samples.length > 451 || samples[0].at < cutoff) samples.shift()
  return value
}
function current() { return samples.at(-1) ?? sample() }

export const jobs: Backend['jobs'] = {
  sample(_, {settings}) {
    // A resource read may have initialized the baseline just before the first tick.
    const elapsed = Date.now() - Date.parse(samples.at(-1)?.at ?? '')
    if (elapsed >= 0 && elapsed < 1000) return []
    const value = sample()
    const events: JobEvent[] = []
    for (const key of ['cpu','memory'] as const) {
      const limit = Number(settings[key]) || 0
      if (states[key].limit !== limit) states[key] = {...alarm(), limit}
      const state = states[key], reading = value[key]
      if (!limit || reading == null) { state.consecutive = 0; continue }
      state.consecutive = reading >= limit ? state.consecutive + 1 : 0
      if (reading < limit - 5) state.active = false
      if (state.consecutive >= 3 && !state.active) {
        state.active = true
        events.push({type:key + '-high', title:(key === 'cpu' ? '处理器' : '内存') + '持续高负载',
          body:'连续三次采样达到 ' + limit + '%，当前 ' + reading + '%。'})
      }
    }
    return events
  }
}
export const resources: Backend['resources'] = {
  current,
  history(input,{settings}) {
    current()
    const window = Number(input.window ?? settings.window)
    const cutoff = new Date(Date.now() - window * 1000).toISOString()
    return {model:previous.model,cores:previous.cores,platform:os.platform() + ' · ' + os.arch(),window,
      samples:samples.filter(s => s.at >= cutoff)}
  }
}
