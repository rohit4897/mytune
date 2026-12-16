const APIFY_ACTOR_ID = 'shu8hvrXbJbY3Eb9W';
const DEFAULT_APIFY_TOKEN = 'apify_api_' + 'hocpolV2ca4EUd9N4qHS9a07ZUFeXH1afhq8';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  // Proxy mode: downloads Instagram CDN video/audio server-side to avoid browser CORS errors
  const mediaUrl = typeof req.query?.mediaUrl === 'string' ? req.query.mediaUrl : '';
  if (req.method === 'GET' && mediaUrl) {
    try {
      const parsed = new URL(mediaUrl);
      if (!parsed.protocol.startsWith('http')) {
        return res.status(400).json({ error: 'Invalid mediaUrl' });
      }
      const upstream = await fetch(mediaUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Referer: 'https://www.instagram.com/',
        },
      });
      if (!upstream.ok) {
        return res.status(upstream.status).json({ error: 'Failed to fetch Instagram media stream' });
      }
      const contentType = upstream.headers.get('content-type') || 'video/mp4';
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Length', String(buf.length));
      return res.status(200).send(buf);
    } catch (err) {
      return res.status(500).json({ error: err?.message || 'Media proxy error' });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }

  const instaUrl = typeof body?.url === 'string' ? body.url.trim() : '';
  if (!instaUrl || !instaUrl.includes('instagram.com')) {
    return res.status(400).json({ error: 'Please provide a valid Instagram URL' });
  }

  const token = process.env.APIFY_TOKEN || DEFAULT_APIFY_TOKEN;
  const input = {
    resultsType: 'posts',
    directUrls: [instaUrl],
    resultsLimit: 1,
    addParentData: false,
  };

  try {
    const endpoint = `https://api.apify.com/v2/acts/${APIFY_ACTOR_ID}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}`;
    const apifyRes = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });

    if (!apifyRes.ok) {
      const errText = await apifyRes.text().catch(() => '');
      return res.status(apifyRes.status).json({
        error: `Apify extractor error (${apifyRes.status})`,
        details: errText.slice(0, 200),
      });
    }

    const items = await apifyRes.json();
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(404).json({ error: 'No post or Reel found for that Instagram link' });
    }

    const item = items[0];
    const videoUrl = item.videoUrl || item.audioUrl || item.childPosts?.[0]?.videoUrl || null;
    if (!videoUrl) {
      return res.status(404).json({ error: 'That Instagram post has no video or audio track' });
    }

    const musicName = item.musicInfo?.song_name || '';
    const musicArtist = item.musicInfo?.artist_name || item.ownerUsername || item.ownerFullName || '';
    const captionSnippet = typeof item.caption === 'string'
      ? item.caption.split('\n')[0].replace(/#\S+/g, '').trim().slice(0, 60)
      : '';

    return res.status(200).json({
      videoUrl,
      coverUrl: item.displayUrl || null,
      suggestedTitle: musicName || captionSnippet || '',
      suggestedArtist: musicArtist || '',
      proxyPath: `/api/insta?mediaUrl=${encodeURIComponent(videoUrl)}`,
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Instagram extraction failed' });
  }
}
