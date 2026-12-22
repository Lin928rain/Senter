import { useEffect, useId, useState, type CSSProperties } from 'react'
import { Check, Pipette, RotateCcw } from 'lucide-react'
import { Toggle } from './components'
import { useSystem, type Preferences } from './system'
import { colors, DEFAULT_ACCENT, hexColor, onColor } from './theme'

const modes = [['light', '浅色'], ['dark', '深色'], ['auto', '跟随系统']] as const

function Sample({ theme }: { theme: 'dark' | 'light' }) {
  return <span aria-hidden className={'preview-frame sample-' + theme}>
    <span className="preview-rail"><i/><i/><i/></span>
    <span className="preview-head"><i/><i/></span>
    <span className="preview-canvas"><i/><i/><i/></span>
  </span>
}

function Modes() {
  const { preferences, updatePreferences } = useSystem()
  function select(theme: Preferences['theme']) { updatePreferences({ theme }) }
  return <section className="mode-section">
    <h3 id="modes">界面主题</h3>
    <div role="radiogroup" aria-labelledby="modes" className="modes">
      {modes.map(([theme, name], index) => {
        const checked = theme === preferences.theme
        return <button role="radio" type="button" key={theme} className="mode" aria-checked={checked}
          tabIndex={checked ? 0 : -1} onClick={() => select(theme)}
          onKeyDown={event => {
            const direction: Record<string, number> = {
              ArrowRight: 1, ArrowLeft: -1, ArrowUp: -1, ArrowDown: 1, Home: -index, End: modes.length - 1 - index
            }
            const step = direction[event.key]
            if (step === undefined) return
            event.preventDefault()
            const next = (index + step + modes.length) % modes.length
            select(modes[next][0])
            event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
          }}>
          <span className="preview">
            {theme !== 'dark' && <Sample theme="light"/>}
            {theme !== 'light' && <Sample theme="dark"/>}
          </span>
          <span className="mode-label"><span className="mode-check"/>{name}</span>
        </button>
      })}
    </div>
  </section>
}

function Accent() {
  const { preferences: { accent }, updatePreferences } = useSystem()
  const [draft, setDraft] = useState(accent)
  const [invalid, setInvalid] = useState(false)
  const errorId = useId()
  useEffect(() => { setDraft(accent); setInvalid(false) }, [accent])

  function choose(color: string) {
    const value = hexColor(color)!
    setDraft(value)
    setInvalid(false)
    updatePreferences({ accent: value })
  }
  function commit() {
    const value = hexColor(draft)
    if (value) choose(value)
    else setInvalid(true)
  }
  return <section className="accent-section">
    <h3 id="accent-title">主题色</h3>
    <div className="accents" role="group" aria-labelledby="accent-title">
      <div className="swatches">
        {colors.map(([name, color]) => <button key={color} type="button" aria-pressed={accent === color}
          title={name + ' ' + color} aria-label={name} className="swatch"
          style={{ '--chip': color, '--tick': onColor(color) } as CSSProperties} onClick={() => choose(color)}>
          <span>{accent === color && <Check size={16} strokeWidth={2.5}/>}</span>
        </button>)}
      </div>
      <div className="custom-color">
        <label className="color-input" title="自定义主题色">
          <input type="color" aria-label="自定义主题色" value={accent} onChange={e => choose(e.target.value)}/>
          <Pipette size={16} aria-hidden/>
        </label>
        <input className="hex" value={draft} aria-label="主题色 HEX" spellCheck={false}
          aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined}
          onChange={e => {
            const value = e.target.value
            setDraft(value)
            setInvalid(false)
            if (/^#?[a-f\d]{6}$/i.test(value)) choose(value)
          }} onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); commit() }
            if (e.key === 'Escape') { setDraft(accent); setInvalid(false) }
          }} onBlur={commit}/>
      </div>
      <button className="link restore-color" disabled={accent === DEFAULT_ACCENT && draft === accent}
        onClick={() => choose(DEFAULT_ACCENT)}><RotateCcw size={16}/><span>恢复默认</span></button>
    </div>
    {invalid && <p className="error" role="alert" id={errorId}>请输入 3 或 6 位十六进制色值，如 #1167D8。按 Esc 可还原。</p>}
  </section>
}

export function Appearance() {
  const { preferences, updatePreferences } = useSystem()
  return <>
    <div className="panel-head"><h2>外观与首页</h2><p>偏好保存在当前浏览器</p></div>
    <Modes/>
    <Accent/>
    <section className="home-options">
      <h3>首页画布</h3>
      <div className="field">
        <span>点阵背景</span>
        <Toggle label="点阵背景" checked={preferences.dots} onChange={dots => updatePreferences({ dots })}/>
      </div>
      <div className="field">
        <div><span>空白首页提示</span><p>首页为空时，在画布中央显示添加引导</p></div>
        <Toggle label="空白首页提示" checked={preferences.hint} onChange={hint => updatePreferences({ hint })}/>
      </div>
    </section>
  </>
}
