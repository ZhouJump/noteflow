/**
 * 瀑布流练习轨道纯逻辑：谱号筛选、音高轨道、横向缩放/平移与冻结推进计算。
 *
 * 不碰 DOM、AudioContext 或 Vue，所以可以在 Node 里用合成音符和状态回归
 * （scripts/check-waterfall.mjs）。界面组件只负责把这些结果画出来。
 */

import {
  midiForPitch,
  midiLabel,
  type PracticeTarget
} from './audio/practice'
import type { MusicXmlClef, MusicXmlNote } from './musicxml/document'

/** 目标音从轨道顶部落到判定线所需的提前拍数。 */
export const WATERFALL_LOOKAHEAD_BEATS = 2
/** 判定线在轨道高度里的位置比例（下方留出按键反馈区域）。 */
export const WATERFALL_HIT_LINE_RATIO = 0.82
export const WATERFALL_ZOOM_MIN = 0.5
export const WATERFALL_ZOOM_MAX = 4
export const WATERFALL_ZOOM_STEP = 0.25
export const WATERFALL_PAN_STEP = 32
/** 即使轨道完全放下，也允许横向平移这么宽的比例来对齐真实键盘。 */
export const WATERFALL_PAN_FRACTION = 0.35

const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10])
/** 没有谱号信息时的兜底：单谱表里低于 G3 的音按低音谱号处理。 */
const TREBLE_FALLBACK_MIN_MIDI = 55

/**
 * 判定一个音符属于高音谱号、低音谱号还是其他谱号。
 *
 * 优先使用 MusicXML 解析出的当前谱号（支持中途换谱号）；文档没写谱号时
 * 退回 staff 编号与音高范围：staff 2 及以下算低音，单谱表里低于 G3 算低音。
 */
export function noteClef(note: MusicXmlNote): MusicXmlClef {
  if (note.clef !== undefined) return note.clef
  if (note.staff > 1) return 'bass'
  const midi = midiForPitch(note.pitch)
  if (midi !== null && midi < TREBLE_FALLBACK_MIN_MIDI) return 'bass'
  return 'treble'
}

/** 只有高音谱号（G 谱号）上的有效音符参与瀑布流。 */
export function isTrebleNote(note: MusicXmlNote): boolean {
  if (note.isRest || note.pitch === null) return false
  if (midiForPitch(note.pitch) === null) return false
  return noteClef(note) === 'treble'
}

/** 过滤出高音谱号音符，供瀑布流练习跟踪器使用。 */
export function filterTrebleNotes(notes: readonly MusicXmlNote[]): MusicXmlNote[] {
  return notes.filter(isTrebleNote)
}

export interface WaterfallCoverage {
  total: number
  treble: number
  bass: number
  other: number
}

/** 统计各谱号的音符数量，界面据此说明哪些声部不参与。 */
export function waterfallCoverage(notes: readonly MusicXmlNote[]): WaterfallCoverage {
  let total = 0
  let treble = 0
  let bass = 0
  let other = 0
  for (const note of notes) {
    if (note.isRest || note.pitch === null || midiForPitch(note.pitch) === null) continue
    total += 1
    const clef = noteClef(note)
    if (clef === 'treble') treble += 1
    else if (clef === 'bass') bass += 1
    else other += 1
  }
  return { total, treble, bass, other }
}

export interface WaterfallLane {
  index: number
  midi: number
  label: string
  black: boolean
}

export interface WaterfallLaneRange {
  minMidi: number
  maxMidi: number
  lanes: WaterfallLane[]
}

/**
 * 按半音连续生成音高轨道（包含两个音之间没有出现的半音），这样轨道比例
 * 与真实钢琴键盘一致，缩放/平移后可以按物理键位对齐。
 */
export function waterfallLaneRange(targets: readonly PracticeTarget[]): WaterfallLaneRange {
  const pitches = new Set<number>()
  for (const target of targets) {
    for (const pitch of target.pitches) {
      if (Number.isFinite(pitch)) pitches.add(Math.round(pitch))
    }
  }
  if (pitches.size === 0) return { minMidi: 60, maxMidi: 60, lanes: [] }
  const minMidi = Math.min(...pitches)
  const maxMidi = Math.max(...pitches)
  const lanes: WaterfallLane[] = []
  for (let midi = minMidi; midi <= maxMidi; midi += 1) {
    lanes.push({
      index: lanes.length,
      midi,
      label: midiLabel(midi),
      black: BLACK_PITCH_CLASSES.has(((midi % 12) + 12) % 12)
    })
  }
  return { minMidi, maxMidi, lanes }
}

export interface WaterfallFallingNote {
  id: string
  targetIndex: number
  midi: number
  onset: number
  duration: number
  label: string
}

/** 把练习目标展开成下落音符；同时发声的和弦音共用起拍与时长。 */
export function buildWaterfallNotes(targets: readonly PracticeTarget[]): WaterfallFallingNote[] {
  const notes: WaterfallFallingNote[] = []
  targets.forEach((target, targetIndex) => {
    const next = targets[targetIndex + 1]
    const gap = next === undefined ? 1 : next.onset - target.onset
    const duration = Math.min(8, Math.max(0.25, Number.isFinite(gap) && gap > 0 ? gap : 1))
    const pitches = [...new Set(target.pitches)].sort((left, right) => left - right)
    for (const pitch of pitches) {
      notes.push({
        id: `${targetIndex}:${pitch}`,
        targetIndex,
        midi: pitch,
        onset: target.onset,
        duration,
        label: midiLabel(pitch)
      })
    }
  })
  return notes
}

export interface WaterfallViewState {
  zoom: number
  panX: number
}

export function defaultWaterfallView(): WaterfallViewState {
  return { zoom: 1, panX: 0 }
}

export function clampWaterfallZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.round(Math.min(WATERFALL_ZOOM_MAX, Math.max(WATERFALL_ZOOM_MIN, value)) * 100) / 100
}

export interface WaterfallViewGeometry {
  laneCount: number
  containerWidth: number
}

export interface WaterfallViewMetrics {
  laneCount: number
  laneWidth: number
  trackWidth: number
  offsetX: number
  panX: number
  maxPan: number
}

export function clampWaterfallPan(panX: number, maxPan: number): number {
  const limit = Math.max(0, Number.isFinite(maxPan) ? maxPan : 0)
  if (!Number.isFinite(panX)) return 0
  return Math.round(Math.min(limit, Math.max(-limit, panX)) * 100) / 100
}

/**
 * 默认（zoom = 1，pan = 0）让全部音高轨道铺满容器宽度；放大后以中心为轴
 * 放大，并允许平移范围随轨道超出量增加，便于用户把轨道对到真实键盘上。
 */
export function waterfallViewMetrics(input: {
  laneCount: number
  containerWidth: number
  zoom: number
  panX: number
}): WaterfallViewMetrics {
  const laneCount = Math.max(1, Math.floor(Number.isFinite(input.laneCount) ? input.laneCount : 1))
  const containerWidth = Math.max(0, Number.isFinite(input.containerWidth) ? input.containerWidth : 0)
  const zoom = clampWaterfallZoom(input.zoom)
  const laneWidth = containerWidth > 0 ? (containerWidth / laneCount) * zoom : 0
  const trackWidth = laneWidth * laneCount
  const maxPan = Math.max(
    0,
    (trackWidth - containerWidth) / 2 + containerWidth * WATERFALL_PAN_FRACTION
  )
  const panX = clampWaterfallPan(input.panX, maxPan)
  const offsetX = (containerWidth - trackWidth) / 2 + panX
  return { laneCount, laneWidth, trackWidth, offsetX, panX, maxPan }
}

export function setWaterfallZoom(
  state: WaterfallViewState,
  zoom: number,
  geometry: WaterfallViewGeometry
): WaterfallViewState {
  const nextZoom = clampWaterfallZoom(zoom)
  const metrics = waterfallViewMetrics({ ...geometry, zoom: nextZoom, panX: state.panX })
  return { zoom: nextZoom, panX: metrics.panX }
}

export function nudgeWaterfallZoom(
  state: WaterfallViewState,
  delta: number,
  geometry: WaterfallViewGeometry
): WaterfallViewState {
  return setWaterfallZoom(state, state.zoom + delta, geometry)
}

export function setWaterfallPan(
  state: WaterfallViewState,
  panX: number,
  geometry: WaterfallViewGeometry
): WaterfallViewState {
  const zoom = clampWaterfallZoom(state.zoom)
  const metrics = waterfallViewMetrics({ ...geometry, zoom, panX })
  return { zoom, panX: metrics.panX }
}

export function nudgeWaterfallPan(
  state: WaterfallViewState,
  delta: number,
  geometry: WaterfallViewGeometry
): WaterfallViewState {
  return setWaterfallPan(state, state.panX + delta, geometry)
}

/** 未开始时的静态预览位置：第一个目标停在判定线上方，后面的音可见。 */
export function waterfallPreviewBeat(targets: readonly PracticeTarget[]): number {
  const first = targets[0]?.onset ?? 0
  return first - WATERFALL_LOOKAHEAD_BEATS * 0.35
}

/** 每次开始/推进到新目标时，让当前目标从轨道顶部完整落下。 */
export function waterfallStartBeat(currentOnset: number | null, firstOnset: number): number {
  const onset = currentOnset ?? firstOnset
  return onset - WATERFALL_LOOKAHEAD_BEATS
}

export type WaterfallFreezeReason = 'wrong' | 'waiting'

/**
 * 瀑布流冻结原因：
 * - `wrong`：刚按了错音，轨道立刻停住，直到按对当前目标；
 * - `waiting`：当前目标已经落到判定线但还没按，轨道停在判定线上等待。
 */
export function waterfallFreezeReason(input: {
  listening: boolean
  visualBeat: number
  currentOnset: number | null
  wrongPitches: readonly number[]
}): WaterfallFreezeReason | null {
  if (!input.listening) return null
  if (input.wrongPitches.length > 0) return 'wrong'
  if (input.currentOnset !== null && input.visualBeat >= input.currentOnset - 0.001) {
    return 'waiting'
  }
  return null
}

/**
 * 推进可视化拍点：按 BPM 前进，但不超过当前目标起拍；按错音时原地冻结。
 * 这样瀑布流永远不会越过漏掉/按错的目标，直到那个音被按对。
 */
export function waterfallAdvanceBeat(input: {
  beat: number
  deltaSeconds: number
  bpm: number
  currentOnset: number | null
  wrongPitches: readonly number[]
}): number {
  if (!Number.isFinite(input.bpm) || input.bpm <= 0) return input.beat
  if (input.wrongPitches.length > 0) return input.beat
  const delta = Number.isFinite(input.deltaSeconds) ? Math.max(0, input.deltaSeconds) : 0
  if (input.currentOnset !== null) {
    if (input.beat >= input.currentOnset) return input.currentOnset
    return Math.min(input.currentOnset, input.beat + delta * (input.bpm / 60))
  }
  return input.beat + delta * (input.bpm / 60)
}
