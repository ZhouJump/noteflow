/**
 * Waterfall track pure regression: no browser or DOM needed.
 *
 *   node scripts/check-waterfall.mjs
 *
 * Covers treble-clef filtering and coverage, real piano-key geometry (white
 * equal widths, black narrower and centered on white boundaries), falling-note
 * expansion, horizontal zoom/pan metrics and clamping, freeze
 * reasons/beat capping, and a PracticeTracker miss-freeze/resume flow.
 * Report written to reference/artifacts/m11/waterfall.run.json.
 */

import fs from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !specifier.endsWith('.ts') && context.parentURL?.endsWith('.ts')) {
      const url = new URL(`${specifier}.ts`, context.parentURL)
      if (fs.existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  }
})

const {
  buildWaterfallNotes,
  clampWaterfallPan,
  clampWaterfallZoom,
  defaultWaterfallView,
  filterTrebleNotes,
  isBlackKeyMidi,
  isTrebleNote,
  isWhiteKeyMidi,
  noteClef,
  nudgeWaterfallPan,
  nudgeWaterfallZoom,
  setWaterfallPan,
  setWaterfallZoom,
  waterfallAdvanceBeat,
  waterfallCoverage,
  waterfallFreezeReason,
  waterfallLaneForMidi,
  waterfallLaneRange,
  waterfallPreviewBeat,
  waterfallStartBeat,
  waterfallViewMetrics,
  WATERFALL_BLACK_KEY_WIDTH_RATIO,
  WATERFALL_LOOKAHEAD_BEATS,
  WATERFALL_PAN_FRACTION,
  WATERFALL_ZOOM_MAX,
  WATERFALL_ZOOM_MIN
} = await import('../app/lib/waterfall.ts')
const {
  PracticeTracker,
  buildPracticeTargets,
  frequencyForMidi
} = await import('../app/lib/audio/practice.ts')

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, 'reference/artifacts/m11')
fs.mkdirSync(outDir, { recursive: true })

const checks = []
function check(label, ok, detail = '') {
  checks.push({ label, ok, detail })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `（${detail}）` : ''}`)
  return ok
}

function makeNote(index, step, octave, staff, clef, onset = index) {
  return {
    index,
    id: null,
    partId: 'P1',
    measureNumber: '1',
    measureIndex: 1,
    voice: String(staff),
    staff,
    ...(clef === undefined ? {} : { clef }),
    isRest: false,
    isChord: false,
    isGrace: false,
    pitch: { step, alter: 0, octave },
    duration: 1,
    type: 'quarter',
    dots: 0,
    accidental: null,
    tieStart: false,
    tieStop: false,
    onset,
    offsetInMeasure: onset
  }
}

try {
  check(
    'waterfall module imports without DOM or AudioContext',
    typeof globalThis.AudioContext === 'undefined'
    && typeof filterTrebleNotes === 'function'
    && typeof waterfallLaneRange === 'function'
    && typeof waterfallViewMetrics === 'function'
    && typeof waterfallFreezeReason === 'function'
  )

  // ---- Clef classification and treble-only filtering ----
  const notes = [
    makeNote(0, 'C', 5, 1, 'treble', 0),
    makeNote(1, 'D', 5, 1, 'treble', 1),
    makeNote(2, 'C', 3, 2, 'bass', 0),
    makeNote(3, 'E', 3, 2, 'bass', 1),
    makeNote(4, 'C', 4, 1, 'other', 0),
    makeNote(5, 'E', 5, 1, undefined, 2),
    makeNote(6, 'E', 2, 1, undefined, 0),
    makeNote(7, 'G', 4, 2, undefined, 0),
    { ...makeNote(8, 'C', 4, 2, 'bass', 1), isRest: true, pitch: null }
  ]
  const filtered = filterTrebleNotes(notes)
  const collected = waterfallCoverage(notes)
  check(
    'treble-only filter keeps G-clef notes and rejects bass/other/low fallback notes',
    filtered.map(note => note.index).join(',') === '0,1,5'
    && filtered.every(note => noteClef(note) === 'treble')
    && isTrebleNote(notes[0]) === true
    && isTrebleNote(notes[2]) === false
    && isTrebleNote(notes[4]) === false
    && isTrebleNote(notes[6]) === false
    && isTrebleNote(notes[7]) === false
    && collected.total === 8
    && collected.treble === 3
    && collected.bass === 4
    && collected.other === 1,
    `notes=${filtered.map(note => note.index).join(',')} coverage=${JSON.stringify(collected)}`
  )

  const targets = buildPracticeTargets(filtered)
  const range = waterfallLaneRange(targets)
  const blackRatio = WATERFALL_BLACK_KEY_WIDTH_RATIO
  const near = (value, expected) => Math.abs(value - expected) < 1e-9
  const whiteLanes = range.lanes.filter(lane => !lane.black)
  const blackLanes = range.lanes.filter(lane => lane.black)
  check(
    'real piano geometry gives equal white keys and narrower centered black keys',
    targets.length === 3
    && targets.map(target => target.onset).join(',') === '0,1,2'
    && range.minMidi === 72
    && range.maxMidi === 76
    && range.startWhiteMidi === 72
    && range.endWhiteMidi === 76
    && range.whiteCount === 3
    && range.lanes.length === 5
    && range.lanes.map(lane => lane.midi).join(',') === '72,73,74,75,76'
    && range.lanes.map(lane => lane.label).join(',') === 'C5,C#5,D5,D#5,E5'
    && range.lanes.map(lane => lane.black).join(',') === 'false,true,false,true,false'
    && whiteLanes.map(lane => lane.left).join(',') === '0,1,2'
    && whiteLanes.every(lane => lane.width === 1 && lane.whiteIndex === lane.left)
    && blackLanes.length === 2
    && blackLanes[0].left === 1 - blackRatio / 2
    && blackLanes[0].width === blackRatio
    && blackLanes[0].whiteIndex === 1
    && blackLanes[1].left === 2 - blackRatio / 2
    && blackLanes[1].width === blackRatio
    && blackLanes[1].whiteIndex === 2
    && blackRatio > 0.4 && blackRatio < 0.8
    && isWhiteKeyMidi(60) === true
    && isBlackKeyMidi(61) === true
    && isWhiteKeyMidi(61) === false
    && isBlackKeyMidi(60) === false
    && range.lanes.every((lane, index) => lane.index === index)
    && waterfallLaneForMidi(range, 73)?.black === true
    && waterfallLaneForMidi(range, 48) === null,
    `targets=${targets.length} white=${range.whiteCount} lanes=${range.lanes.map(lane => `${lane.label}:${lane.left.toFixed(3)}+${lane.width.toFixed(2)}`).join(' ')}`
  )

  const edgeRange = waterfallLaneRange([
    { lead: 0, indices: [0], pitches: [73], hands: [{ hand: 0, lead: 0, pitches: [73] }], label: 'C#5', onset: 0 }
  ])
  check(
    'edge black target still includes adjacent white keys for real-key centering',
    edgeRange.startWhiteMidi === 72
    && edgeRange.endWhiteMidi === 74
    && edgeRange.whiteCount === 2
    && edgeRange.lanes.map(lane => lane.midi).join(',') === '72,73,74'
    && near(edgeRange.lanes[1].left, 1 - blackRatio / 2)
    && edgeRange.lanes[1].whiteIndex === 1,
    `start=${edgeRange.startWhiteMidi} end=${edgeRange.endWhiteMidi} white=${edgeRange.whiteCount} lanes=${edgeRange.lanes.map(lane => `${lane.midi}:${lane.left.toFixed(3)}`).join(' ')}`
  )

  const emptyRange = waterfallLaneRange([])
  check(
    'empty target list yields no lanes',
    emptyRange.lanes.length === 0
    && emptyRange.whiteCount === 0
    && emptyRange.minMidi === 60
    && emptyRange.maxMidi === 60,
    JSON.stringify(emptyRange)
  )

  // ---- Falling notes (chords share onset/duration) ----
  const chordTargets = [
    {
      lead: 0,
      indices: [0, 1],
      pitches: [72, 76],
      hands: [{ hand: 0, lead: 0, pitches: [72, 76] }],
      label: 'C5 · E5',
      onset: 0
    },
    {
      lead: 2,
      indices: [2],
      pitches: [74],
      hands: [{ hand: 0, lead: 2, pitches: [74] }],
      label: 'D5',
      onset: 2
    }
  ]
  const falling = buildWaterfallNotes(chordTargets)
  check(
    'falling notes preserve chords and derive durations from next onset',
    falling.length === 3
    && falling.map(note => note.id).join(',') === '0:72,0:76,1:74'
    && falling.map(note => note.midi).join(',') === '72,76,74'
    && falling.map(note => note.onset).join(',') === '0,0,2'
    && falling.every(note => note.targetIndex >= 0)
    && falling[0].duration === 2
    && falling[1].duration === 2
    && falling[2].duration === 1
    && falling.map(note => note.label).join(',') === 'C5,E5,D5',
    falling.map(note => `${note.id}@${note.onset}x${note.duration}`).join(' ')
  )

  // ---- Horizontal zoom/pan metrics ----
  const base = waterfallViewMetrics({ whiteCount: 4, containerWidth: 500, zoom: 1, panX: 0 })
  const zoomed = waterfallViewMetrics({ whiteCount: 4, containerWidth: 500, zoom: 2, panX: 0 })
  const panned = waterfallViewMetrics({ whiteCount: 4, containerWidth: 500, zoom: 2, panX: 9999 })
  check(
    'default view fits white-key span to container and zoom/pan clamp with keyboard alignment range',
    base.whiteWidth === 125
    && base.trackWidth === 500
    && base.offsetX === 0
    && base.maxPan === 500 * WATERFALL_PAN_FRACTION
    && zoomed.whiteWidth === 250
    && zoomed.trackWidth === 1000
    && zoomed.offsetX === -250
    && zoomed.maxPan === 425
    && panned.panX === 425
    && panned.offsetX === -250 + 425
    && clampWaterfallZoom(0.01) === WATERFALL_ZOOM_MIN
    && clampWaterfallZoom(99) === WATERFALL_ZOOM_MAX
    && clampWaterfallZoom(Number.NaN) === 1
    && clampWaterfallPan(10, 4) === 4
    && clampWaterfallPan(-10, 4) === -4
    && clampWaterfallPan(Number.NaN, 4) === 0,
    `base=${base.whiteWidth}/${base.maxPan} zoom=${zoomed.whiteWidth}/${zoomed.maxPan}/${zoomed.offsetX} pan=${panned.panX}`
  )

  const geometry = { whiteCount: 4, containerWidth: 500 }
  let viewState = defaultWaterfallView()
  viewState = nudgeWaterfallZoom(viewState, 0.25, geometry)
  viewState = nudgeWaterfallPan(viewState, 100, geometry)
  const wideState = nudgeWaterfallPan(viewState, 300, geometry)
  const zoomedOut = setWaterfallZoom(wideState, 0.5, geometry)
  const pannedBack = setWaterfallPan(zoomState(viewState), 0, geometry)
  check(
    'view helpers update zoom/pan and clamp stale pan after zooming out',
    viewState.zoom === 1.25
    && viewState.panX === 100
    && wideState.panX === 237.5
    && zoomedOut.zoom === 0.5
    && zoomedOut.panX === 50
    && pannedBack.panX === 0
    && pannedBack.zoom === 1.25,
    `state=${JSON.stringify(viewState)} wide=${JSON.stringify(wideState)} zoomedOut=${JSON.stringify(zoomedOut)} back=${JSON.stringify(pannedBack)}`
  )

  const zeroWidth = waterfallViewMetrics({ whiteCount: 4, containerWidth: 0, zoom: 1, panX: 0 })
  check(
    'zero-width container stays finite',
    zeroWidth.whiteWidth === 0 && zeroWidth.trackWidth === 0 && zeroWidth.offsetX === 0 && zeroWidth.maxPan === 0,
    JSON.stringify(zeroWidth)
  )

  // ---- Preview/start/freeze/advance helpers ----
  check(
    'preview and start beats give full lookahead before current onset',
    waterfallPreviewBeat(chordTargets) === -WATERFALL_LOOKAHEAD_BEATS * 0.35
    && waterfallStartBeat(0, 0) === -WATERFALL_LOOKAHEAD_BEATS
    && waterfallStartBeat(4, 0) === 4 - WATERFALL_LOOKAHEAD_BEATS
    && waterfallStartBeat(null, 2) === 2 - WATERFALL_LOOKAHEAD_BEATS
  )

  let beat = waterfallStartBeat(0, 0)
  beat = waterfallAdvanceBeat({ beat, deltaSeconds: 0.5, bpm: 120, currentOnset: 0, wrongPitches: [] })
  const beforeCap = beat
  beat = waterfallAdvanceBeat({ beat, deltaSeconds: 5, bpm: 120, currentOnset: 0, wrongPitches: [] })
  const atCap = beat
  const cappedAgain = waterfallAdvanceBeat({ beat, deltaSeconds: 1, bpm: 120, currentOnset: 0, wrongPitches: [] })
  const wrongStall = waterfallAdvanceBeat({ beat: -1, deltaSeconds: 1, bpm: 120, currentOnset: 0, wrongPitches: [74] })
  check(
    'beat advances at BPM, stops exactly at current onset, and stalls on wrong pitches',
    beforeCap === -1
    && atCap === 0
    && cappedAgain === 0
    && wrongStall === -1
    && waterfallAdvanceBeat({ beat: -1, deltaSeconds: 1, bpm: 0, currentOnset: 0, wrongPitches: [] }) === -1,
    `before=${beforeCap} cap=${atCap} again=${cappedAgain} wrong=${wrongStall}`
  )

  check(
    'freeze reasons distinguish wrong presses, waiting at line, and inactive phases',
    waterfallFreezeReason({ listening: false, visualBeat: 0, currentOnset: 0, wrongPitches: [] }) === null
    && waterfallFreezeReason({ listening: true, visualBeat: -1, currentOnset: 0, wrongPitches: [] }) === null
    && waterfallFreezeReason({ listening: true, visualBeat: 0, currentOnset: 0, wrongPitches: [] }) === 'waiting'
    && waterfallFreezeReason({ listening: true, visualBeat: -1, currentOnset: 0, wrongPitches: [74] }) === 'wrong'
    && waterfallFreezeReason({ listening: true, visualBeat: -1, currentOnset: null, wrongPitches: [] }) === null
  )

  // ---- PracticeTracker miss-freeze/resume flow ----
  const trackerTargets = [
    { lead: 0, indices: [0], pitches: [72], hands: [{ hand: 0, lead: 0, pitches: [72] }], label: 'C5', onset: 0 },
    { lead: 1, indices: [1], pitches: [74], hands: [{ hand: 0, lead: 1, pitches: [74] }], label: 'D5', onset: 1 }
  ]
  const tracker = new PracticeTracker(trackerTargets)
  const frame = (midi, at) => ({
    frequency: frequencyForMidi(midi),
    clarity: 1,
    rms: 0.05,
    at
  })
  let snapshot = tracker.state()
  let visualBeat = waterfallStartBeat(snapshot.current?.onset ?? null, trackerTargets[0].onset)
  let listening = true
  let elapsed = 0
  while (visualBeat < 0 && elapsed < 100) {
    visualBeat = waterfallAdvanceBeat({
      beat: visualBeat,
      deltaSeconds: 0.05,
      bpm: 120,
      currentOnset: snapshot.current?.onset ?? null,
      wrongPitches: snapshot.wrongPitches
    })
    elapsed += 1
  }
  const waitFreeze = waterfallFreezeReason({
    listening,
    visualBeat,
    currentOnset: snapshot.current?.onset ?? null,
    wrongPitches: snapshot.wrongPitches
  })
  tracker.push(frame(74, 100))
  snapshot = tracker.push(frame(74, 140))
  const frozenBeat = waterfallAdvanceBeat({
    beat: visualBeat,
    deltaSeconds: 1,
    bpm: 120,
    currentOnset: snapshot.current?.onset ?? null,
    wrongPitches: snapshot.wrongPitches
  })
  const wrongFreeze = waterfallFreezeReason({
    listening,
    visualBeat: frozenBeat,
    currentOnset: snapshot.current?.onset ?? null,
    wrongPitches: snapshot.wrongPitches
  })
  const wrongPosition = snapshot.position
  const wrongLabel = snapshot.current?.label
  const wrongPitchesAfterWrong = [...snapshot.wrongPitches]
  tracker.push(frame(72, 200))
  snapshot = tracker.push(frame(72, 240))
  const nextBeat = waterfallStartBeat(snapshot.current?.onset ?? null, trackerTargets[0].onset)
  const resumedBeat = waterfallAdvanceBeat({
    beat: nextBeat,
    deltaSeconds: 0.5,
    bpm: 120,
    currentOnset: snapshot.current?.onset ?? null,
    wrongPitches: snapshot.wrongPitches
  })
  const resumedFreeze = waterfallFreezeReason({
    listening,
    visualBeat: resumedBeat,
    currentOnset: snapshot.current?.onset ?? null,
    wrongPitches: snapshot.wrongPitches
  })
  check(
    'waterfall freezes at missed line and on wrong key, then resumes after correct key',
    waitFreeze === 'waiting'
    && wrongPosition === 0
    && wrongLabel === 'C5'
    && wrongPitchesAfterWrong.join(',') === '74'
    && frozenBeat === visualBeat
    && wrongFreeze === 'wrong'
    && snapshot.position === 1
    && snapshot.current?.label === 'D5'
    && snapshot.wrongPitches.length === 0
    && nextBeat === 1 - WATERFALL_LOOKAHEAD_BEATS
    && resumedBeat === nextBeat + 1
    && resumedFreeze === null,
    `wait=${waitFreeze} wrong=${wrongFreeze} beat=${frozenBeat} next=${snapshot.position}/${snapshot.current?.label} resumed=${resumedBeat}`
  )
} catch (error) {
  check('waterfall pure checks run without throwing', false, error instanceof Error ? error.stack ?? error.message : String(error))
}

const report = {
  ok: checks.every(entry => entry.ok),
  checks,
  generatedAt: new Date().toISOString()
}
fs.writeFileSync(path.join(outDir, 'waterfall.run.json'), `${JSON.stringify(report, null, 2)}\n`)
console.log(`checks ${checks.filter(entry => entry.ok).length}/${checks.length}`)
console.log(`report ${path.relative(root, path.join(outDir, 'waterfall.run.json'))}`)
process.exit(report.ok ? 0 : 1)

function zoomState(state) {
  return { zoom: state.zoom, panX: state.panX }
}
