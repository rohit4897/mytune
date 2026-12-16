import { createContext, useContext, useState, useRef, useEffect, useCallback, ReactNode } from 'react';
import toast from 'react-hot-toast';
import { resolveAudioSource, type AudioResolution } from '../lib/offlineCache';
import { fetchLyricsData, type LyricLine } from '../lib/lyricsService';
import type { Track } from '../lib/musicApi';

export type { Track };

interface PlayerContextType {
  currentTrack: Track | null;
  queue: Track[];
  queueIndex: number;
  isPlaying: boolean;
  progress: number;
  duration: number;
  repeatMode: 'off' | 'all' | 'one';
  isShuffle: boolean;
  lyrics: string | null;
  syncedLyrics: LyricLine[] | null;
  lyricsLoading: boolean;
  sleepTimerEndsAt: number | null;
  sleepOnTrackEnd: boolean;
  playTrack: (track: Track) => void;
  playQueue: (tracks: Track[], startIndex?: number) => void;
  loadQueue: (tracks: Track[], startIndex?: number) => void;
  addToQueue: (track: Track) => void;
  insertNext: (tracks: Track[]) => void;
  jumpToQueueIndex: (index: number) => void;
  removeFromQueue: (index: number) => void;
  setSleepTimer: (mode: number | 'track_end' | null) => void;
  pause: () => void;
  resume: () => void;
  toggle: () => void;
  next: (forceSkip?: boolean) => void;
  prev: () => void;
  seek: (time: number) => void;
  toggleRepeatMode: () => void;
  toggleShuffle: () => void;
}

const PlayerContext = createContext<PlayerContextType | undefined>(undefined);

function shuffleRemaining(tracks: Track[], keepIndex: number): Track[] {
  const current = tracks[keepIndex];
  const rest = tracks.filter((_, i) => i !== keepIndex);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return current ? [current, ...rest] : rest;
}

function notifyNativeAudio(action: 'play' | 'stop', track?: Track, url?: string) {
  import('@capacitor/core')
    .then(({ Capacitor }) => {
      if (!Capacitor.isNativePlatform()) return;
      return import('../lib/BackgroundAudio').then(({ BackgroundAudio }) => {
        if (action === 'play' && track && url) {
          return BackgroundAudio.play({ url, title: track.title, artist: track.artist });
        }
        return BackgroundAudio.stop();
      });
    })
    .catch(() => {});
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [queue, setQueue] = useState<Track[]>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>('all');
  const [isShuffle, setIsShuffle] = useState(false);
  const [lyrics, setLyrics] = useState<string | null>(null);
  const [syncedLyrics, setSyncedLyrics] = useState<LyricLine[] | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [sleepTimerEndsAt, setSleepTimerEndsAt] = useState<number | null>(null);
  const [sleepOnTrackEnd, setSleepOnTrackEnd] = useState(false);

  // Refs for synchronous, StrictMode-safe state reads inside event handlers & callbacks
  const queueRef = useRef<Track[]>([]);
  const originalQueueRef = useRef<Track[]>([]);
  const queueIndexRef = useRef(0);
  const currentTrackRef = useRef<Track | null>(null);
  const repeatModeRef = useRef<'off' | 'all' | 'one'>('all');
  const isShuffleRef = useRef(false);
  const sleepOnTrackEndRef = useRef(false);
  const sleepTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playPromiseRef = useRef<Promise<void> | null>(null);
  const pendingTrackRef = useRef<string | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);
  const playSessionIdRef = useRef(0);
  const rampFrameRef = useRef<number | null>(null);
  const resolutionRef = useRef<AudioResolution | null>(null);
  const fallbackStageRef = useRef<'primary' | 'proxy' | 'preview' | 'exhausted'>('primary');
  const silentCtxRef = useRef<AudioContext | null>(null);

  const cancelRamp = useCallback(() => {
    if (rampFrameRef.current !== null) {
      cancelAnimationFrame(rampFrameRef.current);
      rampFrameRef.current = null;
    }
  }, []);

  const syncQueue = useCallback((nextQueue: Track[], nextOriginal: Track[], nextIndex: number, nextTrack: Track | null) => {
    queueRef.current = nextQueue;
    originalQueueRef.current = nextOriginal;
    queueIndexRef.current = nextIndex;
    currentTrackRef.current = nextTrack;
    setQueue(nextQueue);
    setQueueIndex(nextIndex);
    setCurrentTrack(nextTrack);
  }, []);

  // ── Set up the single <audio> element + keep-alive ───────────────
  useEffect(() => {
    const audio = new Audio();
    audio.setAttribute('playsinline', '');
    audio.preload = 'metadata';
    audioRef.current = audio;

    // Screen Wake Lock: keeps screen/audio awake when active
    let wakeLock: WakeLockSentinel | null = null;
    const acquireWakeLock = async () => {
      try {
        if ('wakeLock' in navigator && document.visibilityState === 'visible') {
          wakeLock = await (navigator as any).wakeLock.request('screen');
        }
      } catch {}
    };
    acquireWakeLock();

    const reacquire = () => {
      if (document.visibilityState === 'visible') {
        acquireWakeLock();
        if (silentCtxRef.current?.state === 'suspended') {
          silentCtxRef.current.resume().catch(() => {});
        }
      }
    };
    document.addEventListener('visibilitychange', reacquire);

    // Web Audio silent oscillator keeps background audio session alive on mobile browsers
    let silentOscillator: OscillatorNode | null = null;
    const startSilentAudio = () => {
      try {
        if (silentCtxRef.current) return;
        const ctx = new AudioContext();
        const gainNode = ctx.createGain();
        gainNode.gain.value = 0.00001;
        silentOscillator = ctx.createOscillator();
        silentOscillator.connect(gainNode);
        gainNode.connect(ctx.destination);
        silentOscillator.start();
        silentCtxRef.current = ctx;
      } catch {}
    };

    const onInteraction = () => {
      startSilentAudio();
      document.removeEventListener('touchstart', onInteraction);
      document.removeEventListener('click', onInteraction);
    };
    document.addEventListener('touchstart', onInteraction, { passive: true });
    document.addEventListener('click', onInteraction);

    return () => {
      if (sleepTimeoutRef.current) clearTimeout(sleepTimeoutRef.current);
      cancelRamp();
      wakeLock?.release().catch(() => {});
      document.removeEventListener('visibilitychange', reacquire);
      document.removeEventListener('touchstart', onInteraction);
      document.removeEventListener('click', onInteraction);
      try { silentOscillator?.stop(); } catch {}
      silentCtxRef.current?.close().catch(() => {});
      silentCtxRef.current = null;
      audio.pause();
      audio.removeAttribute('src');
    };
  }, [cancelRamp]);

  const startVolumeRamp = useCallback((sessionId: number) => {
    cancelRamp();
    const ramp = () => {
      const audio = audioRef.current;
      if (!audio || playSessionIdRef.current !== sessionId) return;
      if (audio.volume < 0.95) {
        audio.volume = Math.min(1, audio.volume + 0.12);
        rampFrameRef.current = requestAnimationFrame(ramp);
      } else {
        audio.volume = 1;
        rampFrameRef.current = null;
      }
    };
    rampFrameRef.current = requestAnimationFrame(ramp);
  }, [cancelRamp]);

  // ── Core playback: glitch-free track switch with automatic fallback ─
  const loadAndPlay = useCallback(async (track: Track) => {
    const audio = audioRef.current;
    if (!audio) return;

    const sessionId = ++playSessionIdRef.current;
    pendingTrackRef.current = track.id;
    loadedTrackIdRef.current = null;
    cancelRamp();
    setProgress(0);
    setDuration(0);

    if (playPromiseRef.current) {
      try { await playPromiseRef.current; } catch {}
    }
    if (pendingTrackRef.current !== track.id || playSessionIdRef.current !== sessionId) return;

    const resolved = await resolveAudioSource(track);
    if (pendingTrackRef.current !== track.id || playSessionIdRef.current !== sessionId) return;

    resolutionRef.current = resolved;
    fallbackStageRef.current = resolved.url === resolved.fallbackUrl ? 'preview' : 'primary';
    loadedTrackIdRef.current = track.id;

    notifyNativeAudio('play', track, resolved.url);

    if (silentCtxRef.current?.state === 'suspended') {
      silentCtxRef.current.resume().catch(() => {});
    }

    audio.volume = 0;
    audio.src = resolved.url;

    const p = audio.play();
    playPromiseRef.current = p;
    try {
      await p;
      if (playSessionIdRef.current === sessionId) {
        startVolumeRamp(sessionId);
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.error('Playback error', err);
      }
      if (audioRef.current && playSessionIdRef.current === sessionId) {
        audioRef.current.volume = 1;
      }
    }
  }, [cancelRamp, startVolumeRamp]);

  const loadOnly = useCallback(async (track: Track) => {
    const audio = audioRef.current;
    if (!audio) return;

    const sessionId = ++playSessionIdRef.current;
    pendingTrackRef.current = track.id;
    loadedTrackIdRef.current = null;
    cancelRamp();
    setProgress(0);
    setDuration(0);
    audio.pause();

    const resolved = await resolveAudioSource(track);
    if (pendingTrackRef.current !== track.id || playSessionIdRef.current !== sessionId) return;

    resolutionRef.current = resolved;
    fallbackStageRef.current = resolved.url === resolved.fallbackUrl ? 'preview' : 'primary';
    loadedTrackIdRef.current = track.id;
    audio.src = resolved.url;
    audio.volume = 1;
  }, [cancelRamp]);

  const pause = useCallback(() => {
    cancelRamp();
    audioRef.current?.pause();
    notifyNativeAudio('stop');
  }, [cancelRamp]);

  const resume = useCallback(async () => {
    const audio = audioRef.current;
    const track = currentTrackRef.current;
    if (!audio || !track) return;

    if (!audio.src || loadedTrackIdRef.current !== track.id || audio.error) {
      await loadAndPlay(track);
      return;
    }

    if (silentCtxRef.current?.state === 'suspended') {
      silentCtxRef.current.resume().catch(() => {});
    }
    notifyNativeAudio('play', track, audio.src);

    try {
      const p = audio.play();
      playPromiseRef.current = p;
      await p;
      audio.volume = 1;
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.error('Resume error', err);
        await loadAndPlay(track);
      }
    }
  }, [loadAndPlay]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || audio.paused) {
      resume();
    } else {
      pause();
    }
  }, [pause, resume]);

  const seek = useCallback((time: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const max = Number.isFinite(audio.duration) ? audio.duration : time;
    const clamped = Math.max(0, Math.min(time, max));
    audio.currentTime = clamped;
    setProgress(clamped);
    if ('mediaSession' in navigator && typeof navigator.mediaSession.setPositionState === 'function' && Number.isFinite(audio.duration) && audio.duration > 0) {
      try {
        navigator.mediaSession.setPositionState({
          duration: audio.duration,
          playbackRate: audio.playbackRate || 1,
          position: clamped,
        });
      } catch {}
    }
  }, []);

  // ── Queue management ─────────────────────────────────────────────
  const loadQueue = useCallback((tracks: Track[], startIndex = 0) => {
    if (!tracks.length) return;
    const safeIdx = Math.max(0, Math.min(startIndex, tracks.length - 1));
    const track = tracks[safeIdx];
    syncQueue(tracks, tracks, safeIdx, track);
    loadOnly(track);
  }, [loadOnly, syncQueue]);

  const playQueue = useCallback((tracks: Track[], startIndex = 0) => {
    if (!tracks.length) return;
    const safeIdx = Math.max(0, Math.min(startIndex, tracks.length - 1));
    if (isShuffleRef.current) {
      const shuffled = shuffleRemaining(tracks, safeIdx);
      const track = shuffled[0];
      syncQueue(shuffled, tracks, 0, track);
      loadAndPlay(track);
    } else {
      const track = tracks[safeIdx];
      syncQueue(tracks, tracks, safeIdx, track);
      loadAndPlay(track);
    }
  }, [loadAndPlay, syncQueue]);

  const playTrack = useCallback((track: Track) => {
    syncQueue([track], [track], 0, track);
    loadAndPlay(track);
  }, [loadAndPlay, syncQueue]);

  const addToQueue = useCallback((track: Track) => {
    const hasCurrent = Boolean(currentTrackRef.current);
    const nextOriginal = originalQueueRef.current.some(t => t.id === track.id)
      ? originalQueueRef.current
      : [...originalQueueRef.current, track];
    const nextQueue = queueRef.current.some(t => t.id === track.id)
      ? queueRef.current
      : [...queueRef.current, track];

    if (!hasCurrent && nextQueue.length > 0) {
      syncQueue(nextQueue, nextOriginal, 0, nextQueue[0]);
      loadOnly(nextQueue[0]);
    } else {
      syncQueue(nextQueue, nextOriginal, queueIndexRef.current, currentTrackRef.current);
    }
  }, [loadOnly, syncQueue]);

  const insertNext = useCallback((tracks: Track[]) => {
    if (!tracks.length) return;
    const existingIds = new Set(queueRef.current.map(t => t.id));
    const uniqueNew = tracks.filter(t => !existingIds.has(t.id));
    if (!uniqueNew.length) return;

    const idx = queueIndexRef.current;
    const nextQueue = [...queueRef.current];
    nextQueue.splice(idx + 1, 0, ...uniqueNew);

    const origIdx = originalQueueRef.current.findIndex(t => t.id === currentTrackRef.current?.id);
    const nextOriginal = [...originalQueueRef.current];
    nextOriginal.splice((origIdx >= 0 ? origIdx : idx) + 1, 0, ...uniqueNew);

    syncQueue(nextQueue, nextOriginal, idx, currentTrackRef.current);
  }, [syncQueue]);

  const next = useCallback((forceSkip = true) => {
    const q = queueRef.current;
    if (!q.length) return;
    const idx = queueIndexRef.current;

    if (!forceSkip && repeatModeRef.current === 'off' && idx >= q.length - 1) {
      pause();
      return;
    }

    const ni = idx < q.length - 1 ? idx + 1 : 0;
    const track = q[ni];
    if (!track) return;
    syncQueue(q, originalQueueRef.current, ni, track);
    loadAndPlay(track);
  }, [loadAndPlay, pause, syncQueue]);

  const prev = useCallback(() => {
    const currentTime = audioRef.current?.currentTime || 0;
    if (currentTime > 3) {
      seek(0);
      return;
    }
    const q = queueRef.current;
    if (!q.length) return;
    const idx = queueIndexRef.current;
    const pi = idx > 0 ? idx - 1 : q.length - 1;
    const track = q[pi];
    if (!track) return;
    syncQueue(q, originalQueueRef.current, pi, track);
    loadAndPlay(track);
  }, [loadAndPlay, seek, syncQueue]);

  const toggleRepeatMode = useCallback(() => {
    const nextMode = repeatModeRef.current === 'off' ? 'all' : repeatModeRef.current === 'all' ? 'one' : 'off';
    repeatModeRef.current = nextMode;
    setRepeatMode(nextMode);
  }, []);

  const jumpToQueueIndex = useCallback((index: number) => {
    const q = queueRef.current;
    if (index < 0 || index >= q.length) return;
    const track = q[index];
    syncQueue(q, originalQueueRef.current, index, track);
    loadAndPlay(track);
  }, [loadAndPlay, syncQueue]);

  const removeFromQueue = useCallback((index: number) => {
    const q = queueRef.current;
    if (index < 0 || index >= q.length) return;
    const removed = q[index];
    const nextQueue = q.filter((_, i) => i !== index);
    const nextOriginal = originalQueueRef.current.filter(t => t.id !== removed.id);
    const curIdx = queueIndexRef.current;

    if (nextQueue.length === 0) {
      pause();
      syncQueue([], [], 0, null);
      return;
    }

    if (index === curIdx) {
      const nextIdx = Math.min(index, nextQueue.length - 1);
      const nextTrack = nextQueue[nextIdx];
      syncQueue(nextQueue, nextOriginal, nextIdx, nextTrack);
      loadAndPlay(nextTrack);
    } else {
      const adjustedIdx = index < curIdx ? curIdx - 1 : curIdx;
      syncQueue(nextQueue, nextOriginal, adjustedIdx, currentTrackRef.current);
    }
  }, [loadAndPlay, pause, syncQueue]);

  const setSleepTimer = useCallback((mode: number | 'track_end' | null) => {
    if (sleepTimeoutRef.current) {
      clearTimeout(sleepTimeoutRef.current);
      sleepTimeoutRef.current = null;
    }
    sleepOnTrackEndRef.current = false;
    setSleepOnTrackEnd(false);
    setSleepTimerEndsAt(null);

    if (mode === null) {
      toast('Sleep timer off');
      return;
    }
    if (mode === 'track_end') {
      sleepOnTrackEndRef.current = true;
      setSleepOnTrackEnd(true);
      toast.success('Music will pause after this track');
      return;
    }

    const ms = mode * 60 * 1000;
    setSleepTimerEndsAt(Date.now() + ms);
    sleepTimeoutRef.current = setTimeout(() => {
      sleepTimeoutRef.current = null;
      setSleepTimerEndsAt(null);
      pause();
      toast('Sleep timer ended — sweet dreams 🌙');
    }, ms);
    toast.success(`Sleep timer set for ${mode} min 🌙`);
  }, [pause]);

  const toggleShuffle = useCallback(() => {
    const nextShuffle = !isShuffleRef.current;
    isShuffleRef.current = nextShuffle;
    setIsShuffle(nextShuffle);

    const cur = currentTrackRef.current;
    if (nextShuffle) {
      const curIdx = cur ? queueRef.current.findIndex(t => t.id === cur.id) : 0;
      const shuffled = shuffleRemaining(queueRef.current, Math.max(0, curIdx));
      syncQueue(shuffled, originalQueueRef.current, 0, cur);
    } else {
      const restored = originalQueueRef.current.length ? originalQueueRef.current : queueRef.current;
      const restoredIdx = cur ? Math.max(0, restored.findIndex(t => t.id === cur.id)) : 0;
      syncQueue(restored, restored, restoredIdx, cur);
    }
  }, [syncQueue]);

  // ── Audio event listeners (mounted once, uses refs) ──────────────
  const nextRef = useRef(next);
  const prevRef = useRef(prev);
  const pauseRef = useRef(pause);
  const resumeRef = useRef(resume);
  const seekRef = useRef(seek);

  useEffect(() => {
    nextRef.current = next;
    prevRef.current = prev;
    pauseRef.current = pause;
    resumeRef.current = resume;
    seekRef.current = seek;
  });

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handlePlay = () => {
      setIsPlaying(true);
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'playing';
      }
    };

    const handlePause = () => {
      setIsPlaying(false);
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'paused';
      }
    };

    const handleTimeUpdate = () => {
      setProgress(audio.currentTime);
    };

    const handleDurationChange = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
        if ('mediaSession' in navigator && typeof navigator.mediaSession.setPositionState === 'function') {
          try {
            navigator.mediaSession.setPositionState({
              duration: audio.duration,
              playbackRate: audio.playbackRate || 1,
              position: Math.min(audio.currentTime || 0, audio.duration),
            });
          } catch {}
        }
      }
    };

    const handleEnded = () => {
      if (sleepOnTrackEndRef.current) {
        sleepOnTrackEndRef.current = false;
        setSleepOnTrackEnd(false);
        pauseRef.current();
        toast('Sleep timer paused after track 🌙');
        return;
      }
      if (repeatModeRef.current === 'one') {
        audio.currentTime = 0;
        audio.play().catch(console.error);
      } else {
        nextRef.current(false);
      }
    };

    const handleError = () => {
      const resolved = resolutionRef.current;
      const track = currentTrackRef.current;
      if (!resolved || !track) return;

      // Try proxy fallback first if primary YouTube stream failed
      if (fallbackStageRef.current === 'primary' && resolved.proxyUrl) {
        fallbackStageRef.current = 'proxy';
        audio.src = resolved.proxyUrl;
        audio.volume = 1;
        audio.play().catch(() => {});
        return;
      }

      // Fall back to iTunes preview URL if full stream failed
      if (fallbackStageRef.current !== 'preview' && fallbackStageRef.current !== 'exhausted' && resolved.fallbackUrl) {
        fallbackStageRef.current = 'preview';
        audio.src = resolved.fallbackUrl;
        audio.volume = 1;
        audio.play().catch(() => {});
        return;
      }

      fallbackStageRef.current = 'exhausted';
      setIsPlaying(false);
      notifyNativeAudio('stop');
      toast.error('Unable to play this track right now');
    };

    audio.addEventListener('play', handlePlay);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('loadedmetadata', handleDurationChange);
    audio.addEventListener('durationchange', handleDurationChange);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('error', handleError);

    return () => {
      audio.removeEventListener('play', handlePlay);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('loadedmetadata', handleDurationChange);
      audio.removeEventListener('durationchange', handleDurationChange);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('error', handleError);
    };
  }, []);

  // ── Auto-fetch lyrics when track changes (race-condition safe) ───
  useEffect(() => {
    if (!currentTrack) {
      setLyrics(null);
      setSyncedLyrics(null);
      setLyricsLoading(false);
      return;
    }
    if (currentTrack.lyrics) {
      setLyrics(currentTrack.lyrics);
      setSyncedLyrics(null);
      setLyricsLoading(false);
      return;
    }

    let cancelled = false;
    setLyrics(null);
    setSyncedLyrics(null);
    setLyricsLoading(true);
    fetchLyricsData(currentTrack.artist, currentTrack.title)
      .then((res) => {
        if (!cancelled) {
          setLyrics(res.plain);
          setSyncedLyrics(res.synced);
        }
      })
      .finally(() => {
        if (!cancelled) setLyricsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id]);

  // ── MediaSession (lock screen & Bluetooth controls) ──────────────
  useEffect(() => {
    if (!currentTrack || !('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artist,
      artwork: currentTrack.cover_url
        ? [
            { src: currentTrack.cover_url, sizes: '512x512', type: 'image/jpeg' },
            { src: currentTrack.cover_url, sizes: '192x192', type: 'image/jpeg' },
          ]
        : [],
    });
    navigator.mediaSession.setActionHandler('play', () => resumeRef.current());
    navigator.mediaSession.setActionHandler('pause', () => pauseRef.current());
    navigator.mediaSession.setActionHandler('previoustrack', () => prevRef.current());
    navigator.mediaSession.setActionHandler('nexttrack', () => nextRef.current(true));
    navigator.mediaSession.setActionHandler('seekto', (d) => {
      if (d.seekTime != null) seekRef.current(d.seekTime);
    });
  }, [currentTrack]);

  return (
    <PlayerContext.Provider
      value={{
        currentTrack,
        queue,
        queueIndex,
        isPlaying,
        progress,
        duration,
        repeatMode,
        isShuffle,
        lyrics,
        syncedLyrics,
        lyricsLoading,
        sleepTimerEndsAt,
        sleepOnTrackEnd,
        playTrack,
        playQueue,
        loadQueue,
        addToQueue,
        insertNext,
        jumpToQueueIndex,
        removeFromQueue,
        setSleepTimer,
        pause,
        resume,
        toggle,
        next,
        prev,
        seek,
        toggleRepeatMode,
        toggleShuffle,
      }}
    >
      {children}
    </PlayerContext.Provider>
  );
}

export function usePlayer() {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used within a PlayerProvider');
  return ctx;
}
