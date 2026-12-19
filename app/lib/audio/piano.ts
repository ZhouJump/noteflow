/**
 * Lightweight piano synthesis: additive partials with a hammer-noise attack.
 *
 * `pianoPartials` is a pure model that can run in Node. `createPianoInstrument`
 * touches Web Audio only when called with a live AudioContext, so importing this
 * module during SSR is safe.
 */

export interface PianoPartial {
  frequency: number
  amplitude: number
  decay: number
}

export interface PianoPartialsOptions {
  partials?: number
  inharmonicity?: number
}

export interface PianoInstrument {
  play(frequency: number, at: number, duration: number, gain?: number): void
  stopAll(): void
  close(): void
}

const A4_MIDI = 69
const A4_FREQUENCY = 440
const MIN_PARTIALS = 1
const MAX_PARTIALS = 12
const MIN_DURATION = 0.05
const MAX_DURATION = 4
const MIN_GAIN = 0.02
const MAX_GAIN = 0.3
const DEFAULT_GAIN = 0.18
const MAX_ATTACK = 0.005
const DURATION_ATTACK_RATIO = 0.2
const HAMMER_NOISE_SECONDS = 0.08

type PianoSource = OscillatorNode | AudioBufferSourceNode

interface PianoVoice {
  master: GainNode
  fundamental: OscillatorNode
  sources: PianoSource[]
  nodes: AudioNode[]
  stopped: boolean
}

/** Default partial count gets darker as notes move higher. */
function defaultPartialCount(midi: number): number {
  if (midi < 36) return 10
  if (midi < 60) return 8
  return 6
}

/**
 * Build normalized additive partials for a piano tone.
 *
 * Frequencies include slight inharmonicity, amplitudes fall off faster than
 * 1/n, and higher partials decay faster than the fundamental.
 */
export function pianoPartials(frequency: number, options: PianoPartialsOptions = {}): PianoPartial[] {
  if (!Number.isFinite(frequency) || frequency <= 0) return []

  const midi = Math.round(A4_MIDI + 12 * Math.log2(frequency / A4_FREQUENCY))
  const requestedPartials = options.partials
  const partialCount = requestedPartials !== undefined && !Number.isNaN(requestedPartials)
    ? Math.min(MAX_PARTIALS, Math.max(MIN_PARTIALS, Math.round(requestedPartials)))
    : defaultPartialCount(midi)

  const defaultInharmonicity = 0.00025 * (1 + Math.max(0, (60 - midi) / 30))
  const requestedInharmonicity = options.inharmonicity ?? defaultInharmonicity
  const inharmonicity = Number.isFinite(requestedInharmonicity)
    ? Math.max(0, requestedInharmonicity)
    : defaultInharmonicity

  const baseDecay = Math.min(5.5, Math.max(0.9, 5.5 - (midi - 21) * 0.045))
  const raw: PianoPartial[] = []
  for (let n = 1; n <= partialCount; n += 1) {
    const partialFrequency = frequency * n * Math.sqrt(1 + inharmonicity * n * n)
    const rawAmplitude = (1 / n ** 1.55) * (n % 2 === 0 ? 0.85 : 1)
    const decay = baseDecay / (1 + 0.45 * (n - 1))
    if (!Number.isFinite(partialFrequency) || !Number.isFinite(rawAmplitude) || !Number.isFinite(decay)) continue
    raw.push({ frequency: partialFrequency, amplitude: rawAmplitude, decay })
  }

  const total = raw.reduce((sum, partial) => sum + partial.amplitude, 0)
  if (!Number.isFinite(total) || total <= 0) return []
  return raw.map(partial => ({
    frequency: partial.frequency,
    amplitude: partial.amplitude / total,
    decay: partial.decay
  }))
}

function stopSources(sources: PianoSource[], when?: number): void {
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
 * Create a piano instrument bound to a live AudioContext.
 *
 * The compressor and hammer noise buffer are shared by all voices; every `play`
 * call builds its own oscillator/filter graph and cleans it up when it ends or
 * when `stopAll` / `close` is called.
 */
export function createPianoInstrument(audio: AudioContext): PianoInstrument {
  let compressor: DynamicsCompressorNode | null = audio.createDynamicsCompressor()
  compressor.threshold.value = -18
  compressor.knee.value = 12
  compressor.ratio.value = 4
  compressor.attack.value = 0.003
  compressor.release.value = 0.25
  compressor.connect(audio.destination)

  const voices = new Set<PianoVoice>()
  let noiseBuffer: AudioBuffer | null = null
  let closed = false

  /** Lazily build a short mono noise buffer for the hammer attack. */
  function hammerNoise(): AudioBuffer {
    if (noiseBuffer !== null) return noiseBuffer
    const length = Math.max(1, Math.floor(audio.sampleRate * HAMMER_NOISE_SECONDS))
    const buffer = audio.createBuffer(1, length, audio.sampleRate)
    const channel = buffer.getChannelData(0)
    let seed = 0x1234567
    for (let index = 0; index < channel.length; index += 1) {
      seed = (seed * 16807) % 2147483647
      channel[index] = (seed / 2147483647) * 2 - 1
    }
    noiseBuffer = buffer
    return buffer
  }

  function finishVoice(voice: PianoVoice): void {
    if (voice.stopped) return
    voice.stopped = true
    voice.fundamental.onended = null
    disconnectNodes(voice.nodes)
    voice.sources.length = 0
    voice.nodes.length = 0
    voices.delete(voice)
  }

  function stopVoice(voice: PianoVoice): void {
    if (voice.stopped) return
    voice.stopped = true
    voice.fundamental.onended = null
    const now = audio.currentTime
    try {
      voice.master.gain.cancelScheduledValues(now)
      voice.master.gain.setValueAtTime(0, now)
    } catch {
      // Gain parameter is already unavailable during teardown.
    }
    stopSources(voice.sources, now)
    disconnectNodes(voice.nodes)
    voice.sources.length = 0
    voice.nodes.length = 0
    voices.delete(voice)
  }

  function play(frequency: number, at: number, duration: number, gain?: number): void {
    if (closed || !Number.isFinite(frequency) || frequency <= 0) return
    const target = compressor
    if (target === null) return

    const partials = pianoPartials(frequency)
    if (partials.length === 0) return

    const now = audio.currentTime
    const startAt = Math.max(now, Number.isFinite(at) ? at : now)
    const noteDuration = Number.isFinite(duration)
      ? Math.min(MAX_DURATION, Math.max(MIN_DURATION, duration))
      : MIN_DURATION
    const requestedGain = gain ?? DEFAULT_GAIN
    const peak = Math.min(
      MAX_GAIN,
      Math.max(MIN_GAIN, Number.isFinite(requestedGain) ? requestedGain : DEFAULT_GAIN)
    )
    const attack = Math.min(MAX_ATTACK, noteDuration * DURATION_ATTACK_RATIO)
    const nodes: AudioNode[] = []
    const sources: PianoSource[] = []
    let master: GainNode
    let fundamental: OscillatorNode | null = null

    try {
      const masterNode = audio.createGain()
      master = masterNode
      nodes.push(masterNode)
      masterNode.connect(target)
      masterNode.gain.setValueAtTime(0.0001, startAt)
      masterNode.gain.linearRampToValueAtTime(peak, startAt + attack)
      masterNode.gain.setValueAtTime(peak, startAt + Math.max(attack, noteDuration - 0.06))
      masterNode.gain.linearRampToValueAtTime(0.0001, startAt + noteDuration)

      const lowpass = audio.createBiquadFilter()
      nodes.push(lowpass)
      lowpass.type = 'lowpass'
      lowpass.Q.value = 0.6
      lowpass.frequency.setValueAtTime(Math.min(14000, frequency * 10 + 2000), startAt)
      lowpass.frequency.exponentialRampToValueAtTime(
        Math.max(600, frequency * 2.2),
        startAt + Math.max(0.05, noteDuration * 0.8)
      )
      lowpass.connect(masterNode)

      const voiceGain = audio.createGain()
      nodes.push(voiceGain)
      voiceGain.gain.value = 1
      voiceGain.connect(lowpass)

      for (const partial of partials) {
        const oscillator = audio.createOscillator()
        sources.push(oscillator)
        nodes.push(oscillator)
        oscillator.type = 'sine'
        oscillator.frequency.setValueAtTime(partial.frequency, startAt)

        const partialGain = audio.createGain()
        nodes.push(partialGain)
        partialGain.gain.setValueAtTime(0.0001, startAt)
        partialGain.gain.linearRampToValueAtTime(partial.amplitude, startAt + attack)
        partialGain.gain.exponentialRampToValueAtTime(
          0.0001,
          startAt + Math.min(noteDuration, Math.max(attack + 0.02, partial.decay))
        )
        oscillator.connect(partialGain)
        partialGain.connect(voiceGain)
        oscillator.start(startAt)
        oscillator.stop(startAt + noteDuration + 0.02)
        if (fundamental === null) fundamental = oscillator
      }

      const hammerSource = audio.createBufferSource()
      sources.push(hammerSource)
      nodes.push(hammerSource)
      hammerSource.buffer = hammerNoise()

      const hammerFilter = audio.createBiquadFilter()
      nodes.push(hammerFilter)
      hammerFilter.type = 'bandpass'
      hammerFilter.Q.value = 1
      hammerFilter.frequency.setValueAtTime(Math.min(6000, frequency * 4), startAt)

      const hammerGain = audio.createGain()
      nodes.push(hammerGain)
      hammerGain.gain.setValueAtTime(0.0001, startAt)
      hammerGain.gain.linearRampToValueAtTime(Math.min(0.08, peak * 0.35), startAt + 0.002)
      hammerGain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.045)

      hammerSource.connect(hammerFilter)
      hammerFilter.connect(hammerGain)
      hammerGain.connect(masterNode)
      hammerSource.start(startAt)
      hammerSource.stop(startAt + 0.06)
    } catch (error) {
      stopSources(sources)
      disconnectNodes(nodes)
      throw error
    }

    if (fundamental === null) return
    const root = fundamental
    const voice: PianoVoice = {
      master,
      fundamental: root,
      sources,
      nodes,
      stopped: false
    }
    root.onended = () => finishVoice(voice)
    voices.add(voice)
  }

  function stopAll(): void {
    for (const voice of [...voices]) stopVoice(voice)
  }

  function close(): void {
    if (closed) return
    stopAll()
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
