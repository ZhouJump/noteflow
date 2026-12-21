/**
 * Generated MusicXML for the compact practice-hint staff.
 *
 * The document contains one measure with no visible time signature: the target
 * pitch set as a chord, followed by each wrong pitch as its own sequential
 * quarter note. Clef is chosen from target/wrong ledger-line burden. Stable
 * `hint-target-<midi>` / `hint-wrong-<midi>` note ids let rendered SVG elements
 * be decorated with hint hooks and colors.
 */

import { hintClefFor, pitchForMidi } from './practiceHint'

export const HINT_SVG_CACHE_LIMIT = 24

export function normalizeHintMidis(midis: readonly number[]): number[] {
  const values = new Set<number>()
  for (const midi of midis) {
    if (!Number.isFinite(midi)) continue
    const value = Math.round(midi)
    if (value < 0 || value > 127) continue
    values.add(value)
  }
  return [...values].sort((left, right) => left - right)
}

/** Stable cache key for a target/wrong pitch set pair. */
export function hintMusicXmlKey(
  targetMidis: readonly number[],
  wrongMidis: readonly number[]
): string {
  const targets = normalizeHintMidis(targetMidis)
  const wrongs = normalizeHintMidis(wrongMidis)
  const clef = hintClefFor(targets, wrongs)
  return `hint:t:${targets.join(',')}:w:${wrongs.join(',')}:c:${clef}`
}

function noteXml(
  midi: number,
  prefix: 'target' | 'wrong',
  chord: boolean
): string {
  const pitch = pitchForMidi(midi)
  const accidental = pitch.alter > 0
    ? '<accidental>sharp</accidental>'
    : pitch.alter < 0 ? '<accidental>flat</accidental>' : ''
  const chordTag = chord ? '<chord/>' : ''
  return `      <note id="hint-${prefix}-${midi}">${chordTag}<pitch><step>${pitch.step}</step><alter>${pitch.alter}</alter><octave>${pitch.octave}</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><staff>1</staff>${accidental}</note>`
}

function targetChordXml(midis: number[]): string {
  return midis.map((midi, index) => noteXml(midi, 'target', index > 0)).join('\n')
}

/** Wrong pitches are sequential single notes, never stacked as a chord. */
function wrongSequenceXml(midis: number[]): string {
  return midis.map(midi => noteXml(midi, 'wrong', false)).join('\n')
}

function hintClefXml(clef: 'treble' | 'bass'): string {
  return clef === 'bass'
    ? '<clef><sign>F</sign><line>4</line></clef>'
    : '<clef><sign>G</sign><line>2</line></clef>'
}

/** Build a small valid MusicXML document for a compact hint staff. */
export function buildHintMusicXml(
  targetMidis: readonly number[],
  wrongMidis: readonly number[]
): string {
  const targets = normalizeHintMidis(targetMidis)
  const wrongs = normalizeHintMidis(wrongMidis)
  const clef = hintClefFor(targets, wrongs)
  const body: string[] = []
  let used = 0
  if (targets.length > 0) {
    body.push(targetChordXml(targets))
    used += 1
  }
  if (wrongs.length > 0) {
    body.push(wrongSequenceXml(wrongs))
    used += wrongs.length
  }
  if (used === 0) {
    body.push('      <note id="hint-rest-0"><rest/><duration>4</duration><voice>1</voice><type>whole</type><staff>1</staff></note>')
  } else if (used < 4) {
    body.push(`      <forward><duration>${4 - used}</duration></forward>`)
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <work><work-title>Practice Hint</work-title></work>
  <part-list>
    <score-part id="P1"><part-name print-object="no">Hint</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        ${hintClefXml(clef)}
      </attributes>
${body.join('\n')}
    </measure>
  </part>
</score-partwise>
`
}
