import localforage from 'localforage';
import type { Track } from './musicApi';

const audioStore = localforage.createInstance({
  name: 'MyTune',
  storeName: 'audio_cache',
});

const metaStore = localforage.createInstance({
  name: 'MyTune',
  storeName: 'offline_tracks',
});

const DEFAULT_API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
const HOSTED_FALLBACK_API = 'https://mytune-gamma.vercel.app';
const objectUrlCache = new Map<string, string>();

export const CUSTOM_SERVER_KEY = 'mytune_custom_api_base';

export interface AudioResolution {
  url: string;
  fallbackUrl: string;
  proxyUrl?: string;
  isOfflineCached: boolean;
  isDirectFull: boolean;
}

export function getCustomApiBase(): string {
  try {
    const stored = (localStorage.getItem(CUSTOM_SERVER_KEY) || '').trim().replace(/\/$/, '');
    if (stored) return stored;
    if (DEFAULT_API_BASE) return DEFAULT_API_BASE;
    // On GitHub Pages or Capacitor native, relative /api/stream doesn't exist — use hosted Vercel API
    if (typeof window !== 'undefined') {
      const host = window.location.hostname;
      if (
        window.location.protocol === 'capacitor:' ||
        window.location.protocol === 'file:' ||
        host.endsWith('github.io')
      ) {
        return HOSTED_FALLBACK_API;
      }
    }
    return '';
  } catch {
    return DEFAULT_API_BASE;
  }
}

export function setCustomApiBase(url: string) {
  try {
    const cleaned = url.trim().replace(/\/$/, '');
    if (cleaned) localStorage.setItem(CUSTOM_SERVER_KEY, cleaned);
    else localStorage.removeItem(CUSTOM_SERVER_KEY);
  } catch {}
}

function isDirectFullStream(track: { id: string; preview_url: string; source?: string }): boolean {
  return (
    track.source === 'audius' ||
    track.source === 'custom' ||
    track.id.startsWith('audius-') ||
    track.id.startsWith('custom-') ||
    track.preview_url.includes('api.audius.co/') ||
    track.preview_url.includes('supabase.co/storage')
  );
}

function getApiUrl(path: string): string {
  return `${getCustomApiBase()}${path}`;
}

async function getBlobObjectUrl(trackId: string, blob: Blob): Promise<string> {
  const existing = objectUrlCache.get(trackId);
  if (existing) {
    return existing;
  }
  const url = URL.createObjectURL(blob);
  objectUrlCache.set(trackId, url);
  return url;
}

export const resolveAudioSource = async (track: {
  id: string;
  title: string;
  artist: string;
  preview_url: string;
  source?: string;
}): Promise<AudioResolution> => {
  try {
    const cachedBlob = await audioStore.getItem<Blob>(`audio_${track.id}`);
    if (cachedBlob) {
      const blobUrl = await getBlobObjectUrl(track.id, cachedBlob);
      return {
        url: blobUrl,
        fallbackUrl: track.preview_url,
        isOfflineCached: true,
        isDirectFull: true,
      };
    }

    // Audius, custom uploads, and Supabase storage already stream full-length directly
    if (isDirectFullStream(track)) {
      return {
        url: track.preview_url,
        fallbackUrl: track.preview_url,
        isOfflineCached: false,
        isDirectFull: true,
      };
    }

    // If user configured a Personal Stream Server (e.g. local mytune-node-backend), try resolving full MP3/M4A
    const apiBase = getCustomApiBase();
    const hasPersonalServer = Boolean(
      typeof localStorage !== 'undefined' && localStorage.getItem(CUSTOM_SERVER_KEY)?.trim()
    );
    if (hasPersonalServer && apiBase) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const searchRes = await fetch(
          `${apiBase}/api/stream?q=${encodeURIComponent(`${track.title} ${track.artist}`)}`,
          { signal: controller.signal }
        );
        if (searchRes.ok) {
          const data = await searchRes.json();
          if (data?.url) {
            return {
              url: data.url,
              fallbackUrl: track.preview_url,
              proxyUrl: data.videoId ? `${apiBase}/api/stream?v=${encodeURIComponent(data.videoId)}&proxy=1` : undefined,
              isOfflineCached: false,
              isDirectFull: true,
            };
          }
        }
      } catch {
        // Fall through to YouTube IFrame / preview fallback
      } finally {
        clearTimeout(timer);
      }
    }

    return {
      url: track.preview_url,
      fallbackUrl: track.preview_url,
      isOfflineCached: false,
      isDirectFull: false,
    };
  } catch (err) {
    console.error('Offline cache error:', err);
    return {
      url: track.preview_url,
      fallbackUrl: track.preview_url,
      isOfflineCached: false,
      isDirectFull: false,
    };
  }
};

const ytVideoIdCache = new Map<string, string[]>();

export const resolveYouTubeVideoIds = async (
  track: {
    id: string;
    title: string;
    artist: string;
  },
  includeAlternates = false
): Promise<string[]> => {
  const cached = ytVideoIdCache.get(track.id);
  if (cached && cached.length > 0 && (!includeAlternates || cached.length > 1)) {
    return cached;
  }

  // Instant 0ms path when the track already came from YouTube search
  if (track.id.startsWith('yt-') && track.id.length > 3 && !includeAlternates) {
    return [track.id.slice(3)];
  }

  const candidates: string[] = [];
  if (track.id.startsWith('yt-') && track.id.length > 3) {
    candidates.push(track.id.slice(3));
  }

  try {
    const res = await fetch(
      getApiUrl(`/api/stream?mode=search&q=${encodeURIComponent(`${track.title} ${track.artist}`)}`),
      { signal: AbortSignal.timeout(5500) }
    );
    if (res.ok) {
      const data = await res.json();
      for (const vid of data?.videoIds || []) {
        if (typeof vid === 'string' && !candidates.includes(vid)) {
          candidates.push(vid);
        }
      }
    }
  } catch {
    // Return any direct ID we had
  }

  if (candidates.length > 0) {
    ytVideoIdCache.set(track.id, candidates);
  }
  return candidates;
};

export const prefetchTrackSource = (track: Track | undefined) => {
  if (!track) return;
  if (isDirectFullStream(track) || track.id.startsWith('yt-')) return;
  if (ytVideoIdCache.has(track.id)) return;
  resolveYouTubeVideoIds(track).catch(() => {});
};

export const getCachedAudioUrl = async (track: {
  id: string;
  title: string;
  artist: string;
  preview_url: string;
  source?: string;
}): Promise<string> => {
  const resolved = await resolveAudioSource(track);
  return resolved.url;
};

export const listOfflineTracks = async (): Promise<Track[]> => {
  try {
    const tracks: Track[] = [];
    await metaStore.iterate<Track, void>((value) => {
      if (value?.id) tracks.push(value);
    });
    return tracks;
  } catch {
    return [];
  }
};

export const removeOfflineTrack = async (trackId: string): Promise<void> => {
  await Promise.all([
    audioStore.removeItem(`audio_${trackId}`),
    metaStore.removeItem(trackId),
  ]);
  const existingUrl = objectUrlCache.get(trackId);
  if (existingUrl) {
    URL.revokeObjectURL(existingUrl);
    objectUrlCache.delete(trackId);
  }
};

export const downloadAndCacheTrack = async (track: Track): Promise<'downloaded' | 'opened'> => {
  const resolved = await resolveAudioSource(track);
  const candidates = [resolved.url, resolved.proxyUrl, resolved.fallbackUrl].filter(
    (u): u is string => Boolean(u)
  );

  for (const candidateUrl of candidates) {
    try {
      const res = await fetch(candidateUrl);
      if (!res.ok) continue;
      const blob = await res.blob();
      if (!blob || blob.size === 0) continue;

      // Save audio blob & metadata in IndexedDB for offline playback
      await Promise.all([
        audioStore.setItem(`audio_${track.id}`, blob).catch(() => {}),
        metaStore.setItem(track.id, {
          id: track.id,
          title: track.title,
          artist: track.artist,
          cover_url: track.cover_url,
          preview_url: track.preview_url,
          duration: track.duration,
          source: track.source,
        }).catch(() => {}),
      ]);

      const ext = blob.type.includes('mp4') || blob.type.includes('m4a') ? 'm4a' : 'mp3';
      const objectUrl = await getBlobObjectUrl(track.id, blob);

      const safeName = `${track.title} - ${track.artist}`.replace(/[\\/:*?"<>|]/g, '').trim() || 'mytune-track';
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = `${safeName}.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return 'downloaded';
    } catch {
      // Try next candidate
    }
  }

  const fallback = resolved.fallbackUrl || resolved.url;
  if (fallback) {
    window.open(fallback, '_blank', 'noopener,noreferrer');
    return 'opened';
  }
  if (track.id.startsWith('yt-')) {
    window.open(`https://music.youtube.com/watch?v=${encodeURIComponent(track.id.slice(3))}`, '_blank', 'noopener,noreferrer');
    return 'opened';
  }
  throw new Error('No downloadable stream available for this track');
};
