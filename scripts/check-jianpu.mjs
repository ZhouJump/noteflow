/**
 * Pure jianpu layout regression: no browser or DOM needed.
 *
 *   node scripts/check-jianpu.mjs
 *
 * Covers single-hand melody/rests/underlines/dashes, measure grouping by
 * partId + measureIndex, two-staff piano alignment by onset, chord stacking
 * high-to-low, grace notes sharing an onset, deduped/secondary-voice rests,
 * and preservation of original anchor indices.
 * Report written to reference/artifacts/m9/jianpu.run.json.
 */

import fs from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

// Source relative imports omit `.ts`; Node needs the extension when running TS directly.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !specifier.endsWith('.ts') && context.parentURL?.endsWith('.ts')) {
      const url = new URL(`${specifier}.ts`, context.parentURL)
      if (fs.existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  }
})

const { buildJianpuLayout } = await import('../app/lib/musicxml/jianpuLayout.ts')

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, 'reference/artifacts/m9')
fs.mkdirSync(outDir, { recursive: true })

const checks = []
function check(label, ok, detail = '') {
  checks.push({ label, ok, detail })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `（${detail}）` : ''}`)
  return ok
}

function note(index, step, octave, offsetInMeasure, extra = {}) {
  return {
    index,
    id: null,
    partId: 'P1',
    measureNumber: '1',
    measureIndex: 1,
    voice: '1',
    staff: 1,
    isRest: false,
    isChord: false,
    isGrace: false,
    pitch: step === null ? null : { step, alter: 0, octave },
    duration: 1,
    type: 'quarter',
    dots: 0,
    accidental: null,
    tieStart: false,
    tieStop: false,
    onset: offsetInMeasure,
    offsetInMeasure,
    ...extra
  }
}

function eventIndices(event) {
  return event === null ? null : event.cells.map(cell => cell.index)
}

// ---- Single-hand melody, rests, underlines and dashes ----
const melody = [
  note(0, 'C', 4, 0),
  note(1, 'D', 4, 1, { type: 'eighth' }),
  note(2, 'E', 4, 1.5, { type: 'half' }),
  note(3, null, 4, 3.5, { isRest: true })
]
const melodyLayout = buildJianpuLayout(melody, { keyFifths: 0 })
check(
  'single-hand layout has one measure and one staff row',
  melodyLayout.length === 1
  && melodyLayout[0].staves.length === 1
  && melodyLayout[0].staves[0] === 1
)
check('single-hand onsets become ordered columns', melodyLayout[0].columns.map(column => column.onset).join(',') === '0,1,1.5,3.5')
const melodyCells = melodyLayout[0].columns.map(column => column.slots[0].event)
check(
  'single-hand symbols and anchor indices stay in order',
  melodyCells.length === 4
  && melodyCells.map(event => event.cells[0].index).join(',') === '0,1,2,3'
  && melodyCells.map(event => event.cells[0].symbol).join(',') === '1,2,3,0',
  melodyCells.map(event => `${event.cells[0].symbol}@${event.cells[0].index}`).join(' ')
)
check('single-hand underlines and dashes follow note rules',
  melodyCells[0].underlines === 0 && melodyCells[0].dashes === 0
  && melodyCells[1].underlines === 1 && melodyCells[1].dashes === 0
  && melodyCells[2].underlines === 0 && melodyCells[2].dashes === 1
  && melodyCells[3].cells[0].symbol === '0')

// ---- Two-staff piano fixture: backup left-hand chord + quarter at later onset ----
const piano = [
  note(0, 'D', 5, 0, { staff: 1 }),
  note(1, 'G', 4, 1, { staff: 1, type: 'eighth' }),
  note(2, 'A', 4, 1.5, { staff: 1, type: 'eighth' }),
  note(3, 'B', 4, 2, { staff: 1, type: 'eighth' }),
  note(4, 'C', 5, 2.5, { staff: 1, type: 'eighth' }),
  note(5, 'G', 3, 0, { staff: 2, type: 'half' }),
  note(6, 'B', 3, 0, { staff: 2, type: 'half', isChord: true }),
  note(7, 'D', 4, 0, { staff: 2, type: 'half', isChord: true }),
  note(8, 'A', 3, 2, { staff: 2 })
]
const pianoLayout = buildJianpuLayout(piano, { keyFifths: 1 })
check('two-staff notes merge into one measure with both staves',
  pianoLayout.length === 1 && pianoLayout[0].staves.join(',') === '1,2')
check('piano measure has five onset columns sorted by onset',
  pianoLayout[0].columns.map(column => column.onset).join(',') === '0,1,1.5,2,2.5',
  pianoLayout[0].columns.map(column => column.onset).join(','))
const firstColumn = pianoLayout[0].columns[0]
const rightFirst = firstColumn.slots[0].event
const leftChord = firstColumn.slots[1].event
check('right and left hand share the first onset column',
  rightFirst !== null && leftChord !== null
  && rightFirst.staff === 1 && leftChord.staff === 2
  && rightFirst.cells[0].index === 0)
check(
  'left-hand chord stacks D4/B3/G3 high to low in one event',
  leftChord.kind === 'chord'
  && leftChord.cells.length === 3
  && leftChord.cells.map(cell => `${cell.note.pitch.step}${cell.note.pitch.octave}`).join(',') === 'D4,B3,G3'
  && eventIndices(leftChord).join(',') === '7,6,5',
  leftChord.cells.map(cell => `${cell.note.pitch.step}${cell.note.pitch.octave}#${cell.index}`).join(' ')
)
check('left-hand chord rhythm decoration is stored once on the event',
  leftChord.kind === 'chord' && leftChord.dashes === 1 && leftChord.underlines === 0
  && leftChord.cells.every(cell => cell.dashes === 1))
const rightSecond = pianoLayout[0].columns.find(column => column.onset === 2)
check('hand rows align later notes at the same onset',
  rightSecond !== undefined
  && rightSecond.slots[0].event?.cells[0].index === 3
  && rightSecond.slots[1].event?.cells[0].index === 8
  && rightSecond.slots[1].event?.onset === 2)
const missingStaffSlot = pianoLayout[0].columns[1]
check('empty staff slot stays present for onsets without a left-hand note',
  missingStaffSlot.slots.length === 2 && missingStaffSlot.slots[1].event === null)
const allIndices = pianoLayout[0].columns.flatMap(column => column.slots.flatMap(slot => (
  slot.event === null ? [] : slot.event.cells.map(cell => cell.index)
))).sort((left, right) => left - right)
check('every original note anchor appears exactly once', allIndices.join(',') === '0,1,2,3,4,5,6,7,8', allIndices.join(','))

// ---- Grace note shares its following onset instead of adding a clock column ----
const grace = [
  note(0, 'D', 5, 0, { isGrace: true, type: 'eighth' }),
  note(1, 'C', 5, 0)
]
const graceLayout = buildJianpuLayout(grace, { keyFifths: 0 })
check('grace note joins the onset chord without adding a column',
  graceLayout[0].columns.length === 1
  && graceLayout[0].columns[0].slots[0].event.cells.length === 2
  && eventIndices(graceLayout[0].columns[0].slots[0].event).join(',') === '0,1')

// ---- Duplicate/secondary-voice rests are collapsed or omitted ----
const rests = [
  note(0, 'C', 4, 0, { voice: '1' }),
  note(1, null, 4, 0, { voice: '2', isRest: true }),
  note(2, 'D', 4, 1, { voice: '1' }),
  note(3, null, 4, 1, { voice: '2', isRest: true }),
  note(4, null, 4, 2, { voice: '1', isRest: true }),
  note(5, null, 4, 2, { voice: '2', isRest: true }),
  note(6, 'G', 3, 0, { staff: 2, type: 'half' })
]
const restLayout = buildJianpuLayout(rests, { keyFifths: 0 })
const staffOneEvents = restLayout[0].columns.map(column => column.slots[0].event)
check(
  'rests under sounding notes are omitted and duplicate rests collapse',
  staffOneEvents.map(event => event.kind).join(',') === 'chord,chord,rest'
  && eventIndices(staffOneEvents[2]).join(',') === '4'
  && staffOneEvents[2].cells[0].symbol === '0',
  staffOneEvents.map(event => `${event.kind}:${eventIndices(event).join('/')}`).join(' ')
)
check('staves at the same onset merge into one column',
  restLayout[0].columns.length === 3
  && restLayout[0].columns[0].slots[1].event?.cells[0].index === 6)

// ---- Grouping by partId + measureIndex, not consecutive measureNumber ----
const grouping = [
  note(0, 'C', 4, 0, { partId: 'P1', measureNumber: '1', measureIndex: 1 }),
  note(1, 'D', 4, 0, { partId: 'P1', measureNumber: '2', measureIndex: 2 }),
  note(2, 'E', 4, 1, { partId: 'P1', measureNumber: '1', measureIndex: 1 }),
  note(3, 'G', 4, 0, { partId: 'P2', measureNumber: '1', measureIndex: 1 })
]
const grouped = buildJianpuLayout(grouping, { keyFifths: 0 })
check(
  'notes group by partId + measureIndex and keep part/measure order',
  grouped.length === 3
  && grouped.map(measure => `${measure.partId}:${measure.measureIndex}:${measure.measureNumber}`).join(',') === 'P1:1:1,P1:2:2,P2:1:1'
  && grouped[0].columns.length === 2
  && grouped[0].columns.flatMap(column => eventIndices(column.slots[0].event)).sort((a, b) => a - b).join(',') === '0,2',
  grouped.map(measure => `${measure.partId}:${measure.measureIndex}:${measure.measureNumber}`).join(',')
)

const failed = checks.filter(entry => !entry.ok)
const report = {
  ok: failed.length === 0,
  checks,
  generatedAt: new Date().toISOString()
}
fs.writeFileSync(path.join(outDir, 'jianpu.run.json'), `${JSON.stringify(report, null, 2)}\n`)
console.log(`checks ${checks.filter(entry => entry.ok).length}/${checks.length}`)
console.log(`report ${path.relative(root, path.join(outDir, 'jianpu.run.json'))}`)
process.exit(report.ok ? 0 : 1)
