import { useState } from 'react'
import { COLUMNS, MAX_ROWS, intersects, sameSlot, type Instance, type Position, type Adjustment } from '@pc/protocol'
import { Modal, SaveButton } from './components'

export function FlowOptions({ item, mode, index, count, apply, close }: {
  item: Instance; mode: 'compact' | 'medium'; index: number; count: number
  apply: (options: Adjustment & { full?: boolean }, to: number) => void; close: () => void
}) {
  const values = item.responsive?.[mode]
  const full = item.responsive?.medium?.full
  return <Modal title={mode === 'medium' ? '双列布局' : '单列布局'} close={close}>
    <form onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      const options: Adjustment & {full?:boolean} = {}
      if (data.get('rows')) options.rows = Number(data.get('rows'))
      if (data.has('hidden')) options.hidden = true
      if (data.has('collapsed')) options.collapsed = true
      if (data.get('span')) options.full = data.get('span') === 'full'
      apply(options, Number(data.get('order')) - 1)
    }}>
      <div className="modal-body flow-options">
        <p>{item.stackId && '应用于整组磁贴。'}单列与双列共用顺序，其他选项仅影响当前布局。</p>
        <label>排列位置<input className="text-input" name="order" type="number" min="1" max={count} required defaultValue={index+1}/></label>
        <label>高度（行）<input className="text-input" name="rows" type="number" min="2" max="48" placeholder="自动" defaultValue={values?.rows}/></label>
        {mode === 'medium' && <label>宽度<select className="text-input" name="span" defaultValue={full === undefined ? '' : full ? 'full' : 'half'}>
          <option value="">自动</option><option value="half">半行</option><option value="full">整行</option>
        </select></label>}
        <label>默认收起<input name="collapsed" type="checkbox" defaultChecked={values?.collapsed}/></label>
        <label>仅在此布局隐藏<input name="hidden" type="checkbox" defaultChecked={values?.hidden}/></label>
      </div>
      <footer className="modal-footer"><button className="btn" type="button" onClick={close}>取消</button><SaveButton busy={false} label="应用"/></footer>
    </form>
  </Modal>
}

export function Placement({ item, widgets, minSize = [1, 2], apply, close }: {
  item: Instance
  widgets: Instance[]
  minSize?: [number, number]
  apply: (position: Position) => void
  close: () => void
}) {
  const [error, setError] = useState('')
  const fields = [
    ['x', '起始列', item.x + 1, 1, COLUMNS], ['y', '起始行', item.y + 1, 1, MAX_ROWS],
    ['w', '宽度（列）', item.w, minSize[0], COLUMNS], ['h', '高度（行）', item.h, minSize[1], MAX_ROWS]
  ] as const

  function submit(data: FormData) {
    // The grid API is zero-based. The editor labels the first cell (1, 1).
    const pos = { x: Number(data.get('x')) - 1, y: Number(data.get('y')) - 1, w: Number(data.get('w')), h: Number(data.get('h')) }
    if (pos.x + pos.w > COLUMNS || pos.y + pos.h > MAX_ROWS) return setError('超出布局边界，请减小起始位置或尺寸。')
    if (widgets.some(other => !sameSlot(other,item) && intersects(pos, other))) return setError('与其他磁贴重叠，请调整位置或尺寸。')
    apply(pos)
  }

  return <Modal title="位置与尺寸" close={close}>
    <form onSubmit={event => { event.preventDefault(); submit(new FormData(event.currentTarget)) }} onInput={() => setError('')}>
      <div className="modal-body placement">
        <p>{item.stackId && '更改将应用于整组。'}宽屏布局共 {COLUMNS} 列，最多 {MAX_ROWS} 行。最小尺寸为 {minSize[0]} 列 × {minSize[1]} 行。</p>
        {fields.map(([name, label, value, min, max]) => <label key={name}>{label}
          <input className="text-input" type="number" inputMode="numeric" required name={name} min={min} max={max} defaultValue={value}/>
        </label>)}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer">
        <button type="button" className="btn" onClick={close}>取消</button><SaveButton label="应用" busy={false}/>
      </footer>
    </form>
  </Modal>
}
