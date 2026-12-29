/**
 * Waterfall mode browser regression: real browser + fake Web MIDI keyboard.
 *
 *   node scripts/check-waterfall-browser.mjs [--url http://127.0.0.1:3000]
 *
 * Imports a two-staff MusicXML fixture (treble C5–F5 on staff 1, bass
 * C3/E3/G3 on staff 2), opens 瀑布流模式 from the ⋯ menu, verifies only
 * treble notes/lanes appear, exercises horizontal zoom/pan (buttons, slider,
 * keyboard, reset), starts practice with the fake MIDI keyboard, and checks
 * miss-freeze waiting, wrong-key freeze, correct-key resume, pause/resume and
 * stop, then exits waterfall mode and confirms the score returns.
 * Report written to reference/artifacts/m11/waterfall-browser.run.json.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const flag = (name, fallback) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? fallback : process.argv[index + 1]
}
const base = flag('--url', 'http://127.0.0.1:3000').replace(/\/$/, '')
const outDir = path.resolve(flag('--out', path.join(root, 'reference/artifacts/m11')))

function findBrowser() {
  if (process.env.BROWSER) return process.env.BROWSER
  if (process.platform !== 'win32') return '/usr/bin/microsoft-edge'
  const candidates = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
  ]
  return candidates.find(file => fs.existsSync(file)) ?? 'msedge'
}

const BROWSER = findBrowser()
const PORT = Number(process.env.CDP_PORT ?? 9337)
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noteflow-waterfall-'))
const fixturePath = path.join(workDir, 'waterfall.musicxml')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function writeFixture() {
  const note = (step, octave, staff) => `      <note>
        <pitch><step>${step}</step><octave>${octave}</octave></pitch>
        <duration>1</duration>
        <voice>${staff}</voice>
        <type>quarter</type>
        <staff>${staff}</staff>
      </note>`
  const right = [['C', 5], ['D', 5], ['E', 5], ['F', 5]]
    .map(([step, octave]) => note(step, octave, 1)).join('\n')
  const left = [['C', 3], ['E', 3], ['G', 3], ['C', 3]]
    .map(([step, octave]) => note(step, octave, 2)).join('\n')
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <work><work-title>瀑布流测试</work-title></work>
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
${right}
      <backup><duration>4</duration></backup>
${left}
    </measure>
  </part>
</score-partwise>
`
  fs.writeFileSync(fixturePath, xml)
}

writeFixture()

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'noteflow-waterfall-edge-'))
const browser = spawn(
  BROWSER,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--autoplay-policy=no-user-gesture-required',
    'about:blank'
  ],
  { stdio: 'ignore' }
)

function removeDir(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // Best effort cleanup for temporary browser profile/fixture.
  }
}
process.on('exit', () => {
  browser.kill('SIGKILL')
  removeDir(profile)
  removeDir(workDir)
})

async function waitFor(fn, timeout, label) {
  const deadline = Date.now() + timeout
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(200)
  }
  throw new Error(`timeout: ${label}${lastError ? `（${lastError.message}）` : ''}`)
}

const targets = await waitFor(async () => {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  const found = list.filter(entry => entry.type === 'page' && entry.webSocketDebuggerUrl)
  return found.length > 0 ? found : null
}, 30_000, 'devtools page target')

const socket = new WebSocket(targets[0].webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})

let nextId = 0
const pending = new Map()
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) reject(new Error(JSON.stringify(message.error)))
    else resolve(message.result)
    return
  }
  if (message.method === 'Runtime.exceptionThrown') {
    const details = message.params.exceptionDetails
    console.log(`[page error] ${details.exception?.description ?? details.text}`)
  }
})
socket.addEventListener('close', () => {
  for (const { reject } of pending.values()) reject(new Error('browser connection closed'))
  pending.clear()
})

const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = (nextId += 1)
  pending.set(id, { resolve, reject })
  socket.send(JSON.stringify({ id, method, params }))
})

const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
  return result.result.value
}
const text = selector => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? ''`)

async function click(selector) {
  const clicked = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)})
    if (!element) return false
    element.scrollIntoView({ block: 'center' })
    if (element instanceof HTMLElement) element.click()
    else element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return true
  })()`)
  if (!clicked) throw new Error(`missing element: ${selector}`)
}

async function attachFiles(selector, files) {
  const { root: documentRoot } = await send('DOM.getDocument', { depth: -1 })
  const { nodeId } = await send('DOM.querySelector', { nodeId: documentRoot.nodeId, selector })
  if (!nodeId) throw new Error(`missing file input: ${selector}`)
  await send('DOM.setFileInputFiles', { nodeId, files })
  await evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)})
    if (input && input.files && input.files.length > 0) {
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
  })()`)
}

async function open(target) {
  await send('Page.navigate', { url: `${base}${target}` })
  await waitFor(() => evaluate('document.readyState === \'complete\''), 60_000, `load ${target}`)
  await waitFor(() => evaluate('Boolean(document.querySelector("#__nuxt")?.__vue_app__)'), 60_000, `vue ${target}`)
  await sleep(300)
}

async function screenshot(name) {
  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  fs.writeFileSync(path.join(outDir, name), Buffer.from(shot.data, 'base64'))
}

async function clickMenuItem(label) {
  await click('[aria-label="更多操作"]')
  const opened = await waitFor(
    () => evaluate(`[...document.querySelectorAll('[role="menuitem"]')].some(el => (el.textContent || '').includes(${JSON.stringify(label)}))`),
    5_000,
    `menu item ${label}`
  )
  if (!opened) throw new Error(`menu item not found: ${label}`)
  await evaluate(`(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(el => (el.textContent || '').includes(${JSON.stringify(label)}))
    item?.click()
    return Boolean(item)
  })()`)
}

const waterfallState = () => evaluate(`(() => {
  const root = document.querySelector('[data-test="waterfall"]')
  if (!root) return null
  const notes = [...root.querySelectorAll('[data-test="waterfall-note"]')].map(el => ({
    midi: Number(el.getAttribute('data-midi')),
    current: el.getAttribute('data-current') === 'true',
    label: el.getAttribute('data-label') ?? '',
    targetIndex: Number(el.getAttribute('data-target-index')),
    rect: (() => {
      const r = el.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, centerY: (r.top + r.bottom) / 2 }
    })()
  }))
  const hitline = root.querySelector('[data-test="waterfall-hitline"]')?.getBoundingClientRect()
  return {
    state: root.getAttribute('data-state'),
    phase: root.getAttribute('data-phase'),
    frozen: root.getAttribute('data-frozen'),
    freezeReason: root.getAttribute('data-freeze-reason'),
    position: Number(root.getAttribute('data-position')),
    total: Number(root.getAttribute('data-total')),
    currentMidi: root.getAttribute('data-current-midi'),
    trebleCount: Number(root.getAttribute('data-treble-count')),
    bassCount: Number(root.getAttribute('data-bass-count')),
    allCount: Number(root.getAttribute('data-all-count')),
    laneCount: Number(root.getAttribute('data-lane-count')),
    minMidi: Number(root.getAttribute('data-min-midi')),
    maxMidi: Number(root.getAttribute('data-max-midi')),
    zoom: Number(root.getAttribute('data-zoom')),
    pan: Number(root.getAttribute('data-pan')),
    maxPan: Number(root.getAttribute('data-max-pan')),
    visualBeat: Number(root.getAttribute('data-visual-beat')),
    lanes: [...root.querySelectorAll('[data-test="waterfall-lane"]')].map(el => ({
      midi: Number(el.getAttribute('data-midi')),
      label: el.getAttribute('data-label') ?? '',
      black: el.getAttribute('data-black') === 'true'
    })),
    notes,
    hitlineY: hitline ? (hitline.top + hitline.bottom) / 2 : null,
    status: root.querySelector('[data-test="waterfall-status"]')?.textContent?.trim() ?? '',
    coverage: root.querySelector('[data-test="waterfall-coverage"]')?.textContent?.trim() ?? '',
    scope: root.querySelector('[data-test="waterfall-scope"]')?.textContent?.trim() ?? '',
    zoomValue: root.querySelector('[data-test="waterfall-zoom-value"]')?.textContent?.trim() ?? ''
  }
})()`)

await send('Runtime.enable')
await send('DOM.enable')
await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style')
    style.textContent = 'nuxt-devtools, #nuxt-devtools-container { display: none !important; }'
    document.head.append(style)
  }, { once: true })`
})
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `try {
    localStorage.setItem('noteflow:install:off', '1')
    localStorage.setItem('noteflow:pref:input-mode', 'midi')
  } catch {}`
})
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const input = { id: 'fake-midi', name: 'Fake MIDI', manufacturer: 'NoteFlow', onmidimessage: null }
    const inputs = new Map([['fake-midi', input]])
    const access = { inputs, onstatechange: null }
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      configurable: true,
      value: async () => access
    })
    window.__sendMidi = midi => {
      input.onmidimessage?.({ data: [0x90, midi, 100] })
    }
  })()`
})
fs.mkdirSync(outDir, { recursive: true })

const checks = []
const check = (label, ok, detail = '') => {
  checks.push({ label, ok, detail })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `（${detail}）` : ''}`)
  return ok
}

let report
const started = Date.now()
try {
  await open('/import/musicxml')
  await attachFiles('input[type=file]', [fixturePath])
  await waitFor(async () => {
    const value = await text('[data-test="musicxml-preview"]')
    return value.includes('小节') ? value : ''
  }, 60_000, 'musicxml preview')
  await click('[data-test="import-musicxml"]')
  await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="import-musicxml-confirm"]\'))'),
    10_000,
    'import dialog'
  )
  await click('[data-test="import-musicxml-confirm"]')
  await waitFor(
    () => evaluate('location.pathname').then(value => (value.startsWith('/scores/') ? value : '')),
    120_000,
    'score page'
  )
  const renderedNotes = await waitFor(
    () => evaluate('document.querySelectorAll(\'[data-test="score-surface"] [id^="nf-"]\').length'),
    180_000,
    'verovio render'
  )
  check('导入双谱表曲谱渲染出八个音', renderedNotes === 8, `${renderedNotes} 个音符`)

  await clickMenuItem('瀑布流模式')
  await waitFor(() => evaluate('Boolean(document.querySelector(\'[data-test="waterfall"]\'))'), 8_000, 'waterfall visible')
  const initial = await waterfallState()
  const laneMidis = initial?.lanes.map(lane => lane.midi) ?? []
  const initialNotes = initial?.notes ?? []
  check(
    '菜单进入瀑布流模式并只显示高音谱号音轨',
    initial !== null
    && initial.state === 'idle'
    && initial.total === 4
    && initial.trebleCount === 4
    && initial.bassCount === 4
    && initial.allCount === 8
    && initial.laneCount === 6
    && initial.minMidi === 72
    && initial.maxMidi === 77
    && laneMidis.join(',') === '72,73,74,75,76,77'
    && !laneMidis.includes(48)
    && !laneMidis.includes(52)
    && !laneMidis.includes(55)
    && initialNotes.length > 0
    && initialNotes.every(note => note.midi >= 72 && note.midi <= 77)
    && initial.currentMidi === '72'
    && initial.scope.includes('仅高音谱号')
    && initial.coverage.includes('低音谱号 4 音不参与')
    && !(await evaluate('Boolean(document.querySelector(\'[data-test="score-surface"]\'))')),
    `state=${initial?.state} lanes=${laneMidis.join(',')} notes=${initialNotes.map(note => note.label).join(',')} coverage=${initial?.coverage}`
  )
  await screenshot('waterfall-menu-enter.png')

  const zoomStart = initial?.zoom ?? 0
  const panStart = initial?.pan ?? 0
  await click('[data-test="waterfall-zoom-in"]')
  await sleep(120)
  const afterZoomIn = await waterfallState()
  await click('[data-test="waterfall-pan-right"]')
  await sleep(120)
  const afterPanRight = await waterfallState()
  await evaluate(`(() => {
    const root = document.querySelector('[data-test="waterfall"]')
    root?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    root?.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true }))
  })()`)
  await sleep(150)
  const afterKeys = await waterfallState()
  await evaluate(`(() => {
    const zoom = document.querySelector('[data-test="waterfall-zoom"]')
    if (zoom) {
      zoom.value = '2'
      zoom.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const pan = document.querySelector('[data-test="waterfall-pan"]')
    if (pan) {
      pan.value = '80'
      pan.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })()`)
  await sleep(150)
  const afterSlider = await waterfallState()
  await click('[data-test="waterfall-reset"]')
  await sleep(150)
  const afterReset = await waterfallState()
  check(
    '瀑布流横向缩放与平移支持按钮、键盘、滑杆与重置',
    zoomStart === 1
    && panStart === 0
    && afterZoomIn !== null
    && afterZoomIn.zoom > zoomStart
    && afterZoomIn.zoomValue.endsWith('%')
    && afterPanRight !== null
    && afterPanRight.pan > 0
    && afterKeys !== null
    && afterKeys.zoom > afterZoomIn.zoom
    && afterKeys.pan < afterPanRight.pan
    && afterSlider !== null
    && afterSlider.zoom === 2
    && afterSlider.pan === 80
    && afterSlider.maxPan > 0
    && afterReset !== null
    && afterReset.zoom === 1
    && afterReset.pan === 0,
    `start=${zoomStart}/${panStart} zoom=${afterZoomIn?.zoom} pan=${afterPanRight?.pan} keys=${afterKeys?.zoom}/${afterKeys?.pan} slider=${afterSlider?.zoom}/${afterSlider?.pan} reset=${afterReset?.zoom}/${afterReset?.pan}`
  )

  await click('[data-test="transport-toggle"]')
  await waitFor(async () => {
    const state = await waterfallState()
    return state?.phase === 'listening' ? state : null
  }, 10_000, 'waterfall listening')
  const frozenWaiting = await waitFor(async () => {
    const state = await waterfallState()
    return state?.frozen === 'true' && state.freezeReason === 'waiting' ? state : null
  }, 12_000, 'waterfall miss freeze at hit line')
  const waitingBeat = frozenWaiting?.visualBeat ?? Number.NaN
  await sleep(650)
  const stillWaiting = await waterfallState()
  const currentAtLine = stillWaiting?.notes.find(note => note.current) ?? null
  check(
    '漏按目标时瀑布流冻结在判定线等待且不越过当前音',
    frozenWaiting !== null
    && frozenWaiting.position === 0
    && frozenWaiting.currentMidi === '72'
    && frozenWaiting.status.includes('等待按下 C5')
    && stillWaiting !== null
    && stillWaiting.position === 0
    && Math.abs((stillWaiting.visualBeat) - waitingBeat) < 0.002
    && stillWaiting.visualBeat <= 0.002
    && stillWaiting.frozen === 'true'
    && stillWaiting.freezeReason === 'waiting'
    && currentAtLine !== null
    && currentAtLine.midi === 72
    && stillWaiting.hitlineY !== null
    && Math.abs(currentAtLine.rect.centerY - stillWaiting.hitlineY) <= 6,
    `waitBeat=${waitingBeat} nowBeat=${stillWaiting?.visualBeat} pos=${stillWaiting?.position} current=${currentAtLine?.label} center=${currentAtLine?.rect.centerY} line=${stillWaiting?.hitlineY} status=${stillWaiting?.status}`
  )
  await screenshot('waterfall-frozen-waiting.png')

  await evaluate('window.__sendMidi(74)')
  const wrongFreeze = await waitFor(async () => {
    const state = await waterfallState()
    return state?.freezeReason === 'wrong' ? state : null
  }, 5_000, 'waterfall wrong-key freeze')
  const wrongBeat = wrongFreeze?.visualBeat ?? Number.NaN
  await sleep(500)
  const stillWrong = await waterfallState()
  check(
    '按错音立即冻结并等待当前目标，不推进进度',
    wrongFreeze !== null
    && wrongFreeze.frozen === 'true'
    && wrongFreeze.position === 0
    && wrongFreeze.currentMidi === '72'
    && wrongFreeze.status.includes('误按 D5')
    && wrongFreeze.status.includes('等待按下 C5')
    && stillWrong !== null
    && stillWrong.position === 0
    && Math.abs(stillWrong.visualBeat - wrongBeat) < 0.002,
    `status=${wrongFreeze?.status} beat=${wrongBeat}→${stillWrong?.visualBeat} pos=${stillWrong?.position}`
  )
  await screenshot('waterfall-frozen-wrong.png')

  await evaluate('window.__sendMidi(72)')
  const advanced = await waitFor(async () => {
    const state = await waterfallState()
    return state?.position === 1 && state.currentMidi === '74' && state.freezeReason !== 'wrong' ? state : null
  }, 8_000, 'waterfall resume after correct key')
  check(
    '按对当前目标后冻结解除并推进到下一个高音谱号音',
    advanced !== null
    && advanced.total === 4
    && advanced.position === 1
    && advanced.currentMidi === '74'
    && advanced.frozen === 'false'
    && advanced.status.includes('D5'),
    `pos=${advanced?.position} current=${advanced?.currentMidi} state=${advanced?.state} status=${advanced?.status}`
  )

  await click('[data-test="transport-toggle"]')
  const paused = await waitFor(async () => {
    const state = await waterfallState()
    return state?.phase === 'paused' ? state : null
  }, 8_000, 'waterfall paused')
  const pausedBeat = paused?.visualBeat ?? Number.NaN
  await sleep(400)
  const pausedStill = await waterfallState()
  await click('[data-test="transport-toggle"]')
  await waitFor(async () => {
    const state = await waterfallState()
    return state?.phase === 'listening' ? state : null
  }, 8_000, 'waterfall resumed')
  await click('[data-test="transport-stop"]')
  const stopped = await waitFor(async () => {
    const state = await waterfallState()
    return state?.phase === 'idle' ? state : null
  }, 8_000, 'waterfall stopped')
  check(
    '暂停/恢复/停止控制瀑布流并回到预览状态',
    paused !== null
    && paused.frozen === 'false'
    && paused.position === 1
    && pausedStill !== null
    && Math.abs(pausedStill.visualBeat - pausedBeat) < 0.002
    && stopped !== null
    && stopped.state === 'idle'
    && stopped.position === 0
    && stopped.currentMidi === '72'
    && stopped.total === 4,
    `paused=${paused?.phase}/${paused?.visualBeat} still=${pausedStill?.visualBeat} stopped=${stopped?.state}/${stopped?.position}/${stopped?.currentMidi}`
  )

  await clickMenuItem('退出瀑布流模式')
  await waitFor(() => evaluate('!document.querySelector(\'[data-test="waterfall"]\')'), 5_000, 'waterfall hidden')
  const scoreBack = await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="score-surface"] [id^="nf-"]\'))'),
    10_000,
    'score restored'
  )
  check('退出瀑布流模式后回到曲谱视图', scoreBack === true)

  await clickMenuItem('瀑布流模式')
  await waitFor(() => evaluate('Boolean(document.querySelector(\'[data-test="waterfall"]\'))'), 5_000, 'waterfall re-enter')
  await click('[data-test="mode-score"]')
  await waitFor(() => evaluate('!document.querySelector(\'[data-test="waterfall"]\')'), 5_000, 'waterfall hidden on mode switch')
  const scoreModeVisible = await evaluate('document.querySelector(\'[data-test="mode-score"]\')?.getAttribute("aria-selected") === "true"')
  check('切换顶部模式 tab 会退出瀑布流模式', scoreModeVisible === true)

  report = {
    ok: true,
    base,
    fixture: path.relative(root, fixturePath),
    checks,
    elapsedMs: Date.now() - started,
    generatedAt: new Date().toISOString()
  }
} catch (error) {
  report = {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    checks,
    generatedAt: new Date().toISOString()
  }
  console.error(`[failure] ${report.error}`)
  try {
    const body = await evaluate('document.body?.innerText ?? \'\'')
    console.error(body.slice(0, 1500))
    await screenshot('failure.png')
  } catch {
    // Page already inaccessible.
  }
}

report.checks = checks
report.ok = report.ok === true && checks.every(entry => entry.ok)
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'waterfall-browser.run.json'), `${JSON.stringify(report, null, 2)}\n`)
console.log(`checks ${checks.filter(entry => entry.ok).length}/${checks.length}`)
console.log(`report ${path.relative(root, path.join(outDir, 'waterfall-browser.run.json'))}`)
socket.close()
browser.kill('SIGKILL')
process.exit(report.ok ? 0 : 1)
