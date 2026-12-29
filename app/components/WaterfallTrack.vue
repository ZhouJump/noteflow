<script setup lang="ts">
import type { PracticeSnapshot } from '~/composables/usePractice'
import { midiLabel, type PracticeTarget } from '~/lib/audio/practice'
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
  WATERFALL_HIT_LINE_RATIO,
  WATERFALL_LOOKAHEAD_BEATS,
  WATERFALL_PAN_STEP,
  WATERFALL_ZOOM_MAX,
  WATERFALL_ZOOM_MIN,
  WATERFALL_ZOOM_STEP,
  type WaterfallFallingNote,
  type WaterfallViewState
} from '~/lib/waterfall'

/**
 * 瀑布流练习轨道：只显示高音谱号音符，按半音音高分列成钢琴卷帘式轨道。
 * 未开始前可以横向缩放/平移把轨道对齐到真实 MIDI 键盘；开始后音符按 BPM
 * 下落，当前目标落到判定线或按错音时冻结，按对当前音后才继续。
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
const otherNoteCount = computed(() => Math.max(
  0,
  props.allNoteCount - props.trebleNoteCount - props.bassNoteCount
))

const laneRange = computed(() => waterfallLaneRange(props.targets))
const lanes = computed(() => laneRange.value.lanes)
const laneCount = computed(() => Math.max(1, lanes.value.length))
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
  if (props.snapshot?.current !== null && props.snapshot?.current !== undefined) {
    return props.snapshot.current
  }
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
  laneCount: laneCount.value,
  containerWidth: containerWidth.value
}))
const metrics = computed(() => waterfallViewMetrics({
  laneCount: laneCount.value,
  containerWidth: containerWidth.value,
  zoom: view.value.zoom,
  panX: view.value.panX
}))
const trackStyle = computed(() => ({
  width: `${metrics.value.trackWidth}px`,
  transform: `translate3d(${metrics.value.offsetX}px, 0, 0)`
}))
const hitLineY = computed(() => stageHeight.value * WATERFALL_HIT_LINE_RATIO)
const travelHeight = computed(() => Math.max(24, hitLineY.value - 10))

function laneStyle(lane: { index: number }): Record<string, string> {
  return {
    left: `${lane.index * metrics.value.laneWidth}px`,
    width: `${metrics.value.laneWidth}px`
  }
}

function noteStyle(note: WaterfallFallingNote): Record<string, string> {
  const laneWidth = metrics.value.laneWidth
  const relative = note.onset - visualBeat.value
  const y = hitLineY.value - (relative / WATERFALL_LOOKAHEAD_BEATS) * travelHeight.value
  const height = Math.min(96, Math.max(14, note.duration * (travelHeight.value / WATERFALL_LOOKAHEAD_BEATS)))
  return {
    left: `${(note.midi - laneRange.value.minMidi) * laneWidth}px`,
    width: `${Math.max(0, laneWidth)}px`,
    top: `${y - height / 2}px`,
    height: `${height}px`
  }
}

function noteClass(note: WaterfallFallingNote): string {
  const isCurrent = note.targetIndex === currentTargetIndex.value
  if (!isCurrent) return 'bg-sky-600 text-white dark:bg-sky-400 dark:text-neutral-950'
  if (freezeReason.value === 'wrong') return 'bg-rose-600 text-white dark:bg-rose-400 dark:text-neutral-950'
  return 'bg-amber-600 text-white dark:bg-amber-400 dark:text-neutral-950'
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

const statusText = computed(() => {
  const currentLabel = currentTarget.value?.label ?? '—'
  if (phase.value === 'starting') return '正在准备输入…'
  if (phase.value === 'paused') return `已暂停 · 当前目标 ${currentLabel}`
  if (phase.value === 'error') return props.snapshot?.error ?? '输入不可用'
  if (phase.value === 'listening') {
    if (freezeReason.value === 'wrong') {
      const wrongLabel = wrongPitches.value.map(midiLabel).join(' · ')
      return `已冻结 · 误按 ${wrongLabel}，等待按下 ${currentLabel}`
    }
    if (freezeReason.value === 'waiting') return `已冻结 · 等待按下 ${currentLabel}`
    return `下落中 · 当前目标 ${currentLabel}`
  }
  if (props.targets.length === 0) return '没有高音谱号音符可跟随'
  return `准备就绪 · 共 ${props.targets.length} 个高音谱号目标（点击右侧开始）`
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

function updateZoom(value: number): void {
  view.value = setWaterfallZoom(view.value, value, geometry.value)
}

function updatePan(value: number): void {
  view.value = setWaterfallPan(view.value, value, geometry.value)
}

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

function onZoomInput(event: Event): void {
  updateZoom(Number((event.target as HTMLInputElement).value))
}

function onPanInput(event: Event): void {
  updatePan(Number((event.target as HTMLInputElement).value))
}

function onKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null
  if (target !== null && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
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
  rootEl.value?.focus()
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
    class="rounded-lg border border-default bg-default p-2 shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 sm:p-3"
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
    :data-lane-count="lanes.length"
    :data-min-midi="laneRange.minMidi"
    :data-max-midi="laneRange.maxMidi"
    :data-zoom="view.zoom.toFixed(2)"
    :data-pan="Math.round(view.panX)"
    :data-max-pan="Math.round(metrics.maxPan)"
    :data-visual-beat="visualBeat.toFixed(3)"
    tabindex="0"
    @keydown="onKeydown"
  >
    <div class="flex flex-col gap-1">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <UIcon
          name="i-lucide-waves"
          class="size-4 shrink-0 text-amber-600 dark:text-amber-400"
        />
        <span class="text-sm font-semibold text-highlighted">瀑布流模式</span>
        <span
          class="rounded bg-elevated px-1.5 py-0.5 text-[11px] text-muted"
          data-test="waterfall-scope"
        >仅高音谱号声部</span>
        <span
          class="text-xs text-muted"
          data-test="waterfall-status"
          aria-live="polite"
        >{{ statusText }}</span>
      </div>
      <p
        class="text-[11px] leading-relaxed text-muted"
        data-test="waterfall-coverage"
      >
        高音谱号 {{ trebleNoteCount }} 音参与；低音谱号 {{ bassNoteCount }} 音不参与（混合谱号曲谱只跟随高音谱号音符）<span v-if="otherNoteCount > 0">
          ；其他谱号 {{ otherNoteCount }} 音不参与
        </span>。
      </p>
      <div
        class="flex flex-wrap items-center gap-1.5 text-xs"
        data-test="waterfall-controls"
      >
        <span class="text-muted">键盘对齐</span>
        <button
          type="button"
          class="grid size-6 place-items-center rounded border border-default text-muted hover:bg-elevated hover:text-default disabled:pointer-events-none disabled:opacity-40"
          aria-label="横向缩小"
          data-test="waterfall-zoom-out"
          :disabled="!canAdjust || view.zoom <= WATERFALL_ZOOM_MIN"
          @click="nudgeZoom(-WATERFALL_ZOOM_STEP)"
        >
          −
        </button>
        <input
          type="range"
          class="h-6 w-24 accent-amber-600 disabled:opacity-40 sm:w-32"
          aria-label="横向缩放"
          data-test="waterfall-zoom"
          :min="WATERFALL_ZOOM_MIN"
          :max="WATERFALL_ZOOM_MAX"
          :step="WATERFALL_ZOOM_STEP"
          :value="view.zoom"
          :disabled="!canAdjust"
          @input="onZoomInput"
        >
        <button
          type="button"
          class="grid size-6 place-items-center rounded border border-default text-muted hover:bg-elevated hover:text-default disabled:pointer-events-none disabled:opacity-40"
          aria-label="横向放大"
          data-test="waterfall-zoom-in"
          :disabled="!canAdjust || view.zoom >= WATERFALL_ZOOM_MAX"
          @click="nudgeZoom(WATERFALL_ZOOM_STEP)"
        >
          +
        </button>
        <span
          class="w-10 text-right tabular-nums text-muted"
          data-test="waterfall-zoom-value"
        >{{ Math.round(view.zoom * 100) }}%</span>
        <button
          type="button"
          class="grid size-6 place-items-center rounded border border-default text-muted hover:bg-elevated hover:text-default disabled:pointer-events-none disabled:opacity-40"
          aria-label="向左平移"
          data-test="waterfall-pan-left"
          :disabled="!canAdjust || view.panX <= -metrics.maxPan"
          @click="nudgePan(-WATERFALL_PAN_STEP)"
        >
          ←
        </button>
        <input
          type="range"
          class="h-6 w-24 accent-amber-600 disabled:opacity-40 sm:w-32"
          aria-label="横向平移"
          data-test="waterfall-pan"
          :min="-metrics.maxPan"
          :max="metrics.maxPan"
          step="1"
          :value="view.panX"
          :disabled="!canAdjust"
          @input="onPanInput"
        >
        <button
          type="button"
          class="grid size-6 place-items-center rounded border border-default text-muted hover:bg-elevated hover:text-default disabled:pointer-events-none disabled:opacity-40"
          aria-label="向右平移"
          data-test="waterfall-pan-right"
          :disabled="!canAdjust || view.panX >= metrics.maxPan"
          @click="nudgePan(WATERFALL_PAN_STEP)"
        >
          →
        </button>
        <button
          type="button"
          class="rounded border border-default px-2 py-1 text-[11px] text-muted hover:bg-elevated hover:text-default"
          data-test="waterfall-reset"
          @click="resetView"
        >
          重置
        </button>
      </div>
      <p
        class="text-[11px] leading-relaxed text-muted"
        data-test="waterfall-help"
      >
        未开始或暂停时：拖动轨道或方向键平移，滚轮 / Ctrl+滚轮 / + - 缩放，0 重置。开始后音符落到判定线或按错音会冻结，按对当前音才继续。
      </p>
    </div>

    <div
      ref="stageEl"
      class="relative mt-2 touch-none select-none overflow-hidden rounded-md border border-default bg-elevated/40"
      data-test="waterfall-stage"
      :style="{ height: 'clamp(300px, 60dvh, 620px)' }"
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
          v-for="lane in lanes"
          :key="lane.midi"
          class="absolute inset-y-0 border-r border-default/50"
          :class="lane.black ? 'bg-neutral-900/10 dark:bg-black/35' : 'bg-default/70 dark:bg-white/5'"
          :style="laneStyle(lane)"
          data-test="waterfall-lane"
          :data-midi="lane.midi"
          :data-label="lane.label"
          :data-black="lane.black ? 'true' : 'false'"
        >
          <span
            v-if="lane.midi % 12 === 0 && metrics.laneWidth >= 24"
            class="pointer-events-none absolute inset-x-0 bottom-1 text-center text-[10px] text-muted"
          >{{ lane.label }}</span>
        </div>

        <div
          v-for="note in visibleNotes"
          :key="note.id"
          class="pointer-events-none absolute z-[2] flex items-center justify-center overflow-hidden rounded-[4px] text-[10px] font-semibold leading-none shadow-sm ring-1 ring-black/10 dark:ring-white/10"
          :class="noteClass(note)"
          :style="noteStyle(note)"
          data-test="waterfall-note"
          :data-midi="note.midi"
          :data-label="note.label"
          :data-onset="note.onset"
          :data-target-index="note.targetIndex"
          :data-current="note.targetIndex === currentTargetIndex ? 'true' : 'false'"
        >
          <span v-if="metrics.laneWidth >= 18">{{ note.label }}</span>
        </div>
      </div>

      <div
        v-if="lanes.length === 0"
        class="absolute inset-0 grid place-items-center px-6 text-center text-sm text-muted"
        data-test="waterfall-empty"
      >
        这份曲谱没有高音谱号（G 谱号）音符，瀑布流模式不会显示低音谱号声部。
      </div>

      <div
        class="pointer-events-none absolute inset-x-0 z-10"
        :style="{ top: `${hitLineY}px` }"
        data-test="waterfall-hitline"
      >
        <div class="h-0.5 bg-amber-600/80 dark:bg-amber-400/80" />
      </div>
    </div>
  </section>
</template>
