/**
 * Pure jianpu layout builder: groups MusicXML notes into measures, staff rows,
 * onset columns and chord/rest events without touching the DOM.
 *
 * Semantics:
 * - Measures are grouped by partId + measureIndex (not only consecutive
 *   measureNumber), then ordered by first-seen part order and measureIndex.
 *   Every cell keeps the original `props.notes` array index as its anchor.
 * - Staves are sorted ascending within each measure; audio/voice interleaving
 *   never reorders hand rows.
 * - Events are grouped by rounded offsetInMeasure (1/1000 quarter key). Grace
 *   notes share their following onset and join that event; chord notes and
 *   simultaneous notes become one chord event sorted high pitch to low pitch.
 * - Rests at the same staff+onset are collapsed to one; rests on an onset that
 *   also has sounding notes on that staff are omitted.
 * - Columns are the union of onset keys across all staves in the measure, with
 *   one slot per staff (null when that staff has no event at that onset).
 * - Underlines/dashes follow the existing jianpu note rules; the event carries
 *   one combined rhythm decoration so chord stacks do not duplicate them.
 */

import { midiForPitch } from '../audio/practice'
import type { MusicXmlNote } from './document'
import { jianpuForPitch, jianpuUnderlines, type JianpuAccidental } from './jianpu'

const ONSET_PRECISION = 1000

/** Maximum octave dots drawn for one note; extra octaves saturate. */
export const MAX_OCTAVE_DOTS = 3

/** Half, whole and breve notes append this many extension dashes. */
const DASHES_BY_TYPE: Record<string, number> = {
  half: 1,
  whole: 3,
  breve: 3
}

export interface JianpuCell {
  /** Original index in the component's notes array (anchor + click index). */
  index: number
  note: MusicXmlNote
  /** 1–7, rest 0, or placeholder dash when no pitch is available. */
  symbol: string
  accidental: JianpuAccidental
  dotsAbove: number
  dotsBelow: number
  underlines: number
  dashes: number
}

export interface JianpuEvent {
  kind: 'chord' | 'rest'
  /** Rounded offset within the measure in quarter notes. */
  onset: number
  onsetKey: number
  staff: number
  /** Chord cells are sorted high pitch to low pitch (top to bottom). */
  cells: JianpuCell[]
  /** Rhythm decoration applied once per event when rendering. */
  underlines: number
  dashes: number
}

export interface JianpuStaffSlot {
  staff: number
  event: JianpuEvent | null
}

export interface JianpuColumn {
  onset: number
  onsetKey: number
  slots: JianpuStaffSlot[]
}

export interface JianpuMeasureLayout {
  key: string
  partId: string
  measureIndex: number
  measureNumber: string
  staves: number[]
  columns: JianpuColumn[]
}

interface IndexedNote {
  index: number
  note: MusicXmlNote
}

interface MeasureDraft {
  key: string
  partId: string
  measureIndex: number
  measureNumber: string
  partOrder: number
  notes: IndexedNote[]
}

interface EventBucket {
  staff: number
  onsetKey: number
  rests: IndexedNote[]
  sounding: IndexedNote[]
}

function buildCell(index: number, note: MusicXmlNote, fifths: number): JianpuCell {
  const underlines = jianpuUnderlines(note.type)
  if (note.isRest) {
    return {
      index,
      note,
      symbol: '0',
      accidental: '',
      dotsAbove: 0,
      dotsBelow: 0,
      underlines,
      dashes: 0
    }
  }
  const dashes = note.type === null ? 0 : (DASHES_BY_TYPE[note.type] ?? 0)
  const jianpu = jianpuForPitch(note.pitch, fifths)
  if (jianpu === null) {
    // No pitch (for example percussion): keep a placeholder without octave dots.
    return {
      index,
      note,
      symbol: '–',
      accidental: '',
      dotsAbove: 0,
      dotsBelow: 0,
      underlines,
      dashes: 0
    }
  }
  return {
    index,
    note,
    symbol: String(jianpu.degree),
    accidental: jianpu.accidental,
    dotsAbove: Math.min(MAX_OCTAVE_DOTS, Math.max(0, jianpu.octave)),
    dotsBelow: Math.min(MAX_OCTAVE_DOTS, Math.max(0, -jianpu.octave)),
    underlines,
    dashes
  }
}

function pitchOrder(entry: IndexedNote): number {
  return midiForPitch(entry.note.pitch) ?? Number.NEGATIVE_INFINITY
}

/** Build the jianpu layout for a flat note array (array position is anchor). */
export function buildJianpuLayout(
  notes: MusicXmlNote[],
  options: { keyFifths?: number | null } = {}
): JianpuMeasureLayout[] {
  const fifths = options.keyFifths ?? 0
  const measures = new Map<string, MeasureDraft>()
  const partOrder = new Map<string, number>()

  notes.forEach((note, index) => {
    const key = `${note.partId}:${note.measureIndex}`
    if (!partOrder.has(note.partId)) partOrder.set(note.partId, partOrder.size)
    let draft = measures.get(key)
    if (draft === undefined) {
      draft = {
        key,
        partId: note.partId,
        measureIndex: note.measureIndex,
        measureNumber: note.measureNumber,
        partOrder: partOrder.get(note.partId) ?? 0,
        notes: []
      }
      measures.set(key, draft)
    }
    draft.notes.push({ index, note })
  })

  const ordered = [...measures.values()].sort((left, right) => (
    left.partOrder - right.partOrder || left.measureIndex - right.measureIndex
  ))

  return ordered.map((measure) => {
    const staves = [...new Set(measure.notes.map(entry => entry.note.staff))].sort((a, b) => a - b)
    const buckets = new Map<string, EventBucket>()

    for (const entry of measure.notes) {
      const onsetKey = Math.round(entry.note.offsetInMeasure * ONSET_PRECISION)
      const bucketKey = `${entry.note.staff}:${onsetKey}`
      let bucket = buckets.get(bucketKey)
      if (bucket === undefined) {
        bucket = {
          staff: entry.note.staff,
          onsetKey,
          rests: [],
          sounding: []
        }
        buckets.set(bucketKey, bucket)
      }
      if (entry.note.isRest) bucket.rests.push(entry)
      else bucket.sounding.push(entry)
    }

    const events = new Map<string, JianpuEvent>()
    for (const bucket of buckets.values()) {
      const bucketKey = `${bucket.staff}:${bucket.onsetKey}`
      const onset = bucket.onsetKey / ONSET_PRECISION
      if (bucket.sounding.length > 0) {
        // Grace notes and chord notes sharing this onset join the same event.
        const sounding = [...bucket.sounding].sort((left, right) => (
          pitchOrder(right) - pitchOrder(left) || left.index - right.index
        ))
        const cells = sounding.map(entry => buildCell(entry.index, entry.note, fifths))
        events.set(bucketKey, {
          kind: 'chord',
          onset,
          onsetKey: bucket.onsetKey,
          staff: bucket.staff,
          cells,
          underlines: Math.max(...cells.map(cell => cell.underlines)),
          dashes: Math.max(...cells.map(cell => cell.dashes))
        })
        continue
      }
      if (bucket.rests.length > 0) {
        // Duplicate rests from multiple voices collapse to the first one.
        const rest = bucket.rests.reduce((first, entry) => (
          entry.index < first.index ? entry : first
        ))
        const cell = buildCell(rest.index, rest.note, fifths)
        events.set(bucketKey, {
          kind: 'rest',
          onset,
          onsetKey: bucket.onsetKey,
          staff: bucket.staff,
          cells: [cell],
          underlines: cell.underlines,
          dashes: cell.dashes
        })
      }
    }

    const onsetKeys = [...new Set([...buckets.values()].map(bucket => bucket.onsetKey))]
      .sort((left, right) => left - right)
    const columns: JianpuColumn[] = onsetKeys.map(onsetKey => ({
      onset: onsetKey / ONSET_PRECISION,
      onsetKey,
      slots: staves.map(staff => ({
        staff,
        event: events.get(`${staff}:${onsetKey}`) ?? null
      }))
    }))

    return {
      key: measure.key,
      partId: measure.partId,
      measureIndex: measure.measureIndex,
      measureNumber: measure.measureNumber,
      staves,
      columns
    }
  })
}
