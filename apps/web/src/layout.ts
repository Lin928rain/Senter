import { GAP, STEP, slots, compact, layoutFor, COLUMNS, MAX_ROWS, firstSpace, intersects, sameSize, sameSlot } from '@pc/protocol'
import type { Instance, Position } from '@pc/protocol'

export { GAP, STEP, slots, compact }
export const clamp = (n: number, max: number, min = 0) => Math.max(min, Math.min(max, n))

export function reorder(items: Instance[], moving: Instance, to: number) {
  const order = compact(items)
  const [source] = order.splice(order.findIndex(a => sameSlot(a,moving)),1)
  order.splice(to,0,source)
  return items.map(a => ({...a, compactOrder: order.findIndex(b => sameSlot(a,b))}))
}

export function moveCompact(items: Instance[], moving: Instance, dy: number, dx = 0, projection = layoutFor(items, [], 360, true)): Preview {
  const order = compact(items)
  const { boxes } = projection
  const start = order.findIndex(a => sameSlot(a,moving))
  const center = (i:number) => ({ x: boxes[i].x + boxes[i].width/2, y: boxes[i].y + boxes[i].height/2 })
  const x = center(start).x + dx, y = center(start).y + dy
  const distance = (i:number) => Math.hypot(center(i).x - x, center(i).y - y)
  const to = boxes.reduce((best,_,i) => distance(i) < distance(best) ? i : best, start)
  if (to === start) return {items}
  const target = sameSize(moving,order[to]) && Math.abs(center(to).y-y) <= (boxes[to].height+GAP)*.2
    && Math.abs(center(to).x-x) <= boxes[to].width*.3 ? order[to] : undefined
  return {items:reorder(items,moving,to),target}
}

function at(a: Instance, {x,y,w,h}: Position) { return {...a,x,y,w,h} }

export function place(items: Instance[], moving: Instance, pos: Position) {
  return items.map(a => sameSlot(a,moving) ? at(a,pos) : a)
}

// In an occupied run of matching slots, open a gap by shifting each neighbour one place.
function insert(items: Instance[], moving: Instance, target: Instance) {
  const line = slots(items).filter(a=>sameSize(a,moving)).sort((a,b)=>a.y-b.y || a.x-b.x)
  const from = line.findIndex(a=>sameSlot(a,moving)), to = line.indexOf(target)
  const destinations = new Map<Instance,Instance>([[line[from],target]])
  const step = Math.sign(to-from)
  for (let i=from;i!==to;i+=step) destinations.set(line[i+step],line[i])
  return items.map(a=>{
    const slot = line.find(b=>sameSlot(a,b))
    const dest = slot && destinations.get(slot)
    return dest ? at(a,dest) : a
  })
}

export function join(items: Instance[], moving: Instance, target: Instance) {
  const stackId = target.stackId ?? moving.stackId ?? crypto.randomUUID()
  return items.map(a => sameSlot(a,moving) || sameSlot(a,target)
    ? {...at(a,target), compactOrder:target.compactOrder, responsive:target.responsive ?? {}, stackId} : a)
}

export function remove(items: Instance[], item: Instance) {
  const rest = items.filter(a => a.id !== item.id)
  if (!item.stackId || rest.filter(a => sameSlot(a,item)).length !== 1) return rest
  return rest.map(a => sameSlot(a,item) ? {...a,stackId:undefined} : a)
}

export function split(items: Instance[], item: Instance) {
  const free = firstSpace(items,[item.w,item.h])
  if (!free) return
  return [...remove(items,item), {...item,...free,stackId:undefined,compactOrder:undefined}]
}

// Test the edges of obstacles, within the existing canvas. Never push an entire chain.
function nearest(pos: Position, occupied: Position[], bottom: number) {
  const xs = new Set([pos.x,0,COLUMNS-pos.w])
  const ys = new Set([pos.y,0,bottom-pos.h])
  for (const b of occupied) {
    xs.add(b.x-pos.w).add(b.x+b.w)
    ys.add(b.y-pos.h).add(b.y+b.h)
  }
  let best: Position | undefined, distance = Infinity
  for (const x of xs) for (const y of ys) {
    if (x < 0 || x+pos.w > COLUMNS || y < 0 || y+pos.h > bottom) continue
    const score = (x-pos.x)**2 + (y-pos.y)**2
    if (score >= distance) continue
    const candidate = {x,y,w:pos.w,h:pos.h}
    if (occupied.some(o=>intersects(candidate,o))) continue
    best = candidate
    distance = score
  }
  return best
}

export type Preview = { items: Instance[]; target?: Instance }

// Always evaluate a gesture against the immutable pointer-down snapshot.
export function move(items: Instance[], moving: Instance, x: number, y: number): Preview {
  const pos = {x:clamp(Math.round(x),COLUMNS-moving.w), y:clamp(Math.round(y),MAX_ROWS-moving.h), w:moving.w, h:moving.h}
  const rest = slots(items).filter(a=>!sameSlot(a,moving))
  const hit = rest.filter(a=>intersects(a,pos))
  if (!hit.length) return {items:place(items,moving,pos)}
  const bottom = Math.max(...items.map(a=>a.y+a.h))
  const overlap = (b:Instance) => {
    const width = Math.min(pos.x+pos.w,b.x+b.w) - Math.max(pos.x,b.x)
    const height = Math.min(pos.y+pos.h,b.y+b.h) - Math.max(pos.y,b.y)
    return width*height/Math.min(pos.w*pos.h,b.w*b.h)
  }
  const adjacent = hit.find(a=>sameSize(a,moving) && overlap(a)>=.52)
  if (adjacent) {
    // Use the unsnapped centre. Clamping to the edge must never arm a stack.
    const centered = Math.abs(x-adjacent.x)<=moving.w*.2 && Math.abs(y-adjacent.y)<=moving.h*.2
    return {items:insert(items,moving,adjacent),target:centered ? adjacent : undefined}
  }
  if (hit.some(a=>overlap(a)>=.4) && pos.y+pos.h<=bottom) {
    // Rehome the displaced tiles together. If even one doesn't fit, roll back the preview.
    const occupied:Position[] = [...rest.filter(a=>!hit.includes(a)),pos]
    let result = place(items,moving,pos)
    for (const a of hit.sort((a,b)=>b.w*b.h-a.w*a.h)) {
      const free = nearest(a,occupied,bottom)
      if (!free) { result = items; break }
      occupied.push(free)
      result = place(result,a,free)
    }
    if (result!==items) return {items:result}
  }
  // A glancing touch should stick to the near edge, never jump past a neighbour.
  const snap = nearest(pos,rest,bottom)
  const near = snap && Math.abs(snap.x-pos.x)<moving.w*.5 && Math.abs(snap.y-pos.y)<moving.h*.5
  return {items:place(items,moving,near ? snap : moving)}
}

export function resize(items: Instance[], moving: Instance, w: number, h: number, minimum: [number,number]) {
  const {x,y} = moving
  const width = clamp(w,COLUMNS-x,minimum[0]), height = clamp(h,MAX_ROWS-y,minimum[1])
  const rest = slots(items).filter(a=>!sameSlot(a,moving))
  // The top left is fixed. For each width, take the tallest legal rectangle.
  let best: Position = moving, distance = Infinity
  for (let dw=width;dw>=minimum[0];dw--) {
    let dh = height
    for (const other of rest) {
      if (intersects({x,y,w:dw,h:dh},other)) dh = other.y-y
    }
    const score = (width-dw)**2+(height-dh)**2
    if (dh>=minimum[1] && score<distance) { best={x,y,w:dw,h:dh}; distance=score }
  }
  return place(items,moving,best)
}
