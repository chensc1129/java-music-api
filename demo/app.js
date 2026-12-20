    import {
      createMusicClient,
      DEFAULT_BASE_URLS,
      DEFAULT_BINARY_URLS,
      LocalStorageCache,
      OTHER_ARTIST_LABEL,
    } from "../sdk/music-api.js";
    import { MusicPlayer } from "../sdk/piano-player.js";

    // 若同網域已有 ./api/v1/manifest.json（例如 GitHub Pages），優先使用同源端點並保留 CDN 備援
    const api = createMusicClient({
      baseUrls: [".", ...DEFAULT_BASE_URLS],
      binaryUrls: ["./songs_java.bin.gz", ...DEFAULT_BINARY_URLS],
      cache: new LocalStorageCache("java_music_demo:"),
    });

    const player = new MusicPlayer({
      volume: 0.85,
      reverbMix: 0.22,
      tone: 0.48,
      sustain: 0.45,
      backgroundRenderMode: localStorage.getItem("java_music_demo:bgRenderMode") === "1",
      mediaChannelAudioUrl: "./keepalive.mp3",
      artwork: [
        { src: "./icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "./icons/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
      onNextTrack: () => playNext(),
      onPreviousTrack: () => playPrev(),
    });

    // 行動端首次觸控即同步解鎖 iOS AudioSession(playback) 與 Web Audio 硬體輸出
    const unlockOnFirstGesture = () => {
      try {
        player.synth.unlockAudio?.();
      } catch {
        // 瀏覽器不支援 Web Audio 或手勢解鎖失敗時由後續播放按鈕重試
      }
    };
    window.addEventListener("touchend", unlockOnFirstGesture, { once: true, passive: true });
    window.addEventListener("pointerup", unlockOnFirstGesture, { once: true, passive: true });
    window.addEventListener("click", unlockOnFirstGesture, { once: true, passive: true });

    const el = {
      status: document.getElementById("status"),
      offlineBadge: document.getElementById("offlineBadge"),
      btnCache: document.getElementById("btnCache"),
      cacheDialog: document.getElementById("cacheDialog"),
      cacheLibStatus: document.getElementById("cacheLibStatus"),
      cacheSongsStatus: document.getElementById("cacheSongsStatus"),
      cacheSamplesStatus: document.getElementById("cacheSamplesStatus"),
      cacheStorageStatus: document.getElementById("cacheStorageStatus"),
      cacheProgressFill: document.getElementById("cacheProgressFill"),
      cacheProgressText: document.getElementById("cacheProgressText"),
      btnCacheAll: document.getElementById("btnCacheAll"),
      btnCheckUpdate: document.getElementById("btnCheckUpdate"),
      btnClearCache: document.getElementById("btnClearCache"),
      btnCloseCache: document.getElementById("btnCloseCache"),
      btnInstall: document.getElementById("btnInstall"),
      installedBadge: document.getElementById("installedBadge"),
      installDialog: document.getElementById("installDialog"),
      btnCloseInstall: document.getElementById("btnCloseInstall"),
      tabModeCategory: document.getElementById("tabModeCategory"),
      tabModeArtist: document.getElementById("tabModeArtist"),
      tabModePlaylist: document.getElementById("tabModePlaylist"),
      playlistBar: document.getElementById("playlistBar"),
      playlistList: document.getElementById("playlistList"),
      btnAddToPlaylist: document.getElementById("btnAddToPlaylist"),
      playlistDialog: document.getElementById("playlistDialog"),
      plDialogSongLabel: document.getElementById("plDialogSongLabel"),
      plPickerList: document.getElementById("plPickerList"),
      plNewNameInput: document.getElementById("plNewNameInput"),
      btnPlCreateAndAdd: document.getElementById("btnPlCreateAndAdd"),
      plPickerMsg: document.getElementById("plPickerMsg"),
      btnClosePlDialog: document.getElementById("btnClosePlDialog"),
      sharePlaylistDialog: document.getElementById("sharePlaylistDialog"),
      sharePlTitle: document.getElementById("sharePlTitle"),
      sharePlDesc: document.getElementById("sharePlDesc"),
      sharePlCode: document.getElementById("sharePlCode"),
      sharePlMsg: document.getElementById("sharePlMsg"),
      btnCopyPlCode: document.getElementById("btnCopyPlCode"),
      btnCopyPlLink: document.getElementById("btnCopyPlLink"),
      btnImportPlCode: document.getElementById("btnImportPlCode"),
      btnCloseSharePl: document.getElementById("btnCloseSharePl"),
      search: document.getElementById("search"),
      category: document.getElementById("category"),
      artistBar: document.getElementById("artistBar"),
      btnArtistBack: document.getElementById("btnArtistBack"),
      artistActiveName: document.getElementById("artistActiveName"),
      btnArtistPlay: document.getElementById("btnArtistPlay"),
      songCount: document.getElementById("songCount"),
      artistGrid: document.getElementById("artistGrid"),
      songList: document.getElementById("songList"),
      nowTitle: document.getElementById("nowTitle"),
      nowSub: document.getElementById("nowSub"),
      channelBadge: document.getElementById("channelBadge"),
      sampleBadge: document.getElementById("sampleBadge"),
      versionSelect: document.getElementById("versionSelect"),
      roll: document.getElementById("roll"),
      seek: document.getElementById("seek"),
      timeCurrent: document.getElementById("timeCurrent"),
      timeTotal: document.getElementById("timeTotal"),
      btnPrev: document.getElementById("btnPrev"),
      btnPlay: document.getElementById("btnPlay"),
      btnPause: document.getElementById("btnPause"),
      btnStop: document.getElementById("btnStop"),
      btnNext: document.getElementById("btnNext"),
      btnAutoMode: document.getElementById("btnAutoMode"),
      btnShuffle: document.getElementById("btnShuffle"),
      btnBgMode: document.getElementById("btnBgMode"),
      btnRandomNow: document.getElementById("btnRandomNow"),
      tempo: document.getElementById("tempo"),
      tempoVal: document.getElementById("tempoVal"),
      transpose: document.getElementById("transpose"),
      transposeVal: document.getElementById("transposeVal"),
      tone: document.getElementById("tone"),
      toneVal: document.getElementById("toneVal"),
      sustain: document.getElementById("sustain"),
      sustainVal: document.getElementById("sustainVal"),
      volume: document.getElementById("volume"),
      volumeVal: document.getElementById("volumeVal"),
      reverb: document.getElementById("reverb"),
      reverbVal: document.getElementById("reverbVal"),
    };

    const BLACK_OFFSETS = new Set([1, 3, 6, 8, 10]);
    const isBlack = (midi) => BLACK_OFFSETS.has(midi % 12);

    // 建立 88 鍵真實鋼琴幾何對照表 (MIDI 21..108)
    // 每個白鍵與黑鍵皆擁有 100% 互不重疊的獨立音軌（C..E 5音平分 3 白鍵寬、F..B 7音平分 4 白鍵寬），
    // 徹底消除半音（黑鍵）與相鄰全音（白鍵）同時出現時音符條重疊卡在一起的問題。
    const whiteKeys = [];
    for (let m = 21; m <= 108; m++) {
      if (!isBlack(m)) whiteKeys.push(m);
    }
    const keyGeom = new Map();
    function computeKeyGeom(width) {
      keyGeom.clear();
      const whiteW = width / whiteKeys.length;
      let wIdx = 0;

      for (let m = 21; m <= 108; m++) {
        const black = isBlack(m);
        let laneX;
        let laneW;

        if (m === 21) {
          // A0
          laneX = 0;
          laneW = 0.7 * whiteW;
        } else if (m === 22) {
          // A#0（居中跨在 A0 / B0 接縫上）
          laneX = 0.7 * whiteW;
          laneW = 0.6 * whiteW;
        } else if (m === 23) {
          // B0
          laneX = 1.3 * whiteW;
          laneW = 0.7 * whiteW;
        } else if (m === 108) {
          // C8（最右側單獨白鍵）
          laneX = 51.2 * whiteW;
          laneW = 0.6 * whiteW;
        } else {
          const oct = Math.floor(m / 12) - 1; // C1=24 -> oct=1
          const semi = m % 12;
          const octStartWhite = 2 + (oct - 1) * 7;
          if (semi <= 4) {
            // C, C#, D, D#, E（3 白鍵平分 5 個獨立音軌）
            const slotW = (3 / 5) * whiteW;
            laneX = octStartWhite * whiteW + semi * slotW;
            laneW = slotW;
          } else {
            // F, F#, G, G#, A, A#, B（4 白鍵平分 7 個獨立音軌）
            const slotW = (4 / 7) * whiteW;
            laneX = (octStartWhite + 3) * whiteW + (semi - 5) * slotW;
            laneW = slotW;
          }
        }

        if (!black) {
          keyGeom.set(m, {
            x: wIdx * whiteW,
            w: whiteW,
            laneX,
            laneW,
            black: false,
          });
          wIdx += 1;
        } else {
          keyGeom.set(m, {
            x: laneX,
            w: laneW,
            laneX,
            laneW,
            black: true,
          });
        }
      }
    }

    // 多風格主題設定（同步控制頁面色彩、狀態列 theme-color 與即時鋼琴捲簾 Canvas 配色）
    const THEME_STORAGE_KEY = "java_music_demo:theme";
    const THEME_CONFIGS = {
      obsidian: {
        label: "黑曜石",
        metaColor: "#0a0b0f",
        dotPrimary: "#0a0b0f",
        dotAccent: "#e0b973",
        canvas: {
          bgTop: "#07080d",
          bgMid: "#0b0e16",
          bgBot: "#111623",
          kbBg: "#080a0f",
          gridStroke: "rgba(255, 255, 255, 0.055)",
          octLabel: "rgba(224, 185, 115, 0.36)",
          whiteHue: 214,
          whiteSat: 88,
          blackHue: 164,
          blackSat: 78,
          noteLightIdle: 47,
          noteLightActive: 66,
          noteStrokeIdle: "rgba(6, 8, 14, 0.85)",
          noteStrokeActive: "rgba(255, 248, 232, 0.72)",
          whiteGlow: "rgba(224, 185, 115, 0.56)",
          blackGlow: "rgba(56, 217, 169, 0.56)",
          railTop: "rgba(224, 185, 115, 0.34)",
          railBot: "rgba(110, 32, 32, 0.68)",
          whiteKeyStroke: "rgba(18, 22, 32, 0.65)",
          whiteActiveTop: "#70a8ff",
          whiteActiveBot: "#3b7ae8",
          blackActiveTop: "#5ef0c3",
          blackActiveBot: "#1ca880",
        },
      },
      ivory: {
        label: "象牙琴房",
        metaColor: "#f3ede2",
        dotPrimary: "#f3ede2",
        dotAccent: "#a96a1c",
        canvas: {
          bgTop: "#ede5d7",
          bgMid: "#e4d9c6",
          bgBot: "#d9cab3",
          kbBg: "#c9baa3",
          gridStroke: "rgba(62, 43, 24, 0.11)",
          octLabel: "rgba(130, 82, 22, 0.62)",
          whiteHue: 216,
          whiteSat: 72,
          blackHue: 165,
          blackSat: 66,
          noteLightIdle: 44,
          noteLightActive: 54,
          noteStrokeIdle: "rgba(42, 31, 19, 0.45)",
          noteStrokeActive: "rgba(255, 252, 244, 0.92)",
          whiteGlow: "rgba(184, 118, 34, 0.55)",
          blackGlow: "rgba(21, 138, 108, 0.52)",
          railTop: "rgba(169, 106, 28, 0.48)",
          railBot: "rgba(122, 34, 34, 0.78)",
          whiteKeyStroke: "rgba(68, 52, 34, 0.45)",
          whiteActiveTop: "#4f8ae0",
          whiteActiveBot: "#2a60b5",
          blackActiveTop: "#2eb892",
          blackActiveBot: "#127d60",
        },
      },
      nordic: {
        label: "北歐冰藍",
        metaColor: "#071019",
        dotPrimary: "#071019",
        dotAccent: "#5cc8ff",
        canvas: {
          bgTop: "#050c14",
          bgMid: "#091523",
          bgBot: "#0f2136",
          kbBg: "#060d16",
          gridStroke: "rgba(164, 216, 255, 0.065)",
          octLabel: "rgba(92, 200, 255, 0.42)",
          whiteHue: 199,
          whiteSat: 90,
          blackHue: 162,
          blackSat: 80,
          noteLightIdle: 48,
          noteLightActive: 68,
          noteStrokeIdle: "rgba(4, 10, 18, 0.85)",
          noteStrokeActive: "rgba(224, 246, 255, 0.78)",
          whiteGlow: "rgba(92, 200, 255, 0.58)",
          blackGlow: "rgba(62, 229, 197, 0.58)",
          railTop: "rgba(92, 200, 255, 0.36)",
          railBot: "rgba(22, 68, 106, 0.72)",
          whiteKeyStroke: "rgba(12, 24, 38, 0.65)",
          whiteActiveTop: "#7cd8ff",
          whiteActiveBot: "#2a96db",
          blackActiveTop: "#64f2d6",
          blackActiveBot: "#18a88b",
        },
      },
      sakura: {
        label: "暮櫻和室",
        metaColor: "#120d11",
        dotPrimary: "#1b141a",
        dotAccent: "#f09ab4",
        canvas: {
          bgTop: "#0c080c",
          bgMid: "#150e15",
          bgBot: "#211520",
          kbBg: "#0d090d",
          gridStroke: "rgba(255, 216, 230, 0.06)",
          octLabel: "rgba(240, 154, 180, 0.42)",
          whiteHue: 342,
          whiteSat: 82,
          blackHue: 38,
          blackSat: 86,
          noteLightIdle: 52,
          noteLightActive: 70,
          noteStrokeIdle: "rgba(14, 7, 12, 0.85)",
          noteStrokeActive: "rgba(255, 242, 246, 0.78)",
          whiteGlow: "rgba(240, 154, 180, 0.58)",
          blackGlow: "rgba(240, 196, 118, 0.58)",
          railTop: "rgba(240, 154, 180, 0.36)",
          railBot: "rgba(116, 36, 62, 0.72)",
          whiteKeyStroke: "rgba(26, 16, 24, 0.65)",
          whiteActiveTop: "#f9adc5",
          whiteActiveBot: "#d16286",
          blackActiveTop: "#f9d68e",
          blackActiveBot: "#c78e34",
        },
      },
      emerald: {
        label: "翡翠爵士",
        metaColor: "#07100c",
        dotPrimary: "#07100c",
        dotAccent: "#3ad49b",
        canvas: {
          bgTop: "#050b08",
          bgMid: "#091510",
          bgBot: "#10231b",
          kbBg: "#060c09",
          gridStroke: "rgba(184, 240, 214, 0.06)",
          octLabel: "rgba(228, 186, 108, 0.42)",
          whiteHue: 41,
          whiteSat: 82,
          blackHue: 158,
          blackSat: 78,
          noteLightIdle: 49,
          noteLightActive: 68,
          noteStrokeIdle: "rgba(5, 12, 9, 0.85)",
          noteStrokeActive: "rgba(244, 255, 248, 0.78)",
          whiteGlow: "rgba(228, 186, 108, 0.58)",
          blackGlow: "rgba(58, 212, 155, 0.58)",
          railTop: "rgba(228, 186, 108, 0.36)",
          railBot: "rgba(22, 82, 58, 0.72)",
          whiteKeyStroke: "rgba(14, 26, 20, 0.65)",
          whiteActiveTop: "#f0cc80",
          whiteActiveBot: "#c4933b",
          blackActiveTop: "#62edb8",
          blackActiveBot: "#1da372",
        },
      },
    };

    const themeMenuEl = document.getElementById("themeMenu");
    const themeCurrentLabelEl = document.getElementById("themeCurrentLabel");
    const themeDotPrimaryEl = document.getElementById("themeDotPrimary");
    const themeDotAccentEl = document.getElementById("themeDotAccent");
    const themeOptionEls = [...document.querySelectorAll(".theme-option[data-theme-choice]")];
    const themeMetaEl = document.querySelector('meta[name="theme-color"]');

    let currentTheme =
      document.documentElement.dataset.theme && THEME_CONFIGS[document.documentElement.dataset.theme]
        ? document.documentElement.dataset.theme
        : "obsidian";

    function applyTheme(themeId, { persist = true, closeMenu = false } = {}) {
      const next = THEME_CONFIGS[themeId] ? themeId : "obsidian";
      const cfg = THEME_CONFIGS[next];
      currentTheme = next;
      document.documentElement.dataset.theme = next;
      if (themeMetaEl) themeMetaEl.setAttribute("content", cfg.metaColor);
      if (themeCurrentLabelEl) themeCurrentLabelEl.textContent = cfg.label;
      if (themeDotPrimaryEl) themeDotPrimaryEl.style.background = cfg.dotPrimary;
      if (themeDotAccentEl) themeDotAccentEl.style.background = cfg.dotAccent;

      for (const btn of themeOptionEls) {
        const isSelected = btn.dataset.themeChoice === next;
        btn.classList.toggle("active", isSelected);
        btn.setAttribute("aria-checked", String(isSelected));
      }
      if (persist) {
        try {
          localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          // 忽略 storage 配額不足或禁用例外
        }
      }
      if (closeMenu && themeMenuEl) {
        themeMenuEl.open = false;
      }
    }

    for (const btn of themeOptionEls) {
      btn.addEventListener("click", () => {
        applyTheme(btn.dataset.themeChoice, { persist: true, closeMenu: true });
      });
    }
    applyTheme(currentTheme, { persist: false, closeMenu: false });

    let currentSongDetail = null;
    let selectedSongId = null;
    let manualKeys = new Set();
    let isSeeking = false;

    function formatMs(ms) {
      const s = Math.max(0, Math.floor(ms / 1000));
      const m = Math.floor(s / 60);
      const r = s % 60;
      return `${m}:${String(r).padStart(2, "0")}`;
    }

    function syncRangeFill(inputEl) {
      if (!inputEl) return;
      const min = Number(inputEl.min || 0);
      const max = Number(inputEl.max || 100);
      const val = Number(inputEl.value || 0);
      const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
      inputEl.style.setProperty("--pct", `${Math.max(0, Math.min(100, pct)).toFixed(2)}%`);
    }

    // Canvas 繪製即時瀑布流鋼琴捲簾 + 88 鍵立體鍵盤
    function drawLoop() {
      if (document.hidden) {
        requestAnimationFrame(drawLoop);
        return;
      }
      const canvas = el.roll;
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(300, Math.floor(rect.width * dpr));
      const h = Math.max(220, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const ctx = canvas.getContext("2d");
      const pal = (THEME_CONFIGS[currentTheme] ?? THEME_CONFIGS.obsidian).canvas;
      computeKeyGeom(w);

      const kbHeight = Math.round(h * 0.24);
      const rollHeight = h - kbHeight;
      const windowMs = 2600; // 提前顯示 2.6 秒音符
      const pxPerMs = rollHeight / windowMs;

      // 主題對應之捲簾背景漸層
      const bgGrad = ctx.createLinearGradient(0, 0, 0, rollHeight);
      bgGrad.addColorStop(0, pal.bgTop);
      bgGrad.addColorStop(0.7, pal.bgMid);
      bgGrad.addColorStop(1, pal.bgBot);
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, rollHeight);
      ctx.fillStyle = pal.kbBg;
      ctx.fillRect(0, rollHeight, w, kbHeight);

      // 垂直八度格線與細緻 C2..C6 八度標示
      ctx.strokeStyle = pal.gridStroke;
      ctx.lineWidth = Math.max(1, dpr * 0.75);
      ctx.font = `${Math.round(9.5 * dpr)}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = pal.octLabel;
      ctx.textBaseline = "top";
      for (let m = 24; m <= 108; m += 12) {
        const g = keyGeom.get(m);
        if (g) {
          ctx.beginPath();
          ctx.moveTo(g.x, 0);
          ctx.lineTo(g.x, rollHeight);
          ctx.stroke();
          if (m >= 36 && m <= 84 && w >= 420 * dpr) {
            const octNum = Math.floor(m / 12) - 1;
            ctx.fillText(`C${octNum}`, g.x + 3 * dpr, 7 * dpr);
          }
        }
      }

      const state = player.getState();
      const nowMs = state.currentTimeMs;
      const notes = player.getNotes();
      const transpose = state.transpose;
      const activeMidi = new Set(manualKeys);

      // 繪製掉落音符塊（裁切於鍵盤上緣，白鍵與黑鍵各自使用獨立不重疊音軌）
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, rollHeight);
      ctx.clip();

      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        const endMs = n.startTimeMs + n.durationMs;
        if (endMs < nowMs - 80) continue;
        if (n.startTimeMs > nowMs + windowMs) break;

        const midi = Math.max(21, Math.min(108, n.pitch + transpose));
        const g = keyGeom.get(midi);
        if (!g) continue;

        const yBottom = rollHeight - (n.startTimeMs - nowMs) * pxPerMs;
        const yTop = rollHeight - (endMs - nowMs) * pxPerMs;
        const rawH = Math.max(4 * dpr, yBottom - yTop);
        const vGap = Math.min(2.2 * dpr, rawH * 0.25);
        const drawTop = yTop + vGap * 0.5;
        const drawH = Math.max(3.5 * dpr, rawH - vGap);

        const isActive = n.startTimeMs <= nowMs && endMs >= nowMs && state.status === "playing";
        if (isActive) activeMidi.add(midi);

        const padX = Math.max(0.85 * dpr, g.laneW * 0.09);
        const drawX = g.laneX + padX;
        const drawW = Math.max(2 * dpr, g.laneW - padX * 2);
        const radius = Math.min(3.5 * dpr, drawW * 0.42, drawH * 0.45);

        const hue = g.black ? pal.blackHue : pal.whiteHue;
        const sat = g.black ? pal.blackSat : pal.whiteSat;
        const baseL = isActive ? pal.noteLightActive : pal.noteLightIdle + (n.velocity / 127) * 14;
        const barGrad = ctx.createLinearGradient(drawX, drawTop, drawX, drawTop + drawH);
        barGrad.addColorStop(0, `hsl(${hue}, ${sat}%, ${Math.min(82, baseL + 10)}%)`);
        barGrad.addColorStop(1, `hsl(${hue}, ${sat}%, ${Math.max(30, baseL - 7)}%)`);
        ctx.fillStyle = barGrad;

        ctx.beginPath();
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(drawX, drawTop, drawW, drawH, radius);
        } else {
          ctx.rect(drawX, drawTop, drawW, drawH);
        }
        ctx.fill();

        ctx.strokeStyle = isActive ? pal.noteStrokeActive : pal.noteStrokeIdle;
        ctx.lineWidth = Math.max(1, dpr * 0.8);
        ctx.stroke();

        // 正在發聲的音符在琴鍵交界處加上柔和光暈
        if (isActive) {
          const cx = drawX + drawW * 0.5;
          const glowR = Math.max(10 * dpr, g.laneW * 1.4);
          const glow = ctx.createRadialGradient(cx, rollHeight, 1, cx, rollHeight, glowR);
          glow.addColorStop(0, g.black ? pal.blackGlow : pal.whiteGlow);
          glow.addColorStop(1, "rgba(0, 0, 0, 0)");
          ctx.fillStyle = glow;
          ctx.fillRect(cx - glowR, rollHeight - glowR, glowR * 2, glowR);
        }
      }
      ctx.restore();

      // 琴鍵絨布壓條（隨風格連動，還原真實平台鋼琴細節）
      const railH = Math.max(2 * dpr, 2.5);
      const railGrad = ctx.createLinearGradient(0, rollHeight - railH, 0, rollHeight);
      railGrad.addColorStop(0, pal.railTop);
      railGrad.addColorStop(1, pal.railBot);
      ctx.fillStyle = railGrad;
      ctx.fillRect(0, rollHeight - railH, w, railH);

      // 繪製立體象牙白鍵
      const whiteGrad = ctx.createLinearGradient(0, rollHeight, 0, h);
      whiteGrad.addColorStop(0, "#e6e2d8");
      whiteGrad.addColorStop(0.14, "#faf8f3");
      whiteGrad.addColorStop(0.88, "#f0ece3");
      whiteGrad.addColorStop(1, "#d5d0c4");

      const whiteActiveGrad = ctx.createLinearGradient(0, rollHeight, 0, h);
      whiteActiveGrad.addColorStop(0, pal.whiteActiveTop);
      whiteActiveGrad.addColorStop(1, pal.whiteActiveBot);

      for (let m = 21; m <= 108; m++) {
        const g = keyGeom.get(m);
        if (g.black) continue;
        const active = activeMidi.has(m);
        ctx.fillStyle = active ? whiteActiveGrad : whiteGrad;
        ctx.fillRect(g.x + 0.5, rollHeight, Math.max(1, g.w - 1), kbHeight);
        ctx.strokeStyle = pal.whiteKeyStroke;
        ctx.lineWidth = Math.max(1, dpr * 0.65);
        ctx.strokeRect(g.x + 0.5, rollHeight, Math.max(1, g.w - 1), kbHeight);
      }

      // 繪製立體烏木黑鍵（與黑鍵掉落音軌 1:1 精準對齊）
      const blackH = kbHeight * 0.61;
      const blackGrad = ctx.createLinearGradient(0, rollHeight, 0, rollHeight + blackH);
      blackGrad.addColorStop(0, "#242834");
      blackGrad.addColorStop(0.78, "#101218");
      blackGrad.addColorStop(1, "#07080c");

      const blackActiveGrad = ctx.createLinearGradient(0, rollHeight, 0, rollHeight + blackH);
      blackActiveGrad.addColorStop(0, pal.blackActiveTop);
      blackActiveGrad.addColorStop(1, pal.blackActiveBot);

      for (let m = 21; m <= 108; m++) {
        const g = keyGeom.get(m);
        if (!g.black) continue;
        const active = activeMidi.has(m);
        ctx.fillStyle = active ? blackActiveGrad : blackGrad;
        ctx.fillRect(g.x, rollHeight, g.w, blackH);
        if (!active && g.w > 3 * dpr) {
          ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
          ctx.fillRect(g.x + 1, rollHeight + blackH - Math.max(2, 3 * dpr), Math.max(1, g.w - 2), Math.max(1, 1.5 * dpr));
        }
        ctx.strokeStyle = "#05060a";
        ctx.lineWidth = Math.max(1, dpr * 0.75);
        ctx.strokeRect(g.x, rollHeight, g.w, blackH);
      }

      if (!isSeeking && state.durationMs > 0) {
        el.seek.value = String(Math.round((nowMs / state.durationMs) * 1000));
        syncRangeFill(el.seek);
        el.timeCurrent.textContent = formatMs(nowMs);
      }

      requestAnimationFrame(drawLoop);
    }

    // 允許滑鼠／觸控點擊底部鋼琴鍵試聽
    el.roll.addEventListener("pointerdown", async (ev) => {
      const rect = el.roll.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const x = (ev.clientX - rect.left) * dpr;
      const y = (ev.clientY - rect.top) * dpr;
      const kbHeight = Math.round(el.roll.height * 0.24);
      const kbY = el.roll.height - kbHeight;
      if (y < kbY) return;

      let hitMidi = null;
      // 先檢查黑鍵（在上層）
      if (y <= kbY + kbHeight * 0.61) {
        for (let m = 21; m <= 108; m++) {
          const g = keyGeom.get(m);
          if (g?.black && x >= g.x && x <= g.x + g.w) { hitMidi = m; break; }
        }
      }
      if (hitMidi === null) {
        for (let m = 21; m <= 108; m++) {
          const g = keyGeom.get(m);
          if (g && !g.black && x >= g.x && x <= g.x + g.w) { hitMidi = m; break; }
        }
      }
      if (hitMidi !== null) {
        player.synth.unlockAudio?.();
        await player.synth.resume();
        player.synth.triggerNote({ pitch: hitMidi, velocity: 96, durationSec: 0.65 });
        manualKeys.add(hitMidi);
        setTimeout(() => manualKeys.delete(hitMidi), 220);
      }
    });

    const AUTO_MODES = ["all", "one", "off"]; // all=自動連播, one=單曲循環, off=播完停止
    let autoMode = localStorage.getItem("java_music_demo:autoMode") || "all";
    if (!AUTO_MODES.includes(autoMode)) autoMode = "all";
    let shuffleEnabled = localStorage.getItem("java_music_demo:shuffle") === "1";
    let bgRenderEnabled = localStorage.getItem("java_music_demo:bgRenderMode") === "1";
    const playHistory = [];
    let shuffleBag = [];

    function syncPlaybackModeButtons() {
      const modeLabels = {
        all: "🔁 自動連播",
        one: "🔂 單曲循環",
        off: "⏹ 播完停止",
      };
      el.btnAutoMode.textContent = modeLabels[autoMode];
      el.btnAutoMode.classList.toggle("active", autoMode !== "off");

      el.btnShuffle.textContent = shuffleEnabled ? "🔀 隨機播放：開" : "🔀 隨機播放：關";
      el.btnShuffle.classList.toggle("active", shuffleEnabled);

      if (el.btnBgMode) {
        const rs = player.backgroundRenderStatus;
        if (!bgRenderEnabled) {
          el.btnBgMode.textContent = "🎧 背景播放：關";
        } else if (rs === "rendering") {
          const pct = Math.round((player.backgroundRenderProgress ?? 0) * 100);
          el.btnBgMode.textContent = pct > 0 ? `🎧 背景播放：等待中 ${pct}%` : "🎧 背景播放：等待中…";
        } else if (rs === "error") {
          el.btnBgMode.textContent = "🎧 背景播放：重試";
        } else {
          el.btnBgMode.textContent = "🎧 背景播放：開";
        }
        el.btnBgMode.classList.toggle("active", bgRenderEnabled);
      }
    }
    syncPlaybackModeButtons();

    function syncChannelBadge() {
      const s = player.getState();
      const mc = player.synth.mediaChannelActive;
      const isPlaying = s.status === "playing";
      const ctxBlocked =
        isPlaying &&
        mc?.contextState &&
        mc.contextState !== "running" &&
        mc.contextState !== "uninitialized";

      if (isPlaying && player.backgroundAudioActive) {
        el.channelBadge.classList.add("active");
        el.channelBadge.textContent = "🎧 原生背景音訊播放中";
        el.channelBadge.style.cursor = "default";
        return;
      }

      if (player.backgroundRenderStatus === "rendering") {
        if (mc?.active || player.backgroundKeepaliveActive) {
          el.channelBadge.classList.add("active");
          el.channelBadge.textContent = "⏳ 等待中（媒體通道保持中）";
        } else {
          el.channelBadge.classList.remove("active");
          el.channelBadge.textContent = "⏳ 等待中";
        }
        el.channelBadge.style.cursor = "default";
        return;
      }

      if (ctxBlocked) {
        el.channelBadge.classList.remove("active");
        el.channelBadge.textContent = "🔇 點此啟用手機聲音";
        el.channelBadge.style.cursor = "pointer";
        return;
      }

      if (isPlaying && mc?.active) {
        el.channelBadge.classList.add("active");
        el.channelBadge.textContent = "🎵 系統媒體通道使用中";
        el.channelBadge.style.cursor = "default";
      } else if (isPlaying) {
        el.channelBadge.classList.remove("active");
        el.channelBadge.textContent = "🔊 播放中（點此啟用媒體通道）";
        el.channelBadge.style.cursor = "pointer";
      } else {
        el.channelBadge.classList.remove("active");
        el.channelBadge.textContent = "🔊 媒體通道：待命";
        el.channelBadge.style.cursor = "default";
      }
    }

    el.channelBadge.addEventListener("click", () => {
      player.unlockMediaChannel();
      const p = player.synth.resume?.();
      if (p && typeof p.then === "function") p.then(syncChannelBadge).catch(() => {});
      syncChannelBadge();
    });
    player.synth.addEventListener("channelstatechange", syncChannelBadge);
    player.synth.addEventListener("contextstatechange", syncChannelBadge);

    function syncButtons() {
      const s = player.getState();
      const loaded = s.status !== "idle";
      const isRendering = player.backgroundRenderStatus === "rendering";
      const hasSongs = cachedSongs.length > 0;
      el.btnPlay.textContent = isRendering ? "⏳ 等待中" : "▶ 播放";
      el.btnPlay.disabled = !loaded || s.status === "playing" || isRendering;
      el.btnPause.disabled = s.status !== "playing";
      el.btnStop.disabled = !loaded || (s.status === "ready" && s.currentTimeMs === 0);
      el.btnPrev.disabled = !hasSongs;
      el.btnNext.disabled = !hasSongs;
      el.btnRandomNow.disabled = !hasSongs;
      el.seek.disabled = !loaded;
      el.timeTotal.textContent = formatMs(s.durationMs);
      syncChannelBadge();
    }

    function pickNextSongId({ random = shuffleEnabled } = {}) {
      if (!cachedSongs.length) return null;
      if (cachedSongs.length === 1) return cachedSongs[0].id;

      if (random) {
        const poolIds = new Set(cachedSongs.map((s) => s.id));
        shuffleBag = shuffleBag.filter((id) => poolIds.has(id) && id !== selectedSongId);
        if (shuffleBag.length === 0) {
          shuffleBag = cachedSongs.map((s) => s.id).filter((id) => id !== selectedSongId);
          for (let i = shuffleBag.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffleBag[i], shuffleBag[j]] = [shuffleBag[j], shuffleBag[i]];
          }
        }
        return shuffleBag.pop() ?? cachedSongs[0].id;
      }

      const curIdx = cachedSongs.findIndex((s) => s.id === selectedSongId);
      const nextIdx = curIdx >= 0 ? (curIdx + 1) % cachedSongs.length : 0;
      return cachedSongs[nextIdx].id;
    }

    let currentVersionIndex = 0;
    let queuedNextChoice = null; // { id, versionIndex, randomVersion }
    let prerenderTimer = null;
    let prerenderedKey = null;

    function clearNextTrackPrerender() {
      if (prerenderTimer !== null) {
        clearTimeout(prerenderTimer);
        prerenderTimer = null;
      }
    }

    function resolveNextTrackChoice({ random = shuffleEnabled, consume = true } = {}) {
      if (queuedNextChoice && cachedSongs.some((s) => s.id === queuedNextChoice.id) && queuedNextChoice.id !== selectedSongId) {
        const picked = queuedNextChoice;
        if (consume) queuedNextChoice = null;
        return picked;
      }
      const nextId = pickNextSongId({ random });
      if (!nextId) return null;
      let versionIndex = null;
      let randomVersion = random;
      if (browseMode === "playlist" && selectedPlaylistId) {
        const activePl = playlists.find((p) => p.id === selectedPlaylistId);
        const plItem = activePl?.items.find((x) => x.id === nextId);
        if (plItem?.v) {
          const songMeta = allIndexSongs.find((s) => s.id === nextId);
          const vIdx = (songMeta?.versions ?? []).findIndex((v) => v.name === plItem.v);
          if (vIdx >= 0) {
            versionIndex = vIdx;
            randomVersion = false;
          }
        }
      }
      if (versionIndex === null && randomVersion) {
        const songMeta = allIndexSongs.find((s) => s.id === nextId);
        const verCount = songMeta?.versions?.length ?? 1;
        versionIndex = verCount > 1 ? Math.floor(Math.random() * verCount) : 0;
        randomVersion = false;
      }
      const choice = { id: nextId, versionIndex: versionIndex ?? 0, randomVersion };
      if (!consume) queuedNextChoice = choice;
      return choice;
    }

    function scheduleNextTrackPrerender() {
      clearNextTrackPrerender();
      if (!bgRenderEnabled || autoMode !== "all" || cachedSongs.length < 2) return;
      const state = player.getState();
      if (state.status !== "playing") return;
      const remainingMs = Math.max(0, state.durationMs - state.currentTimeMs);
      // 歌曲開播約 3 秒後或進入最後 25 秒時，提前在背景預編譯下一首以達成零等待連播
      const delayMs = remainingMs <= 25000 ? 400 : Math.min(3500, Math.max(1000, remainingMs - 20000));
      prerenderTimer = setTimeout(async () => {
        prerenderTimer = null;
        if (!bgRenderEnabled || autoMode !== "all" || player.getState().status !== "playing") return;
        const choice = resolveNextTrackChoice({ random: shuffleEnabled, consume: false });
        if (!choice) return;
        const cacheTag = `${selectedSongId}->${choice.id}:${choice.versionIndex}`;
        if (prerenderedKey === cacheTag) return;
        try {
          const detail = await api.getSong(choice.id);
          if (!bgRenderEnabled || autoMode !== "all") return;
          prerenderedKey = cacheTag;
          await player.prerenderSong(detail, choice.versionIndex);
        } catch {
          // 預渲染失敗不影響目前播放，換歌時會自動補渲染
        }
      }, delayMs);
    }

    async function playNext({ random = shuffleEnabled } = {}) {
      clearNextTrackPrerender();
      const choice = resolveNextTrackChoice({ random, consume: true });
      if (!choice) return;
      await selectSong(choice.id, true, {
        randomVersion: choice.randomVersion,
        versionIndex: choice.versionIndex,
      });
    }

    async function playPrev() {
      if (!cachedSongs.length) return;
      while (playHistory.length > 0) {
        const prev = playHistory.pop();
        if (prev?.id && prev.id !== selectedSongId && cachedSongs.some((s) => s.id === prev.id)) {
          await selectSong(prev.id, true, { recordHistory: false, versionIndex: prev.verIdx });
          return;
        }
      }
      const curIdx = cachedSongs.findIndex((s) => s.id === selectedSongId);
      const prevIdx = curIdx > 0 ? curIdx - 1 : cachedSongs.length - 1;
      await selectSong(cachedSongs[prevIdx].id, true, { recordHistory: false });
    }

    player.addEventListener("statechange", (ev) => {
      syncButtons();
      if (ev.detail?.status === "playing") {
        scheduleNextTrackPrerender();
      } else if (ev.detail?.status === "paused" || ev.detail?.status === "idle") {
        clearNextTrackPrerender();
      }
    });
    player.addEventListener("ended", async () => {
      syncButtons();
      if (autoMode === "one") {
        await player.seek(0);
        await player.play();
      } else if (autoMode === "all") {
        await playNext();
      } else {
        player.releaseMediaChannel();
        syncChannelBadge();
      }
    });

    let selectionToken = 0;
    async function selectSong(
      id,
      autoPlay = false,
      { recordHistory = true, randomVersion = false, versionIndex = null } = {}
    ) {
      const token = ++selectionToken;
      const isSameSong = selectedSongId === id;
      const prevVerIdx = currentVersionIndex;
      if (recordHistory && selectedSongId && !isSameSong) {
        playHistory.push({ id: selectedSongId, verIdx: prevVerIdx });
        if (playHistory.length > 50) playHistory.shift();
      }
      selectedSongId = id;
      el.nowTitle.textContent = "載入音符中...";

      try {
        const detail = await api.getSong(id);
        if (token !== selectionToken) return;
        currentSongDetail = detail;

        el.versionSelect.innerHTML = "";
        currentSongDetail.versions.forEach((v, idx) => {
          const opt = document.createElement("option");
          opt.value = String(idx);
          opt.textContent = `${v.name} (${v.noteCount} 音符 · ${formatMs(v.durationMs)})`;
          el.versionSelect.appendChild(opt);
        });

        const verCount = currentSongDetail.versions.length;
        let targetVerIdx = 0;
        if (typeof versionIndex === "number" && versionIndex >= 0 && versionIndex < verCount) {
          targetVerIdx = versionIndex;
        } else if (randomVersion && verCount > 1) {
          targetVerIdx = Math.floor(Math.random() * verCount);
          if (isSameSong && targetVerIdx === prevVerIdx) {
            targetVerIdx = (targetVerIdx + 1 + Math.floor(Math.random() * (verCount - 1))) % verCount;
          }
        }

        el.versionSelect.value = String(targetVerIdx);
        el.versionSelect.disabled = false;
      if (el.btnAddToPlaylist) el.btnAddToPlaylist.disabled = false;
        loadVersion(targetVerIdx, autoPlay);
      } catch (err) {
        if (token === selectionToken) {
          el.nowTitle.textContent = "載入曲目失敗";
          el.nowSub.textContent = err?.message ?? String(err);
        }
        return;
      }

      if (!document.hidden) {
        syncActiveSongHighlight();
      }
    }

    function loadVersion(verIdx, autoPlay = false) {
      if (!currentSongDetail) return;
      currentVersionIndex = verIdx;
      el.versionSelect.value = String(verIdx);
      const state = player.load(currentSongDetail, verIdx, { keepMediaChannel: autoPlay });
      el.nowTitle.textContent = currentSongDetail.title;
      el.nowSub.textContent =
        `分類：${currentSongDetail.categories.join("、")} · 版本：${state.version.name} · ${state.version.noteCount} 顆音符`;
      el.seek.value = "0";
      el.timeCurrent.textContent = "0:00";
      syncButtons();
      queuedNextChoice = null;
      prerenderedKey = null;
      if (autoPlay) player.play();
    }

    // 歌手選擇模式：直接讀取 /api/v1/artists.json（離線／二進位降級時由 SDK 自動推導）
    const AVATAR_HUES = [212, 174, 196, 36, 152, 24, 224, 184];

    function artistAvatarStyle(name) {
      let hash = 0;
      for (let i = 0; i < name.length; i++) {
        hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
      }
      const hue = AVATAR_HUES[Math.abs(hash) % AVATAR_HUES.length];
      return `linear-gradient(135deg, hsl(${hue}, 58%, 40%), hsl(${hue}, 52%, 28%))`;
    }

    function artistMonogram(name) {
      if (name === OTHER_ARTIST_LABEL) return "♪";
      const trimmed = name.trim();
      if (/^[\x00-\x7F]+$/.test(trimmed)) {
        const parts = trimmed.split(/\s+/).filter(Boolean);
        return parts.length >= 2
          ? (parts[0][0] + parts[1][0]).toUpperCase()
          : trimmed.slice(0, 2).toUpperCase();
      }
      return trimmed.slice(0, 1);
    }

    let allIndexSongs = [];
    let artistDirectory = []; // [{ name, songs, isOther }]
    let browseMode = localStorage.getItem("java_music_demo:browseMode") === "artist" ? "artist" : "category";
    let selectedArtist = null;
    let cachedSongs = [];

    async function rebuildArtistDirectory() {
      const [index, artists] = await Promise.all([api.getIndex(), api.getArtists()]);
      allIndexSongs = index.songs ?? [];
      const songById = new Map(allIndexSongs.map((s) => [s.id, s]));

      artistDirectory = (artists ?? []).map((entry) => ({
        name: entry.name,
        isOther: Boolean(entry.isOther),
        songs: (entry.songs ?? []).map((s) => songById.get(s.id) ?? {
          ...s,
          categories: s.categories ?? [],
          versions: s.versions ?? [],
        }),
      }));

      if (selectedArtist && !artistDirectory.some((a) => a.name === selectedArtist)) {
        selectedArtist = null;
      }
    }


    // === 歌單管理（本地 localStorage 保存 + JMPL1 分享編碼） ===
    const PLAYLIST_STORAGE_KEY = "java_music_demo:playlists";
    let playlists = loadPlaylistsFromStorage();
    let selectedPlaylistId = null;

    function loadPlaylistsFromStorage() {
      try {
        const raw = localStorage.getItem(PLAYLIST_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(parsed)) return [];
        return parsed
          .filter((pl) => pl && typeof pl.name === "string" && Array.isArray(pl.items))
          .map((pl) => ({
            id: typeof pl.id === "string" ? pl.id : `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: pl.name.trim().slice(0, 40) || "未命名歌單",
            items: pl.items
              .map((it) => {
                if (typeof it === "string") return { id: it, v: "" };
                if (it && typeof it.id === "string") return { id: it.id, v: typeof it.v === "string" ? it.v : "" };
                return null;
              })
              .filter(Boolean),
            updatedAt: Number(pl.updatedAt) || Date.now(),
          }));
      } catch {
        return [];
      }
    }

    function savePlaylistsToStorage() {
      try {
        localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(playlists));
      } catch {
        // 忽略瀏覽器儲存空間已滿例外
      }
    }

    function createPlaylist(name) {
      const cleanName = String(name ?? "").trim().slice(0, 40) || `我的歌單 ${playlists.length + 1}`;
      const pl = {
        id: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: cleanName,
        items: [],
        updatedAt: Date.now(),
      };
      playlists.unshift(pl);
      savePlaylistsToStorage();
      return pl;
    }

    function encodePlaylistCode(pl) {
      const payload = {
        n: pl.name,
        s: pl.items.map((it) => (it.v ? [it.id, it.v] : it.id)),
      };
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      let bin = "";
      for (let i = 0; i < bytes.length; i += 1) {
        bin += String.fromCharCode(bytes[i]);
      }
      const b64url = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      return `JMPL1:${b64url}`;
    }

    function decodePlaylistCode(input) {
      let text = String(input ?? "").trim();
      const hashMatch = text.match(/#pl=(JMPL1:[A-Za-z0-9\-_]+)/);
      if (hashMatch) {
        text = hashMatch[1];
      }
      if (!text.startsWith("JMPL1:")) {
        throw new Error("無效的歌單編碼（必須以 JMPL1: 開頭）");
      }
      let b64 = text.slice(6).replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      if (!parsed || typeof parsed.n !== "string" || !Array.isArray(parsed.s)) {
        throw new Error("歌單編碼內容格式錯誤");
      }
      const items = [];
      const seen = new Set();
      for (const entry of parsed.s) {
        const id = Array.isArray(entry) ? entry[0] : entry;
        const v = Array.isArray(entry) && typeof entry[1] === "string" ? entry[1] : "";
        if (typeof id !== "string" || !id.trim()) continue;
        const key = `${id}|${v}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ id: id.trim(), v });
      }
      return {
        name: parsed.n.trim().slice(0, 40) || "匯入的歌單",
        items,
      };
    }

    function addSongToPlaylist(pl, songId, versionName = "") {
      if (!pl || !songId) return false;
      const v = typeof versionName === "string" ? versionName : "";
      if (pl.items.some((it) => it.id === songId && (it.v || "") === v)) {
        return false;
      }
      pl.items.push({ id: songId, v });
      pl.updatedAt = Date.now();
      savePlaylistsToStorage();
      return true;
    }

    function getCurrentVersionName() {
      const songMeta = allIndexSongs.find((s) => s.id === selectedSongId);
      const ver = songMeta?.versions?.[currentVersionIndex];
      return ver?.name ?? "";
    }

    async function copyTextSafe(text) {
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch {
          // Clipboard API 權限被拒或非安全來源時回退 execCommand("copy")
        }
      }
      try {
        el.sharePlCode.select();
        document.execCommand("copy");
        return true;
      } catch {
        return false;
      }
    }

    function openShareDialog(pl = null) {
      if (pl) {
        const code = encodePlaylistCode(pl);
        el.sharePlTitle.textContent = `📤 分享歌單：${pl.name}`;
        el.sharePlDesc.textContent = `共 ${pl.items.length} 首曲目，複製以下編碼或連結即可分享給他人匯入。`;
        el.sharePlCode.value = code;
        el.btnCopyPlCode.hidden = false;
        el.btnCopyPlLink.hidden = false;
      } else {
        el.sharePlTitle.textContent = "📥 匯入歌單編碼";
        el.sharePlDesc.textContent = "貼上以 JMPL1: 開頭的歌單分享編碼，或貼上包含 #pl=JMPL1:... 的分享連結。";
        el.sharePlCode.value = "";
        el.btnCopyPlCode.hidden = true;
        el.btnCopyPlLink.hidden = true;
      }
      el.sharePlMsg.textContent = "";
      el.sharePlaylistDialog.showModal();
    }

    function openAddToPlaylistDialog() {
      if (!selectedSongId) return;
      const songMeta = allIndexSongs.find((s) => s.id === selectedSongId);
      const verName = getCurrentVersionName();
      el.plDialogSongLabel.textContent = `${songMeta?.title ?? selectedSongId}${verName ? ` · ${verName}` : ""}`;
      el.plPickerMsg.textContent = "";
      el.plPickerList.innerHTML = "";
      if (!playlists.length) {
        const empty = document.createElement("div");
        empty.className = "song-meta";
        empty.textContent = "目前還沒有歌單，請在下方輸入名稱建立第一個歌單。";
        el.plPickerList.appendChild(empty);
      } else {
        for (const pl of playlists) {
          const already = pl.items.some((it) => it.id === selectedSongId && (it.v || "") === verName);
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "song-item" + (already ? " active" : "");
          btn.textContent = `${already ? "✓ " : "＋ "}${pl.name}（${pl.items.length} 首）`;
          btn.addEventListener("click", () => {
            const added = addSongToPlaylist(pl, selectedSongId, verName);
            el.plPickerMsg.textContent = added
              ? `已加入「${pl.name}」`
              : `「${pl.name}」裡已經有這首曲目了`;
            openAddToPlaylistDialog();
            if (browseMode === "playlist") renderSongList();
          });
          el.plPickerList.appendChild(btn);
        }
      }
      if (!el.playlistDialog.open) el.playlistDialog.showModal();
    }


    function playPlaylist(pl, { shuffle = false } = {}) {
      if (!pl || !pl.items.length) return;
      const songById = new Map(allIndexSongs.map((s) => [s.id, s]));
      const resolved = pl.items
        .map((it) => ({ it, song: songById.get(it.id) }))
        .filter((e) => e.song);
      if (!resolved.length) return;

      selectedPlaylistId = pl.id;
      browseMode = "playlist";
      localStorage.setItem("java_music_demo:browseMode", browseMode);
      if (shuffle) {
        shuffleEnabled = true;
        localStorage.setItem("java_music_demo:shuffle", "1");
        syncPlaybackModeButtons();
      }
      cachedSongs = resolved.map((e) => e.song);
      renderSongList();

      player.unlockMediaChannel();
      const idx = shuffle ? Math.floor(Math.random() * resolved.length) : 0;
      const { it, song } = resolved[idx];
      const vIdx = it.v
        ? (song.versions ?? []).findIndex((v) => v.name === it.v)
        : -1;
      selectSong(song.id, true, {
        randomVersion: shuffle && !it.v,
        versionIndex: vIdx >= 0 ? vIdx : null,
      });
    }

    function matchesSongQuery(song, q) {
      if (!q) return true;
      const needle = q.toLowerCase();
      if (song.title.toLowerCase().includes(needle)) return true;
      if ((song.categories ?? []).some((c) => c.toLowerCase().includes(needle))) return true;
      if ((song.versions ?? []).some((v) => v.name.toLowerCase().includes(needle))) return true;
      return false;
    }

    function renderSongItems(items) {
      el.songList.innerHTML = "";
      for (const s of items) {
        const btn = document.createElement("button");
        btn.className = "song-item" + (s.id === selectedSongId ? " active" : "");
        btn.dataset.songId = s.id;
        btn.type = "button";
        const t = document.createElement("span");
        t.className = "song-title";
        t.textContent = s.title;
        const m = document.createElement("span");
        m.className = "song-meta";
        m.textContent = `${s.categories.join(" / ")} · ${s.versions.map((v) => v.name).join(", ")}`;
        btn.append(t, m);
        btn.addEventListener("click", () => {
          player.unlockMediaChannel();
          selectSong(s.id, true);
        });
        el.songList.appendChild(btn);
        if (s.id === selectedSongId) {
          btn.scrollIntoView({ block: "nearest" });
        }
      }
    }

    function syncActiveSongHighlight() {
      const nodes = el.songList.querySelectorAll(".song-item");
      for (const node of nodes) {
        const isCurrent = node.dataset.songId === selectedSongId;
        node.classList.toggle("active", isCurrent);
        if (isCurrent) {
          node.scrollIntoView({ block: "nearest" });
        }
      }
    }

    function syncBrowseTabs() {
      const isArtist = browseMode === "artist";
      const isPlaylist = browseMode === "playlist";
      const isCategory = !isArtist && !isPlaylist;
      el.tabModeCategory.classList.toggle("active", isCategory);
      el.tabModeCategory.setAttribute("aria-selected", String(isCategory));
      el.tabModeArtist.classList.toggle("active", isArtist);
      el.tabModeArtist.setAttribute("aria-selected", String(isArtist));
      if (el.tabModePlaylist) {
        el.tabModePlaylist.classList.toggle("active", isPlaylist);
        el.tabModePlaylist.setAttribute("aria-selected", String(isPlaylist));
      }
      el.category.hidden = !isCategory;
      el.search.placeholder = isPlaylist
        ? selectedPlaylistId
          ? "在此歌單中搜尋歌名..."
          : "搜尋歌單名稱..."
        : isArtist
          ? selectedArtist
            ? `在 ${selectedArtist} 中搜尋歌名或編曲者...`
            : "搜尋歌手或歌名..."
          : "搜尋歌名、歌手、分類或編曲者...";
    }

    async function renderSongList() {
      syncBrowseTabs();
      const q = el.search.value.trim();

      if (browseMode === "playlist") {
        el.artistBar.hidden = true;
        el.artistGrid.hidden = true;
        el.playlistBar.hidden = false;
        el.playlistBar.innerHTML = "";

        const songById = new Map(allIndexSongs.map((s) => [s.id, s]));
        const activePl = playlists.find((p) => p.id === selectedPlaylistId) ?? null;

        if (!activePl) {
          selectedPlaylistId = null;
          el.playlistList.hidden = false;
          el.songList.hidden = true;
          el.playlistList.innerHTML = "";

          const actWrap = document.createElement("div");
          actWrap.className = "playlist-bar-actions";
          const btnNew = document.createElement("button");
          btnNew.type = "button";
          btnNew.className = "primary";
          btnNew.textContent = "＋ 新增歌單";
          btnNew.addEventListener("click", () => {
            const name = prompt("請輸入新歌單名稱：", `我的歌單 ${playlists.length + 1}`);
            if (name === null) return;
            const created = createPlaylist(name);
            selectedPlaylistId = created.id;
            renderSongList();
          });
          const btnImp = document.createElement("button");
          btnImp.type = "button";
          btnImp.textContent = "📥 匯入編碼";
          btnImp.addEventListener("click", () => openShareDialog(null));
          actWrap.append(btnNew, btnImp);
          el.playlistBar.appendChild(actWrap);

          const filtered = playlists.filter((pl) => !q || pl.name.toLowerCase().includes(q.toLowerCase()));
          el.songCount.textContent = `共 ${playlists.length} 個本地歌單 · 點擊開啟`;

          if (!filtered.length) {
            const empty = document.createElement("div");
            empty.className = "song-meta";
            empty.style.padding = "0.75rem 0.25rem";
            empty.textContent = playlists.length
              ? "找不到符合的歌單名稱。"
              : "尚無歌單，點「＋ 新增歌單」或播歌時點「＋ 加入歌單」開始建立！";
            el.playlistList.appendChild(empty);
          } else {
            for (const pl of filtered) {
              const card = document.createElement("div");
              card.className = "playlist-card";
              const info = document.createElement("div");
              info.className = "playlist-card-info";
              const nm = document.createElement("div");
              nm.className = "playlist-card-name";
              nm.textContent = pl.name;
              const mt = document.createElement("div");
              mt.className = "playlist-card-meta";
              mt.textContent = `${pl.items.length} 首曲目`;
              info.append(nm, mt);
              card.addEventListener("click", () => {
                selectedPlaylistId = pl.id;
                el.search.value = "";
                renderSongList();
              });

              const btns = document.createElement("div");
              btns.className = "playlist-bar-actions";
              const bShuffle = document.createElement("button");
              bShuffle.type = "button";
              bShuffle.className = "pl-mini-btn";
              bShuffle.textContent = "🔀";
              bShuffle.title = "隨機播放此歌單";
              bShuffle.disabled = pl.items.length === 0;
              bShuffle.addEventListener("click", (e) => {
                e.stopPropagation();
                playPlaylist(pl, { shuffle: true });
              });
              const bShare = document.createElement("button");
              bShare.type = "button";
              bShare.className = "pl-mini-btn";
              bShare.textContent = "📤";
              bShare.title = "分享歌單編碼";
              bShare.addEventListener("click", (e) => {
                e.stopPropagation();
                openShareDialog(pl);
              });
              const bDel = document.createElement("button");
              bDel.type = "button";
              bDel.className = "pl-mini-btn";
              bDel.textContent = "🗑";
              bDel.title = "刪除歌單";
              bDel.addEventListener("click", (e) => {
                e.stopPropagation();
                if (!confirm(`確定刪除歌單「${pl.name}」嗎？`)) return;
                playlists = playlists.filter((x) => x.id !== pl.id);
                savePlaylistsToStorage();
                renderSongList();
              });
              btns.append(bShuffle, bShare, bDel);
              card.append(info, btns);
              el.playlistList.appendChild(card);
            }
          }
          syncButtons();
          return;
        }

        // 已開啟單一歌單
        el.playlistList.hidden = true;
        el.songList.hidden = false;

        const left = document.createElement("div");
        left.className = "artist-bar-left";
        const backBtn = document.createElement("button");
        backBtn.type = "button";
        backBtn.className = "artist-back-btn";
        backBtn.textContent = "← 歌單";
        backBtn.addEventListener("click", () => {
          selectedPlaylistId = null;
          el.search.value = "";
          renderSongList();
        });
        const titleSpan = document.createElement("span");
        titleSpan.className = "artist-active-name";
        titleSpan.textContent = activePl.name;
        left.append(backBtn, titleSpan);

        const right = document.createElement("div");
        right.className = "playlist-bar-actions";
        const playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.className = "primary";
        playBtn.textContent = "▶ 播放";
        playBtn.disabled = activePl.items.length === 0;
        playBtn.addEventListener("click", () => {
          playPlaylist(activePl, { shuffle: false });
        });
        const shuffleBtn = document.createElement("button");
        shuffleBtn.type = "button";
        shuffleBtn.textContent = "🔀 隨機";
        shuffleBtn.title = "開啟隨機播放並從此歌單隨機起播";
        shuffleBtn.disabled = activePl.items.length === 0;
        shuffleBtn.addEventListener("click", () => {
          playPlaylist(activePl, { shuffle: true });
        });
        const shareBtn = document.createElement("button");
        shareBtn.type = "button";
        shareBtn.textContent = "📤";
        shareBtn.title = "分享歌單編碼";
        shareBtn.addEventListener("click", () => openShareDialog(activePl));
        const renameBtn = document.createElement("button");
        renameBtn.type = "button";
        renameBtn.textContent = "✎";
        renameBtn.title = "重新命名";
        renameBtn.addEventListener("click", () => {
          const next = prompt("重新命名歌單：", activePl.name);
          if (next === null || !next.trim()) return;
          activePl.name = next.trim().slice(0, 40);
          activePl.updatedAt = Date.now();
          savePlaylistsToStorage();
          renderSongList();
        });
        right.append(playBtn, shuffleBtn, shareBtn, renameBtn);
        el.playlistBar.append(left, right);

        const resolvedEntries = activePl.items
          .map((it, rawIndex) => ({ it, rawIndex, song: songById.get(it.id) }))
          .filter((e) => e.song && matchesSongQuery(e.song, q));
        cachedSongs = resolvedEntries.map((e) => e.song);
        el.songCount.textContent = `歌單模式 · ${resolvedEntries.length} 首曲目`;

        el.songList.innerHTML = "";
        if (!resolvedEntries.length) {
          const empty = document.createElement("div");
          empty.className = "song-meta";
          empty.style.padding = "0.75rem 0.25rem";
          empty.textContent = activePl.items.length
            ? "此歌單內沒有符合搜尋的曲目。"
            : "歌單目前是空的，請切換到分類／歌手播放曲目並點「＋ 加入歌單」。";
          el.songList.appendChild(empty);
        } else {
          for (const { it, rawIndex, song } of resolvedEntries) {
            const row = document.createElement("div");
            row.className = "pl-song-row";
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "song-item" + (song.id === selectedSongId ? " active" : "");
            btn.dataset.songId = song.id;
            const t = document.createElement("span");
            t.className = "song-title";
            t.textContent = song.title;
            const m = document.createElement("span");
            m.className = "song-meta";
            m.textContent = `${it.v ? `版本：${it.v} · ` : ""}${(song.categories ?? []).join(" / ")}`;
            btn.append(t, m);
            btn.addEventListener("click", () => {
              player.unlockMediaChannel();
              const vIdx = it.v
                ? (song.versions ?? []).findIndex((v) => v.name === it.v)
                : -1;
              selectSong(song.id, true, { versionIndex: vIdx >= 0 ? vIdx : null });
            });

            const upBtn = document.createElement("button");
            upBtn.type = "button";
            upBtn.className = "pl-mini-btn";
            upBtn.textContent = "↑";
            upBtn.title = "上移";
            upBtn.disabled = rawIndex === 0;
            upBtn.addEventListener("click", () => {
              if (rawIndex <= 0) return;
              const [moved] = activePl.items.splice(rawIndex, 1);
              activePl.items.splice(rawIndex - 1, 0, moved);
              activePl.updatedAt = Date.now();
              savePlaylistsToStorage();
              renderSongList();
            });

            const rmBtn = document.createElement("button");
            rmBtn.type = "button";
            rmBtn.className = "pl-mini-btn";
            rmBtn.textContent = "✕";
            rmBtn.title = "移除曲目";
            rmBtn.addEventListener("click", () => {
              activePl.items.splice(rawIndex, 1);
              activePl.updatedAt = Date.now();
              savePlaylistsToStorage();
              renderSongList();
            });

            row.append(btn, upBtn, rmBtn);
            el.songList.appendChild(row);
          }
        }
        syncButtons();
        return;
      }

      // 分類或歌手模式時隱藏歌單列
      el.playlistBar.hidden = true;
      el.playlistList.hidden = true;

      if (browseMode === "artist") {
        if (!artistDirectory.length) {
          await rebuildArtistDirectory();
        }

        if (!selectedArtist) {
          el.artistBar.hidden = true;
          el.artistGrid.hidden = false;
          el.songList.hidden = true;
          el.artistGrid.innerHTML = "";

          const qLower = q.toLowerCase();
          const matchedArtists = [];
          const matchingPoolSongs = [];

          for (const entry of artistDirectory) {
            const nameHit = !qLower || entry.name.toLowerCase().includes(qLower);
            const matchedSongs = qLower
              ? entry.songs.filter((s) => nameHit || matchesSongQuery(s, qLower))
              : entry.songs;
            if (!nameHit && matchedSongs.length === 0) continue;
            matchedArtists.push({ entry, matchedSongs, nameHit });
            matchingPoolSongs.push(...matchedSongs);
          }

          cachedSongs = matchingPoolSongs.length > 0 ? matchingPoolSongs : allIndexSongs;
          const namedCount = matchedArtists.filter((x) => !x.entry.isOther).length;
          el.songCount.textContent = q
            ? `符合 ${matchedArtists.length} 組歌手（${matchingPoolSongs.length} 首）`
            : `共 ${namedCount} 位歌手 · 點擊選擇曲目`;

          for (const { entry, matchedSongs } of matchedArtists) {
            const card = document.createElement("button");
            card.type = "button";
            card.className = "artist-card";
            const avatar = document.createElement("span");
            avatar.className = "artist-avatar";
            avatar.style.background = artistAvatarStyle(entry.name);
            avatar.textContent = artistMonogram(entry.name);

            const info = document.createElement("span");
            info.className = "artist-info";
            const nameEl = document.createElement("span");
            nameEl.className = "artist-name";
            nameEl.textContent = entry.name;
            const countEl = document.createElement("span");
            countEl.className = "artist-count";
            countEl.textContent =
              q && matchedSongs.length !== entry.songs.length
                ? `符合 ${matchedSongs.length} / ${entry.songs.length} 首`
                : `${entry.songs.length} 首`;

            info.append(nameEl, countEl);
            card.append(avatar, info);
            card.addEventListener("click", () => {
              selectedArtist = entry.name;
              el.search.value = "";
              renderSongList();
            });
            el.artistGrid.appendChild(card);
          }
          syncButtons();
          return;
        }

        // 已選定歌手：顯示該歌手曲目清單，連播／隨機將鎖定此歌手曲庫
        const entry = artistDirectory.find((a) => a.name === selectedArtist);
        const items = (entry?.songs ?? []).filter((s) => matchesSongQuery(s, q));
        cachedSongs = items;

        el.artistBar.hidden = false;
        el.artistActiveName.textContent = `${selectedArtist} (${items.length} 首)`;
        el.artistGrid.hidden = true;
        el.songList.hidden = false;
        el.songCount.textContent = `歌手模式 · 顯示 ${items.length} 首曲目`;
        renderSongItems(items);
        syncButtons();
        return;
      }

      // 分類選歌模式
      el.artistBar.hidden = true;
      el.artistGrid.hidden = true;
      el.songList.hidden = false;

      const items = await api.searchSongs(q, {
        category: el.category.value || undefined,
      });
      cachedSongs = items;
      el.songCount.textContent = `顯示 ${items.length} 首曲目`;
      renderSongItems(items);
      syncButtons();
    }

    // 綁定控制元件（播歌前先於手勢內同步解鎖系統媒體通道）
    el.tabModeCategory.addEventListener("click", () => {
      browseMode = "category";
      localStorage.setItem("java_music_demo:browseMode", browseMode);
      renderSongList();
    });
    if (el.tabModePlaylist) {
      el.tabModePlaylist.addEventListener("click", () => {
        browseMode = "playlist";
        localStorage.setItem("java_music_demo:browseMode", browseMode);
        renderSongList();
      });
    }
    if (el.btnAddToPlaylist) {
      el.btnAddToPlaylist.addEventListener("click", openAddToPlaylistDialog);
    }
    el.btnClosePlDialog.addEventListener("click", () => el.playlistDialog.close());
    el.btnPlCreateAndAdd.addEventListener("click", () => {
      const name = el.plNewNameInput.value.trim();
      const pl = createPlaylist(name);
      el.plNewNameInput.value = "";
      if (selectedSongId) addSongToPlaylist(pl, selectedSongId, getCurrentVersionName());
      el.plPickerMsg.textContent = `已建立並加入「${pl.name}」`;
      openAddToPlaylistDialog();
      if (browseMode === "playlist") renderSongList();
    });
    el.btnCloseSharePl.addEventListener("click", () => el.sharePlaylistDialog.close());
    el.btnCopyPlCode.addEventListener("click", async () => {
      const ok = await copyTextSafe(el.sharePlCode.value);
      el.sharePlMsg.textContent = ok ? "已複製分享編碼！" : "請手動選取上方文字複製。";
    });
    el.btnCopyPlLink.addEventListener("click", async () => {
      const base = `${location.origin}${location.pathname}`;
      const link = `${base}#pl=${el.sharePlCode.value.trim()}`;
      const ok = await copyTextSafe(link);
      el.sharePlMsg.textContent = ok ? "已複製分享連結！" : "請手動複製網址連結。";
    });
    el.btnImportPlCode.addEventListener("click", () => {
      try {
        const decoded = decodePlaylistCode(el.sharePlCode.value);
        const pl = createPlaylist(decoded.name);
        pl.items = decoded.items;
        pl.updatedAt = Date.now();
        savePlaylistsToStorage();
        selectedPlaylistId = pl.id;
        browseMode = "playlist";
        localStorage.setItem("java_music_demo:browseMode", browseMode);
        el.sharePlMsg.textContent = `匯入成功：「${pl.name}」（${pl.items.length} 首）`;
        renderSongList();
        setTimeout(() => el.sharePlaylistDialog.close(), 500);
      } catch (err) {
        el.sharePlMsg.textContent = err?.message ?? "匯入失敗，請確認編碼是否完整。";
      }
    });

    el.tabModeArtist.addEventListener("click", () => {
      browseMode = "artist";
      localStorage.setItem("java_music_demo:browseMode", browseMode);
      renderSongList();
    });
    el.btnArtistBack.addEventListener("click", () => {
      selectedArtist = null;
      el.search.value = "";
      renderSongList();
    });
    el.btnArtistPlay.addEventListener("click", () => {
      if (!cachedSongs.length) return;
      player.unlockMediaChannel();
      const target = shuffleEnabled
        ? cachedSongs[Math.floor(Math.random() * cachedSongs.length)]
        : cachedSongs[0];
      if (target) selectSong(target.id, true, { randomVersion: shuffleEnabled });
    });
    el.search.addEventListener("input", renderSongList);
    el.category.addEventListener("change", renderSongList);
    el.versionSelect.addEventListener("change", () => {
      player.unlockMediaChannel();
      loadVersion(Number(el.versionSelect.value), true);
    });
    el.btnPrev.addEventListener("click", () => {
      player.unlockMediaChannel();
      playPrev();
    });
    el.btnPlay.addEventListener("click", () => {
      player.unlockMediaChannel();
      player.play();
    });
    el.btnPause.addEventListener("click", () => player.pause());
    el.btnStop.addEventListener("click", () => player.stop());
    el.btnNext.addEventListener("click", () => {
      player.unlockMediaChannel();
      playNext();
    });
    el.btnRandomNow.addEventListener("click", () => {
      player.unlockMediaChannel();
      playNext({ random: true });
    });
    el.btnAutoMode.addEventListener("click", () => {
      autoMode = AUTO_MODES[(AUTO_MODES.indexOf(autoMode) + 1) % AUTO_MODES.length];
      localStorage.setItem("java_music_demo:autoMode", autoMode);
      syncPlaybackModeButtons();
      if (autoMode === "all") scheduleNextTrackPrerender();
      else clearNextTrackPrerender();
    });
    el.btnShuffle.addEventListener("click", () => {
      shuffleEnabled = !shuffleEnabled;
      queuedNextChoice = null;
      prerenderedKey = null;
      localStorage.setItem("java_music_demo:shuffle", shuffleEnabled ? "1" : "0");
      syncPlaybackModeButtons();
      scheduleNextTrackPrerender();
    });
    if (el.btnBgMode) {
      el.btnBgMode.addEventListener("click", async () => {
        bgRenderEnabled = !bgRenderEnabled;
        localStorage.setItem("java_music_demo:bgRenderMode", bgRenderEnabled ? "1" : "0");
        if (!bgRenderEnabled) {
          clearNextTrackPrerender();
        } else if (player.getState().status === "playing") {
          player.unlockMediaChannel();
        }
        syncPlaybackModeButtons();
        try {
          await player.setBackgroundRenderMode(bgRenderEnabled);
        } catch (err) {
          console.warn("背景音訊渲染失敗:", err);
        }
        syncPlaybackModeButtons();
        syncChannelBadge();
      });
    }
    player.addEventListener("renderstatechange", () => {
      syncPlaybackModeButtons();
      syncButtons();
    });

    // 手機版 PWA 安裝提示與 Standalone 狀態偵測
    let deferredInstallPrompt = null;
    function refreshInstallState() {
      const isStandalone =
        window.matchMedia?.("(display-mode: standalone)").matches ||
        window.navigator.standalone === true;
      el.btnInstall.hidden = isStandalone;
      el.installedBadge.hidden = !isStandalone;
    }
    refreshInstallState();

    window.addEventListener("beforeinstallprompt", (ev) => {
      ev.preventDefault();
      deferredInstallPrompt = ev;
      refreshInstallState();
    });

    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      refreshInstallState();
    });

    el.btnInstall.addEventListener("click", async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        try {
          await deferredInstallPrompt.userChoice;
        } finally {
          deferredInstallPrompt = null;
          refreshInstallState();
        }
        return;
      }
      if (typeof el.installDialog.showModal === "function") {
        el.installDialog.showModal();
      } else {
        alert("請使用瀏覽器「分享 → 加入主畫面」或「選單 → 安裝應用程式」安裝到手機。");
      }
    });
    el.btnCloseInstall.addEventListener("click", () => el.installDialog.close());

    if (
      "serviceWorker" in navigator &&
      (location.protocol === "https:" ||
        location.hostname === "localhost" ||
        location.hostname === "127.0.0.1")
    ) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    // 離線狀態提示與手機本機快取管理
    // 須與 demo/sw.js 的 DATA_CACHE / SAMPLE_CACHE 名稱保持一致
    const DATA_CACHE_NAME = "java-music-data-v1";
    const SAMPLE_CACHE_NAME = "java-music-samples-v1";

    function syncOnlineBadge() {
      el.offlineBadge.hidden = navigator.onLine !== false;
    }
    syncOnlineBadge();
    window.addEventListener("online", syncOnlineBadge);
    window.addEventListener("offline", syncOnlineBadge);

    async function inspectCacheStatus() {
      if (!("caches" in window)) {
        el.cacheLibStatus.textContent = "瀏覽器不支援";
        el.cacheSongsStatus.textContent = "—";
        el.cacheSamplesStatus.textContent = `${player.synth.sampleProgress.loaded}/${player.synth.sampleProgress.total}`;
        el.cacheStorageStatus.textContent = "僅記憶體快取";
        return;
      }

      try {
        const dataCache = await caches.open(DATA_CACHE_NAME);
        const dataKeys = await dataCache.keys();
        const hasBin = dataKeys.some((r) => r.url.endsWith("/songs_java.bin.gz"));
        const songCount = dataKeys.filter((r) => r.url.includes("/api/v1/songs/")).length;

        const sampleCache = await caches.open(SAMPLE_CACHE_NAME);
        const sampleKeys = await sampleCache.keys();
        const mp3Count = sampleKeys.filter((r) => r.url.includes("/audio/salamander/")).length;

        el.cacheLibStatus.textContent = hasBin ? "✅ 已離線下載" : "未下載";
        el.cacheSongsStatus.textContent = `${songCount} 首`;
        el.cacheSamplesStatus.textContent = `${Math.max(mp3Count, player.synth.sampleProgress.loaded)} / ${player.synth.sampleProgress.total} 組`;

        if (navigator.storage?.estimate) {
          const est = await navigator.storage.estimate();
          const usedMb = ((est.usage ?? 0) / (1024 * 1024)).toFixed(2);
          const persisted = (await navigator.storage.persisted?.()) ? "（永久保護）" : "";
          el.cacheStorageStatus.textContent = `${usedMb} MB ${persisted}`.trim();
        } else {
          el.cacheStorageStatus.textContent = hasBin ? "約 4.5 MB" : "未知";
        }

        el.btnCache.textContent = hasBin ? "💾 已快取離線" : "💾 離線快取";
      } catch {
        el.cacheStorageStatus.textContent = "無法讀取";
      }
    }

    async function downloadFullOfflineCache() {
      el.btnCacheAll.disabled = true;
      el.btnCheckUpdate.disabled = true;
      el.btnClearCache.disabled = true;
      el.cacheProgressFill.style.width = "8%";
      el.cacheProgressText.textContent = "正在請求手機持久化儲存權限...";

      try {
        await navigator.storage?.persist?.();
        const dataCache = "caches" in window ? await caches.open(DATA_CACHE_NAME) : null;

        const coreFiles = [
          "./api/v1/manifest.json",
          "./api/v1/index.json",
          "./api/v1/categories.json",
          "./api/v1/artists.json",
        ];
        for (let i = 0; i < coreFiles.length; i++) {
          el.cacheProgressText.textContent = `正在快取曲庫索引 (${i + 1}/${coreFiles.length})...`;
          const res = await fetch(coreFiles[i], { cache: "no-cache" });
          if (res.ok && dataCache) {
            await dataCache.put(coreFiles[i], res.clone());
          }
          el.cacheProgressFill.style.width = `${15 + i * 7}%`;
        }

        el.cacheProgressText.textContent = "正在下載完整壓縮曲庫 (songs_java.bin.gz)...";
        const binRes = await fetch("./songs_java.bin.gz", { cache: "no-cache" });
        if (binRes.ok && dataCache) {
          await dataCache.put("./songs_java.bin.gz", binRes.clone());
        }
        el.cacheProgressFill.style.width = "55%";

        el.cacheProgressText.textContent = "正在快取 30 組 Yamaha C5 原聲鋼琴取樣...";
        await player.synth.preloadSamples({
          onProgress: (p) => {
            const pct = 55 + Math.round((p.loaded / p.total) * 45);
            el.cacheProgressFill.style.width = `${pct}%`;
            el.cacheProgressText.textContent = `正在快取鋼琴取樣 (${p.loaded}/${p.total})...`;
          },
        });

        el.cacheProgressFill.style.width = "100%";
        el.cacheProgressText.textContent = "✅ 全部曲庫與原聲鋼琴已離線快取完成，斷網也可播放！";
        await inspectCacheStatus();
      } catch (err) {
        el.cacheProgressText.textContent = `快取下載失敗：${err.message}`;
      } finally {
        el.btnCacheAll.disabled = false;
        el.btnCheckUpdate.disabled = false;
        el.btnClearCache.disabled = false;
      }
    }

    el.btnCache.addEventListener("click", async () => {
      await inspectCacheStatus();
      if (typeof el.cacheDialog.showModal === "function") {
        el.cacheDialog.showModal();
      }
    });
    el.btnCloseCache.addEventListener("click", () => el.cacheDialog.close());
    el.btnCacheAll.addEventListener("click", () => downloadFullOfflineCache());

    el.btnCheckUpdate.addEventListener("click", async () => {
      el.btnCheckUpdate.disabled = true;
      el.cacheProgressText.textContent = "正在向伺服器檢查曲庫版本...";
      try {
        const res = await api.checkForUpdates();
        if (res.updated) {
          el.cacheProgressText.textContent = "發現新版本曲庫！正在重新同步目錄...";
          await rebuildArtistDirectory();
          await renderSongList();
          if ("caches" in window) {
            const dataCache = await caches.open(DATA_CACHE_NAME);
            const hasBin = (await dataCache.keys()).some((r) => r.url.endsWith("/songs_java.bin.gz"));
            if (hasBin) {
              const binRes = await fetch("./songs_java.bin.gz", { cache: "no-cache" });
              if (binRes.ok) await dataCache.put("./songs_java.bin.gz", binRes.clone());
            }
          }
          el.cacheProgressText.textContent = `✅ 已更新至最新曲庫（${res.manifest.counts.songs} 首曲目）`;
        } else {
          el.cacheProgressText.textContent = `✅ 目前已是最新曲庫（${res.manifest.counts.songs} 首曲目）`;
        }
        await inspectCacheStatus();
      } catch (err) {
        el.cacheProgressText.textContent = `檢查更新失敗（可能處於離線狀態）：${err.message}`;
      } finally {
        el.btnCheckUpdate.disabled = false;
      }
    });

    el.btnClearCache.addEventListener("click", async () => {
      el.btnClearCache.disabled = true;
      try {
        api.clearCache();
        if ("caches" in window) {
          await caches.delete(DATA_CACHE_NAME);
          await caches.delete(SAMPLE_CACHE_NAME);
        }
        el.cacheProgressFill.style.width = "0%";
        el.cacheProgressText.textContent = "已清除本機曲庫與音色快取（偏好設定已保留）。";
        await inspectCacheStatus();
      } finally {
        el.btnClearCache.disabled = false;
      }
    });

    inspectCacheStatus();

    const btnToggleMixer = document.getElementById("btnToggleMixer");
    const mixerPanel = document.getElementById("mixerPanel");
    if (btnToggleMixer && mixerPanel) {
      btnToggleMixer.addEventListener("click", () => {
        const collapsed = mixerPanel.classList.toggle("mobile-collapsed");
        btnToggleMixer.classList.toggle("active", !collapsed);
        btnToggleMixer.setAttribute("aria-expanded", String(!collapsed));
      });
    }

    const popoverMenus = [...document.querySelectorAll("details.popover-menu")];
    for (const menu of popoverMenus) {
      menu.addEventListener("toggle", () => {
        if (!menu.open) return;
        for (const other of popoverMenus) {
          if (other !== menu) other.open = false;
        }
      });
    }
    document.addEventListener("click", (ev) => {
      for (const menu of popoverMenus) {
        if (menu.open && !menu.contains(ev.target)) {
          menu.open = false;
        }
      }
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      for (const menu of popoverMenus) menu.open = false;
    });

    el.seek.addEventListener("input", () => {
      isSeeking = true;
      syncRangeFill(el.seek);
      const dur = player.getState().durationMs;
      el.timeCurrent.textContent = formatMs((Number(el.seek.value) / 1000) * dur);
    });
    el.seek.addEventListener("change", async () => {
      const dur = player.getState().durationMs;
      await player.seek((Number(el.seek.value) / 1000) * dur);
      syncRangeFill(el.seek);
      isSeeking = false;
    });

    el.tempo.addEventListener("input", () => {
      const v = Number(el.tempo.value);
      el.tempoVal.textContent = `${v.toFixed(2)}x`;
      syncRangeFill(el.tempo);
      player.setTempo(v);
    });
    el.transpose.addEventListener("input", () => {
      const v = Number(el.transpose.value);
      el.transposeVal.textContent = v > 0 ? `+${v}` : String(v);
      syncRangeFill(el.transpose);
      player.setTranspose(v);
    });
    el.tone.addEventListener("input", () => {
      const v = Number(el.tone.value);
      el.toneVal.textContent = `${Math.round(v * 100)}%`;
      syncRangeFill(el.tone);
      player.setTone(v);
    });
    el.sustain.addEventListener("input", () => {
      const v = Number(el.sustain.value);
      el.sustainVal.textContent = `${Math.round(v * 100)}%`;
      syncRangeFill(el.sustain);
      player.setSustain(v);
    });
    el.volume.addEventListener("input", () => {
      const v = Number(el.volume.value);
      el.volumeVal.textContent = `${Math.round(v * 100)}%`;
      syncRangeFill(el.volume);
      player.setVolume(v);
    });
    el.reverb.addEventListener("input", () => {
      const v = Number(el.reverb.value);
      el.reverbVal.textContent = `${Math.round(v * 100)}%`;
      syncRangeFill(el.reverb);
      player.setReverb(v);
    });

    [el.seek, el.tempo, el.transpose, el.tone, el.sustain, el.volume, el.reverb].forEach(syncRangeFill);

    function updateSampleBadge() {
      const p = player.synth.sampleProgress;
      if (p.ready) {
        el.sampleBadge.textContent = `🎹 Yamaha C5 原聲鋼琴已就緒 (${p.loaded}/${p.total})`;
        el.sampleBadge.classList.add("active");
      } else if (p.loaded > 0) {
        el.sampleBadge.textContent = `🎹 原聲取樣載入中 (${p.loaded}/${p.total})`;
      }
    }
    player.synth.addEventListener("sampleloadprogress", updateSampleBadge);
    player.synth.addEventListener("sampleready", updateSampleBadge);
    updateSampleBadge();

    // 初始化曲庫
    requestAnimationFrame(drawLoop);
    try {
      const manifest = await api.getManifest();
      el.status.textContent =
        `API v${manifest.apiVersion} · ${manifest.counts.categories} 分類 · ` +
        `${manifest.counts.songs} 曲目 · ${manifest.counts.versions} 版本 · ` +
        `${manifest.counts.notes.toLocaleString()} 音符`;

      const cats = await api.getCategories();
      for (const c of cats) {
        const opt = document.createElement("option");
        opt.value = c.name;
        opt.textContent = `${c.name} (${c.songCount})`;
        el.category.appendChild(opt);
      }

      await rebuildArtistDirectory();
      if (location.hash.startsWith("#pl=JMPL1:")) {
        try {
          const decoded = decodePlaylistCode(location.hash);
          const pl = createPlaylist(decoded.name);
          pl.items = decoded.items;
          pl.updatedAt = Date.now();
          savePlaylistsToStorage();
          selectedPlaylistId = pl.id;
          browseMode = "playlist";
          history.replaceState(null, "", location.pathname + location.search);
        } catch {
          // 分享碼格式無效時忽略並照常顯示預設曲庫
        }
      }
      await renderSongList();
      // 預設載入第一首（不自動播，等待使用者點擊播放以通過瀏覽器音訊政策）
      const pool = allIndexSongs.length ? allIndexSongs : cachedSongs;
      const defaultHit = pool.find((s) => s.title === "晴天") ?? pool[0];
      if (defaultHit) await selectSong(defaultHit.id, false);
    } catch (err) {
      el.status.textContent = `載入曲庫失敗：${err.message}`;
    }
