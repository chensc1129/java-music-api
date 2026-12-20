/**
 * 背景離線 PCM/WAV 渲染 Web Worker 腳本產生器（複用 dsp.js 函式，避免重複維護）
 */

import { IS_LITTLE_ENDIAN, PIANO_HARMONICS, WAVETABLE_SIZE } from "./constants.js";
import {
  buildPianoWavetable,
  clamp,
  createBiquadCoeffs,
  getPianoWavetables,
  midiToFreq,
  mixSampleNoteInto,
  mixSynthNoteInto,
  processMasterFxChunk,
  registerGainCompensation,
  writeWavHeader,
} from "./dsp.js";

let _cachedPcmWorkerSource = null;

export function buildPcmRenderWorkerSource() {
  if (_cachedPcmWorkerSource) return _cachedPcmWorkerSource;
  _cachedPcmWorkerSource = `
const WAVETABLE_SIZE = ${WAVETABLE_SIZE};
const PIANO_HARMONICS = ${JSON.stringify(PIANO_HARMONICS)};
const IS_LITTLE_ENDIAN = ${IS_LITTLE_ENDIAN};
let _cachedPianoWavetables = null;
const _sampleMap = new Map();

${clamp.toString()}
${midiToFreq.toString()}
${registerGainCompensation.toString()}
${buildPianoWavetable.toString()}
${getPianoWavetables.toString()}
${createBiquadCoeffs.toString()}
${writeWavHeader.toString()}
${mixSampleNoteInto.toString()}
${mixSynthNoteInto.toString()}
${processMasterFxChunk.toString()}

function findClosestSample(midi, sampleRate) {
  const ideal = clamp(Math.round((midi - 21) / 3) * 3 + 21, 21, 108);
  const idealKey = ideal + ":" + sampleRate;
  if (_sampleMap.has(idealKey)) {
    return { sampleMidi: ideal, mono: _sampleMap.get(idealKey) };
  }
  let bestMidi = null;
  let bestDist = Infinity;
  let bestMono = null;
  const suffix = ":" + sampleRate;
  for (const [k, mono] of _sampleMap.entries()) {
    if (!k.endsWith(suffix)) continue;
    const m = parseInt(k, 10);
    const d = Math.abs(m - midi);
    if (d < bestDist) {
      bestDist = d;
      bestMidi = m;
      bestMono = mono;
    }
  }
  if (bestMidi !== null && bestDist <= 6) {
    return { sampleMidi: bestMidi, mono: bestMono };
  }
  return null;
}

self.onmessage = (ev) => {
  const msg = ev.data;
  if (!msg) return;
  if (msg.type === "cacheSample") {
    _sampleMap.set(msg.key, new Float32Array(msg.buffer));
    return;
  }
  if (msg.type !== "render") return;
  const jobId = msg.jobId;
  try {
    const startMsArr = new Float32Array(msg.startMs);
    const durMsArr = new Float32Array(msg.durMs);
    const pitchArr = new Int16Array(msg.pitch);
    const velArr = new Uint8Array(msg.velocity);
    const noteCount = startMsArr.length;
    const sampleRate = msg.sampleRate;
    const safeTempo = clamp(msg.tempo, 0.25, 2.0);
    const invTempoSec = 0.001 / safeTempo;
    const totalSec = Math.max(0.5, msg.durationMs * invTempoSec + msg.tailSec);
    const totalFrames = Math.ceil(totalSec * sampleRate);
    const mix = new Float32Array(totalFrames);

    const startLeadFrames = Math.round(0.02 * sampleRate);
    const brightnessScale = 0.65 + msg.tone * 0.75;
    const attackFramesSample = Math.max(1, Math.round(0.0025 * sampleRate));
    const attackFramesSynth = Math.max(1, Math.round(0.006 * sampleRate));
    const restrikeTau = 0.028;
    const restrikeCoeff = Math.exp(-1 / (sampleRate * restrikeTau));
    const restrikeTailFrames = Math.ceil(restrikeTau * 4.5 * sampleRate);
    const useSamples = msg.engineMode === "sample" && _sampleMap.size > 0;
    const tables = getPianoWavetables();

    const startFrames = new Int32Array(noteCount);
    const offFrames = new Int32Array(noteCount);
    const endFrames = new Int32Array(noteCount);
    const restrikeFrames = new Int32Array(noteCount);
    restrikeFrames.fill(-1);
    const midis = new Uint8Array(noteCount);
    const lastIdxByPitch = new Int32Array(128);
    lastIdxByPitch.fill(-1);

    for (let i = 0; i < noteCount; i += 1) {
      const sf = Math.max(0, startLeadFrames + Math.floor(Math.max(0, startMsArr[i]) * invTempoSec * sampleRate));
      const durSec = Math.max(0.06, durMsArr[i] * invTempoSec);
      const midi = clamp(Math.round(pitchArr[i] + msg.transpose), 21, 108);
      const noDamper = midi >= 89;
      const minRingSec = noDamper ? 0.6 : 0.16 + msg.sustain * 0.38;
      const holdSec = clamp(Math.max(durSec, minRingSec), 0.1, 10.0);
      const releaseTau = noDamper ? 0.3 : 0.11 + msg.sustain * 0.22;
      const of = Math.min(totalFrames, sf + Math.ceil(holdSec * sampleRate));
      const ef = Math.min(totalFrames, of + Math.ceil(releaseTau * 4.5 * sampleRate));
      startFrames[i] = sf;
      offFrames[i] = of;
      endFrames[i] = ef;
      midis[i] = midi;
      const prevIdx = lastIdxByPitch[midi];
      if (prevIdx !== -1 && sf >= startFrames[prevIdx] && sf < endFrames[prevIdx]) {
        restrikeFrames[prevIdx] = sf;
        const cut = sf + restrikeTailFrames;
        if (cut < endFrames[prevIdx]) endFrames[prevIdx] = cut;
      }
      lastIdxByPitch[midi] = i;
    }

    const sampleLookupCache = new Array(109).fill(undefined);
    const twoPiOverSr = (2 * Math.PI) / sampleRate;
    const nyquistSkipLp = sampleRate * 0.44;
    let lastReportAt = 0;

    for (let i = 0; i < noteCount; i += 1) {
      if ((i & 127) === 0 && i > 0) {
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        if (now - lastReportAt >= 60) {
          lastReportAt = now;
          self.postMessage({ type: "progress", jobId, progress: (i / noteCount) * 0.8 });
        }
      }
      const sf = startFrames[i];
      if (sf >= totalFrames) continue;
      let ef = endFrames[i];
      if (ef <= sf) continue;

      const midi = midis[i];
      const velNorm = clamp((velArr[i] || 80) / 127, 0.03, 1);
      const regComp = registerGainCompensation(midi);
      const of = offFrames[i];
      const rf = restrikeFrames[i];
      const noDamper = midi >= 89;
      const releaseTau = noDamper ? 0.3 : 0.11 + msg.sustain * 0.22;
      const relCoeff = Math.exp(-1 / (sampleRate * releaseTau));

      let sampleEntry = null;
      if (useSamples) {
        sampleEntry = sampleLookupCache[midi];
        if (sampleEntry === undefined) {
          const hit = findClosestSample(midi, sampleRate);
          if (!hit) {
            sampleEntry = null;
          } else {
            const semitoneDiff = midi - hit.sampleMidi;
            sampleEntry = {
              mono: hit.mono,
              rate: semitoneDiff !== 0 ? Math.pow(2, semitoneDiff / 12) : 1.0,
            };
          }
          sampleLookupCache[midi] = sampleEntry;
        }
      }

      if (sampleEntry) {
        const src = sampleEntry.mono;
        const srcLen = src.length;
        const rate = sampleEntry.rate;
        const maxFramesBySrc = rate === 1.0 ? srcLen : Math.floor((srcLen - 1) / rate);
        if (sf + maxFramesBySrc < ef) ef = sf + maxFramesBySrc;
        const count = ef - sf;
        if (count <= 0) continue;
        const noteGain = Math.pow(velNorm, 1.65) * 0.92 * regComp;
        const freq = midiToFreq(midi);
        const maxTrebleCutoff = midi > 76 ? 5800 + msg.tone * 3600 : 12000;
        const cutoff = clamp(
          freq * (1.8 + Math.pow(velNorm, 1.2) * 7.5) * brightnessScale,
          380,
          maxTrebleCutoff
        );
        const useLp = cutoff < nyquistSkipLp;
        const lpAlpha = useLp ? clamp(1 - Math.exp(-twoPiOverSr * cutoff), 0.02, 0.999) : 1.0;
        const atkLen = Math.min(attackFramesSample, count);
        const offRel = of - sf;
        const restrikeRel = rf >= 0 ? Math.min(rf - sf, count) : count;
        const holdEnd = Math.max(atkLen, Math.min(offRel, restrikeRel));
        const relEnd = Math.max(holdEnd, restrikeRel);
        mixSampleNoteInto(
          mix, sf, count, src, srcLen, rate, noteGain,
          atkLen, holdEnd, relEnd, relCoeff, restrikeCoeff, useLp, lpAlpha
        );
      } else {
        const table = midi < 48 ? tables.bass : midi < 68 ? tables.mid : midi < 82 ? tables.highMid : tables.treble;
        const count = ef - sf;
        const freq = midiToFreq(midi);
        const phaseInc = (freq * WAVETABLE_SIZE) / sampleRate;
        const tNorm = (midi - 21) / 87;
        const naturalDecaySec = 4.8 * Math.pow(0.18, tNorm);
        const decayCoeff = Math.exp(-1 / (sampleRate * naturalDecaySec * 0.38));
        const synthRelCoeff = Math.exp(-1 / (sampleRate * (noDamper ? 0.24 : 0.1 + msg.sustain * 0.18)));
        const peakGain = Math.pow(velNorm, 1.6) * 0.34 * regComp;
        const atkLen = Math.min(attackFramesSynth, count);
        const offRel = of - sf;
        const restrikeRel = rf >= 0 ? Math.min(rf - sf, count) : count;
        const holdEnd = Math.max(atkLen, Math.min(offRel, restrikeRel));
        const relEnd = Math.max(holdEnd, restrikeRel);
        mixSynthNoteInto(
          mix, sf, count, table, phaseInc, peakGain,
          atkLen, holdEnd, relEnd, decayCoeff, synthRelCoeff, restrikeCoeff
        );
      }
    }

    self.postMessage({ type: "progress", jobId, progress: 0.82 });
    const eqW = createBiquadCoeffs("lowshelf", 210, sampleRate, 1.0, 2.4);
    const eqP = createBiquadCoeffs("peaking", 3150, sampleRate, 1.05, -6.5 + msg.tone * 6.0);
    const eqH = createBiquadCoeffs("highshelf", 5600, sampleRate, 1.0, -8.0 + msg.tone * 8.5);
    let reverb = null;
    if (msg.reverbMix > 0.001) {
      const scaleSr = sampleRate / 44100;
      reverb = {
        dryGain: 1 - msg.reverbMix * 0.3,
        wetGain: msg.reverbMix,
        cBuf0: new Float32Array(Math.max(8, Math.round(1313 * scaleSr))),
        cBuf1: new Float32Array(Math.max(8, Math.round(1493 * scaleSr))),
        cBuf2: new Float32Array(Math.max(8, Math.round(1637 * scaleSr))),
        cBuf3: new Float32Array(Math.max(8, Math.round(1811 * scaleSr))),
        aBuf0: new Float32Array(Math.max(8, Math.round(225 * scaleSr))),
        aBuf1: new Float32Array(Math.max(8, Math.round(341 * scaleSr))),
        cIdx0: 0, cIdx1: 0, cIdx2: 0, cIdx3: 0, aIdx0: 0, aIdx1: 0,
        cLp0: 0, cLp1: 0, cLp2: 0, cLp3: 0,
      };
    }
    const fxState = {
      wz1: 0, wz2: 0, pz1: 0, pz2: 0, hz1: 0, hz2: 0,
      compAtk: Math.exp(-1 / (sampleRate * 0.005)),
      compRel: Math.exp(-1 / (sampleRate * 0.2)),
      compThresh: 0.28,
      compSlope: 1 - 1 / 3.4,
      compEnv: 0,
      compGain: 1.0,
    };
    const wavBuffer = new ArrayBuffer(44 + totalFrames * 2);
    const wavView = new DataView(wavBuffer);
    const wavPcm16 = IS_LITTLE_ENDIAN ? new Int16Array(wavBuffer, 44, totalFrames) : null;
    writeWavHeader(wavView, 1, sampleRate, totalFrames);
    processMasterFxChunk(mix, 0, totalFrames, eqW, eqP, eqH, fxState, reverb, msg.masterVol, wavPcm16, wavView);
    self.postMessage({ type: "done", jobId, wavBuffer }, [wavBuffer]);
  } catch (err) {
    self.postMessage({ type: "error", jobId, message: err && err.message ? err.message : String(err) });
  }
};
`;
  return _cachedPcmWorkerSource;
}
