// Loaded as source inside QuickJS only. No Node globals or worker messaging.
import * as plugin from 'pc:backend'

export function validate(text) {
  const { contributes, dataVersion } = JSON.parse(text)
  for (const kind of ['resources', 'actions', 'jobs', 'search']) {
    for (const { id } of contributes[kind] ?? []) {
      if (!Object.hasOwn(plugin[kind] ?? {}, id) || typeof plugin[kind][id] !== 'function') {
        throw new Error('未实现 ' + kind + '/' + id)
      }
    }
  }
  if (dataVersion > 1 && typeof plugin.migrate !== 'function') throw new Error('数据版本大于 1 时必须导出 migrate')
}

export async function invoke(text) {
  const { kind, key, input, context } = JSON.parse(text)
  if (kind === 'migrate') return JSON.stringify({ output: JSON.stringify(await plugin.migrate(input)) })
  const events = []
  if (kind === 'actions') context.emit = event => {
    if (events.length >= 32) throw new Error('一次操作最多发布 32 个事件')
    events.push(structuredClone(event))
  }
  const result = await plugin[kind][key](input,context)
  return JSON.stringify({
    output: JSON.stringify(result),
    data: kind === 'actions' || kind === 'jobs' ? JSON.stringify(context.data) : undefined,
    emitted: events.length ? JSON.stringify(events) : undefined
  })
}
