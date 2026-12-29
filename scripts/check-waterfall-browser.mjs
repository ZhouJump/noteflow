/**
 * Waterfall mode browser regression: real browser + fake Web MIDI keyboard.
 *
 *   node scripts/check-waterfall-browser.mjs [--url http://127.0.0.1:3000]
 *
 * Imports a two-staff MusicXML fixture (treble C5, C#5, D5, E5 on staff 1,
 * bass C3/E3/G3 on staff 2), opens 瀑布流模式 from the ⋯ menu, verifies the
 * immersive fullscreen track has no visible text/controls/judgment line, uses
 * real piano-key geometry (equal white keys, narrower centered black keys),
 * supports direct manipulation (drag, wheel, keyboard reset/zoom/pan), starts
 * practice with fake MIDI, checks miss/wrong freeze at the bottom screen edge,
 * correct-key resume including a black-key note width, pause/resume/stop, and
 * exits via existing menu item, Escape, and top mode tab.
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
  const durationByType = { quarter: 2, half: 4, eighth: 1 }
  const note = (step, octave, staff, options = {}) => {
    const alter = options.alter ?? 0
    const type = options.type ?? 'quarter'
    const dots = options.dots ?? 0
    return `      <note>
        ${options.chord ? '<chord/>\n        ' : ''}<pitch><step>${step}</step>${alter === 0 ? '' : `<alter>${alter}</alter>`}<octave>${octave}</octave></pitch>
        <duration>${durationByType[type]}</duration>
        <voice>${staff}</voice>
        <type>${type}</type>${dots > 0 ? `\n        ${'<dot/>'.repeat(dots)}` : ''}
        <staff>${staff}</staff>
      </note>`
  }
  const right = [
    note('C', 5, 1, { type: 'quarter' }),
    note('C', 5, 1, { alter: 1, type: 'half' }),
    note('D', 5, 1, { type: 'eighth' }),
    note('E', 5, 1, { type: 'eighth' })
  ].join('\n')
  const left = [['C', 3], ['E', 3], ['G', 3], ['C', 3]]
    .map(([step, octave]) => note(step, octave, 2)).join('\n')
  // Measure 2: repeated C5 and a C5+E5 chord for repeated-note / chord handling.
  const right2 = [
    note('C', 5, 1, { type: 'quarter' }),
    note('C', 5, 1, { type: 'quarter' }),
    note('C', 5, 1, { type: 'half' }),
    note('E', 5, 1, { type: 'half', chord: true })
  ].join('\n')
  const left2 = note('C', 3, 2, { type: 'whole' })
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <work><work-title>瀑布流测试</work-title></work>
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>2</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
${right}
      <backup><duration>8</duration></backup>
${left}
    </measure>
    <measure number="2">
${right2}
      <backup><duration>8</duration></backup>
${left2}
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

async function waitFor(fn, timeout, label, interval = 200) {
  const deadline = Date.now() + timeout
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(interval)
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
  const rectOf = el => {
    const r = el.getBoundingClientRect()
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
      centerX: (r.left + r.right) / 2,
      centerY: (r.top + r.bottom) / 2
    }
  }
  const stage = root.querySelector('[data-test="waterfall-stage"]')
  const notes = [...root.querySelectorAll('[data-test="waterfall-note"]')].map(el => ({
    midi: Number(el.getAttribute('data-midi')),
    current: el.getAttribute('data-current') === 'true',
    hit: el.getAttribute('data-hit') === 'true',
    targetIndex: Number(el.getAttribute('data-target-index')),
    duration: Number(el.getAttribute('data-duration')),
    rect: rectOf(el),
    background: getComputedStyle(el).backgroundColor,
    className: typeof el.className === 'string' ? el.className : ''
  }))
  const lanes = [...root.querySelectorAll('[data-test="waterfall-lane"]')].map(el => ({
    midi: Number(el.getAttribute('data-midi')),
    kind: el.getAttribute('data-key-kind') ?? '',
    black: el.getAttribute('data-black') === 'true',
    leftUnits: Number(el.getAttribute('data-left')),
    widthUnits: Number(el.getAttribute('data-width')),
    whiteIndex: Number(el.getAttribute('data-white-index')),
    background: getComputedStyle(el).backgroundColor,
    rect: rectOf(el)
  }))
  const lines = [...root.querySelectorAll('[data-test="waterfall-lane-line"]')].map(el => ({
    boundary: Number(el.getAttribute('data-boundary')),
    background: getComputedStyle(el).backgroundColor,
    rect: rectOf(el)
  }))
  const presses = [...root.querySelectorAll('[data-test="waterfall-press"]')].map(el => ({
    midi: Number(el.getAttribute('data-midi')),
    black: el.getAttribute('data-black') === 'true',
    correct: el.getAttribute('data-correct') === 'true',
    correctAttr: el.getAttribute('data-correct') ?? '',
    sequence: Number(el.getAttribute('data-sequence') ?? 0),
    rect: rectOf(el),
    background: getComputedStyle(el).backgroundColor,
    backgroundImage: getComputedStyle(el).backgroundImage
  }))
  const cLabels = [...root.querySelectorAll('[data-test="waterfall-c-label"]')].map((el) => {
    const lane = el.closest('[data-test="waterfall-lane"]')
    const style = getComputedStyle(el)
    return {
      midi: Number(el.getAttribute('data-midi')),
      text: (el.textContent ?? '').trim(),
      fontSize: Number.parseFloat(style.fontSize),
      opacity: Number(style.opacity),
      rect: rectOf(el),
      laneRect: lane ? rectOf(lane) : null
    }
  })
  const clone = root.cloneNode(true)
  for (const label of clone.querySelectorAll('[data-test="waterfall-c-label"]')) label.remove()
  const textWithoutLabels = (clone.textContent ?? '').trim()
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
    keyCount: Number(root.getAttribute('data-key-count')),
    whiteCount: Number(root.getAttribute('data-white-count')),
    startWhiteMidi: Number(root.getAttribute('data-start-white-midi')),
    endWhiteMidi: Number(root.getAttribute('data-end-white-midi')),
    minMidi: Number(root.getAttribute('data-min-midi')),
    maxMidi: Number(root.getAttribute('data-max-midi')),
    blackKeyRatio: Number(root.getAttribute('data-black-key-ratio')),
    noteInsetRatio: Number(root.getAttribute('data-note-inset-ratio')),
    judgmentReady: root.getAttribute('data-judgment-ready') ?? '',
    judgmentWindowBeats: Number(root.getAttribute('data-judgment-window-beats')),
    hitEdge: root.getAttribute('data-hit-edge'),
    zoom: Number(root.getAttribute('data-zoom')),
    pan: Number(root.getAttribute('data-pan')),
    maxPan: Number(root.getAttribute('data-max-pan')),
    visualBeat: Number(root.getAttribute('data-visual-beat')),
    pressSequence: Number(root.getAttribute('data-press-sequence') ?? 0),
    pressedMidis: root.getAttribute('data-pressed-midis') ?? '',
    rect: rectOf(root),
    stageRect: stage ? rectOf(stage) : null,
    laneElements: lanes,
    lines,
    notes,
    presses,
    innerText: (root.innerText ?? '').trim(),
    textWithoutLabels,
    cLabels,
    controlsCount: root.querySelectorAll('button, input, select, textarea, [role="button"], label').length,
    removedHooks: ['waterfall-controls', 'waterfall-status', 'waterfall-coverage', 'waterfall-help',
      'waterfall-hitline', 'waterfall-zoom', 'waterfall-pan', 'waterfall-reset', 'waterfall-scope']
      .filter(hook => root.querySelector('[data-test="' + hook + '"]') !== null),
    hasHitline: Boolean(root.querySelector('[data-test="waterfall-hitline"]')),
    computedPosition: getComputedStyle(root).position,
    htmlClass: document.documentElement.className,
    nodeName: root.nodeName,
    childElementCount: [...root.querySelectorAll('*')].length
  }
})()`)

async function dispatchWaterfallKey(key) {
  return evaluate(`(() => {
    const root = document.querySelector('[data-test="waterfall"]')
    root?.focus({ preventScroll: true })
    const event = new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })
    root?.dispatchEvent(event)
    return event.defaultPrevented
  })()`)
}

async function resetWaterfallView() {
  await dispatchWaterfallKey('0')
  await sleep(120)
}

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
    window.__sendMidi = (midi, velocity = 100) => {
      input.onmidimessage?.({ data: [0x90, midi, velocity] })
    }
    window.__sendMidiOff = midi => {
      input.onmidimessage?.({ data: [0x80, midi, 0] })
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

function closeTo(actual, expected, tolerance) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance
}

function colorAlpha(value) {
  const text = String(value ?? '').trim().toLowerCase()
  const rgba = /^rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+(?:\s*,\s*([\d.]+))?\s*\)/.exec(text)
  if (rgba) return rgba[1] === undefined ? 1 : Number(rgba[1])
  const slash = /\/\s*([\d.]+)(%?)\s*\)/.exec(text)
  if (slash) {
    const valueNumber = Number(slash[1])
    return slash[2] === '%' ? valueNumber / 100 : valueNumber
  }
  return null
}

function gradientUsesColor(image, channels) {
  const text = String(image ?? '').replace(/\s+/g, ' ').toLowerCase()
  const rgbPattern = channels.join('\\s*,\\s*')
  return text.includes('linear-gradient')
    && text.includes('to top')
    && new RegExp(`rgba?\\(\\s*${rgbPattern}`).test(text)
    && new RegExp(`rgba\\(\\s*${rgbPattern}\\s*,\\s*0\\s*\\)`).test(text)
}

function colorChannels(value) {
  const match = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(String(value ?? '').toLowerCase())
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

function isGreenish(channels) {
  return channels !== null && channels[1] > channels[0] && channels[1] > channels[2]
}

function isReddish(channels) {
  return channels !== null && channels[0] > channels[1] && channels[0] > channels[2]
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
  const scorePath = await waitFor(
    () => evaluate('location.pathname').then(value => (value.startsWith('/scores/') ? value : '')),
    120_000,
    'score page'
  )
  const scoreId = scorePath.split('/').pop()
  const renderedNotes = await waitFor(
    () => evaluate('document.querySelectorAll(\'[data-test="score-surface"] [id^="nf-"]\').length'),
    180_000,
    'verovio render'
  )
  check('导入双谱表曲谱渲染出十三个音', renderedNotes === 13, `${renderedNotes} 个音符`)

  const readToolbar = () => evaluate(`(() => {
    const node = selector => document.querySelector(selector)
    const iconOf = el => {
      const icon = el?.querySelector('.iconify')
      return (icon?.getAttribute('class') ?? '').split(/\\s+/).find(token => token.startsWith('i-lucide:')) ?? ''
    }
    const hit = selector => {
      const el = node(selector)
      if (!el) return false
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) return false
      const top = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)
      return top !== null && (top === el || el.contains(top))
    }
    const borderless = selector => {
      const el = node(selector)
      if (!el) return false
      const style = getComputedStyle(el)
      return ['Top', 'Right', 'Bottom', 'Left'].every(side =>
        style['border' + side + 'Width'] === '0px' || style['border' + side + 'Style'] === 'none')
        && style.boxShadow === 'none'
    }
    const view = node('[data-test="view-switch"]')
    const rhythm = node('[data-test="rhythm-select"]')
    return {
      viewExists: Boolean(view),
      viewIcon: iconOf(view),
      viewLabel: (view?.textContent ?? '').trim(),
      viewHit: hit('[data-test="view-switch"]'),
      viewBorderless: borderless('[data-test="view-switch"]'),
      rhythmExists: Boolean(rhythm),
      rhythmText: (rhythm?.textContent ?? '').trim(),
      rhythmHit: hit('[data-test="rhythm-select"]'),
      rhythmBorderless: borderless('[data-test="rhythm-select"]'),
      metronomeExists: Boolean(node('[data-test="metronome-toggle"]')),
      metronomeHit: hit('[data-test="metronome-toggle"]'),
      bpmExists: Boolean(node('[data-test="bpm-value"]')) && Boolean(node('[data-test="bpm-up"]')) && Boolean(node('[data-test="bpm-down"]')),
      bpmHit: hit('[data-test="bpm-up"]'),
      beatDots: document.querySelectorAll('[data-test="beat-dot"]').length,
      handLeft: Boolean(node('[data-test="hand-left"]')),
      handRight: Boolean(node('[data-test="hand-right"]')),
      rightToggleHit: hit('[data-test="transport-toggle"]'),
      rightStopExists: Boolean(node('[data-test="transport-stop"]')),
      rightStopHit: hit('[data-test="transport-stop"]')
    }
  })()`)
  const toolbarBefore = await readToolbar()
  await click('[data-test="view-switch"]')
  const waterfallOptionVisible = await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="view-option-waterfall"]\'))'),
    5_000,
    'left view-switch waterfall option'
  )
  const preEntryOptions = await evaluate(`({
    jianpu: Boolean(document.querySelector('[data-test="view-option-jianpu"]')),
    staff: Boolean(document.querySelector('[data-test="view-option-staff"]')),
    waterfall: Boolean(document.querySelector('[data-test="view-option-waterfall"]')),
    waterfallIcon: document.querySelector('[data-test="view-option-waterfall"] .iconify')?.getAttribute('class') ?? ''
  })`)
  await click('[data-test="view-option-waterfall"]')
  await waitFor(() => evaluate('Boolean(document.querySelector(\'[data-test="waterfall"]\'))'), 8_000, 'waterfall visible')
  await sleep(250)
  const toolbarWaterfall = await readToolbar()
  check(
    '瀑布流入口移到左上谱子切换，左侧工具栏保留（隐藏左右手）且节奏型/显示按钮无边框，图标为钢琴竖线',
    waterfallOptionVisible === true
    && preEntryOptions.waterfall === true
    && preEntryOptions.jianpu === true
    && preEntryOptions.staff === true
    && preEntryOptions.waterfallIcon.includes('waves')
    && toolbarBefore.viewExists === true
    && toolbarBefore.viewIcon === 'i-lucide:piano'
    && toolbarBefore.viewBorderless === true
    && toolbarBefore.rhythmExists === true
    && toolbarBefore.rhythmBorderless === true
    && toolbarBefore.handLeft === true
    && toolbarBefore.handRight === true
    && toolbarBefore.metronomeExists === true
    && toolbarBefore.bpmExists === true
    && toolbarWaterfall.viewExists === true
    && toolbarWaterfall.viewIcon === 'i-lucide:piano'
    && toolbarWaterfall.viewLabel === '瀑布流'
    && toolbarWaterfall.viewHit === true
    && toolbarWaterfall.viewBorderless === true
    && toolbarWaterfall.rhythmExists === true
    && toolbarWaterfall.rhythmHit === true
    && toolbarWaterfall.rhythmBorderless === true
    && toolbarWaterfall.metronomeExists === true
    && toolbarWaterfall.metronomeHit === true
    && toolbarWaterfall.bpmExists === true
    && toolbarWaterfall.bpmHit === true
    && toolbarWaterfall.beatDots === 4
    && toolbarWaterfall.handLeft === false
    && toolbarWaterfall.handRight === false
    && toolbarWaterfall.rightToggleHit === true
    && toolbarWaterfall.rightStopExists === true,
    `before=${JSON.stringify(toolbarBefore)} waterfall=${JSON.stringify(toolbarWaterfall)} options=${JSON.stringify(preEntryOptions)}`
  )
  const initial = await waterfallState()
  const initialNoteBackground = initial?.notes[0]?.background ?? ''
  const whiteLanes = (initial?.laneElements ?? []).filter(lane => !lane.black).sort((a, b) => a.rect.left - b.rect.left)
  const blackLaneElements = (initial?.laneElements ?? []).filter(lane => lane.black)
  const laneLines = (initial?.lines ?? []).slice().sort((a, b) => a.boundary - b.boundary)
  const whiteWidth = whiteLanes[0]?.rect.width ?? 0
  const whiteGap = whiteLanes.length >= 2 ? whiteLanes[1].rect.left - whiteLanes[0].rect.left : 0
  const whiteWidthsEqual = whiteLanes.every(lane => closeTo(lane.rect.width, whiteWidth, 0.75))
  const whitePositionsContiguous = whiteLanes.every((lane, index) => closeTo(lane.rect.left, whiteLanes[0].rect.left + index * whiteGap, 0.75))
  const currentNote = initial?.notes.find(note => note.current) ?? null
  const initialCSharpNote = initial?.notes.find(note => note.midi === 73) ?? null
  const noteInsetRatio = initial?.noteInsetRatio ?? 0
  const pxPerBeat = initial?.stageRect ? (initial.stageRect.height - 8) / 2 : 0
  const cLabel = initial?.cLabels[0] ?? null
  check(
    '瀑布流全屏只有 C 音轨底部半透明小标记文字，没有其他文字、控件或判定线',
    initial !== null
    && initial.computedPosition === 'fixed'
    && initial.rect.left <= 1
    && closeTo(initial.rect.right, 390, 1)
    && closeTo(initial.rect.bottom, 844, 1)
    && initial.rect.top <= 80
    && initial.stageRect !== null
    && closeTo(initial.stageRect.width, initial.rect.width, 1)
    && closeTo(initial.stageRect.height, initial.rect.height, 1)
    && initial.textWithoutLabels === ''
    && initial.cLabels.length === 1
    && cLabel !== null
    && cLabel.midi === 72
    && cLabel.text === 'C5'
    && cLabel.fontSize <= 12
    && cLabel.opacity <= 0.7
    && cLabel.laneRect !== null
    && closeTo(cLabel.rect.centerX, cLabel.laneRect.centerX, 1.5)
    && cLabel.laneRect.bottom - cLabel.rect.bottom <= 12
    && initial.controlsCount === 0
    && initial.removedHooks.length === 0
    && initial.hasHitline === false
    && initial.hitEdge === 'bottom'
    && !(await evaluate('Boolean(document.querySelector(\'[data-test="practice-panel"]\'))'))
    && !(await evaluate('Boolean(document.querySelector(\'[data-test="score-surface"]\'))')),
    `rect=${Math.round(initial?.rect.left)}-${Math.round(initial?.rect.right)} x ${Math.round(initial?.rect.top)}-${Math.round(initial?.rect.bottom)} labels=${initial?.cLabels.map(label => `${label.text}:${label.fontSize}px/op${label.opacity}@x${Math.round(label.rect.centerX)}/bottom${Math.round(label.rect.bottom)}`).join(',')} otherText=${JSON.stringify(initial?.textWithoutLabels)} controls=${initial?.controlsCount} removed=${initial?.removedHooks.join(',')} hitline=${initial?.hasHitline}`
  )

  check(
    '瀑布流使用白键等宽轨道，黑键不画轨道/底色，黑键音符稍后按真实键盘位置下落',
    initial !== null
    && initial.state === 'idle'
    && initial.total === 7
    && initial.trebleCount === 8
    && initial.bassCount === 5
    && initial.allCount === 13
    && initial.minMidi === 72
    && initial.maxMidi === 76
    && initial.whiteCount === 3
    && initial.startWhiteMidi === 72
    && initial.endWhiteMidi === 76
    && initial.laneCount === 3
    && initial.keyCount === 5
    && initial.blackKeyRatio === 0.62
    && whiteLanes.map(lane => lane.midi).join(',') === '72,74,76'
    && blackLaneElements.length === 0
    && initial.laneElements.length === 3
    && whiteLanes.every(lane => lane.leftUnits === lane.whiteIndex && lane.widthUnits === 1)
    && whiteLanes.every(lane => lane.kind === 'white')
    && whiteWidthsEqual
    && whitePositionsContiguous
    && initial.currentMidi === '72'
    && initial.notes.length > 0
    && initial.notes.every(note => note.midi >= 72 && note.midi <= 76)
    && initial.notes.every(note => note.background === initialNoteBackground)
    && initialNoteBackground !== ''
    && !initial.laneElements.some(lane => [48, 52, 55].includes(lane.midi))
    && initial.noteInsetRatio === 0.06
    && laneLines.length === initial.whiteCount + 1
    && laneLines.every((line, index) => closeTo(line.rect.centerX, whiteLanes[0].rect.left + index * whiteGap, 1))
    && currentNote !== null
    && currentNote.midi === 72
    && closeTo(currentNote.rect.left, whiteLanes[0].rect.left + whiteWidth * noteInsetRatio, 1)
    && closeTo(currentNote.rect.width, whiteWidth * (1 - 2 * noteInsetRatio), 1),
    `whites=${whiteLanes.map(lane => `${lane.midi}@${Math.round(lane.rect.left)}+${lane.rect.width.toFixed(1)}`).join(' ')} blackLanes=${blackLaneElements.length} whiteWidth=${whiteWidth.toFixed(1)} lines=${laneLines.map(line => `${line.boundary}@${Math.round(line.rect.centerX)}`).join(',')} note=${currentNote?.rect.left}/${currentNote?.rect.width} bg=${initialNoteBackground}`
  )

  const line0 = laneLines.find(line => line.boundary === 0) ?? null
  const line1 = laneLines.find(line => line.boundary === 1) ?? null
  const currentNoteGapLeft = line0 && currentNote ? currentNote.rect.left - line0.rect.centerX : Number.NaN
  const currentNoteGapRight = line1 && currentNote ? line1.rect.centerX - currentNote.rect.right : Number.NaN
  check(
    '白键音符左右对称卡在两条轨道线之间，黑键居中压在边界线上且更窄，音符高度按真实时值',
    currentNote !== null
    && initialCSharpNote !== null
    && line0 !== null
    && line1 !== null
    && closeTo(currentNoteGapLeft, currentNoteGapRight, 0.75)
    && closeTo(currentNoteGapLeft, whiteWidth * noteInsetRatio, 1)
    && closeTo(currentNote.rect.centerX, whiteLanes[0].rect.centerX, 0.75)
    && closeTo(currentNote.rect.width, whiteWidth * (1 - 2 * noteInsetRatio), 1)
    && closeTo(initialCSharpNote.rect.centerX, line1.rect.centerX, 1)
    && closeTo(initialCSharpNote.rect.width, whiteWidth * 0.62 * (1 - 2 * noteInsetRatio), 1)
    && initialCSharpNote.rect.width < currentNote.rect.width * 0.8
    && currentNote.duration === 1
    && initialCSharpNote.duration === 2
    && closeTo(currentNote.rect.height, 1 * pxPerBeat, 1.5)
    && closeTo(initialCSharpNote.rect.height, 2 * pxPerBeat, 1.5)
    && closeTo(initialCSharpNote.rect.height / currentNote.rect.height, 2, 0.03),
    `whiteGaps=${currentNoteGapLeft.toFixed(2)}/${currentNoteGapRight.toFixed(2)} white=${currentNote?.rect.width.toFixed(1)} blackCenter=${initialCSharpNote?.rect.centerX.toFixed(1)} line1=${line1?.rect.centerX} blackWidth=${initialCSharpNote?.rect.width.toFixed(1)} heights=${currentNote?.rect.height.toFixed(1)}/${initialCSharpNote?.rect.height.toFixed(1)} pxPerBeat=${pxPerBeat.toFixed(1)} durations=${currentNote?.duration}/${initialCSharpNote?.duration}`
  )

  const readPressColors = () => evaluate(`(() => {
    const style = getComputedStyle(document.documentElement)
    return {
      correct: style.getPropertyValue('--nf-waterfall-press-correct').trim(),
      wrong: style.getPropertyValue('--nf-waterfall-press-wrong').trim()
    }
  })()`)
  const lightPressColors = await readPressColors()
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
  await sleep(450)
  const darkTheme = await waterfallState()
  const darkPressColors = await readPressColors()
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await sleep(350)
  const lightRestored = await waterfallState()
  const restoredPressColors = await readPressColors()
  const lightLaneFill = initial?.laneElements[0]?.background ?? ''
  const darkLaneFill = darkTheme?.laneElements[0]?.background ?? ''
  const lightLineStroke = laneLines[0]?.background ?? ''
  const darkLineStroke = darkTheme?.lines[0]?.background ?? ''
  check(
    '瀑布流轨道与边界线使用半透明主题色并随浅色/深色主题切换',
    initial !== null
    && darkTheme !== null
    && lightRestored !== null
    && lightLaneFill !== ''
    && darkLaneFill !== ''
    && lightLineStroke !== ''
    && darkLineStroke !== ''
    && lightLaneFill !== darkLaneFill
    && lightLineStroke !== darkLineStroke
    && lightRestored.laneElements[0]?.background === lightLaneFill
    && lightRestored.lines[0]?.background === lightLineStroke
    && darkTheme.htmlClass.includes('dark')
    && (colorAlpha(lightLaneFill) ?? 1) > 0 && (colorAlpha(lightLaneFill) ?? 1) < 1
    && (colorAlpha(darkLaneFill) ?? 1) > 0 && (colorAlpha(darkLaneFill) ?? 1) < 1
    && (colorAlpha(lightLineStroke) ?? 1) > 0 && (colorAlpha(lightLineStroke) ?? 1) < 1
    && (colorAlpha(darkLineStroke) ?? 1) > 0 && (colorAlpha(darkLineStroke) ?? 1) < 1
    && isGreenish(colorChannels(lightPressColors.correct))
    && isReddish(colorChannels(lightPressColors.wrong))
    && isGreenish(colorChannels(darkPressColors.correct))
    && isReddish(colorChannels(darkPressColors.wrong))
    && restoredPressColors.correct === lightPressColors.correct
    && restoredPressColors.wrong === lightPressColors.wrong,
    `light fill=${lightLaneFill} line=${lightLineStroke} pressCorrect=${lightPressColors.correct} pressWrong=${lightPressColors.wrong}; dark fill=${darkLaneFill} line=${darkLineStroke} pressCorrect=${darkPressColors.correct} pressWrong=${darkPressColors.wrong}; restored=${lightRestored?.laneElements[0]?.background}/${lightRestored?.lines[0]?.background} darkClass=${darkTheme?.htmlClass}`
  )
  await screenshot('waterfall-fullscreen-idle.png')

  const zoomStart = initial?.zoom ?? 0
  const panStart = initial?.pan ?? 0
  await dispatchWaterfallKey('+')
  await sleep(100)
  const afterKeyZoom = await waterfallState()
  await dispatchWaterfallKey('ArrowRight')
  await sleep(100)
  const afterKeyPan = await waterfallState()
  await evaluate(`(() => {
    const stage = document.querySelector('[data-test="waterfall-stage"]')
    if (!stage) return false
    const event = new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true })
    stage.dispatchEvent(event)
    return event.defaultPrevented
  })()`)
  await sleep(100)
  const afterWheelZoom = await waterfallState()
  await resetWaterfallView()
  const afterWheelPanProbe = await evaluate(`(() => {
    const stage = document.querySelector('[data-test="waterfall-stage"]')
    if (!stage) return false
    stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }))
    return true
  })()`)
  await sleep(100)
  const afterWheelPan = await waterfallState()
  await resetWaterfallView()
  const afterDrag = await evaluate(`(() => {
    const stage = document.querySelector('[data-test="waterfall-stage"]')
    if (!stage) return null
    const opts = { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', isPrimary: true }
    stage.dispatchEvent(new PointerEvent('pointerdown', { ...opts, clientX: 180, clientY: 400 }))
    stage.dispatchEvent(new PointerEvent('pointermove', { ...opts, clientX: 235, clientY: 400 }))
    stage.dispatchEvent(new PointerEvent('pointerup', { ...opts, clientX: 235, clientY: 400 }))
    return true
  })()`)
  await sleep(120)
  const afterDragState = await waterfallState()
  await resetWaterfallView()
  const afterReset = await waterfallState()
  const transportHit = await evaluate(`(() => {
    const button = document.querySelector('[data-test="transport-toggle"]')
    if (!button) return null
    const rect = button.getBoundingClientRect()
    const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2)
    return hit !== null && (hit === button || button.contains(hit))
  })()`)
  check(
    '无控件时仍可拖拽、滚轮、键盘缩放平移并重置，右侧既有播放控制可点',
    zoomStart === 1
    && panStart === 0
    && afterKeyZoom !== null
    && afterKeyZoom.zoom === 1.25
    && afterKeyPan !== null
    && afterKeyPan.pan === 32
    && afterWheelZoom !== null
    && afterWheelZoom.zoom === 1.5
    && afterWheelPanProbe === true
    && afterWheelPan !== null
    && afterWheelPan.pan > 0
    && afterDrag === true
    && afterDragState !== null
    && closeTo(afterDragState.pan, 55, 2)
    && afterReset !== null
    && afterReset.zoom === 1
    && afterReset.pan === 0
    && transportHit === true,
    `start=${zoomStart}/${panStart} key=${afterKeyZoom?.zoom}/${afterKeyPan?.pan} wheel=${afterWheelZoom?.zoom}/${afterWheelPan?.pan} drag=${afterDragState?.pan} reset=${afterReset?.zoom}/${afterReset?.pan} transportHit=${transportHit}`
  )

  await click('[data-test="transport-toggle"]')
  await waitFor(async () => {
    const state = await waterfallState()
    return state?.phase === 'listening' ? state : null
  }, 10_000, 'waterfall listening')
  const listeningStart = await waterfallState()
  await evaluate('window.__sendMidi(74)')
  const earlyWrongPress = await waitFor(async () => {
    const state = await waterfallState()
    const press = state?.presses.find(entry => entry.midi === 74) ?? null
    return press && state ? { press, state } : null
  }, 1_500, 'early wrong press feedback', 20)
  await evaluate('window.__sendMidiOff(74)')
  await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="waterfall-press"]\')'),
    1_500,
    'early wrong feedback clears',
    25
  )
  await evaluate('window.__sendMidi(72)')
  const earlyCorrectPress = await waitFor(async () => {
    const state = await waterfallState()
    const press = state?.presses.find(entry => entry.midi === 72) ?? null
    return press && state ? { press, state } : null
  }, 1_500, 'early correct press feedback', 20)
  const earlyCorrectState = earlyCorrectPress?.state ?? null
  await evaluate('window.__sendMidiOff(72)')
  await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="waterfall-press"]\')'),
    1_500,
    'early correct feedback clears',
    25
  )
  await sleep(120)
  const earlyStill = await waterfallState()
  const earlyNote = earlyCorrectState?.notes.find(note => note.targetIndex === 0) ?? null
  check(
    '进入底部判定区前的按键不参与判定：不冻结不推进、音符不变绿，底部只显示中性按键反馈',
    listeningStart !== null
    && listeningStart.judgmentReady === 'false'
    && listeningStart.judgmentWindowBeats === 0.3
    && earlyWrongPress !== null
    && earlyWrongPress.press.correctAttr === 'pending'
    && gradientUsesColor(earlyWrongPress.press.backgroundImage, [100, 116, 139])
    && earlyWrongPress.state.position === 0
    && earlyWrongPress.state.currentMidi === '72'
    && earlyWrongPress.state.frozen === 'false'
    && earlyWrongPress.state.freezeReason === ''
    && earlyWrongPress.state.notes.some(note => note.targetIndex === 0 && note.hit === false && note.className.includes('bg-amber-'))
    && earlyCorrectPress !== null
    && earlyCorrectPress.press.correctAttr === 'pending'
    && gradientUsesColor(earlyCorrectPress.press.backgroundImage, [100, 116, 139])
    && earlyCorrectState !== null
    && earlyCorrectState.position === 0
    && earlyCorrectState.currentMidi === '72'
    && earlyCorrectState.frozen === 'false'
    && earlyCorrectState.freezeReason === ''
    && earlyCorrectState.notes.some(note => note.targetIndex === 0 && note.hit === false && note.className.includes('bg-amber-'))
    && earlyNote !== null
    && earlyNote.hit === false
    && earlyStill !== null
    && earlyStill.position === 0
    && earlyStill.frozen === 'false'
    && earlyStill.visualBeat > (listeningStart.visualBeat ?? 0),
    `start=${listeningStart?.visualBeat}/${listeningStart?.judgmentReady} earlyWrong=${earlyWrongPress?.press.correctAttr}/${earlyWrongPress?.state.frozen}/${earlyWrongPress?.state.position} earlyCorrect=${earlyCorrectPress?.press.correctAttr}/${earlyCorrectState?.frozen}/${earlyCorrectState?.position} beat=${listeningStart?.visualBeat}->${earlyStill?.visualBeat} noteHit=${earlyNote?.hit}`
  )
  const frozenWaiting = await waitFor(async () => {
    const state = await waterfallState()
    return state?.frozen === 'true' && state.freezeReason === 'waiting' ? state : null
  }, 12_000, 'waterfall miss freeze at bottom edge')
  const waitingBeat = frozenWaiting?.visualBeat ?? Number.NaN
  await sleep(600)
  const stillWaiting = await waterfallState()
  const waitingNote = stillWaiting?.notes.find(note => note.current) ?? null
  check(
    '漏按目标时瀑布流冻结在屏幕底边等待且不越过当前音',
    frozenWaiting !== null
    && frozenWaiting.state === 'frozen'
    && frozenWaiting.position === 0
    && frozenWaiting.currentMidi === '72'
    && frozenWaiting.hitEdge === 'bottom'
    && frozenWaiting.hasHitline === false
    && stillWaiting !== null
    && stillWaiting.position === 0
    && closeTo(stillWaiting.visualBeat, waitingBeat, 0.002)
    && stillWaiting.visualBeat <= 0.002
    && stillWaiting.frozen === 'true'
    && stillWaiting.freezeReason === 'waiting'
    && waitingNote !== null
    && waitingNote.midi === 72
    && closeTo(waitingNote.rect.bottom, stillWaiting.stageRect?.bottom ?? Number.NaN, 2)
    && closeTo(waitingNote.rect.bottom, 844, 2)
    && !(await evaluate('Boolean(document.querySelector(\'[data-test="practice-panel"]\'))')),
    `waitBeat=${waitingBeat} now=${stillWaiting?.visualBeat} pos=${stillWaiting?.position} noteBottom=${waitingNote?.rect.bottom} stageBottom=${stillWaiting?.stageRect?.bottom} viewport=844`
  )
  await screenshot('waterfall-frozen-bottom.png')

  await evaluate('window.__sendMidi(74)')
  const wrongPress = await waitFor(async () => {
    const state = await waterfallState()
    const press = state?.presses.find(entry => entry.midi === 74) ?? null
    return press && state ? { press, viewport: state.rect, stage: state.stageRect } : null
  }, 1_500, 'wrong press lane feedback', 20)
  await sleep(320)
  const wrongHeld = await waterfallState()
  const wrongHeldPress = wrongHeld?.presses.find(entry => entry.midi === 74) ?? null
  await evaluate('window.__sendMidiOff(74)')
  const wrongPressClear = await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="waterfall-press"]\')'),
    1_500,
    'wrong press feedback clears on note-off',
    25
  )
  const wrongBeat = wrongHeld?.visualBeat ?? Number.NaN
  const stillWrong = wrongHeld
  const wrongNote = stillWrong?.notes.find(note => note.current) ?? null
  const beforeCorrectBeat = stillWrong?.visualBeat ?? Number.NaN
  const beforeCorrectNextNote = stillWrong?.notes.find(note => note.midi === 73) ?? null
  check(
    '按错音在整条白键轨道底部显示红色向上渐变并保持到 note-off，底边等待状态不变且不推进进度',
    wrongPress !== null
    && wrongPress.press.black === false
    && wrongPress.press.correct === false
    && closeTo(wrongPress.press.rect.left, whiteLanes[1].rect.left, 1.5)
    && closeTo(wrongPress.press.rect.width, whiteWidth, 1.5)
    && closeTo(wrongPress.press.rect.bottom, wrongPress.stage?.bottom ?? Number.NaN, 1.5)
    && closeTo(wrongPress.press.rect.height, 48, 1)
    && gradientUsesColor(wrongPress.press.backgroundImage, [220, 38, 38])
    && wrongHeldPress !== null
    && wrongHeldPress.correct === false
    && gradientUsesColor(wrongHeldPress.backgroundImage, [220, 38, 38])
    && wrongPressClear === true
    && wrongHeld !== null
    && wrongHeld.frozen === 'true'
    && wrongHeld.freezeReason === 'waiting'
    && wrongHeld.state === 'frozen'
    && wrongHeld.position === 0
    && wrongHeld.currentMidi === '72'
    && wrongHeld.pressedMidis === '74'
    && stillWrong !== null
    && stillWrong.position === 0
    && closeTo(stillWrong.visualBeat, wrongBeat, 0.002)
    && wrongNote !== null
    && wrongNote.midi === 72
    && closeTo(wrongNote.rect.bottom, stillWrong.stageRect?.bottom ?? Number.NaN, 2)
    && wrongNote.background === initialNoteBackground,
    `press=${wrongPress?.press.rect.left.toFixed(1)}/${wrongPress?.press.rect.width.toFixed(1)}/${wrongPress?.press.rect.height.toFixed(1)} bottom=${wrongPress?.press.rect.bottom}/${wrongPress?.stage?.bottom} grad=${wrongPress?.press.backgroundImage} held=${wrongHeldPress !== null} clear=${wrongPressClear} beat=${wrongBeat}→${stillWrong?.visualBeat} pos=${stillWrong?.position} pressed=${wrongHeld?.pressedMidis} reason=${wrongHeld?.freezeReason}`
  )

  await evaluate('window.__sendMidi(76)')
  await waitFor(async () => {
    const state = await waterfallState()
    return state?.presses.some(entry => entry.midi === 76) ? state : null
  }, 1_500, 'simultaneous key 76 feedback', 20)
  await evaluate('window.__sendMidi(74)')
  const multiHeld = await waitFor(async () => {
    const state = await waterfallState()
    return state && state.presses.length === 2 && state.presses.some(entry => entry.midi === 74) ? state : null
  }, 1_500, 'two simultaneous held keys feedback', 20)
  const seq76Before = multiHeld?.presses.find(entry => entry.midi === 76)?.sequence ?? 0
  await evaluate('window.__sendMidi(76)')
  const retriggered = await waitFor(async () => {
    const state = await waterfallState()
    const press76 = state?.presses.find(entry => entry.midi === 76)
    return state && state.presses.length === 2 && press76 !== undefined && press76.sequence > seq76Before
      ? state
      : null
  }, 1_500, 'repeated held key retrigger feedback', 20)
  await evaluate('window.__sendMidiOff(74)')
  const releaseOne = await waitFor(async () => {
    const state = await waterfallState()
    return state && state.presses.length === 1 && state.presses[0].midi === 76 ? state : null
  }, 1_500, 'release one held key keeps other feedback', 20)
  await evaluate('window.__sendMidiOff(76)')
  const releaseAll = await waitFor(async () => {
    const state = await waterfallState()
    return state && state.presses.length === 0 ? state : null
  }, 1_500, 'release all held keys clears feedback', 20)
  check(
    '多个 MIDI 键同时按住时各自显示红色渐变反馈，松开一个只清除该键，重复按下刷新该键',
    multiHeld !== null
    && multiHeld.presses.every(entry => entry.correct === false && gradientUsesColor(entry.backgroundImage, [220, 38, 38]))
    && retriggered !== null
    && releaseOne !== null
    && releaseAll !== null,
    `multi=${multiHeld?.presses.map(entry => `${entry.midi}:${entry.correct}:${entry.sequence}`).join(',')} seq76=${seq76Before} retrigger=${retriggered?.presses.map(entry => `${entry.midi}:${entry.sequence}`).join(',')} releaseOne=${releaseOne?.presses.map(entry => entry.midi).join(',')} releaseAll=${releaseAll?.presses.length}`
  )
  await screenshot('waterfall-frozen-wrong.png')

  await evaluate('window.__sendMidi(72)')
  const correctPress = await waitFor(async () => {
    const state = await waterfallState()
    const press = state?.presses.find(entry => entry.midi === 72) ?? null
    return press && state ? { press, stage: state.stageRect } : null
  }, 1_500, 'correct press lane feedback', 20)
  const advanced = await waitFor(async () => {
    const state = await waterfallState()
    return state?.position === 1 && state.currentMidi === '73' && state.freezeReason !== 'wrong' ? state : null
  }, 8_000, 'waterfall resume after correct key')
  await sleep(320)
  const correctHeld = await waterfallState()
  const correctHeldPress = correctHeld?.presses.find(entry => entry.midi === 72) ?? null
  await evaluate('window.__sendMidiOff(72)')
  const correctFlashClear = await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="waterfall-press"]\')'),
    1_500,
    'correct press feedback clears on note-off',
    25
  )
  const advancedNote = advanced?.notes.find(note => note.current) ?? null
  const hitNote = advanced?.notes.find(note => note.targetIndex === 0) ?? null
  const hitNoteDomCount = await evaluate('document.querySelectorAll(\'[data-test="waterfall-note"][data-target-index="0"]\').length')
  const whiteWidthAdvanced = advanced?.stageRect && advanced.whiteCount > 0
    ? (Math.min(390, advanced.rect.width) / advanced.whiteCount) * advanced.zoom
    : 0
  const boundary73 = whiteLanes[0].rect.left + whiteGap
  const advancedBlackLanes = (advanced?.laneElements ?? []).filter(lane => lane.black)
  check(
    '按对按键推进时瀑布流时间线连续，剩余音符保持位置继续下落而不跳回顶部',
    advanced !== null
    && stillWrong !== null
    && advanced.visualBeat >= beforeCorrectBeat - 0.02
    && advanced.visualBeat <= 1.2
    && closeTo(advanced.visualBeat - beforeCorrectBeat, 0, 0.8)
    && beforeCorrectNextNote !== null
    && advancedNote !== null
    && advancedNote.midi === 73
    && advancedNote.rect.bottom >= beforeCorrectNextNote.rect.bottom - 8
    && advancedNote.rect.bottom > 300
    && advancedNote.rect.bottom < 844,
    `beat=${beforeCorrectBeat}->${advanced?.visualBeat} nextNoteBottom=${beforeCorrectNextNote?.rect.bottom.toFixed(1)}->${advancedNote?.rect.bottom.toFixed(1)} noteTop=${advancedNote?.rect.top.toFixed(1)}`
  )
  check(
    '按对当前目标时命中音符块保留在 DOM 并变绿（不移除），底部白键轨道显示绿色向上渐变并保持到 note-off，推进到下一个音（黑键居中变窄下落）',
    correctPress !== null
    && correctPress.press.correct === true
    && closeTo(correctPress.press.rect.left, whiteLanes[0].rect.left, 1.5)
    && closeTo(correctPress.press.rect.width, whiteWidth, 1.5)
    && closeTo(correctPress.press.rect.bottom, correctPress.stage?.bottom ?? Number.NaN, 1.5)
    && closeTo(correctPress.press.rect.height, 48, 1)
    && gradientUsesColor(correctPress.press.backgroundImage, [22, 163, 74])
    && correctHeldPress !== null
    && correctHeldPress.correct === true
    && gradientUsesColor(correctHeldPress.backgroundImage, [22, 163, 74])
    && correctFlashClear === true
    && advanced !== null
    && advanced.total === 7
    && advanced.position === 1
    && advanced.currentMidi === '73'
    && advanced.frozen === 'false'
    && advancedBlackLanes.length === 0
    && advanced.laneElements.length === 3
    && hitNoteDomCount === 1
    && hitNote !== null
    && hitNote.midi === 72
    && hitNote.hit === true
    && hitNote.current === false
    && hitNote.className.includes('bg-emerald-')
    && !hitNote.className.includes('bg-amber-')
    && hitNote.rect.top < (advanced.stageRect?.bottom ?? 0) - 20
    && advancedNote !== null
    && advancedNote.midi === 73
    && advancedNote.hit === false
    && advancedNote.className.includes('bg-amber-')
    && closeTo(advancedNote.rect.width, whiteWidthAdvanced * 0.62 * (1 - 2 * noteInsetRatio), 1.5)
    && advancedNote.rect.width < whiteWidthAdvanced * 0.8
    && closeTo(advancedNote.rect.centerX, boundary73, 1)
    && closeTo(advancedNote.rect.left, boundary73 - advancedNote.rect.width / 2, 1)
    && advancedNote.duration === 2
    && closeTo(advancedNote.rect.height, 2 * pxPerBeat, 1.5)
    && advancedNote.background === initialNoteBackground,
    `flash=${correctPress?.press.rect.left.toFixed(1)}/${correctPress?.press.rect.width.toFixed(1)}/${correctPress?.press.rect.height.toFixed(1)} grad=${correctPress?.press.backgroundImage} held=${correctHeldPress !== null} clear=${correctFlashClear} pos=${advanced?.position} current=${advanced?.currentMidi} hitNote=${hitNoteDomCount}/${hitNote?.hit}/${hitNote?.className} hitTop=${hitNote?.rect.top.toFixed(1)} note=${advancedNote?.rect.left.toFixed(1)}/${advancedNote?.rect.width.toFixed(1)} center=${advancedNote?.rect.centerX.toFixed(1)} boundary=${boundary73} blackLanes=${advancedBlackLanes.length} white=${whiteWidthAdvanced.toFixed(1)} height=${advancedNote?.rect.height.toFixed(1)}/expected=${(2 * pxPerBeat).toFixed(1)}`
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
  const resumedState = await waitFor(async () => {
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
    && closeTo(pausedStill.visualBeat, pausedBeat, 0.002)
    && resumedState !== null
    && resumedState.visualBeat >= pausedBeat - 0.05
    && stopped !== null
    && stopped.state === 'idle'
    && stopped.position === 0
    && stopped.currentMidi === '72'
    && stopped.total === 7
    && stopped.textWithoutLabels === ''
    && stopped.cLabels.length === 1
    && stopped.cLabels[0].text === 'C5',
    `paused=${paused?.phase}/${paused?.visualBeat} still=${pausedStill?.visualBeat} stopped=${stopped?.state}/${stopped?.position}/${stopped?.currentMidi}`
  )

  // ---- Real MIDI path: velocity-0/note-off, repeated notes, chord, low key, press flash ----
  await click('[data-test="transport-toggle"]')
  await waitFor(async () => {
    const state = await waterfallState()
    return state?.phase === 'listening' && state.position === 0 ? state : null
  }, 10_000, 'waterfall restart for midi sequence')
  const seqStart = await waterfallState()
  await evaluate('window.__sendMidi(72, 0)')
  await sleep(150)
  const afterVelocityZero = await waterfallState()
  await evaluate('window.__sendMidiOff(72)')
  await sleep(150)
  const afterNoteOff = await waterfallState()
  const ignoredControls = seqStart !== null && afterVelocityZero !== null && afterNoteOff !== null
    && afterVelocityZero.position === 0
    && afterNoteOff.position === 0
    && afterVelocityZero.pressSequence === seqStart.pressSequence
    && afterNoteOff.pressSequence === seqStart.pressSequence

  const waitJudgmentReady = (position, label) => waitFor(async () => {
    const state = await waterfallState()
    return state?.position === position && state.judgmentReady === 'true' ? state : null
  }, 12_000, label)

  const midiStep = async (midi, expectedPosition, expectedCurrent) => {
    await waitJudgmentReady(expectedPosition - 1, `judgment ready before ${midi}`)
    await evaluate(`window.__sendMidi(${midi})`)
    const state = await waitFor(async () => {
      const current = await waterfallState()
      return current?.position === expectedPosition && current.currentMidi === expectedCurrent ? current : null
    }, 5_000, `midi step ${midi}->${expectedPosition}`)
    await evaluate(`window.__sendMidiOff(${midi})`)
    await sleep(45)
    return state
  }

  await waitFor(async () => {
    const state = await waterfallState()
    return state?.position === 0 && state.judgmentReady === 'true' && state.frozen === 'false' ? state : null
  }, 12_000, 'judgment zone entry for wrong press', 15)
  await evaluate('window.__sendMidi(74)')
  const wrongZonePress = await waitFor(async () => {
    const state = await waterfallState()
    const press = state?.presses.find(entry => entry.midi === 74) ?? null
    return press && state ? { press, state } : null
  }, 1_500, 'wrong press inside judgment zone feedback', 15)
  const wrongZoneState = wrongZonePress?.state ?? null
  check(
    '判定区内按错音只显示红色反馈而不冻结瀑布流，时间线继续滚动到当前音符触底等待',
    wrongZonePress !== null
    && wrongZonePress.press.correct === false
    && gradientUsesColor(wrongZonePress.press.backgroundImage, [220, 38, 38])
    && wrongZoneState !== null
    && wrongZoneState.position === 0
    && wrongZoneState.currentMidi === '72'
    && wrongZoneState.frozen === 'false'
    && wrongZoneState.freezeReason === ''
    && wrongZoneState.visualBeat < 0
    && wrongZoneState.notes.some(note => note.targetIndex === 0 && note.hit === false && note.className.includes('bg-amber-')),
    `press=${wrongZonePress?.press.correct}/${wrongZonePress?.press.backgroundImage} state=${wrongZoneState?.frozen}/${wrongZoneState?.freezeReason} beat=${wrongZoneState?.visualBeat} pos=${wrongZoneState?.position}`
  )
  await evaluate('window.__sendMidiOff(74)')
  await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="waterfall-press"]\')'),
    1_500,
    'wrong-zone feedback clears on note-off',
    25
  )
  const wrongZoneWaiting = await waitFor(async () => {
    const state = await waterfallState()
    return state?.frozen === 'true' && state.freezeReason === 'waiting' && state.position === 0 ? state : null
  }, 5_000, 'timeline reaches bottom miss-wait after wrong zone press')
  check(
    '判定区按错后时间线继续前进到当前目标触底等待（未跳过目标/未卡在半空）',
    wrongZoneWaiting !== null
    && wrongZoneWaiting.visualBeat >= -0.002
    && wrongZoneWaiting.currentMidi === '72'
    && wrongZoneWaiting.frozen === 'true'
    && wrongZoneWaiting.freezeReason === 'waiting',
    `beat=${wrongZoneWaiting?.visualBeat} pos=${wrongZoneWaiting?.position} current=${wrongZoneWaiting?.currentMidi} state=${wrongZoneWaiting?.state}/${wrongZoneWaiting?.freezeReason}`
  )

  await midiStep(72, 1, '73')
  await waitJudgmentReady(1, 'judgment ready for black key 73')
  await evaluate('window.__sendMidi(73)')
  const blackPress = await waitFor(async () => {
    const state = await waterfallState()
    const press = state?.presses.find(entry => entry.midi === 73) ?? null
    return press && state ? { press, stage: state.stageRect } : null
  }, 1_500, 'black-key press feedback', 20)
  await waitFor(async () => {
    const state = await waterfallState()
    return state?.position === 2 && state.currentMidi === '74' ? state : null
  }, 5_000, 'midi black key advance')
  await evaluate('window.__sendMidiOff(73)')
  const blackPressClear = await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="waterfall-press"]\')'),
    1_500,
    'black press feedback clears on note-off',
    25
  )
  await midiStep(74, 3, '76')
  await midiStep(76, 4, '72')
  await waitJudgmentReady(4, 'judgment ready for repeated C5')
  const beforeRepeat = await waterfallState()
  await evaluate('window.__sendMidi(72)')
  const repeatPress = await waitFor(async () => {
    const state = await waterfallState()
    const press = state?.presses.find(entry => entry.midi === 72) ?? null
    return press && state ? { press, stage: state.stageRect } : null
  }, 1_500, 'repeated-note press feedback', 20)
  const afterRepeat = await waitFor(async () => {
    const state = await waterfallState()
    return state?.position === 5 && state.currentMidi === '72' ? state : null
  }, 5_000, 'repeated same pitch advances')
  await evaluate('window.__sendMidiOff(72)')
  const repeatClear = await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="waterfall-press"]\')'),
    1_500,
    'repeat feedback clears on note-off',
    25
  )
  await midiStep(72, 6, '72,76')
  await waitJudgmentReady(6, 'judgment ready for low wrong key')
  await evaluate('window.__sendMidi(48)')
  const lowWrong = await waitFor(async () => {
    const state = await waterfallState()
    return state?.pressedMidis === '48' && state.freezeReason !== 'wrong' && state.position === 6 ? state : null
  }, 5_000, 'low midi key wrong press without wrong freeze')
  const lowWrongPressCount = await evaluate('document.querySelectorAll(\'[data-test="waterfall-press"]\').length')
  await evaluate('window.__sendMidiOff(48)')
  const lowWrongWaiting = await waitFor(async () => {
    const state = await waterfallState()
    return state?.frozen === 'true' && state.freezeReason === 'waiting' && state.position === 6 ? state : null
  }, 5_000, 'low wrong press timeline reaches bottom wait')
  await evaluate('window.__sendMidi(72)')
  const completed = await waitFor(async () => {
    const state = await waterfallState()
    return state?.phase === 'idle' && state.position === 0 && state.currentMidi === '72' ? state : null
  }, 8_000, 'waterfall completes after final chord')
  check(
    '真实 MIDI 路径支持力度 0/note-off 忽略、同音重复推进、和弦目标、低音错键不冻结时间线且按键底部渐变高亮',
    ignoredControls
    && blackPress !== null
    && blackPress.press.black === true
    && blackPress.press.correct === true
    && gradientUsesColor(blackPress.press.backgroundImage, [22, 163, 74])
    && closeTo(blackPress.press.rect.centerX, boundary73, 1)
    && closeTo(blackPress.press.rect.width, whiteWidth * 0.62, 1.5)
    && closeTo(blackPress.press.rect.bottom, blackPress.stage?.bottom ?? Number.NaN, 1.5)
    && closeTo(blackPress.press.rect.height, 48, 1)
    && blackPressClear === true
    && repeatPress !== null
    && beforeRepeat !== null
    && afterRepeat !== null
    && afterRepeat.pressSequence > beforeRepeat.pressSequence
    && repeatClear === true
    && lowWrong !== null
    && lowWrong.position === 6
    && lowWrong.currentMidi === '72,76'
    && lowWrong.pressedMidis === '48'
    && lowWrongPressCount === 0
    && lowWrongWaiting !== null
    && lowWrongWaiting.position === 6
    && lowWrongWaiting.currentMidi === '72,76'
    && lowWrongWaiting.freezeReason === 'waiting'
    && completed !== null
    && completed.total === 7
    && completed.textWithoutLabels === '',
    `ignored=${ignoredControls} blackFlash=${blackPress?.press.rect.centerX.toFixed(1)}/${blackPress?.press.rect.width.toFixed(1)}/${blackPress?.press.rect.height.toFixed(1)}/${blackPress?.press.rect.bottom} grad=${blackPress?.press.backgroundImage} clear=${blackPressClear} repeatSeq=${beforeRepeat?.pressSequence}->${afterRepeat?.pressSequence} repeatClear=${repeatClear} low=${lowWrong?.position}/${lowWrong?.currentMidi}/${lowWrong?.pressedMidis}/${lowWrongPressCount} lowWait=${lowWrongWaiting?.freezeReason}/${lowWrongWaiting?.position} completed=${completed?.state}/${completed?.position}/${completed?.currentMidi}/${completed?.total}`
  )

  await dispatchWaterfallKey('+')
  await dispatchWaterfallKey('+')
  await dispatchWaterfallKey('ArrowRight')
  await dispatchWaterfallKey('ArrowRight')
  await sleep(150)
  const savedView = await waterfallState()
  await clickMenuItem('退出瀑布流模式')
  await waitFor(() => evaluate('!document.querySelector(\'[data-test="waterfall"]\')'), 5_000, 'waterfall hidden by menu')
  await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="score-surface"] [id^="nf-"]\'))'),
    10_000,
    'score restored by menu'
  )
  await clickMenuItem('瀑布流模式')
  await waitFor(() => evaluate('Boolean(document.querySelector(\'[data-test="waterfall"]\'))'), 5_000, 'waterfall re-enter for persistence')
  await sleep(220)
  const reenteredView = await waterfallState()
  const storedRaw = await evaluate(`sessionStorage.getItem('noteflow:waterfall:view:' + ${JSON.stringify(scoreId)})`)
  const storedView = storedRaw ? JSON.parse(storedRaw) : null
  await open(scorePath)
  await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="score-surface"] [id^="nf-"]\'))'),
    60_000,
    'score render after reload'
  )
  await clickMenuItem('瀑布流模式')
  await waitFor(() => evaluate('Boolean(document.querySelector(\'[data-test="waterfall"]\'))'), 5_000, 'waterfall re-enter after reload')
  await sleep(220)
  const reloadedView = await waterfallState()
  check(
    '瀑布流缩放平移按曲谱保存在会话存储中，退出重进与刷新页面后保持对齐',
    savedView !== null
    && savedView.zoom === 1.5
    && savedView.pan === 64
    && reenteredView !== null
    && reenteredView.zoom === 1.5
    && reenteredView.pan === 64
    && storedView !== null
    && storedView.zoom === 1.5
    && storedView.panX === 64
    && reloadedView !== null
    && reloadedView.zoom === 1.5
    && reloadedView.pan === 64,
    `saved=${savedView?.zoom}/${savedView?.pan} reentered=${reenteredView?.zoom}/${reenteredView?.pan} stored=${storedRaw} reloaded=${reloadedView?.zoom}/${reloadedView?.pan}`
  )
  await click('[data-test="view-switch"]')
  const waterfallDialogOptions = await waitFor(async () => {
    const options = await evaluate(`(() => {
      const active = document.querySelector('[data-test="view-option-waterfall"]')
      const staff = document.querySelector('[data-test="view-option-staff"]')
      const jianpu = document.querySelector('[data-test="view-option-jianpu"]')
      return active && staff && jianpu
        ? { activeMark: active.querySelectorAll('.iconify').length >= 2, activeClass: active.className, staff: true, jianpu: true }
        : null
    })()`)
    return options
  }, 5_000, 'view dialog from waterfall')
  await click('[data-test="view-option-staff"]')
  await waitFor(() => evaluate('!document.querySelector(\'[data-test="waterfall"]\')'), 5_000, 'waterfall hidden by left view switch')
  const staffRevealed = await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="score-surface"] [id^="nf-"]\'))'),
    10_000,
    'staff view after leaving waterfall via left switch'
  )
  check(
    '瀑布流全屏下左上谱子切换仍可打开并切回乐谱视图，退出瀑布流',
    waterfallDialogOptions !== null
    && waterfallDialogOptions.activeMark === true
    && waterfallDialogOptions.activeClass.includes('border-amber-500')
    && waterfallDialogOptions.staff === true
    && waterfallDialogOptions.jianpu === true
    && staffRevealed === true,
    `dialog=${JSON.stringify(waterfallDialogOptions)} staffRevealed=${staffRevealed}`
  )
  await clickMenuItem('瀑布流模式')
  await waitFor(() => evaluate('Boolean(document.querySelector(\'[data-test="waterfall"]\'))'), 5_000, 'waterfall re-enter before escape')
  const escapeResult = await evaluate(`(() => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  })()`)
  await waitFor(() => evaluate('!document.querySelector(\'[data-test="waterfall"]\')'), 5_000, 'waterfall hidden by escape')
  await clickMenuItem('瀑布流模式')
  await waitFor(() => evaluate('Boolean(document.querySelector(\'[data-test="waterfall"]\'))'), 5_000, 'waterfall re-enter for tab')
  await click('[data-test="mode-score"]')
  await waitFor(() => evaluate('!document.querySelector(\'[data-test="waterfall"]\')'), 5_000, 'waterfall hidden by tab')
  const scoreModeVisible = await evaluate('document.querySelector(\'[data-test="mode-score"]\')?.getAttribute("aria-selected") === "true"')
  check(
    '全屏下可通过既有菜单、Esc 与顶部模式 tab 退出瀑布流',
    escapeResult === true
    && scoreModeVisible === true
    && await evaluate('Boolean(document.querySelector(\'[data-test="score-surface"] [id^="nf-"]\'))'),
    `escapePrevented=${escapeResult} scoreTab=${scoreModeVisible}`
  )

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
