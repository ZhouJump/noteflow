/**
 * M8 violin synthesis regression: pure checks, no browser or Web Audio needed.
 *
 *   node scripts/check-violin.mjs
 *
 * Verifies SSR-safe import, normalized deterministic additive harmonics with
 * register/band limiting and odd-dominant balance, finite/clamped envelope
 * timing with attack/sustain/release tail, and delayed vibrato parameters.
 * Report written to reference/artifacts/m8/violin.run.json.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  createViolinInstrument,
  violinEnvelope,
  violinHarmonics,
  violinVibrato
} from '../app/lib/audio/violin.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, 'reference/artifacts/m8')
fs.mkdirSync(outDir, { recursive: true })

const checks = []
function check(label, ok, detail = '') {
  checks.push({ label, ok, detail })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `（${detail}）` : ''}`)
  return ok
}

const frequencyForMidi = midi => 440 * 2 ** ((midi - 69) / 12)
const sumAmplitudes = harmonics => harmonics.reduce((sum, harmonic) => sum + harmonic.amplitude, 0)

try {
  check(
    'module imports without global AudioContext (SSR-safe)',
    typeof globalThis.AudioContext === 'undefined'
    && typeof createViolinInstrument === 'function'
    && typeof violinHarmonics === 'function'
    && typeof violinEnvelope === 'function'
    && typeof violinVibrato === 'function',
    `AudioContext=${typeof globalThis.AudioContext}`
  )

  const a4 = violinHarmonics(440)
  check('A4 uses 10 additive harmonics', a4.length === 10, `${a4.length}`)
  check('A4 fundamental is exactly 440 Hz', a4[0].frequency === 440 && a4[0].multiple === 1)
  check(
    'harmonics are integer multiples in ascending order',
    a4.every((harmonic, index) => harmonic.multiple === index + 1
      && Math.abs(harmonic.frequency - 440 * harmonic.multiple) < 1e-9)
  )
  check('amplitudes sum to 1', Math.abs(sumAmplitudes(a4) - 1) <= 1e-9, sumAmplitudes(a4).toFixed(12))
  check('all amplitudes are positive', a4.every(harmonic => harmonic.amplitude > 0))
  check(
    'even harmonics are softer than neighbouring odd harmonics',
    a4[2].amplitude > a4[1].amplitude && a4[4].amplitude > a4[3].amplitude,
    `${a4[1].amplitude.toFixed(4)} < ${a4[2].amplitude.toFixed(4)}`
  )
  check(
    'harmonics are deterministic',
    JSON.stringify(a4) === JSON.stringify(violinHarmonics(440))
  )

  const low = violinHarmonics(frequencyForMidi(33))
  const high = violinHarmonics(frequencyForMidi(93))
  check('low register uses 12 harmonics', low.length === 12, `${low.length}`)
  check(
    'high register is register- and band-limited',
    high.length < low.length && high.every(harmonic => harmonic.frequency <= 8000),
    `${high.length} harmonics, max ${high[high.length - 1]?.frequency.toFixed(1)} Hz`
  )

  const smallest = violinHarmonics(440, { harmonics: 0 })
  const largest = violinHarmonics(frequencyForMidi(33), { harmonics: 99 })
  const four = violinHarmonics(440, { harmonics: 4 })
  check('harmonics option clamps 0 to 1', smallest.length === 1, `${smallest.length}`)
  check('harmonics option clamps 99 to 12', largest.length === 12, `${largest.length}`)
  check('harmonics option keeps 4 as 4', four.length === 4, `${four.length}`)
  check(
    'clamped harmonic sets remain normalized',
    Math.abs(sumAmplitudes(smallest) - 1) <= 1e-9
    && Math.abs(sumAmplitudes(largest) - 1) <= 1e-9
    && Math.abs(sumAmplitudes(four) - 1) <= 1e-9
  )

  const invalid = [NaN, Infinity, -Infinity, 0, -1, -440]
  check(
    'non-finite and <= 0 frequencies return []',
    invalid.every(value => violinHarmonics(value).length === 0),
    invalid.map(value => `${String(value)}:${violinHarmonics(value).length}`).join(', ')
  )

  const envelope = violinEnvelope(440, 0.5)
  check(
    'envelope has finite attack, sustain and release tail',
    Object.values(envelope).every(Number.isFinite)
    && envelope.attack >= 0.04
    && envelope.attack <= 0.12
    && envelope.attack < envelope.duration
    && envelope.releaseStart === envelope.duration
    && envelope.releaseSeconds >= 0.18
    && envelope.releaseSeconds <= 0.32
    && envelope.totalSeconds === envelope.duration + envelope.releaseSeconds
    && envelope.totalSeconds > envelope.duration,
    `attack=${envelope.attack.toFixed(3)} tail=${envelope.releaseSeconds.toFixed(3)} total=${envelope.totalSeconds.toFixed(3)}`
  )
  check(
    'release tail extends beyond note-off duration',
    envelope.totalSeconds - envelope.duration > 0.15,
    `${(envelope.totalSeconds - envelope.duration).toFixed(3)}s`
  )

  const lowEnvelope = violinEnvelope(frequencyForMidi(24), 0.5)
  const highEnvelope = violinEnvelope(frequencyForMidi(108), 0.5)
  check(
    'low register releases longer than high register',
    lowEnvelope.releaseSeconds > highEnvelope.releaseSeconds
    && lowEnvelope.releaseSeconds <= 0.32
    && highEnvelope.releaseSeconds >= 0.18,
    `${lowEnvelope.releaseSeconds.toFixed(3)} > ${highEnvelope.releaseSeconds.toFixed(3)}`
  )

  const invalidDuration = violinEnvelope(440, NaN)
  const shortDuration = violinEnvelope(440, -5)
  const longDuration = violinEnvelope(440, 999)
  check(
    'invalid and extreme durations clamp to finite ranges',
    [invalidDuration, shortDuration, longDuration].every(entry => Object.values(entry).every(Number.isFinite)
      && entry.duration >= 0.05
      && entry.duration <= 4
      && entry.attack >= 0.04
      && entry.attack < entry.duration
      && entry.releaseSeconds >= 0.18
      && entry.releaseSeconds <= 0.32),
    `${shortDuration.duration} / ${longDuration.duration}`
  )
  const invalidFrequency = violinEnvelope(NaN, 0.5)
  check(
    'invalid frequency still produces a finite envelope',
    Object.values(invalidFrequency).every(Number.isFinite)
  )
  check(
    'envelope is deterministic',
    JSON.stringify(envelope) === JSON.stringify(violinEnvelope(440, 0.5))
  )

  const vibrato = violinVibrato(440, 0.5)
  check(
    'vibrato is gentle, delayed and in 5–6 Hz',
    Object.values(vibrato).every(Number.isFinite)
    && vibrato.rate >= 5
    && vibrato.rate <= 6
    && vibrato.depthCents > 0
    && vibrato.depthCents <= 6
    && vibrato.amplitudeDepth > 0
    && vibrato.amplitudeDepth < 0.1
    && vibrato.delay >= envelope.attack
    && vibrato.delay < envelope.totalSeconds,
    `rate=${vibrato.rate}Hz depth=${vibrato.depthCents.toFixed(2)}c delay=${vibrato.delay.toFixed(3)}s`
  )
  const shortVibrato = violinVibrato(1760, 0.05)
  check(
    'short-note vibrato stays finite and delayed after attack',
    Object.values(shortVibrato).every(Number.isFinite)
    && shortVibrato.delay >= violinEnvelope(1760, 0.05).attack
    && shortVibrato.delay <= violinEnvelope(1760, 0.05).totalSeconds
  )
  check(
    'vibrato is deterministic',
    JSON.stringify(vibrato) === JSON.stringify(violinVibrato(440, 0.5))
  )

  const failed = checks.filter(entry => !entry.ok)
  const report = {
    ok: failed.length === 0,
    checks,
    generatedAt: new Date().toISOString()
  }
  fs.writeFileSync(path.join(outDir, 'violin.run.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`checks ${checks.length - failed.length}/${checks.length}`)
  console.log(`report ${path.relative(root, path.join(outDir, 'violin.run.json'))}`)
  process.exit(failed.length === 0 ? 0 : 1)
} catch (error) {
  console.error(`[failure] ${error instanceof Error ? error.stack : String(error)}`)
  process.exit(1)
}
