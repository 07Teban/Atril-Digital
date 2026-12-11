/**
 * Cloudflare Pages Function: /api/import-url
 * Extractor interno de letras y acordes desde páginas web externas sin bloqueos CORS.
 * Preserva bloques <pre> y alineación de acordes (LaCuerda, CifraClub, Ultimate Guitar, blogs, etc.).
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS }
  });
}

function isBlockedHost(hostname = '') {
  const h = hostname.toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h.endsWith('.local') ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h)
  );
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripTagsPreserveLines(html = '') {
  return decodeHtmlEntities(
    String(html)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\u200B|\u200C|\u200D|\uFEFF/g, '')
    .replace(/\r\n?/g, '\n');
}

function extractSongFromHtml(rawHtml = '', sourceUrl = '') {
  const cleaned = String(rawHtml)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<(nav|header|footer|aside|iframe|svg|form)[\s\S]*?<\/\1>/gi, '');

  const h1Match = cleaned.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const titleMatch = cleaned.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = (h1Match ? stripTagsPreserveLines(h1Match[1]) : '') ||
    (titleMatch ? stripTagsPreserveLines(titleMatch[1]) : '');
  const title = rawTitle
    .replace(/\s*[-|–—]\s*(LaCuerda|Cifra Club|CifraClub|Ultimate Guitar|Acordes|Letras|Chords).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Buscar el bloque <pre> más largo (LaCuerda, CifraClub, cancioneros monoespaciados)
  const preBlocks = [];
  const preRegex = /<pre[^>]*>([\s\S]*?)<\/pre>/gi;
  let m;
  while ((m = preRegex.exec(cleaned)) !== null) {
    const txt = stripTagsPreserveLines(m[1]).replace(/\n{3,}/g, '\n\n').trimEnd();
    if (txt.trim().length >= 30) preBlocks.push(txt);
  }

  let content = '';
  if (preBlocks.length > 0) {
    preBlocks.sort((a, b) => b.length - a.length);
    content = preBlocks[0];
  } else {
    // Fallback: contenedor principal de letra (lyric/cifra/chord/article/main)
    const containerMatch =
      cleaned.match(/<(?:div|section|article)[^>]*(?:class|id)=["'][^"']*(?:lyric|letra|cifra|chord|song-body|cancion)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|section|article)>/i) ||
      cleaned.match(/<main[^>]*>([\s\S]*?)<\/main>/i) ||
      cleaned.match(/<article[^>]*>([\s\S]*?)<\/article>/i) ||
      cleaned.match(/<body[^>]*>([\s\S]*?)<\/body>/i);

    content = stripTagsPreserveLines(containerMatch ? containerMatch[1] : cleaned)
      .split('\n')
      .map((line) => line.replace(/[ \t]+$/g, ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // Detectar tonalidad declarada en la página (ej. "Tono: G", "Key: Am")
  const keyMatch = cleaned.match(/(?:Tono|Tonalidad|Key)\s*[:=]\s*(?:<[^>]+>)*\s*([A-G](?:#|b)?m?)/i);
  const key = keyMatch ? keyMatch[1].trim() : '';

  return {
    title: title || 'Canción importada',
    key,
    content,
    sourceUrl
  };
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequest(context) {
  const { request } = context;
  if (request.method === 'OPTIONS') return onRequestOptions();

  let targetUrl = '';
  try {
    if (request.method === 'POST') {
      const body = await request.json();
      targetUrl = String(body?.url || '').trim();
    } else {
      const u = new URL(request.url);
      targetUrl = String(u.searchParams.get('url') || '').trim();
    }
  } catch {
    return jsonResponse({ error: 'Solicitud inválida.' }, 400);
  }

  if (!/^https?:\/\//i.test(targetUrl)) {
    return jsonResponse({ error: 'URL inválida.' }, 400);
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    return jsonResponse({ error: 'URL mal formada.' }, 400);
  }

  if (isBlockedHost(parsedUrl.hostname)) {
    return jsonResponse({ error: 'Destino no permitido.' }, 403);
  }

  try {
    const upstream = await fetch(parsedUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,text/plain;q=0.9,*/*;q=0.8',
        'Accept-Language': 'es-CL,es;q=0.9,en;q=0.8'
      }
    });

    if (!upstream.ok) {
      return jsonResponse({ error: `El sitio respondió con estado ${upstream.status}` }, 502);
    }

    const contentType = upstream.headers.get('content-type') || '';
    const raw = await upstream.text();

    if (contentType.includes('text/plain') && !/<html|<body|<pre/i.test(raw)) {
      return jsonResponse({
        title: parsedUrl.pathname.split('/').filter(Boolean).pop() || 'Canción importada',
        key: '',
        content: raw.replace(/\r\n?/g, '\n').trim(),
        sourceUrl: targetUrl
      });
    }

    const extracted = extractSongFromHtml(raw, targetUrl);
    return jsonResponse(extracted);
  } catch (err) {
    return jsonResponse({ error: err?.message || 'Error al obtener la página.' }, 502);
  }
}
