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

/** 目标音从轨道顶部落到屏幕底部判定边缘所需的提前拍数。 */
export const WATERFALL_LOOKAHEAD_BEATS = 2
export const WATERFALL_ZOOM_MIN = 0.5
export const WATERFALL_ZOOM_MAX = 4
export const WATERFALL_ZOOM_STEP = 0.25
export const WATERFALL_PAN_STEP = 32
/** 即使轨道完全放下，也允许横向平移这么宽的比例来对齐真实键盘。 */
export const WATERFALL_PAN_FRACTION = 0.35
/** 黑键相对白键的宽度比例；黑键中心落在相邻两个白键的边界上。 */
export const WATERFALL_BLACK_KEY_WIDTH_RATIO = 0.62
/** 下落音符块相对所在琴键宽度左右各收进的比例，保证左右留白对称。 */
export const WATERFALL_NOTE_HORIZONTAL_INSET_RATIO = 0.06
/** 按键时轨道底部高亮的持续时间（毫秒，麦克风瞬时反馈）。 */
export const WATERFALL_PRESS_FLASH_MS = 220
/** 底部判定区窗口：目标到达底边前多少拍内按键才参与对错判定。 */
export const WATERFALL_JUDGMENT_WINDOW_BEATS = 0.3

const WHITE_PITCH_CLASSES = new Set([0, 2, 4, 5, 7, 9, 11])
const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10])

/** 真实钢琴键盘上的白键（C D E F G A B）。 */
export function isWhiteKeyMidi(midi: number): boolean {
  return WHITE_PITCH_CLASSES.has(((Math.round(midi) % 12) + 12) % 12)
}

/** 真实钢琴键盘上的黑键（C# D# F# G# A#）。 */
export function isBlackKeyMidi(midi: number): boolean {
  return BLACK_PITCH_CLASSES.has(((Math.round(midi) % 12) + 12) % 12)
}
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
  /** 左边缘位置，单位为白键宽度（整条音域从左边缘 0 开始）。 */
  left: number
  /** 宽度，单位为白键宽度：白键 1，黑键 WATERFALL_BLACK_KEY_WIDTH_RATIO。 */
  width: number
  /** 白键序号；黑键填其右侧相邻白键的序号（即所在边界）。 */
  whiteIndex: number
}

export interface WaterfallLaneRange {
  minMidi: number
  maxMidi: number
  startWhiteMidi: number
  endWhiteMidi: number
  whiteCount: number
  lanes: WaterfallLane[]
}

/**
 * 生成真实钢琴键盘几何：白键等宽依次排列，黑键宽度更窄并居中落在
 * 相邻两个白键的边界上（不是 12 个等宽半音格）。音域两端对齐到白键，
 * 这样落在边缘的黑键也始终有左右相邻白键可居中。
 */
export function waterfallLaneRange(targets: readonly PracticeTarget[]): WaterfallLaneRange {
  const pitches = new Set<number>()
  for (const target of targets) {
    for (const pitch of target.pitches) {
      if (Number.isFinite(pitch)) pitches.add(Math.round(pitch))
    }
  }
  if (pitches.size === 0) {
    return {
      minMidi: 60,
      maxMidi: 60,
      startWhiteMidi: 60,
      endWhiteMidi: 60,
      whiteCount: 0,
      lanes: []
    }
  }
  const minMidi = Math.min(...pitches)
  const maxMidi = Math.max(...pitches)
  let startWhiteMidi = minMidi
  while (!isWhiteKeyMidi(startWhiteMidi)) startWhiteMidi -= 1
  let endWhiteMidi = maxMidi
  while (!isWhiteKeyMidi(endWhiteMidi)) endWhiteMidi += 1
  const whiteMidis: number[] = []
  for (let midi = startWhiteMidi; midi <= endWhiteMidi; midi += 1) {
    if (isWhiteKeyMidi(midi)) whiteMidis.push(midi)
  }
  const whiteIndexByMidi = new Map<number, number>()
  whiteMidis.forEach((midi, index) => whiteIndexByMidi.set(midi, index))
  const lanes: WaterfallLane[] = []
  for (let midi = startWhiteMidi; midi <= endWhiteMidi; midi += 1) {
    if (isWhiteKeyMidi(midi)) {
      const whiteIndex = whiteIndexByMidi.get(midi) ?? 0
      lanes.push({
        index: lanes.length,
        midi,
        label: midiLabel(midi),
        black: false,
        left: whiteIndex,
        width: 1,
        whiteIndex
      })
      continue
    }
    let previousWhite = midi - 1
    while (previousWhite >= startWhiteMidi && !isWhiteKeyMidi(previousWhite)) previousWhite -= 1
    let nextWhite = midi + 1
    while (nextWhite <= endWhiteMidi && !isWhiteKeyMidi(nextWhite)) nextWhite += 1
    const previousIndex = whiteIndexByMidi.get(previousWhite)
    const nextIndex = whiteIndexByMidi.get(nextWhite)
    if (previousIndex === undefined || nextIndex === undefined) continue
    const boundary = nextIndex
    lanes.push({
      index: lanes.length,
      midi,
      label: midiLabel(midi),
      black: true,
      left: boundary - WATERFALL_BLACK_KEY_WIDTH_RATIO / 2,
      width: WATERFALL_BLACK_KEY_WIDTH_RATIO,
      whiteIndex: boundary
    })
  }
  return {
    minMidi,
    maxMidi,
    startWhiteMidi,
    endWhiteMidi,
    whiteCount: whiteMidis.length,
    lanes
  }
}

/** 按 MIDI 查对应按键几何；不在当前音域内返回 null。 */
export function waterfallLaneForMidi(range: WaterfallLaneRange, midi: number): WaterfallLane | null {
  const rounded = Math.round(midi)
  return range.lanes.find(lane => lane.midi === rounded) ?? null
}

/** 音符块左边缘（px）：在所在琴键宽度内左右对称收进，白键居中于两条轨道线之间。 */
export function waterfallNoteLeft(
  lane: WaterfallLane,
  whiteWidth: number,
  insetRatio = WATERFALL_NOTE_HORIZONTAL_INSET_RATIO
): number {
  const ratio = Math.min(0.45, Math.max(0, Number.isFinite(insetRatio) ? insetRatio : WATERFALL_NOTE_HORIZONTAL_INSET_RATIO))
  return (lane.left + lane.width * ratio) * whiteWidth
}

/** 音符块宽度（px）：白键/黑键都按各自琴键宽度减去左右对称留白；黑键中心仍在白键边界线上。 */
export function waterfallNoteWidth(
  lane: WaterfallLane,
  whiteWidth: number,
  insetRatio = WATERFALL_NOTE_HORIZONTAL_INSET_RATIO
): number {
  const ratio = Math.min(0.45, Math.max(0, Number.isFinite(insetRatio) ? insetRatio : WATERFALL_NOTE_HORIZONTAL_INSET_RATIO))
  return Math.max(0, lane.width * whiteWidth * (1 - 2 * ratio))
}

/** 下落块高度（px）：实际时值（拍）× 每拍像素（即下落速度 × 每拍时间），与 BPM/轨道高度一致。 */
export function waterfallNoteHeight(durationBeats: number, travelHeight: number): number {
  const beats = Number.isFinite(durationBeats) ? Math.max(0, durationBeats) : 0
  const travel = Number.isFinite(travelHeight) ? Math.max(0, travelHeight) : 0
  return beats * travel / WATERFALL_LOOKAHEAD_BEATS
}

export interface WaterfallFallingNote {
  id: string
  targetIndex: number
  midi: number
  onset: number
  duration: number
  label: string
}

/** 把练习目标展开成下落音符；同时发声的和弦音共用起拍与时长；时长优先用真实音符时值。 */
export function buildWaterfallNotes(targets: readonly PracticeTarget[]): WaterfallFallingNote[] {
  const notes: WaterfallFallingNote[] = []
  targets.forEach((target, targetIndex) => {
    const next = targets[targetIndex + 1]
    const gap = next === undefined ? 1 : next.onset - target.onset
    const fallback = Number.isFinite(gap) && gap > 0 ? gap : 1
    const sourceDuration = target.duration !== undefined
      && Number.isFinite(target.duration)
      && target.duration > 0
      ? target.duration
      : fallback
    const duration = Math.min(16, Math.max(0.0625, sourceDuration))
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

/** sessionStorage 里每个曲谱单独保存一份对齐视图，退出/重新进入或切换回该曲谱时恢复。 */
export const WATERFALL_VIEW_STORAGE_PREFIX = 'noteflow:waterfall:view:'

export function waterfallViewStorageKey(scoreKey: string): string {
  const key = scoreKey.trim()
  return `${WATERFALL_VIEW_STORAGE_PREFIX}${key === '' ? 'score' : key}`
}

export function sanitizeStoredWaterfallView(value: unknown): WaterfallViewState | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as { zoom?: unknown, panX?: unknown }
  if (typeof candidate.zoom !== 'number' || !Number.isFinite(candidate.zoom)) return null
  if (typeof candidate.panX !== 'number' || !Number.isFinite(candidate.panX)) return null
  return { zoom: clampWaterfallZoom(candidate.zoom), panX: candidate.panX }
}

export function defaultWaterfallView(): WaterfallViewState {
  return { zoom: 1, panX: 0 }
}

export function clampWaterfallZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.round(Math.min(WATERFALL_ZOOM_MAX, Math.max(WATERFALL_ZOOM_MIN, value)) * 100) / 100
}

export interface WaterfallViewGeometry {
  whiteCount: number
  containerWidth: number
}

export interface WaterfallViewMetrics {
  whiteCount: number
  whiteWidth: number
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
 * 默认（zoom = 1，pan = 0）让整个白键音域铺满容器宽度；放大后以中心为轴
 * 放大，并允许平移范围随轨道超出量增加，便于用户把轨道对到真实键盘上。
 */
export function waterfallViewMetrics(input: {
  whiteCount: number
  containerWidth: number
  zoom: number
  panX: number
}): WaterfallViewMetrics {
  const whiteCount = Math.max(1, Math.floor(Number.isFinite(input.whiteCount) ? input.whiteCount : 1))
  const containerWidth = Math.max(0, Number.isFinite(input.containerWidth) ? input.containerWidth : 0)
  const zoom = clampWaterfallZoom(input.zoom)
  const whiteWidth = containerWidth > 0 ? (containerWidth / whiteCount) * zoom : 0
  const trackWidth = whiteWidth * whiteCount
  const maxPan = Math.max(
    0,
    (trackWidth - containerWidth) / 2 + containerWidth * WATERFALL_PAN_FRACTION
  )
  const panX = clampWaterfallPan(input.panX, maxPan)
  const offsetX = (containerWidth - trackWidth) / 2 + panX
  return { whiteCount, whiteWidth, trackWidth, offsetX, panX, maxPan }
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

/** 当前目标是否已进入底部判定区（提前 window 拍开启，到达底边后保持打开）。 */
export function waterfallInJudgmentZone(
  visualBeat: number,
  currentOnset: number | null,
  windowBeats = WATERFALL_JUDGMENT_WINDOW_BEATS
): boolean {
  if (currentOnset === null || !Number.isFinite(currentOnset) || !Number.isFinite(visualBeat)) return false
  const windowValue = Number.isFinite(windowBeats) ? Math.max(0, windowBeats) : WATERFALL_JUDGMENT_WINDOW_BEATS
  return visualBeat >= currentOnset - windowValue - 1e-6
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
