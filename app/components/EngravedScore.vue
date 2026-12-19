<script setup lang="ts">
import { handColor } from '~/lib/audio/practice'
import { NOTE_ID_PREFIX } from '~/lib/musicxml/display'
import { renderMusicXml, type RenderedScore } from '~/lib/verovio'

/**
 * Verovio-rendered staff score. Each note in the render copy carries an `nf-<index>`
 * id so clicks can select it; selection only changes fill color and never moves
 * elements. During follow modes each hand gets a triangle arrow above its target
 * note. Every paint adds `data-note-anchor="<index>"` to notes and
 * `data-scroll-row="system-<n>"` to Verovio `g.system` groups; the score page owns
 * row-based auto-scroll so only one shared scroll path runs for all views.
 */
const props = defineProps<{
  xml: string
  selectedIndex: number | null
  /** 跟随时每只手的当前目标：音符序号与手序号（决定箭头颜色）。 */
  currentTargets: { index: number, hand: number }[]
}>()

const emit = defineEmits<{ select: [index: number], rendered: [] }>()

const surface = ref<HTMLElement | null>(null)
const rendered = shallowRef<RenderedScore | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)

let token = 0
let timer: ReturnType<typeof setTimeout> | null = null
let observer: ResizeObserver | null = null

async function render(): Promise<void> {
  const current = ++token
  loading.value = true
  error.value = null
  try {
    const output = await renderMusicXml(props.xml)
    if (current !== token) return
    rendered.value = output
    await nextTick()
    paint()
    emit('rendered')
  } catch (exception) {
    if (current !== token) return
    rendered.value = null
    // 排版器的原始异常多为英文技术信息，留给控制台。
    console.error('乐谱排版失败', exception)
    error.value = '这份乐谱暂时无法显示'
  } finally {
    if (current === token) loading.value = false
  }
}

/** 拖动滑块或改音高时连续变化，等安静下来再排版。 */
function scheduleRender(): void {
  if (timer !== null) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void render()
  }, 220)
}

/** 选中只加 class；跟随目标改用三角箭头，不再改音符填充色。 */
function paint(): void {
  const host = surface.value
  if (host === null) return
  // Every note gets data-note-anchor and every Verovio system group gets
  // data-scroll-row so the page can find the active note's visual system.
  for (const element of host.querySelectorAll(`[id^="${NOTE_ID_PREFIX}"]`)) {
    const index = element.id.slice(NOTE_ID_PREFIX.length)
    if (element.getAttribute('data-note-anchor') !== index) {
      element.setAttribute('data-note-anchor', index)
    }
  }
  let systemIndex = 0
  for (const element of host.querySelectorAll('g.system')) {
    const rowId = `system-${systemIndex}`
    if (element.getAttribute('data-scroll-row') !== rowId) {
      element.setAttribute('data-scroll-row', rowId)
    }
    systemIndex += 1
  }
  // Mirror the system row id on each note anchor so every view exposes the
  // same `data-note-row` lookup for the page's shared follow-scroll.
  for (const element of host.querySelectorAll(`[id^="${NOTE_ID_PREFIX}"]`)) {
    const rowId = element.closest('[data-scroll-row]')?.getAttribute('data-scroll-row')
    if (rowId !== null && rowId !== undefined && element.getAttribute('data-note-row') !== rowId) {
      element.setAttribute('data-note-row', rowId)
    }
  }
  for (const element of host.querySelectorAll('.nf-selected')) {
    element.classList.remove('nf-selected')
  }
  host.querySelectorAll('.nf-arrow').forEach(element => element.remove())

  if (props.selectedIndex !== null) {
    const id = CSS.escape(`${NOTE_ID_PREFIX}${props.selectedIndex}`)
    host.querySelectorAll(`[id="${id}"]`).forEach(element => element.classList.add('nf-selected'))
  }

  const targets = props.currentTargets
  if (targets.length === 0) return

  const hostRect = host.getBoundingClientRect()
  for (const target of targets) {
    const id = CSS.escape(`${NOTE_ID_PREFIX}${target.index}`)
    const element = host.querySelector(`[id="${id}"]`)
    if (element === null) continue
    const rect = element.getBoundingClientRect()
    const arrow = document.createElement('span')
    arrow.className = 'nf-arrow'
    arrow.dataset.test = 'practice-arrow'
    arrow.dataset.hand = String(target.hand)
    arrow.style.background = handColor(target.hand)
    arrow.style.left = `${rect.left - hostRect.left + rect.width / 2}px`
    // 容器顶部给箭头留出空间，避免高音谱号第一行被裁掉。
    arrow.style.top = `${Math.max(16, rect.top - hostRect.top - 3)}px`
    host.append(arrow)
  }
}

function onClick(event: MouseEvent): void {
  const target = event.target as Element | null
  const element = target?.closest(`[id^="${NOTE_ID_PREFIX}"]`)
  if (element === null || element === undefined) return
  const index = Number(element.id.slice(NOTE_ID_PREFIX.length))
  if (Number.isInteger(index) && index >= 0) emit('select', index)
}

watch(() => props.xml, () => scheduleRender())
watch(() => props.selectedIndex, () => paint())
watch(() => props.currentTargets, () => paint(), { deep: true })
onMounted(() => {
  void render()
  window.addEventListener('resize', paint)
  if (surface.value !== null) {
    observer = new ResizeObserver(() => paint())
    observer.observe(surface.value)
  }
})
onBeforeUnmount(() => {
  if (timer !== null) clearTimeout(timer)
  window.removeEventListener('resize', paint)
  observer?.disconnect()
})
</script>

<template>
  <div class="relative">
    <div
      v-if="loading"
      class="flex items-center gap-2 px-2 py-3 text-xs text-muted"
    >
      <UIcon
        name="i-lucide-loader-circle"
        class="size-4 animate-spin"
      />
      正在排版乐谱
    </div>

    <UAlert
      v-if="error"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :title="error"
      description="可以导出 MusicXML 后用其他软件打开，或重新导入这份文件。"
    />

    <!-- eslint-disable better-tailwindcss/no-unknown-classes, vue/no-v-html -- 组件内 scoped 样式；SVG 来自本地 Verovio -->
    <div
      ref="surface"
      class="nf-score bg-white"
      data-test="score-surface"
      @click="onClick"
      v-html="rendered?.svg ?? ''"
    />
    <!-- eslint-enable better-tailwindcss/no-unknown-classes, vue/no-v-html -->
  </div>
</template>

<style scoped>
.nf-score :deep(svg) {
  display: block;
  margin: 0 auto;
  max-width: 100%;
  height: auto;
}

.nf-score {
  position: relative;
}

.nf-score :deep(g.note) {
  cursor: pointer;
}

.nf-score :deep(.nf-selected) {
  fill: #b45309;
}

.nf-score :deep(.nf-arrow) {
  position: absolute;
  z-index: 2;
  width: 16px;
  height: 15px;
  transform: translate(-50%, -100%);
  clip-path: polygon(50% 100%, 0 0, 100% 0);
  filter: drop-shadow(0 0 1px rgba(255, 255, 255, 0.95));
  pointer-events: none;
}
</style>
