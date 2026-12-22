import test from 'node:test'
import assert from 'node:assert/strict'
import { intersects, layoutFor, type PluginInfo, type Instance } from '../packages/protocol/index.ts'
import { compact, join, move, moveCompact, place, remove, resize, slots, split } from '../apps/web/src/layout.ts'

function tile(x:number, y:number, w=8, h=5):Instance {
  return { id:crypto.randomUUID(), pluginId:'personal.notes', type:'list', config:{scope:'all'}, x,y,w,h }
}

test('轻碰和来回拖拽不累积位移，阻塞时不增加高度',()=>{
  const a=tile(0,0,11,7), b=tile(11,0,9,5)
  const items=[a,b]
  for (const x of [1,0,1,0,1,0]) assert.deepEqual(move(items,a,x,0).items,items)
  for (const x of [3,7,10,13]) for (const y of [0,1,3,4]) {
    const [first,second]=move(items,a,x,y).items
    assert.ok(!intersects(first,second))
    assert.ok(first.y+first.h<=7 && second.y+second.h<=7)
  }
  assert.deepEqual(move(items,a,0,9).items[0].y,9)
})

test('能向上或向左腾出位置，缩放止于边缘',()=>{
  const a=tile(0,0,12,6), b=tile(12,0,10,6)
  const moved=move([a,b],a,12,0).items
  assert.equal(moved[0].x,12)
  assert.equal(moved[1].x,2)
  const top=tile(0,0,24,6), bottom=tile(0,6,24,7)
  const result=move([top,bottom],top,0,7).items
  assert.equal(result[1].y,0)
  assert.equal(result[0].y,7)
  assert.deepEqual(resize([a,b],a,20,6,[5,4]),[a,b])
  assert.equal(resize([top,bottom],top,24,12,[5,4])[0].h,6)
})

test('只有明确叠放才会合并，整组移动与缩放，逐张拆出与删除',()=>{
  const a=tile(0,0),b=tile(8,0),c=tile(16,0)
  const items=[a,b,c]
  const preview=move(items,a,8,0)
  assert.equal(preview.target,b)
  assert.deepEqual(preview.items.map(i=>i.x),[8,0,16])
  assert.deepEqual(move(items,a,16,0).items.map(i=>i.x),[16,0,8])
  assert.equal(move(items,a,20,0).target,undefined)
  assert.equal(move(items,a,5,0).target,undefined)
  const pair=join(items,a,b)
  assert.equal(slots(pair).length,2)
  const placed=place(pair,pair[1],{x:0,y:3,w:12,h:7})
  assert.deepEqual(placed.map(a=>[a.x,a.y,a.w,a.h]),[[0,3,12,7],[0,3,12,7],[16,0,8,5]])
  const triple=join(pair,c,pair[0])
  assert.equal(slots(triple).length,1)
  const detached=split(triple,triple[1])!
  assert.equal(slots(detached).length,2)
  assert.equal(detached[2].id,b.id)
  assert.equal(detached[2].stackId,undefined)
  assert.ok(!intersects(detached[0],detached[2]))
  assert.equal(remove(detached,detached[0])[0].stackId,undefined)
})

test('窄屏重排和交换保留宽屏坐标',()=>{
  const a=tile(0,0), b=tile(8,0), c=tile(16,0,8,4)
  const items=[a,b,c]
  assert.equal(moveCompact(items,a,260).target,b)
  const swapped=moveCompact(items,a,260).items
  assert.deepEqual(compact(swapped).map(i=>i.id),[b.id,a.id,c.id])
  const sorted=moveCompact(swapped,a,235).items
  assert.deepEqual(compact(sorted).map(i=>i.id),[b.id,c.id,a.id])
  assert.deepEqual(sorted.map(i=>i.x),[0,8,16])
})

test('三档投影以实际画布为准，不跨行回填，不改变原始坐标', () => {
  const items = [tile(0,0),tile(8,0),tile(16,0),tile(0,5,15),tile(15,5)]
  const original = structuredClone(items)
  for (const width of [240,280,320,360,480,651,652,720,1099,1100,1366,1920]) {
    const layout = layoutFor(items,[],width)
    assert.equal(layout.mode,width < 652 ? 'compact' : width < 1100 ? 'medium' : 'wide')
    for (const box of layout.boxes) assert.ok(box.x >= 0 && box.x+box.width <= width+1e-6 && box.y+box.height <= layout.total)
  }
  const medium = layoutFor(items,[],652)
  assert.deepEqual(medium.boxes.map(b => [b.x,b.y,b.width]),[[0,0,320],[332,0,320],[0,260,320],[0,520,652],[0,780,320]])
  const swap = moveCompact(items,items[0],0,332,medium)
  assert.equal(swap.target,items[1])
  assert.equal(swap.items[0].compactOrder,1)
  assert.deepEqual(items,original)
})

test('插件高度和首选宽度作用于整组，手动设置优先，编辑时能找回隐藏磁贴', () => {
  const plugins = [{manifest:{id:'personal.notes',contributes:{widgets:[
    {id:'list',responsive:{compactRows:6,mediumRows:4,preferWidth:400}}
  ]}}}] as unknown as PluginInfo[]
  const a = {...tile(0,0),stackId:crypto.randomUUID()}
  const b = {...a,type:'other',id:crypto.randomUUID()}
  const items: Instance[] = [a,b,tile(8,0)]
  assert.equal(layoutFor(items,plugins,358).boxes[0].height,300)
  assert.equal(layoutFor(items,plugins,676).boxes[0].width,676)
  assert.equal(layoutFor(items,plugins,812).boxes[0].width,400)
  for (const w of items.slice(0,2)) w.responsive = {medium:{full:false,rows:3},compact:{hidden:true}}
  items[2].responsive = {compact:{collapsed:true}}
  const medium = layoutFor(items,plugins,676)
  assert.equal(medium.boxes.length,2)
  assert.equal(medium.boxes[0].width,332)
  assert.equal(medium.boxes[0].height,144)
  assert.equal(layoutFor(items,plugins,358).total,44)
  assert.equal(layoutFor(items,plugins,358,true).total,612)
})
