import localforage from 'localforage';

localforage.config({
  name: 'MyTune',
  storeName: 'audio_cache',
});

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
const objectUrlCache = new Map<string, string>();

export interface AudioResolution {
  url: string;
  fallbackUrl: string;
  proxyUrl?: string;
  isOfflineCached: boolean;
}

function isCustomOrDirectAudioTrack(track: { id: string; preview_url: string }): boolean {
  return (
    track.id.startsWith('custom-') ||
    track.preview_url.includes('supabase.co/storage')
  );
}

function getApiUrl(path: string): string {
  return `${API_BASE}${path}`;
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
}): Promise<AudioResolution> => {
  try {
    const cachedBlob = await localforage.getItem<Blob>(`audio_${track.id}`);
    if (cachedBlob) {
      const blobUrl = await getBlobObjectUrl(track.id, cachedBlob);
      return {
        url: blobUrl,
        fallbackUrl: track.preview_url,
        isOfflineCached: true,
      };
    }

    // Custom uploads / Instagram extractions already point to their full audio URL
    if (isCustomOrDirectAudioTrack(track)) {
      return {
        url: track.preview_url,
        fallbackUrl: track.preview_url,
        isOfflineCached: false,
      };
    }

    // Try serverless full-track stream endpoint
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const searchRes = await fetch(
        getApiUrl(`/api/stream?q=${encodeURIComponent(`${track.title} ${track.artist}`)}`),
        { signal: controller.signal }
      );
      if (searchRes.ok) {
        const data = await searchRes.json();
        if (data?.url) {
          return {
            url: data.url,
            fallbackUrl: track.preview_url,
            proxyUrl: data.videoId ? getApiUrl(`/api/stream?v=${encodeURIComponent(data.videoId)}&proxy=1`) : undefined,
            isOfflineCached: false,
          };
        }
      }
    } catch {
      // Fall back cleanly to preview URL when API is unavailable or slow
    } finally {
      clearTimeout(timer);
    }

    return {
      url: track.preview_url,
      fallbackUrl: track.preview_url,
      isOfflineCached: false,
    };
  } catch (err) {
    console.error('Offline cache error:', err);
    return {
      url: track.preview_url,
      fallbackUrl: track.preview_url,
      isOfflineCached: false,
    };
  }
};

export const getCachedAudioUrl = async (track: {
  id: string;
  title: string;
  artist: string;
  preview_url: string;
}): Promise<string> => {
  const resolved = await resolveAudioSource(track);
  return resolved.url;
};

export const downloadAndCacheTrack = async (track: {
  id: string;
  title: string;
  artist: string;
  preview_url: string;
}): Promise<'downloaded' | 'opened'> => {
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

      // Save in IndexedDB so future plays work offline
      await localforage.setItem(`audio_${track.id}`, blob).catch(() => {});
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

  // Last resort if CORS blocks blob fetch: open direct URL in new tab
  window.open(resolved.fallbackUrl || resolved.url, '_blank', 'noopener,noreferrer');
  return 'opened';
};
