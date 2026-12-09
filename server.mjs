import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { Readable } from 'node:stream';

const PORT = Number(process.env.PORT || 8080);
const ROOT = new URL('.', import.meta.url).pathname;
const PUBLIC = join(ROOT, 'public');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const CONSENT = 'CONSENT=YES+cb.20210328-17-p0.en+FX+667';
const FALLBACK_VERSION = '2.20261206.00.00';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

let web = { at: 0, version: FALLBACK_VERSION, visitorData: '' };
const searchCache = new Map();
const playerCache = new Map();

const text = (v) => v?.simpleText || (v?.runs || []).map((r) => r.text || '').join('') || '';
function between(source, start, end) {
  const a = source.indexOf(start);
  if (a < 0) return null;
  const b = source.indexOf(end, a + start.length);
  return b < 0 ? null : source.slice(a + start.length, b);
}

async function readWeb(fresh = false) {
  if (!fresh && web.visitorData && Date.now() - web.at < 12 * 60 * 60 * 1000) return web;
  const resp = await fetch('https://www.youtube.com/', {
    headers: { 'User-Agent': UA, Cookie: CONSENT },
    signal: AbortSignal.timeout(15000)
  });
  if (!resp.ok) throw new Error(`YouTube bootstrap failed: HTTP ${resp.status}`);
  const cookie = resp.headers.getSetCookie?.().map((c) => c.startsWith('__Secure-YEC=') && c.split(';')[0].slice(13)).find(Boolean);
  const html = await resp.text();
  const visitorData = cookie || between(html, '"VISITOR_DATA":"', '"') || '';
  const version = between(html, '"INNERTUBE_CLIENT_VERSION":"', '"') || between(html, '"INNERTUBE_CONTEXT_CLIENT_VERSION":"', '"') || FALLBACK_VERSION;
  if (!visitorData) throw new Error('YouTube did not return anonymous visitor data');
  web = { at: Date.now(), version, visitorData };
  return web;
}

async function youtube(endpoint, body, { client = 'WEB', fresh = false } = {}) {
  const w = await readWeb(fresh);
  const context = client === 'VISIONOS'
    ? {
        client: {
          clientName: 'VISIONOS',
          clientVersion: '1.02',
          deviceMake: 'Apple',
          deviceModel: 'RealityDevice17,1',
          userAgent: UA,
          osName: 'visionOS',
          osVersion: '26.5.23O471',
          hl: 'en',
          gl: 'US',
          visitorData: w.visitorData
        }
      }
    : {
        client: {
          clientName: 'WEB',
          clientVersion: w.version,
          platform: 'DESKTOP',
          originalUrl: 'https://www.youtube.com',
          visitorData: w.visitorData,
          hl: 'en',
          gl: 'US',
          timeZone: 'UTC',
          utcOffsetMinutes: 0
        },
        request: { useSsl: true },
        user: { lockedSafetyMode: false }
      };
  const headers = client === 'VISIONOS'
    ? {
        'User-Agent': UA,
        'Content-Type': 'application/json',
        'X-YouTube-Client-Name': '101',
        'X-YouTube-Client-Version': '1.02',
        'X-Goog-Visitor-Id': w.visitorData,
        Origin: 'https://www.youtube.com'
      }
    : {
        'User-Agent': UA,
        'Content-Type': 'application/json',
        Origin: 'https://www.youtube.com',
        'X-Origin': 'https://www.youtube.com',
        Referer: 'https://www.youtube.com/',
        'X-YouTube-Client-Name': '1',
        'X-YouTube-Client-Version': w.version,
        'X-Goog-Visitor-Id': w.visitorData,
        Cookie: CONSENT
      };
  const resp = await fetch(`https://www.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...body, context }),
    signal: AbortSignal.timeout(15000)
  });
  if (!resp.ok) {
    if (!fresh) return youtube(endpoint, body, { client, fresh: true });
    throw new Error(`YouTube ${endpoint} failed: HTTP ${resp.status}`);
  }
  return resp.json();
}

function collectRenderers(node, key, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectRenderers(item, key, out);
  } else if (node && typeof node === 'object') {
    if (node[key]) out.push(node[key]);
    for (const value of Object.values(node)) collectRenderers(value, key, out);
  }
  return out;
}

function firstContinuation(node) {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = firstContinuation(item);
      if (found) return found;
    }
  } else if (node && typeof node === 'object') {
    const token = node.continuationCommand?.token || node.continuationEndpoint?.continuationCommand?.token;
    if (token) return token;
    for (const value of Object.values(node)) {
      const found = firstContinuation(value);
      if (found) return found;
    }
  }
  return null;
}

function videoFromRenderer(v) {
  const id = v.videoId;
  if (!id) return null;
  const thumb = v.thumbnail?.thumbnails?.at(-1)?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  return {
    id,
    title: text(v.title),
    channel: text(v.ownerText) || text(v.longBylineText),
    channelId: v.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || null,
    duration: text(v.lengthText) || ((v.badges || []).some((b) => {
      const badge = b.metadataBadgeRenderer || {};
      return /live/i.test(String(badge.label || '')) || badge.style === 'BADGE_STYLE_TYPE_LIVE_NOW';
    }) || /watching/i.test(text(v.viewCountText)) ? 'LIVE' : ''),
    views: text(v.viewCountText),
    published: text(v.publishedTimeText),
    thumbnail: thumb.startsWith('//') ? `https:${thumb}` : thumb
  };
}

async function search(q, continuation = '') {
  const key = `${q}\n${continuation}`;
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.data;
  const body = continuation ? { continuation } : { query: q };
  const data = await youtube('search', body);
  const seen = new Set();
  const videos = [];
  for (const renderer of collectRenderers(data, 'videoRenderer')) {
    const item = videoFromRenderer(renderer);
    if (item && item.title && !seen.has(item.id)) {
      seen.add(item.id);
      videos.push(item);
    }
  }
  const result = { videos, continuation: firstContinuation(data) };
  searchCache.set(key, { at: Date.now(), data: result });
  return result;
}

function playableFormats(resp) {
  const s = resp.streamingData || {};
  return [...(s.formats || []), ...(s.adaptiveFormats || [])].filter((f) => f.url);
}

function pickAudioPlaylist(master) {
  const lines = master.split('\n');
  const audio = lines.filter((line) => line.startsWith('#EXT-X-MEDIA:') && line.includes('TYPE=AUDIO') && line.includes('URI="'));
  const preferred = audio.find((line) => line.includes('GROUP-ID="234"')) || audio[0];
  if (!preferred) return null;
  const match = preferred.match(/URI="([^"]+)"/);
  return match?.[1] || null;
}

function pickLowPlaylist(master) {
  const lines = master.split('\n');
  let best = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const url = lines[i + 1]?.trim();
    if (!url || url.startsWith('#')) continue;
    const bandwidth = Number(line.match(/BANDWIDTH=(\d+)/)?.[1] || Infinity);
    const height = Number(line.match(/RESOLUTION=\d+x(\d+)/)?.[1] || Infinity);
    const score = height <= 360 ? bandwidth / 4 : bandwidth;
    if (!best || score < best.score) best = { url, score, bandwidth, height };
  }
  return best?.url || null;
}

async function fetchText(url) {
  const resp = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
  if (!resp.ok) throw new Error(`playlist fetch failed: HTTP ${resp.status}`);
  return resp.text();
}

async function player(id, mode = 'auto') {
  const key = `${id}:${mode}`;
  const cached = playerCache.get(key);
  if (cached && Date.now() - cached.at < 30 * 60 * 1000) return cached.data;
  const resp = await youtube('player', { videoId: id, contentCheckOk: true, racyCheckOk: true }, { client: 'VISIONOS' });
  const status = resp.playabilityStatus || {};
  if (status.status !== 'OK') {
    const err = new Error(status.reason || `This video is not playable (${status.status || 'unknown'})`);
    err.statusCode = 422;
    throw err;
  }
  const hls = resp.streamingData?.hlsManifestUrl;
  if (!hls) {
    const progressive = playableFormats(resp).find((f) => /video\/mp4/.test(f.mimeType || '') && /avc1/.test(f.mimeType || '') && !f.videoOnly);
    if (!progressive) {
      const err = new Error('No browser-playable stream was returned for this video');
      err.statusCode = 422;
      throw err;
    }
    const result = directResult(resp, progressive);
    playerCache.set(key, { at: Date.now(), data: result });
    return result;
  }

  let source = hls;
  let selected = 'Adaptive HLS';
  if (mode !== 'auto') {
    try {
      const master = await fetchText(hls);
      if (mode === 'audio') {
        source = pickAudioPlaylist(master) || hls;
        selected = source === hls ? 'Adaptive HLS' : 'Audio only';
      } else if (mode === 'low') {
        source = pickLowPlaylist(master) || hls;
        selected = source === hls ? 'Adaptive HLS' : 'Low data';
      }
    } catch {
      selected = 'Adaptive HLS';
    }
  }
  const details = resp.videoDetails || {};
  const result = {
    id,
    title: details.title || '',
    author: details.author || '',
    lengthSeconds: Number(details.lengthSeconds || 0),
    thumbnail: details.thumbnail?.thumbnails?.at(-1)?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    source: `/hls.m3u8?u=${encodeTarget(source)}`,
    selected
  };
  playerCache.set(key, { at: Date.now(), data: result });
  return result;
}

function directResult(resp, format) {
  const details = resp.videoDetails || {};
  return {
    id: details.videoId,
    title: details.title || '',
    author: details.author || '',
    lengthSeconds: Number(details.lengthSeconds || 0),
    thumbnail: details.thumbnail?.thumbnails?.at(-1)?.url || `https://i.ytimg.com/vi/${details.videoId}/hqdefault.jpg`,
    source: `/hls.m3u8?u=${encodeTarget(format.url)}`,
    selected: 'Progressive MP4'
  };
}

function encodeTarget(url) {
  return Buffer.from(url, 'utf8').toString('base64url');
}

function decodeTarget(encoded) {
  try {
    const url = new URL(Buffer.from(encoded, 'base64url').toString('utf8'));
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || !(host === 'googlevideo.com' || host.endsWith('.googlevideo.com') || host === 'youtube.com' || host.endsWith('.youtube.com'))) return null;
    return url;
  } catch {
    return null;
  }
}

function proxyUrl(url) {
  return `/hls.m3u8?u=${encodeTarget(url.href)}`;
}

function rewriteManifest(manifest, base) {
  return manifest.split('\n').map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_, uri) => {
        try {
          return `URI="${proxyUrl(new URL(uri, base))}"`;
        } catch {
          return `URI="${uri}"`;
        }
      });
    }
    try {
      return proxyUrl(new URL(trimmed, base));
    } catch {
      return line;
    }
  }).join('\n');
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

async function proxyMedia(req, res, url) {
  const encoded = url.searchParams.get('u') || '';
  const target = decodeTarget(encoded);
  if (!target) return sendJson(res, 400, { error: 'Invalid media URL' });
  const headers = { 'User-Agent': UA };
  if (req.headers.range) headers.Range = req.headers.range;
  let upstream;
  try {
    upstream = await fetch(target, { headers, redirect: 'follow', signal: AbortSignal.timeout(30000) });
  } catch {
    return sendJson(res, 502, { error: 'Media server did not answer' });
  }
  if (!upstream.ok) {
    return sendJson(res, upstream.status, { error: `Media server returned HTTP ${upstream.status}` });
  }
  const type = upstream.headers.get('content-type') || '';
  const looksManifest = type.includes('mpegurl') || type.includes('m3u') || target.pathname.includes('/manifest/') || /\.m3u8($|\?)/i.test(target.pathname);
  if (looksManifest) {
    const body = rewriteManifest(await upstream.text(), target);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.apple.mpegurl',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(body);
  }
  const responseHeaders = {
    'Content-Type': type || 'application/octet-stream',
    'Cache-Control': 'private, max-age=3600',
    'Access-Control-Allow-Origin': '*'
  };
  for (const name of ['content-length', 'content-range', 'accept-ranges']) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders[name] = value;
  }
  res.writeHead(upstream.status, responseHeaders);
  if (!upstream.body) return res.end();
  Readable.fromWeb(upstream.body).pipe(res);
}

async function serveStatic(req, res, pathname) {
  let file = normalize(join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (file !== PUBLIC && !file.startsWith(`${PUBLIC}/`)) return sendJson(res, 403, { error: 'Forbidden' });
  try {
    const body = await readFile(file);
    const type = MIME[extname(file)] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': body.length,
      'Cache-Control': ['.html', '.css', '.js', '.webmanifest'].includes(extname(file)) ? 'no-cache' : 'public, max-age=86400'
    });
    res.end(body);
  } catch {
    if (!extname(pathname)) {
      const body = await readFile(join(PUBLIC, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(body);
    }
    sendJson(res, 404, { error: 'Not found' });
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const host = req.headers.host || 'localhost';
    if (host.startsWith('127.0.0.1')) {
      res.writeHead(308, { Location: `http://localhost:${PORT}${req.url || '/'}` });
      return res.end();
    }
    const url = new URL(req.url || '/', `http://${host}`);
    if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true });
    if (url.pathname === '/api/search') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return sendJson(res, 400, { error: 'Missing q' });
      return sendJson(res, 200, await search(q, url.searchParams.get('page') || ''));
    }
    const playerMatch = url.pathname.match(/^\/api\/player\/([a-zA-Z0-9_-]{11})$/);
    if (playerMatch) {
      const mode = ['audio', 'low', 'auto'].includes(url.searchParams.get('mode')) ? url.searchParams.get('mode') : 'auto';
      return sendJson(res, 200, await player(playerMatch[1], mode));
    }
    if (url.pathname === '/hls.m3u8') return proxyMedia(req, res, url);
    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Unknown API endpoint' });
    return serveStatic(req, res, decodeURIComponent(url.pathname));
  } catch (error) {
    console.error(error);
    sendJson(res, error.statusCode || 500, { error: error.message || 'Server error' });
  }
});

server.listen(PORT, () => console.log(`yt-pocket listening on http://localhost:${PORT}`));
