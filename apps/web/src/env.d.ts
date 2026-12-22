/// <reference types="vite/client" />

declare const __PC_EXAMPLE__: (NonNullable<import('@pc/protocol').Snapshot['example']> & {
  digest: string
  url: string
}) | null
