export const colors = [
  ['海蓝', '#1167D8'], ['青碧', '#007E8C'], ['松绿', '#207C56'],
  ['琥珀', '#CA821C'], ['柿橙', '#CF5426'], ['胭脂', '#C23C51'], ['石墨', '#425365']
] as const
export const DEFAULT_ACCENT = colors[0][1]
export const PREFS_KEY = 'pc.preferences'
export interface Preferences {
  theme: 'light' | 'dark' | 'auto'
  accent: string
  dots: boolean
  hint: boolean
}

export function hexColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const match = /^#?([\da-f]{3}|[\da-f]{6})$/i.exec(value.trim())
  if (!match) return
  const hex = match[1].toUpperCase()
  return '#' + (hex.length === 3 ? hex.split('').map(x => x + x).join('') : hex)
}

export function decodePreferences(raw: string | null): Preferences {
  const fallback: Preferences = { theme: 'light', accent: DEFAULT_ACCENT, dots: true, hint: false }
  try {
    const obj = JSON.parse(raw ?? '{}')
    return {
      theme: ['light', 'dark', 'auto'].includes(obj.theme) ? obj.theme : fallback.theme,
      accent: hexColor(obj.accent) ?? fallback.accent,
      dots: typeof obj.dots === 'boolean' ? obj.dots : fallback.dots,
      hint: typeof obj.hint === 'boolean' ? obj.hint : fallback.hint
    }
  } catch { return fallback }
}

function rgb(hex: string) {
  return [1, 3, 5].map(start => Number.parseInt(hex.slice(start, start + 2), 16))
}

function mix(a: string, b: string, fraction: number) {
  const end = rgb(b)
  return '#' + rgb(a).map((start, i) =>
    Math.round(start + (end[i] - start) * fraction).toString(16).padStart(2, '0')).join('')
}

function luminance(hex: string) {
  const [r, g, b] = rgb(hex).map(channel => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: string, b: string) {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

export function onColor(hex: string) {
  return luminance(hex) > 0.17912878 ? '#000000' : '#ffffff'
}

// Preserve the actual custom fill. Only tune foregrounds and necessary outlines.
function readable(hex: string, dark: boolean, backgrounds: string[], minimum: number) {
  const valid = (candidate: string) => backgrounds.every(bg => contrast(candidate, bg) >= minimum)
  if (valid(hex)) return hex
  const toward = dark ? '#ffffff' : '#000000'
  let lo = 0, hi = 1
  for (let n = 0; n < 10; n++) {
    const mid = (lo + hi) / 2
    if (valid(mix(hex, toward, mid))) hi = mid
    else lo = mid
  }
  return mix(hex, toward, hi)
}

export function palette(color: string, dark: boolean) {
  const ground = dark ? ['#1E2329', '#15191E', '#272D34', '#303841'] : ['#FFFFFF', '#F6F8FA', '#F0F3F6', '#EAF0F5']
  const tint = mix(ground[0], color, dark ? 0.14 : 0.08)
  const surfaces = [...ground, tint]
  return {
    tint, ink: readable(color, dark, surfaces, 4.7),
    stroke: readable(color, dark, surfaces, 3.1),
    rail: readable(color, true, ['#19232D', '#303E4C'], 4.5)
  }
}

export function applyPreferences(prefs: Preferences) {
  const root = document.documentElement
  root.dataset.theme = prefs.theme
  const light = palette(prefs.accent, false), dark = palette(prefs.accent, true)
  const vars = {
    '--primary': prefs.accent,
    '--on-primary': onColor(prefs.accent),
    '--accent': 'light-dark(' + light.ink + ',' + dark.ink + ')',
    '--accent-bg': 'light-dark(' + light.tint + ',' + dark.tint + ')',
    '--accent-stroke': 'light-dark(' + light.stroke + ',' + dark.stroke + ')',
    '--rail-accent': light.rail
  }
  for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', prefs.accent)
  const favicon = document.querySelector<HTMLLinkElement>('link[rel=icon]')
  if (favicon) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#19232D"/><path fill="white" d="M6 6h20v8H6zM6 17h8v9H6z"/><path fill="' + light.rail + '" d="M17 17h9v9h-9z"/></svg>'
    favicon.href = 'data:image/svg+xml,' + encodeURIComponent(svg)
  }
}
