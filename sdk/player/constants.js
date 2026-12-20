/**
 * 平台鋼琴取樣對照表與合成波表共用常數
 */

export const SALAMANDER_BASE_URL = "https://tonejs.github.io/audio/salamander";

// A0 (21) 至 C8 (108) 每 3 個半音一組真實錄音，任意琴鍵最多僅位移 ±1 半音
export const SAMPLE_MAP = Object.freeze([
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
export const PRIORITY_LOAD_ORDER = Object.freeze([
  60, 63, 66, 69, 72, 57, 54, 75, 78, 51, 48, 81, 84,
  45, 42, 87, 90, 39, 36, 93, 96, 33, 30, 99, 102, 27, 24, 105, 21, 108,
]);

export const SAMPLE_NAME_BY_MIDI = new Map(SAMPLE_MAP);

export const IS_LITTLE_ENDIAN = (() => {
  const u32 = new Uint32Array([0x01020304]);
  return new Uint8Array(u32.buffer)[0] === 0x04;
})();

export const WAVETABLE_SIZE = 2048;
export const PIANO_HARMONICS = Object.freeze({
  bass: Object.freeze([1.0, 0.68, 0.44, 0.26, 0.16, 0.09, 0.05, 0.025]),
  mid: Object.freeze([1.0, 0.42, 0.18, 0.07, 0.025]),
  highMid: Object.freeze([1.0, 0.22, 0.05]),
  treble: Object.freeze([1.0, 0.09]),
});
