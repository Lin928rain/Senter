import type * as React from 'react'
import type { Data, Json, JobEvent, Options, MigrationInput, MigrationState, SearchItem, SearchTarget } from '@pc/protocol'

export type { Data, Json, Manifest, Options, JobEvent, WidgetLayout, MigrationInput, MigrationState, SearchItem, SearchTarget, Command, EventType } from '@pc/protocol'

// A fresh, isolated copy is passed for each call. Successful actions and jobs may commit data.
export interface Context {
  data: Data
  settings: Readonly<Options>
}
export type Handler = (input: Data, context: Context) => Json | Promise<Json>
export interface Backend {
  search?: Record<string, (input: { query: string; limit: number }, context: Context) => SearchItem[] | Promise<SearchItem[]>>
  migrate?: (input: MigrationInput) => MigrationState | Promise<MigrationState>
  jobs?: Record<string, (input: Data, context: Context) => JobEvent[] | Promise<JobEvent[]>>
  resources?: Record<string, Handler>
  actions?: Record<string, (input:Data, context:Context & { emit:(event:JobEvent)=>void }) => Json | Promise<Json>>
}

export interface ViewProps {
  searchTarget?: SearchTarget
  instanceId?: string
  settings: Readonly<Options>
  config: Readonly<Options>
  result: Json
  read: (id: string, input?: Data) => Promise<Json>
  call: (id: string, input?: Data) => Promise<Json>
  refresh: () => void
  openPage: (id: string) => void
  openSettings: () => void
}

export interface Views {
  pages?: Record<string, React.ComponentType<ViewProps>>
  widgets?: Record<string, React.ComponentType<ViewProps>>
}
export type Frontend = (react: typeof React) => Views
