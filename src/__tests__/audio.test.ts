// @vitest-environment jsdom
import React, { act } from 'react';
import ReactDOM from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import {
  SOUND_CUES,
  SoundCueId,
  createSilentWavDataUri,
  synthesizeWavBytes,
  synthesizeWavDataUri,
} from '../services/wavSynthesizer';
import { SoundEngine, soundEngine } from '../services/audio';
import { ActiveTimerRunner } from '../components/ActiveTimerRunner';
import { SimpleTimerConfig } from '../types/timer';

interface MockAudioContextInstance {
  state: string;
  currentTime: number;
  destination: Record<string, unknown>;
  onstatechange: (() => void) | null;
  resume: ReturnType<typeof vi.fn>;
  createBuffer: ReturnType<typeof vi.fn>;
  createBufferSource: ReturnType<typeof vi.fn>;
  createOscillator: ReturnType<typeof vi.fn>;
  createGain: ReturnType<typeof vi.fn>;
  oscillatorsStarted: number;
  silentBuffersStarted: number;
}

function createMockAudioContextClass(initialState = 'suspended', resumeTo = 'running') {
  const instances: MockAudioContextInstance[] = [];

  class MockAudioContext {
    public state = initialState;
    public currentTime = 1.0;
    public destination = {};
    public onstatechange: (() => void) | null = null;
    public oscillatorsStarted = 0;
    public silentBuffersStarted = 0;

    public resume = vi.fn(async () => {
      this.state = resumeTo;
    });

    public createBuffer = vi.fn(() => ({}));

    public createBufferSource = vi.fn(() => ({
      buffer: null as unknown,
      onended: null as (() => void) | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(() => {
        this.silentBuffersStarted += 1;
      }),
    }));

    public createOscillator = vi.fn(() => ({
      type: 'sine',
      frequency: { setValueAtTime: vi.fn() },
      onended: null as (() => void) | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(() => {
        this.oscillatorsStarted += 1;
      }),
      stop: vi.fn(),
    }));

    public createGain = vi.fn(() => ({
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));

    constructor() {
      instances.push(this);
    }
  }

  return { MockAudioContext, instances };
}

interface MockHtmlAudioInstance {
  src: string;
  preload: string;
  volume: number;
  muted: boolean;
  currentTime: number;
  attributes: Record<string, string>;
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  setAttribute: ReturnType<typeof vi.fn>;
}

function createMockHtmlAudioClass() {
  const instances: MockHtmlAudioInstance[] = [];

  class MockAudio {
    public src = '';
    public preload = '';
    public volume = 1;
    public muted = false;
    public currentTime = 0;
    public attributes: Record<string, string> = {};

    public play = vi.fn(() => Promise.resolve());
    public pause = vi.fn();
    public setAttribute = vi.fn((k: string, v: string) => {
      this.attributes[k] = v;
    });

    constructor() {
      instances.push(this);
    }
  }

  return { MockAudio, instances };
}

describe('PCM WAV Synthesizer', () => {
  it('generates valid RIFF/WAVE headers and non-empty PCM payload for every sound cue', () => {
    const cueIds = Object.keys(SOUND_CUES) as SoundCueId[];
    for (const cueId of cueIds) {
      const bytes = synthesizeWavBytes(SOUND_CUES[cueId]);
      expect(bytes.length).toBeGreaterThan(44);

      const header = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
      const wave = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
      const fmt = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
      const data = String.fromCharCode(bytes[36], bytes[37], bytes[38], bytes[39]);

      expect(header).toBe('RIFF');
      expect(wave).toBe('WAVE');
      expect(fmt).toBe('fmt ');
      expect(data).toBe('data');

      const uri = synthesizeWavDataUri(SOUND_CUES[cueId]);
      expect(uri.startsWith('data:audio/wav;base64,')).toBe(true);
    }
  });

  it('creates a valid silent WAV data URI for Safari gesture unlock', () => {
    const uri = createSilentWavDataUri(50);
    expect(uri.startsWith('data:audio/wav;base64,')).toBe(true);
    expect(uri.length).toBeGreaterThan(80);
  });
});

describe('SoundEngine Safari/PWA Reliability', () => {
  const originalAudioContext = window.AudioContext;
  const originalAudio = globalThis.Audio;
  const originalAudioSession = (navigator as unknown as { audioSession?: unknown }).audioSession;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.AudioContext = originalAudioContext;
    globalThis.Audio = originalAudio;
    Object.defineProperty(navigator, 'audioSession', {
      value: originalAudioSession,
      configurable: true,
      writable: true,
    });
  });

  it('configures navigator.audioSession to playback and synchronously unlocks Web Audio + HTMLAudio pool', async () => {
    const audioSession = { type: 'ambient' };
    Object.defineProperty(navigator, 'audioSession', {
      value: audioSession,
      configurable: true,
      writable: true,
    });

    const { MockAudioContext, instances: ctxInstances } = createMockAudioContextClass('suspended', 'running');
    const { MockAudio, instances: audioInstances } = createMockHtmlAudioClass();

    window.AudioContext = MockAudioContext as unknown as typeof AudioContext;
    globalThis.Audio = MockAudio as unknown as typeof Audio;

    const engine = new SoundEngine();
    engine.unlock();

    expect(audioSession.type).toBe('playback');
    expect(ctxInstances).toHaveLength(1);
    expect(ctxInstances[0].resume).toHaveBeenCalledTimes(1);
    expect(ctxInstances[0].silentBuffersStarted).toBe(1);

    // Both pooled HTMLAudioElement slots should be primed synchronously inside unlock()
    expect(audioInstances).toHaveLength(2);
    expect(audioInstances[0].play).toHaveBeenCalledTimes(1);
    expect(audioInstances[1].play).toHaveBeenCalledTimes(1);
    expect(audioInstances[0].src.startsWith('data:audio/wav;base64,')).toBe(true);
  });

  it('recovers from Safari interrupted AudioContext state on unlock and visibilitychange', () => {
    const { MockAudioContext, instances: ctxInstances } = createMockAudioContextClass('interrupted', 'running');
    const { MockAudio } = createMockHtmlAudioClass();

    window.AudioContext = MockAudioContext as unknown as typeof AudioContext;
    globalThis.Audio = MockAudio as unknown as typeof Audio;

    const engine = new SoundEngine();
    const cleanup = engine.initLifecycleListeners();

    engine.unlock();
    expect(ctxInstances[0].resume).toHaveBeenCalledTimes(1);

    // Simulate Safari switching AudioContext to 'interrupted' after backgrounding
    ctxInstances[0].state = 'interrupted';
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));

    expect(ctxInstances[0].resume).toHaveBeenCalledTimes(2);
    cleanup();
  });

  it('plays tones via Web Audio when AudioContext is running and respects muted state', () => {
    const { MockAudioContext, instances: ctxInstances } = createMockAudioContextClass('running', 'running');
    const { MockAudio, instances: audioInstances } = createMockHtmlAudioClass();

    window.AudioContext = MockAudioContext as unknown as typeof AudioContext;
    globalThis.Audio = MockAudio as unknown as typeof Audio;

    const engine = new SoundEngine();
    engine.playRoundStartBeep('work'); // 2 layered tones
    expect(ctxInstances[0].oscillatorsStarted).toBe(2);
    expect(audioInstances).toHaveLength(0);

    engine.setMuted(true);
    engine.playCountdownBeep(3);
    engine.playWorkoutCompleteBeep();
    expect(ctxInstances[0].oscillatorsStarted).toBe(2);
  });

  it('automatically falls back to HTMLAudioElement WAV playback when AudioContext is unavailable', () => {
    window.AudioContext = undefined as unknown as typeof AudioContext;
    const { MockAudio, instances: audioInstances } = createMockHtmlAudioClass();
    globalThis.Audio = MockAudio as unknown as typeof Audio;

    const engine = new SoundEngine();
    engine.playCountdownBeep(1);

    expect(audioInstances.length).toBeGreaterThan(0);
    expect(audioInstances[0].src.startsWith('data:audio/wav;base64,')).toBe(true);
    expect(audioInstances[0].play).toHaveBeenCalledTimes(1);
  });

  it('falls back to HTMLAudioElement WAV playback when AudioContext stays stuck suspended', async () => {
    vi.useFakeTimers();

    const { MockAudioContext } = createMockAudioContextClass('suspended', 'suspended');
    const { MockAudio, instances: audioInstances } = createMockHtmlAudioClass();

    window.AudioContext = MockAudioContext as unknown as typeof AudioContext;
    globalThis.Audio = MockAudio as unknown as typeof Audio;

    const engine = new SoundEngine();
    engine.playWorkoutCompleteBeep();

    await vi.runAllTimersAsync();

    expect(audioInstances.length).toBeGreaterThan(0);
    expect(audioInstances[0].play).toHaveBeenCalledTimes(1);
    expect(audioInstances[0].src.startsWith('data:audio/wav;base64,')).toBe(true);
  });
});

describe('ActiveTimerRunner Synchronous Start Beep & Wake Lock Recovery', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    container.remove();
  });

  it('fires initial round-start beep synchronously on Start tap without double-firing and re-acquires Wake Lock on visibility return', async () => {
    const unlockSpy = vi.spyOn(soundEngine, 'unlock').mockImplementation(() => {});
    const roundStartSpy = vi.spyOn(soundEngine, 'playRoundStartBeep').mockImplementation(() => {});

    const releaseMock = vi.fn(() => Promise.resolve());
    const requestWakeLockMock = vi.fn(() => Promise.resolve({ release: releaseMock }));
    Object.defineProperty(navigator, 'wakeLock', {
      value: { request: requestWakeLockMock },
      configurable: true,
    });

    const timer: SimpleTimerConfig = {
      id: 'simple-audio-test',
      name: 'Quick Hold',
      kind: 'simple',
      durationSec: 30,
      prepSec: 5,
      createdAt: Date.now(),
    };

    const root = ReactDOM.createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(ActiveTimerRunner, {
          timer,
          onWorkoutFinished: vi.fn(),
        })
      );
    });

    const startBtn = container.querySelector('.workout-digits-touch') as HTMLButtonElement;
    expect(startBtn).not.toBeNull();

    await act(async () => {
      startBtn.click();
    });

    expect(unlockSpy).toHaveBeenCalledTimes(1);
    // Fired once synchronously on click for the initial 'prep' phase — NOT doubled by useEffect
    expect(roundStartSpy).toHaveBeenCalledTimes(1);
    expect(roundStartSpy).toHaveBeenCalledWith('prep');
    expect(requestWakeLockMock).toHaveBeenCalledTimes(1);

    // Simulate returning to app from background
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(requestWakeLockMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      root.unmount();
    });
  });
});
