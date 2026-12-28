export type CueWaveType = 'sine' | 'triangle';

export interface ToneSpec {
  freq: number;
  durationMs: number;
  delayMs?: number;
  type?: CueWaveType;
  gain?: number;
}

export type SoundCueId =
  | 'countdown'
  | 'countdownFinal'
  | 'workStart'
  | 'breakStart'
  | 'prepStart'
  | 'workoutComplete';

/**
 * Shared tone definitions used by both Web Audio API and PCM WAV fallback
 * so both playback engines produce the exact same crisp cues.
 */
export const SOUND_CUES: Record<SoundCueId, ToneSpec[]> = {
  countdown: [{ freq: 660, durationMs: 100, type: 'triangle', gain: 0.38 }],
  countdownFinal: [{ freq: 780, durationMs: 110, type: 'triangle', gain: 0.42 }],
  workStart: [
    { freq: 880, durationMs: 260, type: 'sine', gain: 0.42, delayMs: 0 },
    { freq: 1174.66, durationMs: 200, type: 'triangle', gain: 0.32, delayMs: 90 },
  ],
  breakStart: [
    { freq: 659.25, durationMs: 160, type: 'sine', gain: 0.36, delayMs: 0 },
    { freq: 523.25, durationMs: 240, type: 'sine', gain: 0.36, delayMs: 140 },
  ],
  prepStart: [{ freq: 587.33, durationMs: 150, type: 'sine', gain: 0.34, delayMs: 0 }],
  workoutComplete: [
    { freq: 587.33, durationMs: 160, type: 'sine', gain: 0.38, delayMs: 0 },
    { freq: 783.99, durationMs: 160, type: 'sine', gain: 0.38, delayMs: 150 },
    { freq: 1046.5, durationMs: 380, type: 'triangle', gain: 0.44, delayMs: 300 },
  ],
};

const SAMPLE_RATE = 22050;
const NUM_CHANNELS = 1;
const BITS_PER_SAMPLE = 16;

function sampleWave(type: CueWaveType, phaseRad: number): number {
  if (type === 'triangle') {
    return (2 / Math.PI) * Math.asin(Math.sin(phaseRad));
  }
  return Math.sin(phaseRad);
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
      binary += String.fromCharCode(...sub);
    }
    return btoa(binary);
  }
  // Pure JS fallback when global btoa is unavailable
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triplet >> 18) & 0x3f];
    out += BASE64_CHARS[(triplet >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triplet >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? BASE64_CHARS[triplet & 0x3f] : '=';
  }
  return out;
}

/**
 * Encodes normalized [-1, 1] mono float samples into a 16-bit PCM WAV Uint8Array.
 */
export function encodePcmWav(samples: Float32Array, sampleRate = SAMPLE_RATE): Uint8Array {
  const bytesPerSample = BITS_PER_SAMPLE / 8;
  const dataSize = samples.length * NUM_CHANNELS * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');

  // fmt sub-chunk
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM subchunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, NUM_CHANNELS, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * NUM_CHANNELS * bytesPerSample, true); // ByteRate
  view.setUint16(32, NUM_CHANNELS * bytesPerSample, true); // BlockAlign
  view.setUint16(34, BITS_PER_SAMPLE, true);

  // data sub-chunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    // Soft clamp to prevent harsh digital clipping when notes overlap
    const clamped = Math.max(-0.98, Math.min(0.98, Math.tanh(samples[i])));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/**
 * Synthesizes one or more tones into a 16-bit mono PCM WAV byte array.
 */
export function synthesizeWavBytes(tones: ToneSpec[], sampleRate = SAMPLE_RATE): Uint8Array {
  if (tones.length === 0) {
    return encodePcmWav(new Float32Array(Math.max(1, Math.round(sampleRate * 0.05))), sampleRate);
  }

  let maxEndMs = 0;
  for (const tone of tones) {
    const endMs = (tone.delayMs ?? 0) + tone.durationMs;
    if (endMs > maxEndMs) {
      maxEndMs = endMs;
    }
  }

  // Add a small 20ms trailing tail so playback never cuts abruptly
  const totalSamples = Math.max(1, Math.ceil(((maxEndMs + 20) / 1000) * sampleRate));
  const mix = new Float32Array(totalSamples);

  for (const tone of tones) {
    const delaySec = (tone.delayMs ?? 0) / 1000;
    const durationSec = Math.max(0.01, tone.durationMs / 1000);
    const waveType: CueWaveType = tone.type ?? 'sine';
    const gain = tone.gain ?? 0.36;

    const startIdx = Math.max(0, Math.floor(delaySec * sampleRate));
    const noteSamples = Math.max(1, Math.floor(durationSec * sampleRate));
    const endIdx = Math.min(totalSamples, startIdx + noteSamples);

    const attackSamples = Math.max(1, Math.floor(Math.min(0.01, durationSec * 0.2) * sampleRate));
    const releaseSamples = Math.max(1, Math.floor(Math.min(0.03, durationSec * 0.4) * sampleRate));

    for (let i = startIdx; i < endIdx; i++) {
      const localIdx = i - startIdx;
      const t = localIdx / sampleRate;
      const remaining = endIdx - i;

      let env = 1;
      if (localIdx < attackSamples) {
        env = localIdx / attackSamples;
      } else if (remaining < releaseSamples) {
        env = remaining / releaseSamples;
      }

      const raw = sampleWave(waveType, 2 * Math.PI * tone.freq * t);
      mix[i] += raw * gain * env;
    }
  }

  return encodePcmWav(mix, sampleRate);
}

/**
 * Synthesizes a WAV data URI (`data:audio/wav;base64,...`) for offline HTMLAudioElement playback.
 */
export function synthesizeWavDataUri(tones: ToneSpec[], sampleRate = SAMPLE_RATE): string {
  const bytes = synthesizeWavBytes(tones, sampleRate);
  return `data:audio/wav;base64,${encodeBytesToBase64(bytes)}`;
}

/**
 * Generates a tiny silent WAV data URI used to synchronously unlock HTMLAudioElement on Safari/iOS.
 */
export function createSilentWavDataUri(durationMs = 50, sampleRate = SAMPLE_RATE): string {
  const totalSamples = Math.max(1, Math.ceil((durationMs / 1000) * sampleRate));
  const silent = new Float32Array(totalSamples);
  const bytes = encodePcmWav(silent, sampleRate);
  return `data:audio/wav;base64,${encodeBytesToBase64(bytes)}`;
}
