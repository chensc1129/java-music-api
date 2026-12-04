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

  assert.equal(manifest.counts.categories, 24);
  assert.equal(manifest.counts.songs, 182);
  assert.equal(manifest.counts.versions, 277);
  assert.equal(manifest.counts.notes, 582615);
  assert.equal(index.categories.length, 24);
  assert.equal(index.songs.length, 182);
  assert.equal(cats.categories.length, 24);
  assert.ok(fs.existsSync(path.join(DIST_DIR, "sdk/music-api.js")));
  assert.ok(fs.existsSync(path.join(DIST_DIR, "index.html")));
});

test("MusicApiClient 支援僅讀取、分類篩選、搜尋與單曲音符查詢", async () => {
  const client = createMusicClient({
    baseUrls: ["https://cdn1.example.test"],
    mode: "json",
    fetchImpl: createDistFetchMock(),
  });

  const manifest = await client.getManifest();
  assert.equal(manifest.counts.songs, 182);

  const categories = await client.getCategories();
  assert.equal(categories.length, 24);

  const jaySongs = await client.listSongs({ category: "周杰倫" });
  assert.ok(jaySongs.length > 0);
  assert.ok(jaySongs.every((s) => s.categories.includes("周杰倫")));

  const searched = await client.searchSongs("faded", { limit: 3 });
  assert.ok(searched.length >= 1 && searched.length <= 3);

  const songByTitle = await client.getSong("520am");
  const songById = await client.getSong("520am-a1affbe3");
  assert.equal(songByTitle.title, "520AM");
  assert.equal(songById.id, "520am-a1affbe3");
  assert.equal(songByTitle.versions.length, 2);
  assert.equal(songByTitle.versions[0].notes[0].startTimeMs, songByTitle.versions[0].notes[0].tick * 50);

  const rawSong = await client.getSong(0, { rawNotes: true });
  assert.ok(Array.isArray(rawSong.versions[0].notes[0]));
  assert.equal(rawSong.versions[0].notes[0].length, 4);

  const verNotes = await client.getSongNotes("520AM", "Cuppix");
  assert.equal(verNotes.version.name, "Cuppix");
  assert.equal(verNotes.notes.length, 1516);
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

  // 同時發送 5 次 getIndex，應合併為 1 組邏輯請求
  const results = await Promise.all(Array.from({ length: 5 }, () => client.getIndex()));
  assert.equal(results[0].songs.length, 182);
  assert.equal(results[4].songs.length, 182);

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

  const jSong = await jsonClient.getSong("晴天");
  const bSong = await fallbackClient.getSong("晴天");
  assert.equal(bSong.title, jSong.title);
  assert.deepEqual(bSong.versions, jSong.versions);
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
