import type { Track } from '../context/PlayerContext';

export interface SharedPlaylistPayload {
  name: string;
  cover?: string | null;
  sharedBy: string;
  tracks: Track[];
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64: string): string {
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function encodeSharedPlaylist(payload: SharedPlaylistPayload): string {
  // Keep URL compact by excluding huge data: URL covers and limiting to 40 tracks
  const compactCover =
    payload.cover && payload.cover.startsWith('data:') ? 'og' : (payload.cover || null);

  const compact: SharedPlaylistPayload = {
    name: payload.name.slice(0, 60),
    cover: compactCover,
    sharedBy: payload.sharedBy.slice(0, 40),
    tracks: payload.tracks.slice(0, 40).map((t) => ({
      id: t.id,
      title: t.title,
      artist: t.artist,
      cover_url: t.cover_url,
      preview_url: t.preview_url,
      ...(t.duration ? { duration: t.duration } : {}),
      ...(t.source ? { source: t.source } : {}),
    })),
  };

  return toBase64Url(JSON.stringify(compact));
}

export function decodeSharedPlaylist(encoded: string): SharedPlaylistPayload | null {
  try {
    const json = fromBase64Url(encoded);
    const parsed = JSON.parse(json);
    if (!parsed?.name || !Array.isArray(parsed?.tracks)) return null;
    return parsed as SharedPlaylistPayload;
  } catch {
    return null;
  }
}

export function buildSharedPlaylistUrl(payload: SharedPlaylistPayload): string {
  const encoded = encodeSharedPlaylist(payload);
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}#/shared?d=${encoded}`;
}
