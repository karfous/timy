import { PhaseType } from '../types/timer';
import {
  SOUND_CUES,
  SoundCueId,
  ToneSpec,
  createSilentWavDataUri,
  synthesizeWavDataUri,
} from './wavSynthesizer';

interface NavigatorWithAudioSession extends Navigator {
  audioSession?: {
    type:
      | 'auto'
      | 'playback'
      | 'transient'
      | 'transient-solo'
      | 'ambient'
      | 'play-and-record';
  };
}

interface PooledAudioSlot {
  element: HTMLAudioElement;
  primed: boolean;
}

const HTML_AUDIO_POOL_SIZE = 2;
const RESUME_FALLBACK_TIMEOUT_MS = 80;
const WEB_AUDIO_LOOKAHEAD_SEC = 0.005;

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted: boolean = false;
  private cueDataUriCache = new Map<SoundCueId, string>();
  private silentWavUri: string | null = null;
  private htmlAudioPool: PooledAudioSlot[] = [];
  private htmlPoolCursor = 0;

  public setMuted(muted: boolean): void {
    this.muted = muted;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  /**
   * Call synchronously inside any user interaction (tap, click, keydown) to unlock
   * Web Audio API, configure iOS AudioSession playback mode (bypasses silent switch),
   * and prime the HTMLAudioElement fallback pool for Safari / Home Screen PWAs.
   */
  public unlock(): void {
    this.configureAudioSession();

    const ctx = this.getOrCreateContext();
    if (ctx) {
      const state = ctx.state as string;
      if (state !== 'running') {
        ctx.resume().catch(() => {});
      }
      // Synchronously start a 1-sample silent buffer inside the user gesture window.
      // Required by iOS WebKit / standalone Safari PWAs to fully unlock audio output.
      this.playSilentWebAudioPulse(ctx);
    }

    this.primeHtmlAudioPool();
  }

  /**
   * Attaches global first-gesture unlock listeners and visibilitychange recovery
   * so audio stays reliable across app switches and Safari interruptions.
   * Returns a cleanup function.
   */
  public initLifecycleListeners(): () => void {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return () => {};
    }

    const gestureEvents: Array<keyof WindowEventMap> = [
      'pointerdown',
      'touchstart',
      'click',
      'keydown',
    ];

    const isFullyUnlocked = (): boolean => {
      const ctxRunning = this.ctx !== null && (this.ctx.state as string) === 'running';
      const poolPrimed =
        this.htmlAudioPool.length > 0 && this.htmlAudioPool.every((slot) => slot.primed);
      return ctxRunning && poolPrimed;
    };

    const removeGestureListeners = () => {
      for (const evt of gestureEvents) {
        window.removeEventListener(evt, handleFirstGesture, true);
      }
    };

    const handleFirstGesture = () => {
      this.unlock();
      if (isFullyUnlocked()) {
        removeGestureListeners();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        this.recoverOnResume();
      }
    };

    for (const evt of gestureEvents) {
      window.addEventListener(evt, handleFirstGesture, {
        capture: true,
        passive: true,
      });
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      removeGestureListeners();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }

  /**
   * Plays a crisp short countdown beep at 5, 4, 3, 2, 1 seconds remaining before each new round/finish.
   */
  public playCountdownBeep(secondsRemaining: number): void {
    if (secondsRemaining < 1 || secondsRemaining > 5) return;
    const cue: SoundCueId = secondsRemaining === 1 ? 'countdownFinal' : 'countdown';
    this.playCue(cue);
  }

  /**
   * Plays a distinct transition tone when entering a new phase (Work, Break, Prep, or Simple).
   */
  public playRoundStartBeep(phaseType: PhaseType): void {
    if (phaseType === 'work' || phaseType === 'simple') {
      this.playCue('workStart');
    } else if (phaseType === 'break') {
      this.playCue('breakStart');
    } else {
      this.playCue('prepStart');
    }
  }

  /**
   * Plays celebratory 3-note ascending chime when workout completes.
   */
  public playWorkoutCompleteBeep(): void {
    this.playCue('workoutComplete');
  }

  private configureAudioSession(): void {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as NavigatorWithAudioSession;
    if (nav.audioSession) {
      try {
        // Bypasses the iPhone physical silent/mute switch on iOS 16.4+ Safari & PWAs
        nav.audioSession.type = 'playback';
      } catch {
        // Ignore if browser rejects audioSession mutation
      }
    }
  }

  private getOrCreateContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;

    if (this.ctx && (this.ctx.state as string) === 'closed') {
      this.ctx = null;
    }

    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx) {
        try {
          const ctx = new AudioCtx();
          ctx.onstatechange = () => {
            const state = ctx.state as string;
            if (state === 'interrupted') {
              // Safari enters 'interrupted' on notifications/app switches; attempt recovery when possible
              if (typeof document === 'undefined' || document.visibilityState === 'visible') {
                ctx.resume().catch(() => {});
              }
            }
          };
          this.ctx = ctx;
        } catch {
          return null;
        }
      }
    }

    return this.ctx;
  }

  private recoverOnResume(): void {
    this.configureAudioSession();
    const ctx = this.ctx;
    if (!ctx) return;

    const state = ctx.state as string;
    if (state === 'closed') {
      this.ctx = null;
      return;
    }
    if (state !== 'running') {
      ctx.resume().catch(() => {});
    }
  }

  private playSilentWebAudioPulse(ctx: AudioContext): void {
    try {
      if (typeof ctx.createBuffer !== 'function' || typeof ctx.createBufferSource !== 'function') {
        return;
      }
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.onended = () => {
        try {
          source.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      };
      source.start(0);
    } catch {
      // Ignore if context is not yet ready for buffer playback
    }
  }

  private getSilentWavUri(): string {
    if (!this.silentWavUri) {
      this.silentWavUri = createSilentWavDataUri(50);
    }
    return this.silentWavUri;
  }

  private getCueWavUri(cueId: SoundCueId): string {
    let uri = this.cueDataUriCache.get(cueId);
    if (!uri) {
      uri = synthesizeWavDataUri(SOUND_CUES[cueId]);
      this.cueDataUriCache.set(cueId, uri);
    }
    return uri;
  }

  private ensureHtmlAudioPool(): PooledAudioSlot[] {
    if (typeof Audio === 'undefined') return [];
    if (this.htmlAudioPool.length === 0) {
      for (let i = 0; i < HTML_AUDIO_POOL_SIZE; i++) {
        const el = new Audio();
        el.preload = 'auto';
        el.setAttribute('playsinline', '');
        el.setAttribute('webkit-playsinline', '');
        el.setAttribute('x-webkit-airplay', 'deny');
        this.htmlAudioPool.push({ element: el, primed: false });
      }
    }
    return this.htmlAudioPool;
  }

  private primeHtmlAudioPool(): void {
    const pool = this.ensureHtmlAudioPool();
    if (pool.length === 0) return;

    const silentUri = this.getSilentWavUri();
    for (const slot of pool) {
      if (slot.primed) continue;
      try {
        slot.element.src = silentUri;
        slot.element.volume = 1;
        slot.element.muted = false;
        const playPromise = slot.element.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise
            .then(() => {
              slot.primed = true;
              try {
                slot.element.pause();
                slot.element.currentTime = 0;
              } catch {
                // Ignore pause/reset errors
              }
            })
            .catch(() => {
              // Will retry on next user gesture
            });
        } else {
          slot.primed = true;
        }
      } catch {
        // Ignore in restricted environments
      }
    }
  }

  private playCue(cueId: SoundCueId): void {
    if (this.muted) return;
    this.configureAudioSession();

    const ctx = this.getOrCreateContext();
    if (!ctx) {
      this.playCueWithHtmlAudio(cueId);
      return;
    }

    const state = ctx.state as string;
    if (state === 'running') {
      const ok = this.playTonesWithWebAudio(ctx, SOUND_CUES[cueId]);
      if (!ok) {
        this.playCueWithHtmlAudio(cueId);
      }
      return;
    }

    // Context is 'suspended' or Safari 'interrupted': attempt resume with fast fallback
    // so the cue is never dropped or delayed noticeably.
    let handled = false;
    const fallbackTimer = setTimeout(() => {
      if (handled) return;
      handled = true;
      this.playCueWithHtmlAudio(cueId);
    }, RESUME_FALLBACK_TIMEOUT_MS);

    ctx
      .resume()
      .then(() => {
        if (handled) return;
        clearTimeout(fallbackTimer);
        handled = true;
        if ((ctx.state as string) === 'running') {
          const ok = this.playTonesWithWebAudio(ctx, SOUND_CUES[cueId]);
          if (!ok) {
            this.playCueWithHtmlAudio(cueId);
          }
        } else {
          this.playCueWithHtmlAudio(cueId);
        }
      })
      .catch(() => {
        if (handled) return;
        clearTimeout(fallbackTimer);
        handled = true;
        this.playCueWithHtmlAudio(cueId);
      });
  }

  private playTonesWithWebAudio(ctx: AudioContext, tones: ToneSpec[]): boolean {
    try {
      const baseTime = ctx.currentTime + WEB_AUDIO_LOOKAHEAD_SEC;

      for (const tone of tones) {
        const startTime = baseTime + (tone.delayMs ?? 0) / 1000;
        const durationSec = Math.max(0.02, tone.durationMs / 1000);
        const gainPeak = tone.gain ?? 0.36;

        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = tone.type ?? 'sine';
        osc.frequency.setValueAtTime(tone.freq, startTime);

        const attackSec = Math.min(0.012, durationSec * 0.25);
        gain.gain.setValueAtTime(0.0001, startTime);
        gain.gain.exponentialRampToValueAtTime(gainPeak, startTime + attackSec);
        gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.onended = () => {
          try {
            osc.disconnect();
            gain.disconnect();
          } catch {
            // Ignore cleanup errors
          }
        };

        osc.start(startTime);
        osc.stop(startTime + durationSec + 0.02);
      }

      return true;
    } catch {
      return false;
    }
  }

  private playCueWithHtmlAudio(cueId: SoundCueId): void {
    const pool = this.ensureHtmlAudioPool();
    if (pool.length === 0) return;

    const slot = pool[this.htmlPoolCursor % pool.length];
    this.htmlPoolCursor = (this.htmlPoolCursor + 1) % pool.length;

    try {
      const el = slot.element;
      el.pause();
      el.src = this.getCueWavUri(cueId);
      el.currentTime = 0;
      el.volume = 1;
      el.muted = false;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {});
      }
    } catch {
      // Ignore playback errors in restricted environments
    }
  }
}

export const soundEngine = new SoundEngine();
