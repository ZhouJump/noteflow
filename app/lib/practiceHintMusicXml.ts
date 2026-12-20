/**
 * Generated MusicXML for the compact practice-hint staff.
 *
 * The document contains one 4/4 treble-clef measure: the target pitch set as a
 * chord, then the wrongly played pitch set as a separate chord, with stable
 * `hint-target-<midi>` / `hint-wrong-<midi>` note ids so rendered SVG elements
 * can be decorated with hint hooks and colors.
 */

import { pitchForMidi } from './practiceHint'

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
  return `hint:t:${targets.join(',')}:w:${wrongs.join(',')}`
}

function chordXml(midis: number[], prefix: 'target' | 'wrong'): string {
  return midis.map((midi, index) => {
    const pitch = pitchForMidi(midi)
    const chord = index > 0 ? '<chord/>' : ''
    const accidental = pitch.alter > 0
      ? '<accidental>sharp</accidental>'
      : pitch.alter < 0 ? '<accidental>flat</accidental>' : ''
    return `      <note id="hint-${prefix}-${midi}">${chord}<pitch><step>${pitch.step}</step><alter>${pitch.alter}</alter><octave>${pitch.octave}</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><staff>1</staff>${accidental}</note>`
  }).join('\n')
}

/** Build a small valid MusicXML document for a compact hint staff. */
export function buildHintMusicXml(
  targetMidis: readonly number[],
  wrongMidis: readonly number[]
): string {
  const targets = normalizeHintMidis(targetMidis)
  const wrongs = normalizeHintMidis(wrongMidis)
  const body: string[] = []
  let used = 0
  if (targets.length > 0) {
    body.push(chordXml(targets, 'target'))
    used += 1
  }
  if (wrongs.length > 0) {
    body.push(chordXml(wrongs, 'wrong'))
    used += 1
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
    <score-part id="P1"><part-name>Hint</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
${body.join('\n')}
    </measure>
  </part>
</score-partwise>
`
}
