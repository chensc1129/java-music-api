# Java Music API 連線與使用指南

本專案提供公開、免驗證的音樂曲庫資料 API，包含：
- **完整 API 規格與返回範例**：請參閱 [**`api.md`**](./api.md)（包含每一種 HTTP 端點與 JS SDK 方法的調用方式及完整 JSON 返回內容）。
- **MIDI 鋼琴播放演示（[`demo/index.html`](./demo/index.html) / [`sdk/piano-player.js`](./sdk/piano-player.js)）**：內建 Yamaha C5 原聲鋼琴取樣與合成備援引擎、88 鍵瀑布流播放演示、**手機版 PWA 安裝**、**系統音樂／影片播放通道占用**與 **Media Session 鎖屏控制**，隨 `gh-pages` 自動部署。
- **靜態 JSON API（`api/v1/*`）**：透過 GitHub Actions 自動從 [`songs_java.bin.gz`](./songs_java.bin.gz) 轉換並部署至 `gh-pages` 分支，支援單曲按需請求。
- **跨環境 JS ESM SDK（[`sdk/music-api.js`](./sdk/music-api.js)）**：零依賴原生 ESM，同時支援瀏覽器 CDN `import` 與 Node.js 18+，內建**僅讀取查詢**與**完整請求管理**（ETag 條件快取、CDN 備援切換、Binary 自動降級、指數退避重試、逾時控制、併發去重與版本檢查）。
- **原始二進位檔（[`songs_java.bin.gz`](./songs_java.bin.gz)）**：適合 Java（如 Minecraft 模組／外掛）、Python 或需一次載入全曲庫的用戶端。

目前曲庫統計（`main` 分支）：
- **分類數**：29 個
- **曲目數**：284 首
- **編曲版本數**：406 個
- **總音符數**：911,825 個
- **原始二進位大小**：壓縮後約 2.44 MB（GZIP 解壓後約 3.49 MB）

---

## 1. 靜態 JSON API 端點（免後端伺服器）

每次推送 `songs_java.bin.gz` 至 `main` 分支時，[`.github/workflows/build-api.yml`](./.github/workflows/build-api.yml) 會自動執行 [`scripts/build_api.py`](./scripts/build_api.py) 產出靜態 JSON 並發布至 `gh-pages` 分支。

### 1.1 可用端點一覽

已開啟 **GitHub Pages（推薦，每次推送約 30 秒內即時更新）**，並備援於 jsDelivr / GitHub Raw：

| 端點 | 用途 | 即時 API URL（GitHub Pages） |
| :--- | :--- | :--- |
| **線上播放演示（PWA）** | 88 鍵 MIDI 平台鋼琴互動播放器（可安裝到手機） | `https://chensc1129.github.io/java-music-api/` |
| **Manifest** | 版本、SHA-256 與曲目統計 | `https://chensc1129.github.io/java-music-api/api/v1/manifest.json` |
| **曲庫索引** | 全部分類與 284 首歌之中繼資料（約 79 KB，不含音符） | `https://chensc1129.github.io/java-music-api/api/v1/index.json` |
| **分類列表** | 依分類整理各分類底下曲目 | `https://chensc1129.github.io/java-music-api/api/v1/categories.json` |
| **歌手列表** | 依歌手整理各歌手曲目目錄（對應歌手模式） | `https://chensc1129.github.io/java-music-api/api/v1/artists.json` |
| **單曲詳情** | 按需抓取指定歌曲完整版本與音符序列 | `https://chensc1129.github.io/java-music-api/api/v1/songs/{id}.json` |

> **快取提示**：jsDelivr 的分支路徑（`@gh-pages` / `@main`）會對分支與 Commit 對應關係快取最長 12 小時；若需要上傳後立即取得最新曲庫，請直接使用上方的 **GitHub Pages** 端點（或 `https://raw.githubusercontent.com/chensc1129/java-music-api/gh-pages/api/v1/...`）。

### 1.2 手機版安裝（PWA）與系統媒體播放通道

使用手機瀏覽器開啟 `https://chensc1129.github.io/java-music-api/` 即可將鋼琴播放器安裝為桌面獨立 App：

- **Android（Chrome / Edge / Samsung Internet）**：點擊右上角 **「📲 安裝到手機」** 按鈕可直接觸發系統原生安裝視窗（或在選單點選「安裝應用程式」）。
- **iPhone / iPad（Safari）**：點擊 Safari **「分享」** → **「加入主畫面」**，即可從桌面全螢幕開啟（若未看到按鈕可點「📲 安裝到手機」檢視圖解步驟）。
- **手機離線快取管理（「💾 離線快取」）**：透過 Service Worker（[`demo/sw.js`](./demo/sw.js)）分層管理 App Shell、曲庫資料（`DATA_CACHE`）與 30 組 Yamaha C5 鋼琴取樣（`SAMPLE_CACHE`）；點擊右上角 **「💾 離線快取」** 可一鍵將完整壓縮曲庫（`songs_java.bin.gz`）與全部原聲鋼琴取樣下載至手機（約 4.5 MB）並申請持久化儲存，斷網或飛航模式也能完整播放全部曲目，並支援檢視容量、檢查更新與一鍵清除快取。
- **系統音樂／影片播放通道與鎖屏控制**：
  - 播放音樂時自動取得系統媒體播放通道（Android 透過 `MediaStreamAudioDestinationNode` 取得 `AUDIOFOCUS_GAIN` 並自動暫停其他音樂／影片；iOS 透過 `navigator.audioSession = "playback"` 與近靜音音訊軌占用 Playback 通道，不受實體靜音鍵影響）。
  - 整合 **Media Session API** 與背景 Web Worker 前瞻排程，鎖屏畫面與藍牙耳機皆可顯示目前曲目並控制播放、暫停、上／下一首與拖曳進度；若來電或他 App 搶占焦點會自動暫停。

### 1.3 JavaScript ESM SDK 快速上手（瀏覽器 + Node.js 18+）

#### 瀏覽器（免安裝，直接透過 ESM `import`）

```html
<script type="module">
  import {
    createMusicClient,
    LocalStorageCache,
  } from "https://chensc1129.github.io/java-music-api/sdk/music-api.js";

  const api = createMusicClient({
    // 瀏覽器可選配 localStorage 持久化快取（預設為記憶體快取）
    cache: new LocalStorageCache(),
  });

  // 1. 取得分類與搜尋曲目（僅讀取索引，不下載音符）
  const categories = await api.getCategories();
  const hits = await api.searchSongs("晴天", { limit: 10 });
  console.log("分類數量:", categories.length, "搜尋結果:", hits);

  // 2. 按需取得單首曲目的指定版本音符
  const { song, version, notes } = await api.getSongNotes("晴天", "Lazypianist");
  console.log(song.title, version.name, "音符數:", notes.length, "第一顆音符:", notes[0]);

  // 3. 檢查是否有曲庫更新（有更新時自動清除舊快取）
  const updateInfo = await api.checkForUpdates();
  console.log("是否更新:", updateInfo.updated);
</script>
```

#### Node.js 18+（ESM）

將專案透過 GitHub 或本地路徑引入 [`sdk/music-api.js`](./sdk/music-api.js)（完整型別定義見 [`sdk/music-api.d.ts`](./sdk/music-api.d.ts)）：

```javascript
import { createMusicClient } from "./sdk/music-api.js";

const api = createMusicClient({
  timeoutMs: 10_000,
  retries: 2,
  retryDelayMs: 300,
  cacheTtlMs: 5 * 60 * 1000, // 5 分鐘內命中快取，逾時後以 ETag If-None-Match 驗證
});

// 列出特定分類曲目（支援分頁 offset / limit）
const jaySongs = await api.listSongs({ category: "周杰倫", limit: 5 });

// 依據 id、歌名或索引取得完整曲目（自動將 [tick, pitch, velocity, durationTicks] 轉為物件）
const song = await api.getSong("520am");
console.log(song.title, song.versions[0].notes[0]);
// => { tick: 23, pitch: 45, velocity: 64, durationTicks: 39, startTimeMs: 1150, durationMs: 1950 }
```

#### SDK 提供的方法與請求管理機制

- **僅讀取與查詢 API**：
  - `getManifest()`：取得版本與統計資訊
  - `getIndex()`：取得完整目錄（分類 + 曲目中繼資料）
  - `getCategories()`：取得分類清單與各分類曲目數
  - `listSongs({ category, query, offset, limit })`：條件篩選與分頁
  - `searchSongs(query, { category, limit })`：關鍵字搜尋（比對歌名、ID、分類、版本名）
  - `getSong(idOrTitleOrIndex, { rawNotes })`：取得單首完整版本與音符
  - `getSongNotes(idOrTitleOrIndex, versionName, { rawNotes })`：直接取得指定版本音符
- **請求管理機制**：
  - **多 CDN 備援 + Binary 自動降級**：依序嘗試 jsDelivr (`@gh-pages`) → GitHub Pages → GitHub Raw (`@gh-pages`)；若靜態 JSON 尚未建立或暫時不可用，自動降級抓取 `songs_java.bin.gz` 並於前端／Node 原生解壓。
  - **ETag 條件快取**：自動記錄 `ETag` 並於支援 CORS preflight 的來源及 Node.js 中送出 `If-None-Match`，收到 `304 Not Modified` 直接沿用快取。
  - **指數退避重試與逾時**：針對 HTTP `429`、`5xx` 與網路錯誤自動重試；支援 `AbortSignal` 主動取消請求。
  - **併發請求去重**：同時多次請求相同資源時自動合併為單一 HTTP 請求。

---

## 2. 原始二進位檔連線端點

無需 API Key，直接使用 HTTP `GET` 下載即可：

| 用途 | 端點 URL | 說明 |
| :--- | :--- | :--- |
| **GitHub Raw（即時最新）** | `https://raw.githubusercontent.com/chensc1129/java-music-api/main/songs_java.bin.gz` | 推送更新後最快同步，適合中低流量或開發測試 |
| **jsDelivr CDN（推薦高流量）** | `https://cdn.jsdelivr.net/gh/chensc1129/java-music-api@main/songs_java.bin.gz` | 全球 CDN 快取，不消耗 GitHub Raw 配額（更新可能延遲數分鐘至數小時） |
| **版本檢查（Commits API）** | `https://api.github.com/repos/chensc1129/java-music-api/commits/main` | 取得最新 `sha` 與更新時間，判斷是否需要重新下載 |

> **連線建議：**
> 1. 請在用戶端實作**本地快取**，並搭配 HTTP `ETag` / `If-None-Match` 標頭，若伺服器回傳 `304 Not Modified` 就直接使用本地快取，避免重複下載 2.44 MB 檔案。
> 2. 若用戶端同時連線數高（例如公開發布的模組或 App），優先使用 **jsDelivr CDN** 或自行架設快取代理。
> 3. 建議連線逾時（Connect Timeout）設為 `10s`，讀取逾時（Read Timeout）設為 `30s`，並開啟自動跟隨重新導向（Follow Redirects）。

---

## 3. 二進位資料格式規格

下載取得 `songs_java.bin.gz` 後，先進行 **GZIP 解壓縮**。解壓後的二進位內容採用 **Big-Endian（大端序）**，UTF-8 字串均以 1-byte 長度前綴表示：

### 3.1 頂層結構

| 順序 | 欄位名稱 | 型別 | 說明 |
| :---: | :--- | :--- | :--- |
| 1 | `category_count` | `uint8` | 分類總數 $C$ |
| 2 | `categories[C]` | `String8[]` | 重複 $C$ 次：1-byte 長度 + UTF-8 位元組（索引為 `0 .. C-1`） |
| 3 | `song_count` | `uint16 (BE)` | 曲目總數 $S$ |
| 4 | `songs[S]` | `Song[]` | 重複 $S$ 次，見下表 |

### 3.2 曲目結構（`Song`）

| 順序 | 欄位名稱 | 型別 | 說明 |
| :---: | :--- | :--- | :--- |
| 1 | `title` | `String8` | 曲目名稱（1-byte UTF-8 位元組長度 + 內容） |
| 2 | `song_cat_count` | `uint8` | 此曲目所屬分類數量 $K$ |
| 3 | `category_ids[K]` | `uint8[]` | 對應頂層 `categories` 的 0-based 索引 |
| 4 | `version_count` | `uint8` | 此曲目的編曲版本數 $V$ |
| 5 | `versions[V]` | `Version[]` | 重複 $V$ 次，見下表 |

### 3.3 編曲版本結構（`Version`）

| 順序 | 欄位名稱 | 型別 | 說明 |
| :---: | :--- | :--- | :--- |
| 1 | `version_name` | `String8` | 版本／編曲者名稱（例如 `原版`、`Animenz`、`Cuppix`） |
| 2 | `format_flag` | `uint8` | 格式旗標位元組（目前固定為 `0x01`） |
| 3 | `data_length` | `uint32 (BE)` | 後續音符串流的位元組長度 $L$ |
| 4 | `note_stream` | `byte[L]` | 連續封裝的音符記錄，持續讀取直到耗盡 $L$ bytes |

### 3.4 音符記錄結構（`Note`）

在長度為 `data_length` 的 `note_stream` 內，循環讀取每一筆音符直到游標到達結尾：

| 順序 | 欄位名稱 | 型別 | 範圍與單位說明 |
| :---: | :--- | :--- | :--- |
| 1 | `delta_ticks` | `VarInt` (Unsigned LEB128) | 距離**前一顆音符**開始的時間差（tick）；`0` 代表與前一顆同時發聲（和弦） |
| 2 | `pitch` | `uint8` | 標準 MIDI 音高編號（`21` = A0 ～ `108` = C8，標準 88 鍵鋼琴範圍） |
| 3 | `velocity` | `uint8` | 標準 MIDI 力度（`0`～`127`，資料實測範圍 `3`～`127`） |
| 4 | `duration_ticks` | `VarInt` (Unsigned LEB128) | 音符持續時間（tick） |

> **時間單位與編碼補充：**
> - **時間基準**：`1 tick = 50 ms`（即 `20 TPS`，與 Minecraft Java 版遊戲刻一致）。
>   - 單顆音符的絕對開始時間（毫秒）$= (\sum \text{delta\_ticks}) \times 50$
>   - 音符持續時間（毫秒）$= \text{duration\_ticks} \times 50$
> - **Unsigned LEB128 VarInt**：每個位元組低 7 位元為資料（小端序排列），最高位元（`0x80`）為 `1` 表示後續還有位元組，為 `0` 表示結束。

---

## 4. Java 連線與解析範例（推薦，零外部依賴）

適用於 **Java 11+**（使用內建 `java.net.http.HttpClient` 與 `GZIPInputStream`，無需額外 JAR 套件）。

將以下程式碼存為 `JavaMusicApiClient.java`：

```java
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPInputStream;

public class JavaMusicApiClient {

    public static final String RAW_URL =
            "https://raw.githubusercontent.com/chensc1129/java-music-api/main/songs_java.bin.gz";
    public static final String CDN_URL =
            "https://cdn.jsdelivr.net/gh/chensc1129/java-music-api@main/songs_java.bin.gz";

    /** 1 tick = 50 ms (20 TPS) */
    public static final int MS_PER_TICK = 50;

    public static class MusicLibrary {
        public final List<String> categories;
        public final List<Song> songs;

        public MusicLibrary(List<String> categories, List<Song> songs) {
            this.categories = categories;
            this.songs = songs;
        }
    }

    public static class Song {
        public final String title;
        public final List<String> categories;
        public final List<SongVersion> versions;

        public Song(String title, List<String> categories, List<SongVersion> versions) {
            this.title = title;
            this.categories = categories;
            this.versions = versions;
        }
    }

    public static class SongVersion {
        public final String name;
        public final int formatFlag;
        public final List<Note> notes;

        public SongVersion(String name, int formatFlag, List<Note> notes) {
            this.name = name;
            this.formatFlag = formatFlag;
            this.notes = notes;
        }
    }

    public static class Note {
        public final int tick;          // 絕對開始時間 (tick)
        public final int pitch;         // MIDI 音高 (21..108)
        public final int velocity;      // MIDI 力度 (0..127)
        public final int durationTicks; // 持續時間 (tick)

        public Note(int tick, int pitch, int velocity, int durationTicks) {
            this.tick = tick;
            this.pitch = pitch;
            this.velocity = velocity;
            this.durationTicks = durationTicks;
        }

        public long startTimeMs() {
            return (long) tick * MS_PER_TICK;
        }

        public long durationMs() {
            return (long) durationTicks * MS_PER_TICK;
        }
    }

    /** 透過 HTTP 連線下載並解析曲庫（支援可選的 ETag 快取檢查） */
    public static MusicLibrary fetch(String url, String cachedEtag)
            throws IOException, InterruptedException {
        HttpClient client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .followRedirects(HttpClient.Redirect.NORMAL)
                .build();

        HttpRequest.Builder reqBuilder = HttpRequest.newBuilder()
                .uri(URI.create(url))
                .timeout(Duration.ofSeconds(30))
                .header("User-Agent", "JavaMusicApiClient/1.0")
                .GET();

        if (cachedEtag != null && !cachedEtag.isEmpty()) {
            reqBuilder.header("If-None-Match", cachedEtag);
        }

        HttpResponse<InputStream> response =
                client.send(reqBuilder.build(), HttpResponse.BodyHandlers.ofInputStream());

        if (response.statusCode() == 304) {
            return null; // 資料未變更，請改用本地快取
        }
        if (response.statusCode() != 200) {
            throw new IOException("HTTP 請求失敗，狀態碼: " + response.statusCode());
        }

        try (InputStream raw = response.body()) {
            return parseGzip(raw);
        }
    }

    /** 從任何 GZIP InputStream（網路或本地快取檔）解析曲庫 */
    public static MusicLibrary parseGzip(InputStream gzipStream) throws IOException {
        try (DataInputStream in = new DataInputStream(new GZIPInputStream(gzipStream))) {
            int categoryCount = in.readUnsignedByte();
            List<String> categories = new ArrayList<>(categoryCount);
            for (int i = 0; i < categoryCount; i++) {
                categories.add(readString8(in));
            }

            int songCount = in.readUnsignedShort();
            List<Song> songs = new ArrayList<>(songCount);
            for (int i = 0; i < songCount; i++) {
                String title = readString8(in);

                int catCount = in.readUnsignedByte();
                List<String> songCats = new ArrayList<>(catCount);
                for (int c = 0; c < catCount; c++) {
                    int catIdx = in.readUnsignedByte();
                    songCats.add(categories.get(catIdx));
                }

                int versionCount = in.readUnsignedByte();
                List<SongVersion> versions = new ArrayList<>(versionCount);
                for (int v = 0; v < versionCount; v++) {
                    String versionName = readString8(in);
                    int formatFlag = in.readUnsignedByte();
                    int dataLen = in.readInt();
                    byte[] payload = new byte[dataLen];
                    in.readFully(payload);

                    List<Note> notes = parseNotes(payload);
                    versions.add(new SongVersion(versionName, formatFlag, notes));
                }

                songs.add(new Song(title, songCats, versions));
            }

            return new MusicLibrary(categories, songs);
        }
    }

    private static String readString8(DataInputStream in) throws IOException {
        int len = in.readUnsignedByte();
        byte[] bytes = new byte[len];
        in.readFully(bytes);
        return new String(bytes, StandardCharsets.UTF_8);
    }

    private static List<Note> parseNotes(byte[] payload) throws IOException {
        List<Note> notes = new ArrayList<>();
        ByteArrayInputStream bais = new ByteArrayInputStream(payload);
        int currentTick = 0;
        while (bais.available() > 0) {
            int deltaTicks = readVarInt(bais);
            int pitch = bais.read();
            int velocity = bais.read();
            if (pitch < 0 || velocity < 0) {
                throw new EOFException("音符資料不完整");
            }
            int durationTicks = readVarInt(bais);
            currentTick += deltaTicks;
            notes.add(new Note(currentTick, pitch, velocity, durationTicks));
        }
        return notes;
    }

    private static int readVarInt(InputStream in) throws IOException {
        int result = 0;
        int shift = 0;
        while (true) {
            int b = in.read();
            if (b < 0) {
                throw new EOFException("VarInt 讀取中意外到達結尾");
            }
            result |= (b & 0x7F) << shift;
            if ((b & 0x80) == 0) {
                return result;
            }
            shift += 7;
            if (shift > 35) {
                throw new IOException("VarInt 超過合法長度");
            }
        }
    }

    public static void main(String[] args) throws Exception {
        MusicLibrary lib = fetch(RAW_URL, null);
        System.out.printf("載入成功：%d 個分類、%d 首曲目%n",
                lib.categories.size(), lib.songs.size());

        // 印出前 5 首曲目摘要
        for (int i = 0; i < Math.min(5, lib.songs.size()); i++) {
            Song s = lib.songs.get(i);
            System.out.printf("- %s %s (%d 個版本)%n", s.title, s.categories, s.versions.size());
            for (SongVersion v : s.versions) {
                System.out.printf("    * [%s] %d 顆音符%n", v.name, v.notes.size());
            }
        }
    }
}
```

執行方式：
```bash
javac JavaMusicApiClient.java
java JavaMusicApiClient
```

---

## 5. 其他語言快速連線範例（直接解析二進位檔）

### 5.1 Python（3.8+，僅用標準函式庫）

```python
import gzip
import struct
import urllib.request

URL = "https://raw.githubusercontent.com/chensc1129/java-music-api/main/songs_java.bin.gz"


def read_varint(buf: bytes, pos: int):
    res, shift = 0, 0
    while True:
        b = buf[pos]
        pos += 1
        res |= (b & 0x7F) << shift
        if not (b & 0x80):
            return res, pos
        shift += 7


def parse_music_bin(raw_bytes: bytes):
    pos = 0

    def read_u8():
        nonlocal pos
        v = raw_bytes[pos]
        pos += 1
        return v

    def read_str8():
        nonlocal pos
        n = read_u8()
        s = raw_bytes[pos : pos + n].decode("utf-8")
        pos += n
        return s

    categories = [read_str8() for _ in range(read_u8())]
    song_count = struct.unpack_from(">H", raw_bytes, pos)[0]
    pos += 2

    songs = []
    for _ in range(song_count):
        title = read_str8()
        song_cats = [categories[read_u8()] for _ in range(read_u8())]
        versions = []
        for _ in range(read_u8()):
            vname = read_str8()
            format_flag = read_u8()
            data_len = struct.unpack_from(">I", raw_bytes, pos)[0]
            pos += 4
            payload = raw_bytes[pos : pos + data_len]
            pos += data_len

            notes = []
            p, tick = 0, 0
            while p < data_len:
                dt, p = read_varint(payload, p)
                pitch, velocity = payload[p], payload[p + 1]
                p += 2
                dur, p = read_varint(payload, p)
                tick += dt
                notes.append({
                    "tick": tick,
                    "pitch": pitch,
                    "velocity": velocity,
                    "duration_ticks": dur,
                })
            versions.append({"name": vname, "format_flag": format_flag, "notes": notes})
        songs.append({"title": title, "categories": song_cats, "versions": versions})

    return {"categories": categories, "songs": songs}


if __name__ == "__main__":
    with urllib.request.urlopen(URL, timeout=30) as resp:
        data = gzip.decompress(resp.read())
    library = parse_music_bin(data)
    print(f"分類數: {len(library['categories'])}, 曲目數: {len(library['songs'])}")
    print("第一首:", library["songs"][0]["title"], "->", library["songs"][0]["categories"])
```

### 5.2 Node.js（18+，內建 `fetch` 與 `zlib`）

```javascript
import { gunzipSync } from "node:zlib";

const URL = "https://raw.githubusercontent.com/chensc1129/java-music-api/main/songs_java.bin.gz";

function readVarInt(buf, state) {
  let result = 0;
  let shift = 0;
  while (true) {
    const b = buf[state.offset++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return result;
    shift += 7;
  }
}

export function parseMusicBin(buf) {
  let offset = 0;
  const readU8 = () => buf[offset++];
  const readStr8 = () => {
    const len = readU8();
    const str = buf.subarray(offset, offset + len).toString("utf8");
    offset += len;
    return str;
  };

  const catCount = readU8();
  const categories = Array.from({ length: catCount }, () => readStr8());

  const songCount = buf.readUInt16BE(offset);
  offset += 2;

  const songs = [];
  for (let i = 0; i < songCount; i++) {
    const title = readStr8();
    const songCats = Array.from({ length: readU8() }, () => categories[readU8()]);
    const verCount = readU8();
    const versions = [];

    for (let v = 0; v < verCount; v++) {
      const name = readStr8();
      const formatFlag = readU8();
      const dataLen = buf.readUInt32BE(offset);
      offset += 4;

      const payload = buf.subarray(offset, offset + dataLen);
      offset += dataLen;

      const notes = [];
      const state = { offset: 0 };
      let tick = 0;
      while (state.offset < payload.length) {
        const dt = readVarInt(payload, state);
        const pitch = payload[state.offset++];
        const velocity = payload[state.offset++];
        const durationTicks = readVarInt(payload, state);
        tick += dt;
        notes.push({ tick, pitch, velocity, durationTicks });
      }
      versions.push({ name, formatFlag, notes });
    }
    songs.push({ title, categories: songCats, versions });
  }
  return { categories, songs };
}

const res = await fetch(URL);
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const gz = Buffer.from(await res.arrayBuffer());
const library = parseMusicBin(gunzipSync(gz));
console.log(`分類數: ${library.categories.length}, 曲目數: ${library.songs.length}`);
```

---

## 6. 檢查更新（選用）

如果不想每次啟動都直接下載整個 `.bin.gz`，可先查詢 `main` 分支最新 commit SHA，與上次快取的 SHA 比對後再決定是否更新：

```bash
curl -s https://api.github.com/repos/chensc1129/java-music-api/commits/main | jq -r '.sha'
```

或直接對下載 URL 發送 `HEAD` 請求比對 `ETag` 標頭：

```bash
curl -I https://raw.githubusercontent.com/chensc1129/java-music-api/main/songs_java.bin.gz
```
