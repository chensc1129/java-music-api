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
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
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
    this._maxVoices = options.maxVoices ?? 64;
    this._fetchImpl = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);

    this._activeVoices = new Set();
    this._voicesByPitch = new Map();
    this._sampleBuffers = new Map(); // midi -> AudioBuffer
    this._preloadPromise = null;
    this._loadedCount = 0;
    this._initialized = false;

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

  _getDecodeContext() {
    if (this._ctx) return this._ctx;
    if (!this._decodeCtx) {
      const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
      if (OfflineCtx) {
        this._decodeCtx = new OfflineCtx(2, 44100, 44100);
      } else {
        return this._ensureContext();
      }
    }
    return this._decodeCtx;
  }

  _ensureContext() {
    if (!this._ctx) {
      const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error("此環境不支援 Web Audio API");
      }
      this._ctx = new AudioCtx();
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

    this._applyToneEq(ctx.currentTime);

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
    this._masterGain.connect(ctx.destination);

    // 離線合成備援波表（高音區僅保留純淨基音與極輕柔二次泛音，絕不刺耳）
    this._waves = {
      bass: createPianoWave(ctx, [1.0, 0.68, 0.44, 0.26, 0.16, 0.09, 0.05, 0.025]),
      mid: createPianoWave(ctx, [1.0, 0.42, 0.18, 0.07, 0.025]),
      highMid: createPianoWave(ctx, [1.0, 0.22, 0.05]),
      treble: createPianoWave(ctx, [1.0, 0.09]),
    };

    this._thumpBuffer = createWoodThumpBuffer(ctx);
  }

  _applyToneEq(time) {
    if (!this._eqPresence || !this._eqHighShelf) return;
    // tone = 0 (柔和毛氈) -> -6.5dB @ 3.15kHz, -8dB @ 5.6kHz
    // tone = 0.5 (標準平台鋼琴) -> -3.2dB @ 3.15kHz, -3.5dB @ 5.6kHz
    // tone = 1.0 (明亮清脆) -> -0.5dB @ 3.15kHz, +0.5dB @ 5.6kHz
    const presenceGain = -6.5 + this._tone * 6.0;
    const highShelfGain = -8.0 + this._tone * 8.5;
    this._eqPresence.gain.setTargetAtTime(presenceGain, time, 0.03);
    this._eqHighShelf.gain.setTargetAtTime(highShelfGain, time, 0.03);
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
            const audioBuf = await decodeCtx.decodeAudioData(arrayBuf.slice(0));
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
    const ctx = this._ensureContext();
    if (ctx.state === "suspended") {
      await ctx.resume();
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
      this.preloadSamples().catch(() => {});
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
      const oldest = this._activeVoices.values().next().value;
      if (oldest) oldest.releaseAt(startTime, 0.03);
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
      releaseAt: (time, tau = 0.03) => {
        if (released) return;
        released = true;
        try {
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
      releaseAt: (time, tau = 0.03) => {
        if (released) return;
        released = true;
        try {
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
 * 曲目時間軸播放器（搭配前瞻排程與視覺同步事件）
 */
export class MusicPlayer extends EventTarget {
  constructor(options = {}) {
    super();
    this.synth = options.synthesizer ?? new PianoSynthesizer(options);
    this._lookaheadSec = options.lookaheadSec ?? 0.16;
    this._scheduleIntervalMs = options.scheduleIntervalMs ?? 25;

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
  }

  load(song, versionIndexOrName = 0) {
    this.stop();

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

    this._songOffsetMs = 0;
    this._nextNoteIndex = 0;
    this._status = "ready";
    this._emitState();
    return this.getState();
  }

  async play() {
    if (!this._notes.length) return;
    if (this._status === "playing") return;

    const ctx = await this.synth.resume();
    if (this._songOffsetMs >= this._durationMs) {
      this._songOffsetMs = 0;
      this._nextNoteIndex = 0;
    }

    this._nextNoteIndex = this._findNoteIndexAt(this._songOffsetMs);
    this._audioStartCtxTime = ctx.currentTime + 0.03;
    this._status = "playing";
    this._emitState();

    this._clearTimer();
    this._schedulerTick();
    this._timer = setInterval(() => this._schedulerTick(), this._scheduleIntervalMs);
  }

  pause() {
    if (this._status !== "playing") return;
    this._songOffsetMs = this.getCurrentTimeMs();
    this._clearTimer();
    this.synth.stopAll();
    this._status = "paused";
    this._emitState();
  }

  stop() {
    this._clearTimer();
    this.synth.stopAll();
    this._songOffsetMs = 0;
    this._nextNoteIndex = 0;
    this._status = this._notes.length ? "ready" : "idle";
    this._emitState();
  }

  async seek(targetMs) {
    const clamped = clamp(targetMs, 0, this._durationMs);
    const wasPlaying = this._status === "playing";
    this._clearTimer();
    this.synth.stopAll();
    this._songOffsetMs = clamped;
    this._nextNoteIndex = this._findNoteIndexAt(clamped);

    if (wasPlaying) {
      const ctx = await this.synth.resume();
      this._audioStartCtxTime = ctx.currentTime + 0.02;
      this._schedulerTick();
      this._timer = setInterval(() => this._schedulerTick(), this._scheduleIntervalMs);
    }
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
    this._emitState();
  }

  setTranspose(semitones) {
    this._transpose = clamp(Math.round(semitones), -24, 24);
    this._emitState();
  }

  setVolume(volume) {
    this.synth.setVolume(volume);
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
    const now = ctx.currentTime;
    const horizonSongMs =
      this._songOffsetMs + Math.max(0, now + this._lookaheadSec - this._audioStartCtxTime) * 1000 * this._tempo;

    while (
      this._nextNoteIndex < this._notes.length &&
      this._notes[this._nextNoteIndex].startTimeMs <= horizonSongMs
    ) {
      const n = this._notes[this._nextNoteIndex];
      const deltaSongSec = Math.max(0, (n.startTimeMs - this._songOffsetMs) / 1000 / this._tempo);
      const when = this._audioStartCtxTime + deltaSongSec;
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

    if (this._nextNoteIndex >= this._notes.length && this.getCurrentTimeMs() >= this._durationMs) {
      this._clearTimer();
      this._status = "ready";
      this._songOffsetMs = this._durationMs;
      this._emitState();
      this.dispatchEvent(new CustomEvent("ended", { detail: this.getState() }));
    }
  }

  _clearTimer() {
    if (this._timer !== null) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _emitState() {
    this.dispatchEvent(new CustomEvent("statechange", { detail: this.getState() }));
  }
}
