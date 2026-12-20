/**
 * M8 piano partial-model regression: pure checks, no browser or Web Audio needed.
 *
 *   node scripts/check-piano.mjs
 *
 * Verifies that the piano synthesis module imports on the server (no global
 * AudioContext), then covers the pure `pianoPartials` model: A4 partial count
 * and inharmonic fundamental, ascending partial frequencies, normalized and
 * positive amplitudes, strictly decreasing decays, register-dependent default
 * partial counts, clamping of the `partials` option, deterministic output, and
 * the low/high base-decay clamps.
 * Report written to reference/artifacts/m8/piano.run.json.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { pianoNoteEnvelope, pianoPartials } from '../app/lib/audio/piano.ts'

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

/** Equal-tempered frequency for a MIDI note number (A4 = 69 = 440 Hz). */
function frequencyForMidi(midi) {
  return 440 * 2 ** ((midi - 69) / 12)
}

const sumAmplitudes = partials => partials.reduce((sum, partial) => sum + partial.amplitude, 0)
const ascending = partials => partials.every((partial, index) => index === 0 || partial.frequency > partials[index - 1].frequency)
const decreasingDecays = partials => partials.every((partial, index) => index === 0 || partial.decay < partials[index - 1].decay)

try {
  check(
    'module imports without global AudioContext (SSR-safe)',
    typeof globalThis.AudioContext === 'undefined' && typeof pianoPartials === 'function',
    `AudioContext=${typeof globalThis.AudioContext}`
  )

  const a4 = pianoPartials(440)
  check('A4 uses 6 partials', a4.length === 6, `${a4.length}`)
  const expectedFundamental = 440 * Math.sqrt(1 + 0.00025)
  check(
    'A4 fundamental is within 0.1 Hz of 440',
    Math.abs(a4[0].frequency - 440) < 0.1,
    `${a4[0].frequency.toFixed(4)} Hz`
  )
  check(
    'A4 fundamental matches default inharmonicity (440 * sqrt(1 + 0.00025))',
    Math.abs(a4[0].frequency - expectedFundamental) < 1e-9,
    `${a4[0].frequency.toFixed(6)} vs ${expectedFundamental.toFixed(6)}`
  )
  check(
    'partial frequencies strictly ascending',
    ascending(a4),
    a4.map(partial => partial.frequency.toFixed(2)).join(' < ')
  )
  const total = sumAmplitudes(a4)
  check('amplitudes sum to 1', Math.abs(total - 1) <= 1e-9, total.toFixed(12))
  check('all amplitudes positive', a4.every(partial => partial.amplitude > 0))
  check(
    'decays strictly decreasing',
    decreasingDecays(a4),
    a4.map(partial => partial.decay.toFixed(3)).join(' > ')
  )

  const low = pianoPartials(frequencyForMidi(24))
  const mid = pianoPartials(frequencyForMidi(48))
  const high = pianoPartials(frequencyForMidi(69))
  check('low register (<36) uses 10 partials', low.length === 10, `${low.length}`)
  check('middle register (<60) uses 8 partials', mid.length === 8, `${mid.length}`)
  check('high register (>=60) uses 6 partials', high.length === 6, `${high.length}`)

  const valid = [NaN, Infinity, -Infinity, 0, -1, -440]
  check(
    'non-finite and <= 0 frequencies return []',
    valid.every(value => pianoPartials(value).length === 0),
    valid.map(value => `${String(value)}:${pianoPartials(value).length}`).join(', ')
  )

  const pure = pianoPartials(440, { inharmonicity: 0 })
  check('inharmonicity 0 gives exactly 440 Hz', pure[0].frequency === 440, `${pure[0].frequency}`)

  const clampedLow = pianoPartials(440, { partials: 0 })
  const clampedHigh = pianoPartials(440, { partials: 99 })
  const kept = pianoPartials(440, { partials: 4 })
  check('partials option clamps 0 to 1', clampedLow.length === 1, `${clampedLow.length}`)
  check('partials option clamps 99 to 12', clampedHigh.length === 12, `${clampedHigh.length}`)
  check('partials option keeps 4 as 4', kept.length === 4, `${kept.length}`)
  check(
    '12 partials remain ascending and normalized',
    ascending(clampedHigh) && Math.abs(sumAmplitudes(clampedHigh) - 1) <= 1e-9
  )

  const first = pianoPartials(261.625565)
  const second = pianoPartials(261.625565)
  check('repeated calls are deterministic', JSON.stringify(first) === JSON.stringify(second))

  // Base decay clamps: 5.5 - (midi - 21) * 0.045, clamped to [0.9, 5.5].
  const veryHigh = pianoPartials(frequencyForMidi(130))
  const veryLow = pianoPartials(frequencyForMidi(0))
  check(
    'base decay clamps at high end to 0.9',
    Math.abs(veryHigh[0]?.decay - 0.9) < 1e-12,
    `${veryHigh[0]?.decay}`
  )
  check(
    'base decay clamps at low end to <= 5.5',
    veryLow[0] !== undefined && veryLow[0].decay <= 5.5 && Math.abs(veryLow[0].decay - 5.5) < 1e-12,
    `${veryLow[0]?.decay}`
  )

  // Natural key-release tail model.
  const envelope = pianoNoteEnvelope(440, 0.5)
  check(
    'note envelope has finite positive attack and natural release tail',
    Number.isFinite(envelope.attack)
    && envelope.attack > 0
    && envelope.attack < envelope.duration
    && envelope.releaseSeconds > 0
    && envelope.releaseStart === envelope.duration
    && envelope.totalSeconds > envelope.duration,
    `attack=${envelope.attack.toFixed(3)} tail=${envelope.releaseSeconds.toFixed(3)} total=${envelope.totalSeconds.toFixed(3)}`
  )
  check(
    'release tail extends beyond note duration by release seconds',
    Math.abs(envelope.totalSeconds - (envelope.duration + envelope.releaseSeconds)) < 1e-9
    && envelope.totalSeconds > envelope.duration + 0.2
  )
  check(
    'release tail stays in musical 0.24–0.42s range',
    envelope.releaseSeconds >= 0.24 && envelope.releaseSeconds <= 0.42,
    `${envelope.releaseSeconds.toFixed(3)}`
  )
  const lowEnv = pianoNoteEnvelope(frequencyForMidi(24), 0.5)
  const highEnv = pianoNoteEnvelope(frequencyForMidi(96), 0.5)
  check(
    'low register releases longer than high register',
    lowEnv.releaseSeconds > highEnv.releaseSeconds
    && lowEnv.releaseSeconds <= 0.42
    && highEnv.releaseSeconds >= 0.24,
    `${lowEnv.releaseSeconds.toFixed(3)} > ${highEnv.releaseSeconds.toFixed(3)}`
  )
  const envMidis = [36, 60, 84, 108].map(midi => pianoNoteEnvelope(frequencyForMidi(midi), 0.5).releaseSeconds)
  check(
    'release length is non-increasing across higher registers',
    envMidis.every((value, index) => index === 0 || value <= envMidis[index - 1] + 1e-12),
    envMidis.map(value => value.toFixed(3)).join(' >= ')
  )
  const invalidDurationEnv = pianoNoteEnvelope(440, NaN)
  const shortEnv = pianoNoteEnvelope(440, -5)
  const longEnv = pianoNoteEnvelope(440, 999)
  check(
    'invalid and extreme durations clamp to finite ranges',
    [invalidDurationEnv, shortEnv, longEnv].every(entry => Number.isFinite(entry.totalSeconds)
      && entry.duration >= 0.05
      && entry.duration <= 4
      && entry.attack > 0
      && entry.attack < entry.duration
      && entry.releaseSeconds > 0),
    `${shortEnv.duration} / ${longEnv.duration}`
  )
  const invalidFrequencyEnv = pianoNoteEnvelope(NaN, 0.5)
  check(
    'invalid frequency still produces a finite envelope',
    Object.values(invalidFrequencyEnv).every(Number.isFinite)
  )
  check(
    'envelope is deterministic',
    JSON.stringify(envelope) === JSON.stringify(pianoNoteEnvelope(440, 0.5))
  )

  const failed = checks.filter(entry => !entry.ok)
  const report = {
    ok: failed.length === 0,
    checks,
    generatedAt: new Date().toISOString()
  }
  fs.writeFileSync(path.join(outDir, 'piano.run.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`checks ${checks.length - failed.length}/${checks.length}`)
  console.log(`report ${path.relative(root, path.join(outDir, 'piano.run.json'))}`)
  process.exit(failed.length === 0 ? 0 : 1)
} catch (error) {
  console.error(`[failure] ${error instanceof Error ? error.stack : String(error)}`)
  process.exit(1)
}
