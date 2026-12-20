/**
 * M6 验收：用真实浏览器和“假麦克风”走一遍 MusicXML 导入 → 练习。
 *
 *   node scripts/check-practice.mjs [--url http://127.0.0.1:3000]
 *
 * 先启动开发服务器（pnpm dev）。脚本生成一份四拍双手的 MusicXML（右手 C5 D5 E5 F5，
 * 左手 C4 D4 E4 F4）和对应的 WAV，让 Edge 通过 `--use-file-for-fake-audio-capture`
 * 把 WAV 当作麦克风输入；应用走的是真实的 getUserMedia → AudioContext → Pitchy
 * → 跟踪器链路，不是页面里的测试钩子。开始练习时先确认输入方式对话框出现并选择麦克风。
 *
 * WAV 开头先反复只演奏右手 C5：验证没有同时按下两只手时游标停在第一个音；随后才是
 * 双手交替的八个音。验证：练习状态条出现、左右手各有一个目标箭头、单手中途不推进、
 * 两手都演奏才推进、可以暂停与恢复、点击音符可以定位、结束练习后释放面板与箭头。
 * 截图和报告写到 reference/artifacts/m6/。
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
const outDir = path.resolve(flag('--out', path.join(root, 'reference/artifacts/m6')))
/** 默认用系统 Edge；Windows 上的安装路径不在 PATH 里，按常见位置找一次。 */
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
const PORT = Number(process.env.CDP_PORT ?? 9336)
// 临时目录用系统默认：Linux 上是 /tmp，Windows 上不会因为 /tmp 不存在而 ENOENT。
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noteflow-m6-'))
const fixturePath = path.join(workDir, 'practice.musicxml')
const singlePath = path.join(workDir, 'single.musicxml')
const wavPath = path.join(workDir, 'practice.wav')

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
    .map(([step, octave]) => note(step, octave, 1))
    .join('\n')
  const left = [['C', 4], ['D', 4], ['E', 4], ['F', 4]]
    .map(([step, octave]) => note(step, octave, 2))
    .join('\n')
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <work><work-title>练习测试</work-title></work>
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

  // 单谱表：只有一只手，用来验证声部筛选不出现。
  const single = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <work><work-title>单谱表测试</work-title></work>
  <part-list>
    <score-part id="P1"><part-name>Violin</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>1</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
      </attributes>
${right}
    </measure>
  </part>
</score-partwise>
`
  fs.writeFileSync(singlePath, single)
}

/**
 * 生成 48kHz/16bit 单声道 WAV。开头 6 秒只反复演奏右手 C5（每音 0.3 秒、间隔 0.45 秒），
 * 用来验证单手不推进；随后静音 1.2 秒，进入双手循环：按拍先右手、再左手（C5/C4、
 * D5/D4、E5/E4、F5/F4），每音 0.3 秒、间隔 0.08 秒，结尾 1 秒静音，循环三遍。
 */
function writeWav() {
  const sampleRate = 48_000
  const mids = [72, 60, 74, 62, 76, 64, 77, 65]
  const tone = 0.3
  const gap = 0.08
  const rootMidi = 72
  const rootCount = 8
  const rootCycle = 0.75
  const leadIn = rootCount * rootCycle
  const lead = 1.2
  const tail = 1
  const cycle = lead + mids.length * (tone + gap) + tail
  const totalSamples = Math.ceil((leadIn + cycle * 3) * sampleRate)
  const data = Buffer.alloc(totalSamples * 2)
  const fade = 0.012

  const sample = (midi, position) => {
    const frequency = 440 * 2 ** ((midi - 69) / 12)
    const envelope = Math.min(1, position / fade, (tone - position) / fade)
    return 0.35 * Math.sin(2 * Math.PI * frequency * position) * envelope
  }

  for (let index = 0; index < totalSamples; index += 1) {
    const time = index / sampleRate
    let amplitude = 0
    if (time < leadIn) {
      // 只有右手：反复演奏第一个目标里的 C5，跟踪器应停留在 partial。
      const position = time % rootCycle
      if (position < tone) amplitude = sample(rootMidi, position)
    } else {
      const cycleTime = (time - leadIn) % cycle
      if (cycleTime >= lead) {
        const local = cycleTime - lead
        const noteIndex = Math.floor(local / (tone + gap))
        if (noteIndex < mids.length) {
          const position = local - noteIndex * (tone + gap)
          if (position < tone) amplitude = sample(mids[noteIndex], position)
        }
      }
    }
    data.writeInt16LE(Math.round(amplitude * 32767), index * 2)
  }

  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  fs.writeFileSync(wavPath, Buffer.concat([header, data]))
}

writeFixture()
writeWav()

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
    await sleep(250)
  }
  throw new Error(`timeout: ${label}${lastError ? `（${lastError.message}）` : ''}`)
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'noteflow-m6-edge-'))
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
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${wavPath}`,
    'about:blank'
  ],
  { stdio: 'ignore' }
)
// 临时 profile 与假音频都有几百 MB：退出时一并清理。
// 浏览器刚被 SIGKILL 时目录里可能还在写入，删除要带重试且不能把退出钩子拖崩。
function removeDir(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // 剩下一点临时文件交给系统回收，不影响验收结果。
  }
}
process.on('exit', () => {
  browser.kill('SIGKILL')
  removeDir(profile)
  removeDir(workDir)
})

await waitFor(async () => {
  const response = await fetch(`http://127.0.0.1:${PORT}/json/version`)
  return (await response.json()).webSocketDebuggerUrl
}, 30_000, 'devtools endpoint')

const targets = await waitFor(async () => {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  const found = list.filter(entry => entry.type === 'page' && entry.webSocketDebuggerUrl)
  return found.length > 0 ? found : null
}, 30_000, 'page target')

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
// 浏览器崩溃时连接会直接断开：让挂起的命令立刻失败，而不是停在 unsettled await。
socket.addEventListener('close', () => {
  for (const { reject } of pending.values()) reject(new Error('浏览器连接已断开'))
  pending.clear()
})

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = (nextId += 1)
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })

const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
  return result.result.value
}

const text = selector =>
  evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? ''`)

const count = selector =>
  evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`)

async function click(selector) {
  const clicked = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)})
    if (!element) return false
    element.scrollIntoView({ block: 'center' })
    if (element instanceof HTMLElement) element.click()
    else element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return true
  })()`)
  if (!clicked) throw new Error(`元素不存在：${selector}`)
}

async function attachFiles(selector, files) {
  const { root: documentRoot } = await send('DOM.getDocument', { depth: -1 })
  const { nodeId } = await send('DOM.querySelector', { nodeId: documentRoot.nodeId, selector })
  if (!nodeId) throw new Error(`file input 不存在：${selector}`)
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

await send('Runtime.enable')
await send('DOM.enable')
await send('Page.enable')
await send('Browser.grantPermissions', { origin: base, permissions: ['audioCapture'] })
await send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 844, deviceScaleFactor: 1, mobile: true
})
await send('Emulation.setEmulatedMedia', {
  features: [{ name: 'prefers-color-scheme', value: 'light' }]
})
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style')
    style.textContent = 'nuxt-devtools, #nuxt-devtools-container { display: none !important; }'
    document.head.append(style)
  }, { once: true })`
})
// 安装提示会盖在页面顶部，验收不需要它。
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `try { localStorage.setItem('noteflow:install:off', '1') } catch {}`
})
// Fake Web MIDI keyboard for deterministic wrong/correct note tests.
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
  console.log(`base ${base}`)
  console.log(`musicxml ${fixturePath}`)
  console.log(`audio ${wavPath}`)

  await open('/import/musicxml')
  await attachFiles('input[type=file]', [fixturePath])
  const preview = await waitFor(async () => {
    const value = await text('[data-test="musicxml-preview"]')
    return value.includes('小节') ? value : ''
  }, 60_000, 'musicxml preview')
  check('MusicXML 解析预览', preview.length > 0, preview.replace(/\s+/g, ' ').slice(0, 80))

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
    'navigate to score'
  )
  const scoreId = scorePath.split('/').pop()
  const notes = await waitFor(
    () => evaluate('document.querySelectorAll(\'[data-test="score-surface"] [id^="nf-"]\').length'),
    180_000,
    'verovio render'
  )
  check('导入乐谱渲染出八个音', notes === 8, `${notes} 个音符`)

  await click('[data-test="mode-practice"]')
  await click('[data-test="transport-toggle"]')
  const dialog = await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="input-dialog"]\'))'),
    10_000,
    'input dialog'
  )
  await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="input-microphone"]\'))'),
    10_000,
    'microphone option'
  )
  const inputOptions = await evaluate(`({
    microphone: Boolean(document.querySelector('[data-test="input-microphone"]')),
    midi: Boolean(document.querySelector('[data-test="input-midi"]'))
  })`)
  check(
    '开始练习前先选择输入方式',
    dialog === true && inputOptions.microphone === true && inputOptions.midi === true,
    `对话框 ${dialog} / 麦克风 ${inputOptions.microphone} / MIDI ${inputOptions.midi}`
  )
  const inputDialogText = await text('[data-test="input-dialog"]')
  check(
    '输入方式对话框不再显示底部说明',
    inputDialogText.includes('设备麦克风')
    && inputDialogText.includes('MIDI 键盘')
    && !inputDialogText.includes('选定后')
    && !inputDialogText.includes('不会重复询问'),
    inputDialogText.replace(/\s+/g, ' ').slice(0, 80)
  )
  await click('[data-test="input-microphone"]')
  const savedInputPreference = await evaluate('localStorage.getItem(\'noteflow:pref:input-mode\')')
  check('练习输入方式保存到本机偏好', savedInputPreference === 'microphone', String(savedInputPreference))
  const practiceStartedAt = Date.now()
  const panel = await waitFor(async () => {
    const error = await text('[data-test="practice-error"]')
    if (error.length > 0) throw new Error(error)
    const progress = await text('[data-test="practice-progress"]')
    return progress.includes('/ 4') ? progress : ''
  }, 20_000, 'practice panel')
  check('打开练习面板', panel.includes('练习 · 第 1 / 4 音'), panel)

  const listening = await waitFor(async () => {
    const error = await text('[data-test="practice-error"]')
    if (error.length > 0) throw new Error(error)
    const status = await text('[data-test="practice-status"]')
    return status.length > 0 && status !== '正在准备输入' ? status : ''
  }, 20_000, 'microphone listening')
  check('麦克风进入监听状态', listening.length > 0, listening)

  const arrows = await waitFor(async () => {
    const colors = await evaluate(`(() => [...document.querySelectorAll('[data-test="practice-arrow"]')]
      .map(element => element.getAttribute('fill') ?? getComputedStyle(element).backgroundColor))()`)
    return colors.length === 2 ? colors : null
  }, 20_000, 'hand arrows')
  check('左右手各有一个目标箭头', arrows.length === 2 && new Set(arrows).size === 2, arrows.join(' / '))
  const handIcons = await evaluate(`(() => {
    const left = document.querySelector('[data-test="hand-left"]')
    const right = document.querySelector('[data-test="hand-right"]')
    if (!left || !right) return null
    return {
      leftColor: getComputedStyle(left).color,
      leftTint: getComputedStyle(left).backgroundColor,
      rightColor: getComputedStyle(right).color,
      rightTint: getComputedStyle(right).backgroundColor,
      leftMirrored: left.querySelector('.iconify')?.getAttribute('class')?.includes('-scale-x-100') ?? false
    }
  })()`)
  check(
    '左右手图标用各自主题色',
    handIcons !== null
    && handIcons.leftColor === 'rgb(185, 28, 28)'
    && handIcons.rightColor === 'rgb(29, 78, 216)'
    && handIcons.leftTint === 'rgb(254, 226, 226)'
    && handIcons.rightTint === 'rgb(219, 234, 254)',
    handIcons === null ? '手形图标不存在' : `${handIcons.leftColor} / ${handIcons.rightColor}`
  )
  check('左手图标镜像显示', handIcons?.leftMirrored === true)
  const filled = await count('.nf-playing')
  check('练习目标不再用填充色高亮', filled === 0, `${filled} 个填充高亮`)
  await screenshot('practice-listening.png')

  // 前 6 秒假音频只演奏右手：状态应保持“正在聆听”，游标停在第一个音不推进。
  let waiting = ''
  let stayedOnFirst = true
  while (stayedOnFirst) {
    const status = await text('[data-test="practice-status"]')
    const progress = await text('[data-test="practice-progress"]')
    waiting = `${progress} · ${status}`
    if (!progress.includes('第 1 / 4') || !status.startsWith('正在聆听')) stayedOnFirst = false
    if (Date.now() - practiceStartedAt >= 3500) break
    await sleep(200)
  }
  check('只演奏右手时停在第一个音', stayedOnFirst && waiting.includes('第 1 / 4'), waiting)

  // 等进度到第二个目标就立刻暂停，避免四个目标在暂停前全部完成并回到初始状态。
  const advanced = await waitFor(async () => {
    const value = await text('[data-test="practice-progress"]')
    const match = value.match(/第 (\d+) \/ 4/)
    return match && Number(match[1]) >= 2 ? value : ''
  }, 30_000, 'pitch tracking advanced')
  check('音高推进练习游标', advanced.length > 0, advanced)
  await screenshot('practice-advanced.png')

  await click('[data-test="transport-toggle"]')
  const paused = await waitFor(async () => {
    const status = await text('[data-test="practice-status"]')
    return status.includes('已暂停') ? status : ''
  }, 10_000, 'practice paused')
  check('可以暂停练习', paused.length > 0, paused)
  await sleep(600)
  const stillPaused = await text('[data-test="practice-status"]')
  check('暂停期间不再推进', stillPaused.includes('已暂停'), stillPaused)
  const pausedDialogs = await evaluate(`({
    input: Boolean(document.querySelector('[data-test="input-dialog"]')),
    sound: Boolean(document.querySelector('[data-test="sound-dialog"]'))
  })`)
  await screenshot('practice-paused.png')

  await click('[data-test="transport-toggle"]')
  const resumed = await waitFor(async () => {
    const status = await text('[data-test="practice-status"]')
    return status.length > 0 && !status.includes('已暂停') && status !== '正在准备输入' ? status : ''
  }, 10_000, 'practice resumed')
  const resumedDialogs = await evaluate(`({
    input: Boolean(document.querySelector('[data-test="input-dialog"]')),
    sound: Boolean(document.querySelector('[data-test="sound-dialog"]'))
  })`)
  check(
    '可以恢复练习',
    resumed.length > 0 && !pausedDialogs.input && !pausedDialogs.sound && !resumedDialogs.input && !resumedDialogs.sound,
    `${resumed} / 暂停对话框 ${pausedDialogs.input || pausedDialogs.sound} / 恢复对话框 ${resumedDialogs.input || resumedDialogs.sound}`
  )

  // 四个目标全部完成后回到初始未开始状态，面板与箭头消失。
  const completed = await waitFor(async () => {
    const panel = await evaluate('Boolean(document.querySelector(\'[data-test="practice-panel"]\'))')
    const arrows = await count('[data-test="practice-arrow"]')
    return !panel && arrows === 0 ? true : null
  }, 30_000, 'practice completed')
  const completionState = await evaluate(`(() => {
    const toggle = document.querySelector('[data-test="transport-toggle"]')
    const stop = document.querySelector('[data-test="transport-stop"]')
    return {
      toggleLabel: toggle?.getAttribute('aria-label') ?? '',
      toggleDisabled: toggle?.disabled === true,
      stopLabel: stop?.getAttribute('aria-label') ?? '',
      stopDisabled: stop?.disabled === true,
      hasRestartText: document.body.innerText.includes('重来')
    }
  })()`)
  check(
    '练习完成后回到初始状态',
    completed === true
    && completionState.toggleLabel === '开始'
    && completionState.toggleDisabled === false
    && completionState.stopLabel === '停止'
    && completionState.stopDisabled === true,
    `toggle=${completionState.toggleLabel}${completionState.toggleDisabled ? '(禁用)' : ''} / stop=${completionState.stopLabel}${completionState.stopDisabled ? '(禁用)' : ''}`
  )
  check(
    '练习完成后不显示重来',
    completionState.hasRestartText === false && completionState.stopLabel !== '重来',
    `重来=${completionState.hasRestartText}`
  )
  const practiceToast = await waitFor(
    () => evaluate('document.body.innerText.includes(\'练习完成\')'),
    5_000,
    'practice completion toast'
  )
  check('练习完成显示提示', practiceToast === true)

  // 重新开始后立刻点第三个音：已保存麦克风偏好，直接开始且不再弹输入方式对话框。
  await click('[data-test="transport-toggle"]')
  const reopenedPanel = await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="practice-panel"]\'))'),
    20_000,
    'practice reopened'
  )
  const restartDialogs = await evaluate(`({
    input: Boolean(document.querySelector('[data-test="input-dialog"]')),
    sound: Boolean(document.querySelector('[data-test="sound-dialog"]'))
  })`)
  check(
    '再次开始练习直接使用已保存输入方式',
    reopenedPanel === true && !restartDialogs.input && !restartDialogs.sound,
    `输入框 ${restartDialogs.input} / 音源框 ${restartDialogs.sound}`
  )
  await waitFor(async () => {
    const status = await text('[data-test="practice-status"]')
    return status.length > 0 && status !== '正在准备输入' ? status : ''
  }, 20_000, 'microphone reopened')

  await evaluate(`document.getElementById('nf-2')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`)
  const sought = await waitFor(async () => {
    const value = await text('[data-test="practice-progress"]')
    return value.includes('第 3 / 4') ? value : ''
  }, 10_000, 'seek to third note')
  const current = await text('[data-test="practice-current"]')
  check(
    '点击音符重新定位练习位置',
    sought.length > 0 && current === 'E4 · E5',
    `${sought} · ${current}`
  )
  await screenshot('practice-seek.png')

  await click('[data-test="transport-stop"]')
  const panelGone = await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="practice-panel"]\') && document.querySelectorAll(\'[data-test="practice-arrow"]\').length === 0'),
    10_000,
    'panel closed again'
  )
  check('可以再次结束练习', panelGone === true)

  // ---- 播放完成：四个目标的短谱在默认 BPM 下很快结束并回到初始状态 ----
  await click('[data-test="mode-playback"]')
  await waitFor(
    () => evaluate('document.querySelector(\'[data-test="mode-playback"]\')?.getAttribute(\'aria-selected\') === \'true\''),
    5_000,
    'playback mode'
  )
  await click('[data-test="transport-toggle"]')
  const soundDialog = await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="sound-dialog"]\'))'),
    10_000,
    'playback sound dialog'
  )
  const soundOptions = await evaluate(`({
    piano: Boolean(document.querySelector('[data-test="sound-piano"]')),
    violin: Boolean(document.querySelector('[data-test="sound-violin"]')),
    cancel: Boolean(document.querySelector('[data-test="sound-cancel"]')),
    input: Boolean(document.querySelector('[data-test="input-dialog"]'))
  })`)
  check(
    '首次播放先选择播放音色',
    soundDialog === true
    && soundOptions.piano === true
    && soundOptions.violin === true
    && soundOptions.cancel === true
    && soundOptions.input === false,
    `钢琴=${soundOptions.piano} / 小提琴=${soundOptions.violin} / 取消=${soundOptions.cancel}`
  )
  await click('[data-test="sound-piano"]')
  const savedSoundPreference = await evaluate('localStorage.getItem(\'noteflow:pref:sound-source\')')
  check('播放音色保存到本机偏好', savedSoundPreference === 'piano', String(savedSoundPreference))
  const playbackRunning = await waitFor(async () => {
    const phase = await evaluate('document.querySelector(\'[data-test="playback-panel"]\')?.getAttribute(\'data-phase\') ?? \'\'')
    const progress = await text('[data-test="playback-progress"]')
    return phase === 'playing' && progress.includes('第 1 / 4') ? { phase, progress } : null
  }, 10_000, 'playback started')
  check(
    '播放模式开始播放',
    playbackRunning.phase === 'playing' && playbackRunning.progress.includes('第 1 / 4'),
    `${playbackRunning.phase} · ${playbackRunning.progress}`
  )
  const playbackCompleted = await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="playback-panel"]\')'),
    30_000,
    'playback completed'
  )
  const playbackIdle = await evaluate(`(() => {
    const toggle = document.querySelector('[data-test="transport-toggle"]')
    const stop = document.querySelector('[data-test="transport-stop"]')
    return {
      toggleLabel: toggle?.getAttribute('aria-label') ?? '',
      toggleDisabled: toggle?.disabled === true,
      stopLabel: stop?.getAttribute('aria-label') ?? '',
      stopDisabled: stop?.disabled === true,
      hasRestartText: document.body.innerText.includes('重来')
    }
  })()`)
  check(
    '播放完成后回到初始状态',
    playbackCompleted === true
    && playbackIdle.toggleLabel === '开始'
    && playbackIdle.toggleDisabled === false
    && playbackIdle.stopLabel === '停止'
    && playbackIdle.stopDisabled === true,
    `toggle=${playbackIdle.toggleLabel}${playbackIdle.toggleDisabled ? '(禁用)' : ''} / stop=${playbackIdle.stopLabel}${playbackIdle.stopDisabled ? '(禁用)' : ''}`
  )
  check(
    '播放完成后不显示重来',
    playbackIdle.hasRestartText === false && playbackIdle.stopLabel !== '重来',
    `重来=${playbackIdle.hasRestartText}`
  )
  const playbackToast = await waitFor(
    () => evaluate('document.body.innerText.includes(\'播放完成\')'),
    5_000,
    'playback completion toast'
  )
  check('播放完成显示提示', playbackToast === true)
  await click('[data-test="transport-toggle"]')
  const replayStart = await waitFor(async () => {
    // Saved sound preference skips the sound dialog on later playback starts.
    const phase = await evaluate('document.querySelector(\'[data-test="playback-panel"]\')?.getAttribute(\'data-phase\') ?? \'\'')
    const progress = await text('[data-test="playback-progress"]')
    return phase === 'playing' && progress.includes('第 1 / 4') ? { phase, progress } : null
  }, 10_000, 'playback replay start')
  const replayDialogs = await evaluate(`({
    sound: Boolean(document.querySelector('[data-test="sound-dialog"]')),
    input: Boolean(document.querySelector('[data-test="input-dialog"]'))
  })`)
  check(
    '播放完成后可以重新开始',
    replayStart.phase === 'playing'
    && replayStart.progress.includes('第 1 / 4')
    && !replayDialogs.sound
    && !replayDialogs.input,
    `${replayStart.phase} · ${replayStart.progress} / 音源框 ${replayDialogs.sound}`
  )
  await click('[data-test="transport-stop"]')
  await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="playback-panel"]\')'),
    10_000,
    'playback stopped'
  )

  // ---- Practice hint: idle, wrong/red, correct hide, staff/jianpu, placement ----
  await evaluate('localStorage.removeItem(\'noteflow:pref:input-mode\')')
  await open(scorePath)
  await waitFor(
    () => evaluate('document.querySelectorAll(\'[data-test="score-surface"] [id^="nf-"]\').length === 8'),
    180_000,
    'hint score render'
  )
  await click('[data-test="mode-practice"]')
  await click('[data-test="transport-toggle"]')
  await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="input-midi"]\'))'),
    10_000,
    'hint input dialog'
  )
  // Record a 50ms timeline from before MIDI listening starts so we can verify
  // the 2s idle trigger and continuous visibility across the 4s stale flip.
  await evaluate(`(() => {
    window.__hintTimeline = []
    const started = performance.now()
    if (window.__hintTimelineTimer) clearInterval(window.__hintTimelineTimer)
    window.__hintTimelineTimer = setInterval(() => {
      const hint = document.querySelector('[data-test="practice-hint"]')
      const panel = document.querySelector('[data-test="practice-panel"]')
      const staff = hint?.querySelector('[data-test="practice-hint-staff"]')
      window.__hintTimeline.push({
        t: performance.now() - started,
        phase: panel?.getAttribute('data-phase') ?? null,
        visible: Boolean(hint),
        reason: hint?.getAttribute('data-reason') ?? null,
        state: staff?.getAttribute('data-state') ?? null,
        svg: Boolean(staff?.querySelector('svg'))
      })
    }, 50)
  })()`)
  await click('[data-test="input-midi"]')
  await waitFor(async () => {
    const status = await text('[data-test="practice-status"]')
    return status.length > 0 && status !== '正在准备输入' ? status : ''
  }, 20_000, 'hint practice listening')
  await sleep(5_600)
  const hintTimelineSamples = await evaluate(`(() => {
    if (window.__hintTimelineTimer) {
      clearInterval(window.__hintTimelineTimer)
      window.__hintTimelineTimer = null
    }
    return window.__hintTimeline ?? []
  })()`)
  const listeningIndex = hintTimelineSamples.findIndex(sample => sample.phase === 'listening')
  const listeningAt = listeningIndex >= 0 ? hintTimelineSamples[listeningIndex].t : null
  const timelineAfterListening = listeningAt === null
    ? []
    : hintTimelineSamples.filter(sample => sample.t >= listeningAt)
  const firstHintSample = timelineAfterListening.find(sample => sample.visible && sample.reason === 'idle') ?? null
  const appearOffset = firstHintSample !== null && listeningAt !== null
    ? firstHintSample.t - listeningAt
    : null
  const beforeWindow = listeningAt === null
    ? []
    : timelineAfterListening.filter(sample => sample.t - listeningAt < 1700)
  const afterAppear = firstHintSample === null
    ? []
    : timelineAfterListening.filter(sample => sample.t >= firstHintSample.t)
  const afterAppearThrough5s = appearOffset === null
    ? []
    : timelineAfterListening.filter(sample => sample.t - listeningAt >= appearOffset
      && sample.t - listeningAt <= 5000)
  const lastTimelineSample = timelineAfterListening.length > 0
    ? timelineAfterListening[timelineAfterListening.length - 1]
    : null
  const lastOffset = lastTimelineSample !== null && listeningAt !== null
    ? lastTimelineSample.t - listeningAt
    : 0
  const readySamples = afterAppear.filter(sample => sample.svg === true)
  check(
    '无输入 2 秒提示只出现一次并持续可见到 5 秒',
    listeningIndex >= 0
    && beforeWindow.length >= 20
    && beforeWindow.every(sample => sample.visible === false)
    && appearOffset !== null
    && appearOffset >= 1800
    && appearOffset <= 3000
    && lastOffset >= 5000
    && afterAppear.length >= 40
    && afterAppearThrough5s.length >= 40
    && afterAppearThrough5s.every(sample => sample.visible === true && sample.reason === 'idle')
    && afterAppear.every(sample => sample.visible === true && sample.reason === 'idle')
    && afterAppear.some(sample => sample.t - listeningAt >= 4000)
    && readySamples.length > 0
    && lastTimelineSample !== null
    && lastTimelineSample.visible === true
    && lastTimelineSample.reason === 'idle'
    && lastTimelineSample.svg === true
    && lastTimelineSample.state === 'ready',
    `出现=${appearOffset === null ? '无' : Math.round(appearOffset)}ms / 2s前样本=${beforeWindow.length} / 出现后样本=${afterAppear.length} / 5s内样本=${afterAppearThrough5s.length} / SVG就绪=${readySamples.length} / 最后=${Math.round(lastOffset)}ms`
  )

  const hintPlacement = async anchorIndices => evaluate(`(() => {
    const hint = document.querySelector('[data-test="practice-hint"]')
    if (!hint) return null
    const scope = document.querySelector('[data-page-index="0"]')
      ?? document.querySelector('[data-test="score-surface"]')
      ?? document
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    let found = false
    for (const index of ${JSON.stringify(anchorIndices)}) {
      const anchor = scope.querySelector('[data-note-anchor="' + index + '"]')
      if (!anchor) continue
      const rowId = anchor.getAttribute('data-note-row')
      const ancestor = anchor.closest('[data-scroll-row]')
      let markers = []
      if (ancestor && (!rowId || ancestor.getAttribute('data-scroll-row') === rowId)) markers = [ancestor]
      else if (rowId) {
        const markerScope = anchor.closest('[data-page-index]') ?? anchor.closest('[data-test="score-surface"]') ?? document
        markers = [...markerScope.querySelectorAll('[data-scroll-row="' + CSS.escape(rowId) + '"]')]
      }
      if (markers.length === 0) markers = [anchor]
      for (const marker of markers) {
        const rect = marker.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) continue
        found = true
        left = Math.min(left, rect.left)
        top = Math.min(top, rect.top)
        right = Math.max(right, rect.right)
        bottom = Math.max(bottom, rect.bottom)
      }
    }
    const hintRect = hint.getBoundingClientRect()
    const header = document.querySelector('header[data-app-titlebar]')?.getBoundingClientRect()
    const panel = document.querySelector('[data-test="practice-panel"]')?.getBoundingClientRect()
    const row = found ? { left, top, right, bottom } : null
    const intersects = row !== null
      && hintRect.left < row.right && hintRect.right > row.left
      && hintRect.top < row.bottom && hintRect.bottom > row.top
    return {
      intersects,
      row,
      hint: { left: hintRect.left, top: hintRect.top, right: hintRect.right, bottom: hintRect.bottom },
      headerBottom: header?.bottom ?? 48,
      panelTop: panel?.top ?? window.innerHeight,
      insideSafe: hintRect.top >= (header?.bottom ?? 48)
        && hintRect.bottom <= (panel?.top ?? window.innerHeight)
        && hintRect.left >= 0
        && hintRect.right <= window.innerWidth
    }
  })()`)

  const idleHint = await waitFor(async () => {
    const state = await evaluate(`(() => {
      const hint = document.querySelector('[data-test="practice-hint"]')
      if (!hint || hint.getAttribute('data-reason') !== 'idle') return null
      const svg = hint.querySelector('[data-test="practice-hint-staff"] svg')
      const svgTargets = [...hint.querySelectorAll('[data-test="practice-hint-staff"] svg [data-test="practice-hint-target"]')]
      if (!svg || svgTargets.length === 0) return null
      const hintRect = hint.getBoundingClientRect()
      const column = hint.querySelector('[data-test="practice-hint-cg-column"]')
      const columnRect = column?.getBoundingClientRect()
      const staff = svg.querySelector('g.staff')
      const staffRows = staff
        ? [...staff.children]
          .filter(el => el.tagName.toLowerCase() === 'path')
          .map(path => {
            const ctm = path.getScreenCTM()
            if (!ctm || typeof path.getPointAtLength !== 'function') return null
            const start = path.getPointAtLength(0).matrixTransform(ctm)
            const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(ctm)
            return {
              y: Math.round(((start.y + end.y) / 2) * 100) / 100,
              startX: Math.round(start.x * 100) / 100,
              endX: Math.round(end.x * 100) / 100
            }
          })
          .filter(Boolean)
          .sort((a, b) => a.y - b.y)
        : []
      const staffLines = staffRows.map(row => row.y)
      const topLine = staffLines[0]
      const bottomLine = staffLines[staffLines.length - 1]
      const lineSpacing = staffLines.length >= 5 ? (bottomLine - topLine) / (staffLines.length - 1) : 0
      const expectedY = {
        G5: topLine - lineSpacing * 0.5,
        C5: topLine + lineSpacing * 1.5,
        G4: topLine + lineSpacing * 3,
        C4: topLine + lineSpacing * 5
      }
      const markers = [...hint.querySelectorAll('[data-test="practice-hint-c"], [data-test="practice-hint-g"]')]
        .map(el => {
          const rect = el.getBoundingClientRect()
          const connector = el.querySelector('[data-test="practice-hint-connector"]')
          let connectorY = null
          let connectorStartX = null
          let connectorEndX = null
          if (connector && typeof connector.getPointAtLength === 'function') {
            const ctm = connector.getScreenCTM()
            if (ctm) {
              const start = connector.getPointAtLength(0).matrixTransform(ctm)
              const end = connector.getPointAtLength(connector.getTotalLength()).matrixTransform(ctm)
              connectorY = Math.round(((start.y + end.y) / 2) * 100) / 100
              connectorStartX = Math.round(start.x * 100) / 100
              connectorEndX = Math.round(end.x * 100) / 100
            }
          }
          return {
            test: el.getAttribute('data-test') ?? '',
            label: el.getAttribute('data-label') ?? '',
            midi: Number(el.getAttribute('data-midi')),
            staffY: Number(el.getAttribute('data-staff-y')),
            normalizedY: Number(el.getAttribute('data-normalized-y')),
            staffPosition: el.getAttribute('data-staff-position') ?? '',
            inSvg: el.namespaceURI === 'http://www.w3.org/2000/svg',
            inStaff: el.closest('g.staff') !== null,
            left: Math.round(rect.left),
            top: Math.round(rect.top),
            centerY: Math.round(((rect.top + rect.bottom) / 2) * 100) / 100,
            connectorTag: connector?.tagName.toLowerCase() ?? null,
            connectorStroke: connector ? getComputedStyle(connector).stroke : null,
            connectorY,
            connectorStartX,
            connectorEndX
          }
        })
      return {
        reason: hint.getAttribute('data-reason'),
        view: hint.getAttribute('data-view'),
        staff: Boolean(hint.querySelector('[data-test="practice-hint-staff"]')),
        fallback: Boolean(hint.querySelector('[data-test="practice-hint-staff-fallback"]')),
        svg: true,
        system: Boolean(svg.querySelector('g.system')),
        clef: Boolean(svg.querySelector('[class*="clef"]')),
        ledger: Boolean(svg.querySelector('[class*="ledgerLines"]')),
        handDrawnEllipses: svg.querySelectorAll('ellipse').length,
        strayLabel: Boolean(svg.querySelector('g.label')),
        targetFills: svgTargets.map(el => getComputedStyle(el).fill),
        c: hint.querySelectorAll('[data-test="practice-hint-c"]').length,
        g: hint.querySelectorAll('[data-test="practice-hint-g"]').length,
        targets: [...hint.querySelectorAll('[data-test="practice-hint-target"]')]
          .map(el => Number(el.getAttribute('data-midi'))).sort((a, b) => a - b),
        wrongs: hint.querySelectorAll('[data-test="practice-hint-wrong"]').length,
        width: Math.round(hintRect.width),
        height: Math.round(hintRect.height),
        svgWidth: Math.round(svg.getBoundingClientRect().width),
        svgHeight: Math.round(svg.getBoundingClientRect().height),
        columnWidth: columnRect ? Math.round(columnRect.width) : null,
        staffLineCount: staffLines.length,
        staffStartX: staffRows.length > 0 ? staffRows[0].startX : null,
        lineSpacing: Math.round(lineSpacing * 100) / 100,
        expectedY,
        markers
      }
    })()`)
    return state
  }, 8_000, 'idle practice hint')
  check(
    '练习空闲 2 秒显示 Verovio 五线谱提示与 C/G 标记',
    idleHint.reason === 'idle'
    && idleHint.view === 'staff'
    && idleHint.staff === true
    && idleHint.fallback === false
    && idleHint.svg === true
    && idleHint.system === true
    && idleHint.clef === true
    && idleHint.ledger === true
    && idleHint.handDrawnEllipses === 0
    && idleHint.strayLabel === false
    && idleHint.targetFills.length === 2
    && idleHint.targetFills.every(color => color === 'rgb(180, 83, 9)' || color === '#b45309')
    && idleHint.c === 2
    && idleHint.g === 2
    && idleHint.targets.join(',') === '60,72'
    && idleHint.wrongs === 0
    && idleHint.width >= 330
    && idleHint.height >= 120
    && idleHint.svgWidth >= 300
    && idleHint.svgWidth <= 380
    && idleHint.svgHeight >= 110
    && idleHint.columnWidth !== null
    && idleHint.columnWidth <= 48
    && idleHint.staffLineCount === 5
    && idleHint.markers.length === 4
    && idleHint.markers.map(entry => entry.label).join(',') === 'G5,C5,G4,C4'
    && new Set(idleHint.markers.map(entry => entry.left)).size <= 1
    && idleHint.markers.every((entry, index) => index === 0 || entry.top > idleHint.markers[index - 1].top),
    `${idleHint.reason}/${idleHint.view} ${idleHint.width}x${idleHint.height} svg=${idleHint.svgWidth}x${idleHint.svgHeight} clef=${idleHint.clef} ledger=${idleHint.ledger} fills=${idleHint.targetFills.join(',')} 列宽=${idleHint.columnWidth}`
  )
  check(
    '五线谱 C/G 标记对齐真实谱线/间/加线并由连接线指向谱表',
    idleHint.markers.length === 4
    && idleHint.markers.every(marker => marker.inSvg === true && marker.inStaff === false)
    && idleHint.markers.map(marker => marker.staffPosition).join(',') === 'space-above,space-3,line-2,ledger-below'
    && idleHint.markers.every((marker, index) => Math.abs(marker.centerY - idleHint.expectedY[marker.label]) <= 2.5
      && marker.connectorTag === 'line'
      && marker.connectorY !== null
      && Math.abs(marker.connectorY - idleHint.expectedY[marker.label]) <= 1.5
      && marker.connectorEndX !== null
      && Math.abs(marker.connectorEndX - idleHint.staffStartX) <= 2
      && marker.connectorStroke !== null
      && marker.connectorStroke !== 'rgb(0, 0, 0)'
      && (index === 0 || marker.normalizedY > idleHint.markers[index - 1].normalizedY)
      && (index === 0 || marker.staffY > idleHint.markers[index - 1].staffY)),
    idleHint.markers.length === 0
      ? '没有标记'
      : idleHint.markers.map(marker => `${marker.label}@y${marker.centerY}/期望${Math.round(idleHint.expectedY[marker.label] ?? 0)} 连接线${marker.connectorTag}:${marker.connectorY}→x${marker.connectorEndX} 谱线起点${idleHint.staffStartX} 间隔${idleHint.lineSpacing}`).join(' | ')
  )
  const idlePlacement = await hintPlacement([0, 4])
  check(
    '练习提示不遮挡当前行且避开顶栏与底部面板',
    idlePlacement !== null
    && idlePlacement.intersects === false
    && idlePlacement.insideSafe === true,
    idlePlacement === null
      ? '没有提示'
      : `提示 top=${Math.round(idlePlacement.hint.top)}–${Math.round(idlePlacement.hint.bottom)} / 行 ${idlePlacement.row === null ? '无' : `${Math.round(idlePlacement.row.top)}–${Math.round(idlePlacement.row.bottom)}`} / 顶栏底 ${Math.round(idlePlacement.headerBottom)} / 面板顶 ${Math.round(idlePlacement.panelTop)}`
  )
  await screenshot('practice-hint-staff-idle.png')

  await evaluate('window.__sendMidi(62)')
  const wrongHint = await waitFor(async () => {
    const state = await evaluate(`(() => {
      const hint = document.querySelector('[data-test="practice-hint"]')
      if (!hint || hint.getAttribute('data-reason') !== 'wrong') return null
      const svg = hint.querySelector('[data-test="practice-hint-staff"] svg')
      const svgWrongs = svg ? [...svg.querySelectorAll('[data-test="practice-hint-wrong"]')] : []
      if (!svg || svgWrongs.length === 0) return null
      const wrongs = svgWrongs.map(el => ({
        midi: Number(el.getAttribute('data-midi')),
        label: el.getAttribute('data-label') ?? '',
        color: getComputedStyle(el).color,
        fill: getComputedStyle(el).fill
      }))
      const targets = [...hint.querySelectorAll('[data-test="practice-hint-target"]')]
        .map(el => Number(el.getAttribute('data-midi'))).sort((a, b) => a - b)
      return {
        reason: hint.getAttribute('data-reason'),
        view: hint.getAttribute('data-view'),
        svg: true,
        wrongs,
        targets
      }
    })()`)
    return state
  }, 8_000, 'wrong practice hint')
  check(
    '错误按键立即显示 Verovio 目标与红色误按音符',
    wrongHint.reason === 'wrong'
    && wrongHint.view === 'staff'
    && wrongHint.svg === true
    && wrongHint.targets.join(',') === '60,72'
    && wrongHint.wrongs.length === 1
    && wrongHint.wrongs[0].midi === 62
    && wrongHint.wrongs[0].label === 'D4'
    && (wrongHint.wrongs[0].fill === 'rgb(220, 38, 38)' || wrongHint.wrongs[0].color === 'rgb(220, 38, 38)'),
    `targets=${wrongHint.targets.join(',')} wrong=${wrongHint.wrongs.map(entry => `${entry.label}:${entry.fill}/${entry.color}`).join(',')}`
  )
  const wrongSvgBefore = await evaluate(
    'document.querySelector(\'[data-test="practice-hint-staff"] svg\')?.outerHTML ?? \'\''
  )
  await evaluate('window.__sendMidi(62)')
  await sleep(350)
  const wrongSvgAfter = await evaluate(
    'document.querySelector(\'[data-test="practice-hint-staff"] svg\')?.outerHTML ?? \'\''
  )
  check(
    '重复误按帧复用缓存 SVG 不重新排版',
    wrongSvgBefore.length > 0 && wrongSvgBefore === wrongSvgAfter,
    `${wrongSvgBefore.length} → ${wrongSvgAfter.length}`
  )
  const wrongPlacement = await hintPlacement([0, 4])
  check(
    '错误提示同样不遮挡当前行',
    wrongPlacement !== null && wrongPlacement.intersects === false && wrongPlacement.insideSafe === true,
    wrongPlacement === null ? '没有提示' : `top=${Math.round(wrongPlacement.hint.top)}`
  )
  await screenshot('practice-hint-staff-wrong.png')

  await evaluate('window.__sendMidi(72)')
  await evaluate('window.__sendMidi(60)')
  const hintHidden = await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="practice-hint"]\')'),
    3_000,
    'hint hides on correct hit'
  )
  const advancedHint = await text('[data-test="practice-progress"]')
  check(
    '按对目标音后提示自动消失',
    hintHidden === true && advancedHint.includes('第 2 / 4'),
    `${advancedHint}`
  )

  // Switch to jianpu while still listening, then press a wrong note.
  await click('[data-test="view-switch"]')
  await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="view-option-jianpu"]\'))'),
    10_000,
    'hint jianpu option'
  )
  await click('[data-test="view-option-jianpu"]')
  await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="jianpu-score"] [data-note-anchor="1"]\'))'),
    20_000,
    'hint jianpu render'
  )
  await evaluate('window.__sendMidi(61)')
  const jianpuHint = await waitFor(async () => {
    const state = await evaluate(`(() => {
      const hint = document.querySelector('[data-test="practice-hint"]')
      if (!hint || hint.getAttribute('data-reason') !== 'wrong' || hint.getAttribute('data-view') !== 'jianpu') return null
      const cells = hint.querySelectorAll('[data-test="practice-hint-jianpu"] > [data-degree]')
      const c = [...hint.querySelectorAll('[data-test="practice-hint-c"]')].map(el => Number(el.getAttribute('data-degree')))
      const g = [...hint.querySelectorAll('[data-test="practice-hint-g"]')].map(el => Number(el.getAttribute('data-degree')))
      const targets = [...hint.querySelectorAll('[data-test="practice-hint-target"]')]
        .map(el => Number(el.getAttribute('data-midi'))).sort((a, b) => a - b)
      const wrongs = [...hint.querySelectorAll('[data-test="practice-hint-wrong"]')].map(el => ({
        midi: Number(el.getAttribute('data-midi')),
        color: getComputedStyle(el).color
      }))
      const digit = hint.querySelector('[data-test="practice-hint-jianpu"] [data-test="practice-hint-degree"]')
      const hintRect = hint.getBoundingClientRect()
      const markers = [...hint.querySelectorAll('[data-test="practice-hint-c"], [data-test="practice-hint-g"]')]
        .map(el => {
          const rect = el.getBoundingClientRect()
          const cell = el.closest('[data-test="practice-hint-cell"]')
          const cellRect = cell?.getBoundingClientRect()
          const degreeEl = cell?.querySelector('[data-test="practice-hint-degree"]')
          const degreeRect = degreeEl?.getBoundingClientRect()
          const overlapWidth = cellRect
            ? Math.max(0, Math.min(rect.right, cellRect.right) - Math.max(rect.left, cellRect.left))
            : 0
          const overlapHeight = cellRect
            ? Math.max(0, Math.min(rect.bottom, cellRect.bottom) - Math.max(rect.top, cellRect.top))
            : 0
          return {
            test: el.getAttribute('data-test') ?? '',
            text: (el.textContent ?? '').replace(/\\s+/g, ' ').trim(),
            label: el.getAttribute('data-label') ?? '',
            degree: Number(el.getAttribute('data-degree')),
            cellDegree: cell ? Number(cell.getAttribute('data-degree')) : null,
            sameCell: cell !== null && Number(cell.getAttribute('data-degree')) === Number(el.getAttribute('data-degree')),
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
            centerX: Math.round(((rect.left + rect.right) / 2) * 100) / 100,
            cellLeft: cellRect ? Math.round(cellRect.left) : null,
            cellRight: cellRect ? Math.round(cellRect.right) : null,
            cellTop: cellRect ? Math.round(cellRect.top) : null,
            cellBottom: cellRect ? Math.round(cellRect.bottom) : null,
            cellCenterX: cellRect ? Math.round(((cellRect.left + cellRect.right) / 2) * 100) / 100 : null,
            degreeCenterX: degreeRect ? Math.round(((degreeRect.left + degreeRect.right) / 2) * 100) / 100 : null,
            overlapWidth: Math.round(overlapWidth * 100) / 100,
            overlapHeight: Math.round(overlapHeight * 100) / 100
          }
        })
      return {
        cells: cells.length,
        c,
        g,
        targets,
        wrongs,
        digitSize: digit ? Number.parseFloat(getComputedStyle(digit).fontSize) : null,
        width: Math.round(hintRect.width),
        height: Math.round(hintRect.height),
        overflow: hintRect.left < 0 || hintRect.right > window.innerWidth,
        detachedColumn: Boolean(hint.querySelector('[data-test="practice-hint-cg-column"]')),
        markers
      }
    })()`)
    return state
  }, 5_000, 'jianpu wrong hint')
  check(
    '简谱提示放大数字且 C/G 标记直接贴在对应音级格上',
    jianpuHint.cells === 7
    && jianpuHint.c.join(',') === '1'
    && jianpuHint.g.join(',') === '5'
    && jianpuHint.targets.join(',') === '62,74'
    && jianpuHint.wrongs.length === 1
    && jianpuHint.wrongs[0].midi === 61
    && jianpuHint.wrongs[0].color === 'rgb(220, 38, 38)'
    && jianpuHint.digitSize !== null
    && jianpuHint.digitSize >= 20
    && jianpuHint.width >= 290
    && jianpuHint.width <= 340
    && jianpuHint.overflow === false
    && jianpuHint.detachedColumn === false
    && jianpuHint.markers.length === 2
    && jianpuHint.markers[0].test === 'practice-hint-c'
    && jianpuHint.markers[0].text === 'C'
    && jianpuHint.markers[0].degree === 1
    && jianpuHint.markers[0].sameCell === true
    && jianpuHint.markers[0].cellDegree === 1
    && jianpuHint.markers[0].cellCenterX !== null
    && Math.abs(jianpuHint.markers[0].centerX - jianpuHint.markers[0].cellCenterX) <= 1
    && jianpuHint.markers[1].test === 'practice-hint-g'
    && jianpuHint.markers[1].text === 'G'
    && jianpuHint.markers[1].degree === 5
    && jianpuHint.markers[1].sameCell === true
    && jianpuHint.markers[1].cellDegree === 5
    && jianpuHint.markers[1].cellCenterX !== null
    && Math.abs(jianpuHint.markers[1].centerX - jianpuHint.markers[1].cellCenterX) <= 1
    && jianpuHint.markers.every(marker => marker.cellLeft !== null
      && marker.cellRight !== null
      && marker.left >= marker.cellLeft
      && marker.right <= marker.cellRight
      && marker.overlapWidth > 0
      && marker.overlapHeight >= 4),
    `cells=${jianpuHint.cells} digit=${jianpuHint.digitSize}px ${jianpuHint.width}x${jianpuHint.height} detached=${jianpuHint.detachedColumn} markers=${jianpuHint.markers.map(entry => `${entry.test}:${entry.text}@deg${entry.degree}/cell${entry.cellDegree} x${entry.left}-${entry.right} cell${entry.cellLeft}-${entry.cellRight} overlap=${entry.overlapWidth}x${entry.overlapHeight}`).join(' | ')}`
  )
  const jianpuPlacement = await hintPlacement([1, 5])
  check(
    '简谱提示不遮挡当前行',
    jianpuPlacement !== null && jianpuPlacement.intersects === false && jianpuPlacement.insideSafe === true,
    jianpuPlacement === null ? '没有提示' : `top=${Math.round(jianpuPlacement.hint.top)}`
  )
  await screenshot('practice-hint-jianpu-wrong.png')

  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 900, deviceScaleFactor: 1, mobile: false
  })
  await sleep(500)
  const desktopHintPlacement = await hintPlacement([1, 5])
  check(
    '桌面宽度下提示仍不遮挡当前行',
    desktopHintPlacement !== null
    && desktopHintPlacement.intersects === false
    && desktopHintPlacement.insideSafe === true,
    desktopHintPlacement === null ? '没有提示' : `top=${Math.round(desktopHintPlacement.hint.top)}`
  )
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 1, mobile: true
  })
  await sleep(400)

  // Pause hides the hint; resume does not restore it.
  await click('[data-test="transport-toggle"]')
  await waitFor(async () => (await text('[data-test="practice-status"]')).includes('已暂停'), 10_000, 'hint paused')
  const pausedHintHidden = await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="practice-hint"]\')'),
    3_000,
    'hint hidden while paused'
  )
  await click('[data-test="transport-toggle"]')
  await waitFor(async () => {
    const status = await text('[data-test="practice-status"]')
    return status.length > 0 && status !== '已暂停' && status !== '正在准备输入' ? status : ''
  }, 10_000, 'hint resumed')
  await sleep(300)
  const resumedHintHidden = await evaluate('!document.querySelector(\'[data-test="practice-hint"]\')')
  check(
    '暂停与恢复后提示隐藏',
    pausedHintHidden === true && resumedHintHidden === true,
    `暂停隐藏=${pausedHintHidden} / 恢复隐藏=${resumedHintHidden}`
  )
  await evaluate('window.__sendMidi(61)')
  await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="practice-hint"][data-reason="wrong"]\'))'),
    5_000,
    'hint visible again'
  )
  await click('[data-test="transport-stop"]')
  await waitFor(
    () => evaluate('!document.querySelector(\'[data-test="practice-panel"]\')'),
    10_000,
    'hint practice stopped'
  )
  const stoppedHintHidden = await evaluate('!document.querySelector(\'[data-test="practice-hint"]\')')
  check('停止练习后提示隐藏', stoppedHintHidden === true)

  // ---- 单谱表：没有双手就不显示声部筛选 ----
  await open('/import/musicxml')
  await attachFiles('input[type=file]', [singlePath])
  await waitFor(async () => {
    const value = await text('[data-test="musicxml-preview"]')
    return value.includes('小节') ? value : ''
  }, 60_000, 'single staff preview')
  await click('[data-test="import-musicxml"]')
  await waitFor(
    () => evaluate('Boolean(document.querySelector(\'[data-test="import-musicxml-confirm"]\'))'),
    10_000,
    'single staff dialog'
  )
  await click('[data-test="import-musicxml-confirm"]')
  await waitFor(
    () => evaluate('location.pathname').then(value => (value.startsWith('/scores/') ? value : '')),
    120_000,
    'single staff score'
  )
  await waitFor(async () => (await text('[data-test="page-title"]')).length > 0, 60_000, 'single staff title')
  await waitFor(
    () => evaluate('document.querySelectorAll(\'[data-test="score-surface"] [id^="nf-"]\').length'),
    180_000,
    'single staff render'
  )
  const handControls = await evaluate(`({
    left: Boolean(document.querySelector('[data-test="hand-left"]')),
    right: Boolean(document.querySelector('[data-test="hand-right"]'))
  })`)
  check(
    '单谱表不显示声部筛选',
    handControls.left === false && handControls.right === false,
    `左手 ${handControls.left} / 右手 ${handControls.right}`
  )

  report = {
    ok: true,
    base,
    fixture: path.relative(root, fixturePath),
    audio: path.relative(root, wavPath),
    scoreId,
    notes,
    panel,
    listening,
    advanced,
    paused,
    resumed,
    arrows,
    sought,
    current,
    elapsedMs: Date.now() - started,
    checks,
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
    console.error(body.slice(0, 2000))
    await screenshot('failure.png')
  } catch {
    // 页面已不可访问时只保留错误信息
  }
}

report.checks = checks
report.ok = report.ok === true && checks.every(entry => entry.ok)
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'practice.run.json'), `${JSON.stringify(report, null, 2)}\n`)
console.log(`checks ${checks.filter(entry => entry.ok).length}/${checks.length}`)
console.log(`report ${path.relative(root, path.join(outDir, 'practice.run.json'))}`)

socket.close()
browser.kill('SIGKILL')
process.exit(report.ok ? 0 : 1)
