/**
 * Web Audio 原聲平台鋼琴取樣器 + 溫潤物理合成備援引擎（瀏覽器 ESM，零外部依賴）
 *
 * 音色設計重點：
 * 1. 真實平台鋼琴多點取樣（Salamander Grand Piano Yamaha C5，A0–C8 每小三度共 30 組取樣，最大僅 ±1 半音變調）
 * 2. 針對高音刺耳問題的聲學調校：
 *    - 等響度曲線補償（Fletcher-Munson 1.5k–4.5kHz 耳道敏感區自然衰減）
 *    - 力度感應毛氈琴槌低通濾波器（弱音溫暖柔和、強音清亮不刺耳）
 *    - 母帶三段鋼琴調音 EQ（210Hz 音板共鳴增益 + 3.15kHz 刺耳頻段柔化 + 5.6kHz 絲滑高頻滾降）
 *    - 真實鋼琴高音無制音器（MIDI >= 89 自然延音）與同音重複擊弦消相干（Re-strike Crossfade）
 * 3. 離線／載入中無縫備援：溫潤木質合成鋼琴音色，確保任何網路環境皆可立即播放
 */

export const SALAMANDER_BASE_URL = "https://tonejs.github.io/audio/salamander";

// A0 (21) 至 C8 (108) 每 3 個半音一組真實錄音，任意琴鍵最多僅位移 ±1 半音
const SAMPLE_MAP = Object.freeze([
  [21, "A0"],
  [24, "C1"], [27, "Ds1"], [30, "Fs1"], [33, "A1"],
  [36, "C2"], [39, "Ds2"], [42, "Fs2"], [45, "A2"],
  [48, "C3"], [51, "Ds3"], [54, "Fs3"], [57, "A3"],
  [60, "C4"], [63, "Ds4"], [66, "Fs4"], [69, "A4"],
  [72, "C5"], [75, "Ds5"], [78, "Fs5"], [81, "A5"],
  [84, "C6"], [87, "Ds6"], [90, "Fs6"], [93, "A6"],
  [96, "C7"], [99, "Ds7"], [102, "Fs7"], [105, "A7"],
  [108, "C8"],
]);

// 由最常彈奏的中音域向兩側優先載入，讓前 0.5 秒就能覆蓋核心音區
const PRIORITY_LOAD_ORDER = Object.freeze([
  60, 63, 66, 69, 72, 57, 54, 75, 78, 51, 48, 81, 84,
  45, 42, 87, 90, 39, 36, 93, 96, 33, 30, 99, 102, 27, 24, 105, 21, 108,
]);

const SAMPLE_NAME_BY_MIDI = new Map(SAMPLE_MAP);

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * 依各音域諧波衰減曲線建立溫潤鋼琴 PeriodicWave（離線／載入期間合成備援用）
 */
function createPianoWave(ctx, harmonicWeights) {
  const real = new Float32Array(harmonicWeights.length + 1);
  const imag = new Float32Array(harmonicWeights.length + 1);
  for (let i = 0; i < harmonicWeights.length; i += 1) {
    imag[i + 1] = harmonicWeights[i];
  }
  try {
    return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  } catch {
    return ctx.createPeriodicWave(real, imag);
  }
}

/**
 * 產生溫暖木質音樂廳脈衝響應（高頻自然空氣吸收，避免金屬感殘響）
 */
function createHallImpulseResponse(ctx, durationSec = 2.1, decay = 3.4) {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * durationSec);
  const impulse = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch += 1) {
    const data = impulse.getChannelData(ch);
    let lp1 = 0;
    let lp2 = 0;
    for (let i = 0; i < length; i += 1) {
      const t = i / length;
      const white = Math.random() * 2 - 1;
      // 雙階低通濾波讓殘響尾音溫暖柔和，不放大高音泛音
      lp1 = lp1 * 0.72 + white * 0.28;
      lp2 = lp2 * 0.65 + lp1 * 0.35;
      const preDelayScale = i < sampleRate * 0.022 ? (i / (sampleRate * 0.022)) * 0.75 : 1.0;
      data[i] = lp2 * Math.pow(1 - t, decay) * preDelayScale;
    }
  }
  return impulse;
}

/**
 * 產生低頻木質琴槌觸鍵緩衝（不含高頻刺耳白噪）
 */
function createWoodThumpBuffer(ctx, durationSec = 0.028) {
  const length = Math.floor(ctx.sampleRate * durationSec);
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let lp = 0;
  for (let i = 0; i < length; i += 1) {
    const env = Math.pow(1 - i / length, 3.2);
    const white = Math.random() * 2 - 1;
    lp = lp * 0.82 + white * 0.18;
    data[i] = lp * env;
  }
  return buf;
}

/**
 * 音域等響度自然補償：消除 1.5kHz–4.5kHz 人耳敏感區的高音尖銳感
 */
function registerGainCompensation(midi) {
  if (midi <= 56) {
    return 1.05; // 低音區飽滿支撐
  }
  if (midi <= 72) {
    // C4..C5 平滑過渡
    return 1.05 - ((midi - 56) / 16) * 0.22;
  }
  // C5..C8 漸進柔化（C8 約 0.44x），符合原聲平台鋼琴高音弦能量分佈
  const highNorm = clamp((midi - 72) / 36, 0, 1);
  return 0.83 * Math.pow(0.53, highNorm);
}

/**
 * 偵測最適合當前裝置的系統音樂／影片播放通道模式：
 * - "media-element": 跨平台統一模式（Android Chrome/PWA、iOS Safari/PWA、Firefox、桌面瀏覽器）
 *   Web Audio 直接輸出至 ctx.destination，同時以 ≥10 秒有限長度之極微弱循環 <audio> 取得真實系統媒體通道
 *   （Android 觸發 STREAM_MUSIC AudioFocus、通知列與鎖屏控制器、前景媒體服務；iOS 搭配 audioSession="playback" 繞過靜音開關）
 *   註：Chromium 會將 MediaStream (<audio srcObject>) 歸類為不可控 one_shot_player，不會觸發 Android 媒體通知與焦點，故預設改用 media-element。
 * - "none": 非瀏覽器環境（如 Node.js 測試）
 */
export function detectMediaChannelMode() {
  if (typeof document === "undefined" || typeof navigator === "undefined") {
    return "none";
  }
  return "media-element";
}

function isIOSDevice() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return (
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/**
 * 建立 12 秒 44.1kHz 16-bit PCM 近靜音 WAV Blob URL（30Hz ±3 LSB ≈ -81 dBFS）
 * - 時長 ≥ 5 秒：滿足 Android Chrome 顯示系統媒體通知與取得 Media AudioFocus 的門檻
 * - 44.1kHz 標準取樣率：避免 iOS CoreAudio 硬體取樣率衝突
 * - 非純零極微弱訊號：人耳完全不可聞，同時避免瀏覽器靜音偵測略過媒體通道
 */
function createNearSilentWavBlobUrl(durationSec = 12, sampleRate = 44100) {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  const phaseStep = (2 * Math.PI * 30) / sampleRate;
  for (let i = 0; i < numSamples; i += 1) {
    // 30Hz 極微弱正弦波（±3 LSB ≈ -81 dBFS），人耳不可聞且每幀皆為非零有效訊號
    const sample = Math.round(Math.sin(i * phaseStep) * 3);
    view.setInt16(44 + i * 2, sample, true);
  }

  const blob = new Blob([buffer], { type: "audio/wav" });
  return URL.createObjectURL(blob);
}

/**
 * 將 OfflineAudioContext 產出的 AudioBuffer 編碼為 16-bit PCM WAV Blob
 * 預設用於背景播放模式，交由手機系統原生 <audio> 硬體管線播放，關螢幕零卡頓。
 */
export function audioBufferToWavBlob(audioBuffer) {
  const numChannels = Math.min(2, audioBuffer.numberOfChannels || 1);
  const sampleRate = audioBuffer.sampleRate || 22050;
  const numFrames = audioBuffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let ch = 0; ch < numChannels; ch += 1) {
    channels.push(audioBuffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < numFrames; i += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      const s = clamp(channels[ch][i] ?? 0, -1, 1);
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: "audio/wav" });
}


/**
 * 原聲平台鋼琴取樣與合成引擎
 */
export class PianoSynthesizer extends EventTarget {
  constructor(options = {}) {
    super();
    this._ctx = options.audioContext ?? null;
    this._decodeCtx = null;
    this._sampleBaseUrl = (options.sampleBaseUrl ?? SALAMANDER_BASE_URL).replace(/\/+$/, "");
    this._engineMode = options.engineMode ?? "sample"; // "sample" | "synth"
    this._volume = clamp(options.volume ?? 0.85, 0, 1.5);
    this._reverbMix = clamp(options.reverbMix ?? 0.22, 0, 0.8);
    this._tone = clamp(options.tone ?? 0.48, 0, 1); // 0=極溫潤柔音踏板, 0.5=標準原聲鋼琴, 1=明亮演奏廳
    this._sustain = clamp(options.sustain ?? 0.45, 0, 1); // 自然延音程度
    this._maxVoices = options.maxVoices ?? 96;
    this._latencyHint = options.latencyHint ?? "playback";
    this._fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);

    this._occupyMediaChannel = options.occupyMediaChannel !== false;
    this._mediaChannelMode = options.mediaChannelMode ?? "auto"; // "auto" | "media-element" | "silent-audio" | "stream" | "none"
    this._mediaChannelAudioUrl = options.mediaChannelAudioUrl ?? null;
    this._outputTarget = "destination";
    this._mediaStreamDest = null;
    this._mediaAudioEl = null;
    this._mediaChannelActive = false;
    this._mediaAudioPlaying = false;
    this._startingMediaChannel = false;
    this._ignoreNextAudioPause = false;
    this._silentBlobUrl = null;
    this._audioUnlocked = false;
    this._ctxStateHandlerAttached = false;
    this._keepaliveOsc = null;
    this._keepaliveGain = null;

    this._activeVoices = new Set();
    this._voicesByPitch = new Map();
    this._sampleBuffers = new Map(); // midi -> AudioBuffer
    this._preloadPromise = null;
    this._loadedCount = 0;
    this._initialized = false;

    // 盡早將 iOS AudioSession 設為 playback（必須在建立 AudioContext 之前，才能繞過實體靜音開關）
    this._ensurePlaybackAudioSession();

    if (options.autoPreload !== false && this._engineMode === "sample" && typeof window !== "undefined") {
      this.preloadSamples().catch(() => {
        // 若離線或取樣被阻擋，自動無縫維持溫潤合成模式
      });
    }
  }

  get audioContext() {
    return this._ensureContext();
  }

  get sampleProgress() {
    return {
      loaded: this._loadedCount,
      total: SAMPLE_MAP.length,
      ready: this._loadedCount === SAMPLE_MAP.length,
    };
  }

  get mediaChannelActive() {
    const mode = this._ctx
      ? this._resolveMediaChannelMode(this._ctx)
      : this._resolveMediaChannelMode(null);
    return {
      active: this._mediaChannelActive && (mode === "none" || this._mediaAudioPlaying || this._startingMediaChannel),
      playing: this._mediaAudioPlaying,
      mode,
      contextState: this._ctx?.state ?? "uninitialized",
    };
  }

  _ensurePlaybackAudioSession() {
    if (!this._occupyMediaChannel) return;
    if (typeof navigator !== "undefined" && navigator.audioSession) {
      try {
        if (navigator.audioSession.type !== "playback") {
          navigator.audioSession.type = "playback";
        }
      } catch {
        // 忽略不支援寫入 audioSession 的瀏覽器
      }
    }
  }

  _resolveMediaChannelMode(ctx) {
    if (this._mediaChannelMode === "silent-audio") {
      return "media-element";
    }
    if (this._mediaChannelMode !== "auto") {
      return this._mediaChannelMode;
    }
    return detectMediaChannelMode(ctx);
  }

  _getDecodeContext() {
    if (this._ctx && this._ctx.state !== "closed") return this._ctx;
    if (!this._decodeCtx) {
      const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
      if (OfflineCtx) {
        try {
          this._decodeCtx = new OfflineCtx(2, 44100, 44100);
        } catch {
          this._decodeCtx = null;
        }
      }
    }
    return this._decodeCtx;
  }

  _ensureContext() {
    // 必須在 new AudioContext() 之前設定 iOS playback session，避免被歸類為 ambient 導致靜音開關下無聲
    this._ensurePlaybackAudioSession();

    if (this._ctx && this._ctx.state === "closed") {
      this._ctx = null;
      this._initialized = false;
      this._ctxStateHandlerAttached = false;
      this._mediaStreamDest = null;
      this._keepaliveOsc = null;
      this._keepaliveGain = null;
    }
    if (!this._ctx) {
      const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error("此環境不支援 Web Audio API");
      }
      try {
        this._ctx = new AudioCtx({ latencyHint: this._latencyHint });
      } catch {
        this._ctx = new AudioCtx();
      }
    }
    if (!this._initialized) {
      this._initAudioGraph(this._ctx);
    }
    return this._ctx;
  }

  _initAudioGraph(ctx) {
    this._initialized = true;

    // 母帶三段原聲鋼琴調音 EQ
    // 1) 210Hz 平台鋼琴音板溫暖度補償
    this._eqWarmth = ctx.createBiquadFilter();
    this._eqWarmth.type = "lowshelf";
    this._eqWarmth.frequency.value = 210;
    this._eqWarmth.gain.value = 2.4;

    // 2) 3150Hz 人耳共振刺耳區柔化（消除電子尖銳感的核心）
    this._eqPresence = ctx.createBiquadFilter();
    this._eqPresence.type = "peaking";
    this._eqPresence.frequency.value = 3150;
    this._eqPresence.Q.value = 1.05;

    // 3) 5600Hz 琴蓋高頻空氣感滾降
    this._eqHighShelf = ctx.createBiquadFilter();
    this._eqHighShelf.type = "highshelf";
    this._eqHighShelf.frequency.value = 5600;

    this._applyToneEq(ctx.currentTime, true);

    // 總線動態壓縮器（平滑大型和弦峰值、防止破音）
    this._compressor = ctx.createDynamicsCompressor();
    this._compressor.threshold.value = -15;
    this._compressor.knee.value = 20;
    this._compressor.ratio.value = 3.8;
    this._compressor.attack.value = 0.005;
    this._compressor.release.value = 0.2;

    this._masterGain = ctx.createGain();
    this._masterGain.gain.value = this._volume;

    this._dryGain = ctx.createGain();
    this._dryGain.gain.value = 1 - this._reverbMix * 0.3;

    this._wetGain = ctx.createGain();
    this._wetGain.gain.value = this._reverbMix;

    this._convolver = ctx.createConvolver();
    this._convolver.buffer = createHallImpulseResponse(ctx);

    this._voiceBus = ctx.createGain();
    this._voiceBus.gain.value = 1.0;

    // 訊號鏈：voiceBus -> Warmth EQ -> Presence EQ -> HighShelf EQ -> (Dry + Hall Reverb) -> Compressor -> Master
    this._voiceBus.connect(this._eqWarmth);
    this._eqWarmth.connect(this._eqPresence);
    this._eqPresence.connect(this._eqHighShelf);

    this._eqHighShelf.connect(this._dryGain);
    this._eqHighShelf.connect(this._convolver);
    this._convolver.connect(this._wetGain);

    this._dryGain.connect(this._compressor);
    this._wetGain.connect(this._compressor);
    this._compressor.connect(this._masterGain);
    this._connectOutput(this._outputTarget);

    if (!this._ctxStateHandlerAttached && typeof ctx.addEventListener === "function") {
      this._ctxStateHandlerAttached = true;
      ctx.addEventListener("statechange", () => {
        this.dispatchEvent(new CustomEvent("contextstatechange", { detail: { state: ctx.state } }));
        if (this._mediaChannelActive && !this._startingMediaChannel && ctx.state === "interrupted") {
          this._mediaChannelActive = false;
          this._mediaAudioPlaying = false;
          this.dispatchEvent(new CustomEvent("channelinterrupted"));
        }
      });
    }

    // 離線合成備援波表（高音區僅保留純淨基音與極輕柔二次泛音，絕不刺耳）
    this._waves = {
      bass: createPianoWave(ctx, [1.0, 0.68, 0.44, 0.26, 0.16, 0.09, 0.05, 0.025]),
      mid: createPianoWave(ctx, [1.0, 0.42, 0.18, 0.07, 0.025]),
      highMid: createPianoWave(ctx, [1.0, 0.22, 0.05]),
      treble: createPianoWave(ctx, [1.0, 0.09]),
    };

    this._thumpBuffer = createWoodThumpBuffer(ctx);
  }

  _connectOutput(target) {
    if (!this._masterGain || !this._ctx) return;
    try {
      this._masterGain.disconnect();
    } catch {
      // 忽略未連線例外
    }
    if (target === "stream" && this._mediaStreamDest) {
      this._masterGain.connect(this._mediaStreamDest);
      this._outputTarget = "stream";
    } else {
      this._masterGain.connect(this._ctx.destination);
      this._outputTarget = "destination";
    }
  }

  _ensureMediaAudioEl() {
    if (this._mediaAudioEl || typeof document === "undefined") {
      return this._mediaAudioEl;
    }
    const audioEl = document.createElement("audio");
    audioEl.playsInline = true;
    audioEl.setAttribute("playsinline", "");
    audioEl.setAttribute("webkit-playsinline", "");
    audioEl.setAttribute("aria-hidden", "true");
    // 不可使用 display:none（iOS Safari / 部分 WebView 會略過或停用隱藏的媒體元素）
    audioEl.style.position = "fixed";
    audioEl.style.left = "-9999px";
    audioEl.style.top = "-9999px";
    audioEl.style.width = "1px";
    audioEl.style.height = "1px";
    audioEl.style.opacity = "0.001";
    audioEl.style.pointerEvents = "none";
    audioEl.muted = false;
    audioEl.volume = 1;
    audioEl.loop = true;
    audioEl.preload = "auto";
    if (document.body && !audioEl.parentNode) {
      document.body.appendChild(audioEl);
    }
    audioEl.addEventListener("playing", () => {
      this._mediaAudioPlaying = true;
      this._startingMediaChannel = false;
      this.dispatchEvent(new CustomEvent("channelstatechange", { detail: this.mediaChannelActive }));
    });
    // 借由系統原生媒體執行緒的 timeupdate (~4Hz) 驅動背景心跳，防止手機鎖屏凍結 JS 計時器
    audioEl.addEventListener("timeupdate", () => {
      if (this._mediaChannelActive) {
        this.dispatchEvent(new CustomEvent("channelheartbeat"));
      }
    });
    audioEl.addEventListener("ended", () => {
      if (this._mediaChannelActive) {
        try {
          audioEl.currentTime = 0;
          const p = audioEl.play();
          if (p && typeof p.catch === "function") p.catch(() => { });
        } catch {
          // 忽略重啟例外
        }
      }
    });
    audioEl.addEventListener("pause", () => {
      const wasPlaying = this._mediaAudioPlaying;
      this._mediaAudioPlaying = false;
      if (this._ignoreNextAudioPause) {
        this._ignoreNextAudioPause = false;
        this.dispatchEvent(new CustomEvent("channelstatechange", { detail: this.mediaChannelActive }));
        return;
      }
      if (this._mediaChannelActive && wasPlaying && !this._startingMediaChannel) {
        this._mediaChannelActive = false;
        this._stopStreamKeepalive();
        if (this._outputTarget === "stream") {
          this._connectOutput("destination");
        }
        this.dispatchEvent(new CustomEvent("channelstatechange", { detail: this.mediaChannelActive }));
        this.dispatchEvent(new CustomEvent("channelinterrupted"));
      }
    });
    this._mediaAudioEl = audioEl;
    return audioEl;
  }

  /**
   * 餵入極微弱不可聞訊號（30Hz / -88 dBFS）至 MediaStream（僅在手動指定 stream 模式時使用）
   */
  _startStreamKeepalive(ctx) {
    if (this._keepaliveOsc || !this._mediaStreamDest) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = 30;
      gain.gain.value = 0.00004;
      osc.connect(gain);
      gain.connect(this._mediaStreamDest);
      osc.start();
      this._keepaliveOsc = osc;
      this._keepaliveGain = gain;
    } catch {
      this._stopStreamKeepalive();
    }
  }

  _stopStreamKeepalive() {
    if (this._keepaliveOsc) {
      try {
        this._keepaliveOsc.stop();
        this._keepaliveOsc.disconnect();
      } catch {
        // 忽略清理例外
      }
      this._keepaliveOsc = null;
    }
    if (this._keepaliveGain) {
      try {
        this._keepaliveGain.disconnect();
      } catch {
        // 忽略清理例外
      }
      this._keepaliveGain = null;
    }
  }

  _getCompanionAudioUrl({ forceWavFallback = false } = {}) {
    if (!forceWavFallback && this._mediaChannelAudioUrl) {
      return this._mediaChannelAudioUrl;
    }
    if (!this._silentBlobUrl && typeof URL?.createObjectURL === "function") {
      this._silentBlobUrl = createNearSilentWavBlobUrl();
    }
    return this._silentBlobUrl;
  }

  /**
   * 於使用者點擊／觸碰手勢當下同步解鎖 iOS / Android Web Audio
   * 1. 先設 navigator.audioSession.type = "playback"（必須早於 AudioContext 建立）
   * 2. 建立／恢復 AudioContext（同時處理 suspended 與 iOS 獨有的 interrupted 狀態）
   * 3. 同步播放 1 取樣靜音 AudioBufferSourceNode 啟動 iOS Safari 硬體音訊渲染管線
   */
  unlockAudio() {
    this._ensurePlaybackAudioSession();
    const ctx = this._ensureContext();

    if (ctx.state !== "running" && typeof ctx.resume === "function") {
      try {
        const p = ctx.resume();
        if (p && typeof p.catch === "function") p.catch(() => { });
      } catch {
        // 忽略預解鎖錯誤
      }
    }

    // 在使用者手勢堆疊內同步送出 1 sample 靜音緩衝，確保 iOS Safari / PWA 解鎖 Web Audio 硬體輸出
    if (!this._audioUnlocked || ctx.state !== "running") {
      try {
        const sr = ctx.sampleRate || 44100;
        const buf = ctx.createBuffer(1, 1, sr);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
        this._audioUnlocked = true;
      } catch {
        // 忽略靜音預熱例外
      }
    }

    // 若頁面載入時 OfflineAudioContext 解碼失敗，待真實 AudioContext 建立後補載原聲取樣
    if (
      this._engineMode === "sample" &&
      this._loadedCount === 0 &&
      !this._preloadPromise &&
      typeof this._fetchImpl === "function"
    ) {
      this.preloadSamples().catch(() => { });
    }

    return ctx;
  }

  /**
   * 取得系統音樂／影片播放通道（需於使用者互動或播放開始時呼叫）
   */
  acquireMediaChannel() {
    this._ensurePlaybackAudioSession();
    if (!this._occupyMediaChannel || typeof document === "undefined") {
      return false;
    }

    const ctx = this._ensureContext();
    const mode = this._resolveMediaChannelMode(ctx);
    if (mode === "none") return false;

    const audioEl = this._ensureMediaAudioEl();
    if (!audioEl) return false;

    if (document.body && !audioEl.parentNode) {
      document.body.appendChild(audioEl);
    }

    this._ignoreNextAudioPause = false;

    if (mode === "stream") {
      if (!this._mediaStreamDest) {
        this._mediaStreamDest = ctx.createMediaStreamDestination();
      }
      if (audioEl.srcObject !== this._mediaStreamDest.stream) {
        audioEl.srcObject = this._mediaStreamDest.stream;
      }
      this._connectOutput("stream");
      this._startStreamKeepalive(ctx);
      if (this._mediaChannelActive && !audioEl.paused) {
        return true;
      }
      this._mediaChannelActive = true;
      this._startingMediaChannel = true;
      try {
        const playPromise = audioEl.play();
        if (playPromise && typeof playPromise.then === "function") {
          playPromise
            .then(() => {
              this._startingMediaChannel = false;
              this._mediaAudioPlaying = true;
              this.dispatchEvent(new CustomEvent("channelstatechange", { detail: this.mediaChannelActive }));
            })
            .catch(() => {
              this._startingMediaChannel = false;
              this._mediaAudioPlaying = false;
              this._mediaChannelActive = false;
              this._stopStreamKeepalive();
              this._connectOutput("destination");
              this.dispatchEvent(new CustomEvent("channelstatechange", { detail: this.mediaChannelActive }));
            });
        }
      } catch {
        this._startingMediaChannel = false;
        this._mediaAudioPlaying = false;
        this._mediaChannelActive = false;
        this._stopStreamKeepalive();
        this._connectOutput("destination");
      }
      return this._mediaChannelActive;
    }

    // 跨平台統一 media-element 模式：
    // Web Audio 直接輸出至 ctx.destination，並以 12 秒循環極微弱音訊（優先使用靜態 MP3，失敗則自動回退 44.1kHz WAV Blob）
    // 讓 Android Chrome/PWA 觸發真實 STREAM_MUSIC AudioFocus + 系統媒體通知列 + 鎖屏控制 + 前景媒體服務，
    // 同時讓 iOS Safari/PWA 穩固維持 AVAudioSession Playback 通道與鎖屏心跳。
    this._connectOutput("destination");
    if (audioEl.srcObject) {
      audioEl.srcObject = null;
    }

    const desiredUrl = this._getCompanionAudioUrl();
    if (!desiredUrl) {
      return false;
    }
    const currentAttrSrc = audioEl.getAttribute("src");
    if (currentAttrSrc !== desiredUrl) {
      audioEl.setAttribute("src", desiredUrl);
    }
    audioEl.loop = true;
    audioEl.muted = false;
    audioEl.volume = 1;

    // 若伴隨音訊已在播放或啟動中，切歌時直接延續，避免重複呼叫 play() 觸發手勢過期或中斷
    if (this._mediaChannelActive && (!audioEl.paused || this._startingMediaChannel)) {
      return true;
    }

    this._mediaChannelActive = true;
    this._startingMediaChannel = true;
    const startPlayback = (allowWavFallback) => {
      try {
        const playPromise = audioEl.play();
        if (playPromise && typeof playPromise.then === "function") {
          playPromise
            .then(() => {
              this._startingMediaChannel = false;
              this._mediaAudioPlaying = true;
              this.dispatchEvent(new CustomEvent("channelstatechange", { detail: this.mediaChannelActive }));
            })
            .catch(() => {
              // 若靜態 MP3 因離線或路徑載入失敗，自動回退至內建 44.1kHz 12 秒 WAV Blob URL 重試
              if (allowWavFallback && this._mediaChannelAudioUrl) {
                const wavUrl = this._getCompanionAudioUrl({ forceWavFallback: true });
                if (wavUrl && audioEl.getAttribute("src") !== wavUrl) {
                  audioEl.setAttribute("src", wavUrl);
                  startPlayback(false);
                  return;
                }
              }
              this._startingMediaChannel = false;
              this._mediaAudioPlaying = false;
              this._mediaChannelActive = false;
              this.dispatchEvent(new CustomEvent("channelstatechange", { detail: this.mediaChannelActive }));
            });
        } else {
          this._startingMediaChannel = false;
          this._mediaAudioPlaying = !audioEl.paused;
        }
      } catch {
        this._startingMediaChannel = false;
        this._mediaAudioPlaying = false;
        this._mediaChannelActive = false;
      }
    };
    startPlayback(true);
    return this._mediaChannelActive;
  }

  /**
   * 釋放系統音樂／影片播放通道，並切回直接輸出（確保暫停時手動點按琴鍵仍有聲音）
   */
  releaseMediaChannel({ resetSession = false } = {}) {
    this._mediaChannelActive = false;
    this._startingMediaChannel = false;
    this._mediaAudioPlaying = false;
    this._stopStreamKeepalive();
    if (this._mediaAudioEl && !this._mediaAudioEl.paused) {
      this._ignoreNextAudioPause = true;
      try {
        this._mediaAudioEl.pause();
      } catch {
        // 忽略 pause 例外
      }
    }
    if (this._outputTarget === "stream" && this._ctx) {
      this._connectOutput("destination");
    }
    // iOS 保留 playback session，避免停止後再次點擊或彈琴鍵被實體靜音開關靜音或觸發 WebKit 音訊路由異常
    if (resetSession && !isIOSDevice() && typeof navigator !== "undefined" && navigator.audioSession) {
      try {
        navigator.audioSession.type = "auto";
      } catch {
        // 忽略 audioSession 例外
      }
    }
    this.dispatchEvent(new CustomEvent("channelstatechange", { detail: this.mediaChannelActive }));
  }

  _applyToneEq(time, immediate = false) {
    if (!this._eqPresence || !this._eqHighShelf) return;
    // tone = 0 (柔和毛氈) -> -6.5dB @ 3.15kHz, -8dB @ 5.6kHz
    // tone = 0.5 (標準平台鋼琴) -> -3.2dB @ 3.15kHz, -3.5dB @ 5.6kHz
    // tone = 1.0 (明亮清脆) -> -0.5dB @ 3.15kHz, +0.5dB @ 5.6kHz
    const presenceGain = -6.5 + this._tone * 6.0;
    const highShelfGain = -8.0 + this._tone * 8.5;
    if (immediate) {
      this._eqPresence.gain.value = presenceGain;
      this._eqHighShelf.gain.value = highShelfGain;
    } else {
      this._eqPresence.gain.setTargetAtTime(presenceGain, time, 0.03);
      this._eqHighShelf.gain.setTargetAtTime(highShelfGain, time, 0.03);
    }
  }

  _decodeAudioBuffer(ctx, arrayBuf) {
    return new Promise((resolve, reject) => {
      try {
        const maybePromise = ctx.decodeAudioData(
          arrayBuf,
          (decoded) => resolve(decoded),
          (err) => reject(err ?? new Error("decodeAudioData failed"))
        );
        if (maybePromise && typeof maybePromise.then === "function") {
          maybePromise.then(resolve, reject);
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * 非同步預載 30 組 Yamaha C5 原聲平台鋼琴錄音取樣
   */
  async preloadSamples({ onProgress } = {}) {
    if (this._sampleBuffers.size === SAMPLE_MAP.length) {
      return this.sampleProgress;
    }
    if (this._preloadPromise) {
      return this._preloadPromise;
    }
    if (typeof this._fetchImpl !== "function") {
      return this.sampleProgress;
    }

    this._preloadPromise = (async () => {
      const decodeCtx = this._getDecodeContext();
      if (!decodeCtx) {
        return this.sampleProgress;
      }
      const queue = [...PRIORITY_LOAD_ORDER];
      const concurrency = 6;

      const worker = async () => {
        while (queue.length > 0) {
          const sampleMidi = queue.shift();
          if (sampleMidi === undefined || this._sampleBuffers.has(sampleMidi)) continue;
          const noteName = SAMPLE_NAME_BY_MIDI.get(sampleMidi);
          const url = `${this._sampleBaseUrl}/${noteName}.mp3`;
          try {
            const res = await this._fetchImpl(url);
            if (!res.ok) continue;
            const arrayBuf = await res.arrayBuffer();
            const activeDecodeCtx = this._ctx && this._ctx.state !== "closed" ? this._ctx : decodeCtx;
            const audioBuf = await this._decodeAudioBuffer(activeDecodeCtx, arrayBuf.slice(0));
            this._sampleBuffers.set(sampleMidi, audioBuf);
            this._loadedCount = this._sampleBuffers.size;

            const progress = this.sampleProgress;
            onProgress?.(progress);
            this.dispatchEvent(new CustomEvent("sampleloadprogress", { detail: progress }));
          } catch {
            // 單一取樣失敗不中斷整體，會由鄰近取樣或合成器自動補位
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      const finalProgress = this.sampleProgress;
      if (finalProgress.loaded > 0) {
        this.dispatchEvent(new CustomEvent("sampleready", { detail: finalProgress }));
      }
      return finalProgress;
    })();

    try {
      return await this._preloadPromise;
    } finally {
      this._preloadPromise = null;
    }
  }

  _findClosestSample(midi) {
    if (this._sampleBuffers.size === 0) return null;
    const ideal = clamp(Math.round((midi - 21) / 3) * 3 + 21, 21, 108);
    if (this._sampleBuffers.has(ideal)) {
      return { sampleMidi: ideal, buffer: this._sampleBuffers.get(ideal) };
    }
    let bestMidi = null;
    let bestDist = Infinity;
    for (const loadedMidi of this._sampleBuffers.keys()) {
      const dist = Math.abs(loadedMidi - midi);
      if (dist < bestDist) {
        bestDist = dist;
        bestMidi = loadedMidi;
      }
    }
    // 超過 6 個半音差距時改用溫潤合成音色，避免過度變調造成音色失真
    if (bestMidi !== null && bestDist <= 6) {
      return { sampleMidi: bestMidi, buffer: this._sampleBuffers.get(bestMidi) };
    }
    return null;
  }

  async resume() {
    this._ensurePlaybackAudioSession();
    const ctx = this._ensureContext();
    // 同時處理標準 "suspended" 與 iOS Safari 專屬 "interrupted" 狀態，並加入逾時保護避免非手勢下永久卡死
    if (ctx.state !== "running" && typeof ctx.resume === "function") {
      try {
        await Promise.race([
          ctx.resume(),
          new Promise((resolve) => setTimeout(resolve, 400)),
        ]);
      } catch {
        // 忽略自動播放政策拒絕，待下一次手勢自動恢復
      }
    }
    return ctx;
  }

  setVolume(value) {
    this._volume = clamp(value, 0, 1.5);
    if (this._masterGain && this._ctx) {
      this._masterGain.gain.setTargetAtTime(this._volume, this._ctx.currentTime, 0.02);
    }
  }

  setReverb(mix) {
    this._reverbMix = clamp(mix, 0, 0.8);
    if (this._wetGain && this._dryGain && this._ctx) {
      this._wetGain.gain.setTargetAtTime(this._reverbMix, this._ctx.currentTime, 0.03);
      this._dryGain.gain.setTargetAtTime(1 - this._reverbMix * 0.3, this._ctx.currentTime, 0.03);
    }
  }

  /**
   * 調整鋼琴音色柔和度／明亮感（0 = 溫潤柔音毛氈，0.5 = 標準原聲鋼琴，1 = 明亮清脆）
   */
  setTone(tone) {
    this._tone = clamp(tone, 0, 1);
    if (this._ctx) {
      this._applyToneEq(this._ctx.currentTime);
    }
  }

  /**
   * 調整延音踏板／琴弦自然共鳴尾音（0 = 乾脆斷奏，0.45 = 自然半踏板，1 = 長延音踏板）
   */
  setSustain(sustain) {
    this._sustain = clamp(sustain, 0, 1);
  }

  setEngineMode(mode) {
    this._engineMode = mode === "synth" ? "synth" : "sample";
    if (this._engineMode === "sample" && this._sampleBuffers.size === 0 && typeof window !== "undefined") {
      this.preloadSamples().catch(() => { });
    }
  }

  /**
   * 排程單顆鋼琴音符（優先使用真實平台鋼琴取樣，離線或未就緒時無縫切換溫潤合成器）
   */
  triggerNote({ pitch, velocity = 80, durationSec = 0.5, when = null }) {
    const ctx = this._ensureContext();
    const startTime = Math.max(ctx.currentTime, when ?? ctx.currentTime);
    const midi = clamp(Math.round(pitch), 21, 108);

    // 同音重複擊弦時（真實鋼琴同一條弦被再次敲擊），平滑淡出前一顆同音高聲部，消除高頻疊加尖銳相干
    const prevSameKey = this._voicesByPitch.get(midi);
    if (prevSameKey) {
      prevSameKey.releaseAt(startTime, 0.028);
    }

    if (this._activeVoices.size >= this._maxVoices) {
      const now = ctx.currentTime;
      let victim = null;
      for (const v of this._activeVoices) {
        if (v.isReleased) {
          victim = v;
          break;
        }
        if (!victim && (v.startTime ?? 0) <= now) {
          victim = v;
        }
      }
      if (!victim) {
        victim = this._activeVoices.values().next().value;
      }
      if (victim) {
        victim.releaseAt(now, 0.03);
      }
    }

    const sampleHit = this._engineMode === "sample" ? this._findClosestSample(midi) : null;
    const voice = sampleHit
      ? this._triggerSampleVoice(ctx, sampleHit, midi, velocity, durationSec, startTime)
      : this._triggerWarmSynthVoice(ctx, midi, velocity, durationSec, startTime);

    this._voicesByPitch.set(midi, voice);
    return voice;
  }

  /**
   * 真實 Yamaha C5 平台鋼琴取樣發聲（含毛氈琴槌動態濾波 + 真實制音器曲線）
   */
  _triggerSampleVoice(ctx, { sampleMidi, buffer }, midi, velocity, durationSec, startTime) {
    const velNorm = clamp(velocity / 127, 0.03, 1);
    const regComp = registerGainCompensation(midi);
    // 真實鋼琴力度曲線（弱音極細膩，強音飽滿）
    const noteGain = Math.pow(velNorm, 1.65) * 0.92 * regComp;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const semitoneDiff = midi - sampleMidi;
    if (semitoneDiff !== 0) {
      src.playbackRate.setValueAtTime(Math.pow(2, semitoneDiff / 12), startTime);
    }

    // 力度感應毛氈琴槌低通濾波：弱奏時溫暖柔和，高音區限制刺耳泛音上限
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.setValueAtTime(0.5, startTime);
    const freq = midiToFreq(midi);
    const brightnessScale = 0.65 + this._tone * 0.75;
    const maxTrebleCutoff = midi > 76 ? 5800 + this._tone * 3600 : 12000;
    const cutoff = clamp(
      freq * (1.8 + Math.pow(velNorm, 1.2) * 7.5) * brightnessScale,
      380,
      maxTrebleCutoff
    );
    filter.frequency.setValueAtTime(cutoff, startTime);

    // 真實鋼琴制音器物理：
    // - MIDI >= 89 (F6~C8) 在真實平台鋼琴上「沒有制音器」，即使短觸鍵也會自然共鳴衰減
    // - 中低音區加入適度半踏板延音，避免曲譜中短 tick 音符聽起來像生硬斷音
    const minRingSec = midi >= 89 ? 0.65 : 0.16 + this._sustain * 0.42;
    const holdSec = clamp(Math.max(durationSec, minRingSec), 0.12, 10.0);
    const noteOffTime = startTime + holdSec;
    const releaseTau = midi >= 89 ? 0.34 : 0.12 + this._sustain * 0.24;
    const stopTime = Math.min(startTime + buffer.duration / Math.pow(2, semitoneDiff / 12), noteOffTime + releaseTau * 5.5);

    const ampGain = ctx.createGain();
    ampGain.gain.setValueAtTime(0.0001, startTime);
    ampGain.gain.linearRampToValueAtTime(noteGain, startTime + 0.0025);
    ampGain.gain.setTargetAtTime(0.0001, noteOffTime, releaseTau);

    const panner =
      typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.setValueAtTime(clamp(((midi - 60) / 48) * 0.38, -0.42, 0.42), startTime);
    }

    src.connect(filter);
    filter.connect(ampGain);
    if (panner) {
      ampGain.connect(panner);
      panner.connect(this._voiceBus);
    } else {
      ampGain.connect(this._voiceBus);
    }

    src.start(startTime);
    src.stop(Math.max(startTime + 0.05, stopTime));

    let released = false;
    const voice = {
      startTime,
      get isReleased() {
        return released;
      },
      releaseAt: (time, tau = 0.03) => {
        if (released) return;
        released = true;
        try {
          if (startTime > time) {
            ampGain.gain.cancelScheduledValues(0);
            ampGain.gain.setValueAtTime(0, time);
            src.stop(time);
            return;
          }
          ampGain.gain.cancelScheduledValues(time);
          ampGain.gain.setTargetAtTime(0.0001, time, tau);
          src.stop(Math.max(time + 0.02, time + tau * 5));
        } catch {
          // 忽略已結束的音源
        }
      },
    };

    this._activeVoices.add(voice);
    src.onended = () => {
      this._activeVoices.delete(voice);
      if (this._voicesByPitch.get(midi) === voice) {
        this._voicesByPitch.delete(midi);
      }
      try {
        src.disconnect();
        filter.disconnect();
        ampGain.disconnect();
        panner?.disconnect();
      } catch {
        // 忽略清理例外
      }
    };

    return voice;
  }

  /**
   * 溫潤木質合成鋼琴備援（離線或取樣尚未載入完成前使用）
   */
  _triggerWarmSynthVoice(ctx, midi, velocity, durationSec, startTime) {
    const freq = midiToFreq(midi);
    const velNorm = clamp(velocity / 127, 0.03, 1);
    const regComp = registerGainCompensation(midi);
    const peakGain = Math.pow(velNorm, 1.6) * 0.24 * regComp;

    const tNorm = (midi - 21) / 87;
    const naturalDecaySec = 4.8 * Math.pow(0.18, tNorm);
    const minRingSec = midi >= 89 ? 0.55 : 0.16 + this._sustain * 0.35;
    const holdSec = clamp(Math.max(durationSec, minRingSec), 0.1, 8.0);
    const noteOffTime = startTime + holdSec;
    const releaseTau = midi >= 89 ? 0.24 : 0.1 + this._sustain * 0.18;
    const stopTime = noteOffTime + releaseTau * 5.2;

    const wave =
      midi < 48
        ? this._waves.bass
        : midi < 68
          ? this._waves.mid
          : midi < 82
            ? this._waves.highMid
            : this._waves.treble;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.setPeriodicWave(wave);
    osc2.setPeriodicWave(wave);
    osc1.frequency.setValueAtTime(freq, startTime);
    osc2.frequency.setValueAtTime(freq, startTime);
    const detuneCents = midi < 48 ? 0.6 : midi > 80 ? 0.45 : 1.05;
    osc1.detune.setValueAtTime(-detuneCents, startTime);
    osc2.detune.setValueAtTime(detuneCents, startTime);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.setValueAtTime(0.5, startTime);
    const brightness = 0.65 + this._tone * 0.7;
    const maxOpen = midi > 76 ? 4200 + this._tone * 2200 : 9500;
    const openCutoff = clamp(freq * (1.7 + velNorm * 4.2) * brightness, 300, maxOpen);
    const warmCutoff = clamp(freq * (1.1 + velNorm * 1.15), 220, 3600);
    filter.frequency.setValueAtTime(openCutoff, startTime);
    filter.frequency.exponentialRampToValueAtTime(
      warmCutoff,
      startTime + clamp(0.1 + (1 - tNorm) * 0.25, 0.08, 0.38)
    );

    const ampGain = ctx.createGain();
    ampGain.gain.setValueAtTime(0.0001, startTime);
    // 稍柔和的毛氈起音（6ms~8ms），避免電子合成器尖銳滴答聲
    const attackSec = midi > 76 ? 0.0075 : 0.005;
    ampGain.gain.linearRampToValueAtTime(peakGain, startTime + attackSec);
    ampGain.gain.setTargetAtTime(0.0001, startTime + attackSec + 0.002, naturalDecaySec * 0.38);
    ampGain.gain.setTargetAtTime(0.0001, noteOffTime, releaseTau);

    // 低頻木質觸鍵聲（僅 160~380Hz，不產生高頻噪音尖刺）
    const thumpSrc = ctx.createBufferSource();
    thumpSrc.buffer = this._thumpBuffer;
    const thumpFilter = ctx.createBiquadFilter();
    thumpFilter.type = "lowpass";
    thumpFilter.frequency.setValueAtTime(340, startTime);
    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(Math.pow(velNorm, 1.7) * 0.035 * regComp, startTime);

    const panner =
      typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.setValueAtTime(clamp(((midi - 60) / 48) * 0.38, -0.42, 0.42), startTime);
    }

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(ampGain);
    thumpSrc.connect(thumpFilter);
    thumpFilter.connect(thumpGain);

    if (panner) {
      ampGain.connect(panner);
      thumpGain.connect(panner);
      panner.connect(this._voiceBus);
    } else {
      ampGain.connect(this._voiceBus);
      thumpGain.connect(this._voiceBus);
    }

    osc1.start(startTime);
    osc2.start(startTime);
    thumpSrc.start(startTime);
    osc1.stop(stopTime);
    osc2.stop(stopTime);

    let released = false;
    const voice = {
      startTime,
      get isReleased() {
        return released;
      },
      releaseAt: (time, tau = 0.03) => {
        if (released) return;
        released = true;
        try {
          if (startTime > time) {
            ampGain.gain.cancelScheduledValues(0);
            ampGain.gain.setValueAtTime(0, time);
            osc1.stop(time);
            osc2.stop(time);
            try { thumpSrc.stop(time); } catch { }
            return;
          }
          ampGain.gain.cancelScheduledValues(time);
          ampGain.gain.setTargetAtTime(0.0001, time, tau);
          const cut = time + tau * 5;
          osc1.stop(cut);
          osc2.stop(cut);
        } catch {
          // 忽略已停止的音源
        }
      },
    };

    this._activeVoices.add(voice);
    osc1.onended = () => {
      this._activeVoices.delete(voice);
      if (this._voicesByPitch.get(midi) === voice) {
        this._voicesByPitch.delete(midi);
      }
      try {
        osc1.disconnect();
        osc2.disconnect();
        filter.disconnect();
        ampGain.disconnect();
        thumpSrc.disconnect();
        thumpFilter.disconnect();
        thumpGain.disconnect();
        panner?.disconnect();
      } catch {
        // 忽略清理例外
      }
    };

    return voice;
  }

  /**
   * 使用 OfflineAudioContext 將整首曲目預渲染為單聲道 AudioBuffer（預設 22.05kHz，省記憶體且渲染快）
   * 優先使用已載入的 Yamaha C5 取樣，未載入時自動改用溫潤合成鋼琴引擎。
   */
  async renderNotesToBuffer({
    notes,
    durationMs,
    tempo = 1.0,
    transpose = 0,
    sampleRate = 22050,
    tailSec = 2.2,
  } = {}) {
    const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
    if (!OfflineCtx) {
      throw new Error("此瀏覽器不支援 OfflineAudioContext 離線渲染");
    }
    if (!Array.isArray(notes) || notes.length === 0) {
      throw new Error("沒有可渲染的音符資料");
    }

    const safeTempo = clamp(tempo, 0.25, 2.0);
    const totalSec = Math.max(0.5, (durationMs / 1000) / safeTempo + tailSec);
    const frameCount = Math.ceil(totalSec * sampleRate);
    const offlineCtx = new OfflineCtx(1, frameCount, sampleRate);

    // 建立與即時引擎一致的母帶 EQ + 殘響 + 壓縮鏈
    const eqWarmth = offlineCtx.createBiquadFilter();
    eqWarmth.type = "lowshelf";
    eqWarmth.frequency.value = 210;
    eqWarmth.gain.value = 2.4;

    const eqPresence = offlineCtx.createBiquadFilter();
    eqPresence.type = "peaking";
    eqPresence.frequency.value = 3150;
    eqPresence.Q.value = 1.05;
    eqPresence.gain.value = -6.5 + this._tone * 6.0;

    const eqHighShelf = offlineCtx.createBiquadFilter();
    eqHighShelf.type = "highshelf";
    eqHighShelf.frequency.value = 5600;
    eqHighShelf.gain.value = -8.0 + this._tone * 8.5;

    const dryGain = offlineCtx.createGain();
    dryGain.gain.value = 1 - this._reverbMix * 0.3;

    const wetGain = offlineCtx.createGain();
    wetGain.gain.value = this._reverbMix;

    const convolver = offlineCtx.createConvolver();
    convolver.buffer = createHallImpulseResponse(offlineCtx, 1.5, 3.6);

    const compressor = offlineCtx.createDynamicsCompressor();
    compressor.threshold.value = -15;
    compressor.knee.value = 20;
    compressor.ratio.value = 3.8;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.2;

    const masterGain = offlineCtx.createGain();
    masterGain.gain.value = clamp(this._volume, 0, 1.5);

    const voiceBus = offlineCtx.createGain();
    voiceBus.gain.value = 1.0;

    voiceBus.connect(eqWarmth);
    eqWarmth.connect(eqPresence);
    eqPresence.connect(eqHighShelf);
    eqHighShelf.connect(dryGain);
    eqHighShelf.connect(convolver);
    convolver.connect(wetGain);
    dryGain.connect(compressor);
    wetGain.connect(compressor);
    compressor.connect(masterGain);
    masterGain.connect(offlineCtx.destination);

    // 準備離線合成備援波表（單一取樣缺失時使用）
    const waves = {
      bass: createPianoWave(offlineCtx, [1.0, 0.68, 0.44, 0.26, 0.16, 0.09, 0.05, 0.025]),
      mid: createPianoWave(offlineCtx, [1.0, 0.42, 0.18, 0.07, 0.025]),
      highMid: createPianoWave(offlineCtx, [1.0, 0.22, 0.05]),
      treble: createPianoWave(offlineCtx, [1.0, 0.09]),
    };

    const startLeadSec = 0.02;
    const activeByPitch = new Map();
    const brightnessScale = 0.65 + this._tone * 0.75;

    for (let i = 0; i < notes.length; i += 1) {
      const n = notes[i];
      const startTime = startLeadSec + Math.max(0, (n.startTimeMs / 1000) / safeTempo);
      const durationSec = Math.max(0.06, (n.durationMs / 1000) / safeTempo);
      const midi = clamp(Math.round(n.pitch + transpose), 21, 108);
      const velNorm = clamp((n.velocity ?? 80) / 127, 0.03, 1);
      const regComp = registerGainCompensation(midi);

      // 同音重複擊弦平滑淡出前一顆
      const prev = activeByPitch.get(midi);
      if (prev && startTime > prev.startTime) {
        try {
          prev.gain.gain.cancelScheduledValues(startTime);
          prev.gain.gain.setTargetAtTime(0.0001, startTime, 0.028);
          prev.stop(startTime + 0.16);
        } catch {
          // 忽略排程邊界
        }
      }

      const sampleHit = this._engineMode === "sample" ? this._findClosestSample(midi) : null;
      if (sampleHit) {
        const src = offlineCtx.createBufferSource();
        src.buffer = sampleHit.buffer;
        const semitoneDiff = midi - sampleHit.sampleMidi;
        const rate = semitoneDiff !== 0 ? Math.pow(2, semitoneDiff / 12) : 1;
        if (semitoneDiff !== 0) {
          src.playbackRate.setValueAtTime(rate, startTime);
        }

        const filter = offlineCtx.createBiquadFilter();
        filter.type = "lowpass";
        filter.Q.setValueAtTime(0.5, startTime);
        const freq = midiToFreq(midi);
        const maxTrebleCutoff = midi > 76 ? 5800 + this._tone * 3600 : 12000;
        filter.frequency.setValueAtTime(
          clamp(freq * (1.8 + Math.pow(velNorm, 1.2) * 7.5) * brightnessScale, 380, maxTrebleCutoff),
          startTime
        );

        const minRingSec = midi >= 89 ? 0.65 : 0.16 + this._sustain * 0.42;
        const holdSec = clamp(Math.max(durationSec, minRingSec), 0.12, 10.0);
        const noteOffTime = startTime + holdSec;
        const releaseTau = midi >= 89 ? 0.34 : 0.12 + this._sustain * 0.24;
        const stopTime = Math.min(
          startTime + sampleHit.buffer.duration / rate,
          noteOffTime + releaseTau * 5.5
        );

        const ampGain = offlineCtx.createGain();
        const noteGain = Math.pow(velNorm, 1.65) * 0.92 * regComp;
        ampGain.gain.setValueAtTime(0.0001, startTime);
        ampGain.gain.linearRampToValueAtTime(noteGain, startTime + 0.0025);
        ampGain.gain.setTargetAtTime(0.0001, noteOffTime, releaseTau);

        src.connect(filter);
        filter.connect(ampGain);
        ampGain.connect(voiceBus);

        src.start(startTime);
        src.stop(Math.max(startTime + 0.05, stopTime));
        activeByPitch.set(midi, {
          startTime,
          gain: ampGain,
          stop: (t) => src.stop(Math.max(startTime + 0.04, t)),
        });
      } else {
        const freq = midiToFreq(midi);
        const wave =
          midi < 48 ? waves.bass : midi < 68 ? waves.mid : midi < 82 ? waves.highMid : waves.treble;
        const osc = offlineCtx.createOscillator();
        osc.setPeriodicWave(wave);
        osc.frequency.setValueAtTime(freq, startTime);

        const tNorm = (midi - 21) / 87;
        const naturalDecaySec = 4.8 * Math.pow(0.18, tNorm);
        const minRingSec = midi >= 89 ? 0.55 : 0.16 + this._sustain * 0.35;
        const holdSec = clamp(Math.max(durationSec, minRingSec), 0.1, 8.0);
        const noteOffTime = startTime + holdSec;
        const releaseTau = midi >= 89 ? 0.24 : 0.1 + this._sustain * 0.18;
        const stopTime = noteOffTime + releaseTau * 5.2;

        const ampGain = offlineCtx.createGain();
        const peakGain = Math.pow(velNorm, 1.6) * 0.34 * regComp;
        ampGain.gain.setValueAtTime(0.0001, startTime);
        ampGain.gain.linearRampToValueAtTime(peakGain, startTime + 0.006);
        ampGain.gain.setTargetAtTime(0.0001, startTime + 0.008, naturalDecaySec * 0.38);
        ampGain.gain.setTargetAtTime(0.0001, noteOffTime, releaseTau);

        osc.connect(ampGain);
        ampGain.connect(voiceBus);
        osc.start(startTime);
        osc.stop(Math.max(startTime + 0.05, stopTime));
        activeByPitch.set(midi, {
          startTime,
          gain: ampGain,
          stop: (t) => osc.stop(Math.max(startTime + 0.04, t)),
        });
      }
    }

    return offlineCtx.startRendering();
  }

  stopAll() {
    if (!this._ctx) return;
    const now = this._ctx.currentTime;
    for (const v of [...this._activeVoices]) {
      v.releaseAt(now, 0.025);
    }
    this._activeVoices.clear();
    this._voicesByPitch.clear();
  }
}

/**
 * 曲目時間軸播放器（搭配背景前瞻排程、系統媒體通道管理與 Media Session 鎖屏控制）
 */
export class MusicPlayer extends EventTarget {
  constructor(options = {}) {
    super();
    this.synth = options.synthesizer ?? new PianoSynthesizer(options);
    this._lookaheadSec = options.lookaheadSec ?? 0.16;
    this._backgroundLookaheadSec = options.backgroundLookaheadSec ?? 4.0;
    this._maxLateSec = options.maxLateSec ?? 0.15;
    this._scheduleIntervalMs = options.scheduleIntervalMs ?? 25;
    this._backgroundScheduleIntervalMs = options.backgroundScheduleIntervalMs ?? Math.max(this._scheduleIntervalMs, 250);
    this._backgroundRenderMode = options.backgroundRenderMode === true;
    this._bgSampleRate = options.backgroundRenderSampleRate ?? 22050;
    this._bgRenderStatus = "idle"; // "idle" | "rendering" | "ready" | "error"
    this._bgRenderError = null;
    this._bgRenderKey = null;
    this._bgRenderUrl = null;
    this._bgRenderPromise = null;
    this._bgAudioEl = null;
    this._bgAudioActive = false;
    this._enableMediaSession = options.mediaSession !== false;
    this._album = options.album ?? "Java Music 鋼琴曲庫";
    this._artwork = Array.isArray(options.artwork) ? options.artwork : [];
    this._onNextTrack = options.onNextTrack ?? null;
    this._onPreviousTrack = options.onPreviousTrack ?? null;

    this._song = null;
    this._version = null;
    this._notes = [];
    this._durationMs = 0;

    this._status = "idle"; // "idle" | "ready" | "playing" | "paused"
    this._tempo = clamp(options.tempo ?? 1.0, 0.25, 2.0);
    this._transpose = clamp(Math.round(options.transpose ?? 0), -24, 24);

    this._songOffsetMs = 0;
    this._audioStartCtxTime = 0;
    this._nextNoteIndex = 0;
    this._timer = null;
    this._worker = null;
    this._workerUrl = null;
    this._lastPosSyncAt = 0;

    if (typeof this.synth?.addEventListener === "function") {
      this.synth.addEventListener("channelinterrupted", () => {
        if (this._status === "playing" && !this._bgAudioActive) {
          this.pause();
        }
      });
      this.synth.addEventListener("channelheartbeat", () => {
        if (this._status === "playing" && !this._bgAudioActive) {
          this._schedulerTick();
        }
      });
    }

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      this._onVisibilityChange = () => {
        if (this._status !== "playing") return;
        if (this._bgAudioActive) {
          this._updateMediaSessionPosition(true);
          return;
        }
        if (document.hidden) {
          if (!this.synth.mediaChannelActive?.active) {
            this.synth.acquireMediaChannel?.();
          }
          this._startSchedulerTimer();
          this._schedulerTick();
        } else {
          const p = this.synth.resume?.();
          if (p && typeof p.catch === "function") p.catch(() => { });
          this._startSchedulerTimer();
          this._schedulerTick();
        }
      };
      document.addEventListener("visibilitychange", this._onVisibilityChange);
    }

    this._setupMediaSession();
  }

  /**
   * 於使用者點擊手勢當下同步解鎖音訊與系統媒體通道（避免 await API 後 iOS 手勢權限過期）
   */
  unlockMediaChannel() {
    try {
      if (typeof this.synth.unlockAudio === "function") {
        this.synth.unlockAudio();
      } else {
        const p = this.synth.resume?.();
        if (p && typeof p.catch === "function") p.catch(() => { });
      }
    } catch {
      // 忽略預解鎖錯誤
    }
    try {
      return this.synth.acquireMediaChannel?.() ?? false;
    } catch {
      return false;
    }
  }

  /**
   * 釋放系統音樂／影片播放通道與重置 Media Session 狀態
   */
  releaseMediaChannel() {
    this.synth.releaseMediaChannel?.({ resetSession: true });
    this._setMediaSessionPlaybackState("none");
  }

  get backgroundRenderMode() {
    return this._backgroundRenderMode;
  }

  get backgroundRenderStatus() {
    return this._bgRenderStatus;
  }

  get backgroundAudioActive() {
    return this._bgAudioActive;
  }

  _emitRenderState() {
    this.dispatchEvent(
      new CustomEvent("renderstatechange", {
        detail: {
          mode: this._backgroundRenderMode,
          status: this._bgRenderStatus,
          active: this._bgAudioActive,
          error: this._bgRenderError,
        },
      })
    );
  }

  _currentRenderKey() {
    if (!this._song || !this._version) return null;
    return `${this._song.id}:${this._version.name}:${this._tempo}:${this._transpose}`;
  }

  _revokeBgRenderUrl() {
    if (this._bgAudioEl) {
      try {
        this._bgAudioEl.pause();
        this._bgAudioEl.removeAttribute("src");
        this._bgAudioEl.load?.();
      } catch {
        // 忽略清理例外
      }
    }
    if (this._bgRenderUrl && typeof URL?.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(this._bgRenderUrl);
      } catch {
        // 忽略
      }
    }
    this._bgRenderUrl = null;
    this._bgRenderKey = null;
    this._bgAudioActive = false;
    this._bgRenderStatus = "idle";
    this._bgRenderError = null;
    this._emitRenderState();
  }

  _ensureBgAudioEl() {
    if (this._bgAudioEl || typeof document === "undefined") {
      return this._bgAudioEl;
    }
    const audioEl = document.createElement("audio");
    audioEl.playsInline = true;
    audioEl.setAttribute("playsinline", "");
    audioEl.setAttribute("webkit-playsinline", "");
    audioEl.setAttribute("aria-hidden", "true");
    audioEl.style.position = "fixed";
    audioEl.style.left = "-9999px";
    audioEl.style.top = "-9999px";
    audioEl.style.width = "1px";
    audioEl.style.height = "1px";
    audioEl.style.opacity = "0.001";
    audioEl.style.pointerEvents = "none";
    audioEl.preload = "auto";
    if (document.body && !audioEl.parentNode) {
      document.body.appendChild(audioEl);
    }

    audioEl.addEventListener("timeupdate", () => {
      if (this._bgAudioActive && this._status === "playing") {
        this._updateMediaSessionPosition(false);
      }
    });
    audioEl.addEventListener("ended", () => {
      if (!this._bgAudioActive) return;
      this._bgAudioActive = false;
      this._status = "ready";
      this._songOffsetMs = this._durationMs;
      this._emitState();
      this._emitRenderState();
      this.dispatchEvent(new CustomEvent("ended", { detail: this.getState() }));
    });
    audioEl.addEventListener("pause", () => {
      if (this._bgAudioActive && this._status === "playing" && !audioEl.ended) {
        this._songOffsetMs = clamp(audioEl.currentTime * 1000, 0, this._durationMs);
        this._status = "paused";
        this._setMediaSessionPlaybackState("paused");
        this._updateMediaSessionPosition(true);
        this._emitState();
      }
    });

    this._bgAudioEl = audioEl;
    return audioEl;
  }

  async _ensureBackgroundAudioRendered() {
    const key = this._currentRenderKey();
    if (!key || !this._notes.length) {
      throw new Error("目前沒有已載入的曲目");
    }
    if (this._bgRenderUrl && this._bgRenderKey === key) {
      this._bgRenderStatus = "ready";
      this._emitRenderState();
      return this._bgRenderUrl;
    }
    if (this._bgRenderPromise) {
      return this._bgRenderPromise;
    }
    if (typeof this.synth.renderNotesToBuffer !== "function") {
      throw new Error("目前的音源引擎不支援離線渲染");
    }

    this._bgRenderStatus = "rendering";
    this._bgRenderError = null;
    this._emitRenderState();

    const notesSnapshot = this._notes;
    const durationSnapshot = this._durationMs;
    const tempoSnapshot = this._tempo;
    const transposeSnapshot = this._transpose;

    this._bgRenderPromise = (async () => {
      try {
        const buffer = await this.synth.renderNotesToBuffer({
          notes: notesSnapshot,
          durationMs: durationSnapshot,
          tempo: tempoSnapshot,
          transpose: transposeSnapshot,
          sampleRate: this._bgSampleRate,
        });
        const wavBlob = audioBufferToWavBlob(buffer);
        const url = URL.createObjectURL(wavBlob);

        // 若渲染途中已切歌或關閉背景模式，釋放剛生成的 Blob URL
        if (!this._backgroundRenderMode || this._currentRenderKey() !== key) {
          URL.revokeObjectURL(url);
          return null;
        }

        if (this._bgRenderUrl && this._bgRenderUrl !== url) {
          try {
            URL.revokeObjectURL(this._bgRenderUrl);
          } catch { }
        }
        this._bgRenderUrl = url;
        this._bgRenderKey = key;
        this._bgRenderStatus = "ready";
        this._emitRenderState();
        return url;
      } catch (err) {
        this._bgRenderStatus = "error";
        this._bgRenderError = err?.message ?? String(err);
        this._emitRenderState();
        throw err;
      } finally {
        this._bgRenderPromise = null;
      }
    })();

    return this._bgRenderPromise;
  }

  /**
   * 切換「背景播放模式」（離線渲染為 WAV 交由原生 <audio> 播放，解決關螢幕卡頓）
   */
  async setBackgroundRenderMode(enabled) {
    const next = Boolean(enabled);
    if (next === this._backgroundRenderMode) {
      return this._bgRenderStatus;
    }
    this._backgroundRenderMode = next;
    const wasPlaying = this._status === "playing";
    const resumeMs = this.getCurrentTimeMs();

    if (!next) {
      const wasBgActive = this._bgAudioActive;
      this._revokeBgRenderUrl();
      if (wasPlaying && wasBgActive) {
        this._songOffsetMs = resumeMs;
        this._status = "paused";
        await this.play();
      }
      return this._bgRenderStatus;
    }

    // 開啟背景播放模式：若已有曲目且正在播放，先在背景渲染，完成後無縫接管
    this._emitRenderState();
    if (this._notes.length > 0 && wasPlaying) {
      try {
        await this._ensureBackgroundAudioRendered();
        if (this._backgroundRenderMode && this._status === "playing" && !this._bgAudioActive) {
          const switchMs = this.getCurrentTimeMs();
          this._clearTimer();
          this.synth.stopAll();
          this.synth.releaseMediaChannel?.({ resetSession: false });
          this._songOffsetMs = switchMs;
          await this._startBgAudioAt(switchMs);
        }
      } catch {
        // 渲染失敗時保留原本 Web Audio 播放，不中斷使用者聽歌
      }
    }
    return this._bgRenderStatus;
  }

  async _startBgAudioAt(startMs) {
    const audioEl = this._ensureBgAudioEl();
    if (!audioEl || !this._bgRenderUrl) {
      throw new Error("背景音訊尚未準備完成");
    }
    if (audioEl.getAttribute("src") !== this._bgRenderUrl) {
      audioEl.setAttribute("src", this._bgRenderUrl);
    }
    const targetSec = clamp(startMs / 1000, 0, Math.max(0, this._durationMs / 1000));
    audioEl.volume = clamp(this.synth._volume ?? 0.85, 0, 1);
    this._bgAudioActive = true;
    try {
      audioEl.currentTime = targetSec;
    } catch {
      // 某些瀏覽器需在 metadata 載入後才能設定 currentTime
    }
    const playPromise = audioEl.play();
    if (playPromise && typeof playPromise.then === "function") {
      await playPromise;
    }
    if (Math.abs(audioEl.currentTime - targetSec) > 0.35 && targetSec > 0) {
      try {
        audioEl.currentTime = targetSec;
      } catch { }
    }
    this._status = "playing";
    this._setMediaSessionPlaybackState("playing");
    this._updateMediaSessionPosition(true);
    this._emitState();
    this._emitRenderState();
  }

  load(song, versionIndexOrName = 0, { keepMediaChannel = false } = {}) {
    this.stop({ keepMediaChannel });

    let version = null;
    if (Array.isArray(song?.versions)) {
      if (typeof versionIndexOrName === "number") {
        version = song.versions[versionIndexOrName] ?? song.versions[0];
      } else if (typeof versionIndexOrName === "string") {
        const key = versionIndexOrName.toLowerCase();
        version =
          song.versions.find((v) => v.name.toLowerCase() === key) ?? song.versions[0];
      } else {
        version = song.versions[0];
      }
    } else if (Array.isArray(song?.notes)) {
      version = song;
    }

    if (!version || !Array.isArray(version.notes)) {
      throw new Error("無效的曲目或音符資料");
    }

    const tickMs = song.tickMs ?? 50;
    this._song = song;
    this._version = version;
    this._notes = version.notes
      .map((n) => {
        const tick = Array.isArray(n) ? n[0] : n.tick;
        const pitch = Array.isArray(n) ? n[1] : n.pitch;
        const velocity = Array.isArray(n) ? n[2] : n.velocity;
        const durationTicks = Array.isArray(n) ? n[3] : n.durationTicks;
        const startTimeMs = Array.isArray(n) ? tick * tickMs : n.startTimeMs ?? tick * tickMs;
        const durationMs = Array.isArray(n)
          ? durationTicks * tickMs
          : n.durationMs ?? durationTicks * tickMs;
        return { tick, pitch, velocity, durationTicks, startTimeMs, durationMs };
      })
      .sort((a, b) => a.startTimeMs - b.startTimeMs);

    this._durationMs =
      version.durationMs ??
      this._notes.reduce((m, n) => Math.max(m, n.startTimeMs + n.durationMs), 0);

    this._revokeBgRenderUrl();
    this._songOffsetMs = 0;
    this._nextNoteIndex = 0;
    this._status = "ready";
    this._updateMediaSessionMetadata();
    this._emitState();
    return this.getState();
  }

  async play() {
    if (!this._notes.length) return;
    if (this._status === "playing") return;

    if (this._songOffsetMs >= this._durationMs) {
      this._songOffsetMs = 0;
      this._nextNoteIndex = 0;
    }

    if (this._backgroundRenderMode && typeof document !== "undefined") {
      this.synth.unlockAudio?.();
      try {
        await this._ensureBackgroundAudioRendered();
        if (this._backgroundRenderMode && this._bgRenderUrl) {
          this._clearTimer();
          this.synth.stopAll();
          this.synth.releaseMediaChannel?.({ resetSession: false });
          await this._startBgAudioAt(this._songOffsetMs);
          return;
        }
      } catch {
        // 離線渲染失敗時自動退回標準 Web Audio 播放
      }
    }

    this.synth.unlockAudio?.();
    this.synth.acquireMediaChannel?.();
    const ctx = await this.synth.resume();

    this._nextNoteIndex = this._findNoteIndexAt(this._songOffsetMs);
    this._audioStartCtxTime = ctx.currentTime + 0.03;
    this._status = "playing";
    this._setMediaSessionPlaybackState("playing");
    this._updateMediaSessionPosition(true);
    this._emitState();

    this._clearTimer();
    this._schedulerTick();
    this._startSchedulerTimer();
  }

  pause() {
    if (this._status !== "playing") return;
    this._songOffsetMs = this.getCurrentTimeMs();
    if (this._bgAudioActive && this._bgAudioEl) {
      try {
        this._bgAudioEl.pause();
      } catch { }
    }
    this._clearTimer();
    this.synth.stopAll();
    this.synth.releaseMediaChannel?.({ resetSession: false });
    this._status = "paused";
    this._setMediaSessionPlaybackState("paused");
    this._updateMediaSessionPosition(true);
    this._emitState();
  }

  stop({ keepMediaChannel = false } = {}) {
    this._clearTimer();
    this.synth.stopAll();
    if (this._bgAudioEl) {
      try {
        this._bgAudioEl.pause();
        this._bgAudioEl.currentTime = 0;
      } catch { }
    }
    this._bgAudioActive = false;
    if (!keepMediaChannel) {
      this.synth.releaseMediaChannel?.({ resetSession: true });
      this._setMediaSessionPlaybackState("none");
    }
    this._songOffsetMs = 0;
    this._nextNoteIndex = 0;
    this._status = this._notes.length ? "ready" : "idle";
    this._emitState();
  }

  async seek(targetMs) {
    const clamped = clamp(targetMs, 0, this._durationMs);
    const wasPlaying = this._status === "playing";
    if (this._bgAudioActive && this._bgAudioEl) {
      this._songOffsetMs = clamped;
      try {
        this._bgAudioEl.currentTime = clamped / 1000;
      } catch { }
      this._updateMediaSessionPosition(true);
      this._emitState();
      return;
    }
    this._clearTimer();
    this.synth.stopAll();
    this._songOffsetMs = clamped;
    this._nextNoteIndex = this._findNoteIndexAt(clamped);

    if (wasPlaying) {
      this.synth.acquireMediaChannel?.();
      const ctx = await this.synth.resume();
      this._audioStartCtxTime = ctx.currentTime + 0.02;
      this._schedulerTick();
      this._startSchedulerTimer();
    }
    this._updateMediaSessionPosition(true);
    this._emitState();
  }

  setTempo(tempo) {
    const nextTempo = clamp(tempo, 0.25, 2.0);
    if (nextTempo === this._tempo) return;
    if (this._status === "playing") {
      this._songOffsetMs = this.getCurrentTimeMs();
      this._audioStartCtxTime = this.synth.audioContext.currentTime;
    }
    this._tempo = nextTempo;
    this._updateMediaSessionPosition(true);
    this._emitState();
  }

  setTranspose(semitones) {
    this._transpose = clamp(Math.round(semitones), -24, 24);
    this._emitState();
  }

  setVolume(volume) {
    this.synth.setVolume(volume);
    if (this._bgAudioEl) {
      this._bgAudioEl.volume = clamp(volume, 0, 1);
    }
  }

  setReverb(mix) {
    this.synth.setReverb(mix);
  }

  setTone(tone) {
    this.synth.setTone?.(tone);
  }

  setSustain(sustain) {
    this.synth.setSustain?.(sustain);
  }

  getCurrentTimeMs() {
    if (this._status !== "playing") {
      return this._songOffsetMs;
    }
    if (this._bgAudioActive && this._bgAudioEl) {
      return clamp(this._bgAudioEl.currentTime * 1000, 0, this._durationMs);
    }
    const elapsedSec = Math.max(0, this.synth.audioContext.currentTime - this._audioStartCtxTime);
    return clamp(this._songOffsetMs + elapsedSec * 1000 * this._tempo, 0, this._durationMs);
  }

  getNotes() {
    return this._notes;
  }

  getState() {
    return {
      status: this._status,
      currentTimeMs: this.getCurrentTimeMs(),
      durationMs: this._durationMs,
      tempo: this._tempo,
      transpose: this._transpose,
      song: this._song
        ? { id: this._song.id, title: this._song.title, categories: this._song.categories }
        : null,
      version: this._version
        ? {
          name: this._version.name,
          noteCount: this._notes.length,
          durationMs: this._durationMs,
        }
        : null,
    };
  }

  _findNoteIndexAt(timeMs) {
    let lo = 0;
    let hi = this._notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this._notes[mid].startTimeMs < timeMs) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  _schedulerTick() {
    if (this._status !== "playing") return;
    const ctx = this.synth.audioContext;
    if (ctx.state && ctx.state !== "running") {
      const p = this.synth.resume?.();
      if (p && typeof p.catch === "function") p.catch(() => { });
    }
    const now = ctx.currentTime;
    const isHidden = typeof document !== "undefined" && document.hidden;
    const lookahead = isHidden
      ? Math.max(this._lookaheadSec, this._backgroundLookaheadSec)
      : this._lookaheadSec;
    const horizonSongMs =
      this._songOffsetMs + Math.max(0, now + lookahead - this._audioStartCtxTime) * 1000 * this._tempo;

    while (
      this._nextNoteIndex < this._notes.length &&
      this._notes[this._nextNoteIndex].startTimeMs <= horizonSongMs
    ) {
      const n = this._notes[this._nextNoteIndex];
      const deltaSongSec = Math.max(0, (n.startTimeMs - this._songOffsetMs) / 1000 / this._tempo);
      const when = this._audioStartCtxTime + deltaSongSec;

      // 背景短暫節流後，略過已嚴重逾期的音符，避免所有漏拍擠在同一瞬間同時炸音
      if (when < now - this._maxLateSec) {
        this._nextNoteIndex += 1;
        continue;
      }

      const durationSec = Math.max(0.06, n.durationMs / 1000 / this._tempo);
      const pitch = clamp(n.pitch + this._transpose, 21, 108);

      this.synth.triggerNote({
        pitch,
        velocity: n.velocity,
        durationSec,
        when,
      });

      this._nextNoteIndex += 1;
    }

    this._updateMediaSessionPosition(false);

    if (this._nextNoteIndex >= this._notes.length && this.getCurrentTimeMs() >= this._durationMs) {
      this._clearTimer();
      this._status = "ready";
      this._songOffsetMs = this._durationMs;
      this._emitState();
      this.dispatchEvent(new CustomEvent("ended", { detail: this.getState() }));
    }
  }

  _startSchedulerTimer() {
    this._clearTimer();
    const isHidden = typeof document !== "undefined" && document.hidden;
    const intervalMs = isHidden ? this._backgroundScheduleIntervalMs : this._scheduleIntervalMs;
    if (
      typeof Worker === "function" &&
      typeof Blob === "function" &&
      typeof URL?.createObjectURL === "function"
    ) {
      try {
        const code = `setInterval(() => postMessage(0), ${intervalMs});`;
        const blob = new Blob([code], { type: "application/javascript" });
        this._workerUrl = URL.createObjectURL(blob);
        this._worker = new Worker(this._workerUrl);
        this._worker.onmessage = () => this._schedulerTick();
        return;
      } catch {
        this._clearTimer();
      }
    }
    this._timer = setInterval(() => this._schedulerTick(), intervalMs);
  }

  _clearTimer() {
    if (this._timer !== null) {
      clearInterval(this._timer);
      this._timer = null;
    }
    if (this._worker !== null) {
      try {
        this._worker.terminate();
      } catch {
        // 忽略終止 Worker 例外
      }
      this._worker = null;
    }
    if (this._workerUrl !== null) {
      try {
        URL.revokeObjectURL(this._workerUrl);
      } catch {
        // 忽略釋放 URL 例外
      }
      this._workerUrl = null;
    }
  }

  _setupMediaSession() {
    if (!this._enableMediaSession || typeof navigator === "undefined" || !navigator.mediaSession) {
      return;
    }
    const ms = navigator.mediaSession;
    const setHandler = (action, handler) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // 部分瀏覽器不支援特定 MediaSession action，安全略過
      }
    };

    setHandler("play", () => {
      this.play().catch(() => { });
    });
    setHandler("pause", () => {
      this.pause();
    });
    setHandler("stop", () => {
      this.stop();
    });
    setHandler("previoustrack", () => {
      this._onPreviousTrack?.();
      this.dispatchEvent(new CustomEvent("previoustrack"));
    });
    setHandler("nexttrack", () => {
      this._onNextTrack?.();
      this.dispatchEvent(new CustomEvent("nexttrack"));
    });
    setHandler("seekbackward", (details) => {
      const offsetMs = (details?.seekOffset ?? 10) * 1000;
      this.seek(this.getCurrentTimeMs() - offsetMs).catch(() => { });
    });
    setHandler("seekforward", (details) => {
      const offsetMs = (details?.seekOffset ?? 10) * 1000;
      this.seek(this.getCurrentTimeMs() + offsetMs).catch(() => { });
    });
    setHandler("seekto", (details) => {
      if (typeof details?.seekTime === "number") {
        this.seek(details.seekTime * 1000).catch(() => { });
      }
    });
  }

  _updateMediaSessionMetadata() {
    if (
      !this._enableMediaSession ||
      typeof navigator === "undefined" ||
      !navigator.mediaSession ||
      !this._song ||
      !this._version
    ) {
      return;
    }
    const cats = Array.isArray(this._song.categories) ? this._song.categories.join(" / ") : "";
    const artist = cats ? `${cats} · ${this._version.name}` : this._version.name;
    const baseHref = globalThis.location?.href ?? "https://chensc1129.github.io/java-music-api/";
    const artwork = this._artwork.map((item) => {
      let resolvedSrc = item.src;
      try {
        resolvedSrc = new URL(item.src, baseHref).href;
      } catch {
        // 保留原始路徑
      }
      return { ...item, src: resolvedSrc };
    });

    const metaInit = {
      title: this._song.title,
      artist,
      album: this._album,
      artwork,
    };
    try {
      navigator.mediaSession.metadata =
        typeof MediaMetadata === "function" ? new MediaMetadata(metaInit) : metaInit;
    } catch {
      // 忽略 MediaMetadata 建立失敗
    }
  }

  _setMediaSessionPlaybackState(state) {
    if (!this._enableMediaSession || typeof navigator === "undefined" || !navigator.mediaSession) {
      return;
    }
    try {
      navigator.mediaSession.playbackState = state;
    } catch {
      // 忽略
    }
  }

  _updateMediaSessionPosition(force = false) {
    if (!this._enableMediaSession || typeof navigator === "undefined" || !navigator.mediaSession) {
      return;
    }
    const now = Date.now();
    if (!force && now - this._lastPosSyncAt < 1000) {
      return;
    }
    this._lastPosSyncAt = now;

    const ms = navigator.mediaSession;
    if (typeof ms.setPositionState !== "function" || this._durationMs <= 0) {
      return;
    }
    const duration = this._durationMs / 1000;
    const position = clamp(this.getCurrentTimeMs() / 1000, 0, duration);
    try {
      ms.setPositionState({
        duration,
        playbackRate: this._bgAudioActive ? 1.0 : this._tempo,
        position,
      });
    } catch {
      // 忽略舊版瀏覽器不支援參數誤差
    }
  }

  _emitState() {
    this.dispatchEvent(new CustomEvent("statechange", { detail: this.getState() }));
  }
}