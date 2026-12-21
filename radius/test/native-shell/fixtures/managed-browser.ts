import * as electron from 'electron'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const { app, screen, nativeImage } = electron
app.setActivationPolicy('accessory')
app.commandLine.appendSwitch('use-mock-keychain')
const url = (color: string) => 'data:text/html,<body style="background:' + color + '">'
const timeout = setTimeout(() => app.exit(2), 25000)
void app.whenReady().then(async () => {
  const env = process.env
  const display = screen.getAllDisplays().find(d => d.id === Number(env.CODEX_VIRTUAL_DISPLAY_ID))
  assert(display && display.displayFrequency >= 100)
  const b = display.bounds
  assert.equal(b.x, Number(env.CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_X))
  assert.equal(b.y, screen.getPrimaryDisplay().bounds.height - Number(env.CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_Y) - b.height)
  const errors: unknown[] = []
  const window = new electron.BrowserWindow({
    show: false, frame: false, width: 640, height: 480, x: b.x + 40, y: b.y + 40,
    browser: {
      profile: 'managed-test', session: { id: 'main' },
      viewport: { insets: { left: 50, top: 40 }, transitionBackgroundColor: '#ffffff' },
      onError(error) { console.error(error); errors.push(error) },
    },
  })
  const { tabs } = window
  const check = () => {
    const r = window.getBounds()
    assert(r.x >= b.x && r.y >= b.y && r.x + r.width <= b.x + b.width && r.y + r.height <= b.y + b.height)
  }
  check()
  await window.loadURL(url('purple'))
  const phase = env.BROWSER_TEST_PHASE
  if (phase === 'save') {
    assert.equal(tabs.list().length, 0)
    const a = await tabs.create({ url: url('teal') })
    const create = window.createBrowserTabs
    const calls: Electron.CreateBrowserTabsOptions[] = []
    window.createBrowserTabs = options => {
      calls.push(options)
      return create.call(window, options)
    }
    let tmp: number
    try {
      ;[tmp] = tabs.createMany(1, { url: url('red'), active: false })
    } finally {
      window.createBrowserTabs = create
    }
    assert.equal(calls.length, 1)
    assert.equal(calls[0].lazyBrowserTabs, true)
    assert.equal(calls[0].emitCreatedEvents, false)
    assert.equal(calls[0].resultMode, 'webContentsHandleIds')
    assert(Number.isSafeInteger(tmp) && tmp > 0)
    assert.equal(tabs.activeId, a)
    await tabs.activate(tmp)
    assert.equal(tabs.activeId, tmp)
    await tabs.next()
    assert.equal(tabs.activeId, a)
    await tabs.activate(tmp)
    assert.equal(await tabs.close(tmp), true)
    tabs.split(a, { url: url('orange'), direction: 'right' })
  }
  assert.equal(tabs.list().length, 2)
  window.setContentSize(660, 480)
  window.setContentSize(640, 480)
  check()
  window.showInactive()
  const shot = join(app.getPath('userData'), phase + '.png')
  let pixels: number[][] = []
  for (let attempt = 0; attempt < 25; ++attempt) {
    await delay(150)
    check()
    execFileSync('/usr/sbin/screencapture', ['-x', '-o', '-l', window.getMediaSourceId().split(':')[1], shot])
    const image = nativeImage.createFromPath(shot).resize({ width: 640, height: 480 })
    pixels = [180, 480].map(x => Array.from(image.crop({ x, y: 240, width: 1, height: 1 }).toBitmap().slice(0, 3)))
    if (pixels[0][0] > 80 && pixels[0][1] > 80 && pixels[0][2] < 60
      && pixels[1][0] < 65 && pixels[1][1] > 95 && pixels[1][2] > 190) break
    if (attempt === 24) assert.fail(JSON.stringify({ pixels, layout: window.getBrowserTabModelSnapshot().layout }))
  }
  console.log({ phase, pixels })
  assert.deepEqual(errors, [])
  window.once('closed', () => { clearTimeout(timeout); app.quit() })
  window.close()
}).catch(error => { console.error(error); app.exit(1) })
