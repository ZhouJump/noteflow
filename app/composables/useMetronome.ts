/**
 * 节拍器：用 Web Audio 的音频时钟提前排拍，避免 `setInterval` 抖动。
 *
 * 每 25ms 检查一次，把未来 120ms 内的拍点交给振荡器；界面上的拍点指示由
 * `setTimeout` 按同一时间轴更新，只用于显示。BPM 和拍号每拍重新读取，练习中
 * 调整速度或节奏型会从下一拍生效。
 *
 * Scheduled click oscillators and display timers are tracked so `stop()` and
 * `realign()` can cancel them: stopping leaves no stale clicks or beat dots,
 * and `realign()` restarts the grid at beat 1 aligned with a new playback run.
 */

import { clampBpm } from '~/lib/db/settings'

const LOOKAHEAD_MS = 25
const SCHEDULE_AHEAD_SECONDS = 0.12
/** Lead before the first beat; playback uses the same 60ms lead for note 1. */
const LEAD_SECONDS = 0.06

interface ScheduledClick {
  oscillator: OscillatorNode
  gain: GainNode
}

export function useMetronome(bpm: () => number, beats: () => number) {
  const running = ref(false)
  /** 当前拍（0 基），用于 UI 上的拍点指示。 */
  const beat = ref(0)

  let context: AudioContext | null = null
  let timer: number | null = null
  let nextNoteTime = 0
  let nextBeat = 0
  let generation = 0
  const clicks = new Set<ScheduledClick>()
  const displayTimers = new Set<number>()

  function cancelClicks(): void {
    for (const { oscillator, gain } of clicks) {
      try {
        oscillator.stop()
      } catch {
        // The oscillator may have already ended.
      }
      try {
        oscillator.disconnect()
      } catch {
        // Already disconnected by the ended handler.
      }
      try {
        gain.disconnect()
      } catch {
        // Already disconnected by the ended handler.
      }
    }
    clicks.clear()
  }

  function cancelDisplayTimers(): void {
    for (const id of displayTimers) window.clearTimeout(id)
    displayTimers.clear()
  }

  function clearLoop(): void {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  function clickAt(time: number, accent: boolean): void {
    const audio = context
    if (audio === null) return
    const oscillator = audio.createOscillator()
    const gain = audio.createGain()
    oscillator.type = 'sine'
    oscillator.frequency.value = accent ? 1320 : 880
    // 极短的包络：重拍更响，弱拍刚好能听清，不盖住演奏声。
    gain.gain.setValueAtTime(0.0001, time)
    gain.gain.exponentialRampToValueAtTime(accent ? 0.5 : 0.28, time + 0.002)
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.07)
    oscillator.connect(gain)
    gain.connect(audio.destination)
    const click: ScheduledClick = { oscillator, gain }
    clicks.add(click)
    oscillator.addEventListener('ended', () => {
      clicks.delete(click)
      oscillator.disconnect()
      gain.disconnect()
    }, { once: true })
    oscillator.start(time)
    oscillator.stop(time + 0.09)
  }

  /** 每小节第一拍重音；目前只提供单拍子（4/4、3/4、2/4）。 */
  function schedule(): void {
    const audio = context
    if (audio === null || !running.value) return
    while (nextNoteTime < audio.currentTime + SCHEDULE_AHEAD_SECONDS) {
      const count = Math.max(1, Math.round(beats()))
      const index = nextBeat % count
      clickAt(nextNoteTime, index === 0)
      const delay = Math.max(0, (nextNoteTime - audio.currentTime) * 1000)
      const id = window.setTimeout(() => {
        displayTimers.delete(id)
        if (running.value) beat.value = index
      }, delay)
      displayTimers.add(id)
      nextNoteTime += 60 / clampBpm(bpm())
      nextBeat = (index + 1) % count
    }
  }

  function resetGrid(audio: AudioContext, leadSeconds: number): void {
    clearLoop()
    cancelDisplayTimers()
    cancelClicks()
    beat.value = 0
    nextBeat = 0
    nextNoteTime = audio.currentTime + Math.max(0, leadSeconds)
    schedule()
    timer = window.setInterval(schedule, LOOKAHEAD_MS)
  }

  async function start(): Promise<void> {
    if (running.value) return
    const token = ++generation
    const audio = context ?? new AudioContext({ latencyHint: 'interactive' })
    context = audio
    // Already-running contexts can start synchronously; this keeps resume
    // paths aligned with playback's own begin callback.
    if (audio.state !== 'running') await audio.resume()
    if (token !== generation) return
    running.value = true
    resetGrid(audio, LEAD_SECONDS)
  }

  function stop(): void {
    generation += 1
    running.value = false
    beat.value = 0
    nextBeat = 0
    clearLoop()
    cancelDisplayTimers()
    cancelClicks()
  }

  /**
   * Restart the beat grid from beat 1 after `leadSeconds` when running.
   * Pending clicks and display timers are cancelled first so no stale beat
   * fires; when stopped this only resets the beat state safely.
   */
  function realign(leadSeconds = LEAD_SECONDS): void {
    const audio = context
    if (!running.value || audio === null) {
      beat.value = 0
      nextBeat = 0
      return
    }
    resetGrid(audio, leadSeconds)
  }

  function toggle(): void {
    if (running.value) stop()
    else void start()
  }

  if (import.meta.client) {
    onBeforeUnmount(() => {
      stop()
      const audio = context
      context = null
      if (audio !== null) void audio.close().catch(() => {})
    })
  }

  return { running, beat, start, stop, realign, toggle }
}
