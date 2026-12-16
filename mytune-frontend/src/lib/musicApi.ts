import { getCustomApiBase } from './offlineCache';

export interface Track {
  id: string;
  title: string;
  artist: string;
  cover_url: string;
  preview_url: string;
  lyrics?: string;
  duration?: number;
  source?: 'audius' | 'itunes' | 'youtube' | 'custom';
}

const AUDIUS_BASE = 'https://api.audius.co/v1';
const AUDIUS_APP = 'MyTune';
const DEFAULT_COVER = './icon.png';
const MAX_TRACK_DURATION_SEC = 359; // strictly under 6 minutes
const JUNK_TITLE_RE = /\b(jukebox|non[- ]?stop|1\s*hour|2\s*hour|full\s*album|audio\s*jukebox|back\s*to\s*back|mega\s*mix|mashup\s*mix)\b/i;

export function isValidSongTrack(track: { title?: string; duration?: number }): boolean {
  if (typeof track.duration === 'number' && track.duration >= MAX_TRACK_DURATION_SEC) {
    return false;
  }
  if (track.title && JUNK_TITLE_RE.test(track.title)) {
    return false;
  }
  return true;
}

function mapAudiusTrack(item: any): Track | null {
  if (!item?.id || !item?.title || item?.is_streamable === false) return null;
  const duration = typeof item.duration === 'number' ? item.duration : undefined;
  const title = String(item.title).trim();
  if (!isValidSongTrack({ title, duration })) return null;

  const cover =
    item.artwork?.['480x480'] ||
    item.artwork?.['1000x1000'] ||
    item.artwork?.['150x150'] ||
    DEFAULT_COVER;

  return {
    id: `audius-${item.id}`,
    title,
    artist: String(item.user?.name || item.user?.handle || 'Independent Artist').trim(),
    cover_url: cover,
    preview_url: `${AUDIUS_BASE}/tracks/${encodeURIComponent(item.id)}/stream?app_name=${AUDIUS_APP}`,
    duration,
    source: 'audius',
  };
}

function mapITunesTrack(item: any): Track | null {
  const id = String(item?.trackId || '');
  const cover = item?.artworkUrl100?.replace('100x100bb', '600x600bb') || '';
  const preview = item?.previewUrl || '';
  if (!id || !cover || !preview) return null;
  const title = String(item.trackName || 'Unknown Track').trim();
  const duration = typeof item.trackTimeMillis === 'number' ? Math.round(item.trackTimeMillis / 1000) : 30;
  if (!isValidSongTrack({ title, duration })) return null;

  return {
    id,
    title,
    artist: String(item.artistName || 'Unknown Artist').trim(),
    cover_url: cover,
    preview_url: preview,
    duration,
    source: 'itunes',
  };
}

function dedupeTracks(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const t of tracks) {
    if (!seen.has(t.id)) {
      seen.add(t.id);
      out.push(t);
    }
  }
  return out;
}

export async function fetchAudiusTrending(genre?: string, limit = 20): Promise<Track[]> {
  try {
    const params = new URLSearchParams({
      limit: String(limit),
      app_name: AUDIUS_APP,
    });
    if (genre && genre !== 'Trending') {
      params.set('genre', genre);
    }
    const res = await fetch(`${AUDIUS_BASE}/tracks/trending?${params.toString()}`, {
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const json = await res.json();
    const mapped = (json?.data || []).map(mapAudiusTrack).filter((t: Track | null): t is Track => Boolean(t));
    return dedupeTracks(mapped);
  } catch {
    return [];
  }
}

export async function searchAudiusTracks(query: string, limit = 20): Promise<Track[]> {
  if (!query.trim()) return [];
  try {
    const params = new URLSearchParams({
      query: query.trim(),
      limit: String(limit),
      app_name: AUDIUS_APP,
    });
    const res = await fetch(`${AUDIUS_BASE}/tracks/search?${params.toString()}`, {
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const json = await res.json();
    const mapped = (json?.data || []).map(mapAudiusTrack).filter((t: Track | null): t is Track => Boolean(t));
    return dedupeTracks(mapped);
  } catch {
    return [];
  }
}

export async function searchITunesTracks(query: string, limit = 20): Promise<Track[]> {
  if (!query.trim()) return [];
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query.trim())}&limit=${limit}&media=music`,
      { signal: AbortSignal.timeout(7000) }
    );
    if (!res.ok) return [];
    const data = await res.json();
    const mapped = (data?.results || []).map(mapITunesTrack).filter((t: Track | null): t is Track => Boolean(t));
    return dedupeTracks(mapped);
  } catch {
    return [];
  }
}

export async function searchYouTubeMusic(query: string): Promise<Track[]> {
  if (!query.trim()) return [];
  try {
    const apiBase = getCustomApiBase();
    const res = await fetch(
      `${apiBase}/api/stream?mode=search&q=${encodeURIComponent(query.trim())}`,
      { signal: AbortSignal.timeout(7000) }
    );
    if (!res.ok) return [];
    const data = await res.json();
    const mapped: Track[] = [];
    for (const item of data?.tracks || []) {
      if (!item?.videoId || !item?.title) continue;
      const title = String(item.title).trim();
      const duration = typeof item.duration === 'number' ? item.duration : undefined;
      if (!isValidSongTrack({ title, duration })) continue;
      mapped.push({
        id: `yt-${item.videoId}`,
        title,
        artist: String(item.artist || 'YouTube Music').trim(),
        cover_url: item.cover_url || `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`,
        preview_url: '',
        duration,
        source: 'youtube',
      });
    }
    return dedupeTracks(mapped);
  } catch {
    return [];
  }
}

export async function fetchDiscoverTracks(favoriteSinger: string): Promise<Track[]> {
  const singerQuery = favoriteSinger?.trim() || 'pop';
  const [ytSinger, itunesSinger, audiusSinger, audiusTrending] = await Promise.all([
    searchYouTubeMusic(`${singerQuery} song`),
    searchITunesTracks(singerQuery, 15),
    searchAudiusTracks(singerQuery, 8),
    fetchAudiusTrending(undefined, 8),
  ]);

  // Prioritize tracks matching the user's favorite singer across all languages (YouTube + iTunes + Audius)
  const singerPool = dedupeTracks([...ytSinger, ...itunesSinger, ...audiusSinger]).sort(() => 0.5 - Math.random());
  const mixed = dedupeTracks([...singerPool, ...audiusTrending]);
  return mixed;
}

export async function searchAllMusic(query: string): Promise<Track[]> {
  const [ytTracks, itunesTracks, audiusTracks] = await Promise.all([
    searchYouTubeMusic(query),
    searchITunesTracks(query, 15),
    searchAudiusTracks(query, 10),
  ]);
  return dedupeTracks([...ytTracks, ...itunesTracks, ...audiusTracks]);
}
