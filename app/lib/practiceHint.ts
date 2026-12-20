/**
 * Pure helpers for the floating practice hint window.
 *
 * Everything here is deterministic and DOM-free so the hint state transition,
 * staff/jianpu mappings and placement math can be tested in Node.
 */

import { midiLabel } from './audio/practice'
import type { MusicXmlPitch } from './musicxml/document'
import { jianpuForPitch, type JianpuAccidental } from './musicxml/jianpu'

export type PracticeHintReason = 'wrong' | 'idle'

export const HINT_IDLE_MS = 2000
export const HINT_MAX_OCTAVE_DOTS = 3

const NOTE_LETTERS = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'] as const
const NOTE_ACCIDENTALS = ['', '#', '', '#', '', '', '#', '', '#', '', '#', ''] as const
const LETTER_DIATONIC: Record<string, number> = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 }

function safeMidi(midi: number): number {
  return Number.isFinite(midi) ? Math.round(midi) : 60
}

/** Human note label such as C4 or F#5. */
export function hintNoteLabel(midi: number): string {
  return midiLabel(safeMidi(midi))
}

/** Convert a MIDI number to MusicXML-style pitch spelling (sharps only). */
export function pitchForMidi(midi: number): MusicXmlPitch {
  const value = safeMidi(midi)
  const pitchClass = ((value % 12) + 12) % 12
  return {
    step: NOTE_LETTERS[pitchClass] ?? 'C',
    alter: NOTE_ACCIDENTALS[pitchClass] === '#' ? 1 : 0,
    octave: Math.floor(value / 12) - 1
  }
}

// ---- Practice hint state -------------------------------------------------

export interface PracticeHintStateInput {
  phase: string
  wrongPitches: readonly number[]
  activityAt: number | null
  /** Baseline when listening starts or input state is reset without a frame. */
  listeningSince: number | null
  now: number
  idleMs?: number
}

/**
 * Decide whether the hint should be visible: wrong input takes priority over
 * the 2-second idle hint; non-listening phases hide it completely.
 */
export function practiceHintReason(input: PracticeHintStateInput): PracticeHintReason | null {
  if (input.phase !== 'listening') return null
  if (input.wrongPitches.length > 0) return 'wrong'
  const reference = input.activityAt ?? input.listeningSince
  if (reference === null) return null
  const idleMs = input.idleMs ?? HINT_IDLE_MS
  return input.now - reference >= idleMs ? 'idle' : null
}

/**
 * Snapshot fields that may affect the idle baseline. `stale`, `outcome` and
 * `wrongPitches` are accepted for clarity but intentionally do not reset the
 * baseline while activity remains silent.
 */
export interface HintIdleSnapshot {
  phase: string
  activityAt: number | null
  position?: number
  matched?: number
  octaveMatches?: number
  stale?: boolean
  outcome?: string
  wrongPitches?: readonly number[]
}

export interface HintIdleBaselineState {
  phase: string | null
  activityAt: number | null
  position: number
  matched: number
  octaveMatches: number
  /** Baseline timestamp used when listening has no recorded input activity. */
  listeningSince: number | null
}

export function initialHintIdleBaseline(): HintIdleBaselineState {
  return {
    phase: null,
    activityAt: null,
    position: 0,
    matched: 0,
    octaveMatches: 0,
    listeningSince: null
  }
}

/**
 * Advance the idle baseline from a practice snapshot.
 *
 * The baseline is reset only when entering listening (start/resume), when new
 * input activity arrives, when target progress advances (correct hit / jump),
 * or when tracker input is reset from an active state (seek/rearm -> null).
 * Unrelated snapshot updates such as stale flips, outcome changes or wrong
 * pitch list changes with `activityAt === null` preserve the baseline.
 */
export function updateHintIdleBaseline(
  previous: HintIdleBaselineState,
  snapshot: HintIdleSnapshot | null,
  now: number
): HintIdleBaselineState {
  const phase = snapshot?.phase ?? 'idle'
  const activityAt = typeof snapshot?.activityAt === 'number' && Number.isFinite(snapshot.activityAt)
    ? snapshot.activityAt
    : null
  const position = snapshot?.position ?? previous.position
  const matched = snapshot?.matched ?? previous.matched
  const octaveMatches = snapshot?.octaveMatches ?? previous.octaveMatches
  const progressChanged = matched !== previous.matched
    || octaveMatches !== previous.octaveMatches
    || position !== previous.position
  if (phase !== 'listening') {
    return { phase, activityAt, position, matched, octaveMatches, listeningSince: null }
  }
  let listeningSince = previous.listeningSince
  if (previous.phase !== 'listening' || previous.listeningSince === null) {
    listeningSince = activityAt ?? now
  } else if (progressChanged) {
    listeningSince = activityAt ?? now
  } else if (activityAt !== null && activityAt !== previous.activityAt) {
    listeningSince = activityAt
  } else if (activityAt === null && previous.activityAt !== null) {
    listeningSince = now
  }
  return { phase, activityAt, position, matched, octaveMatches, listeningSince }
}

// ---- Staff hint mapping --------------------------------------------------

export type HintStaffPositionKind = 'space-above' | 'space-3' | 'line-2' | 'ledger-below'

/**
 * Geometry of the Verovio-rendered mini staff in its own coordinate spaces.
 * `staffLineYs` are the actual rendered staff-line coordinates (top to bottom)
 * read from the SVG; markers derive their positions from these so they stay
 * aligned at every responsive scale.
 */
export interface HintStaffFrame {
  /** Outer hint SVG viewBox dimensions. */
  outerViewBox: { width: number, height: number }
  /** Inner Verovio definition-scale SVG viewBox dimensions. */
  innerViewBox: { width: number, height: number }
  /** Vertical page-margin translation in definition-scale coordinates. */
  pageOffsetY: number
  /** Actual staff line y coordinates (definition-scale, top to bottom). */
  staffLineYs: readonly number[]
  staffStartX: number
  staffEndX: number
}

export interface HintStaffReferenceMarker {
  note: 'C' | 'G'
  midi: number
  label: string
  /** Definition-scale y matching the rendered staff line/space/ledger. */
  y: number
  /** 0..1 vertical position inside the outer hint SVG viewBox. */
  normalizedY: number
  /** Diatonic steps below the top staff line (negative means above it). */
  stepsBelowTopLine: number
  staffPosition: HintStaffPositionKind
}

export interface HintStaffBadgeBox {
  x: number
  y: number
  width: number
  height: number
  radius: number
  strokeWidth: number
}

export interface HintStaffMarkerLayout extends HintStaffReferenceMarker {
  badge: HintStaffBadgeBox
  labelBox: { x: number, y: number, fontSize: number }
  connector: {
    x1: number
    y: number
    x2: number
    width: number
    dash: number
    gap: number
  }
  endpoint: { cx: number, cy: number, radius: number }
  /** Horizontal footprint from badge left edge to connector endpoint. */
  columnWidth: number
}

const HINT_STAFF_REFERENCE_DEFS = [
  { note: 'G', midi: 79, staffPosition: 'space-above' },
  { note: 'C', midi: 72, staffPosition: 'space-3' },
  { note: 'G', midi: 67, staffPosition: 'line-2' },
  { note: 'C', midi: 60, staffPosition: 'ledger-below' }
] as const

/** Diatonic index of F5, the top line of a treble staff (octave 5 * 7 + F). */
const TOP_STAFF_LINE_DIATONIC = 5 * 7 + (LETTER_DIATONIC.F ?? 3)

function staffLineSpacing(frame: HintStaffFrame): number {
  if (frame.staffLineYs.length !== 5) return 0
  const top = frame.staffLineYs[0]
  const bottom = frame.staffLineYs[4]
  if (!Number.isFinite(top) || !Number.isFinite(bottom)) return 0
  return (bottom - top) / 4
}

function diatonicForMidi(midi: number): number {
  const pitch = pitchForMidi(midi)
  return pitch.octave * 7 + (LETTER_DIATONIC[pitch.step] ?? 0)
}

/** C/G staff markers aligned to the real Verovio line/space/ledger y positions. */
export function hintStaffReferenceMarkers(frame: HintStaffFrame): HintStaffReferenceMarker[] {
  const lineSpacing = staffLineSpacing(frame)
  if (lineSpacing <= 0) return []
  const outer = frame.outerViewBox
  const inner = frame.innerViewBox
  if (outer.width <= 0 || outer.height <= 0 || inner.width <= 0 || inner.height <= 0) return []
  const scale = Math.min(outer.width / inner.width, outer.height / inner.height)
  if (!Number.isFinite(scale) || scale <= 0) return []
  const letterboxY = (outer.height - inner.height * scale) / 2
  const topLineY = frame.staffLineYs[0]
  const stepY = lineSpacing / 2
  return HINT_STAFF_REFERENCE_DEFS.map((def) => {
    const stepsBelowTopLine = TOP_STAFF_LINE_DIATONIC - diatonicForMidi(def.midi)
    const y = topLineY + stepsBelowTopLine * stepY
    const normalizedY = (letterboxY + (y + frame.pageOffsetY) * scale) / outer.height
    return {
      note: def.note,
      midi: def.midi,
      label: hintNoteLabel(def.midi),
      y,
      normalizedY,
      stepsBelowTopLine,
      staffPosition: def.staffPosition
    }
  })
}

/**
 * Full marker layout in definition-scale coordinates: a compact badge to the
 * left of the staff, a short dashed connector and a dot at the staff edge.
 * The labels stay in one narrow column but their vertical positions follow the
 * real C4/G4/C5/G5 staff positions instead of an even detached stack.
 */
export function hintStaffReferenceLayout(frame: HintStaffFrame): HintStaffMarkerLayout[] {
  const markers = hintStaffReferenceMarkers(frame)
  const lineSpacing = staffLineSpacing(frame)
  if (markers.length === 0 || lineSpacing <= 0) return []
  const badgeHeight = lineSpacing * 1.1
  const badgeWidth = lineSpacing * 1.5
  const fontSize = lineSpacing * 0.8
  const connectorGap = lineSpacing * 0.45
  const badgeRightX = frame.staffStartX - connectorGap
  const badgeLeftX = badgeRightX - badgeWidth
  const endpointRadius = lineSpacing * 0.08
  const connectorWidth = lineSpacing * 0.055
  const connectorDash = lineSpacing * 0.11
  const connectorInnerGap = lineSpacing * 0.08
  const columnWidth = frame.staffStartX + endpointRadius - badgeLeftX
  return markers.map(marker => ({
    ...marker,
    badge: {
      x: badgeLeftX,
      y: marker.y - badgeHeight / 2,
      width: badgeWidth,
      height: badgeHeight,
      radius: badgeHeight * 0.18,
      strokeWidth: lineSpacing * 0.045
    },
    labelBox: {
      x: (badgeLeftX + badgeRightX) / 2,
      y: marker.y,
      fontSize
    },
    connector: {
      x1: badgeRightX,
      y: marker.y,
      x2: frame.staffStartX,
      width: connectorWidth,
      dash: connectorDash,
      gap: connectorInnerGap
    },
    endpoint: {
      cx: frame.staffStartX,
      cy: marker.y,
      radius: endpointRadius
    },
    columnWidth
  }))
}

// ---- Jianpu hint mapping -------------------------------------------------

export interface JianpuReference {
  note: 'C' | 'G'
  degree: number
  accidental: JianpuAccidental
  octave: number
}

/** Which numbered degrees correspond to C and G in the current key. */
export function jianpuReferenceDegrees(keyFifths: number): {
  c: JianpuReference | null
  g: JianpuReference | null
} {
  const c = jianpuForPitch({ step: 'C', alter: 0, octave: 4 }, keyFifths)
  const g = jianpuForPitch({ step: 'G', alter: 0, octave: 4 }, keyFifths)
  return {
    c: c === null ? null : { note: 'C', ...c },
    g: g === null ? null : { note: 'G', ...g }
  }
}

export interface JianpuHintNote {
  midi: number
  label: string
  degree: number
  accidental: JianpuAccidental
  octave: number
  dotsAbove: number
  dotsBelow: number
  isC: boolean
  isG: boolean
}

export function jianpuHintNote(midi: number, keyFifths: number): JianpuHintNote | null {
  if (!Number.isFinite(midi)) return null
  const value = Math.round(midi)
  const jianpu = jianpuForPitch(pitchForMidi(value), keyFifths)
  if (jianpu === null) return null
  const pitchClass = ((value % 12) + 12) % 12
  return {
    midi: value,
    label: hintNoteLabel(value),
    degree: jianpu.degree,
    accidental: jianpu.accidental,
    octave: jianpu.octave,
    dotsAbove: Math.min(HINT_MAX_OCTAVE_DOTS, Math.max(0, jianpu.octave)),
    dotsBelow: Math.min(HINT_MAX_OCTAVE_DOTS, Math.max(0, -jianpu.octave)),
    isC: pitchClass === 0,
    isG: pitchClass === 7
  }
}

export interface JianpuReferenceAttachment extends JianpuReference {
  /** Zero-based index of the 1–7 degree cell this marker attaches to. */
  cellIndex: number
}

/** C/G reference markers attached to their matching degree cells in the 1–7 row. */
export function jianpuReferenceAttachments(keyFifths: number): JianpuReferenceAttachment[] {
  const references = jianpuReferenceDegrees(keyFifths)
  const entries: JianpuReferenceAttachment[] = []
  if (references.c !== null) entries.push({ ...references.c, cellIndex: references.c.degree - 1 })
  if (references.g !== null) entries.push({ ...references.g, cellIndex: references.g.degree - 1 })
  return entries.filter(entry => entry.cellIndex >= 0 && entry.cellIndex <= 6)
}

export interface JianpuHintCell {
  degree: number
  /** C/G reference notes that land on this degree in the current key. */
  c: boolean
  g: boolean
  targets: JianpuHintNote[]
  wrongs: JianpuHintNote[]
}

/** Build the row of 1–7 jianpu degrees with C/G marks and target/wrong notes. */
export function buildJianpuHintCells(
  targetMidis: readonly number[],
  wrongMidis: readonly number[],
  keyFifths: number
): JianpuHintCell[] {
  const cells: JianpuHintCell[] = Array.from({ length: 7 }, (_, index) => ({
    degree: index + 1,
    c: false,
    g: false,
    targets: [],
    wrongs: []
  }))
  const references = jianpuReferenceDegrees(keyFifths)
  if (references.c !== null) {
    const cell = cells[references.c.degree - 1]
    if (cell !== undefined) cell.c = true
  }
  if (references.g !== null) {
    const cell = cells[references.g.degree - 1]
    if (cell !== undefined) cell.g = true
  }
  for (const midi of targetMidis) {
    const note = jianpuHintNote(midi, keyFifths)
    if (note === null) continue
    const cell = cells[note.degree - 1]
    if (cell !== undefined && !cell.targets.some(entry => entry.midi === note.midi)) {
      cell.targets.push(note)
    }
  }
  for (const midi of wrongMidis) {
    const note = jianpuHintNote(midi, keyFifths)
    if (note === null) continue
    const cell = cells[note.degree - 1]
    if (cell !== undefined && !cell.wrongs.some(entry => entry.midi === note.midi)) {
      cell.wrongs.push(note)
    }
  }
  return cells
}

// ---- Placement math ------------------------------------------------------

export interface HintRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface PracticeHintPlacementInput {
  row: HintRect
  viewport: { width: number, height: number }
  hint: { width: number, height: number }
  /** Minimum top coordinate (below the sticky header). */
  safeTop: number
  /** Space reserved at the bottom (practice panel height). */
  safeBottom: number
  gap?: number
  margin?: number
}

export interface PracticeHintPlacement {
  top: number
  left: number
  placement: 'above' | 'below'
}

/**
 * Place a fixed hint above or below the current target row without covering
 * it. When both sides fit, the side with more free space wins; if neither fits
 * the hint is clamped inside the safe viewport area on the side with less
 * overlap.
 */
export function placePracticeHint(input: PracticeHintPlacementInput): PracticeHintPlacement {
  const gap = input.gap ?? 8
  const margin = input.margin ?? 6
  const hintWidth = Math.max(0, input.hint.width)
  const hintHeight = Math.max(0, input.hint.height)
  const bottomLimit = Math.max(input.safeTop, input.viewport.height - input.safeBottom)
  const aboveTop = input.row.top - gap - hintHeight
  const belowTop = input.row.bottom + gap
  const aboveFits = aboveTop >= input.safeTop
  const belowFits = belowTop + hintHeight <= bottomLimit
  const aboveSpace = Math.max(0, input.row.top - input.safeTop)
  const belowSpace = Math.max(0, bottomLimit - input.row.bottom)
  let placement: 'above' | 'below'
  if (aboveFits && belowFits) placement = aboveSpace >= belowSpace ? 'above' : 'below'
  else if (aboveFits) placement = 'above'
  else if (belowFits) placement = 'below'
  else placement = aboveSpace >= belowSpace ? 'above' : 'below'
  let top = placement === 'above' ? aboveTop : belowTop
  top = Math.max(input.safeTop, Math.min(bottomLimit - hintHeight, top))
  const maxLeft = Math.max(margin, input.viewport.width - margin - hintWidth)
  const rowCenter = (input.row.left + input.row.right) / 2
  const left = Math.max(margin, Math.min(maxLeft, rowCenter - hintWidth / 2))
  return {
    top: Math.round(top),
    left: Math.round(left),
    placement
  }
}

/** Axis-aligned intersection test used by placement checks. */
export function hintIntersectsRow(
  placement: { top: number, left: number },
  hint: { width: number, height: number },
  row: HintRect
): boolean {
  const right = placement.left + hint.width
  const bottom = placement.top + hint.height
  return placement.left < row.right
    && right > row.left
    && placement.top < row.bottom
    && bottom > row.top
}
