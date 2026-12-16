/**
 * lyricsService.ts
 * Fetches synced (LRC) & plain lyrics from lrclib.net and api.lyrics.ovh.
 * Results are cached in sessionStorage so we never re-fetch the same track.
 */

export interface LyricLine {
  time: number; // seconds
  text: string;
}

export interface LyricsResult {
  plain: string | null;
  synced: LyricLine[] | null;
}

const LYRICS_OVH_BASE = 'https://api.lyrics.ovh/v1';
const LRCLIB_BASE = 'https://lrclib.net/api/get';

function cleanMetadata(artist: string, title: string) {
  const cleanArtist = artist.replace(/^@/, '').split(/,|feat\.|ft\.|&|x\s/i)[0].trim();
  const cleanTitle = title
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/\s*\[.*?\]\s*/g, ' ')
    .replace(/\s*-\s*(remaster(ed)?|single|radio edit|live|acoustic|deluxe).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { cleanArtist, cleanTitle };
}

export function parseLrc(lrc: string): LyricLine[] | null {
  const lines: LyricLine[] = [];
  const regex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)/;
  for (const raw of lrc.split('\n')) {
    const match = raw.trim().match(regex);
    if (!match) continue;
    const min = Number(match[1]);
    const sec = Number(match[2]);
    const msStr = match[3] || '0';
    const ms = Number(msStr.padEnd(3, '0').slice(0, 3)) / 1000;
    const text = match[4].trim();
    if (text) {
      lines.push({ time: min * 60 + sec + ms, text });
    }
  }
  return lines.length > 0 ? lines.sort((a, b) => a.time - b.time) : null;
}

export async function fetchLyricsData(artist: string, title: string): Promise<LyricsResult> {
  const { cleanArtist, cleanTitle } = cleanMetadata(artist, title);
  if (!cleanArtist || !cleanTitle) return { plain: null, synced: null };

  const cacheKey = `lyrics_v2:${cleanArtist}:${cleanTitle}`.toLowerCase();
  try {
    const cached = sessionStorage.getItem(cacheKey);
    if (cached !== null) {
      return JSON.parse(cached) as LyricsResult;
    }
  } catch {}

  let networkError = false;

  // 1. Primary: lrclib.net (supports time-synced LRC + plain lyrics)
  try {
    const url = `${LRCLIB_BASE}?artist_name=${encodeURIComponent(cleanArtist)}&track_name=${encodeURIComponent(cleanTitle)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (res.ok) {
      const json = await res.json();
      const synced = json?.syncedLyrics ? parseLrc(json.syncedLyrics) : null;
      const plain = json?.plainLyrics?.trim() || (synced ? synced.map(l => l.text).join('\n') : null);
      if (plain || synced) {
        const result: LyricsResult = { plain, synced };
        try { sessionStorage.setItem(cacheKey, JSON.stringify(result)); } catch {}
        return result;
      }
    }
  } catch {
    networkError = true;
  }

  // 2. Fallback: api.lyrics.ovh (plain lyrics)
  try {
    const url = `${LYRICS_OVH_BASE}/${encodeURIComponent(cleanArtist)}/${encodeURIComponent(cleanTitle)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const json = await res.json();
      if (json?.lyrics && json.lyrics.trim().length > 0) {
        const result: LyricsResult = { plain: json.lyrics.trim(), synced: null };
        try { sessionStorage.setItem(cacheKey, JSON.stringify(result)); } catch {}
        return result;
      }
    }
  } catch {
    networkError = true;
  }

  const empty: LyricsResult = { plain: null, synced: null };
  if (!networkError) {
    try { sessionStorage.setItem(cacheKey, JSON.stringify(empty)); } catch {}
  }
  return empty;
}

export async function fetchLyrics(artist: string, title: string): Promise<string | null> {
  const res = await fetchLyricsData(artist, title);
  return res.plain;
}
