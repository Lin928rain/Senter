export type Sample = {
  at: string
  cpu: number | null
  memory: number
  usedBytes: number
  totalBytes: number
  uptime: number
}
export type History = { model: string; cores: number; platform: string; window: number; samples: Sample[] }
