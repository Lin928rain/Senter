import type { Backend, Data } from '@pc/plugin-sdk'

type Note = { id: string; body: string; color: string; pinned: boolean; createdAt: string }

function notes(data: Data) {
  return (data.notes ??= []) as Note[]
}
function find(data: Data, id: unknown) {
  const note = notes(data).find(item => item.id === id)
  if (!note) throw new Error('便笺不存在，可能已经删除')
  return note
}

export const resources: Backend['resources'] = {
  list({ scope, query }, { data }) {
    const text = String(query ?? '').toLowerCase()
    return notes(data)
      .filter(note => (scope !== 'pinned' || note.pinned) && note.body.toLowerCase().includes(text))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned))
  },
  detail({ id }, { data }) { return find(data, id) }
}

export const actions: Backend['actions'] = {
  create({ body, pinned }, { data, settings, emit }) {
    const note = {
      id: crypto.randomUUID(), createdAt: new Date().toISOString(), body: String(body).trim(),
      pinned: Boolean(pinned), color: String(settings.paper)
    }
    notes(data).unshift(note)
    emit({type:'created',title:note.body.split(/\r?\n/)[0].slice(0,160),ref:note.id,body:note.body.slice(0,512)})
    return note
  },
  pin({ id, pinned }, { data }) {
    const note = find(data, id)
    note.pinned = Boolean(pinned)
    return note
  },
  remove({ id }, { data }) {
    const note = find(data, id)
    data.notes = notes(data).filter(item => item.id !== note.id)
    return { id: note.id }
  }
}

export const search: Backend['search'] = {
  notes({query,limit},{data}) {
    const text = query.toLowerCase()
    return notes(data).filter(n=>n.body.toLowerCase().includes(text)).slice(0,limit).map(n=>{
      const start = Math.max(0,n.body.toLowerCase().indexOf(text)-32)
      const snippet = n.body.slice(start,start+190).replace(/\s+/g,' ').trim()
      return {ref:n.id,title:(start?'…':'')+snippet+(start+190<n.body.length?'…':''),detail:n.pinned?'已置顶':'便笺'}
    })
  }
}
