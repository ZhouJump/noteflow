/** Shared playback instrument contract and sound-source selection types. */

export type PlaybackSoundSource = 'piano' | 'violin'

export interface PlaybackInstrument {
  play(frequency: number, at: number, duration: number, gain?: number): void
  stopAll(): void
  close(): void
}
