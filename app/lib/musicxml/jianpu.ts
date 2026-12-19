/**
 * 简谱基础：把 MusicXML 音高换算成简谱数字、变音号和八度点，以及时值下划线层数。
 *
 * 纯函数、不碰 DOM，SSR 和 Node 里的检查脚本都能直接用。数字按首调唱名（1 = 主音），
 * 调号（升降号数）决定主音音级和八度分组；变音一律按升号记，不输出降号。
 */

import { midiForPitch } from '~/lib/audio/practice'
import type { MusicXmlPitch } from '~/lib/musicxml/document'

/** 简谱变音号：升号、降号或没有。当前换算只产生升号，降号留给显示层扩展。 */
export type JianpuAccidental = '' | '#' | 'b'

export interface JianpuDegree {
  /** 1–7：首调唱名。 */
  degree: number
  accidental: JianpuAccidental
  /** 相对主音 4 组的八度：0 无点，正数高八度点在上，负数低八度点在下。 */
  octave: number
}

/** 相对主音的半音数（0–11）→ 数字与变音号。 */
const DEGREES: readonly JianpuDegree[] = [
  { degree: 1, accidental: '', octave: 0 }, // 0 主音
  { degree: 1, accidental: '#', octave: 0 }, // 1
  { degree: 2, accidental: '', octave: 0 }, // 2
  { degree: 2, accidental: '#', octave: 0 }, // 3
  { degree: 3, accidental: '', octave: 0 }, // 4
  { degree: 4, accidental: '', octave: 0 }, // 5
  { degree: 4, accidental: '#', octave: 0 }, // 6
  { degree: 5, accidental: '', octave: 0 }, // 7
  { degree: 5, accidental: '#', octave: 0 }, // 8
  { degree: 6, accidental: '', octave: 0 }, // 9
  { degree: 6, accidental: '#', octave: 0 }, // 10
  { degree: 7, accidental: '', octave: 0 } // 11
]

/**
 * 音高 → 简谱数字。
 *
 * 调号决定主音音级：每个升号主音上移纯五度（+7 个半音），降号反之（0 → C，1 → G，-1 → F）。
 * 八度相对“主音第 4 组”计算，例如 C 调里 C4/B4 为 0、C5 为 1、B3 为 -1，F 调里 E4 为 -1。
 */
export function jianpuForPitch(pitch: MusicXmlPitch | null, keyFifths: number): JianpuDegree | null {
  if (pitch === null) return null
  const midi = midiForPitch(pitch)
  if (midi === null) return null
  const tonicPc = ((keyFifths * 7) % 12 + 12) % 12
  const relative = ((midi - tonicPc) % 12 + 12) % 12
  const entry = DEGREES[relative]
  if (entry === undefined) return null
  const tonicMidi4 = 12 * (4 + 1) + tonicPc
  return {
    degree: entry.degree,
    accidental: entry.accidental,
    octave: Math.floor((midi - tonicMidi4) / 12)
  }
}

/** 时值下划线层数：八分 1 层、十六分 2 层、三十二分 3 层，六十四分及更短最多 4 层。 */
const UNDERLINES: Record<string, number> = {
  'eighth': 1,
  '16th': 2,
  '32nd': 3,
  '64th': 4,
  '128th': 4
}

/** 音符时值（MusicXML `type`）→ 简谱下划线层数；没有时值或四分及以上为 0 层。 */
export function jianpuUnderlines(type: string | null): number {
  if (type === null) return 0
  return UNDERLINES[type] ?? 0
}
