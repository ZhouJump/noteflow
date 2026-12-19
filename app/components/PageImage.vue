<script setup lang="ts">
import { handColor } from '~/lib/audio/practice'

/**
 * Image page: only the selected note and the follow-mode arrows are drawn.
 *
 * The page image sits in a plain `<img>` and a same-sized SVG overlay holds
 * positioning anchors and arrows. Vertically stacked pages need no per-page
 * canvas and note anchors can be queried directly by auto-scroll.
 *
 * `page` is the page coordinate space of sidecar locations; the displayed image
 * may be the original page whose natural size (`imageSize`) differs from that
 * space. Without `page`, `imageSize` is used as the coordinate fallback.
 *
 * `rows` are the visual system bands derived from sidecar staff geometry (or
 * clustered location bands) in the same coordinate space; each band renders an
 * invisible `data-scroll-row` marker and anchors share the row id so the page
 * can follow rows instead of individual note positions.
 */
const props = withDefaults(defineProps<{
  imageUrl: string | null
  page: { width: number, height: number } | null
  /** Original image natural size; exposed on the img and used as coordinate fallback when page is missing. */
  imageSize?: { width: number, height: number } | null
  /** One location per note; `null` means recognition had no position. */
  locations: ({ x: number, y: number } | null)[]
  /** Visual row bands in page coordinates. */
  rows: { id: string, top: number, bottom: number }[]
  /** Row id per note (`null` when unknown). */
  noteRows: (string | null)[]
  selectedIndex: number | null
  /** Follow-mode current targets per hand: note index and hand index (arrow color). */
  activeTargets: { index: number, hand: number }[]
}>(), {
  imageSize: null
})

const emit = defineEmits<{ select: [index: number] }>()

/** 坐标换算用的页面尺寸：优先侧车页面，没有时退回原图自然尺寸。 */
const space = computed(() => props.page ?? props.imageSize ?? null)

const selection = computed(() => {
  const index = props.selectedIndex
  if (index === null) return null
  const point = props.locations[index]
  return point === null || point === undefined ? null : point
})

const arrows = computed(() => {
  const list: { x: number, y: number, hand: number }[] = []
  for (const target of props.activeTargets) {
    const point = props.locations[target.index]
    if (point === null || point === undefined) continue
    list.push({ x: point.x, y: point.y, hand: target.hand })
  }
  return list
})

const scale = computed(() => (space.value === null ? 1 : space.value.width / 1200))

function onClick(event: MouseEvent): void {
  const page = space.value
  if (page === null) return
  const element = event.currentTarget as HTMLElement | null
  if (element === null) return
  const rect = element.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return
  const pointX = ((event.clientX - rect.left) / rect.width) * page.width
  const pointY = ((event.clientY - rect.top) / rect.height) * page.height
  // 点击容差按显示尺寸给 24px，换算成页面像素。
  const tolerance = (24 / rect.width) * page.width
  let bestIndex = -1
  let bestDistance = Number.POSITIVE_INFINITY
  for (const [index, location] of props.locations.entries()) {
    if (location === null) continue
    const distance = Math.hypot(location.x - pointX, location.y - pointY)
    if (distance < bestDistance) {
      bestIndex = index
      bestDistance = distance
    }
  }
  if (bestIndex >= 0 && bestDistance <= tolerance) emit('select', bestIndex)
}
</script>

<template>
  <div
    class="relative bg-white"
    @click="onClick"
  >
    <template v-if="space !== null">
      <img
        v-if="imageUrl !== null"
        :src="imageUrl"
        alt=""
        class="block h-auto w-full select-none"
        data-test="page-image"
        :data-page-width="space.width"
        :data-page-height="space.height"
        :data-image-width="imageSize?.width ?? undefined"
        :data-image-height="imageSize?.height ?? undefined"
      >
      <div
        v-else
        class="grid aspect-4/3 place-items-center border border-dashed border-default px-6 text-center text-sm text-muted"
      >
        这一页没有可显示的图片
      </div>

      <svg
        class="pointer-events-none absolute inset-0 size-full"
        :viewBox="`0 0 ${space.width} ${space.height}`"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <!-- Invisible row band markers: the page scrolls these bands by row id. -->
        <rect
          v-for="row in rows"
          :key="`row-${row.id}`"
          x="0"
          :y="row.top"
          :width="space.width"
          :height="Math.max(1, row.bottom - row.top)"
          fill="transparent"
          :data-scroll-row="row.id"
        />

        <!-- Each located note gets a transparent anchor; auto-scroll reads its row. -->
        <template
          v-for="(location, index) in locations"
          :key="`anchor-${index}`"
        >
          <circle
            v-if="location !== null"
            :cx="location.x"
            :cy="location.y"
            r="2"
            fill="transparent"
            :data-note-anchor="index"
            :data-note-row="noteRows[index] ?? undefined"
          />
        </template>

        <circle
          v-if="selection"
          data-test="selection-ring"
          :cx="selection.x"
          :cy="selection.y"
          :r="14 * scale"
          fill="none"
          stroke="rgba(180, 83, 9, 0.9)"
          :stroke-width="4 * scale"
        />

        <!-- 每只手一个三角箭头，白边保证在谱线和符头上都看得清。 -->
        <path
          v-for="(arrow, index) in arrows"
          :key="`arrow-${index}`"
          data-test="practice-arrow"
          :data-hand="arrow.hand"
          :d="`M ${arrow.x} ${arrow.y - 10 * scale} L ${arrow.x - 10 * scale} ${arrow.y - 28 * scale} L ${arrow.x + 10 * scale} ${arrow.y - 28 * scale} Z`"
          :fill="handColor(arrow.hand)"
          stroke="rgba(255, 255, 255, 0.95)"
          :stroke-width="2 * scale"
          stroke-linejoin="round"
        />
      </svg>
    </template>

    <div
      v-else
      class="grid aspect-4/3 place-items-center border border-dashed border-default px-6 text-center text-sm text-muted"
    >
      这一页没有可显示的图片
    </div>
  </div>
</template>
