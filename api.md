# Java Music API 完整調用與返回規格（`api.md`）

本文件整理所有 **HTTP 靜態 JSON API 端點**、**原始二進位端點**，以及 **JS ESM SDK（[`sdk/music-api.js`](./sdk/music-api.js)）** 的每一個方法調用方式、參數與完整返回內容範例。

---

## 目錄

- [1. 連線來源（Base URLs）](#1-連線來源base-urls)
- [2. HTTP 靜態 API 端點規格](#2-http-靜態-api-端點規格)
  - [2.1 `GET /api/v1/manifest.json` — 版本與曲庫統計](#21-get-apiv1manifestjson--版本與曲庫統計)
  - [2.2 `GET /api/v1/index.json` — 全部曲目與分類目錄](#22-get-apiv1indexjson--全部曲目與分類目錄)
  - [2.3 `GET /api/v1/categories.json` — 依分類整理曲目](#23-get-apiv1categoriesjson--依分類整理曲目)
  - [2.3.1 `GET /api/v1/artists.json` — 依歌手整理曲目](#231-get-apiv1artistsjson--依歌手整理曲目)
  - [2.4 `GET /api/v1/songs/{id}.json` — 單首曲目完整音符](#24-get-apiv1songsidjson--單首曲目完整音符)
  - [2.5 `GET /songs_java.bin.gz` — 原始 GZIP 二進位曲庫](#25-get-songs_javabingz--原始-gzip-二進位曲庫)
  - [2.6 GitHub Commits API — 檢查 `main` 最新版本](#26-github-commits-api--檢查-main-最新版本)
- [3. JS ESM SDK 調用與返回格式（`sdk/music-api.js`）](#3-js-esm-sdk-調用與返回格式sdkmusic-apijs)
  - [3.1 引入與建立客戶端：`createMusicClient(options?)`](#31-引入與建立客戶端createmusicclientoptions)
  - [3.2 `api.getManifest(options?)`](#32-apigetmanifestoptions)
  - [3.3 `api.getIndex(options?)`](#33-apigetindexoptions)
  - [3.4 `api.getCategories(options?)`](#34-apigetcategoriesoptions)
  - [3.4.1 `api.getArtists(options?)`](#341-apigetartistsoptions)
  - [3.5 `api.listSongs(options?)`](#35-apilistsongsoptions)
  - [3.6 `api.searchSongs(query, options?)`](#36-apisearchsongsquery-options)
  - [3.7 `api.getSong(idOrTitleOrIndex, options?)`](#37-apigetsongidortitleorindex-options)
  - [3.8 `api.getSongNotes(idOrTitleOrIndex, versionName?, options?)`](#38-apigetsongnotesidortitleorindex-versionname-options)
  - [3.9 `api.checkForUpdates(options?)`](#39-apicheckforupdatesoptions)
  - [3.10 `api.clearCache()`](#310-apiclearcache)
  - [3.11 快取配接器：`MemoryCacheStorage` / `LocalStorageCache`](#311-快取配接器memorycachestorage--localstoragecache)
  - [3.12 工具函式：`parseBinaryLibrary(bytes)`](#312-工具函式parsebinarylibrarybytes)
- [4. 錯誤物件格式（`MusicApiError`）與 HTTP 狀態碼](#4-錯誤物件格式musicapierror與-http-狀態碼)

---

## 1. 連線來源（Base URLs）

所有端點皆為公開唯讀（HTTP `GET`），無需 API Key，皆支援 CORS（`Access-Control-Allow-Origin: *`）：

| 優先順序 | 類型 | Base URL | 備註 |
| :---: | :--- | :--- | :--- |
| 1 | **GitHub Pages（推薦，即時同步）** | `https://chensc1129.github.io/java-music-api` | 推送後約 30 秒內更新，支援 `ETag` 與 CORS `*` |
| 2 | **jsDelivr CDN（備援）** | `https://cdn.jsdelivr.net/gh/chensc1129/java-music-api@gh-pages` | 全球 CDN 快取（註：分支解析快取最長可能延遲 12 小時） |
| 3 | **GitHub Raw（備援）** | `https://raw.githubusercontent.com/chensc1129/java-music-api/gh-pages` | 直接從 GitHub 檔案伺服器讀取 |
| 降級 | **原始二進位檔** | `https://chensc1129.github.io/java-music-api/songs_java.bin.gz` | SDK 於 `mode: "auto"` 時自動作為最後備援 |

---

## 2. HTTP 靜態 API 端點規格

以下範例以即時更新的 **GitHub Pages Base URL** 為例；切換為 Raw 或 jsDelivr 僅需替換 Base URL。

### 2.1 `GET /api/v1/manifest.json` — 版本與曲庫統計

取得目前 API 版本、檔案產生時間、`songs_java.bin.gz` 的 SHA-256 雜湊與總統計數字（約 400 bytes）。

**調用方式：**

```bash
curl -s https://chensc1129.github.io/java-music-api/api/v1/manifest.json
```

```javascript
const res = await fetch(
  "https://chensc1129.github.io/java-music-api/api/v1/manifest.json"
);
const manifest = await res.json();
```

**返回內容（`200 OK`, `application/json`）：**

```json
{
  "apiVersion": "1.0.0",
  "generatedAt": "2026-12-12T08:29:17Z",
  "sourceFile": "songs_java.bin.gz",
  "sourceSha256": "88b68a3be5b2b3d9f3a8b7091032fca2f1b38f131c04c6fd7e978a63f7eb0d88",
  "tickMs": 50,
  "tps": 20,
  "counts": {
    "categories": 29,
    "songs": 284,
    "versions": 406,
    "notes": 911825,
    "artists": 28
  },
  "endpoints": {
    "manifest": "api/v1/manifest.json",
    "index": "api/v1/index.json",
    "categories": "api/v1/categories.json",
    "artists": "api/v1/artists.json",
    "songTemplate": "api/v1/songs/{id}.json"
  }
}
```

| 欄位 | 型別 | 說明 |
| :--- | :--- | :--- |
| `apiVersion` | `string` | 靜態 JSON API 結構版本 |
| `generatedAt` | `string` | UTC ISO-8601 建置時間 |
| `sourceFile` | `string` | 來源二進位檔名 |
| `sourceSha256` | `string` | `songs_java.bin.gz` 的 SHA-256，可用於判斷曲庫是否有更新 |
| `tickMs` | `number` | 每 tick 毫秒數（`50`） |
| `tps` | `number` | 每秒 tick 數（`20`） |
| `counts` | `object` | 分類、曲目、編曲版本、音符總數 |
| `endpoints` | `object` | 各相對路徑端點對照表 |

---

### 2.2 `GET /api/v1/index.json` — 全部曲目與分類目錄

一次取得所有分類與 284 首曲目的中繼資料（含 `id`、分類、編曲版本與時長，**不含音符陣列**，約 79 KB）。

**調用方式：**

```bash
curl -s https://chensc1129.github.io/java-music-api/api/v1/index.json
```

```javascript
const res = await fetch(
  "https://chensc1129.github.io/java-music-api/api/v1/index.json"
);
const index = await res.json();
```

**返回內容（`200 OK`, `application/json`）：**

```json
{
  "apiVersion": "1.0.0",
  "sourceSha256": "88b68a3be5b2b3d9f3a8b7091032fca2f1b38f131c04c6fd7e978a63f7eb0d88",
  "tickMs": 50,
  "noteSchema": ["tick", "pitch", "velocity", "durationTicks"],
  "categories": ["Alan Walker", "KPop Demon Hunters", "LBI利比"],
  "songs": [
    {
      "id": "520am-a1affbe3",
      "index": 0,
      "title": "520AM",
      "categories": ["現代流行", "現代抒情"],
      "path": "api/v1/songs/520am-a1affbe3.json",
      "versions": [
        {
          "name": "CIP",
          "formatFlag": 1,
          "noteCount": 1070,
          "durationTicks": 3126,
          "durationMs": 156300
        },
        {
          "name": "Cuppix",
          "formatFlag": 1,
          "noteCount": 1516,
          "durationTicks": 3159,
          "durationMs": 157950
        }
      ]
    }
  ]
}
```

| 欄位 | 型別 | 說明 |
| :--- | :--- | :--- |
| `noteSchema` | `string[]` | 單曲 JSON 中每筆音符陣列對應的欄位順序 |
| `categories` | `string[]` | 全部分類名稱清單 |
| `songs[].id` | `string` | 依歌名產生的穩定 ASCII ID（曲庫增減歌曲不會變動） |
| `songs[].index` | `number` | 於原始二進位檔內的 0-based 順序 |
| `songs[].title` | `string` | 曲目名稱 |
| `songs[].categories` | `string[]` | 所屬分類名稱陣列 |
| `songs[].path` | `string` | 單曲完整資料相對路徑（用於請求 `songs/{id}.json`） |
| `songs[].versions[]` | `object[]` | 各編曲版本的中繼資訊（`name`、`formatFlag`、`noteCount`、`durationTicks`、`durationMs`） |

---

### 2.3 `GET /api/v1/categories.json` — 依分類整理曲目

直接依分類分組，適合製作分類歌單選單或分類瀏覽頁面。

**調用方式：**

```bash
curl -s https://chensc1129.github.io/java-music-api/api/v1/categories.json
```

```javascript
const res = await fetch(
  "https://chensc1129.github.io/java-music-api/api/v1/categories.json"
);
const data = await res.json();
```

**返回內容（`200 OK`, `application/json`）：**

```json
{
  "apiVersion": "1.0.0",
  "sourceSha256": "88b68a3be5b2b3d9f3a8b7091032fca2f1b38f131c04c6fd7e978a63f7eb0d88",
  "categories": [
    {
      "index": 0,
      "name": "Alan Walker",
      "songCount": 11,
      "songs": [
        {
          "id": "alone-0d8f384f",
          "index": 1,
          "title": "ALONE",
          "path": "api/v1/songs/alone-0d8f384f.json",
          "versionCount": 1
        },
        {
          "id": "all-falls-down-0aa87053",
          "index": 4,
          "title": "All Falls Down",
          "path": "api/v1/songs/all-falls-down-0aa87053.json",
          "versionCount": 1
        }
      ]
    }
  ]
}
```

---

### 2.3.1 `GET /api/v1/artists.json` — 依歌手整理曲目

自動辨識曲庫中的歌手分類與「歌手_歌名」曲目並依曲目數排序（未歸屬歌手統一收錄於 `其他 / 合輯`），直接對應線上播放器的「歌手模式」。

**調用方式：**

```bash
curl -s https://chensc1129.github.io/java-music-api/api/v1/artists.json
```

```javascript
const res = await fetch(
  "https://chensc1129.github.io/java-music-api/api/v1/artists.json"
);
const data = await res.json();
```

**返回內容（`200 OK`, `application/json`）：**

```json
{
  "apiVersion": "1.0.0",
  "sourceSha256": "88b68a3be5b2b3d9f3a8b7091032fca2f1b38f131c04c6fd7e978a63f7eb0d88",
  "artistCount": 28,
  "artists": [
    {
      "index": 0,
      "id": "artist-31d9e903",
      "name": "五月天",
      "isOther": false,
      "songCount": 27,
      "songs": [
        {
          "id": "song-bc44378f",
          "index": 136,
          "title": "一千個世紀",
          "categories": ["五月天"],
          "path": "api/v1/songs/song-bc44378f.json",
          "versionCount": 1
        },
        {
          "id": "song-a5c6e9ec",
          "index": 143,
          "title": "乾杯",
          "categories": ["五月天"],
          "path": "api/v1/songs/song-a5c6e9ec.json",
          "versionCount": 2
        }
      ]
    }
  ]
}
```

---

### 2.4 `GET /api/v1/songs/{id}.json` — 單首曲目完整音符

依 `index.json` 或 `categories.json` 中的 `id`／`path`，按需下載單首曲目的所有編曲版本與完整音符序列（單檔約 5 KB ～ 297 KB）。

**調用方式：**

```bash
curl -s https://chensc1129.github.io/java-music-api/api/v1/songs/520am-a1affbe3.json
```

```javascript
const songId = "520am-a1affbe3";
const res = await fetch(
  `https://chensc1129.github.io/java-music-api/api/v1/songs/${songId}.json`
);
const song = await res.json();
```

**返回內容（`200 OK`, `application/json`）：**

```json
{
  "apiVersion": "1.0.0",
  "id": "520am-a1affbe3",
  "index": 0,
  "title": "520AM",
  "categories": ["現代流行", "現代抒情"],
  "tickMs": 50,
  "noteSchema": ["tick", "pitch", "velocity", "durationTicks"],
  "versions": [
    {
      "name": "CIP",
      "formatFlag": 1,
      "noteCount": 1070,
      "durationTicks": 3126,
      "durationMs": 156300,
      "notes": [
        [23, 45, 64, 39],
        [28, 63, 64, 44],
        [33, 64, 80, 19]
      ]
    }
  ]
}
```

**`notes[]` Tuple 欄位說明（`[tick, pitch, velocity, durationTicks]`）：**

| 陣列索引 | 欄位 | 型別 | 說明 |
| :---: | :--- | :--- | :--- |
| `[0]` | `tick` | `number` | 絕對開始時間（單位：tick；換算毫秒為 `tick * 50`） |
| `[1]` | `pitch` | `number` | 標準 MIDI 音高編號（`21` = A0 ～ `108` = C8） |
| `[2]` | `velocity` | `number` | MIDI 力度（`0` ～ `127`） |
| `[3]` | `durationTicks` | `number` | 音符持續長度（單位：tick；換算毫秒為 `durationTicks * 50`） |

---

### 2.5 `GET /songs_java.bin.gz` — 原始 GZIP 二進位曲庫

一次下載完整壓縮二進位檔（約 2.44 MB），適合需離線全量載入的 Java／Python 用戶端或作備援。

**調用方式：**

```bash
curl -L -o songs_java.bin.gz \
  https://chensc1129.github.io/java-music-api/songs_java.bin.gz
```

**返回內容：**
- HTTP `200 OK`：`Content-Type: application/gzip`（或 `application/octet-stream`），內文為 GZIP 壓縮二進位資料，解壓與解析規格見 [`README.md`](./README.md#3-二進位資料格式規格)。
- 若帶入 `If-None-Match: "<etag>"` 且檔案未變更，回傳 HTTP `304 Not Modified`（無 Body）。

---

### 2.6 GitHub Commits API — 檢查 `main` 最新版本

不下載任何資料檔，快速查詢 `main` 分支最新 commit SHA 與時間。

**調用方式：**

```bash
curl -s https://api.github.com/repos/chensc1129/java-music-api/commits/main
```

**返回內容（精簡關鍵欄位，`200 OK`, `application/json`）：**

```json
{
  "sha": "f190f4b...",
  "commit": {
    "message": "feat: add static JSON API builder, GitHub Actions deployment, and JS ESM SDK",
    "committer": {
      "date": "2026-12-04T13:26:35Z"
    }
  }
}
```

---

## 3. JS ESM SDK 調用與返回格式（`sdk/music-api.js`）

所有 SDK 方法皆為**唯讀（Read-only）**且自動處理快取、重試、CDN 備援與資料正規化。

### 3.1 引入與建立客戶端：`createMusicClient(options?)`

**調用方式：**

```javascript
// 瀏覽器（ESM）
import {
  createMusicClient,
  LocalStorageCache,
} from "https://chensc1129.github.io/java-music-api/sdk/music-api.js";

// 或 Node.js 18+（本地模組）
// import { createMusicClient, MemoryCacheStorage } from "./sdk/music-api.js";

const api = createMusicClient({
  mode: "auto",              // "auto" | "json" | "binary"，預設 "auto"
  timeoutMs: 10_000,         // 單次請求逾時（毫秒），預設 10000
  retries: 2,                // 失敗重試次數（429 / 5xx / 網路錯誤），預設 2
  retryDelayMs: 300,         // 指數退避初始延遲（毫秒），預設 300
  cacheTtlMs: 300_000,       // 快取有效時間（毫秒），預設 5 分鐘；設 0 則每次檢查 ETag
  conditionalRequests: "auto", // "auto" | "always" | "never"
  cache: new LocalStorageCache(), // 預設為 new MemoryCacheStorage()
  onRequest: ({ url, attempt, cacheKey }) => {
    // 可選：記錄每次發出的請求
  },
});
```

**返回值：** `MusicApiClient` 實例。

---

### 3.2 `api.getManifest(options?)`

取得曲庫版本與總統計資訊。

**調用方式：**

```javascript
const manifest = await api.getManifest();
// 若需強制略過快取重新抓取：
// const manifest = await api.getManifest({ forceRefresh: true });
```

**返回內容（`Promise<ApiManifest>`）：**

```javascript
{
  apiVersion: "1.0.0",
  generatedAt: "2026-12-12T08:29:17Z",
  sourceFile: "songs_java.bin.gz",
  sourceSha256: "88b68a3be5b2b3d9f3a8b7091032fca2f1b38f131c04c6fd7e978a63f7eb0d88",
  tickMs: 50,
  tps: 20,
  counts: {
    categories: 29,
    songs: 284,
    versions: 406,
    notes: 911825
  },
  endpoints: {
    manifest: "api/v1/manifest.json",
    index: "api/v1/index.json",
    categories: "api/v1/categories.json",
    songTemplate: "api/v1/songs/{id}.json"
  }
}
```

> 若觸發 Binary 降級模式，`sourceSha256` 會為 `null`，並額外附帶 `fallbackMode: "binary"`。

---

### 3.3 `api.getIndex(options?)`

取得全部分類名稱與 284 首曲目中繼資料（不含音符）。

**調用方式：**

```javascript
const index = await api.getIndex();
```

**返回內容（`Promise<MusicLibraryIndex>`）：**

```javascript
{
  apiVersion: "1.0.0",
  sourceSha256: "88b68a3be5b2b3d9f3a8b7091032fca2f1b38f131c04c6fd7e978a63f7eb0d88",
  tickMs: 50,
  noteSchema: ["tick", "pitch", "velocity", "durationTicks"],
  categories: ["Alan Walker", "KPop Demon Hunters", "..."],
  songs: [
    {
      id: "520am-a1affbe3",
      index: 0,
      title: "520AM",
      categories: ["現代流行", "現代抒情"],
      path: "api/v1/songs/520am-a1affbe3.json",
      versions: [
        { name: "CIP", formatFlag: 1, noteCount: 1070, durationTicks: 3126, durationMs: 156300 },
        { name: "Cuppix", formatFlag: 1, noteCount: 1516, durationTicks: 3159, durationMs: 157950 }
      ]
    }
  ]
}
```

---

### 3.4 `api.getCategories(options?)`

取得分類陣列及各分類包含的曲目摘要。

**調用方式：**

```javascript
const categories = await api.getCategories();
```

**返回內容（`Promise<CategorySummary[]>`）：**

```javascript
[
  {
    index: 0,
    name: "Alan Walker",
    songCount: 11,
    songs: [
      {
        id: "alone-0d8f384f",
        index: 1,
        title: "ALONE",
        path: "api/v1/songs/alone-0d8f384f.json",
        versionCount: 1
      }
    ]
  }
]
```

---

### 3.4.1 `api.getArtists(options?)`

取得歌手陣列及每位歌手底下的曲目摘要（優先讀取 `/api/v1/artists.json`，離線或 `binary` 降級模式時自動由索引推導）。

**調用方式：**

```javascript
const artists = await api.getArtists();
```

**返回內容（`Promise<ArtistSummary[]>`）：**

```javascript
[
  {
    index: 0,
    id: "artist-31d9e903",
    name: "五月天",
    isOther: false,
    songCount: 27,
    songs: [
      {
        id: "song-bc44378f",
        index: 136,
        title: "一千個世紀",
        categories: ["五月天"],
        path: "api/v1/songs/song-bc44378f.json",
        versionCount: 1
      }
    ]
  }
]
```

---

### 3.5 `api.listSongs(options?)`

依分類、歌手、關鍵字與分頁條件過濾曲目清單。

**調用方式：**

```javascript
const songs = await api.listSongs({
  category: "周杰倫", // 可選：精確比對分類（不分大小寫）
  artist: "周杰倫",   // 可選：依歌手名稱篩選（傳入 "other" 或 "其他 / 合輯" 可篩選未歸屬曲目）
  query: "晴",        // 可選：關鍵字（比對歌名、ID、分類、版本名）
  offset: 0,          // 可選：起始筆數，預設 0
  limit: 10,          // 可選：最多回傳筆數
  forceRefresh: false // 可選：是否強制更新索引
});
```

**返回內容（`Promise<SongIndexEntry[]>`）：**

```javascript
[
  {
    id: "song-5656dc6e",
    index: 138,
    title: "晴天",
    categories: ["推薦歌單", "周杰倫"],
    path: "api/v1/songs/song-5656dc6e.json",
    versions: [
      { name: "Lazypianist", formatFlag: 1, noteCount: 2607, durationTicks: 5245, durationMs: 262250 },
      { name: "livehouse", formatFlag: 1, noteCount: 491, durationTicks: 2138, durationMs: 106900 }
    ]
  }
]
```

---

### 3.6 `api.searchSongs(query, options?)`

`listSongs` 的搜尋語法糖，依關鍵字快速搜尋曲目。

**調用方式：**

```javascript
const hits = await api.searchSongs("faded", {
  category: "Alan Walker", // 可選
  limit: 5                 // 可選
});
```

**返回內容（`Promise<SongIndexEntry[]>`）：** 與 [`listSongs`](#35-apilistsongsoptions) 相同，回傳符合條件的曲目中繼資料陣列。

---

### 3.7 `api.getSong(idOrTitleOrIndex, options?)`

取得單首曲目的完整資料與所有版本音符。第一個參數可傳入：
- 穩定 `id`（例如 `"520am-a1affbe3"`）
- 歌名（不分大小寫，例如 `"520AM"`、`"520am"`、`"晴天"`）
- 曲庫索引數字（例如 `0`）

**調用方式（預設展開為易讀音符物件）：**

```javascript
const song = await api.getSong("520AM");
```

**返回內容（`Promise<SongDetail>`）：**

```javascript
{
  apiVersion: "1.0.0",
  id: "520am-a1affbe3",
  index: 0,
  title: "520AM",
  categories: ["現代流行", "現代抒情"],
  tickMs: 50,
  versions: [
    {
      name: "CIP",
      formatFlag: 1,
      noteCount: 1070,
      durationTicks: 3126,
      durationMs: 156300,
      notes: [
        {
          tick: 23,
          pitch: 45,
          velocity: 64,
          durationTicks: 39,
          startTimeMs: 1150,
          durationMs: 1950
        }
      ]
    }
  ]
}
```

**調用方式（`rawNotes: true` 保留精簡 Tuple，省記憶體）：**

```javascript
const rawSong = await api.getSong("520AM", { rawNotes: true });
// rawSong.versions[0].notes[0] => [23, 45, 64, 39]
```

---

### 3.8 `api.getSongNotes(idOrTitleOrIndex, versionName?, options?)`

直接取出指定曲目與指定版本的音符清單。`versionName` 可傳入：
- 省略或 `null`/`""`：自動取第 1 個版本
- 版本名稱（完整或部分字串，不分大小寫，例如 `"Cuppix"`）
- 版本索引數字（例如 `0`、`1`）

**調用方式：**

```javascript
const result = await api.getSongNotes("520AM", "CIP");
```

**返回內容：**

```javascript
{
  song: {
    id: "520am-a1affbe3",
    index: 0,
    title: "520AM",
    categories: ["現代流行", "現代抒情"],
    tickMs: 50
  },
  version: {
    name: "CIP",
    formatFlag: 1,
    noteCount: 1070,
    durationTicks: 3126,
    durationMs: 156300
  },
  notes: [
    {
      tick: 23,
      pitch: 45,
      velocity: 64,
      durationTicks: 39,
      startTimeMs: 1150,
      durationMs: 1950
    },
    {
      tick: 28,
      pitch: 63,
      velocity: 64,
      durationTicks: 44,
      startTimeMs: 1400,
      durationMs: 2200
    }
  ]
}
```

---

### 3.9 `api.checkForUpdates(options?)`

向遠端取得最新 `manifest.json` 並比對本地快取中的 `sourceSha256`。若偵測到版本變更，會自動清除舊快取並寫入新 `manifest`。

**調用方式：**

```javascript
const update = await api.checkForUpdates();
if (update.updated) {
  console.log("偵測到新曲庫版本，已清除舊快取:", update.latestSha);
}
```

**返回內容：**

```javascript
{
  updated: false,
  previousSha: "88b68a3be5b2b3d9f3a8b7091032fca2f1b38f131c04c6fd7e978a63f7eb0d88",
  latestSha: "88b68a3be5b2b3d9f3a8b7091032fca2f1b38f131c04c6fd7e978a63f7eb0d88",
  manifest: {
    apiVersion: "1.0.0",
    generatedAt: "2026-12-12T08:29:17Z",
    sourceFile: "songs_java.bin.gz",
    sourceSha256: "88b68a3be5b2b3d9f3a8b7091032fca2f1b38f131c04c6fd7e978a63f7eb0d88",
    tickMs: 50,
    tps: 20,
    counts: { categories: 29, songs: 284, versions: 406, notes: 911825 },
    endpoints: { /* ... */ }
  }
}
```

> 若本次客戶端先前尚未快取過 `manifest`，`previousSha` 會是 `null`，此時 `updated` 為 `false`。

---

### 3.10 `api.clearCache()`

手動清除所有已快取的 JSON 回應、ETag 紀錄與 Binary 解析快取。

**調用方式：**

```javascript
api.clearCache();
```

**返回值：** `undefined`（無回傳值）。

---

### 3.11 快取配接器：`MemoryCacheStorage` / `LocalStorageCache`

可傳入 `createMusicClient({ cache })`，或自行實作包含 `get(key)`、`set(key, value)`、`delete(key)`、`clear()` 的物件：

```javascript
import {
  createMusicClient,
  MemoryCacheStorage,
  LocalStorageCache,
} from "https://chensc1129.github.io/java-music-api/sdk/music-api.js";

// 瀏覽器持久化快取（可自訂 key 前綴）
const browserApi = createMusicClient({
  cache: new LocalStorageCache("my_app_music:"),
});

// 純記憶體快取（預設，適用 Node.js / 單次工作階段）
const memoryApi = createMusicClient({
  cache: new MemoryCacheStorage(),
});
```

每筆快取項目儲存結構如下：

```javascript
{
  data: { /* JSON 回應內容 */ },
  etag: "\"67505a-1234\"",
  fetchedAt: 1796390790000
}
```

---

### 3.12 工具函式：`parseBinaryLibrary(bytes)`

當你已經透過其他管道取得解壓後的 `songs_java.bin` 位元組資料（`Uint8Array` 或 `ArrayBuffer`）時，可直接同步解析，不需發送任何網路請求。

**調用方式：**

```javascript
import { parseBinaryLibrary } from "./sdk/music-api.js";

const library = parseBinaryLibrary(decompressedUint8Array);
```

**返回內容：**

```javascript
{
  apiVersion: "1.0.0",
  tickMs: 50,
  noteSchema: ["tick", "pitch", "velocity", "durationTicks"],
  categories: ["Alan Walker", "..."],
  songs: [
    {
      id: "520am-0",
      index: 0,
      title: "520AM",
      categories: ["現代流行", "現代抒情"],
      path: "api/v1/songs/520am-0.json",
      versions: [
        {
          name: "CIP",
          formatFlag: 1,
          noteCount: 1070,
          durationTicks: 3126,
          durationMs: 156300,
          notes: [[23, 45, 64, 39], "..."]
        }
      ]
    }
  ]
}
```

---

## 4. 錯誤物件格式（`MusicApiError`）與 HTTP 狀態碼

當找不到曲目／版本、二進位格式損毀、或所有備援來源皆請求失敗時，SDK 會拋出 `MusicApiError`（繼承自標準 `Error`）。

**捕獲範例：**

```javascript
import { createMusicClient, MusicApiError } from "./sdk/music-api.js";

const api = createMusicClient();
try {
  await api.getSong("不存在的歌");
} catch (err) {
  if (err instanceof MusicApiError) {
    console.error({
      name: err.name,       // "MusicApiError"
      message: err.message, // "找不到指定曲目: 不存在的歌"
      status: err.status,   // HTTP 狀態碼（如 404 / 503，無 HTTP 回應則為 null）
      url: err.url,         // 最後嘗試的 URL（或 null）
      attempts: err.attempts // 每次嘗試與重試的紀錄陣列
    });
  }
}
```

**常見 HTTP 狀態碼與處理行為：**

| 狀態碼 | 含義 | SDK 自動處理方式 |
| :---: | :--- | :--- |
| `200 OK` | 成功取得最新資料 | 寫入快取並記錄 `ETag` |
| `304 Not Modified` | 遠端資源未變更 | 更新快取時間戳記並直接沿用快取資料 |
| `403` / `404` | 該來源尚未部署或無權存取 | 立即切換下一個備援 Base URL（不浪費重試次數） |
| `429` / `5xx` | 速率限制或伺服器暫時異常 | 依 `retryDelayMs * 2^attempt` 指數退避重試，用盡後切換下一個備援 URL |
| 請求逾時 / 斷線 | 超過 `timeoutMs` 或網路錯誤 | 指數退避重試後切換備援來源；若支援降級則改抓 `songs_java.bin.gz` |
