import * as instaDirectPkg from 'instagram-url-direct';

const APIFY_ACTOR_ID = 'shu8hvrXbJbY3Eb9W';

function getInstagramDirectFn() {
  return (
    instaDirectPkg.instagramGetUrl ||
    instaDirectPkg.default?.instagramGetUrl ||
    (typeof instaDirectPkg.default === 'function' ? instaDirectPkg.default : null)
  );
}

const CANONICAL_IG_PATH_RE = /\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i;

function normalizeInstagramCanonical(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const match = parsed.pathname.match(CANONICAL_IG_PATH_RE);
    if (match) {
      const kind = match[1].toLowerCase() === 'reels' ? 'reel' : match[1].toLowerCase();
      return `https://www.instagram.com/${kind}/${match[2]}/`;
    }
    return urlStr;
  } catch {
    return urlStr;
  }
}

function extractCanonicalFromLocation(location, baseUrl) {
  if (!location) return null;
  let resolved;
  try {
    resolved = new URL(location, baseUrl);
  } catch {
    return null;
  }

  // Handle Instagram redirecting share URLs through /accounts/login/?next=...
  const nextParam = resolved.searchParams.get('next');
  if (nextParam) {
    try {
      const decoded = decodeURIComponent(nextParam);
      const nextFull = decoded.startsWith('http') ? decoded : `https://www.instagram.com${decoded}`;
      if (CANONICAL_IG_PATH_RE.test(nextFull)) {
        return normalizeInstagramCanonical(nextFull);
      }
    } catch {
      // Ignore malformed next param
    }
  }

  if (CANONICAL_IG_PATH_RE.test(resolved.pathname)) {
    return normalizeInstagramCanonical(resolved.toString());
  }

  return resolved.toString();
}

/**
 * Resolves Instagram /share/... and instagr.am short links into canonical
 * /reel/<id>/ or /p/<id>/ URLs so Apify does not fail with invalid_input_url.
 */
async function resolveInstagramUrl(rawUrl) {
  let cleanUrl = rawUrl.trim();
  try {
    const parsed = new URL(cleanUrl);
    if (parsed.hostname === 'instagr.am' || parsed.hostname === 'www.instagr.am') {
      parsed.hostname = 'www.instagram.com';
    }
    if (CANONICAL_IG_PATH_RE.test(parsed.pathname)) {
      return normalizeInstagramCanonical(parsed.toString());
    }
    cleanUrl = parsed.toString();
  } catch {
    return cleanUrl;
  }

  const userAgents = [
    'curl/8.5.0',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  ];

  for (const ua of userAgents) {
    let current = cleanUrl;
    for (let hop = 0; hop < 5; hop++) {
      try {
        const res = await fetch(current, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(8000),
          headers: {
            'User-Agent': ua,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
        });

        const loc = res.headers.get('location');
        if (loc) {
          const nextUrl = extractCanonicalFromLocation(loc, current);
          if (nextUrl && CANONICAL_IG_PATH_RE.test(nextUrl)) {
            return normalizeInstagramCanonical(nextUrl);
          }
          if (nextUrl && nextUrl !== current) {
            current = nextUrl;
            continue;
          }
        }

        if (res.ok) {
          const html = await res.text().catch(() => '');
          const canonicalMatch =
            html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
            html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i) ||
            html.match(/https:\/\/(?:www\.)?instagram\.com\/(?:reel|reels|p|tv)\/[A-Za-z0-9_-]+/i);
          const candidate = canonicalMatch?.[1] || canonicalMatch?.[0];
          if (candidate && CANONICAL_IG_PATH_RE.test(candidate)) {
            return normalizeInstagramCanonical(candidate);
          }
        }
        break;
      } catch {
        break;
      }
    }
  }

  return cleanUrl;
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
        signal: AbortSignal.timeout(25000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Referer: 'https://www.instagram.com/',
        },
      });
      if (!upstream.ok) {
        return res.status(upstream.status).json({ error: 'Failed to fetch Instagram media stream' });
      }

      const contentType = upstream.headers.get('content-type') || 'video/mp4';
      const contentLength = upstream.headers.get('content-length');
      res.setHeader('Content-Type', contentType);
      if (contentLength) {
        res.setHeader('Content-Length', contentLength);
      }

      if (upstream.body && typeof upstream.body.getReader === 'function') {
        res.status(200);
        const reader = upstream.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) res.write(Buffer.from(value));
        }
        return res.end();
      }

      const buf = Buffer.from(await upstream.arrayBuffer());
      return res.status(200).send(buf);
    } catch (err) {
      if (!res.headersSent) {
        return res.status(500).json({ error: err?.message || 'Media proxy error' });
      }
      return res.end();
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

  const rawInputUrl = typeof body?.url === 'string' ? body.url.trim() : '';
  const urlMatch = rawInputUrl.match(/https?:\/\/[^\s]+/i);
  const rawInstaUrl = urlMatch ? urlMatch[0] : rawInputUrl;

  if (!rawInstaUrl || (!rawInstaUrl.includes('instagram.com') && !rawInstaUrl.includes('instagr.am'))) {
    return res.status(400).json({ error: 'Please provide a valid Instagram URL' });
  }

  const resolvedInstaUrl = await resolveInstagramUrl(rawInstaUrl);

  const customToken = typeof body?.apifyToken === 'string' ? body.apifyToken.trim() : '';
  const envToken = (process.env.APIFY_TOKEN || '').trim();
  const candidateTokens = [...new Set([customToken, envToken].filter(Boolean))];

  let apifyAuthFailedOnly = candidateTokens.length === 0;
  let lastApifyError = '';
  let lastApifyStatus = null;

  // 1. Try Apify actor shu8hvrXbJbY3Eb9W across candidate tokens (custom token first, then server APIFY_TOKEN)
  for (let i = 0; i < candidateTokens.length; i++) {
    const token = candidateTokens[i];
    const isCustomAttempt = Boolean(customToken) && i === 0;
    try {
      const input = {
        resultsType: 'posts',
        directUrls: [resolvedInstaUrl],
        resultsLimit: 1,
        addParentData: false,
      };
      const endpoint = `https://api.apify.com/v2/acts/${APIFY_ACTOR_ID}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}&timeout=35`;
      const apifyRes = await fetch(endpoint, {
        method: 'POST',
        signal: AbortSignal.timeout(40000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });

      if (apifyRes.ok) {
        apifyAuthFailedOnly = false;
        const items = await apifyRes.json();
        if (Array.isArray(items) && items.length > 0) {
          const item = items[0];
          const videoUrl =
            item.videoUrl ||
            item.audioUrl ||
            item.childPosts?.find((p) => p?.videoUrl)?.videoUrl ||
            null;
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
              resolvedUrl: resolvedInstaUrl,
              usedServerFallback: Boolean(customToken && envToken && !isCustomAttempt),
            });
          }
          if (item.errorDescription || item.error) {
            lastApifyError = item.errorDescription || item.error;
          }
        }
        // Actor ran cleanly with this valid token; don't re-run actor on next token for the same result
        break;
      } else {
        lastApifyStatus = apifyRes.status;
        if (apifyRes.status === 401 || apifyRes.status === 402 || apifyRes.status === 403) {
          apifyAuthFailedOnly = i === candidateTokens.length - 1;
          continue; // Try server fallback token if available
        }
        break;
      }
    } catch (err) {
      lastApifyError = err?.message || 'Apify connection failed';
      break;
    }
  }

  // 2. Fallback: free instagram-url-direct extractor
  try {
    const instagramGetUrl = getInstagramDirectFn();
    if (instagramGetUrl) {
      const urlsToTry = [...new Set([resolvedInstaUrl, rawInstaUrl])];
      for (const targetUrl of urlsToTry) {
        try {
          const direct = await instagramGetUrl(targetUrl);
          const videoDetail =
            direct?.media_details?.find((m) => m?.type === 'video' && m?.url) ||
            direct?.media_details?.[0];
          const videoUrl = videoDetail?.url || direct?.url_list?.[0] || null;
          if (videoUrl) {
            return res.status(200).json({
              videoUrl,
              coverUrl: videoDetail?.thumbnail || null,
              suggestedTitle:
                direct?.post_info?.caption?.split('\n')?.[0]?.replace(/#\S+/g, '')?.trim()?.slice(0, 60) || '',
              suggestedArtist: direct?.post_info?.owner_username || direct?.post_info?.owner_fullname || '',
              proxyPath: `/api/insta?mediaUrl=${encodeURIComponent(videoUrl)}`,
              resolvedUrl: resolvedInstaUrl,
            });
          }
        } catch {
          // Try next URL variant
        }
      }
    }
  } catch {
    // Both extractors failed
  }

  if (apifyAuthFailedOnly || (!lastApifyError && (lastApifyStatus === 401 || lastApifyStatus === 402 || lastApifyStatus === 403))) {
    return res.status(401).json({
      error: 'Apify token is invalid or out of credits (401). Clear any custom token in the modal or update APIFY_TOKEN in Vercel.',
    });
  }

  const detail = lastApifyError ? ` (${lastApifyError})` : '';
  return res.status(404).json({
    error: `Could not extract audio from this Instagram link${detail}. Make sure the Reel is public or try Upload.`,
  });
}
