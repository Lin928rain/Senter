import { randomUUID } from 'node:crypto'
import type { Backend, Data, JobEvent } from '@pc/plugin-sdk'
import type { Task } from './types'

const all = (data: Data) => (data.tasks ?? []) as Task[]
const priority = { high: 0, normal: 1, low: 2 }
function find(input: Data, data: Data) {
  const task = all(data).find(t => t.id === input.id)
  if (!task) throw new Error('任务不存在或已删除')
  if (input.revision !== undefined && input.revision !== task.revision) throw new Error('任务已被修改，请重新打开后再试')
  return task
}
function iso(value: unknown) {
  if (value == null) return null
  const time = Date.parse(String(value))
  if (!Number.isFinite(time)) throw new Error('无效的日期时间')
  return new Date(time).toISOString()
}
function fields(input: Data) {
  return {
    title: String(input.title).trim(), notes: String(input.notes ?? ''), project: String(input.project ?? '').trim(),
    priority: (input.priority ?? 'normal') as Task['priority'], dueAt: iso(input.dueAt), remindAt: iso(input.remindAt)
  }
}
function touch(task: Task) {
  task.updatedAt = new Date().toISOString()
  task.revision++
  return task
}
export const resources: Backend['resources'] = {
  tasks(input, {data, settings}) {
    const { status = 'open', due = 'any', sort = settings.order, project } = input
    const text = String(input.query ?? '').trim().toLowerCase()
    const now = new Date()
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const end = new Date(start)
    end.setDate(start.getDate() + (due === 'next7' ? 7 : 1))
    const from = iso(input.from), to = iso(input.to)
    if (from && to && from >= to) throw new Error('结束时间须晚于开始时间')
    const tasks = all(data)
    const filtered = tasks.filter(t => {
      if (status !== 'all' && !!t.completedAt !== (status === 'done')) return false
      if (project && project !== t.project || input.priority && t.priority !== input.priority) return false
      if (text && ![t.title,t.notes,t.project].some(field => field.toLowerCase().includes(text))) return false
      const when = t.dueAt
      if (from && (!when || when < from) || to && (!when || when >= to)) return false
      if (due === 'none') return !when
      if (due === 'overdue') return !t.completedAt && when && when < now.toISOString()
      if (due === 'today' || due === 'next7') return when && when >= start.toISOString() && when < end.toISOString()
      return true
    })
    filtered.sort((a,b) => {
      const byDate = a.dueAt === b.dueAt ? 0 : (a.dueAt ?? '~') < (b.dueAt ?? '~') ? -1 : 1
      const byPriority = priority[a.priority] - priority[b.priority]
      return (sort === 'newest' ? 0 : sort === 'priority' ? byPriority || byDate : byDate || byPriority)
        || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
    })
    const offset = Number(input.offset ?? 0), limit = Number(input.limit ?? 30)
    return { items: filtered.slice(offset, offset + limit), total: filtered.length, offset, limit,
      projects: Array.from(new Set(tasks.map(t => t.project).filter(Boolean))).sort() }
  },
  detail(input, {data}) { return find(input, data) }
}
export const actions: Backend['actions'] = {
  create(input, {data}) {
    const now = new Date().toISOString()
    const task: Task = { ...fields(input), id: randomUUID(), createdAt: now, updatedAt: now,
      revision: 1, completedAt: null, notifiedAt: null }
    const tasks = all(data)
    tasks.push(task)
    data.tasks = tasks
    return task
  },
  update(input, {data}) {
    const task = find(input, data)
    const next = fields({...task,...input})
    if (next.remindAt !== task.remindAt) task.notifiedAt = null
    return touch(Object.assign(task,next))
  },
  complete(input, {data,emit}) {
    const task = find(input, data)
    const done = input.done !== false
    if (done === !!task.completedAt) return task
    task.completedAt = done ? new Date().toISOString() : null
    if (done) emit({type:'completed',title:task.title,body:task.project,ref:task.id})
    return touch(task)
  },
  remove(input, {data}) {
    const {id} = find(input,data)
    data.tasks = all(data).filter(t => t.id !== id)
    return {id}
  }
}
export const jobs: Backend['jobs'] = {
  remind(_, {data,settings}) {
    const events: JobEvent[] = []
    if (!settings.reminders) return events
    const now = new Date().toISOString()
    for (const task of all(data)) {
      if (task.completedAt || task.notifiedAt || !task.remindAt || task.remindAt > now) continue
      task.notifiedAt = now
      events.push({ type:'reminder', title:task.title, ref:task.id, page:'tasks',
        body:[task.project, task.dueAt && '截止于 ' + new Date(task.dueAt).toLocaleString('zh-CN')].filter(Boolean).join(' · ') })
      if (events.length === 32) break
    }
    return events
  }
}

export const search: Backend['search'] = {
  tasks({query,limit},{data}) {
    const text = query.toLowerCase()
    return all(data).filter(t=>[t.title,t.notes,t.project].some(field=>field.toLowerCase().includes(text)))
      .sort((a,b)=>Number(!!a.completedAt)-Number(!!b.completedAt) || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0,limit).map(t=>({ref:t.id,title:t.title,
        detail:[t.completedAt?'已完成':'未完成',t.project,t.notes.slice(0,120)].filter(Boolean).join(' · ')}))
  }
}
