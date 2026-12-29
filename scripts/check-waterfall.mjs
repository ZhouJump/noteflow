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
  waterfallInJudgmentZone,
  waterfallLaneForMidi,
  waterfallLaneRange,
  waterfallNoteHeight,
  waterfallNoteLeft,
  waterfallNoteWidth,
  waterfallPreviewBeat,
  waterfallStartBeat,
  waterfallViewMetrics,
  waterfallViewStorageKey,
  sanitizeStoredWaterfallView,
  WATERFALL_BLACK_KEY_WIDTH_RATIO,
  WATERFALL_JUDGMENT_WINDOW_BEATS,
  WATERFALL_LOOKAHEAD_BEATS,
  WATERFALL_NOTE_HORIZONTAL_INSET_RATIO,
  WATERFALL_PAN_FRACTION,
  WATERFALL_VIEW_STORAGE_PREFIX,
  WATERFALL_ZOOM_MAX,
  WATERFALL_ZOOM_MIN
} = await import('../app/lib/waterfall.ts')
const {
  PracticeTracker,
  buildPracticeTargets,
  frequencyForMidi
} = await import('../app/lib/audio/practice.ts')
const { parseMidiMessage } = await import('../app/lib/audio/midi.ts')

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

  const inset = WATERFALL_NOTE_HORIZONTAL_INSET_RATIO
  const sampleWhiteWidth = 130
  const sampleWhiteLane = whiteLanes[0]
  const sampleBlackLane = blackLanes[0]
  const whiteNoteLeft = waterfallNoteLeft(sampleWhiteLane, sampleWhiteWidth)
  const whiteNoteWidth = waterfallNoteWidth(sampleWhiteLane, sampleWhiteWidth)
  const whiteNoteRight = whiteNoteLeft + whiteNoteWidth
  const blackNoteLeft = waterfallNoteLeft(sampleBlackLane, sampleWhiteWidth)
  const blackNoteWidth = waterfallNoteWidth(sampleBlackLane, sampleWhiteWidth)
  const blackNoteRight = blackNoteLeft + blackNoteWidth
  const blackGeomLeft = sampleBlackLane.left * sampleWhiteWidth
  const blackGeomRight = (sampleBlackLane.left + sampleBlackLane.width) * sampleWhiteWidth
  check(
    'white notes fit symmetrically between lane lines and black notes stay centered on the boundary',
    near(whiteNoteLeft, sampleWhiteWidth * inset)
    && near(sampleWhiteWidth - whiteNoteRight, sampleWhiteWidth * inset)
    && near(whiteNoteLeft + whiteNoteWidth / 2, sampleWhiteWidth / 2)
    && near(whiteNoteWidth, sampleWhiteWidth * (1 - 2 * inset))
    && near(blackNoteLeft - blackGeomLeft, blackGeomRight - blackNoteRight)
    && near(blackNoteLeft - blackGeomLeft, sampleBlackLane.width * sampleWhiteWidth * inset)
    && near(blackNoteLeft + blackNoteWidth / 2, sampleBlackLane.whiteIndex * sampleWhiteWidth)
    && blackNoteWidth < whiteNoteWidth,
    `white=${whiteNoteLeft.toFixed(2)}+${whiteNoteWidth.toFixed(2)} gaps=${(whiteNoteLeft).toFixed(2)}/${(sampleWhiteWidth - whiteNoteRight).toFixed(2)} black=${blackNoteLeft.toFixed(2)}+${blackNoteWidth.toFixed(2)} center=${(blackNoteLeft + blackNoteWidth / 2).toFixed(2)}`
  )

  check(
    'falling block height is proportional to real note duration beats',
    waterfallNoteHeight(0.5, 788) === 197
    && waterfallNoteHeight(1, 788) === 394
    && waterfallNoteHeight(2, 788) === 788
    && waterfallNoteHeight(4, 788) === 2 * waterfallNoteHeight(2, 788)
    && waterfallNoteHeight(0, 788) === 0
    && waterfallNoteHeight(Number.NaN, 788) === 0,
    `0.5=${waterfallNoteHeight(0.5, 788)} 1=${waterfallNoteHeight(1, 788)} 2=${waterfallNoteHeight(2, 788)} 4=${waterfallNoteHeight(4, 788)}`
  )

  const durationNotes = [
    { ...makeNote(20, 'C', 5, 1, 'treble', 0), type: 'quarter', dots: 0 },
    { ...makeNote(21, 'D', 5, 1, 'treble', 1), type: 'half', dots: 0 },
    { ...makeNote(22, 'E', 5, 1, 'treble', 2), type: 'quarter', dots: 1 },
    { ...makeNote(23, 'F', 5, 1, 'treble', 2.75), type: 'eighth', dots: 0 }
  ]
  const durationTargets = buildPracticeTargets(durationNotes)
  check(
    'practice targets carry actual note durations from MusicXML type and dots',
    durationTargets.map(target => target.duration).join(',') === '1,2,1.5,0.5',
    durationTargets.map(target => `${target.label}:${target.duration}`).join(' ')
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
      onset: 0,
      duration: 1.5
    },
    {
      lead: 2,
      indices: [2],
      pitches: [74],
      hands: [{ hand: 0, lead: 2, pitches: [74] }],
      label: 'D5',
      onset: 2,
      duration: 0.25
    }
  ]
  const falling = buildWaterfallNotes(chordTargets)
  check(
    'falling notes preserve chords and use actual target durations',
    falling.length === 3
    && falling.map(note => note.id).join(',') === '0:72,0:76,1:74'
    && falling.map(note => note.midi).join(',') === '72,76,74'
    && falling.map(note => note.onset).join(',') === '0,0,2'
    && falling.every(note => note.targetIndex >= 0)
    && falling[0].duration === 1.5
    && falling[1].duration === 1.5
    && falling[2].duration === 0.25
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

  check(
    'session view persistence key and sanitizer keep valid per-score zoom/pan only',
    waterfallViewStorageKey('score-123') === `${WATERFALL_VIEW_STORAGE_PREFIX}score-123`
    && waterfallViewStorageKey('  ') === `${WATERFALL_VIEW_STORAGE_PREFIX}score`
    && JSON.stringify(sanitizeStoredWaterfallView({ zoom: 2.5, panX: -64 })) === '{"zoom":2.5,"panX":-64}'
    && sanitizeStoredWaterfallView({ zoom: 99, panX: 12 })?.zoom === WATERFALL_ZOOM_MAX
    && sanitizeStoredWaterfallView({ zoom: 0.01, panX: 12 })?.zoom === WATERFALL_ZOOM_MIN
    && sanitizeStoredWaterfallView({ zoom: Number.NaN, panX: 0 }) === null
    && sanitizeStoredWaterfallView({ zoom: 1, panX: 'x' }) === null
    && sanitizeStoredWaterfallView(null) === null
    && sanitizeStoredWaterfallView('bad') === null,
    `key=${waterfallViewStorageKey('score-123')} parsed=${JSON.stringify(sanitizeStoredWaterfallView({ zoom: 2.5, panX: -64 }))}`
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

  let timelineBeat = waterfallStartBeat(0, 0)
  for (let stepIndex = 0; stepIndex < 40; stepIndex += 1) {
    timelineBeat = waterfallAdvanceBeat({
      beat: timelineBeat,
      deltaSeconds: 0.05,
      bpm: 120,
      currentOnset: 0,
      wrongPitches: []
    })
  }
  const atLineBeat = timelineBeat
  const wrongHoldBeat = waterfallAdvanceBeat({
    beat: atLineBeat,
    deltaSeconds: 1,
    bpm: 120,
    currentOnset: 0,
    wrongPitches: [74]
  })
  const afterAdvanceBeat = waterfallAdvanceBeat({
    beat: atLineBeat,
    deltaSeconds: 0.25,
    bpm: 120,
    currentOnset: 1,
    wrongPitches: []
  })
  const earlyAdvanceBeat = waterfallAdvanceBeat({
    beat: 0.25,
    deltaSeconds: 0.1,
    bpm: 120,
    currentOnset: 1,
    wrongPitches: []
  })
  check(
    'judgment zone opens only near the bottom edge and stays open at/after the hit point',
    WATERFALL_JUDGMENT_WINDOW_BEATS > 0
    && waterfallInJudgmentZone(-2, 0) === false
    && waterfallInJudgmentZone(0 - WATERFALL_JUDGMENT_WINDOW_BEATS - 0.01, 0) === false
    && waterfallInJudgmentZone(0 - WATERFALL_JUDGMENT_WINDOW_BEATS, 0) === true
    && waterfallInJudgmentZone(-0.1, 0) === true
    && waterfallInJudgmentZone(0, 0) === true
    && waterfallInJudgmentZone(0.5, 0) === true
    && waterfallInJudgmentZone(-0.5, null) === false,
    `window=${WATERFALL_JUDGMENT_WINDOW_BEATS} early=${waterfallInJudgmentZone(-2, 0)} edge=${waterfallInJudgmentZone(-WATERFALL_JUDGMENT_WINDOW_BEATS, 0)} bottom=${waterfallInJudgmentZone(0, 0)}`
  )

  check(
    'waterfall timeline advances continuously across target changes without resetting or jumping',
    atLineBeat === 0
    && wrongHoldBeat === 0
    && afterAdvanceBeat === 0.5
    && afterAdvanceBeat > atLineBeat
    && 1 - afterAdvanceBeat < 1 - atLineBeat
    && earlyAdvanceBeat === 0.45,
    `line=${atLineBeat} wrongHold=${wrongHoldBeat} next=${afterAdvanceBeat} early=${earlyAdvanceBeat}`
  )

  check(
    'freeze reasons distinguish wrong presses, waiting at line, and inactive phases',
    waterfallFreezeReason({ listening: false, visualBeat: 0, currentOnset: 0, wrongPitches: [] }) === null
    && waterfallFreezeReason({ listening: true, visualBeat: -1, currentOnset: 0, wrongPitches: [] }) === null
    && waterfallFreezeReason({ listening: true, visualBeat: 0, currentOnset: 0, wrongPitches: [] }) === 'waiting'
    && waterfallFreezeReason({ listening: true, visualBeat: -1, currentOnset: 0, wrongPitches: [74] }) === 'wrong'
    && waterfallFreezeReason({ listening: true, visualBeat: -1, currentOnset: null, wrongPitches: [] }) === null
  )

  // ---- MIDI message parsing / discrete key behavior ----
  check(
    'MIDI parser handles note-on, note-off, velocity-0 note-off and realtime messages',
    parseMidiMessage([0x90, 60, 100])?.type === 'on'
    && parseMidiMessage([0x90, 60, 100])?.midi === 60
    && parseMidiMessage([0x80, 60, 0])?.type === 'off'
    && parseMidiMessage([0x90, 60, 0])?.type === 'off'
    && parseMidiMessage([0x91, 72, 64])?.type === 'on'
    && parseMidiMessage([0xfe]) === null
    && parseMidiMessage([0xb0, 7, 100]) === null
  )

  const midiFrame = (midi, at, keyOnset = false) => ({
    frequency: frequencyForMidi(midi),
    clarity: 1,
    rms: 0.05,
    at,
    midi,
    keyOnset
  })
  const releaseFrame = at => ({ frequency: null, clarity: 0, rms: 0, at })
  const repeatedTargets = [
    { lead: 0, indices: [0], pitches: [72], hands: [{ hand: 0, lead: 0, pitches: [72] }], label: 'C5', onset: 0 },
    { lead: 1, indices: [1], pitches: [72], hands: [{ hand: 0, lead: 1, pitches: [72] }], label: 'C5', onset: 1 }
  ]
  const repeated = new PracticeTracker(repeatedTargets)
  repeated.push(midiFrame(72, 100, true))
  const firstRepeat = repeated.push(midiFrame(72, 130))
  repeated.push(releaseFrame(160))
  repeated.push(midiFrame(72, 190, true))
  const secondRepeat = repeated.push(midiFrame(72, 220))
  check(
    'MIDI repeated same pitch advances twice when release frame re-arms the tracker',
    firstRepeat.position === 1
    && firstRepeat.outcome === 'matched'
    && secondRepeat.position === 2
    && secondRepeat.done === true,
    `first=${firstRepeat.position}/${firstRepeat.outcome} second=${secondRepeat.position}/${secondRepeat.outcome} done=${secondRepeat.done}`
  )

  const lowTarget = [
    { lead: 0, indices: [0], pitches: [72], hands: [{ hand: 0, lead: 0, pitches: [72] }], label: 'C5', onset: 0 }
  ]
  const lowTracker = new PracticeTracker(lowTarget)
  lowTracker.push(midiFrame(48, 100, true))
  const lowWrong = lowTracker.push(midiFrame(48, 130))
  const octaveTracker = new PracticeTracker(lowTarget)
  octaveTracker.push(midiFrame(60, 100, true))
  const octaveWrong = octaveTracker.push(midiFrame(60, 130))
  check(
    'MIDI low and wrong-octave keys are recorded as wrong instead of being ignored or octave-matched',
    lowWrong.outcome === 'unmatched'
    && lowWrong.position === 0
    && lowWrong.wrongPitches.join(',') === '48'
    && octaveWrong.outcome === 'unmatched'
    && octaveWrong.position === 0
    && octaveWrong.wrongPitches.join(',') === '60',
    `low=${lowWrong.position}/${lowWrong.outcome}/${lowWrong.wrongPitches.join(',')} octave=${octaveWrong.position}/${octaveWrong.outcome}/${octaveWrong.wrongPitches.join(',')}`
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
