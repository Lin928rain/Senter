import assert from 'node:assert/strict'
import test from 'node:test'
import os from 'node:os'
import type { History } from '../plugins/monitor/types.ts'

test('模拟全天采样，历史窗口有界，持续高负载只告警一次并在恢复后重新布防', async t => {
  let now = Date.now()
  let free = 10
  let idle = 0
  t.mock.method(Date,'now',()=>now)
  t.mock.method(os,'totalmem',()=>100)
  t.mock.method(os,'freemem',()=>free)
  t.mock.method(os,'cpus',()=>[{model:'test',times:{idle:++idle,user:idle*9,sys:0,irq:0,nice:0}}])
  const { jobs, resources } = await import('../plugins/monitor/backend.ts')
  const context = {data:{},settings:{cpu:'80',memory:'90',window:'900'}}
  const history = async (window:string) => await resources!.history({window},context) as History
  const tick = async () => {
    now += 2000
    return jobs!.sample({},context)
  }
  await resources!.current({},context)
  await jobs!.sample({},context)
  assert.equal((await history('60')).samples.length,1)
  assert.deepEqual(await tick(),[])
  assert.deepEqual(await tick(),[])
  assert.deepEqual((await tick()).map(e=>e.type),['cpu-high','memory-high'])
  for(let i=3;i<43200;i++) assert.equal((await tick()).length,0)
  assert.equal((await history('900')).samples.length,451)
  assert.equal((await history('60')).samples.length,31)
  free=20
  await tick()
  free=9
  await tick()
  await tick()
  assert.deepEqual((await tick()).map(e=>e.type),['memory-high'])
  now += 3600000
  await tick()
  assert.equal((await history('900')).samples.length,1)
})
