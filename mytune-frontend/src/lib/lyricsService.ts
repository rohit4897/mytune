/**
 * lyricsService.ts
 * Fetches synced (LRC) & plain lyrics from lrclib.net and api.lyrics.ovh.
 * Automatically defaults non-English lyrics to English (with Romanized & Original options).
 * Results are cached in sessionStorage so we never re-fetch the same track.
 */

export interface LyricLine {
  time: number; // seconds
  text: string;
}

export interface LyricsResult {
  plain: string | null; // Default display (English when translated, else original)
  synced: LyricLine[] | null;
  originalPlain: string | null;
  originalSynced: LyricLine[] | null;
  romanizedPlain: string | null;
  romanizedSynced: LyricLine[] | null;
  detectedLang: string | null;
  isTranslated: boolean;
}

const LYRICS_OVH_BASE = 'https://api.lyrics.ovh/v1';
const LRCLIB_BASE = 'https://lrclib.net/api/get';
const TRANSLATE_BASE = 'https://translate.googleapis.com/translate_a/single';

// Matches non-Latin scripts (Indic, CJK, Hangul, Arabic, Cyrillic, Greek, Hebrew, Thai, etc.)
const NON_LATIN_RE = /[\u0370-\u03FF\u0400-\u052F\u0590-\u06FF\u0900-\u0D7F\u0E00-\u0E7F\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u4E00-\u9FFF\uAC00-\uD7AF]/;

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

async function translateBatch(
  lines: string[]
): Promise<{ translated: string[]; romanized: string[] | null; lang: string | null } | null> {
  if (lines.length === 0) return null;
  const joined = lines.join('\n');
  const url = `${TRANSLATE_BASE}?client=gtx&sl=auto&tl=en&dt=t&dt=rm&q=${encodeURIComponent(joined)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) return null;

  const data = await res.json();
  const rows = Array.isArray(data?.[0]) ? data[0] : [];
  const lang = typeof data?.[2] === 'string' ? data[2] : null;

  let translatedFull = '';
  const romanSegments: string[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    if (typeof row[0] === 'string') {
      translatedFull += row[0];
    } else if (row[0] === null && typeof row[3] === 'string') {
      romanSegments.push(row[3]);
    }
  }

  const translatedLines = translatedFull.split('\n').map((s) => s.trim());
  const romanFull = romanSegments.join('\n').trim();
  const romanLines = romanFull ? romanFull.split('\n').map((s) => s.trim()) : null;

  return {
    translated: translatedLines,
    romanized: romanLines,
    lang,
  };
}

async function convertLinesToEnglish(
  lines: string[]
): Promise<{ translated: string[]; romanized: string[] | null; lang: string | null } | null> {
  const MAX_BATCH_CHARS = 1200;
  const batches: string[][] = [];
  let current: string[] = [];
  let charCount = 0;

  for (const line of lines) {
    const lineLen = line.length + 1;
    if (current.length > 0 && (charCount + lineLen > MAX_BATCH_CHARS || current.length >= 25)) {
      batches.push(current);
      current = [];
      charCount = 0;
    }
    current.push(line);
    charCount += lineLen;
  }
  if (current.length > 0) batches.push(current);

  const allTranslated: string[] = [];
  const allRomanized: string[] = [];
  let hasAnyRoman = false;
  let detectedLang: string | null = null;

  for (const batch of batches) {
    const res = await translateBatch(batch);
    if (!res) return null;
    if (!detectedLang && res.lang) detectedLang = res.lang;

    for (let i = 0; i < batch.length; i++) {
      allTranslated.push(res.translated[i] || batch[i]);
      if (res.romanized && res.romanized.length === batch.length && res.romanized[i]) {
        allRomanized.push(res.romanized[i]);
        hasAnyRoman = true;
      } else if (res.romanized && res.romanized[i]) {
        allRomanized.push(res.romanized[i]);
        hasAnyRoman = true;
      } else {
        allRomanized.push(batch[i]);
      }
    }
  }

  return {
    translated: allTranslated,
    romanized: hasAnyRoman ? allRomanized : null,
    lang: detectedLang,
  };
}

async function localizeLyricsResult(originalPlain: string | null, originalSynced: LyricLine[] | null): Promise<LyricsResult> {
  const baseResult: LyricsResult = {
    plain: originalPlain,
    synced: originalSynced,
    originalPlain,
    originalSynced,
    romanizedPlain: null,
    romanizedSynced: null,
    detectedLang: 'en',
    isTranslated: false,
  };

  const sampleText = originalPlain || originalSynced?.map((l) => l.text).join('\n') || '';
  if (!sampleText.trim()) return baseResult;

  // Fast check: detect non-Latin script (Telugu, Hindi, Tamil, Korean, Japanese, etc.)
  const hasNonLatin = NON_LATIN_RE.test(sampleText);
  if (!hasNonLatin) {
    // Quick check on first 200 chars to detect non-English Latin lyrics (e.g. Spanish/French/Romanized)
    try {
      const probe = await translateBatch(sampleText.split('\n').filter(Boolean).slice(0, 4));
      if (!probe?.lang || probe.lang === 'en') {
        return baseResult;
      }
    } catch {
      return baseResult;
    }
  }

  try {
    if (originalSynced && originalSynced.length > 0) {
      const converted = await convertLinesToEnglish(originalSynced.map((l) => l.text));
      if (converted && converted.lang !== 'en') {
        const syncedEn: LyricLine[] = originalSynced.map((line, i) => ({
          time: line.time,
          text: converted.translated[i] || line.text,
        }));
        const syncedRom: LyricLine[] | null = converted.romanized
          ? originalSynced.map((line, i) => ({
              time: line.time,
              text: converted.romanized![i] || line.text,
            }))
          : null;
        return {
          plain: syncedEn.map((l) => l.text).join('\n'),
          synced: syncedEn,
          originalPlain,
          originalSynced,
          romanizedPlain: syncedRom ? syncedRom.map((l) => l.text).join('\n') : null,
          romanizedSynced: syncedRom,
          detectedLang: converted.lang,
          isTranslated: true,
        };
      }
    } else if (originalPlain) {
      const plainLines = originalPlain.split('\n');
      const nonEmptyIdx: number[] = [];
      const nonEmptyLines: string[] = [];
      plainLines.forEach((line, i) => {
        if (line.trim()) {
          nonEmptyIdx.push(i);
          nonEmptyLines.push(line.trim());
        }
      });

      const converted = await convertLinesToEnglish(nonEmptyLines);
      if (converted && converted.lang !== 'en') {
        const enOut = [...plainLines];
        const romOut = converted.romanized ? [...plainLines] : null;
        nonEmptyIdx.forEach((origIdx, k) => {
          enOut[origIdx] = converted.translated[k] || plainLines[origIdx];
          if (romOut && converted.romanized) {
            romOut[origIdx] = converted.romanized[k] || plainLines[origIdx];
          }
        });
        return {
          plain: enOut.join('\n'),
          synced: null,
          originalPlain,
          originalSynced: null,
          romanizedPlain: romOut ? romOut.join('\n') : null,
          romanizedSynced: null,
          detectedLang: converted.lang,
          isTranslated: true,
        };
      }
    }
  } catch {
    // Graceful fallback to original lyrics if translation endpoint fails
  }

  return baseResult;
}

export async function fetchLyricsData(artist: string, title: string): Promise<LyricsResult> {
  const { cleanArtist, cleanTitle } = cleanMetadata(artist, title);
  if (!cleanArtist || !cleanTitle) {
    return {
      plain: null,
      synced: null,
      originalPlain: null,
      originalSynced: null,
      romanizedPlain: null,
      romanizedSynced: null,
      detectedLang: null,
      isTranslated: false,
    };
  }

  const cacheKey = `lyrics_v3:${cleanArtist}:${cleanTitle}`.toLowerCase();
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
      const originalSynced = json?.syncedLyrics ? parseLrc(json.syncedLyrics) : null;
      const originalPlain = json?.plainLyrics?.trim() || (originalSynced ? originalSynced.map((l) => l.text).join('\n') : null);
      if (originalPlain || originalSynced) {
        const result = await localizeLyricsResult(originalPlain, originalSynced);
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
        const result = await localizeLyricsResult(json.lyrics.trim(), null);
        try { sessionStorage.setItem(cacheKey, JSON.stringify(result)); } catch {}
        return result;
      }
    }
  } catch {
    networkError = true;
  }

  const empty: LyricsResult = {
    plain: null,
    synced: null,
    originalPlain: null,
    originalSynced: null,
    romanizedPlain: null,
    romanizedSynced: null,
    detectedLang: null,
    isTranslated: false,
  };
  if (!networkError) {
    try { sessionStorage.setItem(cacheKey, JSON.stringify(empty)); } catch {}
  }
  return empty;
}

export async function fetchLyrics(artist: string, title: string): Promise<string | null> {
  const res = await fetchLyricsData(artist, title);
  return res.plain;
}
