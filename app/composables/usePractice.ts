/**
 * 麦克风 / MIDI 键盘 + 练习跟踪：把音高帧交给 `PracticeTracker`，并把状态交给界面。
 *
 * 只在浏览器里运行：AudioContext、媒体流、Web MIDI 和动态导入都发生在 `start()` 之后，
 * 所以 SSR 阶段可以安全地导入这个 composable。停止、完成、页面隐藏都会释放输入
 * （关掉麦克风或摘掉 MIDI 监听），避免后台一直采集。
 */

import {
  PracticeTracker,
  buildPracticeTargets,
  type PracticeTarget,
  type TrackerOutcome,
  type TrackerUpdate
} from '~/lib/audio/practice'
import {
  describeMidiError,
  openMidiSession,
  type InputMode,
  type MidiSession
} from '~/lib/audio/midi'
import { describeMicrophoneError } from '~/lib/audio/microphone'
import { filterTargetsByHand, type HandMode } from '~/lib/audio/score'
import type { MusicXmlNote } from '~/lib/musicxml/document'

export type PracticePhase = 'idle' | 'starting' | 'listening' | 'paused' | 'error'

export interface PracticeSnapshot {
  phase: PracticePhase
  /** 0 基：下一个要演奏的目标。 */
  position: number
  total: number
  current: PracticeTarget | null
  matched: number
  octaveMatches: number
  outcome: TrackerOutcome
  stale: boolean
  error: string | null
}

/** 每 40ms 取一帧；两帧稳定音高约 80ms 确认，快速乐句才跟得上。 */
const FRAME_MS = 40

export function usePractice(
  notes: () => MusicXmlNote[],
  options: { handMode?: () => HandMode, onComplete?: () => void } = {}
) {
  const phase = ref<PracticePhase>('idle')
  const error = ref<string | null>(null)
  const snapshot = shallowRef<PracticeSnapshot | null>(null)

  const active = computed(() => phase.value !== 'idle')
  const starting = computed(() => phase.value === 'starting')
  const paused = computed(() => phase.value === 'paused')

  let tracker: PracticeTracker | null = null
  let midi: MidiSession | null = null
  let stream: MediaStream | null = null
  let context: AudioContext | null = null
  let timer: number | null = null
  let tickFn: (() => void) | null = null
  let running = false
  let generation = 0
  let lastKey = ''

  function release(): void {
    running = false
    tickFn = null
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (midi !== null) {
      midi.close()
      midi = null
    }
    if (stream !== null) {
      for (const track of stream.getTracks()) track.stop()
      stream = null
    }
    const current = context
    context = null
    if (current !== null) void current.close().catch(() => {})
  }

  /** Completion releases input, clears state and returns to idle; the page shows feedback. */
  function complete(): void {
    generation += 1
    release()
    tracker = null
    phase.value = 'idle'
    error.value = null
    snapshot.value = null
    lastKey = ''
    options.onComplete?.()
  }

  /** 只在可见状态变化时更新响应式快照，避免每 40ms 触发一次渲染。 */
  function publish(update: TrackerUpdate): void {
    if (update.done) {
      complete()
      return
    }
    const key = [update.position, update.outcome, update.stale].join('|')
    if (key === lastKey) return
    lastKey = key
    phase.value = 'listening'
    snapshot.value = {
      phase: 'listening',
      position: update.position,
      total: update.total,
      current: update.current,
      matched: update.matched,
      octaveMatches: update.octaveMatches,
      outcome: update.outcome,
      stale: update.stale,
      error: null
    }
  }

  /** 打开输入（麦克风或 MIDI）并开始取帧；token 用来丢弃已经被停止或替换的会话。 */
  async function listen(token: number, input: InputMode): Promise<void> {
    if (input === 'midi') {
      const session = await openMidiSession()
      if (token !== generation) {
        session.close()
        return
      }
      midi = session
      running = true
      const tick = (): void => {
        if (!running || tracker === null || token !== generation) return
        const at = performance.now()
        const update = tracker.push(session.frame(at))
        publish(update)
        if (update.done) return
        // 扣掉处理本身的耗时，稳定地按 FRAME_MS 取帧，不让延迟越积越多。
        timer = window.setTimeout(tick, Math.max(0, FRAME_MS - (performance.now() - at)))
      }
      tickFn = tick
      tick()
      return
    }

    const media = navigator.mediaDevices
    if (media === undefined) {
      throw new Error('这个页面用不了麦克风。请安装成应用后打开，或换一个浏览器试试。')
    }

    const audioContext = new AudioContext({ latencyHint: 'interactive' })
    context = audioContext
    // 必须在用户点击的同一个任务里恢复，iOS 才会真正出声/采集。
    await audioContext.resume()
    if (token !== generation) {
      void audioContext.close().catch(() => {})
      return
    }

    const audio = await media.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      }
    })
    if (token !== generation) {
      for (const track of audio.getTracks()) track.stop()
      return
    }
    stream = audio

    const source = audioContext.createMediaStreamSource(audio)
    const analyser = audioContext.createAnalyser()
    analyser.fftSize = 2048
    analyser.smoothingTimeConstant = 0
    source.connect(analyser)

    const { PitchDetector } = await import('pitchy')
    const detector = PitchDetector.forFloat32Array(analyser.fftSize)
    // 峰值挑选和音量门槛都放宽：小提琴、手机麦克风的音量常常偏小，
    // 真正的判断交给跟踪器的清晰度和音量阈值。
    detector.clarityThreshold = 0.5
    detector.minVolumeDecibels = -60

    const frame = new Float32Array(analyser.fftSize)
    running = true
    const tick = (): void => {
      if (!running || tracker === null || token !== generation) return
      analyser.getFloatTimeDomainData(frame)
      const at = performance.now()
      let energy = 0
      for (let index = 0; index < frame.length; index += 1) {
        energy += frame[index] * frame[index]
      }
      const rms = Math.sqrt(energy / frame.length)
      const [frequency, clarity] = detector.findPitch(frame, audioContext.sampleRate)
      const update = tracker.push({
        frequency: frequency > 0 ? frequency : null,
        clarity,
        rms,
        at
      })
      publish(update)
      if (update.done) return
      // 扣掉分析本身的耗时，稳定地按 FRAME_MS 取帧，不让延迟越积越多。
      timer = window.setTimeout(tick, Math.max(0, FRAME_MS - (performance.now() - at)))
    }
    tickFn = tick
    tick()
  }

  async function start(input: InputMode = 'microphone'): Promise<void> {
    if (
      phase.value === 'starting'
      || phase.value === 'listening'
      || phase.value === 'paused'
    ) return
    const token = ++generation
    error.value = null
    const targets = filterTargetsByHand(buildPracticeTargets(notes()), options.handMode?.() ?? 'both')
    if (targets.length === 0) {
      phase.value = 'error'
      error.value = '这份曲谱没有可跟随的音符。'
      snapshot.value = {
        phase: 'error',
        position: 0,
        total: 0,
        current: null,
        matched: 0,
        octaveMatches: 0,
        outcome: 'idle',
        stale: false,
        error: error.value
      }
      lastKey = ''
      return
    }

    tracker = new PracticeTracker(targets)
    phase.value = 'starting'
    snapshot.value = {
      phase: 'starting',
      position: 0,
      total: targets.length,
      current: targets[0] ?? null,
      matched: 0,
      octaveMatches: 0,
      outcome: 'idle',
      stale: false,
      error: null
    }
    lastKey = ''

    try {
      await listen(token, input)
      if (token !== generation) return
    } catch (exception) {
      if (token !== generation) return
      release()
      tracker = null
      phase.value = 'error'
      error.value = input === 'midi' ? describeMidiError(exception) : describeMicrophoneError(exception)
      snapshot.value = {
        phase: 'error',
        position: 0,
        total: targets.length,
        current: targets[0] ?? null,
        matched: 0,
        octaveMatches: 0,
        outcome: 'idle',
        stale: false,
        error: error.value
      }
      lastKey = ''
    }
  }

  function stop(): void {
    generation += 1
    release()
    tracker = null
    phase.value = 'idle'
    error.value = null
    snapshot.value = null
    lastKey = ''
  }

  /** 暂停取帧但保留麦克风 / MIDI 设备，恢复时不用重新申请权限。 */
  function pause(): void {
    if (phase.value !== 'listening') return
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    running = false
    // 暂停期间的按键不算数；继续时再清一次，避免暂停前后的余音被拼成一次起音。
    midi?.reset()
    tracker?.rearm()
    phase.value = 'paused'
    lastKey = ''
    if (snapshot.value !== null) {
      snapshot.value = {
        ...snapshot.value,
        phase: 'paused',
        outcome: 'idle',
        stale: false
      }
    }
  }

  function resume(): void {
    if (phase.value !== 'paused') return
    if (tracker === null || tickFn === null) return
    if (context === null && midi === null) return
    tracker.rearm()
    midi?.reset()
    phase.value = 'listening'
    lastKey = ''
    if (snapshot.value !== null) {
      snapshot.value = { ...snapshot.value, phase: 'listening' }
    }
    if (context !== null) void context.resume().catch(() => {})
    running = true
    tickFn()
  }

  async function restart(input: InputMode = 'microphone'): Promise<void> {
    stop()
    await start(input)
  }

  /** 从某个音符重新开始；只在正在听的时候有效。 */
  function seek(noteIndex: number): void {
    if (!running || tracker === null) return
    const update = tracker.seek(noteIndex)
    lastKey = ''
    publish(update)
  }

  if (import.meta.client) {
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') stop()
    }
    document.addEventListener('visibilitychange', onVisibility)
    onBeforeUnmount(() => {
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
    })
  }

  return {
    phase,
    error,
    snapshot,
    active,
    starting,
    paused,
    start,
    stop,
    pause,
    resume,
    restart,
    seek
  }
}
