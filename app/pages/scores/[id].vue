<script setup lang="ts">
import type { PlaybackSoundSource } from '~/lib/audio/instrument'
import type { InputMode } from '~/lib/audio/midi'
import { buildPracticeTargets } from '~/lib/audio/practice'
import { availableHands, combineScoreNotes, type HandMode } from '~/lib/audio/score'
import {
  annotationPageKey,
  defaultScoreView,
  loadAnnotations,
  saveAnnotation,
  STRUCTURED_PAGE_KEY,
  type ScoreView
} from '~/lib/db/annotations'
import { buildScoreRunRecord, listScoreRuns, saveScoreRun } from '~/lib/db/runs'
import { deleteScore, describeStorageError, loadScoreDetail, updateScoreMeta } from '~/lib/db/scores'
import type {
  AnnotationStroke,
  RecognitionRecord,
  ScoreDetail,
  ScoreRunRecord,
  ScoreSettingsRecord
} from '~/lib/db/schema'
import {
  clampBpm,
  DEFAULT_BEAT_TYPE,
  DEFAULT_BEATS,
  DEFAULT_BPM,
  defaultScoreSettings,
  loadScoreSettings,
  saveScoreSettings
} from '~/lib/db/settings'
import type { RecognitionStaff, RecognitionSymbol } from '~/lib/homr/recognition'
import { buildDisplayXml } from '~/lib/musicxml/display'
import { readMusicXmlSource, type MusicXmlNote, type ParsedMusicXml } from '~/lib/musicxml/document'
import { filterTrebleNotes, waterfallCoverage } from '~/lib/waterfall'

/**
 * 曲谱页（手机优先）：整份曲谱从上往下排开，播放/练习/评分推进时自动滚动到当前目标。
 *
 * 图片曲谱每页一条识别记录，这里把每页音符拼成一条全局序列（`combineScoreNotes`），
 * 练习、播放与批注覆盖整份曲谱；图片页用原图，页内坐标仍用侧车符号，箭头和锚点各页
 * 自己画。MusicXML 导入没有页面图，交给 Verovio 一次排版全部页面。三种视图（原图、
 * 五线谱、简谱）各自保存批注、互不清除；顶部 tab 切换播放、练习与评分，节拍器、视图与
 * 批注控件在左右两侧，底部只保留对应状态条和音符卡片。识别结果只读，导出的是 Worker
 * 写出的原始 MusicXML。
 */
const route = useRoute()
const toast = useToast()
const scoreId = computed(() => String(route.params.id))

const detail = shallowRef<ScoreDetail | null>(null)
const loading = ref(true)
const failure = ref<string | null>(null)

// Page name and purpose react to IndexedDB-loaded score data and renames.
const seoPage = computed(() => {
  const score = detail.value?.score
  return score === undefined ? '曲谱' : score.title
})
const seoPurpose = computed(() => {
  const score = detail.value?.score
  if (score === undefined) return '曲谱页面用于查看乐谱与批注，并提供播放、练习与评分功能。'
  const composer = score.composer ? `（${score.composer}）` : ''
  return `「${score.title}」${composer}曲谱页面，共 ${score.pageCount} 页，用于查看乐谱与批注，并提供播放、练习与评分功能。`
})
usePageSeo(seoPage, seoPurpose)

// 返回跟着曲谱归属走：谱集里的曲谱回谱集，独立曲谱回谱架；刷新或直接打开也一致。
const backTarget = computed(() => {
  const collectionId = detail.value?.score.collectionId ?? null
  return collectionId === null ? '/' : `/collections/${collectionId}`
})
const backLabel = computed(() =>
  (detail.value?.score.collectionId ?? null) === null ? '返回谱架' : '返回谱集'
)

const selectedIndex = ref<number | null>(null)
const tool = ref<'pen' | 'eraser' | null>(null)
const persistError = ref<string | null>(null)
/** 顶部 tab 选中的演奏模式；播放/暂停只操作当前模式。 */
const mode = ref<'playback' | 'practice' | 'score'>('practice')
/** 瀑布流模式（练习的一种轨道视图）：只跟随高音谱号声部。 */
const waterfallMode = ref(false)
/** Handle exposed by WaterfallTrack to gate judging to the bottom judgment zone. */
const waterfallRef = ref<{ isJudgmentReady: () => boolean } | null>(null)
/** 当前乐谱视图：加载完成后按有没有图片页取默认值（原图或五线谱）。 */
const view = ref<ScoreView>('image')
const {
  inputMode: preferredInput,
  soundSource: preferredSound,
  setInputMode: setPreferredInput,
  setSoundSource: setPreferredSound
} = useUserPreferences()
/** Input/sound choice dialogs: start flow and preference-editing menu share markup. */
const inputOpen = ref(false)
const inputPreferenceMode = ref(false)
const soundOpen = ref(false)
const soundPreferenceMode = ref(false)

const renameOpen = ref(false)
const metaTitle = ref('')
const metaComposer = ref('')
const metaSaving = ref(false)
const metaError = ref<string | null>(null)

/** 所有确认都走 Nuxt UI 对话框，不再使用浏览器原生 confirm/alert。 */
const clearOpen = ref(false)
const deleteOpen = ref(false)
const deleting = ref(false)

/** 评分成绩、历史与最近一次演奏的配置快照。 */
const detailRunOpen = ref(false)
const historyOpen = ref(false)
const activeRun = ref<ScoreRunRecord | null>(null)
const activeRunHistory = ref(false)
const recentRuns = ref<ScoreRunRecord[]>([])
const runConfig = ref({
  bpm: DEFAULT_BPM,
  beats: DEFAULT_BEATS,
  beatType: DEFAULT_BEAT_TYPE,
  handMode: 'both' as HandMode
})

const settings = ref<ScoreSettingsRecord>(defaultScoreSettings(scoreId.value))
const annotations = ref<Map<string, AnnotationStroke[]>>(new Map())
/** 每次修改前的整页快照，撤销按页恢复。 */
const history = ref<{ pageKey: string, strokes: AnnotationStroke[] }[]>([])

/** 定位点最大吸附距离（1920 宽页面坐标）：约为 1.5 个谱表间距。 */
const HEAD_SNAP_RADIUS = 60

interface PageRow {
  /** Row id within a page: sidecar systems use `system-<n>`, y-band fallback uses `band-<n>`. */
  id: string
  /** Band top and bottom in the page coordinate space. */
  top: number
  bottom: number
}

interface PageView {
  pageId: string
  pageIndex: number
  notes: MusicXmlNote[]
  /** 每个音符在页面上的落点；`null` 表示侧车没有位置。 */
  locations: ({ x: number, y: number } | null)[]
  /** Visual row bands derived from sidecar staff geometry or clustered location y bands. */
  rows: PageRow[]
  /** Row id per note (`null` when unknown). */
  noteRows: (string | null)[]
  imageBlob: Blob | null
  /** 显示的图片（优先原图）的自然尺寸；用于按原图比例展示与标注。 */
  imageSize: { width: number, height: number } | null
  /** 定位点与 data-page-width 用的页面坐标空间：侧车 page，没有时退回图片尺寸。 */
  pageSize: { width: number, height: number } | null
  /** 本页 MusicXML 的调号升降号数，简谱换算用。 */
  keyFifths: number
  musicXml: string
}

function parseRecord(record: RecognitionRecord | null): ParsedMusicXml | null {
  if (record === null || !import.meta.client) return null
  try {
    return readMusicXmlSource(record.musicXml)
  } catch {
    return null
  }
}

/**
 * 每个音符的页面落点：非休止符吸附到同谱表里最近的符头。
 *
 * 模型给的是符号的注意力点，和印刷符头平均差十几像素、最多四十几像素；R-C 上
 * 215 个音符里最近符头就是自己的符头，最大偏移 47px 仍在半个音符间距以内。
 */
function noteLocations(
  record: RecognitionRecord | null,
  notes: MusicXmlNote[]
): ({ x: number, y: number } | null)[] {
  if (record === null) return notes.map(() => null)
  const symbols = new Map<string, { staff: RecognitionStaff, symbol: RecognitionSymbol }>()
  for (const staff of record.sidecar?.staffs ?? []) {
    for (const symbol of staff.symbols) symbols.set(symbol.id, { staff, symbol })
  }
  const ids = record.noteSymbols
  return notes.map((note, index) => {
    const id = ids[index]
    const entry = id === null || id === undefined ? undefined : symbols.get(id)
    if (entry === undefined) return null
    const { staff, symbol } = entry
    if (symbol.x === null || symbol.y === null) return null
    const anchor = { x: symbol.x, y: symbol.y }
    if (note.isRest) return anchor
    let nearest: { x: number, y: number } | null = null
    let best = HEAD_SNAP_RADIUS
    for (const head of staff.notes) {
      const distance = Math.hypot(head.x - anchor.x, head.y - anchor.y)
      if (distance < best) {
        best = distance
        nearest = head
      }
    }
    return nearest ?? anchor
  })
}

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Derive visual rows for an image page.
 *
 * Sidecar staves already know which system each staff row belongs to
 * (`systemIndex` is shared by the upper and lower staves of a grand staff), so
 * notes whose symbol sits on a staff inherit that system id and the staff quad
 * gives the band in page coordinates. Notes without usable sidecar geometry
 * fall back to clustering their location y values into bands, and null
 * locations are skipped so the row lookup never throws.
 */
function buildPageRows(
  record: RecognitionRecord | null,
  notes: MusicXmlNote[],
  locations: ({ x: number, y: number } | null)[],
  pageSize: { width: number, height: number } | null
): { rows: PageRow[], noteRows: (string | null)[] } {
  const staffs = record?.sidecar?.staffs ?? []
  const staffOfSymbol = new Map<string, RecognitionStaff>()
  for (const staff of staffs) {
    for (const symbol of staff.symbols) staffOfSymbol.set(symbol.id, staff)
  }
  const systemIdOf = (staff: RecognitionStaff): string | null => (
    Number.isInteger(staff.systemIndex) ? `system-${staff.systemIndex}` : null
  )
  const drafts = new Map<string, PageRow>()
  const ensureDraft = (id: string): PageRow => {
    let draft = drafts.get(id)
    if (draft === undefined) {
      draft = { id, top: Number.POSITIVE_INFINITY, bottom: Number.NEGATIVE_INFINITY }
      drafts.set(id, draft)
    }
    return draft
  }
  const expand = (draft: PageRow, y: number): void => {
    draft.top = Math.min(draft.top, y)
    draft.bottom = Math.max(draft.bottom, y)
  }

  for (const staff of staffs) {
    const rowId = systemIdOf(staff)
    if (rowId === null) continue
    const draft = ensureDraft(rowId)
    let hasGeometry = false
    for (const point of staff.quad) {
      const y = point[1]
      if (!isFiniteNumber(y)) continue
      expand(draft, y)
      hasGeometry = true
    }
    if (hasGeometry) continue
    for (const symbol of staff.symbols) {
      if (isFiniteNumber(symbol.y)) expand(draft, symbol.y)
    }
    for (const head of staff.notes) {
      if (!isFiniteNumber(head.y)) continue
      const half = isFiniteNumber(head.height) ? Math.abs(head.height) / 2 : 0
      expand(draft, head.y - half)
      expand(draft, head.y + half)
    }
  }

  const noteRows: (string | null)[] = notes.map(() => null)
  const ids = record?.noteSymbols ?? []
  for (let index = 0; index < notes.length; index += 1) {
    const symbolId = ids[index]
    if (symbolId === null || symbolId === undefined) continue
    const staff = staffOfSymbol.get(symbolId)
    if (staff === undefined) continue
    const rowId = systemIdOf(staff)
    if (rowId === null) continue
    const draft = drafts.get(rowId)
    if (draft === undefined) continue
    noteRows[index] = rowId
    const location = locations[index]
    if (location !== null && location !== undefined && isFiniteNumber(location.y)) {
      expand(draft, location.y)
    }
  }

  const remaining: { index: number, y: number }[] = []
  for (let index = 0; index < notes.length; index += 1) {
    if (noteRows[index] !== null) continue
    const location = locations[index]
    if (location === null || location === undefined || !isFiniteNumber(location.y)) continue
    remaining.push({ index, y: location.y })
  }
  remaining.sort((left, right) => left.y - right.y)
  if (remaining.length > 0) {
    const pageHeight = pageSize?.height ?? 0
    const threshold = pageHeight > 0 ? Math.max(48, pageHeight * 0.05) : 48
    let cluster: { index: number, y: number }[] = []
    let previousY = Number.NEGATIVE_INFINITY
    let bandIndex = 0
    const flush = (): void => {
      if (cluster.length === 0) return
      const baseId = `band-${bandIndex}`
      const rowId = drafts.has(baseId) ? `fallback-${bandIndex}` : baseId
      const draft = ensureDraft(rowId)
      for (const entry of cluster) {
        noteRows[entry.index] = rowId
        expand(draft, entry.y)
      }
      bandIndex += 1
      cluster = []
    }
    for (const entry of remaining) {
      if (cluster.length > 0 && entry.y - previousY > threshold) flush()
      cluster.push(entry)
      previousY = entry.y
    }
    flush()
  }

  const padding = pageSize !== null && pageSize.height > 0
    ? Math.max(8, pageSize.height * 0.006)
    : 8
  const rows: PageRow[] = []
  for (const draft of drafts.values()) {
    if (
      !Number.isFinite(draft.top)
      || !Number.isFinite(draft.bottom)
      || draft.bottom < draft.top
    ) continue
    rows.push({ id: draft.id, top: draft.top - padding, bottom: draft.bottom + padding })
  }
  rows.sort((left, right) => left.top - right.top)
  const validIds = new Set(rows.map(row => row.id))
  for (let index = 0; index < noteRows.length; index += 1) {
    const rowId = noteRows[index]
    if (rowId !== null && rowId !== undefined && !validIds.has(rowId)) noteRows[index] = null
  }
  return { rows, noteRows }
}

/** 图片曲谱的页面列表；结构化乐谱为空。 */
const pageViews = computed<PageView[]>(() => {
  const value = detail.value
  if (value === null || !import.meta.client) return []
  return value.pages.map((entry, index) => {
    const page = entry.page
    const record = entry.recognition
    const parsed = parseRecord(record)
    // 优先显示原图；原图资源缺失时退回处理后的页面图。
    const original = page.originalAssetId === null ? undefined : value.assets.get(page.originalAssetId)
    const processed = page.processedAssetId === null ? undefined : value.assets.get(page.processedAssetId)
    const asset = original ?? processed
    const imageSize = asset !== undefined && asset.width > 0 && asset.height > 0
      ? { width: asset.width, height: asset.height }
      : null
    const sidecarPage = record?.sidecar?.page ?? null
    const pageSize = sidecarPage ?? imageSize
    const parsedNotes = parsed?.notes ?? []
    const locations = noteLocations(record, parsedNotes)
    const { rows, noteRows } = buildPageRows(record, parsedNotes, locations, pageSize)
    return {
      pageId: page.id,
      pageIndex: index,
      notes: parsedNotes,
      locations,
      rows,
      noteRows,
      imageBlob: asset?.blob ?? null,
      imageSize,
      pageSize,
      keyFifths: parsed?.keyFifths ?? 0,
      musicXml: record?.musicXml ?? ''
    }
  })
})

const pageImageUrls = useAssetUrls(() => pageViews.value.map(view => view.imageBlob))
const hasPages = computed(() => pageViews.value.length > 0)
/** 当前曲谱可切换的视图：有图片页才有原图，结构化乐谱只有简谱与五线谱。 */
const allowedViews = computed<ScoreView[]>(() => (
  hasPages.value ? ['jianpu', 'staff', 'image'] : ['jianpu', 'staff']
))

const structuredRecord = computed(() => detail.value?.recognition ?? null)
const structuredParsed = computed(() => parseRecord(structuredRecord.value))
const structuredView = computed<{ xml: string | null, error: string | null }>(() => {
  const record = structuredRecord.value
  if (record === null || !import.meta.client) return { xml: null, error: null }
  try {
    return { xml: buildDisplayXml(record.musicXml), error: null }
  } catch (exception) {
    return { xml: null, error: (exception as Error).message }
  }
})

/** 图片曲谱逐页按五线谱视图排版的渲染副本；空 XML 页没有排版结果。 */
const pageStaffViews = computed<{ xml: string | null, error: string | null }[]>(() => (
  pageViews.value.map((page) => {
    if (page.musicXml === '') return { xml: null, error: null }
    try {
      return { xml: buildDisplayXml(page.musicXml), error: null }
    } catch (exception) {
      return { xml: null, error: (exception as Error).message }
    }
  })
))

/**
 * 全局音符序列：图片曲谱按页拼接，结构化乐谱只有一页。
 * `refs` 把全局序号映射回「第几页 / 页内第几个」，页面图和 Verovio 各画各的。
 */
const combined = computed(() => {
  const pages = hasPages.value
    ? pageViews.value.map(view => ({ pageIndex: view.pageIndex, notes: view.notes }))
    : [{ pageIndex: 0, notes: structuredParsed.value?.notes ?? [] }]
  return combineScoreNotes(pages)
})
const notes = computed(() => combined.value.notes)
const noteRefs = computed(() => combined.value.refs)
const pageStarts = computed(() => combined.value.pageStarts)

const allPracticeTargets = computed(() => buildPracticeTargets(notes.value))
const practiceHands = computed(() => availableHands(allPracticeTargets.value))
/** 单谱表没有声部可筛，始终按全部手演奏。 */
const effectiveHandMode = computed<HandMode>(() => (
  practiceHands.value.size >= 2 ? settings.value.handMode : 'both'
))

/** 瀑布流只显示/跟随高音谱号音符；低音谱号与其他谱号声部不参与。 */
const waterfallTrebleNotes = computed(() => filterTrebleNotes(notes.value))
const waterfallTargets = computed(() => buildPracticeTargets(waterfallTrebleNotes.value))
const waterfallCoverageInfo = computed(() => waterfallCoverage(notes.value))
const practiceNotes = computed(() => (
  waterfallMode.value ? waterfallTrebleNotes.value : notes.value
))

const practice = usePractice(() => practiceNotes.value, {
  // 瀑布流模式下只跟随高音谱号声部，不再按左右手筛选，避免左手筛选把高音谱号目标滤空。
  handMode: () => (waterfallMode.value ? 'both' : effectiveHandMode.value),
  // Waterfall only judges keys once the current target enters the bottom judgment zone.
  judgmentGate: () => !waterfallMode.value || (waterfallRef.value?.isJudgmentReady() ?? false),
  onComplete: () => {
    toast.add({
      title: '练习完成',
      icon: 'i-lucide-check',
      color: 'primary'
    })
  }
})
const practiceOn = practice.active
const practicePhase = practice.phase
const practiceSnapshot = practice.snapshot

/** 练习时每只手的当前目标；图片页和 Verovio 页用它画箭头。 */
const practiceTargets = computed<{ index: number, hand: number }[]>(() => {
  const target = practiceSnapshot.value?.current
  if (!practiceOn.value || target === null || target === undefined) return []
  return target.hands.map(hand => ({ index: hand.lead, hand: hand.hand }))
})

/** Anchors for the floating practice hint: current target hands mapped back to pages. */
const practiceHintAnchors = computed<{ pageIndex: number, index: number }[]>(() => {
  const snapshot = practiceSnapshot.value
  const target = snapshot?.current
  if (waterfallMode.value || mode.value !== 'practice' || snapshot?.phase !== 'listening' || target === null || target === undefined) {
    return []
  }
  const refs: { pageIndex: number, index: number }[] = []
  for (const hand of target.hands) {
    const ref = noteRefs.value[hand.lead]
    if (ref === undefined) continue
    if (refs.some(entry => entry.pageIndex === ref.pageIndex && entry.index === ref.index)) continue
    refs.push({ pageIndex: ref.pageIndex, index: ref.index })
  }
  return refs
})

const practiceHintKeyFifths = computed(() => {
  const anchor = practiceHintAnchors.value[0]
  if (anchor !== undefined && hasPages.value) {
    return pageViews.value[anchor.pageIndex]?.keyFifths ?? 0
  }
  return structuredParsed.value?.keyFifths ?? 0
})

const metronome = useMetronome(
  () => settings.value.bpm,
  () => settings.value.beats
)
const metronomeOn = metronome.running
const metronomeBeat = metronome.beat
/** 暂停练习时如果节拍器开着，恢复练习时一并恢复。 */
let metronomeWasRunning = false
/** Same remembered metronome state for playback pause/resume. */
let playbackMetronomeWasRunning = false

const scoring = useScoring(
  () => notes.value,
  {
    handMode: () => effectiveHandMode.value,
    bpm: () => settings.value.bpm
  }
)
const scoringPhase = scoring.phase
const scoringSnapshot = scoring.snapshot
/** 评分进行中（含等待首音与输入错误）；完成后立即重置并弹出成绩。 */
const scoringOn = computed(() => (
  scoringPhase.value === 'waiting'
  || scoringPhase.value === 'running'
  || scoringPhase.value === 'paused'
  || scoringPhase.value === 'error'
))

const playback = usePlayback(
  () => notes.value,
  {
    handMode: () => effectiveHandMode.value,
    bpm: () => settings.value.bpm,
    soundSource: () => preferredSound.value ?? 'piano',
    onBegin: () => {
      // Every actual playback begin (start, resume, restart, seek) realigns a
      // running metronome once to beat 1; an off metronome stays off.
      if (metronomeOn.value) metronome.realign()
    },
    onComplete: () => {
      toast.add({
        title: '播放完成',
        icon: 'i-lucide-check',
        color: 'primary'
      })
    }
  }
)
const playbackPhase = playback.phase
const playbackSnapshot = playback.snapshot
const playbackOn = playback.active

const focusMode = computed(() => practiceOn.value || scoringOn.value || playbackOn.value)

/** 当前是否处于瀑布流练习界面（全屏覆盖曲谱）。 */
const waterfallActive = computed(() => mode.value === 'practice' && waterfallMode.value)

/** 瀑布流模式下没有高音谱号音符时不允许开始练习。 */
const canStartCurrent = computed(() => (
  mode.value === 'practice' && waterfallMode.value
    ? waterfallTargets.value.length > 0
    : notes.value.length > 0
))

/** 当前模式要标出的音符：播放/练习/评分互斥，由顶部 tab 决定显示哪一边。 */
const activeTargets = computed<{ index: number, hand: number }[]>(() => {
  if (mode.value === 'playback' && playbackOn.value) {
    const target = playbackSnapshot.value?.current
    if (target === null || target === undefined) return []
    return target.hands.map(hand => ({ index: hand.lead, hand: hand.hand }))
  }
  if (mode.value === 'practice' && practiceOn.value) return practiceTargets.value
  const current = scoringSnapshot.value?.current
  if (mode.value !== 'score' || !scoringOn.value || current === null || current === undefined) return []
  return [{ index: current.index, hand: current.hand }]
})

const selectedNote = computed(() => {
  const index = selectedIndex.value
  return index === null ? null : notes.value[index] ?? null
})
const selectedRef = computed(() => {
  const index = selectedIndex.value
  return index === null ? null : noteRefs.value[index] ?? null
})
const selectedPageLabel = computed(() => {
  if (pageViews.value.length <= 1) return undefined
  const ref = selectedRef.value
  return ref === null ? undefined : `第 ${ref.pageIndex + 1} 页`
})

/** 当前视图用到的批注键：撤销、清空只看这一组，切视图不会清掉其他视图的批注。 */
const currentViewPageKeys = computed<string[]>(() => {
  if (!hasPages.value) {
    return [annotationPageKey(view.value === 'jianpu' ? 'jianpu' : 'staff', STRUCTURED_PAGE_KEY)]
  }
  return pageViews.value.map(page => annotationPageKey(view.value, page.pageId))
})

const hasAnnotations = computed(() => (
  currentViewPageKeys.value.some(pageKey => strokesFor(pageKey).length > 0)
))
const canUndo = computed(() => (
  history.value.some(entry => currentViewPageKeys.value.includes(entry.pageKey))
))

function strokesFor(pageKey: string): AnnotationStroke[] {
  return annotations.value.get(pageKey) ?? []
}

function selectedIndexForPage(pageIndex: number): number | null {
  const ref = selectedRef.value
  return ref !== null && ref.pageIndex === pageIndex ? ref.index : null
}

/** 当前练习/评分目标拆到某一页：把全局序号换成页内序号。 */
function targetsForPage(pageIndex: number): { index: number, hand: number }[] {
  const list: { index: number, hand: number }[] = []
  for (const target of activeTargets.value) {
    const ref = noteRefs.value[target.index]
    if (ref !== undefined && ref.pageIndex === pageIndex) {
      list.push({ index: ref.index, hand: target.hand })
    }
  }
  return list
}

function select(index: number): void {
  if (index < 0 || index >= notes.value.length) return
  selectedIndex.value = index
  if (practiceOn.value) practice.seek(index)
  if (mode.value === 'playback' && playbackOn.value) playback.seek(index)
}

function selectPage(pageIndex: number, localIndex: number): void {
  select((pageStarts.value[pageIndex] ?? 0) + localIndex)
}

function patchSettings(patch: Partial<ScoreSettingsRecord>): void {
  const next: ScoreSettingsRecord = {
    ...settings.value,
    ...patch,
    bpm: clampBpm(patch.bpm ?? settings.value.bpm),
    updatedAt: Date.now()
  }
  settings.value = next
  void saveScoreSettings(next)
    .then(() => {
      persistError.value = null
    })
    .catch((exception: unknown) => {
      persistError.value = `设置保存失败：${describeStorageError(exception)}`
    })
}

function adjustBpm(delta: number): void {
  patchSettings({ bpm: clampBpm(settings.value.bpm + delta) })
}

function setBpm(value: number): void {
  patchSettings({ bpm: clampBpm(value) })
}

function setRhythm(beats: number, beatType: number): void {
  patchSettings({ beats, beatType })
}

/** 点手形图标切换声部：两只都亮时关掉一只，只亮一只时点另一只补回双手。 */
function selectHand(hand: number): void {
  if (!practiceHands.value.has(hand)) return
  const active = new Set<number>(
    settings.value.handMode === 'both' ? [0, 1] : [settings.value.handMode === 'right' ? 0 : 1]
  )
  if (active.has(hand)) {
    if (active.size === 1) return
    active.delete(hand)
  } else {
    active.add(hand)
  }
  const nextMode: HandMode = active.size === 2 ? 'both' : active.has(0) ? 'right' : 'left'
  if (nextMode === settings.value.handMode) return
  patchSettings({ handMode: nextMode })
  // 练习、评分或播放中换声部要按新的目标重建跟踪器 / 播放时间线。
  if (practiceOn.value) void practice.restart(preferredInput.value ?? 'microphone')
  if (scoringOn.value) void restartScoring()
  if (playbackOn.value) {
    playbackMetronomeWasRunning = false
    void playback.restart()
  }
}

function toggleMetronome(): void {
  // A manual toggle while playback is paused decides what resume will respect.
  if (playbackPhase.value === 'paused') playbackMetronomeWasRunning = false
  metronome.toggle()
}

/** 顶部 tab 切换模式：离开时直接丢掉另一边的会话，不产生成绩。 */
function selectMode(next: 'playback' | 'practice' | 'score'): void {
  if (mode.value === next) return
  if (practiceOn.value) stopPractice()
  if (next !== 'practice') waterfallMode.value = false
  if (scoringPhase.value !== 'idle') scoring.reset()
  if (playbackOn.value) playback.stop()
  metronomeWasRunning = false
  playbackMetronomeWasRunning = false
  closeInputDialog()
  closeSoundDialog()
  mode.value = next
  resetRowFollow()
}

/** 从右上角 ⋯ 菜单进入/退出瀑布流模式；进入时切到练习模式并重置旧会话。 */
function setWaterfallMode(enabled: boolean): void {
  if (waterfallMode.value === enabled) return
  if (practiceOn.value) stopPractice()
  waterfallMode.value = enabled
  if (!enabled) return
  if (mode.value !== 'practice') {
    if (scoringPhase.value !== 'idle') scoring.reset()
    if (playbackOn.value) playback.stop()
    metronomeWasRunning = false
    playbackMetronomeWasRunning = false
    closeInputDialog()
    closeSoundDialog()
    mode.value = 'practice'
  }
  resetRowFollow()
}

function toggleWaterfallMode(): void {
  setWaterfallMode(!waterfallMode.value)
}

/** 切换乐谱视图：只改变显示与当前批注范围，不打断正在进行的演奏。 */
function switchView(next: ScoreView): void {
  if (!allowedViews.value.includes(next)) return
  view.value = next
  // Choosing a score view from the left toolbar also exits fullscreen waterfall mode.
  if (waterfallMode.value) setWaterfallMode(false)
}

function openInputDialog(preference = false): void {
  inputPreferenceMode.value = preference
  inputOpen.value = true
}

function closeInputDialog(): void {
  inputOpen.value = false
  inputPreferenceMode.value = false
}

function openSoundDialog(preference = false): void {
  soundPreferenceMode.value = preference
  soundOpen.value = true
}

function closeSoundDialog(): void {
  soundOpen.value = false
  soundPreferenceMode.value = false
}

/** Input dialog choice: saves the preference and starts only in start mode. */
function confirmInput(input: InputMode): void {
  const preference = inputPreferenceMode.value
  closeInputDialog()
  setPreferredInput(input)
  if (preference) return
  if (mode.value === 'practice') {
    resetRowFollow()
    void practice.start(input)
    return
  }
  if (mode.value === 'score') void beginScoring(input)
}

/** Sound dialog choice: saves the preference and starts only in start mode. */
function confirmSound(source: PlaybackSoundSource): void {
  const preference = soundPreferenceMode.value
  closeSoundDialog()
  setPreferredSound(source)
  if (preference) return
  playbackMetronomeWasRunning = false
  void playback.start()
}

/** 开始练习：暂停时直接继续；有保存的输入方式直接开始，否则先选输入方式。 */
function startPractice(): void {
  if (scoringOn.value) scoring.stop()
  const phase = practice.phase.value
  if (phase === 'paused') {
    practice.resume()
    if (metronomeWasRunning) void metronome.start()
    metronomeWasRunning = false
    return
  }
  if (phase === 'listening' || phase === 'starting') return
  const stored = preferredInput.value
  if (stored !== null) {
    resetRowFollow()
    void practice.start(stored)
    return
  }
  openInputDialog()
}

function pausePractice(): void {
  if (practice.phase.value !== 'listening') return
  metronomeWasRunning = metronomeOn.value
  if (metronomeWasRunning) metronome.stop()
  practice.pause()
}

function stopPractice(): void {
  practice.stop()
  metronomeWasRunning = false
}

/**
 * 真正开始评分：重置已结束/出错的上一轮，快照当前 BPM 与声部后打开输入。
 * 只由输入方式对话框、重来或成绩对话框的重试调用，不再弹输入方式对话框。
 */
async function beginScoring(input: InputMode): Promise<void> {
  const phase = scoringPhase.value
  if (phase === 'finished' || phase === 'error') scoring.reset()
  runConfig.value = {
    bpm: settings.value.bpm,
    beats: settings.value.beats,
    beatType: settings.value.beatType,
    handMode: effectiveHandMode.value
  }
  resetRowFollow()
  const started = scoring.start(input)
  followActiveTarget()
  await started
}

/** 开始评分：暂停时直接继续；有保存的输入方式直接开始，否则先选输入方式。 */
function startScoring(): void {
  if (practiceOn.value) stopPractice()
  const phase = scoringPhase.value
  if (phase === 'paused') {
    scoring.resume()
    return
  }
  if (phase === 'waiting' || phase === 'running') return
  const stored = preferredInput.value
  if (stored !== null) {
    void beginScoring(stored)
    return
  }
  openInputDialog()
}

function stopScoring(): void {
  scoring.stop()
}

/** 重来也要重新快照当前 BPM 与声部；直接沿用保存的输入方式，不弹对话框。 */
async function restartScoring(): Promise<void> {
  resetRowFollow()
  scoring.reset()
  await beginScoring(preferredInput.value ?? 'microphone')
}

function pausePlayback(): void {
  if (playbackPhase.value !== 'playing') return
  playbackMetronomeWasRunning = metronomeOn.value
  if (playbackMetronomeWasRunning) metronome.stop()
  playback.pause()
}

function resumePlayback(): void {
  if (playbackPhase.value !== 'paused') return
  const restoreMetronome = playbackMetronomeWasRunning
  playbackMetronomeWasRunning = false
  // Start a running context synchronously so `onBegin` realigns it once to the
  // new playback origin; if resume waits on audio permission, `start()` still
  // resets the grid from beat 1 when it completes.
  if (restoreMetronome) void metronome.start()
  playback.resume()
}

/** 播放开始：有保存的播放音色直接开始，否则先选播放音色。 */
function startPlayback(): void {
  const stored = preferredSound.value
  if (stored !== null) {
    playbackMetronomeWasRunning = false
    void playback.start()
    return
  }
  openSoundDialog()
}

/** 播放/暂停共用一个按钮：正在听就暂停，否则开始或继续。 */
function toggleCurrent(): void {
  if (mode.value === 'playback') {
    if (playbackPhase.value === 'playing') pausePlayback()
    else if (playbackPhase.value === 'paused') resumePlayback()
    else startPlayback()
    return
  }
  if (mode.value === 'practice') {
    if (practice.phase.value === 'listening') pausePractice()
    else startPractice()
    return
  }
  if (scoringPhase.value === 'waiting' || scoringPhase.value === 'running') pauseScoring()
  else startScoring()
}

function pauseScoring(): void {
  scoring.pause()
}

function stopCurrent(): void {
  resetRowFollow()
  if (mode.value === 'playback') {
    playbackMetronomeWasRunning = false
    playback.stop()
  } else if (mode.value === 'practice') {
    stopPractice()
  } else {
    stopScoring()
  }
}

/** 评分结束：先弹出成绩，再把记录写入本机；写库失败也不影响查看。 */
watch(scoringPhase, (phase) => {
  if (phase !== 'finished') return
  const summary = scoring.summary.value
  if (summary === null) {
    scoring.reset()
    return
  }
  const input = {
    scoreId: scoreId.value,
    bpm: runConfig.value.bpm,
    beats: runConfig.value.beats,
    beatType: runConfig.value.beatType,
    handMode: runConfig.value.handMode,
    summary
  }
  const local = buildScoreRunRecord(input)
  activeRun.value = local
  activeRunHistory.value = false
  detailRunOpen.value = true
  scoring.reset()
  void saveScoreRun(input)
    .then((record) => {
      recentRuns.value = [record, ...recentRuns.value]
      if (activeRun.value?.id === local.id) activeRun.value = record
    })
    .catch((exception: unknown) => {
      persistError.value = `成绩保存失败：${describeStorageError(exception)}`
    })
})

function retryScoring(): void {
  activeRun.value = null
  activeRunHistory.value = false
  void beginScoring(preferredInput.value ?? 'microphone')
}

async function openHistory(): Promise<void> {
  historyOpen.value = true
  try {
    recentRuns.value = await listScoreRuns(scoreId.value)
  } catch (exception) {
    persistError.value = `评分记录读取失败：${describeStorageError(exception)}`
  }
}

function openRun(run: ScoreRunRecord): void {
  activeRun.value = run
  activeRunHistory.value = true
  detailRunOpen.value = true
}

function toggleTool(next: 'pen' | 'eraser'): void {
  tool.value = tool.value === next ? null : next
}

function remember(pageKey: string): void {
  history.value = [...history.value.slice(-49), { pageKey, strokes: strokesFor(pageKey) }]
}

function commit(pageKey: string, strokes: AnnotationStroke[]): void {
  const next = new Map(annotations.value)
  next.set(pageKey, strokes)
  annotations.value = next
  void saveAnnotation(scoreId.value, pageKey, strokes)
    .then(() => {
      persistError.value = null
    })
    .catch((exception: unknown) => {
      persistError.value = `批注保存失败：${describeStorageError(exception)}`
    })
}

function addStroke(pageKey: string, stroke: AnnotationStroke): void {
  remember(pageKey)
  commit(pageKey, [...strokesFor(pageKey), stroke])
}

function replaceStrokes(pageKey: string, strokes: AnnotationStroke[]): void {
  remember(pageKey)
  commit(pageKey, strokes)
}

function undoAnnotation(): void {
  const keys = currentViewPageKeys.value
  let found: { pageKey: string, strokes: AnnotationStroke[] } | null = null
  let foundIndex = -1
  for (let index = history.value.length - 1; index >= 0; index -= 1) {
    const entry = history.value[index]
    if (entry !== undefined && keys.includes(entry.pageKey)) {
      found = entry
      foundIndex = index
      break
    }
  }
  if (found === null) return
  history.value = history.value.filter((_, index) => index !== foundIndex)
  commit(found.pageKey, found.strokes)
}

function clearAnnotations(): void {
  if (!hasAnnotations.value) return
  clearOpen.value = true
}

async function performClearAnnotations(): Promise<void> {
  const keys = currentViewPageKeys.value.filter(key => strokesFor(key).length > 0)
  if (keys.length === 0) {
    clearOpen.value = false
    return
  }
  history.value = [
    ...history.value.slice(-49),
    ...keys.map(pageKey => ({ pageKey, strokes: strokesFor(pageKey) }))
  ]
  const next = new Map(annotations.value)
  for (const key of keys) next.set(key, [])
  annotations.value = next
  clearOpen.value = false
  for (const key of keys) {
    try {
      await saveAnnotation(scoreId.value, key, [])
    } catch (exception) {
      persistError.value = `批注保存失败：${describeStorageError(exception)}`
      return
    }
  }
  persistError.value = null
}

/**
 * Shared row-based follow-scroll for playback, practice and scoring.
 *
 * Each view marks its note anchors with `data-note-row` and its visual row or
 * system bands with `data-scroll-row`. The page scrolls to the active target's
 * row band only when the target crosses to a different `(view, page, row)` key;
 * moves inside the same row leave the viewport untouched. Stopping/completing a
 * run, switching views or restarting resets the remembered row so the first
 * target of a new run is positioned again.
 */
let followedRow: string | null = null

function resetRowFollow(): void {
  followedRow = null
}

interface RowBand {
  top: number
  height: number
}

function rowBand(page: Element, rowId: string): RowBand | null {
  const markers = page.querySelectorAll(`[data-scroll-row="${CSS.escape(rowId)}"]`)
  let top = Number.POSITIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const marker of markers) {
    const rect = marker.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    top = Math.min(top, rect.top)
    bottom = Math.max(bottom, rect.bottom)
  }
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || bottom <= top) return null
  return { top, height: bottom - top }
}

/**
 * Resolve the container that holds a page's row markers. Paged views expose
 * `data-page-index`; the structured staff view intentionally has no pager
 * wrapper, so its single rendered surface is used as the scope instead.
 */
function followScope(pageIndex: number): Element | null {
  const paged = document.querySelector(`[data-page-index="${pageIndex}"]`)
  if (paged !== null) return paged
  if (view.value === 'staff' && !hasPages.value) {
    return document.querySelector('[data-test="score-surface"]')
  }
  return null
}

function scrollToFollowRow(index: number): void {
  if (waterfallMode.value) return
  const ref = noteRefs.value[index]
  if (ref === undefined) return
  const page = followScope(ref.pageIndex)
  if (page === null) return
  const anchor = page.querySelector(`[data-note-anchor="${ref.index}"]`)
  if (anchor === null) return
  const rowId = anchor.getAttribute('data-note-row')
    ?? anchor.closest('[data-scroll-row]')?.getAttribute('data-scroll-row')
    ?? null
  if (rowId === null || rowId === '') return
  const key = `${view.value}:${ref.pageIndex}:${rowId}`
  if (followedRow === key) return
  const band = rowBand(page, rowId)
  if (band === null) return
  followedRow = key
  const viewport = window.innerHeight || document.documentElement.clientHeight
  const offset = band.top + band.height / 2 - viewport / 2
  if (Math.abs(offset) < 1) return
  window.scrollBy({ top: offset, behavior: 'smooth' })
}

function followActiveTarget(): void {
  if (waterfallMode.value) return
  const target = activeTargets.value[0]
  if (target === undefined) return
  const index = target.index
  void nextTick(() => scrollToFollowRow(index))
}

function handleRowsChanged(): void {
  followActiveTarget()
}

function handleScoreRendered(): void {
  followActiveTarget()
}

watch(
  () => activeTargets.value[0]?.index ?? null,
  (index) => {
    if (index === null) {
      resetRowFollow()
      return
    }
    followActiveTarget()
  }
)

watch(view, () => {
  resetRowFollow()
  followActiveTarget()
})

watch(
  () => focusMode.value,
  (active) => {
    if (!active) resetRowFollow()
  }
)

async function load(): Promise<void> {
  loading.value = true
  failure.value = null
  try {
    const value = await loadScoreDetail(scoreId.value)
    if (value === null) {
      failure.value = '这份曲谱已经不在谱架上了，可能被删除了。'
      return
    }
    detail.value = value
    view.value = defaultScoreView(value.pages.length > 0)
    metaTitle.value = value.score.title
    metaComposer.value = value.score.composer

    const record = value.recognition ?? value.pages[0]?.recognition ?? null
    const parsed = parseRecord(record)
    const fallback = defaultScoreSettings(scoreId.value, parsed?.timeSignature ?? null)
    try {
      settings.value = await loadScoreSettings(scoreId.value, fallback)
    } catch {
      settings.value = fallback
    }
    try {
      annotations.value = await loadAnnotations(scoreId.value)
    } catch {
      annotations.value = new Map()
    }
  } catch (exception) {
    failure.value = describeStorageError(exception)
  } finally {
    loading.value = false
  }
}

onMounted(load)

/** Esc 退出全屏瀑布流模式；顶部既有菜单与模式 tab 仍然可用。 */
function handleWaterfallEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !waterfallMode.value) return
  event.preventDefault()
  setWaterfallMode(false)
}

onMounted(() => {
  window.addEventListener('keydown', handleWaterfallEscape)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleWaterfallEscape)
})

function openRename(): void {
  metaTitle.value = detail.value?.score.title ?? ''
  metaComposer.value = detail.value?.score.composer ?? ''
  metaError.value = null
  renameOpen.value = true
}

async function saveMeta(): Promise<void> {
  if (detail.value === null) return
  metaSaving.value = true
  metaError.value = null
  try {
    await updateScoreMeta(scoreId.value, { title: metaTitle.value, composer: metaComposer.value })
    detail.value = {
      ...detail.value,
      score: {
        ...detail.value.score,
        title: metaTitle.value.trim() || detail.value.score.title,
        composer: metaComposer.value.trim()
      }
    }
    renameOpen.value = false
  } catch (exception) {
    metaError.value = `保存失败：${describeStorageError(exception)}`
  } finally {
    metaSaving.value = false
  }
}

function safeName(title: string): string {
  return title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'score'
}

function downloadXml(musicXml: string, fileName: string): void {
  if (musicXml === '') return
  const url = URL.createObjectURL(
    new Blob([musicXml], { type: 'application/vnd.recordare.musicxml+xml' })
  )
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 图片曲谱逐页导出，结构化乐谱只有一份。 */
function exportMusicXml(): void {
  const title = safeName(detail.value?.score.title ?? 'score')
  const pages = pageViews.value.filter(view => view.musicXml !== '')
  if (pages.length > 0) {
    pages.forEach((view, index) => {
      const suffix = pages.length > 1 ? `-第${view.pageIndex + 1}页` : ''
      window.setTimeout(() => downloadXml(view.musicXml, `${title}${suffix}.musicxml`), index * 250)
    })
    return
  }
  const record = structuredRecord.value
  if (record !== null) downloadXml(record.musicXml, `${title}.musicxml`)
}

function remove(): void {
  if (detail.value === null) return
  deleteOpen.value = true
}

async function performRemove(): Promise<void> {
  deleting.value = true
  try {
    await deleteScore(scoreId.value)
    deleteOpen.value = false
    await navigateTo('/')
  } catch (exception) {
    deleteOpen.value = false
    persistError.value = `删除失败：${describeStorageError(exception)}`
  } finally {
    deleting.value = false
  }
}

const menuItems = computed(() => {
  const inputLabel = preferredInput.value === 'microphone'
    ? '麦克风'
    : preferredInput.value === 'midi' ? 'MIDI' : '每次询问'
  const soundLabel = preferredSound.value === 'piano'
    ? '钢琴'
    : preferredSound.value === 'violin' ? '小提琴' : '每次询问'
  return [
    [{ label: '编辑信息', icon: 'i-lucide-pencil', onSelect: openRename }],
    [{
      label: `输入方式：${inputLabel}`,
      icon: 'i-lucide-mic',
      onSelect: () => openInputDialog(true)
    }],
    [{
      label: waterfallMode.value ? '退出瀑布流模式' : '瀑布流模式',
      icon: 'i-lucide-waves',
      onSelect: toggleWaterfallMode
    }],
    [{
      label: `播放音色：${soundLabel}`,
      icon: 'i-lucide-music',
      onSelect: () => openSoundDialog(true)
    }],
    [{ label: '评分记录', icon: 'i-lucide-history', onSelect: () => void openHistory() }],
    [{
      label: pageViews.value.length > 1 ? '导出全部 MusicXML' : '导出 MusicXML',
      icon: 'i-lucide-download',
      onSelect: exportMusicXml
    }],
    [{ label: '删除曲谱', icon: 'i-lucide-trash-2', onSelect: remove }]
  ]
})
</script>

<template>
  <div
    class="min-h-dvh bg-default"
    :class="focusMode ? 'pb-32' : 'pb-8'"
  >
    <div
      v-if="loading"
      class="flex items-center justify-center gap-2 px-4 py-16 text-sm text-muted"
    >
      <UIcon
        name="i-lucide-loader-circle"
        class="size-4 animate-spin"
      />
      正在打开曲谱
    </div>

    <div
      v-else-if="failure"
      class="mx-auto grid max-w-4xl gap-4 px-4 py-10"
    >
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        title="无法打开曲谱"
        :description="failure"
        data-test="score-failure"
      />
      <UButton
        to="/"
        variant="outline"
        color="neutral"
        icon="i-lucide-chevron-left"
        label="返回谱架"
        class="justify-self-start"
      />
    </div>

    <template v-else-if="detail">
      <PageHeader
        :title="detail.score.title"
        :back="backTarget"
        :back-label="backLabel"
      >
        <template #center>
          <div
            class="grid grid-cols-3 gap-1 rounded-lg bg-elevated p-1"
            role="tablist"
            aria-label="演奏模式"
          >
            <button
              type="button"
              role="tab"
              data-test="mode-playback"
              :aria-selected="mode === 'playback'"
              class="flex items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-medium transition"
              :class="mode === 'playback' ? 'bg-default text-highlighted shadow-sm' : 'text-muted hover:text-default'"
              @click="selectMode('playback')"
            >
              <UIcon
                name="i-lucide-play"
                class="hidden size-4 sm:block"
              />
              播放
            </button>
            <button
              type="button"
              role="tab"
              data-test="mode-practice"
              :aria-selected="mode === 'practice'"
              class="flex items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-medium transition"
              :class="mode === 'practice' ? 'bg-default text-highlighted shadow-sm' : 'text-muted hover:text-default'"
              @click="selectMode('practice')"
            >
              <UIcon
                name="i-lucide-music"
                class="hidden size-4 sm:block"
              />
              练习
            </button>
            <button
              type="button"
              role="tab"
              data-test="mode-score"
              :aria-selected="mode === 'score'"
              class="flex items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-medium transition"
              :class="mode === 'score' ? 'bg-default text-highlighted shadow-sm' : 'text-muted hover:text-default'"
              @click="selectMode('score')"
            >
              <UIcon
                name="i-lucide-gauge"
                class="hidden size-4 sm:block"
              />
              评分
            </button>
          </div>
        </template>
        <UDropdownMenu :items="menuItems">
          <UButton
            icon="i-lucide-ellipsis-vertical"
            color="neutral"
            variant="ghost"
            size="sm"
            aria-label="更多操作"
          />
        </UDropdownMenu>
      </PageHeader>

      <div class="mx-auto flex max-w-4xl items-start gap-0.5 px-4 sm:gap-2">
        <ScoreControlsLeft
          :view="view"
          :available-views="allowedViews"
          :bpm="settings.bpm"
          :beats="settings.beats"
          :beat-type="settings.beatType"
          :beat="metronomeBeat"
          :metronome-on="metronomeOn"
          :hand-mode="settings.handMode"
          :hands="practiceHands"
          :waterfall="waterfallActive"
          :style="waterfallActive ? { zIndex: 50 } : undefined"
          @select-view="switchView"
          @select-waterfall="toggleWaterfallMode"
          @toggle-metronome="toggleMetronome"
          @adjust-bpm="adjustBpm"
          @set-bpm="setBpm"
          @set-rhythm="setRhythm"
          @select-hand="selectHand"
        />

        <main class="min-w-0 flex-1 py-1">
          <div
            v-if="persistError"
            class="mb-2"
          >
            <UAlert
              color="warning"
              variant="subtle"
              icon="i-lucide-triangle-alert"
              :title="persistError"
              data-test="persist-error"
            />
          </div>

          <template v-if="waterfallActive">
            <WaterfallTrack
              ref="waterfallRef"
              :targets="waterfallTargets"
              :snapshot="practiceSnapshot"
              :bpm="settings.bpm"
              :all-note-count="waterfallCoverageInfo.total"
              :treble-note-count="waterfallCoverageInfo.treble"
              :bass-note-count="waterfallCoverageInfo.bass"
              :score-key="scoreId"
            />
          </template>

          <template v-else-if="view === 'image' && hasPages">
            <div
              v-for="page in pageViews"
              :key="page.pageId"
              class="relative mb-2 overflow-hidden rounded-sm bg-white shadow-sm"
              :data-page-index="page.pageIndex"
              :data-page-id="page.pageId"
            >
              <PageImage
                :image-url="pageImageUrls[page.pageIndex] ?? null"
                :page="page.pageSize"
                :image-size="page.imageSize"
                :locations="page.locations"
                :rows="page.rows"
                :note-rows="page.noteRows"
                :selected-index="focusMode ? null : selectedIndexForPage(page.pageIndex)"
                :active-targets="targetsForPage(page.pageIndex)"
                @select="(index) => selectPage(page.pageIndex, index)"
              />
              <AnnotationLayer
                :strokes="strokesFor(annotationPageKey('image', page.pageId))"
                :tool="tool"
                @stroke="(stroke) => addStroke(annotationPageKey('image', page.pageId), stroke)"
                @replace="(strokes) => replaceStrokes(annotationPageKey('image', page.pageId), strokes)"
              />
            </div>
          </template>

          <template v-else-if="view === 'staff' && hasPages">
            <div
              v-for="(page, index) in pageViews"
              :key="page.pageId"
              class="relative mb-2 bg-white"
              :data-page-index="page.pageIndex"
              :data-page-id="page.pageId"
            >
              <template v-if="pageStaffViews[index]?.error">
                <UAlert
                  color="warning"
                  variant="subtle"
                  icon="i-lucide-triangle-alert"
                  title="这一页乐谱无法排版"
                  :description="pageStaffViews[index]?.error ?? ''"
                />
              </template>
              <template v-else-if="pageStaffViews[index]?.xml">
                <EngravedScore
                  :xml="pageStaffViews[index]?.xml ?? ''"
                  :selected-index="focusMode ? null : selectedIndexForPage(page.pageIndex)"
                  :current-targets="targetsForPage(page.pageIndex)"
                  @select="(local) => selectPage(page.pageIndex, local)"
                  @rendered="handleScoreRendered"
                />
                <AnnotationLayer
                  :strokes="strokesFor(annotationPageKey('staff', page.pageId))"
                  :tool="tool"
                  @stroke="(stroke) => addStroke(annotationPageKey('staff', page.pageId), stroke)"
                  @replace="(strokes) => replaceStrokes(annotationPageKey('staff', page.pageId), strokes)"
                />
              </template>
              <div
                v-else
                class="grid aspect-4/3 place-items-center px-6 text-center text-sm text-muted"
              >
                这一页没有可显示的乐谱。
              </div>
            </div>
          </template>

          <template v-else-if="view === 'jianpu' && hasPages">
            <JianpuScore
              v-for="page in pageViews"
              :key="page.pageId"
              class="mb-2"
              :notes="page.notes"
              :page-index="page.pageIndex"
              :page-id="page.pageId"
              :key-fifths="page.keyFifths"
              :selected-index="focusMode ? null : selectedIndexForPage(page.pageIndex)"
              :active-targets="targetsForPage(page.pageIndex)"
              :strokes="strokesFor(annotationPageKey('jianpu', page.pageId))"
              :tool="tool"
              @select="(local) => selectPage(page.pageIndex, local)"
              @stroke="(stroke) => addStroke(annotationPageKey('jianpu', page.pageId), stroke)"
              @replace="(strokes) => replaceStrokes(annotationPageKey('jianpu', page.pageId), strokes)"
              @rows="handleRowsChanged"
            />
          </template>

          <template v-else-if="view === 'jianpu'">
            <JianpuScore
              v-if="structuredParsed !== null && structuredParsed.notes.length > 0"
              class="mb-2"
              :notes="structuredParsed.notes"
              :page-index="0"
              :page-id="null"
              :key-fifths="structuredParsed.keyFifths ?? 0"
              :selected-index="focusMode ? null : selectedIndex"
              :active-targets="activeTargets"
              :strokes="strokesFor(annotationPageKey('jianpu', STRUCTURED_PAGE_KEY))"
              :tool="tool"
              @select="select"
              @stroke="(stroke) => addStroke(annotationPageKey('jianpu', STRUCTURED_PAGE_KEY), stroke)"
              @replace="(strokes) => replaceStrokes(annotationPageKey('jianpu', STRUCTURED_PAGE_KEY), strokes)"
              @rows="handleRowsChanged"
            />
            <div
              v-else
              class="grid aspect-4/3 place-items-center px-6 text-center text-sm text-muted"
            >
              没有可显示的乐谱。
            </div>
          </template>

          <template v-else>
            <UAlert
              v-if="structuredView.error"
              color="warning"
              variant="subtle"
              icon="i-lucide-triangle-alert"
              title="这份乐谱无法排版"
              :description="structuredView.error"
            />
            <div
              v-if="structuredView.xml !== null"
              class="relative bg-white"
            >
              <EngravedScore
                :xml="structuredView.xml"
                :selected-index="focusMode ? null : selectedIndex"
                :current-targets="activeTargets"
                @select="select"
                @rendered="handleScoreRendered"
              />
              <AnnotationLayer
                :strokes="strokesFor(annotationPageKey('staff', STRUCTURED_PAGE_KEY))"
                :tool="tool"
                @stroke="(stroke) => addStroke(annotationPageKey('staff', STRUCTURED_PAGE_KEY), stroke)"
                @replace="(strokes) => replaceStrokes(annotationPageKey('staff', STRUCTURED_PAGE_KEY), strokes)"
              />
            </div>
            <div
              v-else-if="!structuredView.error"
              class="grid aspect-4/3 place-items-center px-6 text-center text-sm text-muted"
            >
              没有可显示的乐谱。
            </div>
          </template>
        </main>

        <ScoreControlsRight
          :mode="mode"
          :playback-phase="playbackPhase"
          :practice-phase="practicePhase"
          :score-phase="scoringPhase"
          :can-start="canStartCurrent"
          :tool="tool"
          :can-undo="canUndo"
          :has-annotations="hasAnnotations"
          :waterfall="waterfallActive"
          :style="waterfallActive ? { zIndex: 50 } : undefined"
          @toggle="toggleCurrent"
          @stop="stopCurrent"
          @pen="toggleTool('pen')"
          @eraser="toggleTool('eraser')"
          @undo="undoAnnotation"
          @clear="clearAnnotations"
        />
      </div>

      <div
        v-if="mode === 'playback' && playbackOn"
        class="fixed inset-x-0 bottom-0 z-30"
      >
        <PlaybackPanel :snapshot="playbackSnapshot" />
      </div>

      <div
        v-else-if="mode === 'practice' && practiceOn && !waterfallMode"
        class="fixed inset-x-0 bottom-0 z-30"
      >
        <PracticePanel :snapshot="practiceSnapshot" />
      </div>

      <div
        v-else-if="mode === 'score' && scoringOn"
        class="fixed inset-x-0 bottom-0 z-30"
      >
        <ScorePanel :snapshot="scoringSnapshot" />
      </div>

      <div
        v-else-if="selectedNote && selectedIndex !== null"
        class="fixed inset-x-0 bottom-0 z-30 border-t border-default bg-default/95 backdrop-blur"
      >
        <div class="mx-auto max-w-4xl">
          <NoteDetails
            :key="selectedIndex"
            :index="selectedIndex"
            :total="notes.length"
            :note="selectedNote"
            :page-label="selectedPageLabel"
            @close="selectedIndex = null"
          />
        </div>
      </div>

      <PracticeHint
        v-if="mode === 'practice' && !waterfallMode"
        :snapshot="practiceSnapshot"
        :view="view"
        :key-fifths="practiceHintKeyFifths"
        :anchors="practiceHintAnchors"
      />

      <ConfirmDialog
        v-model:open="clearOpen"
        title="清空批注"
        description="当前视图上的所有笔画都会被清除，之后仍可以用撤销恢复。"
        confirm-label="清空"
        confirm-color="error"
        @confirm="performClearAnnotations"
      />

      <ConfirmDialog
        v-model:open="deleteOpen"
        title="删除曲谱"
        :description="`删除「${detail.score.title}」？这份曲谱的页面、批注和成绩会一起删除。`"
        confirm-label="删除"
        confirm-color="error"
        :loading="deleting"
        @confirm="performRemove"
      />

      <ScoreResultDialog
        v-model:open="detailRunOpen"
        :run="activeRun"
        :history="activeRunHistory"
        @retry="retryScoring"
      />

      <ScoreHistoryDialog
        v-model:open="historyOpen"
        :runs="recentRuns"
        @select="openRun"
      />

      <UModal v-model:open="inputOpen">
        <template #header>
          <h2 class="text-base font-semibold">
            选择输入方式
          </h2>
        </template>
        <template #body>
          <div
            class="grid gap-2"
            data-test="input-dialog"
          >
            <button
              type="button"
              class="flex items-center gap-3 rounded-lg border border-default px-4 py-3 text-left transition-colors"
              :class="preferredInput === 'microphone' ? 'bg-amber-50 ring-2 ring-amber-500' : 'hover:bg-elevated'"
              data-test="input-microphone"
              @click="confirmInput('microphone')"
            >
              <UIcon
                name="i-lucide-mic"
                class="size-5 shrink-0 text-muted"
              />
              <span class="min-w-0 flex-1">
                <span class="block text-base font-medium text-highlighted">麦克风</span>
                <span class="block text-xs text-muted">用设备麦克风听辨演奏的音高，适合声学乐器。</span>
              </span>
            </button>
            <button
              type="button"
              class="flex items-center gap-3 rounded-lg border border-default px-4 py-3 text-left transition-colors"
              :class="preferredInput === 'midi' ? 'bg-amber-50 ring-2 ring-amber-500' : 'hover:bg-elevated'"
              data-test="input-midi"
              @click="confirmInput('midi')"
            >
              <UIcon
                name="i-lucide-piano"
                class="size-5 shrink-0 text-muted"
              />
              <span class="min-w-0 flex-1">
                <span class="block text-base font-medium text-highlighted">MIDI</span>
                <span class="block text-xs text-muted">连接 MIDI 键盘，按键直接作为输入。</span>
              </span>
            </button>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              label="取消"
              data-test="input-cancel"
              @click="closeInputDialog"
            />
          </div>
        </template>
      </UModal>

      <UModal v-model:open="soundOpen">
        <template #header>
          <h2 class="text-base font-semibold">
            选择播放音色
          </h2>
        </template>
        <template #body>
          <div
            class="grid gap-2"
            data-test="sound-dialog"
          >
            <button
              type="button"
              class="flex items-center gap-3 rounded-lg border border-default px-4 py-3 text-left transition-colors"
              :class="preferredSound === 'piano' ? 'bg-amber-50 ring-2 ring-amber-500' : 'hover:bg-elevated'"
              data-test="sound-piano"
              @click="confirmSound('piano')"
            >
              <UIcon
                name="i-lucide-piano"
                class="size-5 shrink-0 text-muted"
              />
              <span class="min-w-0 flex-1">
                <span class="block text-base font-medium text-highlighted">钢琴</span>
              </span>
            </button>
            <button
              type="button"
              class="flex items-center gap-3 rounded-lg border border-default px-4 py-3 text-left transition-colors"
              :class="preferredSound === 'violin' ? 'bg-amber-50 ring-2 ring-amber-500' : 'hover:bg-elevated'"
              data-test="sound-violin"
              @click="confirmSound('violin')"
            >
              <UIcon
                name="i-lucide-music"
                class="size-5 shrink-0 text-muted"
              />
              <span class="min-w-0 flex-1">
                <span class="block text-base font-medium text-highlighted">小提琴</span>
              </span>
            </button>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              label="取消"
              data-test="sound-cancel"
              @click="closeSoundDialog"
            />
          </div>
        </template>
      </UModal>

      <UModal v-model:open="renameOpen">
        <template #header>
          <h2 class="text-base font-semibold">
            曲谱信息
          </h2>
        </template>
        <template #body>
          <div class="grid gap-4">
            <UFormField label="标题">
              <UInput
                v-model="metaTitle"
                class="w-full"
                data-test="meta-title"
              />
            </UFormField>
            <UFormField label="作曲 / 编曲">
              <UInput
                v-model="metaComposer"
                class="w-full"
                data-test="meta-composer"
              />
            </UFormField>
            <p
              v-if="metaError"
              class="text-sm text-error"
            >
              {{ metaError }}
            </p>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              label="取消"
              @click="renameOpen = false"
            />
            <UButton
              label="保存"
              :loading="metaSaving"
              data-test="save-meta"
              @click="saveMeta"
            />
          </div>
        </template>
      </UModal>
    </template>
  </div>
</template>
