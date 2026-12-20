import type { InputMode } from '~/lib/audio/midi'
import type { PlaybackSoundSource } from '~/lib/audio/instrument'

const INPUT_MODE_KEY = 'noteflow:pref:input-mode'
const SOUND_SOURCE_KEY = 'noteflow:pref:sound-source'
const INPUT_MODES: readonly InputMode[] = ['microphone', 'midi']
const SOUND_SOURCES: readonly PlaybackSoundSource[] = ['piano', 'violin']

function readChoice<T extends string>(key: string, allowed: readonly T[]): T | null {
  if (!import.meta.client) return null
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return null
    return allowed.includes(raw as T) ? raw as T : null
  } catch {
    return null
  }
}

function writeChoice(key: string, value: string | null): void {
  if (!import.meta.client) return
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch {
    // Storage can be unavailable in private browsing; the in-memory choice still works.
  }
}

/**
 * Global persisted user preferences for input mode and playback sound source.
 *
 * Both default to null ("每次询问") when missing or invalid. On the client the
 * stored values are read during setup and written synchronously on every change
 * so they survive reloads and new score pages; on the server both stay null.
 */
export function useUserPreferences() {
  const inputMode = ref<InputMode | null>(null)
  const soundSource = ref<PlaybackSoundSource | null>(null)

  if (import.meta.client) {
    inputMode.value = readChoice(INPUT_MODE_KEY, INPUT_MODES)
    soundSource.value = readChoice(SOUND_SOURCE_KEY, SOUND_SOURCES)
    watch(inputMode, value => writeChoice(INPUT_MODE_KEY, value), { flush: 'sync' })
    watch(soundSource, value => writeChoice(SOUND_SOURCE_KEY, value), { flush: 'sync' })
  }

  function setInputMode(value: InputMode | null): void {
    inputMode.value = value
  }

  function setSoundSource(value: PlaybackSoundSource | null): void {
    soundSource.value = value
  }

  return { inputMode, soundSource, setInputMode, setSoundSource }
}
