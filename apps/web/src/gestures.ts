import { useEffect, useRef } from 'react'
import type { PointerEvent as ReactPointer, TouchEvent as ReactTouch } from 'react'

const interactive = 'a,button,summary,label,input,select,textarea,video,audio,iframe,[contenteditable]:not([contenteditable=false]),[draggable=true],[role=button],[role=slider],[role=checkbox],[role=link],[role=textbox],[role=switch],[role=tab],[role=combobox],[role=spinbutton],[role=radio],[role=menuitem],[role=option],[data-interactive]'
export const textControl = 'input,select,textarea,[contenteditable]:not([contenteditable=false])'

export type Point = { x:number; y:number }
export type Gesture = {
  edit:boolean
  menu:(point:Point)=>void
  swipe?:(direction:number,offset:number)=>void
  drag:(resize:boolean)=>{ move:(dx:number,dy:number)=>void; end:(cancel:boolean)=>void }
}

// Touch events allow native vertical scrolling until the hold has actually started.
// The listeners live for just one contact, including the transition into edit mode.
export function useGesture() {
  const stop = useRef<() => void>(undefined)
  useEffect(()=>()=>stop.current?.(),[])
  return function bind(gesture:Gesture) {
    function begin(el:HTMLElement, target:Element, start:Point, touch:boolean, id:number) {
      stop.current?.()
      if (target.closest('.tile-controls,dialog')) return
      const onNav = !!target.closest('.stack-nav')
      if (onNav && (!touch || gesture.edit)) return
      const resize = !!target.closest('.tile-resize')
      const canHold = !gesture.edit && !onNav && !target.closest(interactive+',.tile-body [tabindex]')
      const canSwipe = touch && !!gesture.swipe && !target.closest(textControl+',video,audio,iframe,[role=slider],[data-interactive]')
      if (!canHold && !gesture.edit && !canSwipe) return
      const controller = new AbortController()
      const options = {capture:true,signal:controller.signal}
      let hold = 0, lift = 0, frame = 0, held = false, horizontal = false
      let operation:ReturnType<Gesture['drag']> | undefined
      let point = start
      const canvas = el.closest<HTMLElement>('.canvas')!
      const scrollStart = canvas.scrollTop
      const grid = el.parentElement!
      let lastTick = 0, dirty = false, offset = 0
      function finish(cancel=false) {
        controller.abort()
        stop.current = undefined
        clearTimeout(hold)
        clearTimeout(lift)
        cancelAnimationFrame(frame)
        if (operation && dirty && !cancel) draw()
        operation?.end(cancel)
        if (horizontal) {
          el.classList.remove('swiping')
          el.style.removeProperty('--swipe')
        }
      }
      stop.current = ()=>finish(true)
      function draw() {
        if (!operation) return
        dirty = false
        const dx = point.x-start.x, dy = point.y-start.y + canvas.scrollTop-scrollStart
        if (!resize) {
          const rect = grid.getBoundingClientRect()
          el.style.setProperty('--origin-x',rect.left+'px')
          el.style.setProperty('--origin-y',rect.top+'px')
          el.style.setProperty('--dx',dx+'px')
          el.style.setProperty('--dy',dy+'px')
        }
        operation.move(dx,dy)
      }
      // Coalesce pointer samples, scrolling and hit testing into one visual frame.
      function tick(time:number) {
        if (!operation) return
        const bounds = canvas.getBoundingClientRect()
        const edge = 56
        const depth = Math.max(0,point.y-bounds.bottom+edge)-Math.max(0,bounds.top+edge-point.y)
        const elapsed = lastTick ? Math.min(32,time-lastTick) : 0
        lastTick = time
        if (depth && Math.abs(point.y-start.y)>8) {
          const prev = canvas.scrollTop
          const ratio = Math.min(1,Math.abs(depth)/edge)
          // A translated ghost can increase scrollHeight. Only the reserved grid can
          // extend automatic travel, otherwise the ghost chases the edge forever.
          const limit = Math.max(prev,grid.offsetTop*2 + grid.offsetHeight - canvas.clientHeight)
          canvas.scrollTop = Math.min(limit,prev + Math.sign(depth)*elapsed*.74*ratio*ratio)
          if (prev!==canvas.scrollTop) dirty = true
        }
        if (dirty) draw()
        frame = requestAnimationFrame(tick)
      }
      function startDrag() {
        clearTimeout(lift)
        if (!el.isConnected) return finish(true)
        operation = gesture.drag(resize)
        window.getSelection()?.removeAllRanges()
        canvas.addEventListener('scroll',()=>{dirty=true},{signal:controller.signal})
        draw()
        frame = requestAnimationFrame(tick)
      }
      function startDragAndBlock(e: Event) {
        if (e.cancelable) e.preventDefault()
        startDrag()
      }
      if (canHold) hold = window.setTimeout(()=>{
        held = true
        window.getSelection()?.removeAllRanges()
        gesture.menu(start)
        lift = window.setTimeout(startDrag,400)
      },420)
      function update(x:number,y:number,e:Event) {
        point = {x,y}
        const dx=Math.abs(x-start.x), dy=Math.abs(y-start.y)
        if (!operation && !horizontal && Math.max(dx,dy) >= (touch?9:5)) {
          clearTimeout(hold)
          if (held || gesture.edit) return startDragAndBlock(e)
          else if (canSwipe && dx>1.4*dy) {
            horizontal = true
            el.classList.add('swiping')
          }
          else return finish(true)
        }
        if (operation || horizontal || held) {
          if (e.cancelable) e.preventDefault()
          if (operation) dirty = true
          if (horizontal) {
            offset = (point.x-start.x)*.7
            el.style.setProperty('--swipe',offset+'px')
          }
        }
      }
      function release(e:Event) {
        if ((held || operation || horizontal) && e.cancelable) e.preventDefault()
        if (horizontal && !operation && Math.abs(point.x-start.x) >= 42) gesture.swipe?.(point.x<start.x?1:-1,offset)
        finish()
      }
      window.addEventListener('blur',stop.current,{signal:controller.signal})
      window.addEventListener('resize',stop.current,options)
      window.addEventListener('keydown',e=>{if(e.key==='Escape') finish(true)},options)
      if (touch) {
        window.addEventListener('touchstart',e=>{if(e.touches.length>1) finish(true)},options)
        window.addEventListener('touchmove',e=>{
          const p=e.touches[0]
          if (p?.identifier===id) update(p.clientX,p.clientY,e)
        },{...options,passive:false})
        window.addEventListener('touchend',release,{...options,passive:false})
        window.addEventListener('touchcancel',stop.current,options)
      } else {
        window.addEventListener('pointermove',e=>{ if(e.pointerId===id) update(e.clientX,e.clientY,e) },options)
        window.addEventListener('pointerup',e=>{ if(e.pointerId===id) release(e) },options)
        window.addEventListener('pointercancel',stop.current,options)
      }
    }
    return {
      onPointerDown(e:ReactPointer<HTMLElement>) {
        if (e.pointerType==='touch' || e.button!==0 || !e.isPrimary) return
        begin(e.currentTarget,e.target as Element,{x:e.clientX,y:e.clientY},false,e.pointerId)
      },
      onTouchStart(e:ReactTouch<HTMLElement>) {
        if (e.touches.length!==1) return
        const p=e.touches[0]
        begin(e.currentTarget,e.target as Element,{x:p.clientX,y:p.clientY},true,p.identifier)
      }
    }
  }
}
