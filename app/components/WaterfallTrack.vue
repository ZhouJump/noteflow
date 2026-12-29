<script setup lang="ts">
import type { PracticeSnapshot } from '~/composables/usePractice'
import type { PracticeTarget } from '~/lib/audio/practice'
import {
  buildWaterfallNotes,
  defaultWaterfallView,
  nudgeWaterfallPan,
  nudgeWaterfallZoom,
  setWaterfallPan,
  setWaterfallZoom,
  waterfallAdvanceBeat,
  waterfallFreezeReason,
  waterfallLaneRange,
  waterfallPreviewBeat,
  waterfallStartBeat,
  waterfallViewMetrics,
  WATERFALL_BLACK_KEY_WIDTH_RATIO,
  WATERFALL_LOOKAHEAD_BEATS,
  WATERFALL_PAN_STEP,
  WATERFALL_ZOOM_MAX,
  WATERFALL_ZOOM_MIN,
  WATERFALL_ZOOM_STEP,
  type WaterfallFallingNote,
  type WaterfallLane,
  type WaterfallViewState
} from '~/lib/waterfall'

/**
 * 全屏瀑布流练习轨道：只显示高音谱号音符，背景只画等宽白键轨道，不画黑键
 * 轨道/底色；黑键音符仍按真实键盘 x 几何（居中于相邻白键边界、宽度更窄）
 * 下落。所有下落音符块使用同一颜色；可见文字只有每个 C 音轨底部的半透明小
 * 标记。屏幕底边就是判定边缘；未开始/暂停时可直接拖动、滚轮/双指缩放、
 * 方向键与 + - 0 调整横向对齐，Esc 或顶部既有菜单/模式 tab 退出。当前目标
 * 落到底边或按错音时冻结，按对当前音后才继续。
 */
const props = defineProps<{
  targets: PracticeTarget[]
  snapshot: PracticeSnapshot | null
  bpm: number
  allNoteCount: number
  trebleNoteCount: number
  bassNoteCount: number
}>()

const phase = computed(() => props.snapshot?.phase ?? 'idle')
const listening = computed(() => phase.value === 'listening')
const wrongPitches = computed(() => props.snapshot?.wrongPitches ?? [])

const laneRange = computed(() => waterfallLaneRange(props.targets))
const lanes = computed(() => laneRange.value.lanes)
const whiteLanes = computed(() => lanes.value.filter(lane => !lane.black))
const laneByMidi = computed(() => new Map(lanes.value.map(lane => [lane.midi, lane])))
const fallingNotes = computed(() => buildWaterfallNotes(props.targets))

const currentTargetIndex = computed(() => {
  if (
    props.snapshot !== null
    && (phase.value === 'listening' || phase.value === 'starting' || phase.value === 'paused')
  ) {
    return props.snapshot.position
  }
  return props.targets.length > 0 ? 0 : -1
})
const currentTarget = computed<PracticeTarget | null>(() => {
  const snapshotTarget = props.snapshot?.current
  if (snapshotTarget !== null && snapshotTarget !== undefined) return snapshotTarget
  return props.targets[0] ?? null
})
const currentOnset = computed(() => currentTarget.value?.onset ?? null)
const visualBeat = ref(waterfallPreviewBeat(props.targets))

const freezeReason = computed(() => waterfallFreezeReason({
  listening: listening.value,
  visualBeat: visualBeat.value,
  currentOnset: currentOnset.value,
  wrongPitches: wrongPitches.value
}))
const frozen = computed(() => freezeReason.value !== null)
const stateAttr = computed(() => {
  if (phase.value === 'listening') return frozen.value ? 'frozen' : 'listening'
  return phase.value
})

const rootEl = ref<HTMLElement | null>(null)
const stageEl = ref<HTMLElement | null>(null)
const containerWidth = ref(0)
const stageHeight = ref(420)
const view = ref<WaterfallViewState>(defaultWaterfallView())
const canAdjust = computed(() => (
  phase.value !== 'listening' && phase.value !== 'starting'
))

const geometry = computed(() => ({
  whiteCount: Math.max(1, laneRange.value.whiteCount),
  containerWidth: containerWidth.value
}))
const metrics = computed(() => waterfallViewMetrics({
  whiteCount: Math.max(1, laneRange.value.whiteCount),
  containerWidth: containerWidth.value,
  zoom: view.value.zoom,
  panX: view.value.panX
}))
const trackStyle = computed(() => ({
  width: `${metrics.value.trackWidth}px`,
  transform: `translate3d(${metrics.value.offsetX}px, 0, 0)`
}))

function laneStyle(lane: WaterfallLane): Record<string, string> {
  const whiteWidth = metrics.value.whiteWidth
  return {
    left: `${lane.left * whiteWidth}px`,
    width: `${Math.max(0, lane.width * whiteWidth)}px`
  }
}

function noteStyle(note: WaterfallFallingNote): Record<string, string> {
  const lane = laneByMidi.value.get(note.midi)
  if (lane === undefined) return { display: 'none' }
  const whiteWidth = metrics.value.whiteWidth
  const relative = note.onset - visualBeat.value
  const travelHeight = Math.max(24, stageHeight.value - 8)
  const bottomEdge = stageHeight.value - (relative / WATERFALL_LOOKAHEAD_BEATS) * travelHeight
  const height = Math.min(96, Math.max(14, note.duration * (travelHeight / WATERFALL_LOOKAHEAD_BEATS)))
  return {
    left: `${lane.left * whiteWidth}px`,
    width: `${Math.max(0, lane.width * whiteWidth)}px`,
    top: `${bottomEdge - height}px`,
    height: `${height}px`
  }
}

const visibleNotes = computed(() => {
  const beat = visualBeat.value
  const activePhase = phase.value === 'listening'
    || phase.value === 'paused'
    || phase.value === 'starting'
  const position = activePhase ? currentTargetIndex.value : 0
  return fallingNotes.value.filter((note) => {
    if (activePhase && note.targetIndex < position) return false
    const relative = note.onset - beat
    return relative >= -0.02 && relative <= WATERFALL_LOOKAHEAD_BEATS + 0.05
  })
})

watch(
  [phase, currentTargetIndex],
  ([nextPhase, nextPosition], [previousPhase, previousPosition]) => {
    if (nextPhase === 'listening' && (previousPhase !== 'listening' || nextPosition !== previousPosition)) {
      visualBeat.value = waterfallStartBeat(currentOnset.value, props.targets[0]?.onset ?? 0)
      return
    }
    if (nextPhase !== 'listening' && (nextPhase === 'idle' || nextPhase === 'error')) {
      visualBeat.value = waterfallPreviewBeat(props.targets)
    }
  }
)

watch(
  () => props.targets,
  () => {
    if (!listening.value && phase.value !== 'paused') {
      visualBeat.value = waterfallPreviewBeat(props.targets)
    }
  }
)

let raf = 0
let lastFrame = 0
function frame(now: number): void {
  const delta = lastFrame === 0 ? 0 : Math.min(0.12, Math.max(0, (now - lastFrame) / 1000))
  lastFrame = now
  if (listening.value) {
    const next = waterfallAdvanceBeat({
      beat: visualBeat.value,
      deltaSeconds: delta,
      bpm: props.bpm,
      currentOnset: currentOnset.value,
      wrongPitches: wrongPitches.value
    })
    if (Math.abs(next - visualBeat.value) > 1e-6) visualBeat.value = next
  }
  raf = requestAnimationFrame(frame)
}

function measure(): void {
  const element = stageEl.value
  if (element === null) return
  containerWidth.value = element.clientWidth
  stageHeight.value = element.clientHeight > 0 ? element.clientHeight : 420
}

let resizeObserver: ResizeObserver | null = null
onMounted(() => {
  measure()
  rootEl.value?.focus({ preventScroll: true })
  if (typeof ResizeObserver !== 'undefined' && stageEl.value !== null) {
    resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(stageEl.value)
  }
  raf = requestAnimationFrame(frame)
})
onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  resizeObserver?.disconnect()
  resizeObserver = null
})

function nudgeZoom(delta: number): void {
  if (!canAdjust.value) return
  view.value = nudgeWaterfallZoom(view.value, delta, geometry.value)
}

function nudgePan(delta: number): void {
  if (!canAdjust.value) return
  view.value = nudgeWaterfallPan(view.value, delta, geometry.value)
}

function resetView(): void {
  view.value = defaultWaterfallView()
}

function onKeydown(event: KeyboardEvent): void {
  if (!canAdjust.value) return
  if (event.key === '+' || event.key === '=') {
    event.preventDefault()
    nudgeZoom(WATERFALL_ZOOM_STEP)
  } else if (event.key === '-' || event.key === '_') {
    event.preventDefault()
    nudgeZoom(-WATERFALL_ZOOM_STEP)
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    nudgePan(-WATERFALL_PAN_STEP)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    nudgePan(WATERFALL_PAN_STEP)
  } else if (event.key === '0') {
    event.preventDefault()
    resetView()
  }
}

const pointers = new Map<number, { x: number, y: number }>()
let gesture: { startX: number, startPan: number, startZoom: number, startDistance: number, startMidX: number } | null = null

function beginGesture(): void {
  const list = [...pointers.values()]
  if (list.length === 1 && list[0] !== undefined) {
    gesture = {
      startX: list[0].x,
      startPan: view.value.panX,
      startZoom: view.value.zoom,
      startDistance: 0,
      startMidX: list[0].x
    }
  } else if (list.length >= 2 && list[0] !== undefined && list[1] !== undefined) {
    gesture = {
      startX: 0,
      startPan: view.value.panX,
      startZoom: view.value.zoom,
      startDistance: Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y),
      startMidX: (list[0].x + list[1].x) / 2
    }
  } else {
    gesture = null
  }
}

function onPointerDown(event: PointerEvent): void {
  if (!canAdjust.value) return
  rootEl.value?.focus({ preventScroll: true })
  try {
    stageEl.value?.setPointerCapture(event.pointerId)
  } catch {
    // Pointer capture may be unavailable for synthetic events; dragging still works.
  }
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  beginGesture()
}

function onPointerMove(event: PointerEvent): void {
  if (!gesture || !pointers.has(event.pointerId)) return
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  const list = [...pointers.values()]
  if (list.length >= 2 && gesture.startDistance > 0 && list[0] !== undefined && list[1] !== undefined) {
    const distance = Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y)
    const midX = (list[0].x + list[1].x) / 2
    const zoom = clampZoomForGesture(gesture.startZoom * (distance / gesture.startDistance))
    const zoomed = setWaterfallZoom(
      { zoom, panX: gesture.startPan },
      zoom,
      geometry.value
    )
    view.value = setWaterfallPan(
      zoomed,
      gesture.startPan + (midX - gesture.startMidX),
      geometry.value
    )
    return
  }
  view.value = setWaterfallPan(
    { zoom: view.value.zoom, panX: gesture.startPan },
    gesture.startPan + (event.clientX - gesture.startX),
    geometry.value
  )
}

function clampZoomForGesture(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(WATERFALL_ZOOM_MAX, Math.max(WATERFALL_ZOOM_MIN, value))
}

function onPointerUp(event: PointerEvent): void {
  pointers.delete(event.pointerId)
  if (pointers.size > 0) beginGesture()
  else gesture = null
}

function onWheel(event: WheelEvent): void {
  if (!canAdjust.value) return
  event.preventDefault()
  if (event.ctrlKey || event.metaKey) {
    nudgeZoom(event.deltaY < 0 ? WATERFALL_ZOOM_STEP : -WATERFALL_ZOOM_STEP)
    return
  }
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  nudgePan(delta * 0.75)
}
</script>

<template>
  <section
    ref="rootEl"
    class="fixed inset-x-0 top-12 bottom-0 z-40 overflow-hidden bg-default focus:outline-none"
    data-test="waterfall"
    :data-state="stateAttr"
    :data-phase="phase"
    :data-frozen="frozen ? 'true' : 'false'"
    :data-freeze-reason="freezeReason ?? ''"
    :data-position="snapshot?.position ?? 0"
    :data-total="targets.length"
    :data-current-midi="currentTarget?.pitches.join(',') ?? ''"
    :data-treble-count="trebleNoteCount"
    :data-bass-count="bassNoteCount"
    :data-all-count="allNoteCount"
    :data-lane-count="whiteLanes.length"
    :data-key-count="lanes.length"
    :data-white-count="laneRange.whiteCount"
    :data-start-white-midi="laneRange.startWhiteMidi"
    :data-end-white-midi="laneRange.endWhiteMidi"
    :data-min-midi="laneRange.minMidi"
    :data-max-midi="laneRange.maxMidi"
    :data-black-key-ratio="WATERFALL_BLACK_KEY_WIDTH_RATIO"
    :data-hit-edge="'bottom'"
    :data-zoom="view.zoom.toFixed(2)"
    :data-pan="Math.round(view.panX)"
    :data-max-pan="Math.round(metrics.maxPan)"
    :data-visual-beat="visualBeat.toFixed(3)"
    tabindex="0"
    @keydown="onKeydown"
  >
    <div
      ref="stageEl"
      class="relative h-full w-full touch-none select-none overflow-hidden"
      data-test="waterfall-stage"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @wheel="onWheel"
    >
      <div
        v-if="lanes.length > 0"
        class="absolute inset-y-0 left-0"
        :style="trackStyle"
        data-test="waterfall-track"
      >
        <div
          v-for="lane in whiteLanes"
          :key="lane.midi"
          class="absolute inset-y-0 border-r border-neutral-300/70 bg-white dark:border-neutral-700 dark:bg-neutral-200"
          :style="laneStyle(lane)"
          data-test="waterfall-lane"
          :data-midi="lane.midi"
          :data-label="lane.label"
          :data-black="'false'"
          :data-key-kind="'white'"
          :data-left="lane.left.toFixed(4)"
          :data-width="lane.width.toFixed(4)"
          :data-white-index="lane.whiteIndex"
        >
          <span
            v-if="lane.midi % 12 === 0"
            class="pointer-events-none absolute inset-x-0 bottom-1 select-none text-center text-[10px] leading-none font-medium text-neutral-500 opacity-60 dark:text-neutral-400"
            data-test="waterfall-c-label"
            :data-midi="lane.midi"
          >{{ lane.label }}</span>
        </div>

        <div
          v-for="note in visibleNotes"
          :key="note.id"
          class="pointer-events-none absolute z-[2] rounded-[4px] bg-amber-500 shadow-sm ring-1 ring-black/10 dark:bg-amber-400 dark:ring-white/10"
          :style="noteStyle(note)"
          data-test="waterfall-note"
          :data-midi="note.midi"
          :data-label="note.label"
          :data-onset="note.onset"
          :data-target-index="note.targetIndex"
          :data-current="note.targetIndex === currentTargetIndex ? 'true' : 'false'"
        />
      </div>

      <div
        v-if="lanes.length === 0"
        class="absolute inset-0"
        data-test="waterfall-empty"
      />
    </div>
  </section>
</template>
