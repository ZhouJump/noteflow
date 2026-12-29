/**
 * 麦克风 / MIDI 键盘 + 练习跟踪：把音高帧交给 `PracticeTracker`，并把状态交给界面。
 *
 * 识别优先走复音链路（AudioWorklet + Basic Pitch），和弦、双声部都能分开；模型
 * 或 ORT 一时拿不到时退回 Pitchy 单音检测，功能不中断，只是双音会被听成其中一个。
 *
 * 只在浏览器里运行：AudioContext、媒体流、Web MIDI 和动态导入都发生在 `start()` 之后，
 * 所以 SSR 阶段可以安全地导入这个 composable。停止、完成、页面隐藏都会释放输入
 * （关掉麦克风或摘掉 MIDI 监听），避免后台一直采集。
 */

import {
  PracticeTracker,
  buildPracticeTargets,
  midiForFrequency,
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
import { startLivePitch, type LivePitch } from '~/lib/audio/livePitch'
import { filterTargetsByHand, type HandMode } from '~/lib/audio/score'
import type { MusicXmlNote } from '~/lib/musicxml/document'

export type PracticePhase = 'idle' | 'starting' | 'listening' | 'paused' | 'error'

/** 当前用的检测器：复音模型能分开和弦，退回单音时只能听出一个音。 */
export type PracticeEngine = 'idle' | 'polyphonic' | 'single'

export interface PracticePressState {
  midi: number
  /** true = correct hit, false = wrong key, null = not judged (outside judgment zone). */
  correct: boolean | null
  /** Practice target index this press was classified against. */
  targetIndex: number
  sequence: number
}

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
  engine: PracticeEngine
  /** Wrong MIDI pitches detected since the last correct hit / target advance. */
  wrongPitches: number[]
  /** Pitches currently pressed (MIDI held keys) or from the most recent detected onset. */
  pressedPitches: number[]
  /** Active press states with correct/wrong classification for lane-bottom gradient feedback. */
  pressStates: PracticePressState[]
  /** True when feedback is key-held (MIDI note-on until note-off); false for transient mic flashes. */
  pressHeld: boolean
  /** Monotonic counter bumped on every key press so feedback restarts even for repeated notes. */
  pressSequence: number
  /** Latest detected input/onset timestamp, or null before input / after rearm or seek. */
  activityAt: number | null
  error: string | null
}

/** 每 30ms 取一帧；两帧稳定音高约 60ms 确认，短音也能凑够确认帧数。 */
const FRAME_MS = 30

export function usePractice(
  notes: () => MusicXmlNote[],
  options: { handMode?: () => HandMode, onComplete?: () => void, judgmentGate?: () => boolean } = {}
) {
  const phase = ref<PracticePhase>('idle')
  const error = ref<string | null>(null)
  const engine = ref<PracticeEngine>('idle')
  const snapshot = shallowRef<PracticeSnapshot | null>(null)

  const active = computed(() => phase.value !== 'idle')
  const starting = computed(() => phase.value === 'starting')
  const paused = computed(() => phase.value === 'paused')

  let tracker: PracticeTracker | null = null
  let midi: MidiSession | null = null
  let stream: MediaStream | null = null
  let context: AudioContext | null = null
  /** 复音检测引擎；为空说明这次用的是 Pitchy 单音检测。 */
  let live: LivePitch | null = null
  let timer: number | null = null
  let tickFn: (() => void) | null = null
  let running = false
  let generation = 0
  let lastKey = ''
  let pressedPitches: number[] = []
  let pressStates: PracticePressState[] = []
  let pressHeld = false
  let pressSequence = 0
  let lastMicMidi: number | null = null

  function normalizePitches(pitches: readonly number[]): number[] {
    return [...new Set(
      pitches.filter(pitch => Number.isFinite(pitch)).map(pitch => Math.round(pitch))
    )].sort((left, right) => left - right)
  }

  function targetAccepts(target: PracticeTarget | null, midi: number): boolean {
    return target?.pitches.some(pitch => pitch === midi || Math.abs(pitch - midi) === 12) ?? false
  }

  function inputInJudgmentZone(): boolean {
    return options.judgmentGate?.() ?? true
  }

  function quietTrackerFrame(at: number, heldMidis?: number[]) {
    return { frequency: null, clarity: 0, rms: 0, at, heldMidis }
  }

  /** MIDI held key: keep feedback until note-off, refresh sequence on retrigger. */
  function recordMidiPress(
    midi: number,
    target: PracticeTarget | null,
    targetIndex: number,
    judged: boolean
  ): void {
    if (!Number.isFinite(midi)) return
    const rounded = Math.round(midi)
    pressSequence += 1
    const entry: PracticePressState = {
      midi: rounded,
      correct: judged ? (target?.pitches.includes(rounded) ?? false) : null,
      targetIndex,
      sequence: pressSequence
    }
    pressStates = [...pressStates.filter(item => item.midi !== rounded), entry]
      .sort((left, right) => left.midi - right.midi)
    pressedPitches = pressStates.map(item => item.midi)
    pressHeld = true
  }

  /** Drop held-key states that were released (note-off / velocity-0 note-on). */
  function syncHeldMidis(heldMidis: readonly number[]): void {
    const held = new Set(normalizePitches(heldMidis))
    const next = pressStates.filter(item => held.has(item.midi))
    if (next.length === pressStates.length) return
    pressStates = next
    pressedPitches = pressStates.map(item => item.midi)
  }

  /** Microphone onset: transient feedback replaced by the latest detected press. */
  function recordTransientPress(
    pitches: readonly number[],
    target: PracticeTarget | null,
    targetIndex: number,
    judged: boolean
  ): void {
    const next = normalizePitches(pitches)
    if (next.length === 0) return
    pressSequence += 1
    pressStates = next.map(midi => ({
      midi,
      correct: judged ? targetAccepts(target, midi) : null,
      targetIndex,
      sequence: pressSequence
    }))
    pressedPitches = next
    pressHeld = false
  }

  function release(): void {
    running = false
    tickFn = null
    live?.stop()
    live = null
    engine.value = 'idle'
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
    pressedPitches = []
    pressStates = []
    pressHeld = false
    pressSequence = 0
    lastMicMidi = null
    options.onComplete?.()
  }

  /** 只在可见状态变化时更新响应式快照，避免每 40ms 触发一次渲染。 */
  function publish(update: TrackerUpdate): void {
    if (update.done) {
      complete()
      return
    }
    const activityBucket = update.activityAt === null
      ? ''
      : Math.floor(update.activityAt / 250)
    const pressKey = pressStates
      .map(item => `${item.midi}:${item.targetIndex}:${item.correct === null ? 'n' : item.correct ? '1' : '0'}:${item.sequence}`)
      .join(',')
    const key = [
      update.position,
      update.outcome,
      update.stale,
      update.wrongPitches.join(','),
      activityBucket,
      pressSequence,
      pressHeld ? 'h' : 't',
      pressKey
    ].join('|')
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
      engine: engine.value,
      wrongPitches: update.wrongPitches,
      pressedPitches: [...pressedPitches],
      pressStates: pressStates.map(item => ({ ...item })),
      pressHeld,
      pressSequence,
      activityAt: update.activityAt,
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
      let midiPressAllowed = true
      const tick = (): void => {
        if (!running || tracker === null || token !== generation) return
        const at = performance.now()
        const frame = session.frame(at)
        let trackerFrame = frame
        if (frame.keyOnset === true && frame.midi !== undefined) {
          midiPressAllowed = inputInJudgmentZone()
          const current = tracker.state()
          recordMidiPress(
            frame.midi,
            midiPressAllowed ? current.current : null,
            current.position,
            midiPressAllowed
          )
          if (!midiPressAllowed) trackerFrame = quietTrackerFrame(at, frame.heldMidis)
        } else if (frame.midi !== undefined && !midiPressAllowed) {
          trackerFrame = quietTrackerFrame(at, frame.heldMidis)
        }
        if (frame.heldMidis !== undefined) syncHeldMidis(frame.heldMidis)
        const update = tracker.push(trackerFrame)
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
        autoGainControl: false,
        // 立体声麦克风两路相位不同时会在 down-mix 里互相抵消，单声道更稳。
        channelCount: { ideal: 1 }
      }
    })
    if (token !== generation) {
      for (const track of audio.getTracks()) track.stop()
      return
    }
    stream = audio

    const source = audioContext.createMediaStreamSource(audio)

    // 复音链路优先：小提琴的双音、钢琴的和弦，单音检测根本无法分开。
    // 等待有上限（模型和 ORT 首次要下十几 MB），拿不到就当场退回单音检测。
    running = true
    engine.value = 'polyphonic'
    let previousMicPitches = new Set<number>()
    const suppressedMicPitches = new Set<number>()
    try {
      live = await startLivePitch(audioContext, source, (frames) => {
        if (!running || tracker === null || token !== generation) return
        // 一次推理会带回好几帧，逐帧推进；完成后的帧不再需要。
        for (const event of frames) {
          const allowed = inputInJudgmentZone()
          const onsets = event.onsets ?? []
          const activeSet = new Set(event.pitches)
          for (const pitch of [...suppressedMicPitches]) {
            if (!activeSet.has(pitch)) suppressedMicPitches.delete(pitch)
          }
          const newPitches = event.pitches.filter(pitch => !previousMicPitches.has(pitch))
          if (!allowed) {
            for (const pitch of [...onsets, ...newPitches]) suppressedMicPitches.add(pitch)
          }
          if (onsets.length > 0) {
            const current = tracker.state()
            const judgedPitches = onsets.filter(pitch => !suppressedMicPitches.has(pitch))
            if (judgedPitches.length > 0) {
              recordTransientPress(judgedPitches, current.current, current.position, true)
            } else {
              recordTransientPress(onsets, null, current.position, false)
            }
          }
          previousMicPitches = activeSet
          const feedPitches = event.pitches.filter(pitch => !suppressedMicPitches.has(pitch))
          const feedOnsets = onsets.filter(pitch => !suppressedMicPitches.has(pitch))
          const hasSignal = feedPitches.length > 0 || feedOnsets.length > 0
          const update = tracker.push({
            frequency: null,
            clarity: 1,
            rms: hasSignal ? event.rms : 0,
            at: event.at,
            pitches: feedPitches,
            onsets: feedOnsets
          })
          publish(update)
          if (update.done) return
        }
      })
      if (token !== generation) {
        release()
        return
      }
      return
    } catch (exception) {
      if (token !== generation) return
      // 分片 404、wasm 被拦这些细节只进控制台，界面上一句“用着就行”就够。
      console.warn('复音检测不可用，退回单音检测', exception)
      engine.value = 'single'
      running = false
    }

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
    let suppressedMicMidi: number | null = null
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
      const usable = frequency > 0 && clarity >= 0.6 && rms >= 0.0015
      const detected = usable ? Math.round(midiForFrequency(frequency)) : null
      if (detected !== null) {
        if (detected !== lastMicMidi) {
          const allowed = inputInJudgmentZone()
          suppressedMicMidi = allowed ? null : detected
          const current = tracker.state()
          recordTransientPress(
            [detected],
            allowed ? current.current : null,
            current.position,
            allowed
          )
        }
        lastMicMidi = detected
      } else if (rms < 0.0008) {
        lastMicMidi = null
        suppressedMicMidi = null
      }
      const blocked = suppressedMicMidi !== null && detected === suppressedMicMidi
      const update = tracker.push(blocked
        ? { frequency: null, clarity: 0, rms: 0, at }
        : { frequency: frequency > 0 ? frequency : null, clarity, rms, at })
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
    pressedPitches = []
    pressStates = []
    pressHeld = input === 'midi'
    pressSequence = 0
    lastMicMidi = null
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
        engine: 'idle',
        wrongPitches: [],
        pressedPitches: [],
        pressStates: [],
        pressHeld: false,
        pressSequence: 0,
        activityAt: null,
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
      engine: 'idle',
      wrongPitches: [],
      pressedPitches: [],
      pressStates: [],
      pressHeld,
      pressSequence: 0,
      activityAt: null,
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
        engine: 'idle',
        wrongPitches: [],
        pressedPitches: [],
        pressStates: [],
        pressHeld: false,
        pressSequence: 0,
        activityAt: null,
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
    pressedPitches = []
    pressStates = []
    pressHeld = false
    pressSequence = 0
    lastMicMidi = null
  }

  /** 暂停取帧但保留麦克风 / MIDI 设备，恢复时不用重新申请权限。 */
  function pause(): void {
    if (phase.value !== 'listening') return
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    running = false
    live?.setPaused(true)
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
        stale: false,
        wrongPitches: [],
        pressedPitches: [],
        pressStates: [],
        pressHeld,
        activityAt: null
      }
    }
  }

  function resume(): void {
    if (phase.value !== 'paused') return
    if (tracker === null) return
    if (context === null && midi === null) return
    if (tickFn === null && live === null) return
    tracker.rearm()
    midi?.reset()
    phase.value = 'listening'
    lastKey = ''
    if (snapshot.value !== null) {
      snapshot.value = {
        ...snapshot.value,
        phase: 'listening',
        wrongPitches: [],
        pressedPitches: [],
        pressStates: [],
        pressHeld,
        activityAt: null
      }
    }
    if (context !== null) void context.resume().catch(() => {})
    running = true
    live?.setPaused(false)
    tickFn?.()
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
    engine,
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
