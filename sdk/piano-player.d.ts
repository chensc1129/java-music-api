import type { MusicNote, RawMusicNoteTuple, SongDetail, SongVersion } from "./music-api.js";

export const SALAMANDER_BASE_URL: string;

export type MediaChannelMode = "auto" | "media-element" | "stream" | "silent-audio" | "none";

export function detectMediaChannelMode(): "media-element" | "none";

export function audioBufferToWavBlob(audioBuffer: AudioBuffer): Blob;

export interface SampleProgress {
  loaded: number;
  total: number;
  ready: boolean;
}

export interface MediaChannelStatus {
  active: boolean;
  playing: boolean;
  mode: MediaChannelMode;
  contextState: string;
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
  latencyHint?: AudioContextLatencyCategory | number;
  fetchImpl?: typeof fetch;
  occupyMediaChannel?: boolean;
  mediaChannelMode?: MediaChannelMode;
  mediaChannelAudioUrl?: string | null;
}

export interface RenderNotesOptions {
  notes: Array<{ startTimeMs: number; durationMs: number; pitch: number; velocity?: number }>;
  durationMs: number;
  tempo?: number;
  transpose?: number;
  sampleRate?: number;
  tailSec?: number;
  normalizeVolume?: boolean;
  useWorker?: boolean;
  engine?: "direct" | "offline";
  onProgress?: (progress: number) => void;
  shouldCancel?: () => boolean;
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
  unlockAudio(): AudioContext;
  acquireMediaChannel(): boolean;
  releaseMediaChannel(options?: { resetSession?: boolean }): void;
  resume(): Promise<AudioContext>;
  setVolume(value: number): void;
  setReverb(mix: number): void;
  setTone(tone: number): void;
  setSustain(sustain: number): void;
  setEngineMode(mode: "sample" | "synth"): void;
  triggerNote(options: TriggerNoteOptions): { releaseAt(time: number, tau?: number): void };
  renderNotesToWavBlob(options: RenderNotesOptions): Promise<Blob | null>;
  renderNotesToBuffer(options: RenderNotesOptions): Promise<AudioBuffer | null>;
  stopAll(): void;
  destroy(): void;
}

export type PlayerStatus = "idle" | "ready" | "playing" | "paused";
export type BackgroundRenderStatus = "idle" | "rendering" | "ready" | "error";

export interface BackgroundRenderState {
  mode: boolean;
  status: BackgroundRenderStatus;
  progress: number;
  active: boolean;
  error: string | null;
}

export interface MediaArtworkItem {
  src: string;
  sizes?: string;
  type?: string;
}

export interface MusicPlayerOptions extends PianoSynthesizerOptions {
  synthesizer?: PianoSynthesizer;
  lookaheadSec?: number;
  backgroundLookaheadSec?: number;
  backgroundScheduleIntervalMs?: number;
  backgroundRenderMode?: boolean;
  backgroundRenderSampleRate?: number;
  backgroundRenderCacheSize?: number;
  maxLateSec?: number;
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

export type MusicPlayerSongInput =
  | SongDetail
  | { notes: Array<MusicNote | RawMusicNoteTuple>; tickMs?: number; name?: string }
  | SongVersion;

export class MusicPlayer extends EventTarget {
  constructor(options?: MusicPlayerOptions);
  readonly synth: PianoSynthesizer;
  readonly backgroundRenderMode: boolean;
  readonly backgroundRenderStatus: BackgroundRenderStatus;
  readonly backgroundRenderProgress: number;
  readonly backgroundAudioActive: boolean;
  readonly backgroundKeepaliveActive: boolean;
  unlockMediaChannel(): boolean;
  releaseMediaChannel(): void;
  setBackgroundRenderMode(enabled: boolean): Promise<BackgroundRenderStatus>;
  prerenderSong(song: MusicPlayerSongInput, versionIndexOrName?: number | string): Promise<string | null>;
  load(
    song: MusicPlayerSongInput,
    versionIndexOrName?: number | string,
    options?: { keepMediaChannel?: boolean }
  ): MusicPlayerState;
  play(): Promise<void>;
  pause(): void;
  stop(options?: { keepMediaChannel?: boolean }): void;
  destroy(): void;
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
