<script setup lang="ts">
import type { PlaybackSnapshot } from '~/composables/usePlayback'

/**
 * 底部播放状态条：当前音、播放进度与错误提示。
 *
 * 播放、暂停、停止都在右侧栏；这里只读展示，不占用手势。
 */
const props = defineProps<{
  snapshot: PlaybackSnapshot | null
}>()

const currentLabel = computed(() => {
  const snapshot = props.snapshot
  if (snapshot === null) return '—'
  return snapshot.current?.label ?? '—'
})

const statusLabel = computed(() => {
  const snapshot = props.snapshot
  if (snapshot === null) return ''
  if (snapshot.phase === 'playing') return '正在播放'
  if (snapshot.phase === 'paused') return '已暂停'
  if (snapshot.phase === 'error') return '无法播放'
  return ''
})

const progressLabel = computed(() => {
  const snapshot = props.snapshot
  if (snapshot === null || snapshot.total === 0) return '播放'
  return `播放 · 第 ${Math.min(snapshot.position + 1, snapshot.total)} / ${snapshot.total} 音`
})

const percent = computed(() => {
  const snapshot = props.snapshot
  if (snapshot === null || snapshot.total === 0) return 0
  return Math.min(100, Math.max(0, Math.round((snapshot.position / snapshot.total) * 100)))
})
</script>

<template>
  <section
    class="border-t border-default bg-default/95 backdrop-blur"
    data-test="playback-panel"
    :data-phase="snapshot?.phase ?? 'idle'"
  >
    <div class="mx-auto max-w-3xl px-3 py-2">
      <div class="flex items-baseline gap-2">
        <span
          class="truncate text-lg font-semibold tracking-tight"
          data-test="playback-current"
        >{{ currentLabel }}</span>
        <span
          class="min-w-0 flex-1 truncate text-xs text-muted"
          data-test="playback-status"
        >{{ statusLabel }}</span>
        <span
          class="shrink-0 text-xs text-muted tabular-nums"
          data-test="playback-progress"
        >{{ progressLabel }}</span>
      </div>

      <p
        v-if="snapshot?.phase === 'error'"
        class="mt-1 text-sm text-error"
        data-test="playback-error"
      >
        {{ snapshot.error }}
      </p>
      <div
        v-else
        class="mt-1.5"
      >
        <div
          class="h-1 bg-elevated"
          role="progressbar"
          :aria-valuemin="0"
          :aria-valuemax="snapshot?.total ?? 0"
          :aria-valuenow="snapshot?.position ?? 0"
          aria-label="播放进度"
        >
          <div
            class="h-full bg-amber-700 transition-[width] duration-300"
            :style="{ width: `${percent}%` }"
          />
        </div>
      </div>
    </div>
  </section>
</template>
