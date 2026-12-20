<script setup lang="ts">
import { handColor } from '~/lib/audio/practice'
import type { AnnotationStroke } from '~/lib/db/schema'
import type { MusicXmlNote } from '~/lib/musicxml/document'
import { buildJianpuLayout } from '~/lib/musicxml/jianpuLayout'

/**
 * 简谱视图：按小节、谱表和起拍列把音符排成可点的数字，批注覆盖层铺在整张卡片上。
 *
 * 数字用首调唱名（1 = 主音），八度点在上下方，时值用下划线层数表示，二分/全音符补
 * 延长线；选中音符用琥珀色高亮，跟随时每只手在目标音符上方画一个三角箭头。
 * 批注层坐标归一化到整张卡片，换屏幕尺寸不会丢位置。
 *
 * Layout comes from the pure `buildJianpuLayout`: measures wrap inside the page,
 * every column owns one fixed-height slot per staff so hand rows line up, and
 * chords stack in one onset column with each note keeping its own click anchor.
 */
const props = withDefaults(defineProps<{
  notes: MusicXmlNote[]
  pageIndex: number
  /** 图片页对应的 pageId；结构化简谱传 null 或不传，不渲染该属性。 */
  pageId?: string | null
  /** 调号升降号数：0 为 C 调。 */
  keyFifths?: number | null
  /** 选中的音符序号（本页数组下标，与 note.index 一致）。 */
  selectedIndex: number | null
  /** 跟随时每只手的当前目标：音符序号与手序号（决定箭头颜色）。 */
  activeTargets: { index: number, hand: number }[]
  strokes: AnnotationStroke[]
  tool: 'pen' | 'eraser' | null
}>(), {
  pageId: null,
  keyFifths: 0
})

const emit = defineEmits<{
  select: [index: number]
  stroke: [stroke: AnnotationStroke]
  replace: [strokes: AnnotationStroke[]]
  /** Visual row grouping changed after layout; the page re-checks its follow row. */
  rows: []
}>()

const layout = computed(() => buildJianpuLayout(props.notes, { keyFifths: props.keyFifths }))

const arrowsByIndex = computed(() => {
  const map = new Map<number, number[]>()
  for (const target of props.activeTargets) {
    const list = map.get(target.index)
    if (list === undefined) map.set(target.index, [target.hand])
    else list.push(target.hand)
  }
  return map
})

function arrowsFor(index: number): number[] {
  return arrowsByIndex.value.get(index) ?? []
}

/**
 * Per-measure, per-staff row heights sized from that measure's largest chord
 * stack. Keeping heights local to each measure prevents a single tall chord
 * elsewhere on the page from opening a large gap between the two hand rows.
 */
const measureSlotHeights = computed(() => {
  const heights = new Map<string, Map<number, string>>()
  for (const measure of layout.value) {
    const counts = new Map<number, number>()
    for (const column of measure.columns) {
      for (const slot of column.slots) {
        const count = slot.event?.cells.length ?? 0
        if (count > (counts.get(slot.staff) ?? 0)) counts.set(slot.staff, count)
      }
    }
    const rowsByStaff = new Map<number, string>()
    for (const staff of measure.staves) {
      const rows = Math.max(1, counts.get(staff) ?? 1)
      rowsByStaff.set(staff, `${Math.max(2.25, rows * 2.1 + 0.3).toFixed(2)}rem`)
    }
    heights.set(measure.key, rowsByStaff)
  }
  return heights
})

function slotHeight(measureKey: string, staff: number): string {
  return measureSlotHeights.value.get(measureKey)?.get(staff) ?? '2.25rem'
}

/** Multiple targets on the same note spread their arrows sideways so they do not overlap. */
function arrowOffset(arrowIndex: number, count: number): string {
  return `${(arrowIndex - (count - 1) / 2) * 13}px`
}

const flow = ref<HTMLElement | null>(null)
let observer: ResizeObserver | null = null
let rowSignature: string | null = null

/**
 * Group measures into visual rows from their laid-out positions. The flex
 * container wraps measures and aligns them at the top edge, so measures on one
 * line share the same top; consecutive measures whose tops differ start a new
 * row. Every measure in a row (and each note anchor inside it) receives the
 * same `data-scroll-row` / `data-note-row` id, which the page uses as its
 * row-based follow target without changing the flow layout.
 */
function layoutRows(): void {
  const container = flow.value
  if (container === null) return
  const measures = Array.from(container.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement
  )
  const assignments: { element: HTMLElement, rowId: string }[] = []
  let rowIndex = -1
  let rowTop = Number.POSITIVE_INFINITY
  for (const measure of measures) {
    const rect = measure.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    if (rowIndex < 0 || Math.abs(rect.top - rowTop) > 4) {
      rowIndex += 1
      rowTop = rect.top
    }
    assignments.push({ element: measure, rowId: `row-${rowIndex}` })
  }
  const signature = assignments.map(entry => entry.rowId).join(',')
  let changed = signature !== rowSignature
  rowSignature = signature
  for (const { element, rowId } of assignments) {
    if (element.getAttribute('data-scroll-row') !== rowId) {
      element.setAttribute('data-scroll-row', rowId)
      changed = true
    }
    for (const anchor of element.querySelectorAll('[data-note-anchor]')) {
      if (anchor.getAttribute('data-note-row') !== rowId) {
        anchor.setAttribute('data-note-row', rowId)
        changed = true
      }
    }
  }
  if (changed) emit('rows')
}

onMounted(() => {
  void nextTick(layoutRows)
  if (flow.value !== null) {
    observer = new ResizeObserver(() => layoutRows())
    observer.observe(flow.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})

watch(layout, async () => {
  await nextTick()
  layoutRows()
})
</script>

<template>
  <!-- eslint-disable better-tailwindcss/no-unknown-classes -- 组件内 scoped 样式 .jianpu-arrow -->
  <div
    class="relative min-h-64 rounded-sm bg-white px-4 py-6 shadow-sm"
    :data-page-index="pageIndex"
    :data-page-id="pageId ?? undefined"
    data-test="jianpu-score"
  >
    <div
      ref="flow"
      class="flex flex-wrap items-start gap-x-6 gap-y-6"
    >
      <div
        v-for="measure in layout"
        :key="measure.key"
        class="flex min-w-0 max-w-full items-start gap-x-1.5"
        data-test="jianpu-measure"
      >
        <span class="mt-0.5 shrink-0 self-start rounded bg-elevated px-1 text-[10px] leading-4 text-muted tabular-nums">
          {{ measure.measureNumber }}
        </span>

        <div class="flex min-w-0 max-w-full flex-wrap items-start gap-x-1 gap-y-1.5">
          <div
            v-for="column in measure.columns"
            :key="column.onsetKey"
            class="flex shrink-0 flex-col items-center gap-y-0.5"
            :data-jianpu-onset="column.onset"
          >
            <div
              v-for="slot in column.slots"
              :key="slot.staff"
              class="flex w-full shrink-0 flex-col items-center justify-start"
              :style="{ height: slotHeight(measure.key, slot.staff) }"
              :data-jianpu-staff="slot.staff"
            >
              <div
                v-if="slot.event !== null"
                class="flex flex-col items-center"
              >
                <div class="flex items-center gap-x-0.5">
                  <div class="flex flex-col items-center">
                    <button
                      v-for="cell in slot.event.cells"
                      :key="cell.index"
                      type="button"
                      class="relative flex cursor-pointer flex-col items-center rounded-md px-1 py-0.5 text-default transition-colors"
                      :class="selectedIndex === cell.index
                        ? 'bg-amber-50 text-amber-800 ring-2 ring-amber-500'
                        : 'hover:bg-elevated'"
                      :data-note-anchor="cell.index"
                      data-test="jianpu-note"
                      @click="emit('select', cell.index)"
                    >
                      <span
                        v-for="(hand, arrowIndex) in arrowsFor(cell.index)"
                        :key="arrowIndex"
                        class="jianpu-arrow"
                        data-test="practice-arrow"
                        :data-hand="hand"
                        :style="{
                          background: handColor(hand),
                          left: `calc(50% + ${arrowOffset(arrowIndex, arrowsFor(cell.index).length)})`
                        }"
                        aria-hidden="true"
                      />

                      <!-- 高八度点在上：所有音符保留同样的顶部占位，保证各列数字顶部对齐 -->
                      <span
                        class="flex min-h-1.5 flex-col-reverse items-center gap-0.5"
                        aria-hidden="true"
                      >
                        <span
                          v-for="dot in cell.dotsAbove"
                          :key="dot"
                          class="size-1 rounded-full bg-current"
                        />
                      </span>

                      <span class="flex flex-col items-center">
                        <span class="flex items-center gap-0.5">
                          <span class="flex items-start gap-px">
                            <span
                              v-if="cell.accidental !== ''"
                              class="mt-0.5 text-[10px] leading-none"
                            >{{ cell.accidental }}</span>
                            <span class="text-lg leading-none tabular-nums">{{ cell.symbol }}</span>
                          </span>
                          <span
                            v-for="dash in (slot.event.cells.length === 1 ? cell.dashes : 0)"
                            :key="dash"
                            class="text-base leading-none"
                            aria-hidden="true"
                          >–</span>
                        </span>
                        <!-- 时值下划线：八分 1 条、十六分 2 条……和弦只画一次 -->
                        <span
                          v-if="slot.event.cells.length === 1 && cell.underlines > 0"
                          class="mt-0.5 flex w-full flex-col gap-0.5"
                          aria-hidden="true"
                        >
                          <span
                            v-for="line in cell.underlines"
                            :key="line"
                            class="h-px w-full bg-current"
                          />
                        </span>
                      </span>

                      <!-- 低八度点在下 -->
                      <span
                        v-if="cell.dotsBelow > 0 || slot.event.cells.length === 1"
                        class="flex min-h-1.5 flex-col items-center gap-0.5"
                        aria-hidden="true"
                      >
                        <span
                          v-for="dot in cell.dotsBelow"
                          :key="dot"
                          class="size-1 rounded-full bg-current"
                        />
                      </span>
                    </button>
                  </div>

                  <!-- 和弦的延长线只画一次，避免每个音符重复撑宽整列 -->
                  <span
                    v-if="slot.event.cells.length > 1 && slot.event.dashes > 0"
                    class="flex items-center gap-0.5 text-base leading-none"
                    aria-hidden="true"
                  >
                    <span
                      v-for="dash in slot.event.dashes"
                      :key="dash"
                    >–</span>
                  </span>
                </div>

                <!-- 和弦的下划线同样只在整叠下方画一次 -->
                <span
                  v-if="slot.event.cells.length > 1 && slot.event.underlines > 0"
                  class="mt-0.5 flex w-full flex-col gap-0.5"
                  aria-hidden="true"
                >
                  <span
                    v-for="line in slot.event.underlines"
                    :key="line"
                    class="h-px w-full bg-current"
                  />
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <AnnotationLayer
      :strokes="strokes"
      :tool="tool"
      @stroke="(stroke) => emit('stroke', stroke)"
      @replace="(strokes) => emit('replace', strokes)"
    />
  </div>
  <!-- eslint-enable better-tailwindcss/no-unknown-classes -->
</template>

<style scoped>
.jianpu-arrow {
  position: absolute;
  top: -3px;
  z-index: 1;
  width: 12px;
  height: 11px;
  transform: translate(-50%, -100%);
  clip-path: polygon(50% 100%, 0 0, 100% 0);
  filter: drop-shadow(0 0 1px rgba(255, 255, 255, 0.95));
  pointer-events: none;
}
</style>
