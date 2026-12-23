import { buildSync } from 'esbuild'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// The child has an opaque origin and cannot import React or styles from the host.
export function frameDocument() {
  const dir=resolve(import.meta.dirname,'../apps/web/src')
  const code=buildSync({
    entryPoints:[resolve(dir,'frame.ts')],bundle:true,minify:true,write:false,format:'iife',target:'es2022',
    define:{'process.env.NODE_ENV':'"production"'}
  }).outputFiles[0].text
  const css=readFileSync(resolve(dir,'base.css'),'utf8')
  const policy="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'nonce-FRAME_NONCE' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src blob:; media-src blob:; connect-src blob:; worker-src 'none'"
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'">'+
    '<meta name="referrer" content="no-referrer"><style>'+css+'html,body,#root{height:100%;width:100%;margin:0;overflow:auto;background:transparent}</style>'+
    '<body><div id="root"></div><script nonce="FRAME_NONCE">'+code.replaceAll('</script','<\\/script')+'</script></body></html>'
}
