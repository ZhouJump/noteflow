<script setup lang="ts">
import type { PracticeSnapshot } from '~/composables/usePractice'
import type { ScoreView } from '~/lib/db/annotations'
import {
  buildJianpuHintCells,
  hintClefFor,
  hintNoteLabel,
  HINT_IDLE_MS,
  HINT_PREFERRED_PLACEMENT_SCALE,
  initialHintIdleBaseline,
  placePracticeHint,
  practiceHintReason,
  updateHintIdleBaseline,
  type HintIdleBaselineState,
  type HintRect,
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
const position = ref<{
  top: number
  left: number
  placement: 'above' | 'below'
  scale: number
}>({
  top: 0,
  left: 0,
  placement: 'below',
  scale: 1
})

const targetPitches = computed(() => props.snapshot?.current?.pitches ?? [])
const wrongPitches = computed(() => props.snapshot?.wrongPitches ?? [])
const jianpuCells = computed(() => buildJianpuHintCells(
  targetPitches.value,
  wrongPitches.value,
  props.keyFifths
))
const staffClef = computed(() => hintClefFor(targetPitches.value, wrongPitches.value))
const staffContentKey = computed(() => hintMusicXmlKey(targetPitches.value, wrongPitches.value))
const staffSvg = ref<string | null>(null)
const staffSvgKey = ref<string | null>(null)
const staffLoading = ref(false)
const staffFailed = ref(false)
let staffRequestToken = 0
let staffPendingKey: string | null = null

function repositionAfterDomUpdate(): void {
  if (!import.meta.client) return
  void nextTick(() => {
    updatePosition()
  })
}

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
    repositionAfterDomUpdate()
    return
  }
  const token = ++staffRequestToken
  staffPendingKey = key
  staffLoading.value = true
  staffFailed.value = false
  // Keep any previous SVG visible while the new one renders so the card does
  // not collapse to a different placeholder height mid-swap.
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
      repositionAfterDomUpdate()
    })
    .catch((error: unknown) => {
      if (token !== staffRequestToken) return
      staffPendingKey = null
      console.warn('练习提示排版失败', error)
      staffLoading.value = false
      staffFailed.value = true
      staffSvg.value = null
      staffSvgKey.value = null
      repositionAfterDomUpdate()
    })
}

function jianpuCellClass(cell: JianpuHintCell): string {
  if (cell.wrongs.length > 0) {
    return 'border-red-500 bg-red-50 text-red-700 dark:border-red-400 dark:bg-red-950/40 dark:text-red-200'
  }
  if (cell.targets.length > 0) {
    return 'border-amber-500 bg-amber-50 text-amber-900 dark:border-amber-400 dark:bg-amber-950/40 dark:text-amber-200'
  }
  return 'border-default text-default'
}

let idleBaseline: HintIdleBaselineState = initialHintIdleBaseline()
let idleTimer: number | null = null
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

function targetRowRect(): HintRect | null {
  let found = false
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  const addRect = (rect: DOMRect): void => {
    if (rect.width === 0 && rect.height === 0) return
    found = true
    left = Math.min(left, rect.left)
    top = Math.min(top, rect.top)
    right = Math.max(right, rect.right)
    bottom = Math.max(bottom, rect.bottom)
  }
  for (const anchorRef of props.anchors) {
    const page = document.querySelector(`[data-page-index="${anchorRef.pageIndex}"]`)
    const scope: ParentNode = page ?? document.querySelector('[data-test="score-surface"]') ?? document
    const anchor = scope.querySelector(`[data-note-anchor="${anchorRef.index}"]`)
    if (anchor === null) continue
    // Always include the note anchor itself, even when the row marker is
    // missing or stale, so the hint never covers the current note.
    addRect(anchor.getBoundingClientRect())
    const rowId = anchor.getAttribute('data-note-row')
    const ancestor = anchor.closest('[data-scroll-row]')
    if (ancestor !== null && (rowId === null || ancestor.getAttribute('data-scroll-row') === rowId)) {
      addRect(ancestor.getBoundingClientRect())
    }
    if (rowId !== null && rowId !== '') {
      const markerScope: ParentNode = anchor.closest('[data-page-index]')
        ?? anchor.closest('[data-test="score-surface"]')
        ?? document
      for (const marker of markerScope.querySelectorAll(`[data-scroll-row="${CSS.escape(rowId)}"]`)) {
        addRect(marker.getBoundingClientRect())
      }
    }
  }
  return found ? { left, top, right, bottom } : null
}

/**
 * Compute a scroll delta that moves the current row to free enough vertical
 * space for the full hint. Returns null when no meaningful shift is possible
 * or scrolling would not improve the available space.
 */
function hintScrollShift(
  row: HintRect,
  hintHeight: number,
  safeTop: number,
  safeBottom: number,
  gap: number
): number | null {
  if (hintHeight <= 0) return null
  const viewportHeight = window.innerHeight
  const bottomLimit = Math.max(safeTop, viewportHeight - safeBottom)
  const currentScroll = window.scrollY
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - viewportHeight)
  const minDelta = -currentScroll
  const maxDelta = maxScroll - currentScroll
  if (maxDelta - minDelta < 1) return null
  const aboveSpace = Math.max(0, Math.min(row.top - gap, bottomLimit) - safeTop)
  const belowSpace = Math.max(0, bottomLimit - Math.max(row.bottom + gap, safeTop))
  const currentSpace = Math.max(aboveSpace, belowSpace)
  const requiredAboveTop = safeTop + gap + hintHeight
  const requiredBelowBottom = bottomLimit - gap - hintHeight
  const clampDelta = (delta: number): number => Math.max(minDelta, Math.min(maxDelta, delta))
  const aboveDelta = clampDelta(row.top - requiredAboveTop)
  const belowDelta = clampDelta(row.bottom - requiredBelowBottom)
  const spaceAfterAbove = Math.max(0, Math.min(row.top - aboveDelta - gap, bottomLimit) - safeTop)
  const spaceAfterBelow = Math.max(0, bottomLimit - Math.max(row.bottom - belowDelta + gap, safeTop))
  const candidates = [
    { delta: aboveDelta, space: spaceAfterAbove },
    { delta: belowDelta, space: spaceAfterBelow }
  ].filter(candidate => Math.abs(candidate.delta) >= 1 && candidate.space > currentSpace + 1)
  if (candidates.length === 0) return null
  const full = candidates.filter(candidate => candidate.space >= hintHeight)
  const pool = full.length > 0 ? full : candidates
  pool.sort((first, second) => {
    const distance = Math.abs(first.delta) - Math.abs(second.delta)
    return distance !== 0 ? distance : second.space - first.space
  })
  return Math.round(pool[0].delta)
}

function applyPosition(element: HTMLElement, placed: typeof position.value): void {
  position.value = placed
  // Apply synchronously as well as through Vue so DOM mutation observers and
  // the next paint see the new placement together with any SVG swap.
  element.style.top = `${placed.top}px`
  element.style.left = `${placed.left}px`
  element.style.transform = placed.scale === 1 ? '' : `scale(${placed.scale})`
  element.style.transformOrigin = 'top left'
  element.setAttribute('data-placement', placed.placement)
  element.setAttribute('data-scale', String(placed.scale))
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
  const naturalWidth = element.offsetWidth || hintRect.width / Math.max(position.value.scale, 0.01)
  const naturalHeight = element.offsetHeight || hintRect.height / Math.max(position.value.scale, 0.01)
  let row = targetRowRect()
  const fallbackRow = row ?? { left: 0, top: safeTop, right: viewport.width, bottom: safeTop }
  let placed = placePracticeHint({
    row: fallbackRow,
    viewport,
    hint: { width: naturalWidth, height: naturalHeight },
    safeTop,
    safeBottom,
    gap: 8,
    margin: 8
  })
  if (row !== null && placed.scale < HINT_PREFERRED_PLACEMENT_SCALE) {
    const shift = hintScrollShift(row, naturalHeight, safeTop, safeBottom, 8)
    if (shift !== null && Math.abs(shift) >= 1) {
      window.scrollBy({ top: shift, behavior: 'auto' })
      row = targetRowRect() ?? row
      placed = placePracticeHint({
        row,
        viewport,
        hint: { width: naturalWidth, height: naturalHeight },
        safeTop,
        safeBottom,
        gap: 8,
        margin: 8
      })
    }
  }
  applyPosition(element, placed)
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
    updatePosition()
  }, { immediate: true })

  watch(
    () => [
      reason.value,
      staffSvg.value,
      staffLoading.value,
      staffFailed.value,
      props.view,
      props.keyFifths,
      targetPitches.value.join(','),
      wrongPitches.value.join(','),
      props.anchors.map(anchor => `${anchor.pageIndex}:${anchor.index}`).join(',')
    ],
    () => {
      if (reason.value !== null) updatePosition()
    },
    { flush: 'post', immediate: true }
  )

  // Render only when the hint is visible and the pitch content changes.
  watch(
    () => [reason.value, staffContentKey.value] as const,
    ([currentReason, key]) => {
      if (currentReason === null) return
      requestStaffSvg(key, targetPitches.value, wrongPitches.value)
    },
    { immediate: true }
  )
}

onMounted(() => {
  window.addEventListener('scroll', updatePosition, true)
  window.addEventListener('resize', updatePosition)
  hintObserver = new ResizeObserver(() => updatePosition())
  refreshReason()
  repositionAfterDomUpdate()
})

onBeforeUnmount(() => {
  staffRequestToken += 1
  clearIdleTimer()
  window.removeEventListener('scroll', updatePosition, true)
  window.removeEventListener('resize', updatePosition)
  hintObserver?.disconnect()
  hintObserver = null
})
</script>

<template>
  <div
    v-if="reason !== null"
    ref="hintEl"
    class="pointer-events-none fixed z-40 max-w-[calc(100vw-0.75rem)] select-none"
    :style="{
      top: `${position.top}px`,
      left: `${position.left}px`,
      transform: position.scale === 1 ? undefined : `scale(${position.scale})`,
      transformOrigin: 'top left'
    }"
    data-test="practice-hint"
    :data-reason="reason"
    :data-view="view"
    :data-placement="position.placement"
    :data-scale="position.scale"
    :data-anchors="props.anchors.map(anchor => `${anchor.pageIndex}:${anchor.index}`).join(',')"
  >
    <div
      class="min-h-16 min-w-[14rem] rounded-lg border border-default bg-default/95 px-3 py-2 shadow-xl backdrop-blur"
      data-test="practice-hint-card"
    >
      <template v-if="view === 'staff'">
        <div
          class="min-w-0 w-[260px] max-w-full sm:w-[310px]"
          data-test="practice-hint-staff"
          :data-clef="staffClef"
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
            class="flex flex-col justify-center gap-1 text-xs"
            :class="staffFailed ? '' : 'min-h-[194px] sm:min-h-[231px]'"
            data-test="practice-hint-staff-fallback"
          >
            <div class="flex flex-wrap items-center gap-1">
              <span class="text-muted">应弹</span>
              <span
                v-for="midi in targetPitches"
                :key="`fallback-target-${midi}`"
                data-test="practice-hint-target"
                :data-midi="midi"
                :data-label="hintNoteLabel(midi)"
                class="rounded bg-amber-100 px-1.5 py-0.5 text-sm font-semibold dark:bg-amber-950/50"
                :style="{ color: 'var(--nf-hint-target, #b45309)' }"
              >{{ hintNoteLabel(midi) }}</span>
            </div>
            <div
              v-if="wrongPitches.length > 0"
              class="flex flex-wrap items-center gap-1"
            >
              <span :style="{ color: 'var(--nf-hint-wrong, #dc2626)' }">误按</span>
              <span
                v-for="midi in wrongPitches"
                :key="`fallback-wrong-${midi}`"
                data-test="practice-hint-wrong"
                :data-midi="midi"
                :data-label="hintNoteLabel(midi)"
                class="rounded bg-red-100 px-1.5 py-0.5 text-sm font-semibold dark:bg-red-950/50"
                :style="{ color: 'var(--nf-hint-wrong, #dc2626)' }"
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
            class="relative flex min-w-8 flex-col items-center rounded-md border px-1 py-1"
            :class="jianpuCellClass(cell)"
            :data-degree="cell.degree"
            data-test="practice-hint-cell"
          >
            <span class="flex h-3 items-center justify-center gap-0.5 text-[10px] font-semibold leading-none">
              <span
                v-if="cell.c"
                data-test="practice-hint-c"
                :data-degree="cell.degree"
                :data-label="`C ${cell.degree}`"
                :style="{ color: 'var(--nf-hint-reference-ink, #334155)' }"
              >C</span>
              <span
                v-if="cell.g"
                data-test="practice-hint-g"
                :data-degree="cell.degree"
                :data-label="`G ${cell.degree}`"
                :style="{ color: 'var(--nf-hint-reference-ink, #334155)' }"
              >G</span>
            </span>
            <span
              class="text-xl font-semibold leading-none tabular-nums"
              data-test="practice-hint-degree"
            >{{ cell.degree }}</span>
            <span
              v-for="note in cell.targets"
              :key="`t-${note.midi}`"
              data-test="practice-hint-target"
              :data-midi="note.midi"
              :data-label="note.label"
              class="mt-0.5 flex flex-col items-center text-[11px] leading-tight"
              :style="{ color: 'var(--nf-hint-target, #b45309)' }"
            >
              <span
                v-if="note.dotsAbove > 0"
                class="flex gap-0.5"
              >
                <span
                  v-for="dot in note.dotsAbove"
                  :key="dot"
                  class="size-1 rounded-full bg-current"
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
                  class="size-1 rounded-full bg-current"
                />
              </span>
            </span>
            <span
              v-for="note in cell.wrongs"
              :key="`w-${note.midi}`"
              data-test="practice-hint-wrong"
              :data-midi="note.midi"
              :data-label="note.label"
              class="mt-0.5 flex flex-col items-center text-[11px] leading-tight"
              :style="{ color: 'var(--nf-hint-wrong, #dc2626)' }"
            >
              <span
                v-if="note.dotsAbove > 0"
                class="flex gap-0.5"
              >
                <span
                  v-for="dot in note.dotsAbove"
                  :key="dot"
                  class="size-1 rounded-full bg-current"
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
                  class="size-1 rounded-full bg-current"
                />
              </span>
            </span>
          </div>
        </div>
      </template>

      <template v-else>
        <div
          class="flex flex-col gap-1.5 text-xs"
          data-test="practice-hint-fallback"
        >
          <div class="flex flex-wrap items-center gap-1">
            <span class="text-muted">应弹</span>
            <span
              v-for="midi in targetPitches"
              :key="`target-${midi}`"
              data-test="practice-hint-target"
              :data-midi="midi"
              :data-label="hintNoteLabel(midi)"
              class="rounded bg-amber-100 px-1.5 py-0.5 text-sm font-semibold dark:bg-amber-950/50"
              :style="{ color: 'var(--nf-hint-target, #b45309)' }"
            >{{ hintNoteLabel(midi) }}</span>
          </div>
          <div
            v-if="wrongPitches.length > 0"
            class="flex flex-wrap items-center gap-1"
          >
            <span :style="{ color: 'var(--nf-hint-wrong, #dc2626)' }">误按</span>
            <span
              v-for="midi in wrongPitches"
              :key="`wrong-${midi}`"
              data-test="practice-hint-wrong"
              :data-midi="midi"
              :data-label="hintNoteLabel(midi)"
              class="rounded bg-red-100 px-1.5 py-0.5 text-sm font-semibold dark:bg-red-950/50"
              :style="{ color: 'var(--nf-hint-wrong, #dc2626)' }"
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

[data-test="practice-hint-staff"] :deep(svg.definition-scale) {
  color: var(--nf-hint-staff-ink, #1c1917);
  fill: var(--nf-hint-staff-ink, #1c1917);
}
</style>
