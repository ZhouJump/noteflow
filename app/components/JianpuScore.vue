<script setup lang="ts">
import { handColor } from '~/lib/audio/practice'
import type { AnnotationStroke } from '~/lib/db/schema'
import type { MusicXmlNote } from '~/lib/musicxml/document'
import { jianpuForPitch, jianpuUnderlines } from '~/lib/musicxml/jianpu'

/**
 * 简谱视图：按小节把音符排成可点的数字行，批注覆盖层铺在整张卡片上。
 *
 * 数字用首调唱名（1 = 主音），八度点在上下方，时值用下划线层数表示，二分/全音符补
 * 延长线；选中音符用琥珀色高亮，跟随时每只手在目标音符上方画一个三角箭头。
 * 批注层坐标归一化到整张卡片，换屏幕尺寸不会丢位置。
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

/** 八度点最多画这么多个：再高/再低也只画满这些点。 */
const MAX_OCTAVE_DOTS = 3

/** 二分、全音符在数字后面补的延长线数量（每条线多一拍）。 */
const DASHES_BY_TYPE: Record<string, number> = {
  half: 1,
  whole: 3,
  breve: 3
}

interface JianpuCell {
  /** 音符在本页数组里的下标，也是 data-note-anchor 与点选回传的序号。 */
  index: number
  /** 主字符：1–7、休止符 0，拿不到音高时用占位横线。 */
  symbol: string
  accidental: string
  dotsAbove: number
  dotsBelow: number
  underlines: number
  dashes: number
  /** 跟随时落在这个音符上的每只手的箭头。 */
  arrows: number[]
}

interface JianpuMeasure {
  key: string
  measureNumber: string
  cells: JianpuCell[]
}

function buildCell(index: number, note: MusicXmlNote, fifths: number): JianpuCell {
  const arrows = props.activeTargets
    .filter(target => target.index === index)
    .map(target => target.hand)
  const underlines = jianpuUnderlines(note.type)
  if (note.isRest) {
    return {
      index,
      symbol: '0',
      accidental: '',
      dotsAbove: 0,
      dotsBelow: 0,
      underlines,
      dashes: 0,
      arrows
    }
  }
  const dashes = note.type === null ? 0 : (DASHES_BY_TYPE[note.type] ?? 0)
  const jianpu = jianpuForPitch(note.pitch, fifths)
  if (jianpu === null) {
    // 没有音高（例如打击乐）：只占位，不画八度点。
    return {
      index,
      symbol: '–',
      accidental: '',
      dotsAbove: 0,
      dotsBelow: 0,
      underlines,
      dashes: 0,
      arrows
    }
  }
  return {
    index,
    symbol: String(jianpu.degree),
    accidental: jianpu.accidental,
    dotsAbove: Math.min(MAX_OCTAVE_DOTS, Math.max(0, jianpu.octave)),
    dotsBelow: Math.min(MAX_OCTAVE_DOTS, Math.max(0, -jianpu.octave)),
    underlines,
    dashes,
    arrows
  }
}

/** 按小节分组；小节号变化或换 part 时另起一组（多个 part 的小节号各自从 1 开始）。 */
const measures = computed<JianpuMeasure[]>(() => {
  const fifths = props.keyFifths ?? 0
  const groups: JianpuMeasure[] = []
  let previous: MusicXmlNote | null = null
  props.notes.forEach((note, index) => {
    const cell = buildCell(index, note, fifths)
    const last = groups[groups.length - 1]
    if (
      last === undefined
      || previous === null
      || previous.measureNumber !== note.measureNumber
      || previous.partId !== note.partId
    ) {
      groups.push({
        key: `${note.partId}:${note.measureNumber}:${index}`,
        measureNumber: note.measureNumber,
        cells: [cell]
      })
    } else {
      last.cells.push(cell)
    }
    previous = note
  })
  return groups
})

/** Multiple targets on the same note spread their arrows sideways so they do not overlap. */
function arrowOffset(arrowIndex: number, count: number): string {
  return `${(arrowIndex - (count - 1) / 2) * 16}px`
}

const flow = ref<HTMLElement | null>(null)
let observer: ResizeObserver | null = null
let rowSignature: string | null = null

/**
 * Group measures into visual rows from their laid-out positions. The flex
 * container wraps measures and aligns them at the bottom edge, so measures on
 * one line share the same bottom; consecutive measures whose bottoms differ
 * start a new row. Every measure in a row (and each note anchor inside it)
 * receives the same `data-scroll-row` / `data-note-row` id, which the page uses
 * as its row-based follow target without changing the flow layout.
 */
function layoutRows(): void {
  const container = flow.value
  if (container === null) return
  const measures = Array.from(container.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement
  )
  const assignments: { element: HTMLElement, rowId: string }[] = []
  let rowIndex = -1
  let rowBottom = Number.NEGATIVE_INFINITY
  for (const measure of measures) {
    const rect = measure.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    if (rowIndex < 0 || Math.abs(rect.bottom - rowBottom) > 4) {
      rowIndex += 1
      rowBottom = rect.bottom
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

watch(measures, async () => {
  await nextTick()
  layoutRows()
})
</script>

<template>
  <!-- eslint-disable better-tailwindcss/no-unknown-classes -- 组件内 scoped 样式 .jianpu-arrow -->
  <div
    class="relative min-h-64 rounded-sm bg-white px-4 py-10 shadow-sm"
    :data-page-index="pageIndex"
    :data-page-id="pageId ?? undefined"
    data-test="jianpu-score"
  >
    <div
      ref="flow"
      class="flex flex-wrap items-end gap-x-5 gap-y-8"
    >
      <div
        v-for="measure in measures"
        :key="measure.key"
        class="flex items-end gap-x-0.5"
      >
        <span class="mr-1 mb-3 self-start rounded bg-elevated px-1 text-[10px] leading-4 text-muted tabular-nums">
          {{ measure.measureNumber }}
        </span>

        <button
          v-for="cell in measure.cells"
          :key="cell.index"
          type="button"
          class="relative flex cursor-pointer flex-col items-center rounded-md px-1.5 py-1 text-default transition-colors"
          :class="selectedIndex === cell.index
            ? 'bg-amber-50 text-amber-800 ring-2 ring-amber-500'
            : 'hover:bg-elevated'"
          :data-note-anchor="cell.index"
          data-test="jianpu-note"
          @click="emit('select', cell.index)"
        >
          <span
            v-for="(hand, arrowIndex) in cell.arrows"
            :key="arrowIndex"
            class="jianpu-arrow"
            data-test="practice-arrow"
            :data-hand="hand"
            :style="{
              background: handColor(hand),
              left: `calc(50% + ${arrowOffset(arrowIndex, cell.arrows.length)})`
            }"
            aria-hidden="true"
          />

          <!-- 高八度点在上 -->
          <span
            class="flex min-h-2 flex-col-reverse items-center gap-0.5"
            aria-hidden="true"
          >
            <span
              v-for="dot in cell.dotsAbove"
              :key="dot"
              class="size-1 rounded-full bg-current"
            />
          </span>

          <span class="flex flex-col items-center">
            <span class="flex items-center gap-1">
              <span class="flex items-start gap-px">
                <span
                  v-if="cell.accidental !== ''"
                  class="mt-0.5 text-xs leading-none"
                >{{ cell.accidental }}</span>
                <span class="text-2xl leading-none tabular-nums">{{ cell.symbol }}</span>
              </span>
              <span
                v-for="dash in cell.dashes"
                :key="dash"
                class="text-xl leading-none"
                aria-hidden="true"
              >–</span>
            </span>
            <!-- 时值下划线：八分 1 条、十六分 2 条…… -->
            <span
              v-if="cell.underlines > 0"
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
            class="flex min-h-2 flex-col items-center gap-0.5"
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
  top: -4px;
  z-index: 1;
  width: 14px;
  height: 13px;
  transform: translate(-50%, -100%);
  clip-path: polygon(50% 100%, 0 0, 100% 0);
  filter: drop-shadow(0 0 1px rgba(255, 255, 255, 0.95));
  pointer-events: none;
}
</style>
