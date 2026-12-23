import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { exampleSource } from '../server/example.ts'
import { frameDocument } from '../../tools/frame.ts'

export default defineConfig(async ({ command }) => {
  const loadExample = exampleSource()
  const example = command === 'build' ? await loadExample() : undefined
  const fileName = example && 'examples/' + example.digest + '.zip'
  return {
    server:{headers:{'Content-Security-Policy':"connect-src 'self' ws://127.0.0.1:"+(Number(process.env.PC_PORT || '4317')+1)}},
    plugins: [react(), {
      name: 'senter-example',
      generateBundle() {
        if (example) this.emitFile({ type: 'asset', fileName, source: example.bytes })
      }
    }],
    define: {
      __PC_FRAME__: JSON.stringify(frameDocument()),
      __PC_EXAMPLE__: JSON.stringify(example ? { ...example.preview, digest: example.digest, url: '/' + fileName } : null)
    },
    build: { target: 'es2022' }
  }
})
