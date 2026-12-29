/**
 * Web MIDI 输入：把 MIDI 键盘的按键排成音高帧，练习/评分循环就能和麦克风共用同一套跟踪逻辑。
 *
 * 模块导入时不访问 `navigator`，SSR 阶段可以安全加载；设备权限只在 `openMidiSession()`
 * 里申请。这里只用得到的 Web MIDI 结构类型，不依赖 lib.dom 各版本对 MIDI 类型的差异。
 */

import { frequencyForMidi, type PitchFrame } from './practice'

/** 输入来源：麦克风音高检测，或外接 MIDI 键盘。 */
export type InputMode = 'microphone' | 'midi'

/** 解析后的单音按键事件。 */
export interface MidiNoteEvent {
  type: 'on' | 'off'
  /** MIDI 音高编号，60 = C4。 */
  midi: number
  velocity: number
}

/**
 * 解析一条 MIDI 消息，只关心单音按下/松开：
 * - 0x90–0x9F 且力度 > 0 是按下；
 * - 0x80–0x8F，或 0x90–0x9F 但力度为 0（部分键盘用这种方式表示松开）是松开；
 * - 控制器、弯音、时钟、SysEx 等都返回 null。
 */
export function parseMidiMessage(data: ArrayLike<number>): MidiNoteEvent | null {
  if (data.length < 3) return null
  const status = data[0] & 0xf0
  const midi = data[1]
  const velocity = data[2]
  if (status === 0x90 && velocity > 0) return { type: 'on', midi, velocity }
  if (status === 0x80 || status === 0x90) return { type: 'off', midi, velocity }
  return null
}

/** 把 MIDI 输入抛出的异常翻译成能指导操作的一句话。 */
export function describeMidiError(exception: unknown): string {
  const name = exception instanceof Error ? exception.name : ''
  if (name === 'NotSupportedError') return '这个浏览器不支持 MIDI 输入，请换用支持 Web MIDI 的浏览器。'
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '没有 MIDI 权限。请在浏览器里允许使用 MIDI 设备，再试一次。'
  }
  if (name === 'NotFoundError') return '没有找到 MIDI 设备，检查一下键盘是否接好。'
  return '打不开 MIDI 输入，请检查设备后重试。'
}

/** 只用得到的 Web MIDI 结构类型。 */
interface MidiInputLike {
  id: string
  name: string | null
  manufacturer: string | null
  onmidimessage: ((event: { data: ArrayLike<number> | null }) => void) | null
}

interface MidiAccessLike {
  inputs: {
    readonly size: number
    forEach(callback: (input: MidiInputLike) => void): void
  }
  onstatechange: (() => void) | null
}

interface MidiNavigatorLike {
  requestMIDIAccess(options?: { sysex?: boolean }): Promise<MidiAccessLike>
}

/** 带指定 name 的 Error，`describeMidiError` 按 name 选择提示。 */
function midiError(name: string, message: string): Error {
  const error = new Error(message)
  error.name = name
  return error
}

/** 取支持 Web MIDI 的 navigator；不支持时返回 null。 */
function midiNavigator(): MidiNavigatorLike | null {
  if (typeof navigator === 'undefined') return null
  const candidate = navigator as unknown as Partial<MidiNavigatorLike>
  if (typeof candidate.requestMIDIAccess !== 'function') return null
  return candidate as MidiNavigatorLike
}

export interface MidiSession {
  /** 第一台输入设备的名字（设备名或厂商名）；拿不到时为 null。 */
  deviceName: string | null
  /** 取一帧：还有未消费的按键时给稳定音高帧，否则给静音帧。 */
  frame(at: number): PitchFrame
  /** 丢掉还没消费的按键（暂停/继续时调用，暂停期间的按键不算数）。 */
  reset(): void
  /** 摘下所有监听并释放设备引用；可以重复调用。 */
  close(): void
}

/** 排队上限：没人取帧时只保留最近这些按键，避免长时间暂停后越积越多。 */
const MAX_QUEUE = 32

/** 每帧给的稳定音高：跟踪器要求连续两帧同音才算一次起音，所以一个按键排两帧。 */
const FRAMES_PER_NOTE = 2
/** 每个按键后补一帧静音，让跟踪器重新布防，同音重复和快速连按也能再次触发。 */
const RELEASE_FRAMES = 1
/** 稳定帧的音量与清晰度：满分清晰度，音量高于跟踪器的起音门槛。 */
const NOTE_RMS = 0.05

interface QueuedMidiFrame {
  midi: number | null
  keyOnset: boolean
}

/** 打开 MIDI 输入并监听所有输入设备；没有浏览器支持或没有设备时抛出对应 name 的 Error。 */
export async function openMidiSession(): Promise<MidiSession> {
  const midi = midiNavigator()
  if (midi === null) throw midiError('NotSupportedError', '这个浏览器不支持 Web MIDI。')

  const access = await midi.requestMIDIAccess({ sysex: false })
  if (access.inputs.size === 0) {
    // 少数浏览器在权限刚通过或设备刚热插拔时先给空列表，等一次 statechange。
    await new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        access.onstatechange = null
        resolve()
      }
      const timer = setTimeout(done, 500)
      access.onstatechange = () => {
        if (access.inputs.size > 0) done()
      }
    })
  }
  if (access.inputs.size === 0) {
    throw midiError('NotFoundError', '没有找到 MIDI 输入设备。')
  }

  const queue: QueuedMidiFrame[] = []
  const held = new Set<number>()
  const inputs = new Map<string, MidiInputLike>()
  let closed = false

  const onMessage = (event: { data: ArrayLike<number> | null }): void => {
    if (closed || event.data === null) return
    const note = parseMidiMessage(event.data)
    if (note === null) return
    if (note.type === 'off') {
      held.delete(note.midi)
      return
    }
    held.add(note.midi)
    // 两帧稳定音高让跟踪器确认起音；随后补一帧静音重新布防，保证同音重复、
    // 快速连按和密集音序都能各自成为一次新起音。
    const frames: QueuedMidiFrame[] = []
    for (let frame = 0; frame < FRAMES_PER_NOTE; frame += 1) {
      frames.push({ midi: note.midi, keyOnset: frame === 0 })
    }
    for (let frame = 0; frame < RELEASE_FRAMES; frame += 1) {
      frames.push({ midi: null, keyOnset: false })
    }
    while (queue.length > MAX_QUEUE - frames.length) queue.shift()
    queue.push(...frames)
  }

  /** 只绑定还没绑过的设备，断线重连不会重复挂钩。 */
  const bind = (input: MidiInputLike): void => {
    if (inputs.has(input.id)) return
    inputs.set(input.id, input)
    input.onmidimessage = onMessage
  }

  const bindAll = (): void => {
    access.inputs.forEach(bind)
  }

  /** 第一台输入设备的名字：优先设备名，其次厂商名。 */
  const firstDeviceName = (): string | null => {
    for (const input of inputs.values()) {
      const name = input.name?.trim()
      if (name) return name
      const manufacturer = input.manufacturer?.trim()
      if (manufacturer) return manufacturer
    }
    return null
  }

  // 插入新设备时 access 会触发 statechange，把新接入的输入也绑上。
  bindAll()
  access.onstatechange = bindAll

  return {
    get deviceName(): string | null {
      return firstDeviceName()
    },
    frame(at: number): PitchFrame {
      const entry = closed ? undefined : queue.shift()
      const heldMidis = [...held].sort((left, right) => left - right)
      if (entry === undefined || entry.midi === null) {
        return { frequency: null, clarity: 0, rms: 0, at, heldMidis }
      }
      return {
        frequency: frequencyForMidi(entry.midi),
        clarity: 1,
        rms: NOTE_RMS,
        at,
        midi: entry.midi,
        keyOnset: entry.keyOnset,
        heldMidis
      }
    },
    reset(): void {
      queue.length = 0
      held.clear()
    },
    close(): void {
      if (closed) return
      closed = true
      queue.length = 0
      held.clear()
      access.onstatechange = null
      for (const input of inputs.values()) input.onmidimessage = null
      inputs.clear()
    }
  }
}
