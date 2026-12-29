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
  hintClefFor,
  hintIntersectsRow,
  hintLedgerLinesForMidi,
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
  // Sample frames match the trimmed Verovio hint SVG: zero page margins mean
  // the staff starts at x=0 and plain C/G labels sit at negative x before cropping.
  const trebleFrame = {
    clef: 'treble',
    outerViewBox: { width: 115, height: 94 },
    innerViewBox: { width: 2210, height: 1800 },
    pageOffsetY: 0,
    staffLineYs: [540, 720, 900, 1080, 1260],
    staffStartX: 0,
    staffEndX: 2218
  }
  const staffMarkers = hintStaffReferenceMarkers(trebleFrame)
  check(
    'staff C/G markers follow real Verovio line/space/ledger positions',
    staffMarkers.length === 4
    && staffMarkers.map(entry => entry.label).join(',') === 'G5,C5,G4,C4'
    && staffMarkers.map(entry => entry.note).join(',') === 'G,C,G,C'
    && staffMarkers.map(entry => entry.y).join(',') === '450,810,1080,1440'
    && staffMarkers.map(entry => entry.stepsBelowTopLine).join(',') === '-1,3,6,10'
    && staffMarkers.map(entry => entry.staffPosition).join(',') === 'space-above,space-3,line-2,ledger-below'
    && staffMarkers[0].y < trebleFrame.staffLineYs[0]
    && staffMarkers[1].y === (trebleFrame.staffLineYs[1] + trebleFrame.staffLineYs[2]) / 2
    && staffMarkers[2].y === trebleFrame.staffLineYs[3]
    && staffMarkers[3].y === trebleFrame.staffLineYs[4] + 180
    && staffMarkers.every((entry, index) => index === 0 || entry.y > staffMarkers[index - 1].y),
    staffMarkers.map(entry => `${entry.label}@${entry.y}(${entry.staffPosition})=${entry.normalizedY.toFixed(4)}`).join(' ')
  )
  check(
    'staff C/G normalized y positions track outer SVG viewBox',
    Math.abs(staffMarkers[0].normalizedY - 0.2509) < 0.001
    && Math.abs(staffMarkers[1].normalizedY - 0.4502) < 0.001
    && Math.abs(staffMarkers[2].normalizedY - 0.5996) < 0.001
    && Math.abs(staffMarkers[3].normalizedY - 0.7989) < 0.001
    && staffMarkers.every(entry => entry.normalizedY > 0 && entry.normalizedY < 1)
    && hintStaffReferenceMarkers({ ...trebleFrame, staffLineYs: [540, 720] }).length === 0
  )
  const staffLayout = hintStaffReferenceLayout(trebleFrame)
  const staffContentWidth = trebleFrame.staffEndX - trebleFrame.staffStartX
  const columnShare = staffLayout.length > 0
    ? staffLayout[0].columnWidth / (staffContentWidth + staffLayout[0].columnWidth)
    : 1
  check(
    'staff C/G labels stay in a narrow borderless column with solid connectors to the staff edge',
    staffLayout.length === 4
    && staffLayout.every((entry, index) => entry.connector.x2 === trebleFrame.staffStartX
      && entry.connector.y === entry.y
      && entry.connector.x1 < entry.connector.x2
      && !('dash' in entry.connector) && !('gap' in entry.connector)
      && !('badge' in entry)
      && entry.labelBox.width > 0 && entry.labelBox.height > 0 && entry.labelBox.fontSize > 0
      && Math.abs(entry.connector.x1 - (entry.labelBox.x + entry.labelBox.width / 2)) < 1e-6
      && entry.labelBox.y === entry.y
      && entry.labelBox.x < entry.connector.x1
      && entry.labelBox.x + entry.labelBox.width / 2 <= trebleFrame.staffStartX
      && entry.endpoint.cx === trebleFrame.staffStartX
      && entry.endpoint.cy === entry.y
      && (index === 0 || entry.labelBox.y - entry.labelBox.height / 2
      > staffLayout[index - 1].labelBox.y + staffLayout[index - 1].labelBox.height / 2))
    && columnShare > 0 && columnShare < 0.16,
    staffLayout.length === 0
      ? 'no layout'
      : `inner=${Math.round(staffLayout[0].columnWidth)} share=${columnShare.toFixed(3)} labels=${staffLayout.map(entry => `${Math.round(entry.labelBox.y - entry.labelBox.height / 2)}..${Math.round(entry.labelBox.y + entry.labelBox.height / 2)}`).join(' ')}`
  )
  const bassFrame = { ...trebleFrame, clef: 'bass' }
  const bassMarkers = hintStaffReferenceMarkers(bassFrame)
  const bassLayout = hintStaffReferenceLayout(bassFrame)
  check(
    'bass clef C/G markers use nearby G3/C3/G2/C4 staff positions',
    bassMarkers.length === 4
    && bassMarkers.map(entry => entry.label).join(',') === 'C4,G3,C3,G2'
    && bassMarkers.map(entry => entry.midi).join(',') === '60,55,48,43'
    && bassMarkers.map(entry => entry.y).join(',') === '360,630,990,1260'
    && bassMarkers.map(entry => entry.stepsBelowTopLine).join(',') === '-2,1,5,8'
    && bassMarkers.map(entry => entry.staffPosition).join(',') === 'ledger-above,space-4,space-2,line-1'
    && bassMarkers[0].y === bassFrame.staffLineYs[0] - 180
    && bassMarkers[1].y === bassFrame.staffLineYs[0] + 90
    && bassMarkers[2].y === bassFrame.staffLineYs[2] + 90
    && bassMarkers[3].y === bassFrame.staffLineYs[4]
    && bassLayout.length === 4
    && bassLayout.every(entry => entry.connector.x2 === bassFrame.staffStartX
      && entry.connector.y === entry.y
      && !('dash' in entry.connector) && !('gap' in entry.connector)
      && !('badge' in entry)
      && entry.labelBox.width > 0 && entry.labelBox.height > 0
      && Math.abs(entry.connector.x1 - (entry.labelBox.x + entry.labelBox.width / 2)) < 1e-6
      && entry.labelBox.x + entry.labelBox.width / 2 <= bassFrame.staffStartX),
    bassMarkers.map(entry => `${entry.label}@${entry.y}(${entry.staffPosition})`).join(' ')
  )
  const clefCases = [
    { target: [60, 72], wrong: [62], clef: 'treble' },
    { target: [43, 48], wrong: [], clef: 'bass' },
    { target: [60], wrong: [], clef: 'treble' },
    { target: [60], wrong: [43], clef: 'bass' },
    { target: [84], wrong: [], clef: 'treble' },
    { target: [60, 84], wrong: [], clef: 'treble' },
    { target: [36, 40], wrong: [], clef: 'bass' }
  ]
  check(
    'clef heuristic picks the clef with least ledger-line burden',
    clefCases.every(entry => hintClefFor(entry.target, entry.wrong) === entry.clef)
    && hintLedgerLinesForMidi(60, 'treble') === 1
    && hintLedgerLinesForMidi(60, 'bass') === 1
    && hintLedgerLinesForMidi(72, 'treble') === 0
    && hintLedgerLinesForMidi(72, 'bass') === 4
    && hintLedgerLinesForMidi(43, 'treble') === 6
    && hintLedgerLinesForMidi(43, 'bass') === 0
    && hintClefFor([], []) === 'treble',
    clefCases.map(entry => `${entry.target.join('+')}/${entry.wrong.join('+')}=${hintClefFor(entry.target, entry.wrong)}`).join(' ')
  )
  const hintXml = buildHintMusicXml([60, 72, 61], [62, 66])
  check(
    'hint MusicXML is a valid treble-clef measure without time signature',
    hintXml.startsWith('<?xml version="1.0"')
    && hintXml.includes('<score-partwise version="4.0">')
    && hintXml.includes('<part-name print-object="no">Hint</part-name>')
    && hintXml.includes('<measure number="1">')
    && hintXml.includes('<divisions>1</divisions>')
    && hintXml.includes('<clef><sign>G</sign><line>2</line></clef>')
    && !hintXml.includes('<time')
    && !hintXml.includes('timeSignature')
    && (hintXml.match(/<note /g) ?? []).length === 5
    && hintXml.includes('</measure>')
    && hintXml.includes('</score-partwise>'),
    `${(hintXml.match(/<note /g) ?? []).length} notes`
  )
  check(
    'hint MusicXML emits sequential wrong notes and target chord ids/alters',
    ['60', '61', '72'].every(midi => hintXml.includes(`<note id="hint-target-${midi}">`))
    && ['62', '66'].every(midi => hintXml.includes(`<note id="hint-wrong-${midi}">`))
    && (hintXml.match(/<chord\/>/g) ?? []).length === 2
    && hintXml.indexOf('id="hint-target-61"') < hintXml.indexOf('<chord/>')
    && hintXml.indexOf('<note id="hint-wrong-62">') < hintXml.indexOf('<note id="hint-wrong-66">')
    && !/<note id="hint-wrong-[^"]+"><chord\/>/.test(hintXml)
    && hintXml.includes('<step>C</step><alter>1</alter><octave>4</octave>')
    && hintXml.includes('<accidental>sharp</accidental>')
    && hintXml.includes('<step>D</step><alter>0</alter><octave>4</octave>'),
    `chords=${(hintXml.match(/<chord\/>/g) ?? []).length} wrongOrder=${hintXml.indexOf('hint-wrong-62') < hintXml.indexOf('hint-wrong-66')}`
  )
  const bassXml = buildHintMusicXml([43, 48], [36, 40])
  check(
    'hint MusicXML switches to bass clef for low-note content',
    bassXml.includes('<clef><sign>F</sign><line>4</line></clef>')
    && !bassXml.includes('<clef><sign>G</sign>')
    && !bassXml.includes('<time')
    && bassXml.indexOf('<note id="hint-wrong-36">') < bassXml.indexOf('<note id="hint-wrong-40">')
    && (bassXml.match(/<chord\/>/g) ?? []).length === 1,
    `bass-notes=${(bassXml.match(/<note /g) ?? []).length}`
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
    'hint cache key is stable, includes clef, and is order/duplicate independent',
    normalizeHintMidis([72, 60, 72, NaN, Infinity, 200]).join(',') === '60,72'
    && hintMusicXmlKey([72, 60, 60], [66, 62, 62]) === hintMusicXmlKey([60, 72], [62, 66])
    && hintMusicXmlKey([60, 72], [62, 66]) !== hintMusicXmlKey([60, 72], [62, 65])
    && hintMusicXmlKey([60, 72], [62, 66]).includes(':c:treble')
    && hintMusicXmlKey([43, 48], []).includes(':c:bass')
    && hintMusicXmlKey([43, 48], []) !== hintMusicXmlKey([43, 48], [36])
    && HINT_SVG_CACHE_LIMIT === 24,
    `${hintMusicXmlKey([60, 72], [62, 66])} / ${hintMusicXmlKey([43, 48], [])} / limit=${HINT_SVG_CACHE_LIMIT}`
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
  const repeatedSingle = new PracticeTracker([target])
  repeatedSingle.push(pcmFrame(62, 3000))
  repeatedSingle.push(pcmFrame(62, 3040))
  repeatedSingle.push(pcmFrame(64, 3100))
  const latestSingleWrong = repeatedSingle.push(pcmFrame(64, 3140))
  check(
    'single tracker replaces prior wrong note with latest wrong press',
    latestSingleWrong.outcome === 'unmatched'
    && latestSingleWrong.wrongPitches.join(',') === '64',
    latestSingleWrong.wrongPitches.join(',')
  )
  const pressed = new PracticeTracker([target])
  const firstWrong = pressed.push({ frequency: null, clarity: 1, rms: 0.05, at: 4000, pitches: [62], onsets: [62] })
  const heldWrong = pressed.push({ frequency: null, clarity: 1, rms: 0.05, at: 4040, pitches: [62], onsets: [] })
  const secondWrong = pressed.push({ frequency: null, clarity: 1, rms: 0.05, at: 4080, pitches: [62, 64], onsets: [64] })
  const chordWrong = pressed.push({ frequency: null, clarity: 1, rms: 0.05, at: 4120, pitches: [65, 69], onsets: [65, 69] })
  const lastWrong = pressed.push({ frequency: null, clarity: 1, rms: 0.05, at: 4160, pitches: [67], onsets: [67] })
  check(
    'polyphonic tracker replaces previous wrong press and keeps simultaneous wrong notes',
    firstWrong.wrongPitches.join(',') === '62'
    && heldWrong.wrongPitches.join(',') === '62'
    && secondWrong.wrongPitches.join(',') === '64'
    && chordWrong.wrongPitches.join(',') === '65,69'
    && lastWrong.wrongPitches.join(',') === '67',
    `${firstWrong.wrongPitches.join(',')} / ${heldWrong.wrongPitches.join(',')} / ${secondWrong.wrongPitches.join(',')} / ${chordWrong.wrongPitches.join(',')} / ${lastWrong.wrongPitches.join(',')}`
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
  const scaledRect = placement => ({ width: placement.width, height: placement.height })
  const outsideRowWithGap = (placement, row, gap = 8) => {
    const rect = scaledRect(placement)
    const clear = !hintIntersectsRow(placement, rect, row)
    const bottom = placement.top + placement.height
    const separated = bottom <= row.top - gap + 0.02 || placement.top >= row.bottom + gap - 0.02
    return clear && separated
  }
  const tallRow = { left: 20, top: 200, right: 370, bottom: 380 }
  const tightViewport = { width: 390, height: 600 }
  const tallPlacement = placePracticeHint({
    row: tallRow,
    viewport: tightViewport,
    hint: { width: 286, height: 212 },
    safeTop: 56,
    safeBottom: 80,
    gap: 8
  })
  check(
    'tall row in short viewport shrinks hint to fit without overlap',
    tallPlacement.scale > 0.5 && tallPlacement.scale < 1
    && Math.abs(tallPlacement.width - 286 * tallPlacement.scale) < 0.1
    && Math.abs(tallPlacement.height - 212 * tallPlacement.scale) < 0.1
    && outsideRowWithGap(tallPlacement, tallRow)
    && tallPlacement.top >= 56 - 0.01
    && tallPlacement.top + tallPlacement.height <= 520 + 0.02
    && tallPlacement.legible === false,
    `${tallPlacement.placement} scale=${tallPlacement.scale} top=${tallPlacement.top} size=${tallPlacement.width}x${tallPlacement.height}`
  )
  const shortRow = { left: 20, top: 180, right: 370, bottom: 320 }
  const shortPlacement = placePracticeHint({
    row: shortRow,
    viewport: { width: 390, height: 480 },
    hint: { width: 286, height: 212 },
    safeTop: 56,
    safeBottom: 80,
    gap: 8
  })
  check(
    'short viewport still places scaled hint inside safe area without overlap',
    shortPlacement.fitsSafe === true
    && shortPlacement.scale > 0 && shortPlacement.scale < 0.7
    && outsideRowWithGap(shortPlacement, shortRow)
    && shortPlacement.top >= 56 - 0.01
    && shortPlacement.top + shortPlacement.height <= 400 + 0.02
    && shortPlacement.left >= 8
    && shortPlacement.left + shortPlacement.width <= 390 - 8 + 0.02,
    `${shortPlacement.placement} scale=${shortPlacement.scale} top=${shortPlacement.top} left=${shortPlacement.left}`
  )
  const anchorRects = [
    { left: 80, top: 250, right: 130, bottom: 290 },
    { left: 200, top: 210, right: 260, bottom: 310 }
  ]
  const anchorRow = { left: 20, top: 205, right: 370, bottom: 305 }
  const anchorPlacement = placePracticeHint({
    row: anchorRow,
    anchors: anchorRects,
    viewport: tightViewport,
    hint: { width: 286, height: 212 },
    safeTop: 56,
    safeBottom: 80,
    gap: 8
  })
  check(
    'placement avoids row band and every target anchor rect with margin',
    anchorPlacement.scale > 0.9
    && outsideRowWithGap(anchorPlacement, anchorRow)
    && anchorRects.every(anchor => outsideRowWithGap(anchorPlacement, anchor))
    && anchorPlacement.top >= 56 - 0.01
    && anchorPlacement.top + anchorPlacement.height <= 520 + 0.02,
    `${anchorPlacement.placement} scale=${anchorPlacement.scale} top=${anchorPlacement.top}`
  )
  const staleRow = { left: 40, top: 120, right: 350, bottom: 160 }
  const staleAnchor = { left: 120, top: 400, right: 220, bottom: 470 }
  const stalePlacement = placePracticeHint({
    row: staleRow,
    anchors: [staleAnchor],
    viewport: tightViewport,
    hint: { width: 286, height: 212 },
    safeTop: 56,
    safeBottom: 80,
    gap: 8
  })
  check(
    'stale row marker union with anchor still never overlaps either rect',
    stalePlacement.scale > 0
    && outsideRowWithGap(stalePlacement, staleRow)
    && outsideRowWithGap(stalePlacement, staleAnchor)
    && stalePlacement.top >= 56 - 0.01
    && stalePlacement.top + stalePlacement.height <= 520 + 0.02,
    `${stalePlacement.placement} scale=${stalePlacement.scale} top=${stalePlacement.top}`
  )
  const coveredRow = { left: 0, top: 40, right: 390, bottom: 560 }
  const coveredPlacement = placePracticeHint({
    row: coveredRow,
    viewport: tightViewport,
    hint: { width: 286, height: 212 },
    safeTop: 56,
    safeBottom: 80,
    gap: 8
  })
  check(
    'row covering safe area uses documented non-overlapping viewport-edge fallback',
    coveredPlacement.fitsSafe === false
    && coveredPlacement.legible === false
    && coveredPlacement.scale > 0 && coveredPlacement.scale < 0.2
    && outsideRowWithGap(coveredPlacement, coveredRow),
    `fitsSafe=${coveredPlacement.fitsSafe} scale=${coveredPlacement.scale} top=${coveredPlacement.top}`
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
