/**
 * lyricsService.ts
 * Fetches lyrics from lyrics.ovh with lrclib.net fallback.
 * Results are cached in sessionStorage so we never re-fetch the same track.
 */

const LYRICS_OVH_BASE = 'https://api.lyrics.ovh/v1';
const LRCLIB_BASE = 'https://lrclib.net/api/get';

function cleanMetadata(artist: string, title: string) {
  const cleanArtist = artist.split(/,|feat\.|ft\.|&|x\s/i)[0].trim();
  const cleanTitle = title
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/\s*\[.*?\]\s*/g, ' ')
    .replace(/\s*-\s*(remaster(ed)?|single|radio edit|live|acoustic|deluxe).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { cleanArtist, cleanTitle };
}

export async function fetchLyrics(artist: string, title: string): Promise<string | null> {
  const { cleanArtist, cleanTitle } = cleanMetadata(artist, title);
  if (!cleanArtist || !cleanTitle) return null;

  const cacheKey = `lyrics:${cleanArtist}:${cleanTitle}`.toLowerCase();
  try {
    const cached = sessionStorage.getItem(cacheKey);
    if (cached !== null) {
      return cached === 'NONE' ? null : cached;
    }
  } catch {
    // sessionStorage may be unavailable in restricted contexts
  }

  let networkError = false;

  // 1. Primary: api.lyrics.ovh
  try {
    const url = `${LYRICS_OVH_BASE}/${encodeURIComponent(cleanArtist)}/${encodeURIComponent(cleanTitle)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const json = await res.json();
      if (json?.lyrics && json.lyrics.trim().length > 0) {
        const text = json.lyrics.trim();
        try { sessionStorage.setItem(cacheKey, text); } catch {}
        return text;
      }
    }
  } catch {
    networkError = true;
  }

  // 2. Fallback: lrclib.net
  try {
    const url = `${LRCLIB_BASE}?artist_name=${encodeURIComponent(cleanArtist)}&track_name=${encodeURIComponent(cleanTitle)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const json = await res.json();
      const plain = json?.plainLyrics?.trim();
      if (plain) {
        try { sessionStorage.setItem(cacheKey, plain); } catch {}
        return plain;
      }
    }
  } catch {
    networkError = true;
  }

  if (!networkError) {
    try { sessionStorage.setItem(cacheKey, 'NONE'); } catch {}
  }
  return null;
}
