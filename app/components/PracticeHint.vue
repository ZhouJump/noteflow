<script setup lang="ts">
import type { PracticeSnapshot } from '~/composables/usePractice'
import type { ScoreView } from '~/lib/db/annotations'
import {
  buildJianpuHintCells,
  hintNoteLabel,
  HINT_IDLE_MS,
  initialHintIdleBaseline,
  placePracticeHint,
  practiceHintReason,
  updateHintIdleBaseline,
  type HintIdleBaselineState,
  type JianpuHintCell,
  type PracticeHintReason
} from '~/lib/practiceHint'
import { hintMusicXmlKey, normalizeHintMidis } from '~/lib/practiceHintMusicXml'
import { getCachedHintSvg, loadHintStaffSvg } from '~/lib/practiceHintSvg'

/**
 * Floating practice hint: appears only while practice is listening, either
 * immediately after a wrong MIDI note or after 2 seconds without input.
 * It is pointer-events-none and positioned above/below the current target row
 * so it never covers the row being played or blocks score interaction.
 */
const props = defineProps<{
  snapshot: PracticeSnapshot | null
  view: ScoreView
  keyFifths: number
  /** Current target note anchors mapped to page + local note index. */
  anchors: { pageIndex: number, index: number }[]
}>()

const reason = ref<PracticeHintReason | null>(null)
const listeningSince = ref<number | null>(null)
const hintEl = ref<HTMLElement | null>(null)
const position = ref<{ top: number, left: number, placement: 'above' | 'below' }>({
  top: 0,
  left: 0,
  placement: 'below'
})

const targetPitches = computed(() => props.snapshot?.current?.pitches ?? [])
const wrongPitches = computed(() => props.snapshot?.wrongPitches ?? [])
const jianpuCells = computed(() => buildJianpuHintCells(
  targetPitches.value,
  wrongPitches.value,
  props.keyFifths
))
const staffContentKey = computed(() => hintMusicXmlKey(targetPitches.value, wrongPitches.value))
const staffSvg = ref<string | null>(null)
const staffSvgKey = ref<string | null>(null)
const staffLoading = ref(false)
const staffFailed = ref(false)
let staffRequestToken = 0
let staffPendingKey: string | null = null

function requestStaffSvg(
  key: string,
  targets: readonly number[],
  wrongs: readonly number[]
): void {
  if (!import.meta.client) return
  if (key === staffSvgKey.value && staffSvg.value !== null) return
  if (staffLoading.value && staffPendingKey === key) return
  const cached = getCachedHintSvg(key)
  if (cached !== null) {
    staffRequestToken += 1
    staffPendingKey = null
    staffSvg.value = cached
    staffSvgKey.value = key
    staffLoading.value = false
    staffFailed.value = false
    void nextTick(() => schedulePosition())
    return
  }
  const token = ++staffRequestToken
  staffPendingKey = key
  staffLoading.value = true
  staffFailed.value = false
  staffSvg.value = null
  const targetSnapshot = [...normalizeHintMidis(targets)]
  const wrongSnapshot = [...normalizeHintMidis(wrongs)]
  void loadHintStaffSvg(targetSnapshot, wrongSnapshot)
    .then((svg) => {
      if (token !== staffRequestToken) return
      staffPendingKey = null
      staffSvg.value = svg
      staffSvgKey.value = key
      staffLoading.value = false
      staffFailed.value = false
      void nextTick(() => schedulePosition())
    })
    .catch((error: unknown) => {
      if (token !== staffRequestToken) return
      staffPendingKey = null
      console.warn('练习提示排版失败', error)
      staffLoading.value = false
      staffFailed.value = true
      staffSvg.value = null
      staffSvgKey.value = null
    })
}

function jianpuCellClass(cell: JianpuHintCell): string {
  if (cell.wrongs.length > 0) return 'border-red-500 bg-red-50 text-red-700'
  if (cell.targets.length > 0) return 'border-amber-500 bg-amber-50 text-amber-900'
  return 'border-default text-default'
}

let idleBaseline: HintIdleBaselineState = initialHintIdleBaseline()
let idleTimer: number | null = null
let frameRequest: number | null = null
let hintObserver: ResizeObserver | null = null

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    window.clearTimeout(idleTimer)
    idleTimer = null
  }
}

function computeReason(now: number): PracticeHintReason | null {
  return practiceHintReason({
    phase: props.snapshot?.phase ?? 'idle',
    wrongPitches: wrongPitches.value,
    activityAt: props.snapshot?.activityAt ?? null,
    listeningSince: listeningSince.value,
    now,
    idleMs: HINT_IDLE_MS
  })
}

function refreshReason(): void {
  if (!import.meta.client) return
  const now = performance.now()
  const next = computeReason(now)
  if (reason.value !== next) reason.value = next
  clearIdleTimer()
  const snap = props.snapshot
  if (next !== null || snap?.phase !== 'listening') return
  const reference = snap.activityAt ?? listeningSince.value
  if (reference === null) return
  const delay = Math.max(0, reference + HINT_IDLE_MS - now)
  idleTimer = window.setTimeout(() => {
    idleTimer = null
    refreshReason()
  }, delay + 8)
}

function targetRowRect(): { left: number, top: number, right: number, bottom: number } | null {
  let found = false
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const anchorRef of props.anchors) {
    const page = document.querySelector(`[data-page-index="${anchorRef.pageIndex}"]`)
    const scope: ParentNode = page ?? document.querySelector('[data-test="score-surface"]') ?? document
    const anchor = scope.querySelector(`[data-note-anchor="${anchorRef.index}"]`)
    if (anchor === null) continue
    const rowId = anchor.getAttribute('data-note-row')
    const ancestor = anchor.closest('[data-scroll-row]')
    let markers: Element[] = []
    if (ancestor !== null && (rowId === null || ancestor.getAttribute('data-scroll-row') === rowId)) {
      markers = [ancestor]
    } else if (rowId !== null && rowId !== '') {
      const markerScope: ParentNode = anchor.closest('[data-page-index]')
        ?? anchor.closest('[data-test="score-surface"]')
        ?? document
      markers = [...markerScope.querySelectorAll(`[data-scroll-row="${CSS.escape(rowId)}"]`)]
    }
    if (markers.length === 0) markers = [anchor]
    for (const marker of markers) {
      const rect = marker.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) continue
      found = true
      left = Math.min(left, rect.left)
      top = Math.min(top, rect.top)
      right = Math.max(right, rect.right)
      bottom = Math.max(bottom, rect.bottom)
    }
  }
  return found ? { left, top, right, bottom } : null
}

function updatePosition(): void {
  if (!import.meta.client || reason.value === null) return
  const element = hintEl.value
  if (element === null) return
  const header = document.querySelector('header[data-app-titlebar]')
  const headerBottom = header === null ? 48 : Math.max(0, header.getBoundingClientRect().bottom)
  const panel = document.querySelector('[data-test="practice-panel"]')
  const panelHeight = panel === null ? 0 : Math.max(0, panel.getBoundingClientRect().height)
  const safeTop = headerBottom + 8
  const safeBottom = panelHeight + 8
  const viewport = { width: window.innerWidth, height: window.innerHeight }
  const hintRect = element.getBoundingClientRect()
  const row = targetRowRect()
  const placed = placePracticeHint({
    row: row ?? { left: 0, top: safeTop, right: viewport.width, bottom: safeTop },
    viewport,
    hint: { width: hintRect.width, height: hintRect.height },
    safeTop,
    safeBottom,
    gap: 8,
    margin: 8
  })
  position.value = placed
}

function schedulePosition(): void {
  if (!import.meta.client || reason.value === null) return
  if (frameRequest !== null) return
  frameRequest = window.requestAnimationFrame(() => {
    frameRequest = null
    updatePosition()
  })
}

if (import.meta.client) {
  watch(() => props.snapshot, (snap) => {
    idleBaseline = updateHintIdleBaseline(idleBaseline, snap, performance.now())
    listeningSince.value = idleBaseline.listeningSince
    refreshReason()
  }, { immediate: true })

  watch(reason, async (next) => {
    await nextTick()
    if (hintObserver !== null) {
      hintObserver.disconnect()
      if (next !== null && hintEl.value !== null) hintObserver.observe(hintEl.value)
    }
    schedulePosition()
  }, { immediate: true })

  // Render only when the hint is visible and the pitch content changes.
  watch(
    () => [reason.value, staffContentKey.value] as const,
    ([currentReason, key]) => {
      if (currentReason === null) return
      requestStaffSvg(key, targetPitches.value, wrongPitches.value)
    },
    { immediate: true }
  )

  watch(
    () => [
      props.view,
      props.keyFifths,
      props.snapshot?.current?.lead ?? null,
      wrongPitches.value.join(','),
      props.anchors.map(anchor => `${anchor.pageIndex}:${anchor.index}`).join(',')
    ],
    () => {
      if (reason.value !== null) schedulePosition()
    }
  )
}

onMounted(() => {
  window.addEventListener('scroll', schedulePosition, true)
  window.addEventListener('resize', schedulePosition)
  hintObserver = new ResizeObserver(() => schedulePosition())
  refreshReason()
  schedulePosition()
})

onBeforeUnmount(() => {
  staffRequestToken += 1
  clearIdleTimer()
  if (frameRequest !== null) {
    window.cancelAnimationFrame(frameRequest)
    frameRequest = null
  }
  window.removeEventListener('scroll', schedulePosition, true)
  window.removeEventListener('resize', schedulePosition)
  hintObserver?.disconnect()
  hintObserver = null
})
</script>

<template>
  <div
    v-if="reason !== null"
    ref="hintEl"
    class="pointer-events-none fixed z-40 max-w-[calc(100vw-0.75rem)] select-none"
    :style="{ top: `${position.top}px`, left: `${position.left}px` }"
    data-test="practice-hint"
    :data-reason="reason"
    :data-view="view"
  >
    <div class="min-h-20 min-w-[16rem] rounded-xl border border-default bg-default/95 px-4 py-3 shadow-xl backdrop-blur">
      <template v-if="view === 'staff'">
        <div
          class="min-w-0 w-[300px] max-w-full sm:w-[360px]"
          data-test="practice-hint-staff"
          :data-state="staffFailed ? 'error' : staffLoading ? 'loading' : 'ready'"
        >
          <!-- eslint-disable vue/no-v-html -- Verovio SVG rendered locally -->
          <div
            v-if="staffSvg !== null"
            v-html="staffSvg"
          />
          <!-- eslint-enable vue/no-v-html -->
          <div
            v-else
            class="flex flex-col gap-1.5 text-sm"
            data-test="practice-hint-staff-fallback"
          >
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-muted">应弹</span>
              <span
                v-for="midi in targetPitches"
                :key="`fallback-target-${midi}`"
                data-test="practice-hint-target"
                :data-midi="midi"
                :data-label="hintNoteLabel(midi)"
                class="rounded bg-amber-100 px-2 py-1 text-base font-semibold text-amber-900"
              >{{ hintNoteLabel(midi) }}</span>
            </div>
            <div
              v-if="wrongPitches.length > 0"
              class="flex flex-wrap items-center gap-1.5"
            >
              <span
                class="text-red-600"
                :style="{ color: '#dc2626' }"
              >误按</span>
              <span
                v-for="midi in wrongPitches"
                :key="`fallback-wrong-${midi}`"
                data-test="practice-hint-wrong"
                :data-midi="midi"
                :data-label="hintNoteLabel(midi)"
                class="rounded bg-red-100 px-2 py-1 text-base font-semibold text-red-600"
                :style="{ color: '#dc2626' }"
              >{{ hintNoteLabel(midi) }}</span>
            </div>
          </div>
        </div>
      </template>

      <template v-else-if="view === 'jianpu'">
        <div
          class="flex items-start gap-1"
          data-test="practice-hint-jianpu"
        >
          <div
            v-for="cell in jianpuCells"
            :key="cell.degree"
            class="relative flex min-w-9 flex-col items-center rounded-md border px-1 py-1"
            :class="jianpuCellClass(cell)"
            :data-degree="cell.degree"
            data-test="practice-hint-cell"
          >
            <span
              v-if="cell.c"
              data-test="practice-hint-c"
              :data-degree="cell.degree"
              :data-label="`C ${cell.degree}`"
              class="absolute -top-2 left-1/2 z-10 -translate-x-1/2 rounded bg-slate-100 px-1 text-[10px] font-semibold leading-4 text-slate-600 ring-1 ring-slate-300"
            >C</span>
            <span
              v-if="cell.g"
              data-test="practice-hint-g"
              :data-degree="cell.degree"
              :data-label="`G ${cell.degree}`"
              class="absolute -top-2 left-1/2 z-10 -translate-x-1/2 rounded bg-slate-100 px-1 text-[10px] font-semibold leading-4 text-slate-600 ring-1 ring-slate-300"
            >G</span>
            <span
              class="text-2xl font-semibold leading-none tabular-nums"
              data-test="practice-hint-degree"
            >{{ cell.degree }}</span>
            <span
              v-for="note in cell.targets"
              :key="`t-${note.midi}`"
              data-test="practice-hint-target"
              :data-midi="note.midi"
              :data-label="note.label"
              class="mt-1 flex flex-col items-center text-xs leading-tight text-amber-800"
            >
              <span
                v-if="note.dotsAbove > 0"
                class="flex gap-0.5"
              >
                <span
                  v-for="dot in note.dotsAbove"
                  :key="dot"
                  class="size-1.5 rounded-full bg-current"
                />
              </span>
              <span v-if="note.accidental !== ''">{{ note.accidental }}</span>
              <span class="font-medium">{{ note.label }}</span>
              <span
                v-if="note.dotsBelow > 0"
                class="flex gap-0.5"
              >
                <span
                  v-for="dot in note.dotsBelow"
                  :key="dot"
                  class="size-1.5 rounded-full bg-current"
                />
              </span>
            </span>
            <span
              v-for="note in cell.wrongs"
              :key="`w-${note.midi}`"
              data-test="practice-hint-wrong"
              :data-midi="note.midi"
              :data-label="note.label"
              class="mt-1 flex flex-col items-center text-xs leading-tight text-red-600"
              :style="{ color: '#dc2626' }"
            >
              <span
                v-if="note.dotsAbove > 0"
                class="flex gap-0.5"
              >
                <span
                  v-for="dot in note.dotsAbove"
                  :key="dot"
                  class="size-1.5 rounded-full bg-current"
                />
              </span>
              <span v-if="note.accidental !== ''">{{ note.accidental }}</span>
              <span class="font-medium">{{ note.label }}</span>
              <span
                v-if="note.dotsBelow > 0"
                class="flex gap-0.5"
              >
                <span
                  v-for="dot in note.dotsBelow"
                  :key="dot"
                  class="size-1.5 rounded-full bg-current"
                />
              </span>
            </span>
          </div>
        </div>
      </template>

      <template v-else>
        <div
          class="flex flex-col gap-2 text-sm"
          data-test="practice-hint-fallback"
        >
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-muted">应弹</span>
            <span
              v-for="midi in targetPitches"
              :key="`target-${midi}`"
              data-test="practice-hint-target"
              :data-midi="midi"
              :data-label="hintNoteLabel(midi)"
              class="rounded bg-amber-100 px-2 py-1 text-base font-semibold text-amber-900"
            >{{ hintNoteLabel(midi) }}</span>
          </div>
          <div
            v-if="wrongPitches.length > 0"
            class="flex flex-wrap items-center gap-1.5"
          >
            <span
              class="text-red-600"
              :style="{ color: '#dc2626' }"
            >误按</span>
            <span
              v-for="midi in wrongPitches"
              :key="`wrong-${midi}`"
              data-test="practice-hint-wrong"
              :data-midi="midi"
              :data-label="hintNoteLabel(midi)"
              class="rounded bg-red-100 px-2 py-1 text-base font-semibold text-red-600"
              :style="{ color: '#dc2626' }"
            >{{ hintNoteLabel(midi) }}</span>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
[data-test="practice-hint-staff"] :deep(svg) {
  display: block;
  width: 100%;
  height: auto;
  max-width: 100%;
}
</style>
