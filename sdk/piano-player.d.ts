import type { MusicNote, RawMusicNoteTuple, SongDetail, SongVersion } from "./music-api.js";

export const SALAMANDER_BASE_URL: string;

export type MediaChannelMode = "auto" | "stream" | "silent-audio" | "none";

export function detectMediaChannelMode(ctx?: AudioContext): "stream" | "silent-audio" | "none";

export interface SampleProgress {
  loaded: number;
  total: number;
  ready: boolean;
}

export interface MediaChannelStatus {
  active: boolean;
  mode: MediaChannelMode;
}

export interface PianoSynthesizerOptions {
  audioContext?: AudioContext;
  sampleBaseUrl?: string;
  engineMode?: "sample" | "synth";
  autoPreload?: boolean;
  volume?: number;
  reverbMix?: number;
  tone?: number;
  sustain?: number;
  maxVoices?: number;
  fetchImpl?: typeof fetch;
  occupyMediaChannel?: boolean;
  mediaChannelMode?: MediaChannelMode;
}

export interface TriggerNoteOptions {
  pitch: number;
  velocity?: number;
  durationSec?: number;
  when?: number | null;
}

export class PianoSynthesizer extends EventTarget {
  constructor(options?: PianoSynthesizerOptions);
  readonly audioContext: AudioContext;
  readonly sampleProgress: SampleProgress;
  readonly mediaChannelActive: MediaChannelStatus;
  preloadSamples(options?: { onProgress?: (progress: SampleProgress) => void }): Promise<SampleProgress>;
  acquireMediaChannel(): boolean;
  releaseMediaChannel(options?: { resetSession?: boolean }): void;
  resume(): Promise<AudioContext>;
  setVolume(value: number): void;
  setReverb(mix: number): void;
  setTone(tone: number): void;
  setSustain(sustain: number): void;
  setEngineMode(mode: "sample" | "synth"): void;
  triggerNote(options: TriggerNoteOptions): { releaseAt(time: number, tau?: number): void };
  stopAll(): void;
}

export type PlayerStatus = "idle" | "ready" | "playing" | "paused";

export interface MediaArtworkItem {
  src: string;
  sizes?: string;
  type?: string;
}

export interface MusicPlayerOptions extends PianoSynthesizerOptions {
  synthesizer?: PianoSynthesizer;
  lookaheadSec?: number;
  backgroundLookaheadSec?: number;
  scheduleIntervalMs?: number;
  tempo?: number;
  transpose?: number;
  mediaSession?: boolean;
  album?: string;
  artwork?: MediaArtworkItem[];
  onNextTrack?: () => void;
  onPreviousTrack?: () => void;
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
  unlockMediaChannel(): boolean;
  releaseMediaChannel(): void;
  load(
    song: SongDetail | { notes: Array<MusicNote | RawMusicNoteTuple>; tickMs?: number; name?: string } | SongVersion,
    versionIndexOrName?: number | string,
    options?: { keepMediaChannel?: boolean }
  ): MusicPlayerState;
  play(): Promise<void>;
  pause(): void;
  stop(options?: { keepMediaChannel?: boolean }): void;
  seek(targetMs: number): Promise<void>;
  setTempo(tempo: number): void;
  setTranspose(semitones: number): void;
  setVolume(volume: number): void;
  setReverb(mix: number): void;
  setTone(tone: number): void;
  setSustain(sustain: number): void;
  getCurrentTimeMs(): number;
  getNotes(): MusicNote[];
  getState(): MusicPlayerState;
}
