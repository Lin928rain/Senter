import { chromium } from '@playwright/test'
import { existsSync } from 'node:fs'

import type { Interaction } from './plugin-plan.ts'

export async function checkViews(url:string,views:string[],widths:number[],ui:Interaction[]) {
  const edge=process.platform==='win32' && existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
  const browser=await chromium.launch({channel:process.env.PC_BROWSER || (edge?'msedge':undefined)})
  try {
    const errors:string[]=[]
    const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:1366,height:800}})
    page.on('pageerror',e=>errors.push(e.message))
    page.setDefaultTimeout(10000)
    await page.goto(url)
    const controls = page.locator('.lab-line')
    for (const view of views) {
      await controls.getByLabel('视图',{exact:true}).selectOption(view)
      const sample=page.locator('.lab-frame[data-view="'+view+'"]')
      await sample.waitFor()
      await sample.locator(':scope > .skeleton').waitFor({state:'detached'})
      for (const width of widths) {
        await controls.getByLabel('宽度',{exact:true}).fill(String(width))
        await page.waitForFunction(({width,view})=>{
          const el=document.querySelector<HTMLElement>('.lab-frame')
          return el?.dataset.view===view && el.offsetWidth===width
        },{width,view})
        await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
        const frame=sample.locator('iframe[sandbox]')
        const host=await frame.count()?frame.contentFrame().locator('#root'):sample
        if (host!==sample) await host.locator(':scope > *').first().waitFor({state:'attached'})
        const status=await host.evaluate(el=>({
          problem:el.querySelector(':scope > .problem')?.textContent,
          excess:el.scrollWidth-el.clientWidth,
          collapsed:Array.from(el.querySelectorAll('input:not([type]),input[type=text],input[type=number],textarea'))
            .some(field=>field.clientWidth>0 && field.clientWidth<24),
          empty:!el.childElementCount && !el.textContent?.trim()
        }))
        const reason=errors[0] ?? status.problem ?? (status.empty?'视图为空':status.collapsed?'输入框宽度不足 24 px':status.excess>1?'横向溢出 '+status.excess+' px':'')
        if (reason) throw new Error(view+' @ '+width+' px · '+reason)
      }
    }
    for (const task of ui) {
      await controls.getByLabel('视图',{exact:true}).selectOption(task.view)
      await controls.getByLabel('宽度',{exact:true}).fill(String(task.width))
      const panel=page.locator('.lab-frame[data-view="'+task.view+'"]')
      await panel.locator(':scope > .skeleton').waitFor({state:'detached'})
      const frame=panel.locator('iframe[sandbox]')
      const sample=await frame.count()?frame.contentFrame().locator('#root'):panel
      for (const [label,value] of Object.entries(task.fill ?? {})) {
        await sample.getByLabel(label,{exact:true}).fill(value)
      }
      await sample.getByRole('button',{name:task.button,exact:true}).click()
      await sample.getByText(task.text,{exact:true}).first().waitFor()
    }
    if (errors.length) throw new Error(errors[0])
  } finally {await browser.close()}
}
