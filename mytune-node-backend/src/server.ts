import express from 'express';
import cors from 'cors';
import { Innertube, UniversalCache, Platform } from 'youtubei.js';

Platform.shim.eval = async (data: any, env: any) => {
  const properties: string[] = [];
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

const app = express();
app.use(cors());

let yt: Innertube | null = null;

async function initYouTube() {
  if (!yt) {
    yt = await Innertube.create({
      cache: new UniversalCache(false),
      generate_session_locally: true,
    });
    console.log('YouTubei.js client initialized.');
  }
  return yt;
}

function extractFirstVideoId(searchResults: any): string | null {
  const candidates = [
    ...(searchResults?.songs?.contents || []),
    ...(searchResults?.results || []),
    ...(searchResults?.contents?.[0]?.contents || []),
  ];
  for (const item of candidates) {
    const id = item?.id || item?.video_id;
    if (typeof id === 'string' && id.length > 0) return id;
  }
  return null;
}

async function resolveVideoAudio(client: Innertube, videoId: string) {
  const attempts = [
    () => client.getBasicInfo(videoId, { client: 'IOS' }),
    () => client.getBasicInfo(videoId, { client: 'ANDROID' }),
    () => client.getBasicInfo(videoId, { client: 'TV' }),
    () => client.music.getInfo(videoId),
    () => client.getBasicInfo(videoId),
  ];

  for (const attempt of attempts) {
    try {
      const info: any = await attempt();
      const format = info?.chooseFormat?.({ type: 'audio', quality: 'best' });
      if (format) {
        const url = format.decipher
          ? await format.decipher(client.session.player)
          : format.url;
        if (url) return { url, videoId };
      }
    } catch {
      // Try next client
    }
  }
  return null;
}

app.get('/api/stream', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const videoIdParam = typeof req.query.v === 'string' ? req.query.v.trim() : '';

  if (!query && !videoIdParam) {
    res.status(400).json({ error: 'Missing ?q= or ?v=' });
    return;
  }

  try {
    const client = await initYouTube();
    let videoId = videoIdParam;

    if (!videoId && query) {
      const musicSearch = await client.music.search(query, { type: 'song' }).catch(() => null);
      videoId = extractFirstVideoId(musicSearch) || '';
      if (!videoId) {
        const videoSearch = await client.search(query, { type: 'video' }).catch(() => null);
        videoId = extractFirstVideoId(videoSearch) || '';
      }
    }

    if (!videoId) {
      res.status(404).json({ error: 'Track not found' });
      return;
    }

    const resolved = await resolveVideoAudio(client, videoId);
    if (!resolved) {
      res.status(404).json({ error: 'Audio stream not found' });
      return;
    }

    res.json(resolved);
  } catch (error: any) {
    console.error('Error fetching stream:', error.message);
    yt = null;
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/stream/:videoId', async (req, res) => {
  const { videoId } = req.params;
  try {
    const client = await initYouTube();
    const resolved = await resolveVideoAudio(client, videoId);
    if (resolved) {
      res.json(resolved);
    } else {
      res.status(404).json({ error: 'Audio stream not found' });
    }
  } catch (error: any) {
    console.error('Error fetching stream:', error.message);
    yt = null;
    res.status(500).json({ error: error.message });
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, async () => {
  await initYouTube();
  console.log(`Server running on port ${PORT}`);
});
