/**
 * Practice hint pure regression: no browser or DOM needed.
 *
 *   node scripts/check-hint.mjs
 *
 * Covers staff C/G markers derived from Verovio staff line coordinates,
 * generated Verovio hint MusicXML and SVG cache/decorate fallback, jianpu C/G
 * degree-cell attachments across keys, wrong/right state transitions in
 * PracticeTracker and practiceHintReason, and above/below placement that
 * never intersects the current row.
 * Report written to reference/artifacts/m10/hint.run.json.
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
  HINT_IDLE_MS,
  buildJianpuHintCells,
  hintIntersectsRow,
  hintStaffReferenceLayout,
  hintStaffReferenceMarkers,
  initialHintIdleBaseline,
  jianpuReferenceAttachments,
  jianpuReferenceDegrees,
  placePracticeHint,
  practiceHintReason,
  updateHintIdleBaseline
} = await import('../app/lib/practiceHint.ts')
const {
  HINT_SVG_CACHE_LIMIT,
  buildHintMusicXml,
  hintMusicXmlKey,
  normalizeHintMidis
} = await import('../app/lib/practiceHintMusicXml.ts')
const {
  clearHintSvgCache,
  decorateHintSvg,
  getCachedHintSvg,
  hintSvgCacheSize,
  rememberHintSvg
} = await import('../app/lib/practiceHintSvg.ts')
const {
  PracticeTracker,
  frequencyForMidi
} = await import('../app/lib/audio/practice.ts')

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outDir = path.join(root, 'reference/artifacts/m10')
fs.mkdirSync(outDir, { recursive: true })

const checks = []
function check(label, ok, detail = '') {
  checks.push({ label, ok, detail })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `（${detail}）` : ''}`)
  return ok
}

try {
  check(
    'hint module imports without DOM or AudioContext',
    typeof globalThis.AudioContext === 'undefined'
    && typeof hintStaffReferenceMarkers === 'function'
    && typeof hintStaffReferenceLayout === 'function'
    && typeof jianpuReferenceAttachments === 'function'
    && typeof buildJianpuHintCells === 'function'
    && typeof placePracticeHint === 'function'
    && typeof buildHintMusicXml === 'function'
    && typeof hintMusicXmlKey === 'function'
  )

  // ---- Staff C/G markers derived from actual Verovio staff geometry ----
  // Sample frame matches a Verovio hint SVG (outer 169x100, nested 3250x1920,
  // page-margin y=60, staff lines 540..1260, startX 1066).
  const staffFrame = {
    outerViewBox: { width: 169, height: 100 },
    innerViewBox: { width: 3250, height: 1920 },
    pageOffsetY: 60,
    staffLineYs: [540, 720, 900, 1080, 1260],
    staffStartX: 1066,
    staffEndX: 3052
  }
  const staffMarkers = hintStaffReferenceMarkers(staffFrame)
  check(
    'staff C/G markers follow real Verovio line/space/ledger positions',
    staffMarkers.length === 4
    && staffMarkers.map(entry => entry.label).join(',') === 'G5,C5,G4,C4'
    && staffMarkers.map(entry => entry.note).join(',') === 'G,C,G,C'
    && staffMarkers.map(entry => entry.y).join(',') === '450,810,1080,1440'
    && staffMarkers.map(entry => entry.stepsBelowTopLine).join(',') === '-1,3,6,10'
    && staffMarkers.map(entry => entry.staffPosition).join(',') === 'space-above,space-3,line-2,ledger-below'
    && staffMarkers[0].y < staffFrame.staffLineYs[0]
    && staffMarkers[1].y === (staffFrame.staffLineYs[1] + staffFrame.staffLineYs[2]) / 2
    && staffMarkers[2].y === staffFrame.staffLineYs[3]
    && staffMarkers[3].y === staffFrame.staffLineYs[4] + 180
    && staffMarkers.every((entry, index) => index === 0 || entry.y > staffMarkers[index - 1].y),
    staffMarkers.map(entry => `${entry.label}@${entry.y}(${entry.staffPosition})=${entry.normalizedY.toFixed(4)}`).join(' ')
  )
  check(
    'staff C/G normalized y positions track outer SVG viewBox',
    Math.abs(staffMarkers[0].normalizedY - 0.266) < 0.001
    && Math.abs(staffMarkers[1].normalizedY - 0.4532) < 0.001
    && Math.abs(staffMarkers[2].normalizedY - 0.5936) < 0.001
    && Math.abs(staffMarkers[3].normalizedY - 0.7808) < 0.001
    && staffMarkers.every(entry => entry.normalizedY > 0 && entry.normalizedY < 1)
    && hintStaffReferenceMarkers({ ...staffFrame, staffLineYs: [540, 720] }).length === 0
  )
  const staffLayout = hintStaffReferenceLayout(staffFrame)
  const markerColumnFraction = staffLayout.length > 0
    ? (staffLayout[0].columnWidth * Math.min(
        staffFrame.outerViewBox.width / staffFrame.innerViewBox.width,
        staffFrame.outerViewBox.height / staffFrame.innerViewBox.height
      )) / staffFrame.outerViewBox.width
    : 1
  check(
    'staff C/G badges stay in a narrow column with connectors to the staff edge',
    staffLayout.length === 4
    && staffLayout.every((entry, index) => entry.connector.x2 === staffFrame.staffStartX
      && entry.connector.y === entry.y
      && entry.connector.x1 < entry.connector.x2
      && entry.connector.x1 === entry.badge.x + entry.badge.width
      && entry.labelBox.y === entry.y
      && entry.labelBox.x > entry.badge.x && entry.labelBox.x < entry.connector.x1
      && entry.endpoint.cx === staffFrame.staffStartX
      && entry.endpoint.cy === entry.y
      && entry.badge.x >= 0
      && entry.badge.x + entry.badge.width <= staffFrame.staffStartX
      && (index === 0 || entry.badge.y > staffLayout[index - 1].badge.y + staffLayout[index - 1].badge.height))
    && markerColumnFraction > 0 && markerColumnFraction < 0.16,
    staffLayout.length === 0
      ? 'no layout'
      : `inner=${Math.round(staffLayout[0].columnWidth)}px fraction=${markerColumnFraction.toFixed(3)} badges=${staffLayout.map(entry => `${Math.round(entry.badge.y)}..${Math.round(entry.badge.y + entry.badge.height)}`).join(' ')}`
  )
  const hintXml = buildHintMusicXml([60, 72, 61], [62, 66])
  check(
    'hint MusicXML is a valid treble-clef 4/4 measure',
    hintXml.startsWith('<?xml version="1.0"')
    && hintXml.includes('<score-partwise version="4.0">')
    && hintXml.includes('<measure number="1">')
    && hintXml.includes('<divisions>1</divisions>')
    && hintXml.includes('<clef><sign>G</sign><line>2</line></clef>')
    && hintXml.includes('<time><beats>4</beats><beat-type>4</beat-type></time>')
    && (hintXml.match(/<note /g) ?? []).length === 5
    && hintXml.includes('</measure>')
    && hintXml.includes('</score-partwise>'),
    `${(hintXml.match(/<note /g) ?? []).length} notes`
  )
  check(
    'hint MusicXML keeps stable target/wrong ids and chord/alter tags',
    ['60', '61', '72'].every(midi => hintXml.includes(`<note id="hint-target-${midi}">`))
    && ['62', '66'].every(midi => hintXml.includes(`<note id="hint-wrong-${midi}">`))
    && (hintXml.match(/<chord\/>/g) ?? []).length === 3
    && hintXml.includes('<step>C</step><alter>1</alter><octave>4</octave>')
    && hintXml.includes('<accidental>sharp</accidental>')
    && hintXml.includes('<step>D</step><alter>0</alter><octave>4</octave>')
  )
  const targetOnlyXml = buildHintMusicXml([72], [])
  const emptyHintXml = buildHintMusicXml([], [])
  check(
    'hint MusicXML handles target-only and empty fallbacks',
    (targetOnlyXml.match(/<note /g) ?? []).length === 1
    && targetOnlyXml.includes('<note id="hint-target-72">')
    && !targetOnlyXml.includes('hint-wrong-')
    && targetOnlyXml.includes('<forward><duration>3</duration></forward>')
    && emptyHintXml.includes('<note id="hint-rest-0"><rest/>')
    && emptyHintXml.includes('<duration>4</duration>'),
    `target-only=${(targetOnlyXml.match(/<note /g) ?? []).length} / empty-ok=${emptyHintXml.includes('<rest/>')}`
  )
  check(
    'hint cache key is stable and order/duplicate independent',
    normalizeHintMidis([72, 60, 72, NaN, Infinity, 200]).join(',') === '60,72'
    && hintMusicXmlKey([72, 60, 60], [66, 62, 62]) === hintMusicXmlKey([60, 72], [62, 66])
    && hintMusicXmlKey([60, 72], [62, 66]) !== hintMusicXmlKey([60, 72], [62, 65])
    && HINT_SVG_CACHE_LIMIT === 24,
    `${hintMusicXmlKey([60, 72], [62, 66])} / limit=${HINT_SVG_CACHE_LIMIT}`
  )
  check(
    'hint SVG cache is bounded and decoration falls back without DOM',
    (() => {
      clearHintSvgCache()
      for (let index = 0; index < HINT_SVG_CACHE_LIMIT + 2; index += 1) {
        rememberHintSvg(`k-${index}`, `<svg data-index="${index}"/>`)
      }
      const bounded = hintSvgCacheSize() === HINT_SVG_CACHE_LIMIT
      const oldestEvicted = getCachedHintSvg('k-0') === null
      const newestKept = getCachedHintSvg(`k-${HINT_SVG_CACHE_LIMIT + 1}`) !== null
      clearHintSvgCache()
      const raw = decorateHintSvg('<svg id="raw"/>', [60], [62])
      return bounded && oldestEvicted && newestKept && raw === '<svg id="raw"/>'
    })()
  )

  // ---- Jianpu C/G degrees per key ----
  const cMajor = jianpuReferenceDegrees(0)
  const gMajor = jianpuReferenceDegrees(1)
  const fMajor = jianpuReferenceDegrees(-1)
  check(
    'jianpu reference degrees follow key signatures',
    cMajor.c?.degree === 1 && cMajor.g?.degree === 5
    && gMajor.c?.degree === 4 && gMajor.g?.degree === 1
    && fMajor.c?.degree === 5 && fMajor.g?.degree === 2,
    `C:${cMajor.c?.degree}/${cMajor.g?.degree} G:${gMajor.c?.degree}/${gMajor.g?.degree} F:${fMajor.c?.degree}/${fMajor.g?.degree}`
  )
  const cCells = buildJianpuHintCells([72, 60], [62], 0)
  check(
    'C major row marks C=1 G=5 and target/wrong cells',
    cCells.length === 7
    && cCells[0].c === true && cCells[0].g === false
    && cCells[4].g === true && cCells[4].c === false
    && cCells[0].targets.some(note => note.midi === 72 && note.dotsAbove === 1 && note.accidental === '')
    && cCells[0].targets.some(note => note.midi === 60 && note.dotsAbove === 0)
    && cCells[1].wrongs.some(note => note.midi === 62 && note.label === 'D4')
  )
  const gCells = buildJianpuHintCells([72], [], 1)
  check(
    'G major row marks C=4 G=1',
    gCells[0].g === true && gCells[3].c === true
    && gCells.every((cell, index) => index === 0 || index === 3 || (!cell.c && !cell.g))
  )
  const cAttachments = jianpuReferenceAttachments(0)
  const gAttachments = jianpuReferenceAttachments(1)
  const fAttachments = jianpuReferenceAttachments(-1)
  check(
    'jianpu C/G markers attach to their matching degree cells',
    cAttachments.map(entry => `${entry.note}${entry.degree}#${entry.cellIndex}`).join(',') === 'C1#0,G5#4'
    && gAttachments.map(entry => `${entry.note}${entry.degree}#${entry.cellIndex}`).join(',') === 'C4#3,G1#0'
    && fAttachments.map(entry => `${entry.note}${entry.degree}#${entry.cellIndex}`).join(',') === 'C5#4,G2#1'
    && [...cAttachments, ...gAttachments, ...fAttachments].every(entry => entry.cellIndex === entry.degree - 1)
    && cCells[0].c === true && cCells[0].g === false
    && cCells[4].g === true && cCells[4].c === false
    && gCells[0].g === true && gCells[3].c === true
    && gCells.filter(cell => cell.c || cell.g).map(cell => cell.degree).join(',') === '1,4',
    `${cAttachments.map(entry => `${entry.note}→${entry.degree}@${entry.cellIndex}`).join(' ')} | ${gAttachments.map(entry => `${entry.note}→${entry.degree}@${entry.cellIndex}`).join(' ')}`
  )

  // ---- Hint reason state transitions ----
  const now = 10_000
  check(
    'wrong pitch shows immediately',
    practiceHintReason({
      phase: 'listening', wrongPitches: [62], activityAt: now - 50, listeningSince: now - 5000, now
    }) === 'wrong'
  )
  check(
    'idle hint waits 2 seconds without input',
    practiceHintReason({
      phase: 'listening', wrongPitches: [], activityAt: now - 100, listeningSince: now - 5000, now
    }) === null
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [],
      activityAt: now - HINT_IDLE_MS + 1,
      listeningSince: now - 5000,
      now
    }) === null
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [],
      activityAt: now - HINT_IDLE_MS,
      listeningSince: now - 5000,
      now
    }) === 'idle'
  )
  check(
    'listening baseline and correct hit reset idle timer',
    practiceHintReason({
      phase: 'listening', wrongPitches: [], activityAt: null, listeningSince: now - 1000, now
    }) === null
    && practiceHintReason({
      phase: 'listening', wrongPitches: [], activityAt: null, listeningSince: now - HINT_IDLE_MS, now
    }) === 'idle'
    && practiceHintReason({
      phase: 'listening', wrongPitches: [], activityAt: now, listeningSince: null, now
    }) === null
  )
  check(
    'non-listening phases hide hint even with wrong notes',
    ['idle', 'starting', 'paused', 'error'].every(phase => practiceHintReason({
      phase, wrongPitches: [62], activityAt: now - 50, listeningSince: now - 5000, now
    }) === null)
  )

  // ---- Idle baseline reducer: unrelated snapshot updates must not reset idle ----
  const idleStart = 1_000
  const silentSnapshot = {
    phase: 'listening', position: 0, matched: 0, octaveMatches: 0, activityAt: null
  }
  let baselineState = updateHintIdleBaseline(initialHintIdleBaseline(), silentSnapshot, idleStart)
  const baselineStarted = baselineState.listeningSince
  const staleState = updateHintIdleBaseline(
    baselineState,
    { ...silentSnapshot, stale: true, outcome: 'quiet' },
    idleStart + 2_500
  )
  const staleAt4State = updateHintIdleBaseline(
    staleState,
    { ...silentSnapshot, stale: true, outcome: 'idle', wrongPitches: [] },
    idleStart + 4_000
  )
  const wrongListState = updateHintIdleBaseline(
    staleAt4State,
    { ...silentSnapshot, wrongPitches: [62] },
    idleStart + 4_300
  )
  check(
    'silent snapshot updates preserve baseline and idle stays visible after 2s',
    baselineStarted === idleStart
    && staleState.listeningSince === idleStart
    && staleAt4State.listeningSince === idleStart
    && wrongListState.listeningSince === idleStart
    && practiceHintReason({
      phase: 'listening', wrongPitches: [], activityAt: null, listeningSince: staleAt4State.listeningSince, now: idleStart + 1_999
    }) === null
    && practiceHintReason({
      phase: 'listening', wrongPitches: [], activityAt: null, listeningSince: baselineState.listeningSince, now: idleStart + 2_000
    }) === 'idle'
    && practiceHintReason({
      phase: 'listening', wrongPitches: [], activityAt: null, listeningSince: staleState.listeningSince, now: idleStart + 2_500
    }) === 'idle'
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [],
      activityAt: null,
      listeningSince: staleAt4State.listeningSince,
      now: idleStart + 4_000
    }) === 'idle'
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [62],
      activityAt: null,
      listeningSince: wrongListState.listeningSince,
      now: idleStart + 4_300
    }) === 'wrong'
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [],
      activityAt: null,
      listeningSince: wrongListState.listeningSince,
      now: idleStart + 5_200
    }) === 'idle',
    `baseline=${baselineStarted} stale=${staleState.listeningSince} at4s=${staleAt4State.listeningSince}`
  )
  const activityAt5 = idleStart + 5_000
  const activeState = updateHintIdleBaseline(
    wrongListState,
    { ...silentSnapshot, activityAt: activityAt5, wrongPitches: [] },
    activityAt5
  )
  const activeStaleState = updateHintIdleBaseline(
    activeState,
    { ...silentSnapshot, activityAt: activityAt5, stale: true },
    activityAt5 + 1_000
  )
  check(
    'new input activity resets idle timer and hides until 2s after activity',
    activeState.listeningSince === activityAt5
    && activeStaleState.listeningSince === activityAt5
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [],
      activityAt: activeState.activityAt,
      listeningSince: activeState.listeningSince,
      now: activityAt5 + 1_900
    }) === null
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [],
      activityAt: activeStaleState.activityAt,
      listeningSince: activeStaleState.listeningSince,
      now: activityAt5 + 2_000
    }) === 'idle',
    `activity=${activeState.activityAt} baseline=${activeState.listeningSince}`
  )
  const progressAt = activityAt5 + 3_000
  const progressState = updateHintIdleBaseline(
    activeStaleState,
    { ...silentSnapshot, position: 1, matched: 1, activityAt: progressAt, wrongPitches: [] },
    progressAt
  )
  const progressNullActivityState = updateHintIdleBaseline(
    progressState,
    { ...silentSnapshot, position: 1, matched: 1, activityAt: null },
    progressAt + 500
  )
  check(
    'correct progress resets baseline and clears wrong override',
    progressState.listeningSince === progressAt
    && progressState.matched === 1
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [],
      activityAt: progressState.activityAt,
      listeningSince: progressState.listeningSince,
      now: progressAt + 1_000
    }) === null
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [],
      activityAt: progressState.activityAt,
      listeningSince: progressState.listeningSince,
      now: progressAt + 2_000
    }) === 'idle'
    && progressNullActivityState.listeningSince === progressAt + 500
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [],
      activityAt: null,
      listeningSince: progressNullActivityState.listeningSince,
      now: progressAt + 1_500
    }) === null,
    `progress=${progressState.listeningSince} nullActivity=${progressNullActivityState.listeningSince}`
  )
  const pausedState = updateHintIdleBaseline(
    progressState,
    { ...silentSnapshot, phase: 'paused', position: 1, matched: 1, activityAt: null },
    progressAt + 2_500
  )
  const resumedState = updateHintIdleBaseline(
    pausedState,
    { ...silentSnapshot, phase: 'listening', position: 1, matched: 1, activityAt: null },
    progressAt + 3_000
  )
  const resetFromActivity = updateHintIdleBaseline(
    activeState,
    { ...silentSnapshot, activityAt: null },
    activityAt5 + 2_400
  )
  const wrongOverrideReason = practiceHintReason({
    phase: 'listening',
    wrongPitches: [62],
    activityAt: activeState.activityAt,
    listeningSince: activeState.listeningSince,
    now: activityAt5 + 4_000
  })
  check(
    'pause/resume re-arms baseline and seek/rearm null resets from now',
    pausedState.listeningSince === null
    && resumedState.listeningSince === progressAt + 3_000
    && resetFromActivity.listeningSince === activityAt5 + 2_400
    && wrongOverrideReason === 'wrong'
    && practiceHintReason({
      phase: 'listening',
      wrongPitches: [62],
      activityAt: null,
      listeningSince: resetFromActivity.listeningSince,
      now: activityAt5 + 2_500
    }) === 'wrong',
    `paused=${pausedState.listeningSince} resumed=${resumedState.listeningSince} reset=${resetFromActivity.listeningSince}`
  )

  // ---- Tracker wrong/right transitions ----
  const target = {
    lead: 0,
    indices: [0],
    pitches: [72],
    hands: [{ hand: 0, lead: 0, pitches: [72] }],
    label: 'C5',
    onset: 0
  }
  const pcmFrame = (midi, at) => ({
    frequency: frequencyForMidi(midi),
    clarity: 1,
    rms: 0.05,
    at
  })
  const single = new PracticeTracker([target])
  single.push(pcmFrame(62, 1000))
  const wrongUpdate = single.push(pcmFrame(62, 1040))
  check(
    'single tracker records wrong MIDI pitch and activity',
    wrongUpdate.outcome === 'unmatched'
    && wrongUpdate.wrongPitches.join(',') === '62'
    && wrongUpdate.activityAt === 1040
  )
  single.push(pcmFrame(72, 1100))
  const rightUpdate = single.push(pcmFrame(72, 1140))
  check(
    'single tracker correct hit advances and clears wrong pitches',
    rightUpdate.position === 1
    && rightUpdate.outcome === 'matched'
    && rightUpdate.wrongPitches.length === 0
    && rightUpdate.activityAt === 1140
  )
  const poly = new PracticeTracker([target])
  const polyWrong = poly.push({ frequency: null, clarity: 1, rms: 0.05, at: 2000, pitches: [62], onsets: [62] })
  check(
    'polyphonic tracker records wrong pitches',
    polyWrong.outcome === 'unmatched'
    && polyWrong.wrongPitches.join(',') === '62'
    && polyWrong.activityAt === 2000
  )
  const polyRight = poly.push({ frequency: null, clarity: 1, rms: 0.05, at: 2040, pitches: [72], onsets: [72] })
  check(
    'polyphonic tracker correct hit clears wrong pitches',
    polyRight.position === 1
    && polyRight.outcome === 'matched'
    && polyRight.wrongPitches.length === 0
  )
  const rearmReset = poly.rearm()
  check(
    'rearm and seek clear wrong pitches and activity',
    rearmReset.wrongPitches.length === 0 && rearmReset.activityAt === null
    && poly.seek(0).wrongPitches.length === 0
    && poly.seek(0).activityAt === null
  )

  // ---- Placement: above/below and never intersecting the row ----
  const hint = { width: 240, height: 80 }
  const viewport = { width: 390, height: 844 }
  const bottomRow = { left: 60, top: 650, right: 300, bottom: 720 }
  const bottomPlacement = placePracticeHint({
    row: bottomRow,
    viewport,
    hint,
    safeTop: 56,
    safeBottom: 80
  })
  check(
    'hint places above a row near the bottom without intersecting',
    bottomPlacement.placement === 'above'
    && bottomPlacement.top >= 56
    && !hintIntersectsRow(bottomPlacement, hint, bottomRow),
    `${bottomPlacement.placement} top=${bottomPlacement.top} left=${bottomPlacement.left}`
  )
  const topRow = { left: 40, top: 72, right: 340, bottom: 124 }
  const topPlacement = placePracticeHint({
    row: topRow,
    viewport,
    hint,
    safeTop: 56,
    safeBottom: 80
  })
  check(
    'hint places below a row near the top without intersecting',
    topPlacement.placement === 'below'
    && topPlacement.top >= topRow.bottom + 8
    && !hintIntersectsRow(topPlacement, hint, topRow),
    `${topPlacement.placement} top=${topPlacement.top}`
  )
  const middleRow = { left: 20, top: 400, right: 370, bottom: 460 }
  const middlePlacement = placePracticeHint({
    row: middleRow,
    viewport,
    hint,
    safeTop: 56,
    safeBottom: 80
  })
  check(
    'hint picks the side with more free space and clamps horizontally',
    !hintIntersectsRow(middlePlacement, hint, middleRow)
    && middlePlacement.left >= 8
    && middlePlacement.left + hint.width <= viewport.width - 8,
    `top=${middlePlacement.top} left=${middlePlacement.left}`
  )
  const narrowPlacement = placePracticeHint({
    row: { left: 370, top: 300, right: 390, bottom: 340 },
    viewport: { width: 390, height: 600 },
    hint: { width: 360, height: 70 },
    safeTop: 56,
    safeBottom: 60
  })
  check(
    'wide hint stays inside narrow viewport',
    narrowPlacement.left >= 6 && narrowPlacement.left + 360 <= 390 - 6
  )
  const largeHint = { width: 356, height: 140 }
  const largeRow = { left: 40, top: 420, right: 350, bottom: 468 }
  const largePlacement = placePracticeHint({
    row: largeRow,
    viewport: { width: 390, height: 844 },
    hint: largeHint,
    safeTop: 56,
    safeBottom: 70
  })
  check(
    'larger hint still fits mobile width and avoids the row',
    largePlacement.left >= 6
    && largePlacement.left + largeHint.width <= 390 - 6
    && !hintIntersectsRow(largePlacement, largeHint, largeRow),
    `${largePlacement.placement} left=${largePlacement.left} top=${largePlacement.top}`
  )

  const failed = checks.filter(entry => !entry.ok)
  const report = {
    ok: failed.length === 0,
    checks,
    generatedAt: new Date().toISOString()
  }
  fs.writeFileSync(path.join(outDir, 'hint.run.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`checks ${checks.length - failed.length}/${checks.length}`)
  console.log(`report ${path.relative(root, path.join(outDir, 'hint.run.json'))}`)
  process.exit(failed.length === 0 ? 0 : 1)
} catch (error) {
  console.error(`[failure] ${error instanceof Error ? error.stack : String(error)}`)
  process.exit(1)
}
