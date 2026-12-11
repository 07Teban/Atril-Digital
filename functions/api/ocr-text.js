/**
 * Cloudflare Pages Function: /api/ocr-text
 * Transcripción OCR de alta precisión con Gemini para fotos de himnarios o capturas con acordes,
 * preservando la alineación monoespaciada de los acordes sobre las sílabas.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

const GEMINI_OCR_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash'
];

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS }
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const apiKey = env?.GEMINI_API_KEY || env?.GOOGLE_API_KEY || '';
  if (!apiKey) {
    return jsonResponse({ error: 'GEMINI_API_KEY no configurada', fallback: true }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'JSON inválido' }, 400);
  }

  const imageBase64 = String(body?.imageBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  const mimeType = String(body?.mimeType || 'image/webp').trim();
  if (!imageBase64) {
    return jsonResponse({ error: 'Falta imageBase64' }, 400);
  }

  const prompt = [
    'Transcribe exactamente el texto musical de esta imagen (himnario, hoja de acordes o letra).',
    'Reglas estrictas:',
    '1. Si hay acordes encima de la letra, mantenlos en la línea superior alineados con espacios sobre la sílaba exacta usando cifrado estándar (C, Dm, G7, F#m, G/B, etc.).',
    '2. Respeta etiquetas de sección como [Verso 1], [Coro], [Puente] cuando aparezcan.',
    '3. No agregues comentarios, explicaciones ni bloques markdown (```).',
    '4. Devuelve únicamente un objeto JSON válido con la forma: {"title":"","key":"","text":""}.'
  ].join('\n');

  let lastErr = 'No disponible';
  for (const model of GEMINI_OCR_MODELS) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data: imageBase64 } }
            ]
          }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json'
          }
        })
      });

      if (!resp.ok) {
        lastErr = `${model}: HTTP ${resp.status}`;
        continue;
      }

      const data = await resp.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (!rawText.trim()) continue;

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { title: '', key: '', text: rawText.trim() };
      }

      if (parsed?.text && String(parsed.text).trim()) {
        return jsonResponse({
          title: String(parsed.title || '').trim(),
          key: String(parsed.key || '').trim(),
          text: String(parsed.text).replace(/\r\n?/g, '\n').trim(),
          engine: model
        });
      }
    } catch (e) {
      lastErr = e?.message || String(e);
    }
  }

  return jsonResponse({ error: lastErr, fallback: true }, 502);
}
