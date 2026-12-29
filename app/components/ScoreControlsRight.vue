<script setup lang="ts">
import type { PlaybackPhase } from '~/composables/usePlayback'
import type { PracticePhase } from '~/composables/usePractice'
import type { ScoringPhase } from '~/lib/audio/scoring'

/**
 * 右侧栏：当前模式（播放、练习或评分）的开始、暂停、停止，以及批注工具。
 *
 * 模式由曲谱顶部的 tab 选择，这里不再区分入口：一个播放/暂停切换按钮操作当前
 * 模式，旁边是停止按钮。播放、练习与评分完成后都会回到初始未开始状态，不会出现
 * “重来”；出错时切换按钮显示“重试”。播放模式没有输入设备，练习和评分在空闲或
 * 出错后再开始会先弹输入方式对话框。画笔、橡皮、撤销、清空只操作当前曲谱当前视图的批注。
 */
const props = defineProps<{
  mode: 'playback' | 'practice' | 'score'
  playbackPhase: PlaybackPhase
  practicePhase: PracticePhase
  scorePhase: ScoringPhase
  canStart: boolean
  tool: 'pen' | 'eraser' | null
  canUndo: boolean
  hasAnnotations: boolean
  /** Fullscreen waterfall mode keeps only transport controls visible. */
  waterfall?: boolean
}>()

const emit = defineEmits<{
  toggle: []
  stop: []
  pen: []
  eraser: []
  undo: []
  clear: []
}>()

const playbackActive = computed(() => (
  props.playbackPhase === 'playing' || props.playbackPhase === 'paused'
))
const practiceActive = computed(() => (
  props.practicePhase === 'starting'
  || props.practicePhase === 'listening'
  || props.practicePhase === 'paused'
))
const scoreActive = computed(() => (
  props.scorePhase === 'waiting'
  || props.scorePhase === 'running'
  || props.scorePhase === 'paused'
))
const active = computed(() => {
  if (props.mode === 'playback') return playbackActive.value
  return props.mode === 'practice' ? practiceActive.value : scoreActive.value
})

const playing = computed(() => {
  if (props.mode === 'playback') return props.playbackPhase === 'playing'
  if (props.mode === 'practice') return props.practicePhase === 'listening'
  return props.scorePhase === 'waiting' || props.scorePhase === 'running'
})

const paused = computed(() => {
  if (props.mode === 'playback') return props.playbackPhase === 'paused'
  return props.mode === 'practice'
    ? props.practicePhase === 'paused'
    : props.scorePhase === 'paused'
})

const canToggle = computed(() => {
  if (!props.canStart) return false
  if (props.mode === 'playback') {
    return props.playbackPhase === 'idle'
      || props.playbackPhase === 'playing'
      || props.playbackPhase === 'paused'
      || props.playbackPhase === 'error'
  }
  if (props.mode === 'practice') {
    return props.practicePhase === 'idle'
      || props.practicePhase === 'listening'
      || props.practicePhase === 'paused'
      || props.practicePhase === 'error'
  }
  return props.scorePhase === 'idle'
    || props.scorePhase === 'waiting'
    || props.scorePhase === 'running'
    || props.scorePhase === 'paused'
    || props.scorePhase === 'error'
})

const toggleIcon = computed(() => (playing.value ? 'i-lucide-pause' : 'i-lucide-play'))

const toggleLabel = computed(() => {
  if (paused.value) return '继续'
  if (playing.value) return '暂停'
  let failed = props.scorePhase === 'error'
  if (props.mode === 'playback') failed = props.playbackPhase === 'error'
  else if (props.mode === 'practice') failed = props.practicePhase === 'error'
  return failed ? '重试' : '开始'
})

const canStop = computed(() => active.value)
</script>

<template>
  <aside
    class="sticky top-14 z-10 flex w-12 shrink-0 flex-col items-center gap-1 py-2"
    aria-label="演奏控制与批注"
  >
    <RailButton
      :icon="toggleIcon"
      :label="toggleLabel"
      :disabled="!canToggle"
      test="transport-toggle"
      @press="emit('toggle')"
    />
    <RailButton
      icon="i-lucide-square"
      label="停止"
      :disabled="!canStop"
      test="transport-stop"
      @press="emit('stop')"
    />

    <template v-if="!waterfall">
      <div class="my-1 h-px w-7 bg-default" />

      <RailButton
        icon="i-lucide-pencil"
        label="画笔"
        :active="tool === 'pen'"
        test="pen-toggle"
        @press="emit('pen')"
      />
      <RailButton
        icon="i-lucide-eraser"
        label="橡皮"
        :active="tool === 'eraser'"
        test="eraser-toggle"
        @press="emit('eraser')"
      />
      <RailButton
        icon="i-lucide-undo-2"
        label="撤销"
        :disabled="!canUndo"
        test="undo-annotation"
        @press="emit('undo')"
      />
      <RailButton
        icon="i-lucide-trash-2"
        label="清空"
        :disabled="!hasAnnotations"
        test="clear-annotations"
        @press="emit('clear')"
      />
    </template>
  </aside>
</template>
