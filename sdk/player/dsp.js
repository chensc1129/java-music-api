/**
 * 純音訊 DSP、波表合成、Biquad 濾波、取樣重採樣與 WAV 編碼工具
 */

import { IS_LITTLE_ENDIAN, PIANO_HARMONICS, WAVETABLE_SIZE } from "./constants.js";

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * 依各音域諧波衰減曲線建立溫潤鋼琴 PeriodicWave（離線／載入期間合成備援用）
 */
export function createPianoWave(ctx, harmonicWeights) {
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
export function createHallImpulseResponse(ctx, durationSec = 2.1, decay = 3.4) {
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
export function createWoodThumpBuffer(ctx, durationSec = 0.028) {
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
export function registerGainCompensation(midi) {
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

export function isIOSDevice() {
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
export function createNearSilentWavBlobUrl(durationSec = 12, sampleRate = 44100) {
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

let _cachedPianoWavetables = null;

export function buildPianoWavetable(harmonicWeights) {
  const table = new Float32Array(WAVETABLE_SIZE);
  let maxAbs = 0;
  for (let i = 0; i < WAVETABLE_SIZE; i += 1) {
    const theta = (2 * Math.PI * i) / WAVETABLE_SIZE;
    let sum = 0;
    for (let h = 0; h < harmonicWeights.length; h += 1) {
      sum += harmonicWeights[h] * Math.sin(theta * (h + 1));
    }
    table[i] = sum;
    const a = Math.abs(sum);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 0) {
    const inv = 1 / maxAbs;
    for (let i = 0; i < WAVETABLE_SIZE; i += 1) {
      table[i] *= inv;
    }
  }
  return table;
}

export function getPianoWavetables() {
  if (!_cachedPianoWavetables) {
    _cachedPianoWavetables = {
      bass: buildPianoWavetable(PIANO_HARMONICS.bass),
      mid: buildPianoWavetable(PIANO_HARMONICS.mid),
      highMid: buildPianoWavetable(PIANO_HARMONICS.highMid),
      treble: buildPianoWavetable(PIANO_HARMONICS.treble),
    };
  }
  return _cachedPianoWavetables;
}

export function createBiquadCoeffs(type, freq, sampleRate, Q = 1.0, gainDb = 0) {
  if (freq <= 0 || freq >= sampleRate * 0.45) {
    return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  }
  const w0 = (2 * Math.PI * freq) / sampleRate;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (type === "lowshelf") {
    const alpha = sinw0 * Math.SQRT1_2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 - (A - 1) * cosw0 + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosw0);
    b2 = A * (A + 1 - (A - 1) * cosw0 - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cosw0 + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosw0);
    a2 = A + 1 + (A - 1) * cosw0 - twoSqrtAAlpha;
  } else if (type === "highshelf") {
    const alpha = sinw0 * Math.SQRT1_2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 + (A - 1) * cosw0 + twoSqrtAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cosw0);
    b2 = A * (A + 1 + (A - 1) * cosw0 - twoSqrtAAlpha);
    a0 = A + 1 - (A - 1) * cosw0 + twoSqrtAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cosw0);
    a2 = A + 1 - (A - 1) * cosw0 - twoSqrtAAlpha;
  } else {
    // peaking
    const alpha = sinw0 / (2 * Q);
    b0 = 1 + alpha * A;
    b1 = -2 * cosw0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosw0;
    a2 = 1 - alpha / A;
  }

  const invA0 = 1 / a0;
  return {
    b0: b0 * invA0,
    b1: b1 * invA0,
    b2: b2 * invA0,
    a1: a1 * invA0,
    a2: a2 * invA0,
  };
}

export function downsampleBufferToMono(audioBuffer, targetRate) {
  const srcRate = audioBuffer.sampleRate || targetRate;
  const numCh = audioBuffer.numberOfChannels || 1;
  const srcLen = audioBuffer.length;
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = numCh > 1 ? audioBuffer.getChannelData(1) : null;

  const ratio = srcRate / targetRate;
  const outLen = Math.max(1, Math.floor(srcLen / ratio));
  const out = new Float32Array(outLen);

  if (Math.abs(ratio - 1) < 1e-4) {
    if (ch1) {
      for (let i = 0; i < outLen; i += 1) {
        out[i] = 0.5 * (ch0[i] + ch1[i]);
      }
    } else {
      out.set(ch0.subarray(0, outLen));
    }
  } else if (ratio > 1.05) {
    // 下採樣時使用區間平均防混疊，比單點線性內插乾淨且快速
    for (let i = 0; i < outLen; i += 1) {
      const s0 = Math.floor(i * ratio);
      let s1 = Math.floor((i + 1) * ratio);
      if (s1 <= s0) s1 = s0 + 1;
      if (s1 > srcLen) s1 = srcLen;
      let sum = 0;
      if (ch1) {
        for (let j = s0; j < s1; j += 1) {
          sum += ch0[j] + ch1[j];
        }
        out[i] = sum / (2 * (s1 - s0));
      } else {
        for (let j = s0; j < s1; j += 1) {
          sum += ch0[j];
        }
        out[i] = sum / (s1 - s0);
      }
    }
  } else {
    for (let i = 0; i < outLen; i += 1) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const idx2 = idx + 1 < srcLen ? idx + 1 : idx;
      const a = ch1 ? 0.5 * (ch0[idx] + ch1[idx]) : ch0[idx];
      const b = ch1 ? 0.5 * (ch0[idx2] + ch1[idx2]) : ch0[idx2];
      out[i] = a + (b - a) * frac;
    }
  }

  // 修剪尾端近靜音區域，減少混音無效運算
  let trimmedLen = outLen;
  while (trimmedLen > 1 && Math.abs(out[trimmedLen - 1]) < 0.00012) {
    trimmedLen -= 1;
  }
  return trimmedLen < outLen ? out.subarray(0, trimmedLen) : out;
}

export function writeWavHeader(view, numChannels, sampleRate, numFrames) {
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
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
}

export function yieldToEventLoop() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function nowHighResMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export function mixSampleNoteInto(
  mix, sf, count, src, srcLen, rate, noteGain,
  atkLen, holdEnd, relEnd, relCoeff, restrikeCoeff, useLp, lpAlpha
) {
  const atkStep = noteGain / atkLen;
  let lpState = 0;
  let env = 0;
  let k = 0;

  if (rate === 1.0) {
    if (useLp) {
      for (; k < atkLen; k += 1) {
        env += atkStep;
        lpState += lpAlpha * (src[k] - lpState);
        mix[sf + k] += lpState * env;
      }
      for (; k < holdEnd; k += 1) {
        lpState += lpAlpha * (src[k] - lpState);
        mix[sf + k] += lpState * env;
      }
      for (; k < relEnd; k += 1) {
        env *= relCoeff;
        if (env < 0.0002) { k = count; break; }
        lpState += lpAlpha * (src[k] - lpState);
        mix[sf + k] += lpState * env;
      }
      for (; k < count; k += 1) {
        env *= restrikeCoeff;
        if (env < 0.0002) break;
        lpState += lpAlpha * (src[k] - lpState);
        mix[sf + k] += lpState * env;
      }
    } else {
      for (; k < atkLen; k += 1) {
        env += atkStep;
        mix[sf + k] += src[k] * env;
      }
      for (; k < holdEnd; k += 1) {
        mix[sf + k] += src[k] * env;
      }
      for (; k < relEnd; k += 1) {
        env *= relCoeff;
        if (env < 0.0002) { k = count; break; }
        mix[sf + k] += src[k] * env;
      }
      for (; k < count; k += 1) {
        env *= restrikeCoeff;
        if (env < 0.0002) break;
        mix[sf + k] += src[k] * env;
      }
    }
    return;
  }

  let pos = 0;
  const srcLimit = srcLen - 1;
  if (useLp) {
    for (; k < atkLen; k += 1) {
      env += atkStep;
      const idx = pos | 0;
      if (idx >= srcLimit) { k = count; break; }
      const s = src[idx] + (src[idx + 1] - src[idx]) * (pos - idx);
      pos += rate;
      lpState += lpAlpha * (s - lpState);
      mix[sf + k] += lpState * env;
    }
    for (; k < holdEnd; k += 1) {
      const idx = pos | 0;
      if (idx >= srcLimit) { k = count; break; }
      const s = src[idx] + (src[idx + 1] - src[idx]) * (pos - idx);
      pos += rate;
      lpState += lpAlpha * (s - lpState);
      mix[sf + k] += lpState * env;
    }
    for (; k < relEnd; k += 1) {
      env *= relCoeff;
      if (env < 0.0002) { k = count; break; }
      const idx = pos | 0;
      if (idx >= srcLimit) { k = count; break; }
      const s = src[idx] + (src[idx + 1] - src[idx]) * (pos - idx);
      pos += rate;
      lpState += lpAlpha * (s - lpState);
      mix[sf + k] += lpState * env;
    }
    for (; k < count; k += 1) {
      env *= restrikeCoeff;
      if (env < 0.0002) break;
      const idx = pos | 0;
      if (idx >= srcLimit) break;
      const s = src[idx] + (src[idx + 1] - src[idx]) * (pos - idx);
      pos += rate;
      lpState += lpAlpha * (s - lpState);
      mix[sf + k] += lpState * env;
    }
  } else {
    for (; k < atkLen; k += 1) {
      env += atkStep;
      const idx = pos | 0;
      if (idx >= srcLimit) { k = count; break; }
      const s = src[idx] + (src[idx + 1] - src[idx]) * (pos - idx);
      pos += rate;
      mix[sf + k] += s * env;
    }
    for (; k < holdEnd; k += 1) {
      const idx = pos | 0;
      if (idx >= srcLimit) { k = count; break; }
      const s = src[idx] + (src[idx + 1] - src[idx]) * (pos - idx);
      pos += rate;
      mix[sf + k] += s * env;
    }
    for (; k < relEnd; k += 1) {
      env *= relCoeff;
      if (env < 0.0002) { k = count; break; }
      const idx = pos | 0;
      if (idx >= srcLimit) { k = count; break; }
      const s = src[idx] + (src[idx + 1] - src[idx]) * (pos - idx);
      pos += rate;
      mix[sf + k] += s * env;
    }
    for (; k < count; k += 1) {
      env *= restrikeCoeff;
      if (env < 0.0002) break;
      const idx = pos | 0;
      if (idx >= srcLimit) break;
      const s = src[idx] + (src[idx + 1] - src[idx]) * (pos - idx);
      pos += rate;
      mix[sf + k] += s * env;
    }
  }
}

export function mixSynthNoteInto(
  mix, sf, count, table, phaseInc, peakGain,
  atkLen, holdEnd, relEnd, decayCoeff, synthRelCoeff, restrikeCoeff
) {
  const mask = WAVETABLE_SIZE - 1;
  const atkStep = peakGain / atkLen;
  let phase = 0;
  let env = 0;
  let k = 0;

  for (; k < atkLen; k += 1) {
    env += atkStep;
    const idx = phase | 0;
    const s = table[idx] + (table[(idx + 1) & mask] - table[idx]) * (phase - idx);
    phase += phaseInc;
    if (phase >= WAVETABLE_SIZE) phase -= WAVETABLE_SIZE;
    mix[sf + k] += s * env;
  }
  for (; k < holdEnd; k += 1) {
    env *= decayCoeff;
    if (env < 0.0002) { k = count; break; }
    const idx = phase | 0;
    const s = table[idx] + (table[(idx + 1) & mask] - table[idx]) * (phase - idx);
    phase += phaseInc;
    if (phase >= WAVETABLE_SIZE) phase -= WAVETABLE_SIZE;
    mix[sf + k] += s * env;
  }
  for (; k < relEnd; k += 1) {
    env *= synthRelCoeff;
    if (env < 0.0002) { k = count; break; }
    const idx = phase | 0;
    const s = table[idx] + (table[(idx + 1) & mask] - table[idx]) * (phase - idx);
    phase += phaseInc;
    if (phase >= WAVETABLE_SIZE) phase -= WAVETABLE_SIZE;
    mix[sf + k] += s * env;
  }
  for (; k < count; k += 1) {
    env *= restrikeCoeff;
    if (env < 0.0002) break;
    const idx = phase | 0;
    const s = table[idx] + (table[(idx + 1) & mask] - table[idx]) * (phase - idx);
    phase += phaseInc;
    if (phase >= WAVETABLE_SIZE) phase -= WAVETABLE_SIZE;
    mix[sf + k] += s * env;
  }
}

export function processMasterFxChunk(mix, base, end, eqW, eqP, eqH, st, reverb, masterVol, wavPcm16, wavView) {
  const wb0 = eqW.b0, wb1 = eqW.b1, wb2 = eqW.b2, wa1 = eqW.a1, wa2 = eqW.a2;
  const pb0 = eqP.b0, pb1 = eqP.b1, pb2 = eqP.b2, pa1 = eqP.a1, pa2 = eqP.a2;
  const hb0 = eqH.b0, hb1 = eqH.b1, hb2 = eqH.b2, ha1 = eqH.a1, ha2 = eqH.a2;
  let wz1 = st.wz1, wz2 = st.wz2;
  let pz1 = st.pz1, pz2 = st.pz2;
  let hz1 = st.hz1, hz2 = st.hz2;
  let compEnv = st.compEnv;
  let compGain = st.compGain;
  const compAtk = st.compAtk;
  const compRel = st.compRel;
  const compThresh = st.compThresh;
  const compSlope = st.compSlope;

  if (reverb) {
    const dryGain = reverb.dryGain;
    const wetGain = reverb.wetGain;
    const cBuf0 = reverb.cBuf0, cBuf1 = reverb.cBuf1, cBuf2 = reverb.cBuf2, cBuf3 = reverb.cBuf3;
    const cLen0 = cBuf0.length, cLen1 = cBuf1.length, cLen2 = cBuf2.length, cLen3 = cBuf3.length;
    const aBuf0 = reverb.aBuf0, aBuf1 = reverb.aBuf1;
    const aLen0 = aBuf0.length, aLen1 = aBuf1.length;
    let cIdx0 = reverb.cIdx0, cIdx1 = reverb.cIdx1, cIdx2 = reverb.cIdx2, cIdx3 = reverb.cIdx3;
    let aIdx0 = reverb.aIdx0, aIdx1 = reverb.aIdx1;
    let cLp0 = reverb.cLp0, cLp1 = reverb.cLp1, cLp2 = reverb.cLp2, cLp3 = reverb.cLp3;

    for (let i = base; i < end; i += 1) {
      const x0 = mix[i] + 1e-18;
      let y = wb0 * x0 + wz1;
      wz1 = wb1 * x0 - wa1 * y + wz2;
      wz2 = wb2 * x0 - wa2 * y;

      const x1 = y;
      y = pb0 * x1 + pz1;
      pz1 = pb1 * x1 - pa1 * y + pz2;
      pz2 = pb2 * x1 - pa2 * y;

      const x2 = y;
      y = hb0 * x2 + hz1;
      hz1 = hb1 * x2 - ha1 * y + hz2;
      hz2 = hb2 * x2 - ha2 * y;

      const revIn = y * 0.22;
      const o0 = cBuf0[cIdx0];
      cLp0 = o0 * 0.58 + cLp0 * 0.42;
      cBuf0[cIdx0] = revIn + cLp0 * 0.76;
      if (++cIdx0 === cLen0) cIdx0 = 0;

      const o1 = cBuf1[cIdx1];
      cLp1 = o1 * 0.58 + cLp1 * 0.42;
      cBuf1[cIdx1] = revIn + cLp1 * 0.76;
      if (++cIdx1 === cLen1) cIdx1 = 0;

      const o2 = cBuf2[cIdx2];
      cLp2 = o2 * 0.58 + cLp2 * 0.42;
      cBuf2[cIdx2] = revIn + cLp2 * 0.76;
      if (++cIdx2 === cLen2) cIdx2 = 0;

      const o3 = cBuf3[cIdx3];
      cLp3 = o3 * 0.58 + cLp3 * 0.42;
      cBuf3[cIdx3] = revIn + cLp3 * 0.76;
      if (++cIdx3 === cLen3) cIdx3 = 0;

      let rev = o0 + o1 + o2 + o3;
      const b0 = aBuf0[aIdx0];
      const v0 = rev - 0.5 * b0;
      aBuf0[aIdx0] = v0;
      rev = b0 + 0.5 * v0;
      if (++aIdx0 === aLen0) aIdx0 = 0;

      const b1 = aBuf1[aIdx1];
      const v1 = rev - 0.5 * b1;
      aBuf1[aIdx1] = v1;
      rev = b1 + 0.5 * v1;
      if (++aIdx1 === aLen1) aIdx1 = 0;

      y = y * dryGain + rev * wetGain;

      const absY = y < 0 ? -y : y;
      compEnv = absY > compEnv
        ? absY + compAtk * (compEnv - absY)
        : absY + compRel * (compEnv - absY);
      if ((i & 31) === 0) {
        compGain = compEnv > compThresh ? Math.pow(compThresh / compEnv, compSlope) : 1.0;
      }
      let out = y * compGain * masterVol;
      if (out > 0.92) out = 0.92 + (out - 0.92) / (1 + (out - 0.92) * 4);
      else if (out < -0.92) out = -0.92 + (out + 0.92) / (1 - (out + 0.92) * 4);
      if (out > 1) out = 1;
      else if (out < -1) out = -1;

      if (wavPcm16) {
        wavPcm16[i] = out < 0 ? out * 0x8000 : out * 0x7fff;
      } else if (wavView) {
        wavView.setInt16(44 + i * 2, out < 0 ? out * 0x8000 : out * 0x7fff, true);
      } else {
        mix[i] = out;
      }
    }

    reverb.cIdx0 = cIdx0; reverb.cIdx1 = cIdx1; reverb.cIdx2 = cIdx2; reverb.cIdx3 = cIdx3;
    reverb.aIdx0 = aIdx0; reverb.aIdx1 = aIdx1;
    reverb.cLp0 = cLp0; reverb.cLp1 = cLp1; reverb.cLp2 = cLp2; reverb.cLp3 = cLp3;
  } else {
    for (let i = base; i < end; i += 1) {
      const x0 = mix[i] + 1e-18;
      let y = wb0 * x0 + wz1;
      wz1 = wb1 * x0 - wa1 * y + wz2;
      wz2 = wb2 * x0 - wa2 * y;

      const x1 = y;
      y = pb0 * x1 + pz1;
      pz1 = pb1 * x1 - pa1 * y + pz2;
      pz2 = pb2 * x1 - pa2 * y;

      const x2 = y;
      y = hb0 * x2 + hz1;
      hz1 = hb1 * x2 - ha1 * y + hz2;
      hz2 = hb2 * x2 - ha2 * y;

      const absY = y < 0 ? -y : y;
      compEnv = absY > compEnv
        ? absY + compAtk * (compEnv - absY)
        : absY + compRel * (compEnv - absY);
      if ((i & 31) === 0) {
        compGain = compEnv > compThresh ? Math.pow(compThresh / compEnv, compSlope) : 1.0;
      }
      let out = y * compGain * masterVol;
      if (out > 0.92) out = 0.92 + (out - 0.92) / (1 + (out - 0.92) * 4);
      else if (out < -0.92) out = -0.92 + (out + 0.92) / (1 - (out + 0.92) * 4);
      if (out > 1) out = 1;
      else if (out < -1) out = -1;

      if (wavPcm16) {
        wavPcm16[i] = out < 0 ? out * 0x8000 : out * 0x7fff;
      } else if (wavView) {
        wavView.setInt16(44 + i * 2, out < 0 ? out * 0x8000 : out * 0x7fff, true);
      } else {
        mix[i] = out;
      }
    }
  }

  st.wz1 = wz1; st.wz2 = wz2;
  st.pz1 = pz1; st.pz2 = pz2;
  st.hz1 = hz1; st.hz2 = hz2;
  st.compEnv = compEnv;
  st.compGain = compGain;
}


/**
 * 將 OfflineAudioContext 產出的 AudioBuffer 編碼為 16-bit PCM WAV Blob
 * 預設用於背景播放模式，交由手機系統原生 <audio> 硬體管線播放，關螢幕零卡頓。
 */
export function audioBufferToWavBlob(audioBuffer) {
  const numChannels = Math.min(2, audioBuffer.numberOfChannels || 1);
  const sampleRate = audioBuffer.sampleRate || 22050;
  const numFrames = audioBuffer.length;
  const dataSize = numFrames * numChannels * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeWavHeader(view, numChannels, sampleRate, numFrames);

  const channels = [];
  for (let ch = 0; ch < numChannels; ch += 1) {
    channels.push(audioBuffer.getChannelData(ch));
  }

  if (IS_LITTLE_ENDIAN && numChannels === 1) {
    const pcm16 = new Int16Array(buffer, 44, numFrames);
    const ch0 = channels[0];
    for (let i = 0; i < numFrames; i += 1) {
      const s = clamp(ch0[i] ?? 0, -1, 1);
      pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
  } else {
    let offset = 44;
    for (let i = 0; i < numFrames; i += 1) {
      for (let ch = 0; ch < numChannels; ch += 1) {
        const s = clamp(channels[ch][i] ?? 0, -1, 1);
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        offset += 2;
      }
    }
  }

  return new Blob([buffer], { type: "audio/wav" });
}

