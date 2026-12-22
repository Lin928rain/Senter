import { test } from 'node:test'
import assert from 'node:assert/strict'
import { colors, contrast, decodePreferences, hexColor, onColor, palette } from '../apps/web/src/theme.ts'

test('默认海蓝色，旧偏好保留深浅模式、点阵和引导，损坏的字段逐项回退', () => {
  const defaults = { theme: 'light', dots: true, hint: false, accent: '#1167D8' }
  for (const value of [null, '', 'null', '42', '[]', '{"theme":1,"dots":0,"hint":"true","accent":"red"}']) {
    assert.deepEqual(decodePreferences(value), defaults)
  }
  const old = { theme: 'dark', dots: false, hint: true }
  assert.deepEqual(decodePreferences(JSON.stringify(old)), { ...old, accent: '#1167D8' })
  assert.deepEqual(decodePreferences(JSON.stringify({ ...old, accent: '#abc' })), { ...old, accent: '#AABBCC' })
  assert.deepEqual(decodePreferences('{"theme":"auto","accent":"#000000","hint":42}'), { ...defaults, theme: 'auto', accent: '#000000' })
})

test('主题色仅接受 RGB 和 RRGGBB 两种 HEX 表示', () => {
  for (const [input, value] of [['0fd', '#00FFDD'], ['#b0A', '#BB00AA'], ['#3F6fe5', '#3F6FE5'], [' ffffff ', '#FFFFFF']]) {
    assert.equal(hexColor(input), value)
  }
  for (const value of [null, undefined, true, 123, {}, ['abc'], '#ab', '#0011', '#001122ff', 'red', 'zzzzzz', '#111; color:red']) {
    assert.equal(hexColor(value), undefined)
  }
})

test('预设和自定义色的文字、主按钮、控件边界与侧栏图标在两种模式下可辨', () => {
  assert.equal(contrast('#000000', '#FFFFFF'), 21)
  const samples: string[] = colors.map(([, color]) => color)
  const channel = (n: number) => n.toString(16).padStart(2, '0')
  for (let i = 0; i <= 255; i++) samples.push('#' + channel(i).repeat(3))
  for (let r = 0; r <= 255; r += 51) for (let g = 0; g <= 255; g += 51) for (let b = 0; b <= 255; b += 51) {
    samples.push('#' + [r, g, b].map(channel).join(''))
  }
  for (const sample of samples) {
    assert.ok(contrast(sample, onColor(sample)) >= 4.5, sample)
    for (const dark of [false, true]) {
      const { tint, ink, stroke, rail } = palette(sample, dark)
      const grounds = dark ? ['#1e2329', '#15191e', '#272d34', '#303841'] : ['#ffffff', '#f6f8fa', '#f0f3f6', '#eaf0f5']
      for (const ground of [...grounds, tint]) {
        assert.ok(contrast(ground, ink) >= 4.5, sample + ' on ' + ground)
        assert.ok(contrast(ground, stroke) >= 3, sample + ' on ' + ground)
      }
      for (const ground of ['#19232D', '#303E4C', '#10151A', '#293440']) assert.ok(contrast(ground, rail) >= 3)
    }
  }
})
