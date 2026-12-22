import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'

const edge = process.platform === 'win32' && existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  use: {
    browserName: 'chromium',
    channel: process.env.PC_BROWSER || (edge ? 'msedge' : undefined),
    viewport: { width: 1366, height: 840 },
    locale: 'zh-CN',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    reducedMotion: 'reduce'
  },
  reporter: 'list',
  timeout: 35_000
})
