/**
 * Lightweight bowed-string (violin) synthesis for playback.
 *
 * Pure helpers (`violinHarmonics`, `violinEnvelope`, `violinVibrato`) are
 * deterministic and Node-testable. `createViolinInstrument` touches Web Audio
 * only when called with a live AudioContext, so SSR imports are safe and no
 * samples, network requests, or binary assets are needed.
 */

import type { PlaybackInstrument } from './instrument'

export interface ViolinHarmonic {
  /** Harmonic multiple: 1 is the fundamental. */
  multiple: number
  frequency: number
  amplitude: number
}

export interface ViolinHarmonicsOptions {
  /** Optional cap on harmonic count (clamped to the register/band limit). */
  harmonics?: number
}

export interface ViolinEnvelope {
  /** Clamped sounding duration before note-off release starts (seconds). */
  duration: number
  attack: number
  releaseStart: number
  releaseSeconds: number
  totalSeconds: number
}

export interface ViolinVibrato {
  /** Seconds after note start before vibrato depth starts rising. */
  delay: number
  /** Vibrato rate in Hz (5–6 Hz). */
  rate: number
  /** Peak pitch modulation in cents. */
  depthCents: number
  /** Peak amplitude modulation depth around the sustain gain. */
  amplitudeDepth: number
}

export type ViolinInstrument = PlaybackInstrument

const A4_MIDI = 69
const A4_FREQUENCY = 440
const MIN_HARMONICS = 1
const MAX_HARMONICS = 12
const MAX_HARMONIC_FREQUENCY = 8000
const EVEN_HARMONIC_SCALE = 0.55
const HARMONIC_ROLLOFF = 1.25
const MIN_DURATION = 0.05
const MAX_DURATION = 4
const MIN_GAIN = 0.02
const MAX_GAIN = 0.28
const DEFAULT_GAIN = 0.15
const MIN_ATTACK = 0.04
const MAX_ATTACK = 0.12
const ATTACK_RATIO = 0.16
const ATTACK_DURATION_RATIO = 0.8
const MIN_RELEASE_SECONDS = 0.18
const MAX_RELEASE_SECONDS = 0.32
const RELEASE_DECAY_PER_SEMITONE = 0.0012
const VIBRATO_RATE = 5.4
const MIN_VIBRATO_DEPTH = 3
const MAX_VIBRATO_DEPTH = 6
const VIBRATO_AMPLITUDE_DEPTH = 0.04
const VIBRATO_RAMP_SECONDS = 0.12
const BOW_NOISE_SECONDS = 0.18
const STOP_FADE_SECONDS = 0.04

type ViolinSource = OscillatorNode | AudioBufferSourceNode

interface ViolinVoice {
  master: GainNode
  fundamental: OscillatorNode
  sources: ViolinSource[]
  nodes: AudioNode[]
  stopped: boolean
  cleaned: boolean
}

function midiForFrequency(frequency: number): number {
  const safe = Number.isFinite(frequency) && frequency > 0 ? frequency : A4_FREQUENCY
  return Math.round(A4_MIDI + 12 * Math.log2(safe / A4_FREQUENCY))
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

/**
 * Normalized additive string harmonics: band-limited and register-aware, with
 * a modest even-harmonic rolloff for an odd-dominant bowed-string spectrum.
 */
export function violinHarmonics(
  frequency: number,
  options: ViolinHarmonicsOptions = {}
): ViolinHarmonic[] {
  if (!Number.isFinite(frequency) || frequency <= 0) return []
  const midi = midiForFrequency(frequency)
  const registerCap = midi < 48 ? 12 : midi < 72 ? 10 : 8
  const bandLimit = Math.max(1, Math.floor(MAX_HARMONIC_FREQUENCY / frequency))
  let count = Math.min(registerCap, bandLimit)
  if (options.harmonics !== undefined && Number.isFinite(options.harmonics)) {
    count = Math.min(count, clamp(Math.round(options.harmonics), MIN_HARMONICS, MAX_HARMONICS))
  }
  const raw: ViolinHarmonic[] = []
  for (let multiple = 1; multiple <= count; multiple += 1) {
    const partialFrequency = frequency * multiple
    const oddEven = multiple % 2 === 1 ? 1 : EVEN_HARMONIC_SCALE
    const amplitude = oddEven / multiple ** HARMONIC_ROLLOFF
    if (!Number.isFinite(partialFrequency) || !Number.isFinite(amplitude)) continue
    raw.push({ multiple, frequency: partialFrequency, amplitude })
  }
  const total = raw.reduce((sum, harmonic) => sum + harmonic.amplitude, 0)
  if (!Number.isFinite(total) || total <= 0) return []
  return raw.map(harmonic => ({
    multiple: harmonic.multiple,
    frequency: harmonic.frequency,
    amplitude: harmonic.amplitude / total
  }))
}

/** Timing model for one bowed note: attack, sustain duration, then release tail. */
export function violinEnvelope(frequency: number, duration: number): ViolinEnvelope {
  const midi = midiForFrequency(frequency)
  const safeDuration = Number.isFinite(duration)
    ? clamp(duration, MIN_DURATION, MAX_DURATION)
    : MIN_DURATION
  const attack = Math.min(
    MAX_ATTACK,
    Math.max(MIN_ATTACK, safeDuration * ATTACK_RATIO),
    safeDuration * ATTACK_DURATION_RATIO
  )
  const releaseSeconds = clamp(
    MAX_RELEASE_SECONDS - Math.max(0, midi - 21) * RELEASE_DECAY_PER_SEMITONE,
    MIN_RELEASE_SECONDS,
    MAX_RELEASE_SECONDS
  )
  return {
    duration: safeDuration,
    attack,
    releaseStart: safeDuration,
    releaseSeconds,
    totalSeconds: safeDuration + releaseSeconds
  }
}

/** Delayed gentle vibrato parameters derived from the note envelope. */
export function violinVibrato(frequency: number, duration: number): ViolinVibrato {
  const midi = midiForFrequency(frequency)
  const envelope = violinEnvelope(frequency, duration)
  const rawDelay = envelope.attack + clamp(envelope.duration * 0.08, 0.02, 0.12)
  const delay = Math.min(envelope.totalSeconds, rawDelay)
  const depthCents = clamp(
    4 + Math.max(0, 60 - midi) * 0.02 - Math.max(0, midi - 60) * 0.01,
    MIN_VIBRATO_DEPTH,
    MAX_VIBRATO_DEPTH
  )
  return {
    delay,
    rate: VIBRATO_RATE,
    depthCents,
    amplitudeDepth: VIBRATO_AMPLITUDE_DEPTH
  }
}

function stopSources(sources: ViolinSource[], when?: number): void {
  for (const source of sources) {
    try {
      if (when === undefined) source.stop()
      else source.stop(when)
    } catch {
      // Source was never started or has already finished.
    }
  }
}

function disconnectNodes(nodes: AudioNode[]): void {
  for (const node of nodes) {
    try {
      node.disconnect()
    } catch {
      // Node is already disconnected.
    }
  }
}

/**
 * Create a violin instrument bound to a live AudioContext.
 *
 * Every `play` builds its own additive harmonic oscillators, delayed vibrato
 * LFO, body filters and short bow-noise attack; `stopAll` / `close` use a short
 * fade and disconnect voices cleanly.
 */
export function createViolinInstrument(audio: AudioContext): ViolinInstrument {
  let compressor: DynamicsCompressorNode | null = audio.createDynamicsCompressor()
  compressor.threshold.value = -18
  compressor.knee.value = 12
  compressor.ratio.value = 4
  compressor.attack.value = 0.003
  compressor.release.value = 0.25
  compressor.connect(audio.destination)

  const voices = new Set<ViolinVoice>()
  let noiseBuffer: AudioBuffer | null = null
  let closed = false

  function bowNoise(): AudioBuffer {
    if (noiseBuffer !== null) return noiseBuffer
    const length = Math.max(1, Math.floor(audio.sampleRate * BOW_NOISE_SECONDS))
    const buffer = audio.createBuffer(1, length, audio.sampleRate)
    const channel = buffer.getChannelData(0)
    let seed = 0x89abcdef
    for (let index = 0; index < channel.length; index += 1) {
      seed = (seed * 16807) % 2147483647
      channel[index] = (seed / 2147483647) * 2 - 1
    }
    noiseBuffer = buffer
    return buffer
  }

  function cleanupVoice(voice: ViolinVoice): void {
    if (voice.cleaned) return
    voice.cleaned = true
    voice.fundamental.onended = null
    disconnectNodes(voice.nodes)
    voice.sources.length = 0
    voice.nodes.length = 0
    voices.delete(voice)
  }

  function finishVoice(voice: ViolinVoice): void {
    cleanupVoice(voice)
  }

  function stopVoice(voice: ViolinVoice): void {
    if (voice.stopped || voice.cleaned) return
    voice.stopped = true
    const now = audio.currentTime
    const fadeEnd = now + STOP_FADE_SECONDS
    const gain = voice.master.gain
    try {
      gain.cancelScheduledValues(now)
      if (typeof gain.cancelAndHoldAtTime === 'function') {
        gain.cancelAndHoldAtTime(now)
      } else {
        gain.setValueAtTime(Math.max(0.0001, gain.value), now)
      }
      gain.exponentialRampToValueAtTime(0.0001, fadeEnd)
    } catch {
      try {
        gain.setValueAtTime(0.0001, now)
      } catch {
        // Gain parameter is already unavailable during teardown.
      }
    }
    stopSources(voice.sources, fadeEnd)
    window.setTimeout(() => cleanupVoice(voice), Math.ceil(STOP_FADE_SECONDS * 1000) + 50)
  }

  function play(frequency: number, at: number, duration: number, gain?: number): void {
    if (closed || !Number.isFinite(frequency) || frequency <= 0) return
    const target = compressor
    if (target === null) return
    const harmonics = violinHarmonics(frequency)
    if (harmonics.length === 0) return

    const now = audio.currentTime
    const startAt = Math.max(now, Number.isFinite(at) ? at : now)
    const envelope = violinEnvelope(frequency, duration)
    const vibrato = violinVibrato(frequency, duration)
    const requestedGain = gain ?? DEFAULT_GAIN
    const peak = clamp(
      Number.isFinite(requestedGain) ? requestedGain : DEFAULT_GAIN,
      MIN_GAIN,
      MAX_GAIN
    )
    const nodes: AudioNode[] = []
    const sources: ViolinSource[] = []
    let master: GainNode
    let fundamental: OscillatorNode | null = null

    try {
      const masterNode = audio.createGain()
      master = masterNode
      nodes.push(masterNode)
      masterNode.connect(target)
      masterNode.gain.setValueAtTime(0.0001, startAt)
      masterNode.gain.linearRampToValueAtTime(peak, startAt + envelope.attack)
      masterNode.gain.setValueAtTime(peak, startAt + envelope.releaseStart)
      masterNode.gain.exponentialRampToValueAtTime(0.0001, startAt + envelope.totalSeconds)

      const mix = audio.createGain()
      nodes.push(mix)
      mix.gain.value = 1

      const tremolo = audio.createGain()
      nodes.push(tremolo)
      tremolo.gain.value = 1

      const bodyLowpass = audio.createBiquadFilter()
      nodes.push(bodyLowpass)
      bodyLowpass.type = 'lowpass'
      bodyLowpass.Q.value = 0.7
      bodyLowpass.frequency.setValueAtTime(
        Math.min(6500, Math.max(1800, frequency * 6)),
        startAt
      )

      const bodyLow = audio.createBiquadFilter()
      nodes.push(bodyLow)
      bodyLow.type = 'peaking'
      bodyLow.frequency.setValueAtTime(460, startAt)
      bodyLow.Q.value = 1
      bodyLow.gain.setValueAtTime(3, startAt)

      const bodyHigh = audio.createBiquadFilter()
      nodes.push(bodyHigh)
      bodyHigh.type = 'peaking'
      bodyHigh.frequency.setValueAtTime(2200, startAt)
      bodyHigh.Q.value = 1.2
      bodyHigh.gain.setValueAtTime(2, startAt)

      mix.connect(tremolo)
      tremolo.connect(bodyLowpass)
      bodyLowpass.connect(bodyLow)
      bodyLow.connect(bodyHigh)
      bodyHigh.connect(masterNode)

      const lfo = audio.createOscillator()
      sources.push(lfo)
      nodes.push(lfo)
      lfo.type = 'sine'
      lfo.frequency.setValueAtTime(vibrato.rate, startAt)

      const pitchDepth = audio.createGain()
      nodes.push(pitchDepth)
      const ampDepth = audio.createGain()
      nodes.push(ampDepth)
      const rampEnd = Math.min(envelope.totalSeconds, vibrato.delay + VIBRATO_RAMP_SECONDS)
      for (const [param, depth] of [
        [pitchDepth.gain, vibrato.depthCents],
        [ampDepth.gain, vibrato.amplitudeDepth]
      ] as const) {
        param.setValueAtTime(0, startAt)
        param.setValueAtTime(0, startAt + vibrato.delay)
        if (rampEnd > vibrato.delay) param.linearRampToValueAtTime(depth, startAt + rampEnd)
        else param.setValueAtTime(depth, startAt + rampEnd)
      }
      lfo.connect(pitchDepth)
      lfo.connect(ampDepth)
      ampDepth.connect(tremolo.gain)
      lfo.start(startAt)
      lfo.stop(startAt + envelope.totalSeconds + 0.04)

      for (const harmonic of harmonics) {
        const oscillator = audio.createOscillator()
        sources.push(oscillator)
        nodes.push(oscillator)
        oscillator.type = 'sine'
        oscillator.frequency.setValueAtTime(harmonic.frequency, startAt)
        const partialGain = audio.createGain()
        nodes.push(partialGain)
        partialGain.gain.setValueAtTime(harmonic.amplitude, startAt)
        oscillator.connect(partialGain)
        partialGain.connect(mix)
        pitchDepth.connect(oscillator.detune)
        oscillator.start(startAt)
        oscillator.stop(startAt + envelope.totalSeconds + 0.03)
        if (fundamental === null) fundamental = oscillator
      }

      const bowSource = audio.createBufferSource()
      sources.push(bowSource)
      nodes.push(bowSource)
      bowSource.buffer = bowNoise()

      const bowFilter = audio.createBiquadFilter()
      nodes.push(bowFilter)
      bowFilter.type = 'bandpass'
      bowFilter.Q.value = 1.2
      bowFilter.frequency.setValueAtTime(
        Math.min(5000, Math.max(1800, frequency * 5)),
        startAt
      )

      const bowGain = audio.createGain()
      nodes.push(bowGain)
      bowGain.gain.setValueAtTime(0.0001, startAt)
      bowGain.gain.linearRampToValueAtTime(Math.min(0.07, peak * 0.35), startAt + 0.008)
      bowGain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.16)

      bowSource.connect(bowFilter)
      bowFilter.connect(bowGain)
      bowGain.connect(masterNode)
      bowSource.start(startAt)
      bowSource.stop(startAt + 0.2)
    } catch (error) {
      stopSources(sources)
      disconnectNodes(nodes)
      throw error
    }

    if (fundamental === null) return
    const root = fundamental
    const voice: ViolinVoice = {
      master,
      fundamental: root,
      sources,
      nodes,
      stopped: false,
      cleaned: false
    }
    root.onended = () => finishVoice(voice)
    voices.add(voice)
  }

  function stopAll(): void {
    for (const voice of [...voices]) stopVoice(voice)
  }

  function closeVoices(): void {
    for (const voice of [...voices]) cleanupVoice(voice)
  }

  function close(): void {
    if (closed) return
    stopAll()
    closeVoices()
    closed = true
    const target = compressor
    if (target !== null) {
      try {
        target.disconnect()
      } catch {
        // Compressor is already disconnected.
      }
      compressor = null
    }
    noiseBuffer = null
  }

  return { play, stopAll, close }
}
