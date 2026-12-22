import type { Backend } from '@pc/plugin-sdk'

export const resources: Backend['resources'] = {
  now() { return new Date().toISOString() }
}
