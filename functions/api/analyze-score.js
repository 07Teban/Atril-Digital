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

  // Modo chat de refinamiento sobre la hoja OMR ya generada
  if (payload.mode === 'refine-chat') {
    const instruction = String(payload.instruction || '').trim().slice(0, 1200);
    const currentSheet = String(payload.currentSheet || payload.sheet || '').trim().slice(0, 20000);
    if (!instruction) {
      return jsonResponse({ ok: false, error: 'Escribe una instrucción para refinar la hoja.' }, 400);
    }
    const refinePrompt = `Eres un músico arreglista experto en cifrado de canciones e himnos.
Recibirás una hoja actual con [Estrofa 1], [Coro], acordes sobre sílabas y letra, más una instrucción del músico.
Aplica la instrucción solicitada conservando intacta la estructura de estrofas/coro, la ortografía en español y la alineación exacta de cada acorde sobre su sílaba (sin agregar barras | ni inventar acordes donde no corresponden).
Devuelve ESTRICTAMENTE un JSON válido:
{
  "reply": "Resumen breve en español de lo que cambiaste",
  "updatedSheet": "Texto completo actualizado listo para el editor"
}

Instrucción del músico: ${instruction}

Hoja actual:
${currentSheet}`;

    const refineReq = {
      contents: [{ role: 'user', parts: [{ text: refinePrompt }] }],
      generationConfig: { temperature: 0.15, responseMimeType: 'application/json' }
    };

    for (const modelName of GEMINI_MODELS_FALLBACK) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
      try {
        const upstream = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify(refineReq)
        });
        if (!upstream.ok) {
          if (RETRIABLE_STATUS_CODES.has(upstream.status)) continue;
          return jsonResponse({ ok: false, error: `Error al refinar (HTTP ${upstream.status}).` }, upstream.status);
        }
        const rJson = await upstream.json();
        const rText = rJson?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
        if (!rText) continue;
        const parsed = JSON.parse(rText.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim());
        return jsonResponse({
          ok: true,
          modelUsed: modelName,
          reply: parsed.reply || 'Cambios aplicados.',
          updatedSheet: parsed.updatedSheet || currentSheet
        });
      } catch {
        continue;
      }
    }
    return jsonResponse({ ok: false, error: 'No se pudo procesar el refinamiento en este momento.' }, 502);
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

  const systemInstruction = `Eres un director musical y transcriptor experto en himnarios, partituras vocales/piano y reconocimiento óptico de partituras (OMR).
Tu objetivo es transformar la partitura en una hoja limpia y fiel para músicos, con TODAS las estrofas y el coro completos, en orden y con cada acorde exactamente sobre la sílaba correcta.

REGLAS CRÍTICAS DE TRANSCRIPCIÓN (OBLIGATORIAS):
1. ESTRUCTURA COMPLETA SIN CORTES NI DESORDEN:
   - Lee TODOS los sistemas de arriba hacia abajo en orden.
   - Cuando haya varias estrofas apiladas bajo el mismo pentagrama (ej. "1. Todo anuncia...", "2. ¡Ya prepárate..."), RECONSTRUYE cada estrofa completa por separado como secciones independientes: "Estrofa 1", "Estrofa 2", "Estrofa 3", etc., uniendo TODAS las frases de la estrofa 1 antes de pasar a la estrofa 2.
   - Si hay un Coro o Estribillo (frecuentemente en cursiva o marcado "Coro"), colócalo como sección "Coro" completa y continua. Resuelve limpiamente casillas de 1ª y 2ª vez sin dejar palabras cortadas ni repeticiones rotas.
   - Une correctamente todas las sílabas divididas por guiones o ligaduras de la partitura (ej. "To-do a-nun-cia" -> "Todo anuncia", "so-na-rá" -> "sonará", "sal-va-dor" -> "salvador"). Respeta tildes, eñes y signos en español (á, é, í, ó, ú, ñ, ¡, ¿).
   - Agrupa la letra en líneas musicales naturales (1 frase cantable por línea, aprox. 35 a 65 caracteres, cortando en comas, punto y coma, puntos o fin de frase). Nunca mezcles encabezados de autor/arreglista ("Trans.:", "Arr.:", número de compás) dentro de la letra.

2. ACORDES EXACTOS SOBRE SU SÍLABA (NUNCA INVENTES 1 ACORDE POR COMPÁS):
   - NO SIEMPRE HAY UN ACORDE POR COMPÁS. Puede haber anacrusas sin acorde, compases que sostienen el acorde anterior sin cambio, o varios acordes dentro de un solo compás (ej. "Bb Cm Db" sobre 3 sílabas seguidas).
   - CASO A — La partitura TIENE cifrado escrito arriba del pentagrama (ej. Ab, Db, Fm, Cm/Eb, Db/F, Eb/Bb, Ab/C):
     * Transcribe EXACTAMENTE esos acordes escritos (respetando bemoles, sostenidos y bajos con barra "/").
     * Coloca cada acorde en el carácter exacto ("charIndex") donde inicia la sílaba que está verticalmente debajo de ese acorde en el pentagrama.
     * Si un compás o frase NO tiene acorde escrito porque sigue el acorde anterior, NO pongas ningún acorde allí (deja "chords": []).
     * En las estrofas 2, 3, etc. que comparten la misma música que la estrofa 1, coloca los mismos acordes sobre la sílaba métrica equivalente de cada estrofa.
   - CASO B — La partitura NO TIENE cifrado escrito arriba del pentagrama:
     * Pon "hasExplicitChords": false.
     * Lee la armadura, tonalidad, melodía y voces/acompañamiento (clave de Sol y clave de Fa) e infiere acordes musicales reales, naturales y diatónicos a la tonalidad SOLO en los puntos donde realmente cambia la armonía (nunca fuerces un acorde en cada compás ni sobre notas de paso), indicando el "charIndex" exacto de la sílaba donde cambia.

Devuelve ESTRICTAMENTE un objeto JSON válido (sin bloques markdown ni texto extra) con esta estructura:
{
  "title": "Título de la canción o himno",
  "composer": "Compositor/autor si aparece (o cadena vacía)",
  "key": "Tonalidad real en cifrado americano según armadura y cadencia final, ej. Ab, G, Dm, Bb",
  "timeSignature": "Compás principal, ej. 3/4, 4/4, 6/8",
  "tempo": 90,
  "hasExplicitChords": true,
  "notes": "Observación breve de estructura o cambios de compás",
  "sections": [
    {
      "label": "Estrofa 1",
      "lines": [
        {
          "lyrics": "Todo anuncia su venida, Cristo viene por su pueblo;",
          "chords": [
            { "chord": "Ab", "syllable": "a", "charIndex": 5 },
            { "chord": "Db", "syllable": "vie", "charIndex": 31 }
          ]
        }
      ]
    },
    {
      "label": "Coro",
      "lines": [
        {
          "lyrics": "Sonará la trompeta del Señor",
          "chords": [
            { "chord": "Ab", "syllable": "So", "charIndex": 0 },
            { "chord": "Db", "syllable": "rá", "charIndex": 4 },
            { "chord": "Eb", "syllable": "pe", "charIndex": 14 }
          ]
        }
      ]
    }
  ],
  "measures": [
    { "measure": "1", "chords": [], "lyrics": "Todo" },
    { "measure": "2", "chords": ["Ab"], "lyrics": "anuncia su venida" }
  ]
}`;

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
          hasExplicitChords: Boolean(parsedAnalysis.hasExplicitChords),
          notes: parsedAnalysis.notes || '',
          sections: Array.isArray(parsedAnalysis.sections) ? parsedAnalysis.sections : [],
          chordSheet: typeof parsedAnalysis.chordSheet === 'string' ? parsedAnalysis.chordSheet : '',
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
