/**
 * Playback mode: schedule the score's practice targets on a synthesized instrument.
 *
 * Targets match practice mode (`PracticeTarget`, filtered by hand). Each target's
 * pitches are scheduled through the selected lightweight instrument (piano
 * partials with hammer noise or bowed violin synthesis); note duration runs until
 * the next target onset (one quarter for the final target) with a small gap so
 * repeated notes re-articulate. Natural completion leaves the final release tail
 * ringing; explicit pause/stop/seek fades active voices quickly. Playback position
 * follows `audio.currentTime` rather than wall-clock timers.
 *
 * Runs only in the browser: AudioContext and the instrument are created lazily in
 * `start()`, so importing this module during SSR is safe.
 */

import type { PlaybackInstrument, PlaybackSoundSource } from '~/lib/audio/instrument'
import { createPianoInstrument } from '~/lib/audio/piano'
import { createViolinInstrument } from '~/lib/audio/violin'
import {
  buildPracticeTargets,
  frequencyForMidi,
  type PracticeTarget
} from '~/lib/audio/practice'
import { filterTargetsByHand, type HandMode } from '~/lib/audio/score'
import { clampBpm, DEFAULT_BPM } from '~/lib/db/settings'
import type { MusicXmlNote } from '~/lib/musicxml/document'

export type PlaybackPhase = 'idle' | 'playing' | 'paused' | 'error'

export interface PlaybackSnapshot {
  phase: PlaybackPhase
  /** 0 基：当前目标序号。 */
  position: number
  total: number
  current: PracticeTarget | null
  error: string | null
}

/** 打开音频或恢复被拒绝时的统一提示。 */
const AUDIO_UNAVAILABLE = '无法播放：这个浏览器用不了音频播放。'
/** 没有可播放目标（休止符、空曲谱）。 */
const NO_TARGETS = '这份曲谱没有可播放的音符。'
/** Playback failed while scheduling notes through the active instrument. */
const PIANO_ERROR = '无法播放：钢琴播放出错，请重试。'
const VIOLIN_ERROR = '无法播放：小提琴播放出错，请重试。'
const INSTRUMENT_ERROR = '无法播放：播放出错，请重试。'

/** 调度循环间隔与前瞻窗口：暂停、停止最多滞后约一个间隔就生效。 */
const LOOKAHEAD_MS = 25
const SCHEDULE_AHEAD_SECONDS = 0.12
/** 开始/恢复时第一个音的起拍延迟，给调度器留出排程余量。 */
const LEAD_SECONDS = 0.06

/** 单个目标的发声范围：不能短于一瞬，也不能让长音一直拖住。 */
const MIN_NOTE_SECONDS = 0.08
const MAX_NOTE_SECONDS = 3
/** 音符尾部留的空隙，让重复音之间有断点。 */
const NOTE_GAP_SECONDS = 0.04

export function usePlayback(
  notes: () => MusicXmlNote[],
  options: {
    handMode?: () => HandMode
    bpm?: () => number
    /** Called synchronously whenever a playback run actually begins (start, resume, restart, seek). */
    onBegin?: () => void
    /** Called once when a playback run reaches the end and returns to idle. */
    onComplete?: () => void
    /** Selects the synthesis instrument per run; defaults to piano when omitted. */
    soundSource?: () => PlaybackSoundSource
  } = {}
) {
  const phase = ref<PlaybackPhase>('idle')
  const error = ref<string | null>(null)
  const snapshot = shallowRef<PlaybackSnapshot | null>(null)

  const active = computed(() => phase.value !== 'idle')
  const playing = computed(() => phase.value === 'playing')
  const paused = computed(() => phase.value === 'paused')

  let targets: PracticeTarget[] = []
  let context: AudioContext | null = null
  /** Active instrument tied to the current AudioContext, created lazily after resume. */
  let instrument: PlaybackInstrument | null = null
  let instrumentSource: PlaybackSoundSource | null = null
  let timer: number | null = null
  /** 每次 start/stop 递增；异步恢复被后来的操作打断时用它丢弃旧会话。 */
  let generation = 0
  let starting = false
  let lastKey = ''

  /** 0 基：当前目标序号。 */
  let position = 0
  /** 本次排程的起始目标序号；恢复/定位后从这里重新计时。 */
  let runStart = 0
  /** 音序时间轴（秒）：`runStart` 目标（= 相对 0 拍）的起拍时刻。 */
  let originAt = 0
  /** 每四分音符多少秒，在开始/恢复/定位时按当前 BPM 固定下来。 */
  let secondsPerQuarter = 60 / DEFAULT_BPM
  /** 下一个还没排程的目标序号。 */
  let nextTarget = 0

  function ensureContext(): AudioContext | null {
    if (context !== null) return context
    if (typeof AudioContext === 'undefined') return null
    try {
      context = new AudioContext({ latencyHint: 'interactive' })
    } catch {
      context = null
    }
    return context
  }

  function resolveSource(): PlaybackSoundSource {
    return options.soundSource?.() === 'violin' ? 'violin' : 'piano'
  }

  function instrumentError(): string {
    const source = instrumentSource ?? resolveSource()
    if (source === 'violin') return VIOLIN_ERROR
    if (source === 'piano') return PIANO_ERROR
    return INSTRUMENT_ERROR
  }

  function closeInstrument(): void {
    const current = instrument
    instrument = null
    instrumentSource = null
    if (current === null) return
    try {
      current.close()
    } catch {
      // Ignore teardown errors during source swaps or unmount.
    }
  }

  /** Build or switch the requested instrument; failures become a playback error. */
  function ensureInstrument(audio: AudioContext): PlaybackInstrument | null {
    const source = resolveSource()
    if (instrument !== null && instrumentSource === source) return instrument
    if (instrument !== null) closeInstrument()
    try {
      instrument = source === 'violin'
        ? createViolinInstrument(audio)
        : createPianoInstrument(audio)
      instrumentSource = source
    } catch {
      instrument = null
      instrumentSource = null
    }
    return instrument
  }

  function stopScheduler(): void {
    if (timer !== null) {
      window.clearInterval(timer)
      timer = null
    }
  }

  function releaseSound(): void {
    if (instrument === null) return
    instrument.stopAll()
  }

  function clampIndex(index: number): number {
    if (targets.length === 0) return 0
    return Math.min(targets.length - 1, Math.max(0, index))
  }

  /** 第 `index` 个目标的起拍时刻（AudioContext 时钟，秒）。 */
  function timeFor(index: number): number {
    const target = targets[index]
    const base = targets[runStart]
    if (target === undefined || base === undefined) return originAt
    return originAt + (target.onset - base.onset) * secondsPerQuarter
  }

  /** 目标发声时长（秒）：到下一个目标起拍为止，至少到不了负值。 */
  function noteDuration(index: number): number {
    const target = targets[index]
    if (target === undefined) return MIN_NOTE_SECONDS
    const next = targets[index + 1]
    // 拍点按时间排序；下一个目标可能在同一拍？分组已经合并同拍，这里仍兜底。
    const quarters = next === undefined ? 1 : Math.max(0.125, next.onset - target.onset)
    const full = quarters * secondsPerQuarter
    return Math.min(MAX_NOTE_SECONDS, Math.max(MIN_NOTE_SECONDS, full - NOTE_GAP_SECONDS))
  }

  /** 最后一个目标结束（含它的发声时长）的时刻。 */
  function endAt(): number {
    const lastIndex = targets.length - 1
    if (lastIndex < 0) return originAt
    return timeFor(lastIndex) + noteDuration(lastIndex)
  }

  /** 某时刻音序进行到第几个目标；越过结尾时返回 targets.length。 */
  function indexAt(now: number): number {
    if (targets.length === 0) return 0
    if (now >= endAt()) return targets.length
    let index = runStart
    while (index + 1 < targets.length && timeFor(index + 1) <= now) index += 1
    return index
  }

  /** Schedule all pitches of a target on the piano instrument at `at`. */
  function playTarget(index: number, at: number): void {
    const target = targets[index]
    if (target === undefined || instrument === null) return
    const duration = noteDuration(index)
    for (const pitch of target.pitches) {
      instrument.play(frequencyForMidi(pitch), at, duration)
    }
  }

  /** 只在 phase / position / current / error 变化时更新快照，避免每 25ms 触发渲染。 */
  function publish(force = false): void {
    const state = phase.value
    const showCurrent = state === 'playing' || state === 'paused'
    const current = showCurrent ? targets[clampIndex(position)] ?? null : null
    const key = [state, position, current?.lead ?? '', error.value ?? ''].join('|')
    if (!force && key === lastKey) return
    lastKey = key
    snapshot.value = {
      phase: state,
      position,
      total: targets.length,
      current,
      error: error.value
    }
  }

  function enterError(message: string): void {
    stopScheduler()
    releaseSound()
    phase.value = 'error'
    error.value = message
    position = 0
    publish(true)
  }

  /**
   * Completion returns to the initial idle state while letting the final
   * scheduled release tail ring naturally; the page handles feedback. The next
   * start/stop/close stops any still-ringing voices cleanly.
   */
  function finish(): void {
    stopScheduler()
    generation += 1
    position = 0
    runStart = 0
    nextTarget = 0
    phase.value = 'idle'
    error.value = null
    snapshot.value = null
    lastKey = ''
    options.onComplete?.()
  }

  /** 一次调度循环：先排未来 120ms 内的音，再按音频时钟推进播放位置。 */
  function scheduleTick(): void {
    const audio = context
    if (audio === null || phase.value !== 'playing') return
    const now = audio.currentTime
    const horizon = now + SCHEDULE_AHEAD_SECONDS
    while (nextTarget < targets.length) {
      const at = timeFor(nextTarget)
      if (at > horizon) break
      try {
        playTarget(nextTarget, Math.max(at, now))
      } catch {
        enterError(instrumentError())
        return
      }
      nextTarget += 1
    }
    const index = indexAt(now)
    if (index >= targets.length) {
      finish()
      return
    }
    position = index
    publish()
  }

  /** 从 `startIndex` 开始（或重新开始）播放：固定时间原点，重置调度游标并启动循环。 */
  function beginFrom(startIndex: number, audio: AudioContext): void {
    stopScheduler()
    releaseSound()
    runStart = clampIndex(startIndex)
    position = runStart
    // 恢复/定位都从当前目标立即开始，不等待它原来的拍点，所以以它为新的相对 0 拍。
    secondsPerQuarter = 60 / clampBpm(options.bpm?.() ?? DEFAULT_BPM)
    originAt = audio.currentTime + LEAD_SECONDS
    nextTarget = runStart
    phase.value = 'playing'
    error.value = null
    options.onBegin?.()
    publish(true)
    scheduleTick()
    if (phase.value === 'playing') {
      timer = window.setInterval(scheduleTick, LOOKAHEAD_MS)
    }
  }

  async function start(): Promise<void> {
    if (phase.value === 'playing' || phase.value === 'paused' || starting) return
    const token = ++generation
    starting = true
    error.value = null
    targets = filterTargetsByHand(buildPracticeTargets(notes()), options.handMode?.() ?? 'both')
    if (targets.length === 0) {
      starting = false
      enterError(NO_TARGETS)
      return
    }

    const audio = ensureContext()
    if (audio === null) {
      starting = false
      enterError(AUDIO_UNAVAILABLE)
      return
    }
    try {
      // 必须在用户点击的同一个任务里恢复，移动端浏览器才会真正出声。
      await audio.resume()
    } catch {
      if (token === generation) {
        starting = false
        enterError(AUDIO_UNAVAILABLE)
      }
      return
    }
    if (token !== generation) return
    // Create the instrument right after resume, still inside the user gesture task.
    if (ensureInstrument(audio) === null) {
      starting = false
      enterError(instrumentError())
      return
    }
    starting = false
    beginFrom(0, audio)
  }

  /** 暂停：掐断当前发声和调度，保留位置与当前音，继续时从当前目标重新开始。 */
  function pause(): void {
    if (phase.value !== 'playing') return
    const audio = context
    const now = audio === null ? originAt : audio.currentTime
    const index = audio === null ? position : indexAt(now)
    stopScheduler()
    if (index >= targets.length) {
      finish()
      return
    }
    releaseSound()
    position = index
    phase.value = 'paused'
    publish(true)
  }

  function resume(): void {
    if (phase.value !== 'paused') return
    const audio = context
    if (audio === null) return
    void audio.resume().catch(() => {})
    beginFrom(position, audio)
  }

  /** 回到空闲：停声、停调度、清空快照；下次开始重新读谱和 BPM。 */
  function stop(): void {
    generation += 1
    starting = false
    stopScheduler()
    releaseSound()
    position = 0
    runStart = 0
    nextTarget = 0
    phase.value = 'idle'
    error.value = null
    snapshot.value = null
    lastKey = ''
  }

  async function restart(): Promise<void> {
    stop()
    await start()
  }

  /** 从某个音符重新开始：播放中立即从对应目标起播，暂停时只移动位置；空闲时忽略。 */
  function seek(noteIndex: number): void {
    const state = phase.value
    if (state !== 'playing' && state !== 'paused') return
    if (targets.length === 0) return
    let next = targets.findIndex(target => target.indices.includes(noteIndex))
    if (next < 0) next = targets.findIndex(target => target.lead >= noteIndex)
    if (next < 0) return
    if (state === 'paused') {
      position = next
      publish(true)
      return
    }
    const audio = context
    if (audio === null) return
    beginFrom(next, audio)
  }

  if (import.meta.client) {
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') stop()
    }
    document.addEventListener('visibilitychange', onVisibility)
    onBeforeUnmount(() => {
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
      closeInstrument()
      const audio = context
      context = null
      if (audio !== null) void audio.close().catch(() => {})
    })
  }

  return {
    phase,
    error,
    snapshot,
    active,
    playing,
    paused,
    start,
    stop,
    pause,
    resume,
    restart,
    seek
  }
}
