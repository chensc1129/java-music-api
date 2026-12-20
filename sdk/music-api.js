/**
 * Java Music API — 跨環境原生 ESM 客戶端 SDK（瀏覽器 + Node.js 18+）
 *
 * 功能範圍：
 * - 僅讀取與查詢曲庫（分類、搜尋、分頁、單曲與音符查詢）
 * - 請求管理（ETag 條件快取、多 CDN 備援、Binary 自動降級、指數退避重試、逾時控制、併發去重、版本檢查）
 * - 零外部依賴，可直接透過 CDN import 或於 Node.js 引入
 */

export const DEFAULT_BASE_URLS = Object.freeze([
  "https://chensc1129.github.io/java-music-api",
  "https://cdn.jsdelivr.net/gh/chensc1129/java-music-api@gh-pages",
  "https://raw.githubusercontent.com/chensc1129/java-music-api/gh-pages",
]);

export const DEFAULT_BINARY_URLS = Object.freeze([
  "https://chensc1129.github.io/java-music-api/songs_java.bin.gz",
  "https://raw.githubusercontent.com/chensc1129/java-music-api/main/songs_java.bin.gz",
  "https://cdn.jsdelivr.net/gh/chensc1129/java-music-api@main/songs_java.bin.gz",
]);

export const DEFAULT_COMMIT_API_URL =
  "https://api.github.com/repos/chensc1129/java-music-api/commits/main";

export const TICK_MS = 50;

export const OTHER_ARTIST_LABEL = "其他 / 合輯";

const GENRE_CATEGORIES = new Set([
  "現代流行",
  "現代抒情",
  "動漫 OST",
  "古典經典",
  "爵士與散拍",
  "遊戲 OST",
  "推薦歌單",
  "某人的珍藏",
  "日文快速",
  "電音流行",
  "meme",
  "With AI",
  "Undertale",
  "KPop Demon Hunters",
]);

const SUFFIX_ARTIST_TITLES = new Map([
  ["Blinding Lights_The Weeknd", "The Weeknd"],
]);

/**
 * 從曲目分類與曲名中萃取出歌手名稱清單（與 api/v1/artists.json 規則一致）
 */
export function extractSongArtists(song) {
  const artists = [];
  for (const cat of song?.categories ?? []) {
    if (!GENRE_CATEGORIES.has(cat)) artists.push(cat);
  }
  if (artists.length > 0) return artists;

  const title = song?.title ?? "";
  if (SUFFIX_ARTIST_TITLES.has(title)) {
    return [SUFFIX_ARTIST_TITLES.get(title)];
  }
  const under = title.split("_");
  if (under.length === 2) {
    const candidate = under[0].trim();
    if (candidate.length >= 2 && candidate.length <= 28 && !/theme song/i.test(candidate)) {
      return [candidate];
    }
  }
  const dash = title.split(" - ");
  if (dash.length === 2) {
    const candidate = dash[0].trim();
    if (candidate.length >= 2 && candidate.length <= 28) {
      return [candidate];
    }
  }
  return [];
}

function buildArtistsFromSongs(songs) {
  const artistMap = new Map();
  const otherSongs = [];

  for (const song of songs) {
    const entry = {
      id: song.id,
      index: song.index,
      title: song.title,
      categories: [...(song.categories ?? [])],
      path: song.path,
      versionCount: song.versions?.length ?? 0,
    };
    const names = extractSongArtists(song);
    if (names.length === 0) {
      otherSongs.push(entry);
    } else {
      for (const name of names) {
        if (!artistMap.has(name)) artistMap.set(name, []);
        artistMap.get(name).push(entry);
      }
    }
  }

  const sorted = [...artistMap.entries()].sort((a, b) => {
    const countDiff = b[1].length - a[1].length;
    if (countDiff !== 0) return countDiff;
    const al = a[0].toLowerCase();
    const bl = b[0].toLowerCase();
    if (al !== bl) return al < bl ? -1 : 1;
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });

  const artists = sorted.map(([name, items], idx) => ({
    index: idx,
    id: `artist-${idx}`,
    name,
    isOther: false,
    songCount: items.length,
    songs: items,
  }));

  if (otherSongs.length > 0) {
    artists.push({
      index: artists.length,
      id: "other",
      name: OTHER_ARTIST_LABEL,
      isOther: true,
      songCount: otherSongs.length,
      songs: otherSongs,
    });
  }

  return artists;
}

/**
 * 記憶體快取實作（預設）
 */
export class MemoryCacheStorage {
  constructor() {
    this._map = new Map();
  }

  get(key) {
    return this._map.get(key) ?? null;
  }

  set(key, value) {
    this._map.set(key, value);
  }

  delete(key) {
    this._map.delete(key);
  }

  clear() {
    this._map.clear();
  }
}

/**
 * 瀏覽器 localStorage 快取實作（可於瀏覽器環境選用，支援跨頁面重整保留 ETag 與資料）
 */
export class LocalStorageCache {
  constructor(prefix = "java_music_api:") {
    this.prefix = prefix;
  }

  _storage() {
    if (typeof globalThis.localStorage === "undefined") {
      return null;
    }
    return globalThis.localStorage;
  }

  get(key) {
    const store = this._storage();
    if (!store) return null;
    try {
      const raw = store.getItem(this.prefix + key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  set(key, value) {
    const store = this._storage();
    if (!store) return;
    try {
      store.setItem(this.prefix + key, JSON.stringify(value));
    } catch {
      // 忽略瀏覽器儲存空間配額不足錯誤，維持降級運作
    }
  }

  delete(key) {
    const store = this._storage();
    if (!store) return;
    store.removeItem(this.prefix + key);
  }

  clear() {
    const store = this._storage();
    if (!store) return;
    const keysToRemove = [];
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (k && k.startsWith(this.prefix)) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      store.removeItem(k);
    }
  }
}

export class MusicApiError extends Error {
  constructor(message, { cause, status, url, attempts } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "MusicApiError";
    this.status = status ?? null;
    this.url = url ?? null;
    this.attempts = attempts ?? [];
  }
}

function isBrowserEnv() {
  return typeof window !== "undefined" && typeof window.document !== "undefined";
}

function normalizeBaseUrl(base) {
  return base.replace(/\/+$/, "");
}

function joinUrl(base, path) {
  const cleanBase = normalizeBaseUrl(base);
  const cleanPath = path.replace(/^\/+/, "");
  if (cleanBase === ".") return `./${cleanPath}`;
  return `${cleanBase}/${cleanPath}`;
}

function canSendIfNoneMatch(url, mode) {
  if (mode === "never") return false;
  if (mode === "always") return true;
  if (!isBrowserEnv()) return true;
  try {
    const parsed = new URL(url, window.location.href);
    if (parsed.origin === window.location.origin) return true;
    // raw.githubusercontent.com 對帶自訂標頭的 CORS preflight 會回傳 403，瀏覽器改走原生快取
    if (parsed.hostname === "raw.githubusercontent.com") return false;
    return true;
  } catch {
    return false;
  }
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function makeSongIdFallback(title) {
  let slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "song";
}

function readVarInt(bytes, state) {
  let result = 0;
  let shift = 0;
  while (true) {
    if (state.pos >= bytes.length) {
      throw new MusicApiError("二進位音符 VarInt 資料不完整");
    }
    const b = bytes[state.pos++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return result;
    shift += 7;
    if (shift > 35) {
      throw new MusicApiError("二進位音符 VarInt 超過合法位元組數");
    }
  }
}

async function gunzipBytes(compressedBuffer) {
  if (typeof globalThis.DecompressionStream === "function") {
    const ds = new globalThis.DecompressionStream("gzip");
    const stream = new Blob([compressedBuffer]).stream().pipeThrough(ds);
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }
  throw new MusicApiError("目前執行環境不支援 Web DecompressionStream('gzip')");
}

/**
 * 解析解壓後的 songs_java.bin 二進位資料為完整曲庫物件
 */
export function parseBinaryLibrary(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const decoder = new TextDecoder("utf-8");
  let pos = 0;

  const readU8 = () => {
    if (pos >= u8.length) throw new MusicApiError("二進位資料意外結束");
    return u8[pos++];
  };
  const readU16 = () => {
    if (pos + 2 > u8.length) throw new MusicApiError("二進位資料意外結束");
    const v = view.getUint16(pos, false);
    pos += 2;
    return v;
  };
  const readU32 = () => {
    if (pos + 4 > u8.length) throw new MusicApiError("二進位資料意外結束");
    const v = view.getUint32(pos, false);
    pos += 4;
    return v;
  };
  const readStr8 = () => {
    const len = readU8();
    if (pos + len > u8.length) throw new MusicApiError("二進位字串長度越界");
    const str = decoder.decode(u8.subarray(pos, pos + len));
    pos += len;
    return str;
  };

  const catCount = readU8();
  const categories = [];
  for (let i = 0; i < catCount; i += 1) {
    categories.push(readStr8());
  }

  const songCount = readU16();
  const songs = [];
  const usedIds = new Set();

  for (let i = 0; i < songCount; i += 1) {
    const title = readStr8();
    let id = `${makeSongIdFallback(title)}-${i}`;
    while (usedIds.has(id)) {
      id = `${id}-dup`;
    }
    usedIds.add(id);

    const songCatCount = readU8();
    const songCategories = [];
    for (let c = 0; c < songCatCount; c += 1) {
      songCategories.push(categories[readU8()]);
    }

    const verCount = readU8();
    const versions = [];
    for (let v = 0; v < verCount; v += 1) {
      const name = readStr8();
      const formatFlag = readU8();
      const dataLen = readU32();
      if (pos + dataLen > u8.length) {
        throw new MusicApiError(`曲目 ${title} (${name}) 資料長度越界`);
      }
      const payload = u8.subarray(pos, pos + dataLen);
      pos += dataLen;

      const state = { pos: 0 };
      const notes = [];
      let tick = 0;
      let maxEnd = 0;
      while (state.pos < payload.length) {
        const dt = readVarInt(payload, state);
        if (state.pos + 2 > payload.length) {
          throw new MusicApiError(`曲目 ${title} (${name}) 音符結構不完整`);
        }
        const pitch = payload[state.pos++];
        const velocity = payload[state.pos++];
        const durationTicks = readVarInt(payload, state);
        tick += dt;
        const end = tick + durationTicks;
        if (end > maxEnd) maxEnd = end;
        notes.push([tick, pitch, velocity, durationTicks]);
      }

      versions.push({
        name,
        formatFlag,
        noteCount: notes.length,
        durationTicks: maxEnd,
        durationMs: maxEnd * TICK_MS,
        notes,
      });
    }

    songs.push({
      id,
      index: i,
      title,
      categories: songCategories,
      path: `api/v1/songs/${id}.json`,
      versions,
    });
  }

  return {
    apiVersion: "1.0.0",
    tickMs: TICK_MS,
    noteSchema: ["tick", "pitch", "velocity", "durationTicks"],
    categories,
    songs,
  };
}

function expandNotes(rawNotes, tickMs = TICK_MS) {
  return rawNotes.map((tuple) => {
    if (Array.isArray(tuple)) {
      const [tick, pitch, velocity, durationTicks] = tuple;
      return {
        tick,
        pitch,
        velocity,
        durationTicks,
        startTimeMs: tick * tickMs,
        durationMs: durationTicks * tickMs,
      };
    }
    return {
      tick: tuple.tick,
      pitch: tuple.pitch,
      velocity: tuple.velocity,
      durationTicks: tuple.durationTicks,
      startTimeMs: tuple.startTimeMs ?? tuple.tick * tickMs,
      durationMs: tuple.durationMs ?? tuple.durationTicks * tickMs,
    };
  });
}

function formatSongResponse(songData, { rawNotes = false } = {}) {
  const tickMs = songData.tickMs ?? TICK_MS;
  return {
    apiVersion: songData.apiVersion ?? "1.0.0",
    id: songData.id,
    index: songData.index,
    title: songData.title,
    categories: [...songData.categories],
    tickMs,
    versions: songData.versions.map((ver) => ({
      name: ver.name,
      formatFlag: ver.formatFlag,
      noteCount: ver.noteCount,
      durationTicks: ver.durationTicks,
      durationMs: ver.durationMs,
      notes: rawNotes ? ver.notes.map((n) => (Array.isArray(n) ? [...n] : n)) : expandNotes(ver.notes, tickMs),
    })),
  };
}

/**
 * Java Music API 唯讀客戶端
 */
export class MusicApiClient {
  constructor(options = {}) {
    this.baseUrls = (options.baseUrls?.length ? options.baseUrls : DEFAULT_BASE_URLS).map(
      normalizeBaseUrl
    );
    this.binaryUrls = [...(options.binaryUrls?.length ? options.binaryUrls : DEFAULT_BINARY_URLS)];
    this.commitApiUrl = options.commitApiUrl ?? DEFAULT_COMMIT_API_URL;
    this.mode = options.mode ?? "auto"; // "auto" | "json" | "binary"
    this.timeoutMs = options.timeoutMs ?? 10000;
    this.retries = options.retries ?? 2;
    this.retryDelayMs = options.retryDelayMs ?? 300;
    this.cacheTtlMs = options.cacheTtlMs ?? 5 * 60 * 1000;
    this.conditionalRequests = options.conditionalRequests ?? "auto";
    this.cache = options.cache ?? new MemoryCacheStorage();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
    this.onRequest = options.onRequest ?? null;

    if (typeof this.fetchImpl !== "function") {
      throw new MusicApiError("找不到可用的 fetch 實作，請使用 Node.js 18+、現代瀏覽器或傳入 fetchImpl");
    }

    this._inFlight = new Map();
    this._binaryLibraryPromise = null;
    this._binaryLibraryData = null;
  }

  /**
   * 僅讀取：取得 API Manifest（版本、SHA-256、曲目統計）
   */
  async getManifest(options = {}) {
    if (this.mode === "binary") {
      const lib = await this._ensureBinaryLibrary(options);
      return this._buildManifestFromBinary(lib);
    }
    try {
      return await this._requestJson("api/v1/manifest.json", options);
    } catch (err) {
      if (this.mode === "json") throw err;
      const lib = await this._ensureBinaryLibrary(options);
      return this._buildManifestFromBinary(lib);
    }
  }

  /**
   * 僅讀取：取得完整曲庫索引（分類與曲目中繼資料，不含音符陣列）
   */
  async getIndex(options = {}) {
    if (this.mode === "binary") {
      const lib = await this._ensureBinaryLibrary(options);
      return this._buildIndexFromBinary(lib);
    }
    try {
      return await this._requestJson("api/v1/index.json", options);
    } catch (err) {
      if (this.mode === "json") throw err;
      const lib = await this._ensureBinaryLibrary(options);
      return this._buildIndexFromBinary(lib);
    }
  }

  /**
   * 僅讀取：取得所有分類清單與各自包含的曲目數
   */
  async getCategories(options = {}) {
    if (this.mode !== "binary") {
      try {
        const res = await this._requestJson("api/v1/categories.json", options);
        return res.categories;
      } catch (err) {
        if (this.mode === "json") throw err;
      }
    }
    const index = await this.getIndex(options);
    const counts = new Map(index.categories.map((name) => [name, []]));
    for (const song of index.songs) {
      for (const cat of song.categories) {
        if (!counts.has(cat)) counts.set(cat, []);
        counts.get(cat).push({
          id: song.id,
          index: song.index,
          title: song.title,
          path: song.path,
          versionCount: song.versions.length,
        });
      }
    }
    return index.categories.map((name, i) => ({
      index: i,
      name,
      songCount: counts.get(name)?.length ?? 0,
      songs: counts.get(name) ?? [],
    }));
  }

  /**
   * 僅讀取：取得所有歌手清單與各自包含的曲目列表
   */
  async getArtists(options = {}) {
    if (this.mode !== "binary") {
      try {
        const res = await this._requestJson("api/v1/artists.json", options);
        return res.artists;
      } catch (err) {
        if (this.mode === "json") throw err;
      }
    }
    const index = await this.getIndex(options);
    return buildArtistsFromSongs(index.songs);
  }

  /**
   * 僅讀取：條件列舉曲目（支援分類篩選、歌手篩選、關鍵字與分頁）
   */
  async listSongs({ category, artist, query, offset = 0, limit, forceRefresh = false, signal } = {}) {
    const index = await this.getIndex({ forceRefresh, signal });
    let items = index.songs;

    if (category) {
      const catLower = String(category).trim().toLowerCase();
      items = items.filter((s) =>
        s.categories.some((c) => c.toLowerCase() === catLower)
      );
    }

    if (artist) {
      const artistLower = String(artist).trim().toLowerCase();
      items = items.filter((s) => {
        const names = extractSongArtists(s);
        if (artistLower === OTHER_ARTIST_LABEL.toLowerCase() || artistLower === "other") {
          return names.length === 0;
        }
        return names.some((n) => n.toLowerCase() === artistLower);
      });
    }

    if (query && String(query).trim() !== "") {
      const q = String(query).trim().toLowerCase();
      items = items.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          s.id.toLowerCase().includes(q) ||
          s.categories.some((c) => c.toLowerCase().includes(q)) ||
          s.versions.some((v) => v.name.toLowerCase().includes(q))
      );
    }

    const start = Math.max(0, offset);
    const end = typeof limit === "number" && limit >= 0 ? start + limit : undefined;
    return items.slice(start, end);
  }

  /**
   * 僅讀取：關鍵字搜尋曲目
   */
  async searchSongs(query, options = {}) {
    return this.listSongs({ ...options, query });
  }

  /**
   * 僅讀取：依據 id、完整歌名或索引取得單首完整曲目（含所有版本與音符）
   */
  async getSong(idOrTitleOrIndex, options = {}) {
    const index = await this.getIndex(options);
    const meta = this._resolveSongMeta(index, idOrTitleOrIndex);
    if (!meta) {
      throw new MusicApiError(`找不到指定曲目: ${String(idOrTitleOrIndex)}`);
    }

    if (this._binaryLibraryData || this.mode === "binary") {
      const lib = await this._ensureBinaryLibrary(options);
      const found = lib.songs[meta.index];
      return formatSongResponse(found, options);
    }

    try {
      const rawSong = await this._requestJson(meta.path, options);
      return formatSongResponse(rawSong, options);
    } catch (err) {
      if (this.mode === "json") throw err;
      const lib = await this._ensureBinaryLibrary(options);
      const found = lib.songs.find((s) => s.title === meta.title) ?? lib.songs[meta.index];
      return formatSongResponse(found, options);
    }
  }

  /**
   * 僅讀取：直接取得指定曲目與版本的音符列表
   */
  async getSongNotes(idOrTitleOrIndex, versionName, options = {}) {
    const song = await this.getSong(idOrTitleOrIndex, options);
    let version = null;
    if (versionName == null || versionName === "") {
      version = song.versions[0] ?? null;
    } else if (typeof versionName === "number") {
      version = song.versions[versionName] ?? null;
    } else {
      const target = String(versionName).toLowerCase();
      version =
        song.versions.find((v) => v.name.toLowerCase() === target) ??
        song.versions.find((v) => v.name.toLowerCase().includes(target)) ??
        null;
    }

    if (!version) {
      throw new MusicApiError(
        `曲目「${song.title}」找不到編曲版本: ${String(versionName)}`
      );
    }

    return {
      song: {
        id: song.id,
        index: song.index,
        title: song.title,
        categories: song.categories,
        tickMs: song.tickMs,
      },
      version: {
        name: version.name,
        formatFlag: version.formatFlag,
        noteCount: version.noteCount,
        durationTicks: version.durationTicks,
        durationMs: version.durationMs,
      },
      notes: version.notes,
    };
  }

  /**
   * 請求管理：檢查遠端是否有新版曲庫，若有則自動清快取並回傳更新狀態
   */
  async checkForUpdates({ signal } = {}) {
    const cachedManifest = this.cache.get("api/v1/manifest.json");
    const previousSha = cachedManifest?.data?.sourceSha256 ?? null;

    const latestManifest = await this.getManifest({ forceRefresh: true, signal });
    const latestSha = latestManifest?.sourceSha256 ?? null;
    const updated = previousSha !== null && latestSha !== null && previousSha !== latestSha;

    if (updated) {
      this.clearCache();
      this.cache.set("api/v1/manifest.json", {
        data: latestManifest,
        etag: cachedManifest?.etag ?? null,
        fetchedAt: Date.now(),
      });
    }

    return {
      updated,
      previousSha,
      latestSha,
      manifest: latestManifest,
    };
  }

  /**
   * 請求管理：清除本地與記憶體快取
   */
  clearCache() {
    this.cache.clear();
    this._binaryLibraryData = null;
    this._binaryLibraryPromise = null;
  }

  _resolveSongMeta(index, idOrTitleOrIndex) {
    if (typeof idOrTitleOrIndex === "number") {
      return index.songs.find((s) => s.index === idOrTitleOrIndex) ?? index.songs[idOrTitleOrIndex] ?? null;
    }
    const key = String(idOrTitleOrIndex).trim();
    if (!key) return null;
    const lower = key.toLowerCase();
    return (
      index.songs.find((s) => s.id === key) ??
      index.songs.find((s) => s.title === key) ??
      index.songs.find((s) => s.title.toLowerCase() === lower) ??
      null
    );
  }

  _buildManifestFromBinary(lib) {
    let versions = 0;
    let notes = 0;
    for (const s of lib.songs) {
      versions += s.versions.length;
      for (const v of s.versions) notes += v.noteCount;
    }
    const namedArtists = buildArtistsFromSongs(lib.songs).filter((a) => !a.isOther).length;
    return {
      apiVersion: lib.apiVersion,
      sourceFile: "songs_java.bin.gz",
      sourceSha256: null,
      tickMs: TICK_MS,
      tps: 20,
      counts: {
        categories: lib.categories.length,
        songs: lib.songs.length,
        versions,
        notes,
        artists: namedArtists,
      },
      fallbackMode: "binary",
    };
  }

  _buildIndexFromBinary(lib) {
    return {
      apiVersion: lib.apiVersion,
      tickMs: lib.tickMs,
      noteSchema: lib.noteSchema,
      categories: lib.categories,
      songs: lib.songs.map((s) => ({
        id: s.id,
        index: s.index,
        title: s.title,
        categories: s.categories,
        path: s.path,
        versions: s.versions.map((v) => ({
          name: v.name,
          formatFlag: v.formatFlag,
          noteCount: v.noteCount,
          durationTicks: v.durationTicks,
          durationMs: v.durationMs,
        })),
      })),
    };
  }

  async _ensureBinaryLibrary({ forceRefresh = false, signal } = {}) {
    if (this._binaryLibraryData && !forceRefresh) {
      return this._binaryLibraryData;
    }
    if (this._binaryLibraryPromise && !forceRefresh) {
      return this._binaryLibraryPromise;
    }
    this._binaryLibraryPromise = (async () => {
      const { buffer } = await this._fetchWithFallback(this.binaryUrls, {
        cacheKey: "songs_java.bin.gz",
        responseType: "arrayBuffer",
        forceRefresh,
        signal,
      });
      const raw = await gunzipBytes(buffer);
      const parsed = parseBinaryLibrary(raw);
      this._binaryLibraryData = parsed;
      return parsed;
    })();

    try {
      return await this._binaryLibraryPromise;
    } finally {
      this._binaryLibraryPromise = null;
    }
  }

  async _requestJson(relativePath, { forceRefresh = false, signal } = {}) {
    const cacheKey = relativePath;
    const cached = this.cache.get(cacheKey);
    const now = Date.now();

    if (
      !forceRefresh &&
      cached &&
      this.cacheTtlMs > 0 &&
      now - cached.fetchedAt < this.cacheTtlMs
    ) {
      return cached.data;
    }

    // 併發去重：同一時間對相同路徑的多個請求共用同一個 Promise
    if (!forceRefresh && this._inFlight.has(cacheKey)) {
      return this._inFlight.get(cacheKey);
    }

    const urls = this.baseUrls.map((base) => joinUrl(base, relativePath));
    const task = (async () => {
      try {
        const result = await this._fetchWithFallback(urls, {
          cacheKey,
          responseType: "json",
          cachedEntry: cached,
          forceRefresh,
          signal,
        });
        return result.data;
      } catch (err) {
        if (!forceRefresh && cached?.data !== undefined && err?.name !== "AbortError") {
          return cached.data;
        }
        throw err;
      }
    })();

    if (!forceRefresh) {
      this._inFlight.set(cacheKey, task);
    }

    try {
      return await task;
    } finally {
      this._inFlight.delete(cacheKey);
    }
  }

  async _fetchWithFallback(urls, { cacheKey, responseType, cachedEntry, forceRefresh, signal }) {
    const attempts = [];

    for (const url of urls) {
      for (let attempt = 0; attempt <= this.retries; attempt += 1) {
        if (signal?.aborted) {
          throw signal.reason ?? new DOMException("Aborted", "AbortError");
        }

        const headers = {};
        if (
          !forceRefresh &&
          cachedEntry?.etag &&
          responseType === "json" &&
          canSendIfNoneMatch(url, this.conditionalRequests)
        ) {
          headers["If-None-Match"] = cachedEntry.etag;
        }

        try {
          this.onRequest?.({ url, attempt, cacheKey });
          const res = await this._fetchWithTimeout(url, { headers }, signal);

          if (res.status === 304 && cachedEntry) {
            const refreshed = {
              data: cachedEntry.data,
              etag: res.headers.get("etag") ?? cachedEntry.etag,
              fetchedAt: Date.now(),
            };
            this.cache.set(cacheKey, refreshed);
            return { data: refreshed.data, etag: refreshed.etag, fromCache: true };
          }

          if (!res.ok) {
            attempts.push({ url, attempt, status: res.status });
            const retryable = res.status === 429 || res.status >= 500;
            if (retryable && attempt < this.retries) {
              await delay(this.retryDelayMs * 2 ** attempt, signal);
              continue;
            }
            break; // 非可重試錯誤（如 404/403），立即切換下一個備援 CDN
          }

          const etag = res.headers.get("etag") ?? null;
          if (responseType === "json") {
            const data = await res.json();
            this.cache.set(cacheKey, { data, etag, fetchedAt: Date.now() });
            return { data, etag, fromCache: false };
          }

          const buffer = await res.arrayBuffer();
          return { buffer, etag, fromCache: false };
        } catch (err) {
          if (err?.name === "AbortError" && signal?.aborted) {
            throw err;
          }
          attempts.push({ url, attempt, error: err?.message ?? String(err) });
          if (attempt < this.retries) {
            await delay(this.retryDelayMs * 2 ** attempt, signal);
            continue;
          }
        }
      }
    }

    const last = attempts[attempts.length - 1] ?? {};
    throw new MusicApiError(
      `無法取得資源 ${cacheKey}（已嘗試 ${attempts.length} 次）`,
      {
        status: last.status ?? null,
        url: last.url ?? urls[0],
        attempts,
      }
    );
  }

  async _fetchWithTimeout(url, init, externalSignal) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new MusicApiError(`請求逾時 (${this.timeoutMs}ms): ${url}`)),
      this.timeoutMs
    );

    const onExternalAbort = () => {
      controller.abort(externalSignal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      return await this.fetchImpl(url, {
        ...init,
        method: "GET",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }
}

export function createMusicClient(options = {}) {
  return new MusicApiClient(options);
}
