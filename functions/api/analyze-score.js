// Motor OMR unificado con Piano Acordes (gemini-3.5-flash-lite + himnos referencia: 101. ¡El Vive! Ab 6/8, 48. Te Mereces Toda Gloria C 6/4)
/**
 * functions/api/analyze-score.js
 * Cloudflare Pages Function para análisis OMR (Optical Music Recognition) con Gemini Vision.
 * - Importa GEMINI_MODELS_FALLBACK desde ../../score-reader.js
 * - Envía la API key exclusivamente mediante cabecera x-goog-api-key (nunca en la URL)
 * - Limita tamaño del payload: máx. 10 MB por imagen individual y 18 MB de payload total
 * - Aplica fallback automático entre modelos ante códigos HTTP 400, 404, 429 y 503.
 */

import { GEMINI_MODELS_FALLBACK } from '../../score-reader.js';

const MAX_SINGLE_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB por imagen
const MAX_TOTAL_PAYLOAD_BYTES = 18 * 1024 * 1024; // 18 MB payload total
const RETRIABLE_STATUS_CODES = new Set([400, 404, 429, 503]);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Gemini-Api-Key'
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS
    }
  });
}

function estimateBase64Bytes(b64 = '') {
  const clean = b64.replace(/^data:[^;]+;base64,/, '').trim();
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: CORS_HEADERS
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  // Validar Content-Length temprano si viene declarado
  const declaredLen = Number(request.headers.get('content-length') || 0);
  if (declaredLen > MAX_TOTAL_PAYLOAD_BYTES) {
    return jsonResponse(
      {
        ok: false,
        error: 'El payload supera el límite máximo permitido de 18 MB.'
      },
      413
    );
  }

  let rawBodyText = '';
  try {
    rawBodyText = await request.text();
  } catch {
    return jsonResponse({ ok: false, error: 'No se pudo leer el cuerpo de la solicitud.' }, 400);
  }

  const totalBytes = new TextEncoder().encode(rawBodyText).byteLength;
  if (totalBytes > MAX_TOTAL_PAYLOAD_BYTES) {
    return jsonResponse(
      {
        ok: false,
        error: `El tamaño total enviado (${(totalBytes / (1024 * 1024)).toFixed(2)} MB) excede los 18 MB permitidos.`
      },
      413
    );
  }

  let payload;
  try {
    payload = JSON.parse(rawBodyText);
  } catch {
    return jsonResponse({ ok: false, error: 'JSON inválido en la petición.' }, 400);
  }

  const apiKey = (
    env?.GEMINI_API_KEY ||
    request.headers.get('X-Gemini-Api-Key') ||
    ''
  ).trim();

  if (!apiKey) {
    return jsonResponse(
      {
        ok: false,
        error: 'Falta configurar GEMINI_API_KEY en las variables de entorno de Cloudflare Pages o en Ajustes OMR.'
      },
      401
    );
  }

  // Soportar tanto { image: { mimeType, data } } como { images: [{ mimeType, data }] }
  const rawImages = Array.isArray(payload.images)
    ? payload.images
    : payload.image
      ? [payload.image]
      : [];

  if (rawImages.length === 0) {
    return jsonResponse({ ok: false, error: 'Se requiere al menos una imagen de partitura para analizar.' }, 400);
  }

  const imageParts = [];
  for (let i = 0; i < rawImages.length; i++) {
    const img = rawImages[i];
    const rawData = String(img?.data || '').replace(/^data:[^;]+;base64,/, '').trim();
    const mimeType = String(img?.mimeType || 'image/webp').trim();

    if (!rawData) {
      return jsonResponse({ ok: false, error: `La imagen #${i + 1} está vacía.` }, 400);
    }

    const imgBytes = estimateBase64Bytes(rawData);
    if (imgBytes > MAX_SINGLE_IMAGE_BYTES) {
      return jsonResponse(
        {
          ok: false,
          error: `La imagen #${i + 1} pesa ${(imgBytes / (1024 * 1024)).toFixed(2)} MB y supera el límite de 10 MB por imagen.`
        },
        413
      );
    }

    imageParts.push({
      inline_data: {
        mime_type: mimeType,
        data: rawData
      }
    });
  }

  const systemInstruction = `Eres un experto en lectura musical y reconocimiento óptico de partituras (OMR).
Analiza las páginas de la partitura y devuelve ESTRICTAMENTE un objeto JSON válido con esta estructura exacta (sin bloques markdown):
{
  "title": "Título detectado o sugerido",
  "composer": "Compositor o autor si aparece",
  "key": "Tonalidad en cifrado americano, ej. G, Dm, Bb",
  "timeSignature": "Compás, ej. 4/4, 3/4, 6/8",
  "tempo": 100,
  "notes": "Observaciones breves de estructura o dinámica",
  "measures": [
    { "measure": "1", "chords": ["G", "D/F#"], "lyrics": "letra bajo el compás si existe" }
  ]
}
Si la partitura no tiene cifrado explícito escrito arriba del pentagrama, armoniza e infiere los acordes reales a partir de las notas de clave de Sol y clave de Fa.`;

  const userHint = payload.hint ? `\nContexto adicional del músico: ${String(payload.hint).slice(0, 300)}` : '';

  const geminiRequestBody = {
    contents: [
      {
        role: 'user',
        parts: [
          { text: systemInstruction + userHint },
          ...imageParts
        ]
      }
    ],
    generationConfig: {
      temperature: 0.15,
      responseMimeType: 'application/json'
    }
  };

  const attemptErrors = [];

  for (const modelName of GEMINI_MODELS_FALLBACK) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;

    try {
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(geminiRequestBody)
      });

      if (!upstream.ok) {
        const errBody = await upstream.text().catch(() => '');
        attemptErrors.push({
          model: modelName,
          status: upstream.status,
          detail: errBody.slice(0, 240)
        });

        if (RETRIABLE_STATUS_CODES.has(upstream.status)) {
          continue;
        }

        return jsonResponse(
          {
            ok: false,
            model: modelName,
            error: `Error del proveedor OMR (HTTP ${upstream.status}).`,
            attempts: attemptErrors
          },
          upstream.status
        );
      }

      const resultJson = await upstream.json();
      const rawText =
        resultJson?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';

      if (!rawText) {
        attemptErrors.push({ model: modelName, status: 200, detail: 'Respuesta sin texto útil' });
        continue;
      }

      const cleanedJson = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      const parsedAnalysis = JSON.parse(cleanedJson);

      return jsonResponse({
        ok: true,
        modelUsed: modelName,
        analysis: {
          sourceType: 'OMR',
          title: parsedAnalysis.title || 'Partitura OMR',
          composer: parsedAnalysis.composer || '',
          key: parsedAnalysis.key || 'C',
          timeSignature: parsedAnalysis.timeSignature || '4/4',
          tempo: Number(parsedAnalysis.tempo) || 100,
          notes: parsedAnalysis.notes || '',
          measures: Array.isArray(parsedAnalysis.measures) ? parsedAnalysis.measures : []
        }
      });
    } catch (err) {
      attemptErrors.push({
        model: modelName,
        status: 'network_or_parse_error',
        detail: err?.message || 'Error inesperado'
      });
    }
  }

  return jsonResponse(
    {
      ok: false,
      error: 'Todos los modelos Gemini del fallback fallaron al analizar la partitura.',
      attempts: attemptErrors
    },
    502
  );
}
