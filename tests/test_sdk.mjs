import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  createMusicClient,
  MemoryCacheStorage,
  MusicApiError,
} from "../sdk/music-api.js";
import {
  MusicPlayer,
  PianoSynthesizer,
  detectMediaChannelMode,
} from "../sdk/piano-player.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DIST_DIR = path.join(REPO_ROOT, "dist");
const BIN_PATH = path.join(REPO_ROOT, "songs_java.bin.gz");

// 確保測試前已建置 dist/
execFileSync(
  "python3",
  ["scripts/build_api.py", "--input", "songs_java.bin.gz", "--out", "dist", "--with-site"],
  { cwd: REPO_ROOT, stdio: "inherit" }
);

function createDistFetchMock({ failBaseUrl = null, etagMap = new Map(), requestLog = [] } = {}) {
  return async (url, init = {}) => {
    requestLog.push({ url, headers: init.headers ?? {} });

    if (failBaseUrl && url.startsWith(failBaseUrl)) {
      return new Response("Service Unavailable", { status: 503 });
    }

    if (url.endsWith("songs_java.bin.gz")) {
      const buf = fs.readFileSync(BIN_PATH);
      return new Response(buf, {
        status: 200,
        headers: { "content-type": "application/gzip", etag: '"bin-etag"' },
      });
    }

    const rel = url
      .replace(/^https:\/\/cdn1\.example\.test\//, "")
      .replace(/^https:\/\/cdn2\.example\.test\//, "");
    const filePath = path.join(DIST_DIR, rel);

    if (!fs.existsSync(filePath)) {
      return new Response("Not Found", { status: 404 });
    }

    const etag = etagMap.get(rel) ?? `"etag-${rel}"`;
    const ifNoneMatch = init.headers?.["If-None-Match"];
    if (ifNoneMatch && ifNoneMatch === etag) {
      return new Response(null, { status: 304, headers: { etag } });
    }

    const text = fs.readFileSync(filePath, "utf8");
    return new Response(text, {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", etag },
    });
  };
}

test("build_api.py 產出完整靜態 JSON API 結構", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIST_DIR, "api/v1/manifest.json"), "utf8"));
  const index = JSON.parse(fs.readFileSync(path.join(DIST_DIR, "api/v1/index.json"), "utf8"));
  const cats = JSON.parse(fs.readFileSync(path.join(DIST_DIR, "api/v1/categories.json"), "utf8"));
  const artists = JSON.parse(fs.readFileSync(path.join(DIST_DIR, "api/v1/artists.json"), "utf8"));

  assert.ok(manifest.counts.categories > 0);
  assert.ok(manifest.counts.songs > 0);
  assert.ok(manifest.counts.versions >= manifest.counts.songs);
  assert.ok(manifest.counts.notes > 0);
  assert.ok(manifest.counts.artists > 0);
  assert.equal(manifest.endpoints.artists, "api/v1/artists.json");
  assert.equal(index.categories.length, manifest.counts.categories);
  assert.equal(index.songs.length, manifest.counts.songs);
  assert.equal(cats.categories.length, manifest.counts.categories);
  assert.equal(artists.artistCount, manifest.counts.artists);
  assert.equal(
    artists.artists.filter((a) => !a.isOther).length,
    manifest.counts.artists
  );
  assert.ok(artists.artists.every((a) => a.songCount === a.songs.length && a.songCount > 0));
  assert.ok(fs.existsSync(path.join(DIST_DIR, "sdk/music-api.js")));
  assert.ok(fs.existsSync(path.join(DIST_DIR, "index.html")));
});

test("MusicApiClient 支援僅讀取、分類篩選、歌手篩選、搜尋與單曲音符查詢", async () => {
  const client = createMusicClient({
    baseUrls: ["https://cdn1.example.test"],
    mode: "json",
    fetchImpl: createDistFetchMock(),
  });

  const manifest = await client.getManifest();
  const index = await client.getIndex();
  assert.equal(manifest.counts.songs, index.songs.length);

  const categories = await client.getCategories();
  assert.equal(categories.length, manifest.counts.categories);

  const artists = await client.getArtists();
  assert.equal(artists.filter((a) => !a.isOther).length, manifest.counts.artists);
  const topArtist = artists.find((a) => !a.isOther);
  assert.ok(topArtist && topArtist.songCount > 0);
  const artistSongs = await client.listSongs({ artist: topArtist.name });
  assert.equal(artistSongs.length, topArtist.songCount);

  const nonEmptyCat = categories.find((c) => c.songCount > 0);
  assert.ok(nonEmptyCat);
  const catSongs = await client.listSongs({ category: nonEmptyCat.name });
  assert.equal(catSongs.length, nonEmptyCat.songCount);
  assert.ok(catSongs.every((s) => s.categories.includes(nonEmptyCat.name)));

  const firstMeta = index.songs[0];
  const searched = await client.searchSongs(firstMeta.title, { limit: 3 });
  assert.ok(searched.length >= 1 && searched.length <= 3);

  const songByTitle = await client.getSong(firstMeta.title.toLowerCase());
  const songById = await client.getSong(firstMeta.id);
  assert.equal(songByTitle.title, firstMeta.title);
  assert.equal(songById.id, firstMeta.id);
  assert.equal(songByTitle.versions.length, firstMeta.versions.length);
  if (songByTitle.versions[0].notes.length > 0) {
    assert.equal(
      songByTitle.versions[0].notes[0].startTimeMs,
      songByTitle.versions[0].notes[0].tick * 50
    );
  }

  const rawSong = await client.getSong(0, { rawNotes: true });
  assert.ok(Array.isArray(rawSong.versions[0].notes[0]));
  assert.equal(rawSong.versions[0].notes[0].length, 4);

  const targetVer = firstMeta.versions[firstMeta.versions.length - 1];
  const verNotes = await client.getSongNotes(firstMeta.title, targetVer.name);
  assert.equal(verNotes.version.name, targetVer.name);
  assert.equal(verNotes.notes.length, targetVer.noteCount);
});

test("請求管理：ETag 304 條件快取與 checkForUpdates", async () => {
  const requestLog = [];
  const etagMap = new Map([["api/v1/manifest.json", '"v1"']]);
  const client = createMusicClient({
    baseUrls: ["https://cdn1.example.test"],
    mode: "json",
    cacheTtlMs: 0, // 每次都進行 ETag 驗證
    fetchImpl: createDistFetchMock({ etagMap, requestLog }),
  });

  const m1 = await client.getManifest();
  const m2 = await client.getManifest();
  assert.equal(m1.sourceSha256, m2.sourceSha256);
  assert.equal(requestLog[1].headers["If-None-Match"], '"v1"');

  const noUpdate = await client.checkForUpdates();
  assert.equal(noUpdate.updated, false);

  // 模擬遠端檔案已更新（不同 sourceSha256）
  const baseFetch = createDistFetchMock({ etagMap, requestLog });
  client.fetchImpl = async (url, init) => {
    if (url.endsWith("manifest.json")) {
      const real = JSON.parse(fs.readFileSync(path.join(DIST_DIR, "api/v1/manifest.json"), "utf8"));
      real.sourceSha256 = "new-sha256-value";
      return new Response(JSON.stringify(real), {
        status: 200,
        headers: { etag: '"v2"' },
      });
    }
    return baseFetch(url, init);
  };

  const hasUpdate = await client.checkForUpdates();
  assert.equal(hasUpdate.updated, true);
  assert.equal(hasUpdate.latestSha, "new-sha256-value");
});

test("請求管理：CDN 備援切換、指數退避重試與併發去重", async () => {
  const requestLog = [];
  const hookEvents = [];
  let transientCalls = 0;

  const baseFetch = createDistFetchMock({
    failBaseUrl: "https://cdn1.example.test",
    requestLog,
  });

  const client = createMusicClient({
    baseUrls: ["https://cdn1.example.test", "https://cdn2.example.test"],
    mode: "json",
    retries: 1,
    retryDelayMs: 10,
    onRequest: (ev) => hookEvents.push(ev),
    fetchImpl: async (url, init) => {
      if (url.startsWith("https://cdn2.example.test") && transientCalls === 0) {
        transientCalls += 1;
        requestLog.push({ url, headers: init?.headers ?? {}, simulated429: true });
        return new Response("Rate limited", { status: 429 });
      }
      return baseFetch(url, init);
    },
  });

  const expectedSongs = JSON.parse(
    fs.readFileSync(path.join(DIST_DIR, "api/v1/manifest.json"), "utf8")
  ).counts.songs;
  // 同時發送 5 次 getIndex，應合併為 1 組邏輯請求
  const results = await Promise.all(Array.from({ length: 5 }, () => client.getIndex()));
  assert.equal(results[0].songs.length, expectedSongs);
  assert.equal(results[4].songs.length, expectedSongs);

  // cdn1 失敗 2 次（1 initial + 1 retry）後切到 cdn2，cdn2 429 1 次後重試成功
  const cdn2Hits = requestLog.filter((r) => r.url.startsWith("https://cdn2.example.test"));
  assert.equal(cdn2Hits.length, 2);
  assert.equal(hookEvents.length, 4);
});

test("請求管理：Binary fallback 與 JSON API 資料 100% 一致", async () => {
  const cache = new MemoryCacheStorage();
  const jsonClient = createMusicClient({
    baseUrls: ["https://cdn1.example.test"],
    mode: "json",
    fetchImpl: createDistFetchMock(),
  });

  // 故意讓 JSON endpoint 全部 503，驗證 auto 模式自動降級解析 songs_java.bin.gz
  const fallbackClient = createMusicClient({
    baseUrls: ["https://cdn1.example.test"],
    binaryUrls: ["https://bin.example.test/songs_java.bin.gz"],
    mode: "auto",
    retries: 0,
    cache,
    fetchImpl: createDistFetchMock({ failBaseUrl: "https://cdn1.example.test" }),
  });

  const jIndex = await jsonClient.getIndex();
  const bIndex = await fallbackClient.getIndex();
  assert.deepEqual(bIndex.categories, jIndex.categories);
  assert.equal(bIndex.songs.length, jIndex.songs.length);

  const sampleTitle = jIndex.songs[Math.floor(jIndex.songs.length / 2)].title;
  const jSong = await jsonClient.getSong(sampleTitle);
  const bSong = await fallbackClient.getSong(sampleTitle);
  assert.equal(bSong.title, jSong.title);
  assert.deepEqual(bSong.versions, jSong.versions);

  const jArtists = await jsonClient.getArtists();
  const bArtists = await fallbackClient.getArtists();
  assert.deepEqual(
    bArtists.map((a) => [a.name, a.songCount, a.isOther]),
    jArtists.map((a) => [a.name, a.songCount, a.isOther])
  );
});

test("請求管理：AbortSignal 可中斷請求", async () => {
  const ac = new AbortController();
  ac.abort(new Error("User cancelled"));

  const client = createMusicClient({
    baseUrls: ["https://cdn1.example.test"],
    mode: "json",
    fetchImpl: createDistFetchMock(),
  });

  await assert.rejects(() => client.getIndex({ signal: ac.signal }), /User cancelled/);
});

test("錯誤處理：找不到曲目或全部端點失效拋出 MusicApiError", async () => {
  const client = createMusicClient({
    baseUrls: ["https://cdn1.example.test"],
    mode: "json",
    retries: 0,
    fetchImpl: createDistFetchMock(),
  });

  await assert.rejects(() => client.getSong("不存在的歌名XYZ"), MusicApiError);

  const failingClient = createMusicClient({
    baseUrls: ["https://cdn1.example.test"],
    mode: "json",
    retries: 0,
    fetchImpl: createDistFetchMock({ failBaseUrl: "https://cdn1.example.test" }),
  });

  await assert.rejects(() => failingClient.getIndex(), MusicApiError);
});

test("播放演示建置：dist/index.html、PWA manifest、Service Worker 與離線快取完整", () => {
  assert.ok(fs.existsSync(path.join(DIST_DIR, "sdk/piano-player.js")));
  for (const modFile of [
    "sdk/player/constants.js",
    "sdk/player/dsp.js",
    "sdk/player/pcm-worker.js",
    "sdk/player/synthesizer.js",
    "sdk/player/music-player.js",
  ]) {
    assert.ok(fs.existsSync(path.join(DIST_DIR, modFile)), `Missing module: ${modFile}`);
  }
  const swPath = path.join(DIST_DIR, "sw.js");
  assert.ok(fs.existsSync(swPath));
  const swText = fs.readFileSync(swPath, "utf8");
  for (const modFile of [
    "./sdk/player/constants.js",
    "./sdk/player/dsp.js",
    "./sdk/player/pcm-worker.js",
    "./sdk/player/synthesizer.js",
    "./sdk/player/music-player.js",
  ]) {
    assert.ok(swText.includes(modFile), `Missing SW precache entry: ${modFile}`);
  }
  assert.ok(swText.includes("DATA_CACHE"));
  assert.ok(swText.includes("songs_java.bin.gz"));

  const manifestPath = path.join(DIST_DIR, "manifest.webmanifest");
  assert.ok(fs.existsSync(manifestPath));
  const pwaManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(pwaManifest.display, "standalone");
  assert.ok(Array.isArray(pwaManifest.icons) && pwaManifest.icons.length >= 3);
  for (const icon of pwaManifest.icons) {
    assert.ok(fs.existsSync(path.join(DIST_DIR, icon.src)), `Missing icon: ${icon.src}`);
  }
  assert.ok(fs.existsSync(path.join(DIST_DIR, "icons/icon-180.png")));

  const html = fs.readFileSync(path.join(DIST_DIR, "index.html"), "utf8");
  const cssPath = path.join(DIST_DIR, "styles.css");
  const appJsPath = path.join(DIST_DIR, "app.js");
  assert.ok(fs.existsSync(cssPath));
  assert.ok(fs.existsSync(appJsPath));
  const css = fs.readFileSync(cssPath, "utf8");
  const appJs = fs.readFileSync(appJsPath, "utf8");
  const siteBundle = `${html}\n${css}\n${appJs}`;

  assert.ok(html.includes("./styles.css"));
  assert.ok(html.includes("./app.js"));
  assert.ok(swText.includes("./styles.css"));
  assert.ok(swText.includes("./app.js"));
  assert.match(swText, /const APP_CACHE = "java-music-app-[0-9a-f]{12}";/);
  assert.match(swText, /if \(url\.pathname\.includes\("\/icons\/"\)\)\s*\{\s*event\.respondWith\(cacheFirst\(request, APP_CACHE\)\);/);

  assert.ok(appJs.includes("./sdk/music-api.js"));
  assert.ok(appJs.includes("./sdk/piano-player.js"));
  assert.ok(html.includes("./manifest.webmanifest"));
  assert.ok(html.includes("apple-touch-icon"));
  assert.ok(appJs.includes("./sw.js"));
  assert.ok(fs.existsSync(path.join(DIST_DIR, "keepalive.mp3")));
  assert.ok(swText.includes("./keepalive.mp3"));
  assert.ok(appJs.includes("./keepalive.mp3"));
  assert.ok(html.includes("btnInstall"));
  assert.ok(html.includes("btnCache"));
  assert.ok(html.includes("cacheDialog"));
  assert.ok(html.includes("offlineBadge"));
  assert.ok(css.includes("scrollbar-width: none"));
  assert.ok(css.includes("::-webkit-scrollbar"));
  assert.ok(html.includes("tabModeArtist"));
  assert.ok(html.includes("artistGrid"));
  assert.ok(html.includes("artistBar"));
  assert.ok(appJs.includes("./api/v1/artists.json"));
  assert.ok(appJs.includes("randomVersion"));
  assert.ok(appJs.includes("laneX"));
  assert.ok(html.includes("themeMenu"));
  assert.ok(siteBundle.includes("java_music_demo:theme"));
  for (const themeKey of ["obsidian", "ivory", "nordic", "sakura", "emerald"]) {
    assert.ok(html.includes(`data-theme-choice="${themeKey}"`), `Missing theme option: ${themeKey}`);
  }
  assert.ok(!html.includes("../sdk/"));
  assert.ok(!appJs.includes("../sdk/"));
});

test("請求管理：離線斷網時自動回退過期快取（stale-if-error）", async () => {
  const client = createMusicClient({
    baseUrls: ["https://cdn1.example.test"],
    mode: "json",
    cacheTtlMs: 0,
    retries: 0,
    fetchImpl: createDistFetchMock(),
  });

  const onlineIndex = await client.getIndex();
  assert.ok(onlineIndex.songs.length > 0);

  // 模擬手機進入飛航模式／完全斷網
  client.fetchImpl = async () => {
    throw new TypeError("Failed to fetch");
  };

  const offlineIndex = await client.getIndex();
  assert.equal(offlineIndex.songs.length, onlineIndex.songs.length);
});

test("MusicPlayer 支援載入、前瞻排程播歌、調速、移調、跳轉與暫停/停止", async () => {
  const triggered = [];
  let ctxTime = 1.0;
  let stopAllCount = 0;

  const mockSynth = {
    get audioContext() {
      return { currentTime: ctxTime };
    },
    async resume() {
      return this.audioContext;
    },
    triggerNote(note) {
      triggered.push(note);
      return { releaseAt() {} };
    },
    stopAll() {
      stopAllCount += 1;
    },
    setVolume() {},
    setReverb() {},
  };

  const player = new MusicPlayer({
    synthesizer: mockSynth,
    lookaheadSec: 0.5,
    scheduleIntervalMs: 10,
  });

  const state = player.load({
    id: "test-song",
    title: "Test Piano",
    categories: ["Test"],
    tickMs: 50,
    versions: [
      {
        name: "原版",
        notes: [
          [0, 60, 90, 4],  // 0ms, C4, dur 200ms
          [4, 64, 80, 4],  // 200ms, E4
          [20, 67, 100, 8], // 1000ms, G4
        ],
      },
    ],
  });

  assert.equal(state.status, "ready");
  assert.equal(state.version.noteCount, 3);
  assert.equal(state.durationMs, 1400);

  try {
    player.setTranspose(2);
    player.setTempo(1.0);
    await player.play();

    // 前瞻 0.5s 應觸發 0ms 與 200ms 兩顆音符，並加上 +2 半音移調
    assert.equal(triggered.length, 2);
    assert.equal(triggered[0].pitch, 62);
    assert.equal(triggered[1].pitch, 66);

    // 模擬跳轉到 950ms 並再往前推進時鐘
    ctxTime = 1.2;
    await player.seek(950);
    assert.equal(triggered.length, 3);
    assert.equal(triggered[2].pitch, 69);

    player.pause();
    assert.equal(player.getState().status, "paused");

    player.stop();
    assert.equal(player.getState().status, "ready");
    assert.equal(player.getCurrentTimeMs(), 0);
    assert.ok(stopAllCount >= 2);
  } finally {
    player.stop();
  }
});

test("MusicPlayer 系統媒體通道生命週期、焦點中斷自動暫停與 Media Session 整合", async () => {
  const events = [];
  const handlers = new Map();
  let positionState = null;

  const mockMediaSession = {
    metadata: null,
    playbackState: "none",
    setActionHandler(action, fn) {
      handlers.set(action, fn);
    },
    setPositionState(state) {
      positionState = state;
    },
  };

  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "node-test", mediaSession: mockMediaSession },
    configurable: true,
    writable: true,
  });

  class MockChannelSynth extends EventTarget {
    constructor() {
      super();
      this.ctx = { currentTime: 2.0 };
    }
    get audioContext() {
      return this.ctx;
    }
    async resume() {
      return this.ctx;
    }
    acquireMediaChannel() {
      events.push("acquire");
      return true;
    }
    releaseMediaChannel(opts) {
      events.push(`release:${opts?.resetSession ? "reset" : "keep"}`);
    }
    triggerNote() {
      return { releaseAt() {} };
    }
    stopAll() {}
    setVolume() {}
    setReverb() {}
  }

  const mockSynth = new MockChannelSynth();
  let nextCalled = 0;
  let prevCalled = 0;

  const player = new MusicPlayer({
    synthesizer: mockSynth,
    lookaheadSec: 0.2,
    scheduleIntervalMs: 20,
    artwork: [{ src: "./icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    onNextTrack: () => { nextCalled += 1; },
    onPreviousTrack: () => { prevCalled += 1; },
  });

  const sampleSong = {
    id: "song-ms",
    title: "測試曲目",
    categories: ["現代流行"],
    tickMs: 50,
    versions: [
      {
        name: "原版",
        notes: [
          [0, 60, 80, 10],
          [100, 64, 80, 10],
        ],
      },
    ],
  };

  try {
    player.load(sampleSong);
    assert.equal(mockMediaSession.metadata.title, "測試曲目");
    assert.equal(mockMediaSession.metadata.artist, "現代流行 · 原版");
    assert.ok(mockMediaSession.metadata.artwork[0].src.endsWith("/icons/icon-192.png"));

    await player.play();
    assert.ok(events.includes("acquire"));
    assert.equal(mockMediaSession.playbackState, "playing");
    assert.ok(positionState && positionState.duration > 0);

    // 模擬切換下一首歌（keepMediaChannel: true 不應重置通道）
    const beforeCount = events.filter((e) => e.startsWith("release:")).length;
    player.load(sampleSong, 0, { keepMediaChannel: true });
    const afterCount = events.filter((e) => e.startsWith("release:")).length;
    assert.equal(afterCount, beforeCount);

    await player.play();
    // 模擬來電／其他音樂 App 搶占系統焦點觸發 channelinterrupted
    mockSynth.dispatchEvent(new CustomEvent("channelinterrupted"));
    assert.equal(player.getState().status, "paused");
    assert.equal(mockMediaSession.playbackState, "paused");

    // 模擬鎖屏 Media Session 操作
    await handlers.get("play")?.();
    assert.equal(player.getState().status, "playing");
    handlers.get("pause")?.();
    assert.equal(player.getState().status, "paused");
    handlers.get("nexttrack")?.();
    handlers.get("previoustrack")?.();
    assert.equal(nextCalled, 1);
    assert.equal(prevCalled, 1);

    await handlers.get("seekto")?.({ seekTime: 1.5 });
    assert.equal(player.getCurrentTimeMs(), 1500);

    player.stop();
    assert.ok(events.includes("release:reset"));
    assert.equal(mockMediaSession.playbackState, "none");
  } finally {
    player.stop();
    if (origNavDesc) {
      Object.defineProperty(globalThis, "navigator", origNavDesc);
    } else {
      delete globalThis.navigator;
    }
  }
});

test("MusicPlayer 背景鎖屏防中斷：channelheartbeat 驅動排程與 suspended 自動喚醒", async () => {
  const triggered = [];
  let resumeCalls = 0;

  class MockBgSynth extends EventTarget {
    constructor() {
      super();
      this.ctx = { currentTime: 1.0, state: "running" };
    }
    get audioContext() {
      return this.ctx;
    }
    async resume() {
      resumeCalls += 1;
      this.ctx.state = "running";
      return this.ctx;
    }
    acquireMediaChannel() {
      return true;
    }
    releaseMediaChannel() {}
    triggerNote(n) {
      triggered.push(n);
      return { releaseAt() {} };
    }
    stopAll() {}
    setVolume() {}
    setReverb() {}
  }

  const synth = new MockBgSynth();
  const player = new MusicPlayer({
    synthesizer: synth,
    lookaheadSec: 0.2,
    backgroundLookaheadSec: 4.0,
    scheduleIntervalMs: 60_000, // 模擬背景 JS 計時器被手機系統嚴重節流
  });

  player.load({
    id: "bg-song",
    title: "Background Test",
    categories: ["Test"],
    tickMs: 50,
    versions: [
      {
        name: "原版",
        notes: [
          [0, 60, 80, 4],   // 0ms
          [40, 64, 80, 4],  // 2000ms
        ],
      },
    ],
  });

  try {
    await player.play();
    assert.equal(triggered.length, 1);

    // 模擬手機關螢幕後 AudioContext 暫時 suspended 且時間推進至 1.95s
    synth.ctx.state = "suspended";
    synth.ctx.currentTime = 2.95;

    // 由原生 <audio> timeupdate 觸發 channelheartbeat（即使 setInterval 被凍結）
    synth.dispatchEvent(new CustomEvent("channelheartbeat"));
    assert.equal(triggered.length, 2);
    assert.equal(triggered[1].pitch, 64);
    assert.ok(resumeCalls >= 2);
    assert.equal(synth.ctx.state, "running");
  } finally {
    player.stop();
  }
});

test("行動端相容性：iOS AudioSession 先於 AudioContext 建立、interrupted 恢復與 Android media-element 媒體通道", async () => {
  const timeline = [];
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const origDocDesc = Object.getOwnPropertyDescriptor(globalThis, "document");
  const origAudioCtxDesc = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");

  const mockAudioSession = {
    _type: "auto",
    get type() {
      return this._type;
    },
    set type(val) {
      this._type = val;
      timeline.push(`audioSession:${val}`);
    },
  };

  let createdAudioEl = null;
  let silentPrimeStarted = 0;

  class MockAudioNode {
    constructor() {
      this.gain = { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {} };
      this.frequency = { value: 440, setValueAtTime() {}, exponentialRampToValueAtTime() {} };
      this.Q = { value: 1, setValueAtTime() {} };
      this.threshold = { value: 0 };
      this.knee = { value: 0 };
      this.ratio = { value: 1 };
      this.attack = { value: 0 };
      this.release = { value: 0 };
      this.playbackRate = { setValueAtTime() {} };
    }
    connect() { return this; }
    disconnect() {}
    start() { silentPrimeStarted += 1; }
    stop() {}
  }

  class MockAudioContext extends EventTarget {
    constructor() {
      super();
      timeline.push("new:AudioContext");
      this.state = "suspended";
      this.sampleRate = 48000;
      this.currentTime = 0;
      this.destination = new MockAudioNode();
    }
    createBiquadFilter() { return new MockAudioNode(); }
    createDynamicsCompressor() { return new MockAudioNode(); }
    createGain() { return new MockAudioNode(); }
    createConvolver() { return new MockAudioNode(); }
    createPeriodicWave() { return {}; }
    createBuffer(ch, len, sr) {
      return {
        numberOfChannels: ch,
        length: len,
        sampleRate: sr,
        duration: len / sr,
        getChannelData() { return new Float32Array(len); },
      };
    }
    createBufferSource() { return new MockAudioNode(); }
    async resume() {
      timeline.push(`ctx.resume:${this.state}`);
      this.state = "running";
    }
  }

  class MockAudioElement extends EventTarget {
    constructor() {
      super();
      this.attrs = new Map();
      this.style = {};
      this.paused = true;
      this.loop = false;
      this.muted = false;
      this.volume = 1;
      this.parentNode = null;
      this.playCalls = 0;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    async play() {
      this.playCalls += 1;
      this.paused = false;
      timeline.push(`audio.play:${this.getAttribute("src")}`);
      this.dispatchEvent(new Event("playing"));
    }
    pause() {
      this.paused = true;
      this.dispatchEvent(new Event("pause"));
    }
  }

  const mockBody = {
    children: [],
    appendChild(node) {
      node.parentNode = this;
      this.children.push(node);
    },
  };

  Object.defineProperty(globalThis, "navigator", {
    value: {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
      platform: "iPhone",
      maxTouchPoints: 5,
      audioSession: mockAudioSession,
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: {
      body: mockBody,
      hidden: false,
      createElement(tag) {
        if (tag === "audio") {
          createdAudioEl = new MockAudioElement();
          return createdAudioEl;
        }
        return {};
      },
      addEventListener() {},
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "AudioContext", {
    value: MockAudioContext,
    configurable: true,
    writable: true,
  });

  try {
    // 無論 Android 或 iOS，瀏覽器環境皆統一使用 media-element 模式以確保系統媒體通道生效
    assert.equal(detectMediaChannelMode(), "media-element");

    const synth = new PianoSynthesizer({
      autoPreload: false,
      mediaChannelAudioUrl: "./keepalive.mp3",
    });

    // 建構時即先設定 audioSession = playback，尚未建立 AudioContext
    assert.equal(mockAudioSession.type, "playback");
    assert.equal(timeline[0], "audioSession:playback");

    // 模擬使用者點擊觸發 unlockAudio + acquireMediaChannel
    const ctx = synth.unlockAudio();
    assert.ok(timeline.indexOf("audioSession:playback") < timeline.indexOf("new:AudioContext"));
    assert.ok(silentPrimeStarted >= 1);

    const acquired = synth.acquireMediaChannel();
    assert.equal(acquired, true);
    assert.ok(createdAudioEl);
    assert.equal(createdAudioEl.getAttribute("src"), "./keepalive.mp3");
    assert.equal(createdAudioEl.loop, true);
    assert.equal(createdAudioEl.muted, false);
    assert.notEqual(createdAudioEl.style.display, "none");
    assert.equal(createdAudioEl.parentNode, mockBody);

    // 驗證 iOS 專屬 interrupted 狀態能被 resume() 正確喚醒
    ctx.state = "interrupted";
    await synth.resume();
    assert.equal(ctx.state, "running");

    // 停止後 iOS 仍維持 playback session（避免手動點琴鍵或重播被靜音開關靜音）
    synth.releaseMediaChannel({ resetSession: true });
    assert.equal(mockAudioSession.type, "playback");
  } finally {
    if (origNavDesc) Object.defineProperty(globalThis, "navigator", origNavDesc);
    else delete globalThis.navigator;
    if (origDocDesc) Object.defineProperty(globalThis, "document", origDocDesc);
    else delete globalThis.document;
    if (origAudioCtxDesc) Object.defineProperty(globalThis, "AudioContext", origAudioCtxDesc);
    else delete globalThis.AudioContext;
  }
});

test("生命週期清理：PianoSynthesizer.destroy() 與 MusicPlayer.destroy() 可重複呼叫並移除監聽器", () => {
  const removed = [];
  const mockCtx = {
    state: "running",
    currentTime: 0,
    sampleRate: 44100,
    closed: false,
    addEventListener() {},
    removeEventListener(type, fn) {
      removed.push(`ctx:${type}:${typeof fn}`);
    },
    close() {
      this.closed = true;
      this.state = "closed";
      return Promise.resolve();
    },
    createBiquadFilter() {
      return { type: "", frequency: { value: 0 }, Q: { value: 0 }, gain: { value: 0, setTargetAtTime() {} }, connect() {} };
    },
    createDynamicsCompressor() {
      return { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {} };
    },
    createGain() {
      return { gain: { value: 0 }, connect() {}, disconnect() {} };
    },
    createConvolver() {
      return { buffer: null, connect() {} };
    },
    createBuffer(ch, len) {
      const data = new Float32Array(len);
      return { numberOfChannels: ch, length: len, getChannelData: () => data };
    },
    createPeriodicWave() {
      return {};
    },
  };

  // 傳入外部 AudioContext：destroy() 應移除監聽器，但不應關閉呼叫端擁有的 ctx
  const externalSynth = new PianoSynthesizer({ audioContext: mockCtx, autoPreload: false });
  externalSynth.audioContext;
  const externalPlayer = new MusicPlayer({ synthesizer: externalSynth, mediaSession: false });
  externalPlayer.destroy();
  externalPlayer.destroy();
  externalSynth.destroy();
  externalSynth.destroy();
  assert.equal(mockCtx.closed, false);
  assert.ok(removed.some((entry) => entry.startsWith("ctx:statechange:")));

  // 自建 synth 的 MusicPlayer：destroy() 應移除 synth 監聽器並呼叫 synth.destroy()
  const synthRemoved = [];
  const origDocDesc = Object.getOwnPropertyDescriptor(globalThis, "document");
  const docRemoved = [];
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      hidden: false,
      addEventListener() {},
      removeEventListener(type, fn) {
        docRemoved.push(`${type}:${typeof fn}`);
      },
    },
  });
  try {
    const ownedPlayer = new MusicPlayer({ autoPreload: false, mediaSession: false });
    const origRemove = ownedPlayer.synth.removeEventListener.bind(ownedPlayer.synth);
    ownedPlayer.synth.removeEventListener = (type, fn) => {
      synthRemoved.push(type);
      return origRemove(type, fn);
    };
    let synthDestroyCalls = 0;
    const origDestroy = ownedPlayer.synth.destroy.bind(ownedPlayer.synth);
    ownedPlayer.synth.destroy = () => {
      synthDestroyCalls += 1;
      return origDestroy();
    };
    ownedPlayer.destroy();
    ownedPlayer.destroy();
    assert.equal(synthDestroyCalls, 1);
    assert.ok(synthRemoved.includes("channelinterrupted"));
    assert.ok(synthRemoved.includes("channelheartbeat"));
    assert.ok(docRemoved.some((entry) => entry.startsWith("visibilitychange:")));
  } finally {
    if (origDocDesc) Object.defineProperty(globalThis, "document", origDocDesc);
    else delete globalThis.document;
  }
});




