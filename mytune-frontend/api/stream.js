import { Innertube, UniversalCache, Platform } from 'youtubei.js';

// Required in Vercel/serverless Node environments for signature & n-param deciphering
Platform.shim.eval = async (data, env) => {
  const properties = [];
  if (env?.n) {
    properties.push(`n: exportedVars.nFunction(${JSON.stringify(env.n)})`);
  }
  if (env?.sig) {
    properties.push(`sig: exportedVars.sigFunction(${JSON.stringify(env.sig)})`);
  }
  const script = typeof data === 'string' ? data : data.output;
  const code = `${script}\nreturn { ${properties.join(', ')} }`;
  return new Function(code)();
};

let yt = null;

async function getInnertube() {
  if (!yt) {
    yt = await Innertube.create({
      cache: new UniversalCache(false),
      generate_session_locally: true,
    });
  }
  return yt;
}

const MAX_SONG_DURATION_SEC = 359; // strictly under 6 minutes
const JUNK_TITLE_RE = /\b(jukebox|non[- ]?stop|1\s*hour|2\s*hour|full\s*album|audio\s*jukebox|back\s*to\s*back|mega\s*mix|mashup\s*mix)\b/i;

function extractSearchItems(searchResults, limit = 10) {
  const candidates = [
    ...(searchResults?.songs?.contents || []),
    ...(searchResults?.results || []),
    ...(searchResults?.contents?.[0]?.contents || []),
  ];
  const seen = new Set();
  const items = [];
  for (const item of candidates) {
    const id = item?.id || item?.video_id;
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue;

    const title =
      (typeof item?.title === 'string' ? item.title : item?.title?.text) ||
      item?.name ||
      'Unknown Track';
    const titleStr = String(title).trim();
    const duration = typeof item?.duration?.seconds === 'number' ? item.duration.seconds : undefined;

    // Exclude 6+ minute videos (jukeboxes, compilations, full albums)
    if (duration !== undefined && duration >= MAX_SONG_DURATION_SEC) continue;
    if (JUNK_TITLE_RE.test(titleStr)) continue;

    seen.add(id);
    const artist =
      (Array.isArray(item?.artists) && item.artists.map((a) => a?.name).filter(Boolean).join(', ')) ||
      item?.author?.name ||
      'YouTube Music';
    const thumbs = item?.thumbnails || item?.thumbnail?.contents || [];
    const rawThumb = thumbs[thumbs.length - 1]?.url || thumbs[0]?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

    items.push({
      videoId: id,
      title: titleStr,
      artist: String(artist).trim(),
      cover_url: rawThumb,
      duration,
    });
    if (items.length >= limit) break;
  }
  return items;
}

function extractFirstVideoId(searchResults) {
  return extractSearchItems(searchResults, 1)[0]?.videoId || null;
}

function pickBestAudioFormat(info) {
  const streamingData = info?.streaming_data;
  if (!streamingData) return null;

  const adaptiveFormats = streamingData.adaptive_formats || [];
  const audioOnly = adaptiveFormats.filter((f) => f.has_audio && !f.has_video);

  // Prefer MP4/AAC (mp4a) because iOS Safari and Android WebViews play it reliably
  const mp4Audio = audioOnly
    .filter((f) => (f.mime_type || '').includes('audio/mp4'))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  if (mp4Audio) return mp4Audio;

  if (audioOnly.length > 0) {
    return audioOnly.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  }

  // Fallback to combined formats (e.g. mp4 itag 18) if adaptive audio isn't returned
  const combined = (streamingData.formats || []).filter((f) => f.has_audio);
  if (combined.length > 0) {
    return combined.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  }

  try {
    return info.chooseFormat({ type: 'audio', quality: 'best' });
  } catch {
    return null;
  }
}

async function resolveAudioUrl(client, videoId) {
  const attempts = [
    () => client.getBasicInfo(videoId, { client: 'IOS' }),
    () => client.getBasicInfo(videoId, { client: 'ANDROID' }),
    () => client.getBasicInfo(videoId, { client: 'TV' }),
    () => client.getBasicInfo(videoId, { client: 'TV_EMBEDDED' }),
    () => client.music.getInfo(videoId),
    () => client.getBasicInfo(videoId),
  ];

  let lastReason = 'No audio format found';

  for (const attempt of attempts) {
    try {
      const info = await attempt();
      const format = pickBestAudioFormat(info);
      if (format) {
        const url = format.decipher
          ? await format.decipher(client.session.player)
          : format.url;
        if (url) {
          return {
            url,
            mimeType: format.mime_type || 'audio/mp4',
          };
        }
      }
      if (info?.streaming_data?.hls_manifest_url) {
        return {
          url: info.streaming_data.hls_manifest_url,
          mimeType: 'application/x-mpegURL',
        };
      }
      if (info?.playability_status?.reason) {
        lastReason = info.playability_status.reason;
      }
    } catch (e) {
      lastReason = e?.message || lastReason;
    }
  }

  return { error: lastReason };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range,Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const videoIdParam = typeof req.query.v === 'string' ? req.query.v.trim() : '';
  const mode = typeof req.query.mode === 'string' ? req.query.mode.trim() : '';
  const shouldProxy = req.query.proxy === '1';

  if (!query && !videoIdParam) {
    return res.status(400).json({ error: 'Missing query param ?q= or ?v=' });
  }

  try {
    const client = await getInnertube();

    if (mode === 'search' && query) {
      let tracks = [];
      try {
        const musicRes = await client.music.search(query, { type: 'song' });
        tracks = extractSearchItems(musicRes, 10);
      } catch {
        tracks = [];
      }

      if (tracks.length < 5) {
        try {
          const videoRes = await client.search(`${query} audio`, { type: 'video' });
          const more = extractSearchItems(videoRes, 10);
          const seen = new Set(tracks.map((t) => t.videoId));
          for (const m of more) {
            if (!seen.has(m.videoId)) {
              seen.add(m.videoId);
              tracks.push(m);
            }
          }
        } catch {}
      }

      return res.status(200).json({
        tracks: tracks.slice(0, 12),
        videoIds: tracks.slice(0, 8).map((t) => t.videoId),
      });
    }

    let videoId = videoIdParam;

    if (!videoId && query) {
      let searchResults;
      try {
        searchResults = await client.music.search(query, { type: 'song' });
        videoId = extractFirstVideoId(searchResults);
      } catch {
        videoId = null;
      }

      if (!videoId) {
        const videoSearch = await client.search(query, { type: 'video' });
        videoId = extractFirstVideoId(videoSearch);
      }
    }

    if (!videoId) {
      return res.status(404).json({ error: 'Song not found on YouTube Music' });
    }

    const resolved = await resolveAudioUrl(client, videoId);
    if (!resolved?.url) {
      return res.status(404).json({ error: resolved?.error || 'No audio format found', videoId });
    }

    if (shouldProxy) {
      const upstreamHeaders = {};
      if (req.headers.range) {
        upstreamHeaders.Range = req.headers.range;
      }
      const upstream = await fetch(resolved.url, { headers: upstreamHeaders });
      if (!upstream.ok && upstream.status !== 206) {
        return res.status(upstream.status).json({ error: 'Upstream audio stream failed' });
      }
      res.status(upstream.status);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || resolved.mimeType);
      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      const buf = Buffer.from(await upstream.arrayBuffer());
      return res.send(buf);
    }

    res.status(200).json({
      url: resolved.url,
      videoId,
      mimeType: resolved.mimeType,
    });
  } catch (error) {
    console.error('API Error:', error?.message || error);
    yt = null;
    res.status(500).json({ error: error?.message || 'Failed to fetch audio stream' });
  }
}
