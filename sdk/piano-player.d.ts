import type { MusicNote, RawMusicNoteTuple, SongDetail, SongVersion } from "./music-api.js";

export interface PianoSynthesizerOptions {
  audioContext?: AudioContext;
  volume?: number;
  reverbMix?: number;
  maxVoices?: number;
}

export interface TriggerNoteOptions {
  pitch: number;
  velocity?: number;
  durationSec?: number;
  when?: number | null;
}

export class PianoSynthesizer {
  constructor(options?: PianoSynthesizerOptions);
  readonly audioContext: AudioContext;
  resume(): Promise<AudioContext>;
  setVolume(value: number): void;
  setReverb(mix: number): void;
  triggerNote(options: TriggerNoteOptions): { releaseAt(time: number, tau?: number): void };
  stopAll(): void;
}

export type PlayerStatus = "idle" | "ready" | "playing" | "paused";

export interface MusicPlayerOptions extends PianoSynthesizerOptions {
  synthesizer?: PianoSynthesizer;
  lookaheadSec?: number;
  scheduleIntervalMs?: number;
  tempo?: number;
  transpose?: number;
}

export interface MusicPlayerState {
  status: PlayerStatus;
  currentTimeMs: number;
  durationMs: number;
  tempo: number;
  transpose: number;
  song: { id: string; title: string; categories: string[] } | null;
  version: { name: string; noteCount: number; durationMs: number } | null;
}

export class MusicPlayer extends EventTarget {
  constructor(options?: MusicPlayerOptions);
  readonly synth: PianoSynthesizer;
  load(
    song: SongDetail | { notes: Array<MusicNote | RawMusicNoteTuple>; tickMs?: number; name?: string } | SongVersion,
    versionIndexOrName?: number | string
  ): MusicPlayerState;
  play(): Promise<void>;
  pause(): void;
  stop(): void;
  seek(targetMs: number): Promise<void>;
  setTempo(tempo: number): void;
  setTranspose(semitones: number): void;
  setVolume(volume: number): void;
  setReverb(mix: number): void;
  getCurrentTimeMs(): number;
  getNotes(): MusicNote[];
  getState(): MusicPlayerState;
}
