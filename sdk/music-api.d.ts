export const DEFAULT_BASE_URLS: readonly string[];
export const DEFAULT_BINARY_URLS: readonly string[];
export const DEFAULT_COMMIT_API_URL: string;
export const TICK_MS: number;
export const OTHER_ARTIST_LABEL: string;

export function extractSongArtists(song: { title?: string; categories?: string[] }): string[];

export interface CacheEntry<T = unknown> {
  data: T;
  etag: string | null;
  fetchedAt: number;
}

export interface CacheStorageAdapter {
  get(key: string): CacheEntry | null;
  set(key: string, value: CacheEntry): void;
  delete(key: string): void;
  clear(): void;
}

export class MemoryCacheStorage implements CacheStorageAdapter {
  get(key: string): CacheEntry | null;
  set(key: string, value: CacheEntry): void;
  delete(key: string): void;
  clear(): void;
}

export class LocalStorageCache implements CacheStorageAdapter {
  constructor(prefix?: string);
  get(key: string): CacheEntry | null;
  set(key: string, value: CacheEntry): void;
  delete(key: string): void;
  clear(): void;
}

export class MusicApiError extends Error {
  status: number | null;
  url: string | null;
  attempts: Array<{ url: string; attempt: number; status?: number; error?: string }>;
}

export interface MusicNote {
  tick: number;
  pitch: number;
  velocity: number;
  durationTicks: number;
  startTimeMs: number;
  durationMs: number;
}

export type RawMusicNoteTuple = [tick: number, pitch: number, velocity: number, durationTicks: number];

export interface SongVersionMeta {
  name: string;
  formatFlag: number;
  noteCount: number;
  durationTicks: number;
  durationMs: number;
}

export interface SongVersion<TNote = MusicNote> extends SongVersionMeta {
  notes: TNote[];
}

export interface SongIndexEntry {
  id: string;
  index: number;
  title: string;
  categories: string[];
  path: string;
  versions: SongVersionMeta[];
}

export interface SongDetail<TNote = MusicNote> {
  apiVersion: string;
  id: string;
  index: number;
  title: string;
  categories: string[];
  tickMs: number;
  versions: Array<SongVersion<TNote>>;
}

export interface CategorySummary {
  index: number;
  name: string;
  songCount: number;
  songs: Array<{
    id: string;
    index: number;
    title: string;
    path: string;
    versionCount: number;
  }>;
}

export interface ArtistSummary {
  index: number;
  id: string;
  name: string;
  isOther: boolean;
  songCount: number;
  songs: Array<{
    id: string;
    index: number;
    title: string;
    categories: string[];
    path: string;
    versionCount: number;
  }>;
}

export interface ApiManifest {
  apiVersion: string;
  generatedAt?: string;
  sourceFile: string;
  sourceSha256: string | null;
  tickMs: number;
  tps: number;
  counts: {
    categories: number;
    songs: number;
    versions: number;
    notes: number;
    artists?: number;
  };
  endpoints?: {
    manifest: string;
    index: string;
    categories: string;
    artists?: string;
    songTemplate: string;
  };
  fallbackMode?: "binary";
}

export interface MusicLibraryIndex {
  apiVersion: string;
  sourceSha256?: string;
  tickMs: number;
  noteSchema: [string, string, string, string];
  categories: string[];
  songs: SongIndexEntry[];
}

export interface RequestOptions {
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

export interface SongRequestOptions extends RequestOptions {
  rawNotes?: boolean;
}

export interface ListSongsOptions extends RequestOptions {
  category?: string;
  artist?: string;
  query?: string;
  offset?: number;
  limit?: number;
}

export interface MusicClientOptions {
  baseUrls?: string[];
  binaryUrls?: string[];
  commitApiUrl?: string;
  mode?: "auto" | "json" | "binary";
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  cacheTtlMs?: number;
  conditionalRequests?: "auto" | "always" | "never";
  cache?: CacheStorageAdapter;
  fetchImpl?: typeof fetch;
  onRequest?: (info: { url: string; attempt: number; cacheKey: string }) => void;
}

export function parseBinaryLibrary(bytes: Uint8Array | ArrayBuffer): {
  apiVersion: string;
  tickMs: number;
  noteSchema: string[];
  categories: string[];
  songs: Array<SongDetail<RawMusicNoteTuple> & { path: string }>;
};

export class MusicApiClient {
  constructor(options?: MusicClientOptions);
  getManifest(options?: RequestOptions): Promise<ApiManifest>;
  getIndex(options?: RequestOptions): Promise<MusicLibraryIndex>;
  getCategories(options?: RequestOptions): Promise<CategorySummary[]>;
  getArtists(options?: RequestOptions): Promise<ArtistSummary[]>;
  listSongs(options?: ListSongsOptions): Promise<SongIndexEntry[]>;
  searchSongs(query: string, options?: Omit<ListSongsOptions, "query">): Promise<SongIndexEntry[]>;
  getSong(idOrTitleOrIndex: string | number, options?: SongRequestOptions): Promise<SongDetail>;
  getSongNotes(
    idOrTitleOrIndex: string | number,
    versionName?: string | number,
    options?: SongRequestOptions
  ): Promise<{
    song: {
      id: string;
      index: number;
      title: string;
      categories: string[];
      tickMs: number;
    };
    version: SongVersionMeta;
    notes: MusicNote[];
  }>;
  checkForUpdates(options?: Pick<RequestOptions, "signal">): Promise<{
    updated: boolean;
    previousSha: string | null;
    latestSha: string | null;
    manifest: ApiManifest;
  }>;
  clearCache(): void;
}

export function createMusicClient(options?: MusicClientOptions): MusicApiClient;
