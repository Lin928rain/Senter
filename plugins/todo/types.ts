export type Task = {
  id: string
  revision: number
  title: string
  project: string
  notes: string
  priority: 'normal' | 'high' | 'low'
  dueAt: string | null
  remindAt: string | null
  notifiedAt: string | null
  completedAt: string | null
  createdAt: string
  updatedAt: string
}
export type List = { items: Task[]; total: number; offset: number; limit: number; projects: string[] }
