import { useLayoutEffect, useRef } from 'react'
import { Layers, LayoutDashboard, Scaling, Settings2, Ungroup } from 'lucide-react'
import type { Point } from './gestures'
import { clamp } from './layout'

export function TileMenu({ title, point, edit, placement, flow, settings, join, split, close }: {
  title: string; point: Point; close: () => void
  flow?: () => void; edit?: () => void; placement?: () => void; settings?: () => void; join?: () => void; split?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    const trigger = document.activeElement
    const fit = () => {
      node.style.left = clamp(point.x - 14, innerWidth-node.offsetWidth-8, 8)+'px'
      const y = point.y + node.offsetHeight + 20 > innerHeight ? point.y-node.offsetHeight-12 : point.y+12
      node.style.top = clamp(y, innerHeight-node.offsetHeight-8, 8)+'px'
    }
    fit()
    node.querySelector('button')?.focus({preventScroll:true})
    const controller = new AbortController()
    const options = { signal:controller.signal, capture:true }
    const outside = (e:Event) => { if (!node.contains(e.target as Node)) close() }
    window.addEventListener('pointerdown',outside,options)
    window.addEventListener('focusin',outside,options)
    window.addEventListener('scroll',e=>{if (e.target instanceof Element && e.target.matches('.canvas')) close()},options)
    window.addEventListener('resize',close,options)
    window.addEventListener('keydown',e => {
      if (e.key === 'Escape') {
        close()
        if (trigger instanceof HTMLElement) trigger.focus({preventScroll:true})
      }
    },options)
    return () => controller.abort()
  }, [point,close])
  return <div ref={ref} className="tile-menu" role="toolbar" aria-label="磁贴操作" aria-orientation="vertical">
    <strong>{title}</strong>
    {edit && <button onClick={edit}><LayoutDashboard/>编辑布局</button>}
    {flow && <button onClick={flow}><Scaling/>布局选项</button>}
    {placement && <button onClick={placement}><Scaling/>位置与尺寸</button>}
    {settings && <button onClick={settings}><Settings2/>磁贴设置</button>}
    {join && <button onClick={join}><Layers/>叠放到…</button>}
    {split && <button onClick={split}><Ungroup/>拆出当前磁贴</button>}
  </div>
}

export function StackNav({ names, index, select }: {
  names: string[]; index: number; select: (index:number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = ref.current!
    const dot = row.children[index] as HTMLElement
    row.scrollLeft = dot.offsetLeft + (dot.offsetWidth-row.clientWidth)/2
  }, [index])
  return <div className="stack-nav" role="group" aria-label="切换叠放磁贴">
    <button className="stack-prev" aria-label="上一张" onClick={() => select(index-1)}/>
    <div ref={ref} className="stack-dots">
      {names.map((name,i) => <button key={i} aria-label={`第 ${i+1} 张，${name}`} title={name}
        aria-pressed={index===i} onClick={() => select(i)}/>)}
    </div>
    <button className="stack-next" aria-label="下一张" onClick={() => select(index+1)}/>
  </div>
}
