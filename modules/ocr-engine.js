/**
 * modules/ocr-engine.js
 * Preprocesado avanzado de imagen en Canvas:
 * - Contraste adaptativo por canal de color (resalta acordes rojos/azules o tinta tenue)
 * - Rotación (0°, 90°, 180°, 270°)
 * - Enderezado automático / manual (deskew por perfil de proyección horizontal)
 * - División opcional en 2 columnas de cancionero
 * - Pipeline OCR (Tesseract.js bajo demanda o fallback asistido) y reparación de artefactos de acordes.
 */

import { isChordLine, parseChord } from './music-theory.js';

const TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
let tesseractLoadPromise = null;

async function ensureTesseract() {
  if (window.Tesseract) return window.Tesseract;
  if (!tesseractLoadPromise) {
    tesseractLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = TESSERACT_CDN;
      script.async = true;
      script.onload = () => {
        if (window.Tesseract) resolve(window.Tesseract);
        else reject(new Error('No se pudo inicializar Tesseract OCR'));
      };
      script.onerror = () => {
        tesseractLoadPromise = null;
        reject(new Error('Sin conexión a internet para descargar el motor OCR por primera vez.'));
      };
      document.head.appendChild(script);
    });
  }
  return tesseractLoadPromise;
}

/**
 * Estima el ángulo de inclinación (skew) entre -7° y +7° maximizando la varianza
 * del perfil de proyección horizontal sobre una versión reducida de la imagen.
 */
export function estimateDeskewAngle(sourceCanvas) {
  const sampleW = 320;
  const scale = Math.min(1, sampleW / sourceCanvas.width);
  const w = Math.max(64, Math.round(sourceCanvas.width * scale));
  const h = Math.max(64, Math.round(sourceCanvas.height * scale));

  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });

  let bestAngle = 0;
  let bestVariance = -1;

  for (let deg = -6; deg <= 6; deg += 0.75) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate((deg * Math.PI) / 180);
    ctx.drawImage(sourceCanvas, -w / 2, -h / 2, w, h);
    ctx.restore();

    const imgData = ctx.getImageData(0, 0, w, h).data;
    const rowSums = new Float32Array(h);
    let mean = 0;

    for (let y = 0; y < h; y++) {
      let darkSum = 0;
      const rowOffset = y * w * 4;
      for (let x = 0; x < w; x += 2) {
        const idx = rowOffset + x * 4;
        const lum = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
        if (lum < 175) darkSum += 255 - lum;
      }
      rowSums[y] = darkSum;
      mean += darkSum;
    }
    mean /= h;

    let variance = 0;
    for (let y = 0; y < h; y++) {
      const diff = rowSums[y] - mean;
      variance += diff * diff;
    }

    if (variance > bestVariance) {
      bestVariance = variance;
      bestAngle = deg;
    }
  }

  return Math.abs(bestAngle) < 0.4 ? 0 : -bestAngle;
}

/**
 * Aplica rotación ortogonal, deskew y contraste adaptativo consciente del color sobre un Canvas.
 * @param {HTMLImageElement|ImageBitmap|HTMLCanvasElement} imageSource
 * @param {Object} options
 * @param {number} options.rotation - 0, 90, 180, 270
 * @param {boolean} options.autoDeskew - Calcula y corrige inclinación automáticamente
 * @param {number} options.manualSkew - Ajuste fino adicional en grados
 * @param {string} options.colorMode - 'adaptive' | 'boost-color-chords' | 'high-contrast' | 'original'
 */
export function preprocessImageCanvas(imageSource, {
  rotation = 0,
  autoDeskew = true,
  manualSkew = 0,
  colorMode = 'adaptive'
} = {}) {
  const srcW = imageSource.width;
  const srcH = imageSource.height;
  const maxDim = 2000;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const scaledW = Math.round(srcW * scale);
  const scaledH = Math.round(srcH * scale);

  const normRot = ((rotation % 360) + 360) % 360;
  const swapAxes = normRot === 90 || normRot === 270;

  const rotCanvas = document.createElement('canvas');
  rotCanvas.width = swapAxes ? scaledH : scaledW;
  rotCanvas.height = swapAxes ? scaledW : scaledH;
  const rotCtx = rotCanvas.getContext('2d', { willReadFrequently: true });

  rotCtx.fillStyle = '#ffffff';
  rotCtx.fillRect(0, 0, rotCanvas.width, rotCanvas.height);
  rotCtx.save();
  rotCtx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
  rotCtx.rotate((normRot * Math.PI) / 180);
  rotCtx.drawImage(imageSource, -scaledW / 2, -scaledH / 2, scaledW, scaledH);
  rotCtx.restore();

  // Deskew
  const detectedSkew = autoDeskew ? estimateDeskewAngle(rotCanvas) : 0;
  const totalSkew = detectedSkew + (Number(manualSkew) || 0);

  const finalCanvas = document.createElement('canvas');
  finalCanvas.width = rotCanvas.width;
  finalCanvas.height = rotCanvas.height;
  const ctx = finalCanvas.getContext('2d', { willReadFrequently: true });

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, finalCanvas.width, finalCanvas.height);
  ctx.save();
  ctx.translate(finalCanvas.width / 2, finalCanvas.height / 2);
  ctx.rotate((totalSkew * Math.PI) / 180);
  ctx.drawImage(rotCanvas, -rotCanvas.width / 2, -rotCanvas.height / 2);
  ctx.restore();

  if (colorMode === 'original') {
    return { canvas: finalCanvas, deskewAngle: totalSkew };
  }

  // Contraste adaptativo por canal de color (evita que acordes impresos en rojo o azul claro desaparezcan al binarizar)
  const w = finalCanvas.width;
  const h = finalCanvas.height;
  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;
  const gray = new Uint8Array(w * h);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];

    if (colorMode === 'boost-color-chords') {
      // Detectar saturación cromática (acordes en rojo, azul o ámbar) y oscurecerlos al nivel de la tinta negra
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const chroma = maxC - minC;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[p] = chroma > 38 ? Math.max(0, Math.min(255, lum - chroma * 0.85)) : lum;
    } else {
      // Mínimo ponderado de canales para conservar trazos de cualquier color sobre papel claro
      const minChannel = Math.min(r, g, b);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[p] = Math.round(lum * 0.55 + minChannel * 0.45);
    }
  }

  // Imagen integral para umbral adaptativo rápido (Bradley-Roth)
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 1; y <= h; y++) {
    let rowSum = 0;
    for (let x = 1; x <= w; x++) {
      rowSum += gray[(y - 1) * w + (x - 1)];
      integral[y * (w + 1) + x] = integral[(y - 1) * (w + 1) + x] + rowSum;
    }
  }

  const radius = Math.max(12, Math.round(Math.min(w, h) / 36));
  const sensitivity = colorMode === 'high-contrast' ? 0.16 : 0.11;

  for (let y = 0; y < h; y++) {
    const y1 = Math.max(0, y - radius);
    const y2 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x1 = Math.max(0, x - radius);
      const x2 = Math.min(w - 1, x + radius);
      const count = (x2 - x1 + 1) * (y2 - y1 + 1);

      const sum =
        integral[(y2 + 1) * (w + 1) + (x2 + 1)] -
        integral[y1 * (w + 1) + (x2 + 1)] -
        integral[(y2 + 1) * (w + 1) + x1] +
        integral[y1 * (w + 1) + x1];

      const localMean = sum / count;
      const pixel = gray[y * w + x];
      let outVal;

      if (colorMode === 'high-contrast') {
        outVal = pixel < localMean * (1 - sensitivity) ? 15 : 255;
      } else {
        // Estiramiento suave que preserva bordes anti-aliasing para OCR más preciso
        const diff = localMean - pixel;
        if (diff > localMean * sensitivity) {
          outVal = Math.max(10, Math.round(pixel * 0.45));
        } else {
          outVal = 252;
        }
      }

      const idx = (y * w + x) * 4;
      data[idx] = outVal;
      data[idx + 1] = outVal;
      data[idx + 2] = outVal;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return { canvas: finalCanvas, deskewAngle: totalSkew };
}

/**
 * Divide un canvas en dos columnas buscando el valle vertical más limpio cerca del centro (42% - 58%).
 */
export function splitCanvasTwoColumns(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const data = ctx.getImageData(0, 0, w, h).data;

  const startX = Math.floor(w * 0.42);
  const endX = Math.ceil(w * 0.58);
  let bestX = Math.floor(w / 2);
  let lowestInk = Infinity;

  for (let x = startX; x <= endX; x++) {
    let ink = 0;
    for (let y = Math.floor(h * 0.08); y < Math.floor(h * 0.92); y += 2) {
      const idx = (y * w + x) * 4;
      if (data[idx] < 200) ink += 255 - data[idx];
    }
    if (ink < lowestInk) {
      lowestInk = ink;
      bestX = x;
    }
  }

  const left = document.createElement('canvas');
  left.width = bestX;
  left.height = h;
  left.getContext('2d').drawImage(canvas, 0, 0, bestX, h, 0, 0, bestX, h);

  const rightW = w - bestX;
  const right = document.createElement('canvas');
  right.width = rightW;
  right.height = h;
  right.getContext('2d').drawImage(canvas, bestX, 0, rightW, h, 0, 0, rightW, h);

  return [left, right];
}

/**
 * Repara errores típicos de OCR en líneas de acordes:
 * - "0" o "O" confundido con "D" o "C", "l" o "1" o "|" confundido con "/" o "m",
 * - "rn" confundido con "m" (ej. "Arn7" -> "Am7", "Frn" -> "Fm", "Bbm" con "8bm" -> "Bbm"),
 * - Símbolos "4" aislados tras sostenido o "H" por "#" (ej. "F4m" cuando contexto es F#m).
 */
export function repairOcrChordArtifacts(rawText = '') {
  if (!rawText) return '';
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');

  const repaired = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return '';

    // Limpiar ruido OCR de bordes
    let clean = line
      .replace(/[—–]/g, '-')
      .replace(/‘|’|´|`/g, '')
      .replace(/\t/g, '    ');

    // Probar reparaciones candidatas token por token en líneas cortas o con apariencia de cifrado
    const rawTokens = clean.trim().split(/\s+/);
    const fixedTokens = rawTokens.map((tok) => repairSingleChordCandidate(tok));

    const validAfterFix = fixedTokens.filter((t) => parseChord(t) !== null).length;
    const looksLikeChords =
      isChordLine(clean) ||
      (rawTokens.length > 0 && validAfterFix / rawTokens.length >= 0.6);

    if (!looksLikeChords) {
      return clean;
    }

    // Reemplazar cada token conservando su columna espacial original
    let cursor = 0;
    let rebuilt = clean;
    rawTokens.forEach((orig, idx) => {
      const fixed = fixedTokens[idx];
      if (orig !== fixed) {
        const pos = rebuilt.indexOf(orig, cursor);
        if (pos !== -1) {
          rebuilt = rebuilt.slice(0, pos) + fixed + rebuilt.slice(pos + orig.length);
          cursor = pos + fixed.length;
        }
      } else {
        const pos = rebuilt.indexOf(orig, cursor);
        if (pos !== -1) cursor = pos + orig.length;
      }
    });

    return rebuilt;
  });

  return repaired.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function repairSingleChordCandidate(token) {
  if (!token || parseChord(token)) return token;

  let t = token
    .replace(/^([A-G]|Do|Re|Mi|Fa|Sol|La|Si)rn/g, '$1m') // Arn -> Am, Ern7 -> Em7
    .replace(/^8([b#]?m?7?)$/g, 'B$1')                   // 8m -> Bm, 8b -> Bb
    .replace(/^0(m|maj7|7|sus4|sus2|#m)?$/g, 'D$1')      // 0m -> Dm, 07 -> D7
    .replace(/^([A-G][#b]?m?7?)[l1|]([A-G][#b]?)$/g, '$1/$2') // G1B o GlB -> G/B, D|F# -> D/F#
    .replace(/^([CFDG])4(m|7|m7)?$/g, '$1#$2')           // F4m -> F#m, C4m7 -> C#m7
    .replace(/majl/gi, 'maj7')
    .replace(/susA/g, 'sus4');

  if (parseChord(t)) return t;
  return token;
}

/**
 * Ejecuta el pipeline completo de OCR sobre una imagen o canvas preprocesado.
 */
export async function runOcrPipeline(imageFileOrSource, {
  rotation = 0,
  autoDeskew = true,
  manualSkew = 0,
  colorMode = 'adaptive',
  twoColumns = false,
  language = 'spa+eng',
  onProgress
} = {}) {
  let bitmap = imageFileOrSource;
  let shouldClose = false;

  if (imageFileOrSource instanceof Blob || imageFileOrSource instanceof File) {
    bitmap = await createImageBitmap(imageFileOrSource);
    shouldClose = true;
  }

  const { canvas, deskewAngle } = preprocessImageCanvas(bitmap, {
    rotation,
    autoDeskew,
    manualSkew,
    colorMode
  });

  if (shouldClose && bitmap.close) bitmap.close();

  // Intento interno de alta precisión vía Cloudflare Function /api/ocr-text (Gemini 3.5 Flash Lite)
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    try {
      if (onProgress) onProgress(25);
      const previewUrl = canvas.toDataURL('image/webp', 0.85);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 14000);
      const resp = await fetch('/api/ocr-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: previewUrl, mimeType: 'image/webp' }),
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (resp.ok) {
        const data = await resp.json();
        if (data?.text && String(data.text).trim().length >= 8) {
          if (onProgress) onProgress(100);
          return {
            text: String(data.text).replace(/\r\n?/g, '\n').trim(),
            rawText: String(data.text),
            title: data.title || '',
            key: data.key || '',
            deskewAngle,
            previewDataUrl: previewUrl,
            engine: data.engine || 'gemini'
          };
        }
      }
    } catch {
      // Silenciosamente continúa al motor local Tesseract.js
    }
  }

  const canvases = twoColumns ? splitCanvasTwoColumns(canvas) : [canvas];
  const Tesseract = await ensureTesseract();

  const columnTexts = [];
  for (let i = 0; i < canvases.length; i++) {
    const colCanvas = canvases[i];
    const result = await Tesseract.recognize(colCanvas, language, {
      logger: (msg) => {
        if (onProgress && msg.status === 'recognizing text') {
          const base = (i / canvases.length) * 100;
          const step = (msg.progress * 100) / canvases.length;
          onProgress(Math.round(base + step));
        }
      }
    });
    columnTexts.push(result?.data?.text || '');
  }

  const combinedRaw = columnTexts.join('\n\n');
  const repairedText = repairOcrChordArtifacts(combinedRaw);

  return {
    text: repairedText,
    rawText: combinedRaw,
    deskewAngle,
    previewDataUrl: canvas.toDataURL('image/webp', 0.8)
  };
}
