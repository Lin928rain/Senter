import type * as React from 'react'
import type { FileInfo, RecordOptions, RecordQuery, StoredRecord } from '@pc/protocol'
export type { FileInfo, RecordOptions, RecordQuery, StoredRecord, StorageUsage } from '@pc/protocol'
import type { Data, Json, JobEvent, Options, MigrationInput, MigrationState, SearchItem, SearchTarget } from '@pc/protocol'

export type { Data, Json, Manifest, Options, JobEvent, WidgetLayout, MigrationInput, MigrationState, SearchItem, SearchTarget, Command, EventType } from '@pc/protocol'

// A fresh, isolated copy is passed for each call. Successful actions and jobs may commit data.
export type Credential = { secret:string; prefix?:string }
export interface NetworkRequest {
  url:string
  method?:'GET'|'HEAD'|'POST'|'PUT'|'PATCH'|'DELETE'
  headers?: Record<string,string | Credential>
  query?: Record<string,string>
  body?:string
  json?:Json
  form?:Record<string,string | Credential>
  session?:string
  /** origin is the legacy per-origin jar. session follows HTTP cookie rules across origins.
   * manual sends the plugin's Cookie header and returns the final Set-Cookie lines, without a jar. */
  cookies?:'origin'|'session'|'manual'
  redirect?:'follow'|'manual'|'error'
  timeoutMs?:number
  /** download returns a single-use token in body on success. Redeem with ViewProps.downloadResponse. */
  encoding?:'utf-8'|'gbk'|'gb18030'|'base64'|'download'
}
// Responses may include credentials or session data echoed by the service.
export interface NetworkResponse {
  status:number
  headers:Record<string,string>
  setCookies?:string[]
  body:string
}
export interface TextChannel<T=string> {
  read(timeoutMs?:number):Promise<T|null>
  close():Promise<void>
}
export type ServerEvent = {event:string; data:string; id:string}
export type SocketOptions = Pick<NetworkRequest,'url'|'headers'|'query'|'timeoutMs'>
export type StreamOptions = Omit<NetworkRequest,'cookies'|'session'|'encoding'|'redirect'>
export interface Network {
  stream(options:StreamOptions):Promise<TextChannel & {status:number}>
  events(options:StreamOptions):Promise<TextChannel<ServerEvent>>
  socket(options:SocketOptions):Promise<TextChannel & {send(text:string):Promise<void>}>
  request:(request:NetworkRequest)=>Promise<NetworkResponse>
  clearSession:(session:string)=>Promise<void>
}
export interface PrivateFiles {
  list(prefix?:string,limit?:number,offset?:number):Promise<FileInfo[]>
  read(path:string,options?:{offset?:number;length?:number;encoding?:'utf8'|'base64'}):Promise<string>
  write(path:string,value:string,encoding?:'utf8'|'base64'):Promise<FileInfo>
  remove(path:string):Promise<boolean>
}
export interface RecordStore {
  get(collection:string,key:string):Promise<Data|null>
  query(collection:string,options?:RecordQuery):Promise<StoredRecord[]>
  put(collection:string,key:string,value:Data,options?:RecordOptions):Promise<void>
  remove(collection:string,key:string):Promise<boolean>
}
export interface Context {
  remind?:(id:string,at:string,event:JobEvent)=>void
  cancelReminder?:(id:string)=>void
  services?:{
    call(id:string,input?:Data):Promise<Json>
    readFile(id:string,options?:{offset?:number;length?:number;encoding?:'utf8'|'base64'}):Promise<string>
  }
  progress?:(percent:number)=>Promise<void>
  files?:PrivateFiles
  db?:RecordStore
  network?:Network
  data: Data
  settings: Readonly<Options>
}
export type Handler = (input: Data, context: Context) => Json | Promise<Json>
export interface Backend {
  search?: Record<string, (input: { query: string; limit: number }, context: Context) => SearchItem[] | Promise<SearchItem[]>>
  migrate?: (input: MigrationInput,storage:Pick<Context,'files'|'db'>) => MigrationState | Promise<MigrationState>
  jobs?: Record<string, (input: Data, context: Context) => JobEvent[] | Promise<JobEvent[]>>
  resources?: Record<string, Handler>
  actions?: Record<string, (input:Data, context:Context & { emit:(event:JobEvent)=>void }) => Json | Promise<Json>>
}

export interface ViewProps {
  downloadResponse?:(token:string)=>Promise<Blob>
  assetUrl:(path:string)=>string
  files?:{
    pickDirectory:(mode?:'read'|'readwrite')=>Promise<FileSystemDirectoryHandle>
    list:(prefix?:string,limit?:number,offset?:number)=>Promise<FileInfo[]>
    upload:(path:string,file:Blob,signal?:AbortSignal)=>Promise<FileInfo>
    download:(path:string,signal?:AbortSignal)=>Promise<Blob>
    remove:(path:string)=>Promise<void>
  }
  searchTarget?: SearchTarget
  instanceId?: string
  settings: Readonly<Options>
  config: Readonly<Options>
  result: Json
  read: (id: string, input?: Data) => Promise<Json>
  call: (id: string, input?: Data) => Promise<Json>
  refresh: () => void
  params:Readonly<Record<string,string>>
  openPage: (id: string,params?:Record<string,string>,replace?:boolean) => void
  openSettings: () => void
}

export interface Views {
  pages?: Record<string, React.ComponentType<ViewProps>>
  widgets?: Record<string, React.ComponentType<ViewProps>>
}
export type Frontend = (react: typeof React) => Views
