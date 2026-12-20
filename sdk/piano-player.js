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

export { SALAMANDER_BASE_URL } from "./player/constants.js";
export { audioBufferToWavBlob, detectMediaChannelMode } from "./player/dsp.js";
export { PianoSynthesizer } from "./player/synthesizer.js";
export { MusicPlayer } from "./player/music-player.js";
