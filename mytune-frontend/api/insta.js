import * as instaDirectPkg from 'instagram-url-direct';

const APIFY_ACTOR_ID = 'shu8hvrXbJbY3Eb9W';

function getInstagramDirectFn() {
  return (
    instaDirectPkg.instagramGetUrl ||
    instaDirectPkg.default?.instagramGetUrl ||
    (typeof instaDirectPkg.default === 'function' ? instaDirectPkg.default : null)
  );
}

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

  const token = (typeof body?.apifyToken === 'string' && body.apifyToken.trim()) || process.env.APIFY_TOKEN || '';
  let apifyStatus = null;

  // 1. Try Apify actor shu8hvrXbJbY3Eb9W when an APIFY_TOKEN is configured
  if (token) {
    try {
      const input = {
        resultsType: 'posts',
        directUrls: [instaUrl],
        resultsLimit: 1,
        addParentData: false,
      };
      const endpoint = `https://api.apify.com/v2/acts/${APIFY_ACTOR_ID}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}`;
      const apifyRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });

      if (apifyRes.ok) {
        const items = await apifyRes.json();
        if (Array.isArray(items) && items.length > 0) {
          const item = items[0];
          const videoUrl = item.videoUrl || item.audioUrl || item.childPosts?.[0]?.videoUrl || null;
          if (videoUrl) {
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
          }
        }
      } else {
        apifyStatus = apifyRes.status;
      }
    } catch {
      // Fall through to free direct extractor
    }
  }

  // 2. Fallback: free instagram-url-direct extractor
  try {
    const instagramGetUrl = getInstagramDirectFn();
    if (instagramGetUrl) {
      const direct = await instagramGetUrl(instaUrl);
      const videoDetail = direct?.media_details?.find((m) => m?.type === 'video' && m?.url) || direct?.media_details?.[0];
      const videoUrl = videoDetail?.url || direct?.url_list?.[0] || null;
      if (videoUrl) {
        return res.status(200).json({
          videoUrl,
          coverUrl: videoDetail?.thumbnail || null,
          suggestedTitle: direct?.post_info?.caption?.split('\n')?.[0]?.replace(/#\S+/g, '')?.trim()?.slice(0, 60) || '',
          suggestedArtist: direct?.post_info?.owner_username || direct?.post_info?.owner_fullname || '',
          proxyPath: `/api/insta?mediaUrl=${encodeURIComponent(videoUrl)}`,
        });
      }
    }
  } catch {
    // Both extractors failed
  }

  if (!token || apifyStatus === 401 || apifyStatus === 402 || apifyStatus === 403) {
    return res.status(401).json({
      error: 'Apify token is missing or expired (401). Add a valid APIFY_TOKEN in Vercel → Settings → Environment Variables and redeploy.',
    });
  }

  return res.status(404).json({
    error: 'Could not extract audio from this Instagram link (it may be private or blocked). Try another Reel or use Upload.',
  });
}
