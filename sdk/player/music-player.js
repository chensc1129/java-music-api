/**
 * 曲目時間軸播放器（搭配背景前瞻排程、背景渲染切換與 Media Session 鎖屏控制）
 */

import { audioBufferToWavBlob, clamp } from "./dsp.js";
import { PianoSynthesizer } from "./synthesizer.js";

/**
 * 曲目時間軸播放器（搭配背景前瞻排程、系統媒體通道管理與 Media Session 鎖屏控制）
 */
export class MusicPlayer extends EventTarget {
  constructor(options = {}) {
    super();
    this.synth = options.synthesizer ?? new PianoSynthesizer(options);
    this._ownsSynth = !options.synthesizer;
    this._destroyed = false;
    this._pendingRevokeTimers = new Set();
    this._bgAudioListeners = null;
    this._lookaheadSec = options.lookaheadSec ?? 0.16;
    this._backgroundLookaheadSec = options.backgroundLookaheadSec ?? 4.0;
    this._maxLateSec = options.maxLateSec ?? 0.15;
    this._scheduleIntervalMs = options.scheduleIntervalMs ?? 25;
    this._backgroundScheduleIntervalMs = options.backgroundScheduleIntervalMs ?? Math.max(this._scheduleIntervalMs, 250);
    this._backgroundRenderMode = options.backgroundRenderMode === true;
    this._bgSampleRate = options.backgroundRenderSampleRate ?? 22050;
    this._bgRenderStatus = "idle"; // "idle" | "rendering" | "ready" | "error"
    this._bgRenderProgress = 0;
    this._bgRenderError = null;
    this._bgRenderKey = null;
    this._bgRenderUrl = null;
    this._bgRenderPromise = null;
    this._bgRenderPromiseKey = null;
    this._bgRenderToken = 0;
    this._bgRenderCache = new Map(); // renderKey -> blobUrl (LRU)
    this._bgRenderCacheMax = clamp(Math.round(options.backgroundRenderCacheSize ?? 3), 1, 8);
    this._bgPrerenderToken = 0;
    this._bgPrerenderKey = null;
    this._bgPrerenderPromise = null;
    this._bgParamRerenderTimer = null;
    this._bgAudioEl = null;
    this._bgAudioActive = false;
    this._bgAudioMode = "idle"; // "idle" | "keepalive" | "track"
    this._bgSwappingSrc = false;
    this._lastMetaSyncAt = 0;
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
      this._synthInterruptedHandler = () => {
        if (this._status === "playing" && !this._bgAudioActive) {
          this.pause();
        }
      };
      this._synthHeartbeatHandler = () => {
        if (this._status === "playing" && !this._bgAudioActive) {
          this._schedulerTick();
        }
      };
      this.synth.addEventListener("channelinterrupted", this._synthInterruptedHandler);
      this.synth.addEventListener("channelheartbeat", this._synthHeartbeatHandler);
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
          if (p && typeof p.catch === "function") p.catch(() => {});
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
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } catch {
      // 忽略預解鎖錯誤
    }
    if (this._backgroundRenderMode && typeof document !== "undefined") {
      // 背景播放模式統一由單一 _bgAudioEl 維持通道，避免雙 <audio> 互搶導致鎖屏通知閃退重現
      if (this._bgAudioMode === "track" && this._status === "playing") {
        return true;
      }
      return this._enterBgKeepalive();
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
    this._bgAudioMode = "idle";
    this._bgAudioActive = false;
    this._bgSwappingSrc = false;
    if (this._bgAudioEl) {
      try {
        this._bgAudioEl.pause();
      } catch {
        // 忽略暫停背景音訊例外
      }
    }
    this.synth.releaseMediaChannel?.({ resetSession: true });
    this._setMediaSessionPlaybackState("none");
  }

  get backgroundRenderMode() {
    return this._backgroundRenderMode;
  }

  get backgroundRenderStatus() {
    return this._bgRenderStatus;
  }

  get backgroundRenderProgress() {
    return this._bgRenderProgress;
  }

  get backgroundAudioActive() {
    return this._bgAudioActive;
  }

  get backgroundKeepaliveActive() {
    return this._bgAudioMode === "keepalive";
  }

  _emitRenderState() {
    this.dispatchEvent(
      new CustomEvent("renderstatechange", {
        detail: {
          mode: this._backgroundRenderMode,
          status: this._bgRenderStatus,
          progress: this._bgRenderProgress,
          active: this._bgAudioActive,
          error: this._bgRenderError,
        },
      })
    );
  }

  _computeRenderKey(song = this._song, version = this._version, transpose = this._transpose) {
    if (!song || !version) return null;
    const eng = this.synth?._engineMode ?? "sample";
    const loaded = eng === "sample" ? (this.synth?.sampleProgress?.loaded ?? 0) : 0;
    const rev = Math.round((this.synth?._reverbMix ?? 0.22) * 100);
    const tone = Math.round((this.synth?._tone ?? 0.48) * 100);
    const sus = Math.round((this.synth?._sustain ?? 0.45) * 100);
    return `${song.id}:${version.name}:${transpose}:${eng}:${loaded}:${rev}:${tone}:${sus}`;
  }

  _currentRenderKey() {
    return this._computeRenderKey(this._song, this._version, this._transpose);
  }

  _getCachedBgRenderUrl(key) {
    if (!key || !this._bgRenderCache.has(key)) return null;
    const url = this._bgRenderCache.get(key);
    // 刷新 LRU 順序（最近使用移至尾端）
    this._bgRenderCache.delete(key);
    this._bgRenderCache.set(key, url);
    return url;
  }

  _cacheBgRenderUrl(key, url) {
    if (!key || !url) return;
    if (this._bgRenderCache.has(key)) {
      const old = this._bgRenderCache.get(key);
      if (old !== url) {
        this._bgRenderCache.delete(key);
        this._scheduleRevokeUrl(old);
      } else {
        this._bgRenderCache.delete(key);
      }
    }
    this._bgRenderCache.set(key, url);
    const activeSrc = this._bgAudioEl?.getAttribute?.("src") ?? null;
    while (this._bgRenderCache.size > this._bgRenderCacheMax) {
      let evictedKey = null;
      for (const k of this._bgRenderCache.keys()) {
        if (this._bgRenderCache.get(k) !== activeSrc && this._bgRenderCache.get(k) !== this._bgRenderUrl) {
          evictedKey = k;
          break;
        }
      }
      if (!evictedKey) break;
      const evictedUrl = this._bgRenderCache.get(evictedKey);
      this._bgRenderCache.delete(evictedKey);
      this._scheduleRevokeUrl(evictedUrl);
    }
  }

  _scheduleRevokeUrl(url, delayMs = 1000) {
    if (!url || typeof URL?.revokeObjectURL !== "function") return;
    const doRevoke = () => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // 忽略已釋放或環境不支援的 Blob URL 例外
      }
    };
    if (delayMs > 0) {
      const timer = setTimeout(() => {
        this._pendingRevokeTimers.delete(timer);
        doRevoke();
      }, delayMs);
      this._pendingRevokeTimers.add(timer);
    } else {
      doRevoke();
    }
  }

  _clearBgRenderCache() {
    for (const url of this._bgRenderCache.values()) {
      this._scheduleRevokeUrl(url, 0);
    }
    this._bgRenderCache.clear();
  }

  _cancelBgParamRerender() {
    if (this._bgParamRerenderTimer !== null) {
      clearTimeout(this._bgParamRerenderTimer);
      this._bgParamRerenderTimer = null;
    }
  }

  _scheduleBgParamRerender() {
    if (!this._backgroundRenderMode || !this._bgAudioActive || this._status !== "playing") {
      return;
    }
    this._cancelBgParamRerender();
    this._bgParamRerenderTimer = setTimeout(async () => {
      this._bgParamRerenderTimer = null;
      if (!this._backgroundRenderMode || !this._bgAudioActive || this._status !== "playing") {
        return;
      }
      const nextKey = this._currentRenderKey();
      if (!nextKey || nextKey === this._bgRenderKey) return;
      try {
        const cached = this._getCachedBgRenderUrl(nextKey);
        const url = cached ?? (await this._renderBackgroundWavFor({
          notes: this._notes,
          durationMs: this._durationMs,
          transpose: this._transpose,
          key: nextKey,
          silent: true,
        }));
        if (url && this._backgroundRenderMode && this._currentRenderKey() === nextKey && this._status === "playing") {
          const switchMs = this.getCurrentTimeMs();
          this._bgRenderUrl = url;
          this._bgRenderKey = nextKey;
          this._bgRenderStatus = "ready";
          this._bgRenderProgress = 1;
          await this._startBgAudioAt(switchMs);
        }
      } catch {
        // 參數重渲染失敗時維持當前音訊不中斷
      }
    }, 220);
  }

  _normalizeSongVersion(song, versionIndexOrName = 0) {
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
    const notes = version.notes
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
    const durationMs =
      version.durationMs ??
      notes.reduce((m, n) => Math.max(m, n.startTimeMs + n.durationMs), 0);
    return { version, notes, durationMs };
  }

  async _renderBackgroundWavFor({ notes, durationMs, transpose, key, silent = false }) {
    const canRenderWav = typeof this.synth.renderNotesToWavBlob === "function";
    const canRenderBuf = typeof this.synth.renderNotesToBuffer === "function";
    if (!canRenderWav && !canRenderBuf) {
      throw new Error("目前的音源引擎不支援離線渲染");
    }
    let wavBlob = null;
    if (canRenderWav) {
      wavBlob = await this.synth.renderNotesToWavBlob({
        notes,
        durationMs,
        tempo: 1.0,
        transpose,
        sampleRate: this._bgSampleRate,
        normalizeVolume: true,
        onProgress: null,
        shouldCancel: () => !this._backgroundRenderMode || (silent && this._currentRenderKey() !== key),
      });
    } else {
      const buffer = await this.synth.renderNotesToBuffer({
        notes,
        durationMs,
        tempo: 1.0,
        transpose,
        sampleRate: this._bgSampleRate,
      });
      if (buffer) {
        wavBlob = audioBufferToWavBlob(buffer);
      }
    }
    if (!wavBlob || !this._backgroundRenderMode) return null;
    const url = URL.createObjectURL(wavBlob);
    this._cacheBgRenderUrl(key, url);
    return url;
  }

  /**
   * 預先在背景編譯指定曲目（例如下一首）寫入 LRU 快取，不影響當前播放與鎖屏通知
   */
  async prerenderSong(song, versionIndexOrName = 0) {
    if (!this._backgroundRenderMode || !song) return null;
    const canRenderWav = typeof this.synth.renderNotesToWavBlob === "function";
    const canRenderBuf = typeof this.synth.renderNotesToBuffer === "function";
    if (!canRenderWav && !canRenderBuf) return null;

    let normalized;
    try {
      normalized = this._normalizeSongVersion(song, versionIndexOrName);
    } catch {
      return null;
    }
    if (!normalized.notes.length) return null;

    const key = this._computeRenderKey(song, normalized.version, this._transpose);
    if (!key) return null;
    const cached = this._getCachedBgRenderUrl(key);
    if (cached) return cached;
    if (this._bgPrerenderPromise && this._bgPrerenderKey === key) {
      return this._bgPrerenderPromise;
    }

    const token = ++this._bgPrerenderToken;
    this._bgPrerenderKey = key;
    const p = (async () => {
      try {
        let wavBlob = null;
        const shouldCancel = () =>
          token !== this._bgPrerenderToken || !this._backgroundRenderMode;
        if (canRenderWav) {
          wavBlob = await this.synth.renderNotesToWavBlob({
            notes: normalized.notes,
            durationMs: normalized.durationMs,
            tempo: 1.0,
            transpose: this._transpose,
            sampleRate: this._bgSampleRate,
            normalizeVolume: true,
            shouldCancel,
          });
        } else {
          const buffer = await this.synth.renderNotesToBuffer({
            notes: normalized.notes,
            durationMs: normalized.durationMs,
            tempo: 1.0,
            transpose: this._transpose,
            sampleRate: this._bgSampleRate,
          });
          if (buffer && !shouldCancel()) {
            wavBlob = audioBufferToWavBlob(buffer);
          }
        }
        if (!wavBlob || shouldCancel()) return null;
        const url = URL.createObjectURL(wavBlob);
        if (shouldCancel()) {
          this._scheduleRevokeUrl(url, 0);
          return null;
        }
        this._cacheBgRenderUrl(key, url);
        return url;
      } catch {
        return null;
      } finally {
        if (this._bgPrerenderPromise === p) {
          this._bgPrerenderPromise = null;
          this._bgPrerenderKey = null;
        }
      }
    })();

    this._bgPrerenderPromise = p;
    return p;
  }

  _getBgKeepaliveUrl() {
    if (typeof this.synth?._getCompanionAudioUrl === "function") {
      return this.synth._getCompanionAudioUrl();
    }
    if (typeof this.synth?._mediaChannelAudioUrl === "string" && this.synth._mediaChannelAudioUrl) {
      return this.synth._mediaChannelAudioUrl;
    }
    return null;
  }

  _enterBgKeepalive() {
    if (typeof document === "undefined") return false;
    const keepaliveUrl = this._getBgKeepaliveUrl();
    if (!keepaliveUrl) {
      return this.synth.acquireMediaChannel?.() ?? false;
    }
    const audioEl = this._ensureBgAudioEl();
    if (!audioEl) {
      return this.synth.acquireMediaChannel?.() ?? false;
    }
    const currentAttrSrc = audioEl.getAttribute("src");
    const needSwap = currentAttrSrc !== keepaliveUrl;
    this._bgAudioMode = "keepalive";
    this._bgAudioActive = false;
    audioEl.loop = true;
    audioEl.muted = false;
    audioEl.volume = 1;

    if (needSwap) {
      // 直接替換 src（不呼叫 removeAttribute("src") / load()），防止鎖屏媒體卡片被銷毀重繪
      this._bgSwappingSrc = true;
      audioEl.setAttribute("src", keepaliveUrl);
    }

    if (needSwap || audioEl.paused) {
      try {
        const p = audioEl.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            this._bgSwappingSrc = false;
          }).catch(() => {
            this._bgSwappingSrc = false;
          });
        } else {
          this._bgSwappingSrc = false;
        }
      } catch {
        this._bgSwappingSrc = false;
      }
    }
    this._setMediaSessionPlaybackState("playing");
    this._emitRenderState();
    return true;
  }

  _revokeBgRenderUrl({ keepAlive = false, clearCache = false } = {}) {
    this._bgRenderToken += 1;
    this._cancelBgParamRerender();
    const oldUrl = this._bgRenderUrl;
    const shouldKeep =
      keepAlive && this._backgroundRenderMode && typeof document !== "undefined";

    if (shouldKeep) {
      this._enterBgKeepalive();
    } else if (this._bgAudioEl) {
      this._bgAudioMode = "idle";
      this._bgAudioActive = false;
      this._bgSwappingSrc = false;
      try {
        this._bgAudioEl.pause();
      } catch {
        // 忽略清理例外
      }
    } else {
      this._bgAudioMode = "idle";
      this._bgAudioActive = false;
    }

    this._bgRenderUrl = null;
    this._bgRenderKey = null;
    this._bgRenderPromise = null;
    this._bgRenderPromiseKey = null;
    this._bgRenderStatus = "idle";
    this._bgRenderProgress = 0;
    this._bgRenderError = null;

    if (clearCache) {
      this._bgPrerenderToken += 1;
      this._clearBgRenderCache();
      if (oldUrl && !this._bgRenderCache.size) {
        this._scheduleRevokeUrl(oldUrl, 0);
      }
    }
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

    const onPlaying = () => {
      this._bgSwappingSrc = false;
    };
    const onTimeUpdate = () => {
      if (this._bgAudioMode === "track" && this._bgAudioActive && this._status === "playing") {
        this._updateMediaSessionPosition(false);
      }
    };
    const onEnded = () => {
      if (this._bgAudioMode !== "track" || !this._bgAudioActive) return;
      // 同一個 <audio> 直接切回 keepalive.mp3 持續循環，避免鎖屏媒體通知消失後重現
      this._enterBgKeepalive();
      this._status = "ready";
      this._songOffsetMs = this._durationMs;
      this._emitState();
      this._emitRenderState();
      this.dispatchEvent(new CustomEvent("ended", { detail: this.getState() }));
    };
    const onPause = () => {
      // 切換 src 時瀏覽器內部會觸發短暫 pause，忽略之以免誤判為使用者暫停
      if (this._bgSwappingSrc) return;
      if (this._bgAudioMode === "track" && this._bgAudioActive && this._status === "playing" && !audioEl.ended) {
        this._songOffsetMs = clamp(audioEl.currentTime * 1000, 0, this._durationMs);
        this._status = "paused";
        this._setMediaSessionPlaybackState("paused");
        this._updateMediaSessionPosition(true);
        this._emitState();
      }
    };
    audioEl.addEventListener("playing", onPlaying);
    audioEl.addEventListener("timeupdate", onTimeUpdate);
    audioEl.addEventListener("ended", onEnded);
    audioEl.addEventListener("pause", onPause);
    this._bgAudioListeners = { playing: onPlaying, timeupdate: onTimeUpdate, ended: onEnded, pause: onPause };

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
      this._bgRenderProgress = 1;
      this._emitRenderState();
      return this._bgRenderUrl;
    }
    const cachedUrl = this._getCachedBgRenderUrl(key);
    if (cachedUrl) {
      this._bgRenderUrl = cachedUrl;
      this._bgRenderKey = key;
      this._bgRenderStatus = "ready";
      this._bgRenderProgress = 1;
      this._emitRenderState();
      return cachedUrl;
    }
    if (this._bgRenderPromise && this._bgRenderPromiseKey === key) {
      return this._bgRenderPromise;
    }
    // 若該曲目正在背景預渲染，直接沿用其 Promise，避免重複運算
    if (this._bgPrerenderPromise && this._bgPrerenderKey === key) {
      const preToken = ++this._bgRenderToken;
      this._bgRenderStatus = "rendering";
      this._bgRenderProgress = 0.5;
      this._bgRenderError = null;
      this._bgRenderPromiseKey = key;
      this._setMediaSessionPlaybackState("playing");
      this._updateMediaSessionMetadata(true);
      this._emitRenderState();
      try {
        const preUrl = await this._bgPrerenderPromise;
        if (preUrl && preToken === this._bgRenderToken && this._currentRenderKey() === key) {
          this._bgRenderUrl = preUrl;
          this._bgRenderKey = key;
          this._bgRenderStatus = "ready";
          this._bgRenderProgress = 1;
          this._updateMediaSessionMetadata(true);
          this._emitRenderState();
          return preUrl;
        }
      } catch {
        // 預渲染失敗則改走下方正常渲染流程
      }
    }
    const canRenderWav = typeof this.synth.renderNotesToWavBlob === "function";
    const canRenderBuf = typeof this.synth.renderNotesToBuffer === "function";
    if (!canRenderWav && !canRenderBuf) {
      throw new Error("目前的音源引擎不支援離線渲染");
    }

    const token = ++this._bgRenderToken;
    // 編譯／離線渲染期間由單一 _bgAudioEl 持續播放 keepalive，並於鎖定畫面維持卡片與「等待中」狀態
    if (typeof document !== "undefined") {
      this.synth.unlockAudio?.();
      if (this._status !== "playing" || this._bgAudioMode !== "idle") {
        this._enterBgKeepalive();
      }
    }
    this._bgRenderStatus = "rendering";
    this._bgRenderProgress = 0;
    this._bgRenderError = null;
    this._bgRenderPromiseKey = key;
    this._setMediaSessionPlaybackState("playing");
    this._updateMediaSessionMetadata(true);
    this._emitRenderState();

    const notesSnapshot = this._notes;
    const durationSnapshot = this._durationMs;
    const tempoSnapshot = this._tempo;
    const transposeSnapshot = this._transpose;

    const shouldCancel = () =>
      token !== this._bgRenderToken ||
      !this._backgroundRenderMode ||
      this._currentRenderKey() !== key;

    const onProgress = (progress) => {
      if (shouldCancel()) return;
      this._bgRenderProgress = progress;
      this._updateMediaSessionMetadata(false);
      this._emitRenderState();
    };

    const renderPromise = (async () => {
      try {
        let wavBlob = null;
        if (canRenderWav) {
          wavBlob = await this.synth.renderNotesToWavBlob({
            notes: notesSnapshot,
            durationMs: durationSnapshot,
            tempo: 1.0,
            transpose: transposeSnapshot,
            sampleRate: this._bgSampleRate,
            normalizeVolume: true,
            onProgress,
            shouldCancel,
          });
        } else {
          const buffer = await this.synth.renderNotesToBuffer({
            notes: notesSnapshot,
            durationMs: durationSnapshot,
            tempo: 1.0,
            transpose: transposeSnapshot,
            sampleRate: this._bgSampleRate,
            onProgress,
            shouldCancel,
          });
          if (buffer && !shouldCancel()) {
            wavBlob = audioBufferToWavBlob(buffer);
          }
        }

        if (!wavBlob || shouldCancel()) {
          return null;
        }

        const url = URL.createObjectURL(wavBlob);

        // 若渲染途中已切歌或關閉背景模式，釋放剛生成的 Blob URL
        if (shouldCancel()) {
          this._scheduleRevokeUrl(url, 0);
          return null;
        }

        this._cacheBgRenderUrl(key, url);
        this._bgRenderUrl = url;
        this._bgRenderKey = key;
        this._bgRenderStatus = "ready";
        this._bgRenderProgress = 1;
        this._updateMediaSessionMetadata(true);
        this._emitRenderState();
        return url;
      } catch (err) {
        if (token === this._bgRenderToken) {
          this._bgRenderStatus = "error";
          this._bgRenderProgress = 0;
          this._bgRenderError = err?.message ?? String(err);
          this._updateMediaSessionMetadata(true);
          this._emitRenderState();
        }
        throw err;
      } finally {
        if (this._bgRenderPromise === renderPromise) {
          this._bgRenderPromise = null;
          this._bgRenderPromiseKey = null;
        }
      }
    })();

    this._bgRenderPromise = renderPromise;
    return renderPromise;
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
      this._revokeBgRenderUrl({ clearCache: true });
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
          this._songOffsetMs = switchMs;
          await this._startBgAudioAt(switchMs);
          this._clearTimer();
          this.synth.stopAll();
          this.synth.releaseMediaChannel?.({ resetSession: false });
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
      this._bgSwappingSrc = true;
      audioEl.setAttribute("src", this._bgRenderUrl);
    }
    audioEl.loop = false;
    audioEl.muted = false;
    const targetSec = clamp(startMs / 1000, 0, Math.max(0, this._durationMs / 1000));
    audioEl.volume = clamp(this.synth._volume ?? 0.85, 0, 1);
    audioEl.playbackRate = this._tempo;
    if ("preservesPitch" in audioEl) audioEl.preservesPitch = true;
    if ("webkitPreservesPitch" in audioEl) audioEl.webkitPreservesPitch = true;
    this._bgAudioMode = "track";
    this._bgAudioActive = true;
    if (targetSec > 0) {
      try {
        audioEl.currentTime = targetSec;
      } catch {
        // 某些瀏覽器需在 metadata 載入後才能設定 currentTime
      }
    }
    const playPromise = audioEl.play();
    if (playPromise && typeof playPromise.then === "function") {
      try {
        await playPromise;
        this._bgSwappingSrc = false;
      } catch (err) {
        this._bgSwappingSrc = false;
        this._bgAudioMode = "idle";
        this._bgAudioActive = false;
        this._emitRenderState();
        throw err;
      }
    } else {
      this._bgSwappingSrc = false;
    }
    if (Math.abs(audioEl.currentTime - targetSec) > 0.35 && targetSec > 0) {
      try {
        audioEl.currentTime = targetSec;
      } catch {
        // 部分瀏覽器在 metadata 尚未就緒前拒絕設定 currentTime
      }
    }
    this._status = "playing";
    this._setMediaSessionPlaybackState("playing");
    this._updateMediaSessionMetadata(true);
    this._updateMediaSessionPosition(true);
    this._emitState();
    this._emitRenderState();
  }

  load(song, versionIndexOrName = 0, { keepMediaChannel = false } = {}) {
    const { version, notes, durationMs } = this._normalizeSongVersion(song, versionIndexOrName);
    const nextKey = this._computeRenderKey(song, version, this._transpose);
    const cachedUrl =
      this._backgroundRenderMode && nextKey ? this._getCachedBgRenderUrl(nextKey) : null;
    const keepBg =
      keepMediaChannel && this._backgroundRenderMode && typeof document !== "undefined";
    // 若目標曲目已命中 LRU 快取，無需先切回 keepalive.mp3，可直接零空窗開播
    if (keepBg && !cachedUrl) {
      this._enterBgKeepalive();
    }
    this.stop({ keepMediaChannel });

    this._song = song;
    this._version = version;
    this._notes = notes;
    this._durationMs = durationMs;

    this._revokeBgRenderUrl({ keepAlive: keepBg && !cachedUrl });
    if (cachedUrl) {
      this._bgRenderUrl = cachedUrl;
      this._bgRenderKey = nextKey;
      this._bgRenderStatus = "ready";
      this._bgRenderProgress = 1;
      this._emitRenderState();
    }
    this._songOffsetMs = 0;
    this._nextNoteIndex = 0;
    this._status = "ready";
    this._updateMediaSessionMetadata(true);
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
      const playKey = this._currentRenderKey();
      const playToken = this._bgRenderToken;
      const alreadyRendered = Boolean(
        (this._bgRenderUrl && this._bgRenderKey === playKey) ||
        this._bgRenderCache.has(playKey)
      );
      this.synth.unlockAudio?.();
      if (!alreadyRendered) {
        this._enterBgKeepalive();
      }
      try {
        const renderedUrl = await this._ensureBackgroundAudioRendered();
        // 若渲染途中已切歌或關閉背景模式，直接放棄本次過期播放請求
        if (this._currentRenderKey() !== playKey) return;
        if (!renderedUrl && this._bgRenderToken !== playToken && !this._bgRenderUrl) return;
        if (this._backgroundRenderMode && this._bgRenderUrl) {
          this._clearTimer();
          this.synth.stopAll();
          await this._startBgAudioAt(this._songOffsetMs);
          this.synth.releaseMediaChannel?.({ resetSession: false });
          return;
        }
      } catch {
        if (this._currentRenderKey() !== playKey) return;
        // 離線渲染失敗，停止背景 keepalive 並退回標準 Web Audio 播放
        this._bgAudioMode = "idle";
        this._bgAudioActive = false;
        this._bgSwappingSrc = false;
        if (this._bgAudioEl) {
          try { this._bgAudioEl.pause(); } catch { /* 退回 Web Audio 前忽略暫停 keepalive 例外 */ }
        }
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
    if (this._bgAudioMode === "keepalive" && this._bgRenderStatus === "rendering") {
      // 使用者在編譯等待期間按暫停：取消編譯並停止 keepalive
      this._bgRenderToken += 1;
      this._bgRenderStatus = "idle";
      this._bgRenderProgress = 0;
      this._bgAudioMode = "idle";
      if (this._bgAudioEl) {
        try {
          this._bgAudioEl.pause();
        } catch {
          // 忽略暫停背景音訊例外
        }
      }
      this._setMediaSessionPlaybackState("paused");
      this._updateMediaSessionMetadata(true);
      this._emitRenderState();
      this._emitState();
      return;
    }
    if (this._status !== "playing") return;
    this._songOffsetMs = this.getCurrentTimeMs();
    if (this._bgAudioActive && this._bgAudioEl) {
      try {
        this._bgAudioEl.pause();
      } catch {
        // 忽略暫停背景音訊例外
      }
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
    const keepBgKeepalive = keepMediaChannel && this._bgAudioMode === "keepalive";
    if (this._bgAudioEl && !keepBgKeepalive) {
      this._bgAudioMode = "idle";
      this._bgSwappingSrc = false;
      try {
        this._bgAudioEl.pause();
        this._bgAudioEl.currentTime = 0;
      } catch {
        // 忽略重設背景音訊進度例外
      }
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
      } catch {
        // 媒體尚未載入完成時忽略 seek 例外
      }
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
    if (this._status === "playing" && !this._bgAudioActive) {
      this._songOffsetMs = this.getCurrentTimeMs();
      this._audioStartCtxTime = this.synth.audioContext.currentTime;
    }
    this._tempo = nextTempo;
    if (this._bgAudioEl) {
      try {
        this._bgAudioEl.playbackRate = nextTempo;
        if ("preservesPitch" in this._bgAudioEl) this._bgAudioEl.preservesPitch = true;
        if ("webkitPreservesPitch" in this._bgAudioEl) this._bgAudioEl.webkitPreservesPitch = true;
      } catch {
        // 忽略瀏覽器不支援 playbackRate / preservesPitch 例外
      }
    }
    this._updateMediaSessionPosition(true);
    this._emitState();
  }

  setTranspose(semitones) {
    const next = clamp(Math.round(semitones), -24, 24);
    if (next === this._transpose) return;
    this._transpose = next;
    this._scheduleBgParamRerender();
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
    this._scheduleBgParamRerender();
  }

  setTone(tone) {
    this.synth.setTone?.(tone);
    this._scheduleBgParamRerender();
  }

  setSustain(sustain) {
    this.synth.setSustain?.(sustain);
    this._scheduleBgParamRerender();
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
      if (p && typeof p.catch === "function") p.catch(() => {});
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
      this.play().catch(() => {});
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
      this.seek(this.getCurrentTimeMs() - offsetMs).catch(() => {});
    });
    setHandler("seekforward", (details) => {
      const offsetMs = (details?.seekOffset ?? 10) * 1000;
      this.seek(this.getCurrentTimeMs() + offsetMs).catch(() => {});
    });
    setHandler("seekto", (details) => {
      if (typeof details?.seekTime === "number") {
        this.seek(details.seekTime * 1000).catch(() => {});
      }
    });
  }

  _updateMediaSessionMetadata(force = false) {
    if (
      !this._enableMediaSession ||
      typeof navigator === "undefined" ||
      !navigator.mediaSession ||
      !this._song ||
      !this._version
    ) {
      return;
    }
    const isRendering = this._bgRenderStatus === "rendering";
    if (isRendering && !force) {
      const now = Date.now();
      if (now - this._lastMetaSyncAt < 600) {
        return;
      }
      this._lastMetaSyncAt = now;
    } else {
      this._lastMetaSyncAt = Date.now();
    }
    const cats = Array.isArray(this._song.categories) ? this._song.categories.join(" / ") : "";
    const baseArtist = cats ? `${cats} · ${this._version.name}` : this._version.name;
    let artist = baseArtist;
    if (isRendering) {
      const pct = Math.round((this._bgRenderProgress ?? 0) * 100);
      artist = pct > 0 ? `⏳ 等待中 ${pct}% · ${baseArtist}` : `⏳ 等待中 · ${baseArtist}`;
    }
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
        playbackRate: this._tempo,
        position,
      });
    } catch {
      // 忽略舊版瀏覽器不支援參數誤差
    }
  }

  _emitState() {
    this.dispatchEvent(new CustomEvent("statechange", { detail: this.getState() }));
  }

  /**
   * 停止播放並釋放排程器、背景音訊 DOM/Blob、事件監聽器與自有合成器（可重複呼叫）
   */
  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    this._bgRenderToken += 1;
    this._bgPrerenderToken += 1;
    this._cancelBgParamRerender();
    this._clearTimer();
    this.stop();

    for (const timer of this._pendingRevokeTimers) {
      clearTimeout(timer);
    }
    this._pendingRevokeTimers.clear();
    this._revokeBgRenderUrl({ clearCache: true });

    if (this._bgAudioEl) {
      if (this._bgAudioListeners && typeof this._bgAudioEl.removeEventListener === "function") {
        for (const [type, fn] of Object.entries(this._bgAudioListeners)) {
          this._bgAudioEl.removeEventListener(type, fn);
        }
      }
      this._bgAudioListeners = null;
      try {
        this._bgAudioEl.pause?.();
        this._bgAudioEl.removeAttribute?.("src");
        this._bgAudioEl.load?.();
      } catch {
        // 忽略清理背景 <audio> 例外
      }
      this._bgAudioEl.remove?.();
      this._bgAudioEl = null;
    }

    if (typeof this.synth?.removeEventListener === "function") {
      if (this._synthInterruptedHandler) {
        this.synth.removeEventListener("channelinterrupted", this._synthInterruptedHandler);
      }
      if (this._synthHeartbeatHandler) {
        this.synth.removeEventListener("channelheartbeat", this._synthHeartbeatHandler);
      }
    }
    this._synthInterruptedHandler = null;
    this._synthHeartbeatHandler = null;

    if (
      this._onVisibilityChange &&
      typeof document !== "undefined" &&
      typeof document.removeEventListener === "function"
    ) {
      document.removeEventListener("visibilitychange", this._onVisibilityChange);
      this._onVisibilityChange = null;
    }

    if (this._ownsSynth && typeof this.synth?.destroy === "function") {
      this.synth.destroy();
    }
  }
}