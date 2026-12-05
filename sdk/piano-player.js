/**
 * Web Audio MIDI 風格鋼琴合成器與曲目播放器（瀏覽器 ESM，零外部依賴）
 *
 * 特色：
 * - 依音域分層之多諧波鋼琴波表（Bass / Mid / Treble）+ 微失諧雙弦合奏感
 * - 依力度動態變化的低通濾波包絡 + 擊弦瞬態雜訊（Hammer Transient）
 * - 依音高遞減的自然延音與阻尼器離鍵衰減（Note-Off Damper Release）
 * - 立體聲琴鍵聲像分佈 + 內建演算法音樂廳殘響（ConvolverNode）+ 動態壓縮器
 * - 150ms 前瞻音訊排程器（Lookahead Scheduler），消除 setTimeout 節拍抖動
 */

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * 依各音域諧波衰減曲線建立真實鋼琴 PeriodicWave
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
 * 產生立體聲音樂廳脈衝響應（Impulse Response）供 ConvolverNode 使用
 */
function createHallImpulseResponse(ctx, durationSec = 1.85, decay = 3.2) {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * durationSec);
  const impulse = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch += 1) {
    const data = impulse.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i += 1) {
      const t = i / length;
      // 早期反射 + 指數尾音，並用簡易一階低通模擬空氣高頻吸收
      const white = Math.random() * 2 - 1;
      lp = lp * 0.62 + white * 0.38;
      const env = Math.pow(1 - t, decay) * (i < sampleRate * 0.03 ? 0.65 : 1.0);
      data[i] = lp * env;
    }
  }
  return impulse;
}

/**
 * 產生短促白噪聲緩衝（模擬琴槌擊弦瞬態）
 */
function createHammerNoiseBuffer(ctx, durationSec = 0.035) {
  const length = Math.floor(ctx.sampleRate * durationSec);
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    const env = Math.pow(1 - i / length, 2.5);
    data[i] = (Math.random() * 2 - 1) * env;
  }
  return buf;
}

/**
 * Web Audio 平台鋼琴合成器
 */
export class PianoSynthesizer {
  constructor(options = {}) {
    this._ctx = options.audioContext ?? null;
    this._volume = clamp(options.volume ?? 0.85, 0, 1.5);
    this._reverbMix = clamp(options.reverbMix ?? 0.22, 0, 0.8);
    this._maxVoices = options.maxVoices ?? 48;
    this._activeVoices = new Set();
    this._initialized = false;
  }

  get audioContext() {
    return this._ensureContext();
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

    // 總線動態壓縮器（避免大型和弦爆音）
    this._compressor = ctx.createDynamicsCompressor();
    this._compressor.threshold.value = -14;
    this._compressor.knee.value = 18;
    this._compressor.ratio.value = 4.5;
    this._compressor.attack.value = 0.003;
    this._compressor.release.value = 0.16;

    this._masterGain = ctx.createGain();
    this._masterGain.gain.value = this._volume;

    this._dryGain = ctx.createGain();
    this._dryGain.gain.value = 1 - this._reverbMix * 0.35;

    this._wetGain = ctx.createGain();
    this._wetGain.gain.value = this._reverbMix;

    this._convolver = ctx.createConvolver();
    this._convolver.buffer = createHallImpulseResponse(ctx);

    // 匯流排：voice -> masterBus -> (dry + convolver wet) -> compressor -> masterGain -> destination
    this._voiceBus = ctx.createGain();
    this._voiceBus.gain.value = 1.0;

    this._voiceBus.connect(this._dryGain);
    this._voiceBus.connect(this._convolver);
    this._convolver.connect(this._wetGain);

    this._dryGain.connect(this._compressor);
    this._wetGain.connect(this._compressor);
    this._compressor.connect(this._masterGain);
    this._masterGain.connect(ctx.destination);

    // 三段音域鋼琴波表
    this._waves = {
      bass: createPianoWave(ctx, [1.0, 0.72, 0.5, 0.34, 0.22, 0.14, 0.09, 0.06, 0.035, 0.02]),
      mid: createPianoWave(ctx, [1.0, 0.56, 0.32, 0.17, 0.09, 0.045, 0.02]),
      treble: createPianoWave(ctx, [1.0, 0.35, 0.12, 0.04]),
    };

    this._hammerBuffer = createHammerNoiseBuffer(ctx);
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
      this._dryGain.gain.setTargetAtTime(1 - this._reverbMix * 0.35, this._ctx.currentTime, 0.03);
    }
  }

  /**
   * 排程單顆鋼琴音符
   */
  triggerNote({ pitch, velocity = 80, durationSec = 0.5, when = null }) {
    const ctx = this._ensureContext();
    const startTime = Math.max(ctx.currentTime, when ?? ctx.currentTime);
    const midi = clamp(Math.round(pitch), 21, 108);
    const freq = midiToFreq(midi);

    // 控制同時發聲數上限，超過時釋放最舊的聲部
    if (this._activeVoices.size >= this._maxVoices) {
      const oldest = this._activeVoices.values().next().value;
      if (oldest) oldest.releaseAt(startTime, 0.03);
    }

    const velNorm = clamp(velocity / 127, 0.02, 1);
    const peakGain = Math.pow(velNorm, 1.55) * 0.26;
    const tNorm = (midi - 21) / 87;
    const naturalDecaySec = 5.4 * Math.pow(0.15, tNorm);
    const holdSec = clamp(durationSec, 0.06, 8.0);
    const noteOffTime = startTime + holdSec;
    const releaseTau = midi < 48 ? 0.08 : 0.048;
    const stopTime = noteOffTime + releaseTau * 5.5;

    const wave =
      midi < 48 ? this._waves.bass : midi < 76 ? this._waves.mid : this._waves.treble;

    // 雙弦微失諧（Unison strings）增加平台鋼琴厚度
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.setPeriodicWave(wave);
    osc2.setPeriodicWave(wave);
    osc1.frequency.setValueAtTime(freq, startTime);
    osc2.frequency.setValueAtTime(freq, startTime);
    const detuneCents = midi < 45 ? 0.7 : 1.35;
    osc1.detune.setValueAtTime(-detuneCents, startTime);
    osc2.detune.setValueAtTime(detuneCents, startTime);

    // 依力度與音高動態衰減的高頻低通濾波器
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.setValueAtTime(0.65, startTime);
    const openCutoff = clamp(freq * (2.6 + velNorm * 9.5), 350, 16500);
    const warmCutoff = clamp(freq * (1.25 + velNorm * 1.9), 220, 7500);
    filter.frequency.setValueAtTime(openCutoff, startTime);
    filter.frequency.exponentialRampToValueAtTime(
      warmCutoff,
      startTime + clamp(0.14 + (1 - tNorm) * 0.28, 0.12, 0.45)
    );

    // 音量包絡：極快起音 -> 自然琴弦衰減 -> 離鍵阻尼衰減
    const ampGain = ctx.createGain();
    ampGain.gain.setValueAtTime(0.0001, startTime);
    ampGain.gain.linearRampToValueAtTime(peakGain, startTime + 0.004);
    ampGain.gain.setTargetAtTime(0.0001, startTime + 0.006, naturalDecaySec * 0.38);
    ampGain.gain.setTargetAtTime(0.0001, noteOffTime, releaseTau);

    // 琴槌擊弦瞬態雜訊
    const hammerSrc = ctx.createBufferSource();
    hammerSrc.buffer = this._hammerBuffer;
    const hammerFilter = ctx.createBiquadFilter();
    hammerFilter.type = "bandpass";
    hammerFilter.frequency.setValueAtTime(clamp(freq * 2.2 + 500, 500, 4800), startTime);
    hammerFilter.Q.setValueAtTime(1.4, startTime);
    const hammerGain = ctx.createGain();
    hammerGain.gain.setValueAtTime(Math.pow(velNorm, 1.8) * 0.055, startTime);

    // 立體聲琴鍵位置感（低音略偏左，高音略偏右）
    const panner =
      typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.setValueAtTime(clamp(((midi - 60) / 48) * 0.46, -0.5, 0.5), startTime);
    }

    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(ampGain);
    hammerSrc.connect(hammerFilter);
    hammerFilter.connect(hammerGain);

    if (panner) {
      ampGain.connect(panner);
      hammerGain.connect(panner);
      panner.connect(this._voiceBus);
    } else {
      ampGain.connect(this._voiceBus);
      hammerGain.connect(this._voiceBus);
    }

    osc1.start(startTime);
    osc2.start(startTime);
    hammerSrc.start(startTime);

    osc1.stop(stopTime);
    osc2.stop(stopTime);

    let released = false;
    const voice = {
      releaseAt: (time, tau = 0.025) => {
        if (released) return;
        released = true;
        try {
          ampGain.gain.cancelScheduledValues(time);
          ampGain.gain.setTargetAtTime(0.0001, time, tau);
          const cut = time + tau * 5;
          osc1.stop(cut);
          osc2.stop(cut);
        } catch {
          // 忽略已停止的 oscillator
        }
      },
    };

    this._activeVoices.add(voice);
    osc1.onended = () => {
      this._activeVoices.delete(voice);
      try {
        osc1.disconnect();
        osc2.disconnect();
        filter.disconnect();
        ampGain.disconnect();
        hammerSrc.disconnect();
        hammerFilter.disconnect();
        hammerGain.disconnect();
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
      v.releaseAt(now, 0.02);
    }
    this._activeVoices.clear();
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

    this._songOffsetMs = 0; // 目前曲目播放位置（原始曲目時間軸 ms）
    this._audioStartCtxTime = 0; // 對應 AudioContext 起點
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
