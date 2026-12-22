// Button/Link/Switch port of the better-design interaction kit. See THIRD-PARTY.md.
const control = 'button, a[href], summary, [role="radio"], .color-input'
const minHold = 90
const releaseDuration = 420 // --motion-up

export function bindInteractions() {
  const controller = new AbortController()
  const { signal } = controller
  const timers = new WeakMap<HTMLElement, number>()
  let pressed: HTMLElement | undefined
  let began = 0

  function release() {
    const target = pressed
    pressed = undefined
    if (!target) return
    const timer = window.setTimeout(() => {
      target.removeAttribute('data-pressed')
      timers.set(target, window.setTimeout(() => {
        for (const key of ['--press-x', '--press-y', '--press-scale']) target.style.removeProperty(key)
        timers.delete(target)
      }, releaseDuration))
    }, Math.max(0, minHold - (performance.now() - began)))
    timers.set(target, timer)
  }

  function press(event: KeyboardEvent | PointerEvent) {
    if (!(event.target instanceof Element)) return
    const el = event.target.closest<HTMLElement>(control)
    if (!el || el.matches(':disabled, [aria-disabled=true]')) return
    release()
    clearTimeout(timers.get(el))
    const r = el.getBoundingClientRect()
    const pointer = event instanceof PointerEvent
    el.style.setProperty('--press-x', pointer ? (event.clientX - r.left) + 'px' : '50%')
    el.style.setProperty('--press-y', pointer ? (event.clientY - r.top) + 'px' : '50%')
    el.style.setProperty('--press-scale', String(Math.min(.985, Math.max(.90, 1 - 8 / (r.width + r.height)))))
    el.dataset.pressed = ''
    pressed = el
    began = performance.now()
  }

  document.addEventListener('pointerdown', e => { if (e.button === 0) press(e) }, { signal, passive: true })
  document.addEventListener('keydown', e => {
    if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) press(e)
  }, { signal })
  window.addEventListener('keyup', e => { if (e.key === 'Enter' || e.key === ' ') release() }, { signal })
  document.addEventListener('focusout', event => { if (event.target === pressed) release() }, { signal })
  for (const event of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(event, release, { signal })
  return () => { release(); controller.abort() }
}
