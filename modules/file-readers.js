/**
 * modules/file-readers.js
 * Importador universal de documentos musicales:
 * .txt, .cho/.chordpro/.crd, .docx, .odt, .sdocx (Samsung Notes), .pdf, .rtf, .html, .csv/.xlsx, .zip
 * + renderizador de PDF a paquetes WebP ligeros para Partituras y buscador/extractor web.
 */

import { unzipBufferEntries, parseMusicXML, parseMIDI } from '../score-reader.js';
import { isChordLine } from './music-theory.js';

const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORKER_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

let pdfJsPromise = null;

/**
 * Carga PDF.js bajo demanda únicamente cuando se procesa un PDF.
 */
export async function ensurePdfJs() {
  if (window.pdfjsLib) return window.pdfjsLib;
  if (!pdfJsPromise) {
    pdfJsPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PDFJS_CDN;
      script.async = true;
      script.onload = () => {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
          resolve(window.pdfjsLib);
        } else {
          reject(new Error('No se pudo inicializar PDF.js'));
        }
      };
      script.onerror = () => {
        pdfJsPromise = null;
        reject(new Error('Sin conexión para cargar el motor PDF.js'));
      };
      document.head.appendChild(script);
    });
  }
  return pdfJsPromise;
}

/**
 * Detecta la categoría funcional de un archivo según su extensión o tipo MIME.
 * Devuelve: 'score-omr' | 'score-pdf' | 'image' | 'archive' | 'document'
 */
export function classifyFileRoute(file) {
  const name = (file?.name || '').toLowerCase();
  const type = (file?.type || '').toLowerCase();

  if (/\.(musicxml|mxl|xml|mid|midi)$/i.test(name) || type.includes('midi')) {
    return 'score-native';
  }
  if (/\.pdf$/i.test(name) || type === 'application/pdf') {
    return 'pdf';
  }
  if (/\.(png|jpe?g|webp|bmp|gif)$/i.test(name) || type.startsWith('image/')) {
    return 'image';
  }
  if (/\.zip$/i.test(name)) {
    return 'zip';
  }
  return 'document';
}

/**
 * Limpia el nombre de archivo para usarlo como título predeterminado.
 */
export function cleanTitleFromFilename(filename = '') {
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Documento sin título';
}

/**
 * Determina si un texto extraído contiene acordes (destino Teclado/Acordes) o es solo letra limpia (destino Letras).
 */
export function detectTextHasChords(text = '') {
  if (/\[([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[^[\]]{0,10}\]/.test(text)) return true;
  const lines = String(text || '').split(/\r?\n/);
  let chordLines = 0;
  for (const line of lines) {
    if (isChordLine(line)) chordLines++;
  }
  return chordLines >= 2 || (chordLines === 1 && lines.filter((l) => l.trim()).length <= 4);
}

/**
 * Extrae texto preservando saltos de línea desde DOCX (word/document.xml).
 */
async function readDocxBuffer(arrayBuffer) {
  const entries = await unzipBufferEntries(arrayBuffer);
  const docBytes = entries['word/document.xml'];
  if (!docBytes) throw new Error('Archivo .docx no contiene word/document.xml');

  const xmlStr = new TextDecoder('utf-8').decode(docBytes);
  const xml = new DOMParser().parseFromString(xmlStr, 'application/xml');
  const paragraphs = Array.from(xml.getElementsByTagName('*')).filter(
    (el) => el.localName === 'p'
  );

  const lines = paragraphs.map((p) => {
    let text = '';
    const walk = (node) => {
      if (node.localName === 't') {
        text += node.textContent || '';
      } else if (node.localName === 'tab') {
        text += '    ';
      } else if (node.localName === 'br' || node.localName === 'cr') {
        text += '\n';
      } else {
        for (const child of node.childNodes) walk(child);
      }
    };
    walk(p);
    return text;
  });

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Extrae texto desde OpenDocument Text (.odt -> content.xml).
 */
async function readOdtBuffer(arrayBuffer) {
  const entries = await unzipBufferEntries(arrayBuffer);
  const contentBytes = entries['content.xml'];
  if (!contentBytes) throw new Error('Archivo .odt no contiene content.xml');

  const xmlStr = new TextDecoder('utf-8').decode(contentBytes);
  const xml = new DOMParser().parseFromString(xmlStr, 'application/xml');
  const paragraphs = Array.from(xml.getElementsByTagName('*')).filter(
    (el) => el.localName === 'p' || el.localName === 'h'
  );

  const lines = paragraphs.map((p) => {
    let text = '';
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.nodeValue || '';
      } else if (node.localName === 's') {
        const count = parseInt(node.getAttribute('text:c') || node.getAttribute('c') || '1', 10);
        text += ' '.repeat(Math.max(1, count));
      } else if (node.localName === 'tab') {
        text += '    ';
      } else if (node.localName === 'line-break') {
        text += '\n';
      } else {
        for (const child of node.childNodes) walk(child);
      }
    };
    walk(p);
    return text;
  });

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Extrae texto desde archivos Samsung Notes (.sdocx).
 * Los archivos .sdocx son contenedores ZIP con archivos internos XML/JSON/texto UTF-8 o UTF-16.
 */
async function readSdocxBuffer(arrayBuffer) {
  const entries = await unzipBufferEntries(arrayBuffer);
  const utf8 = new TextDecoder('utf-8', { fatal: false });
  const utf16 = new TextDecoder('utf-16le', { fatal: false });
  const candidates = [];

  for (const [name, bytes] of Object.entries(entries)) {
    const lower = name.toLowerCase();
    if (/\.(png|jpe?g|webp|mp3|m4a|wav)$/i.test(lower)) continue;

    const str8 = utf8.decode(bytes);
    if (lower.endsWith('.xml') || lower.endsWith('.html')) {
      const cleaned = str8
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|line|text)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .trim();
      if (cleaned.length > 10) candidates.push(cleaned);
    } else if (lower.endsWith('.json')) {
      try {
        const obj = JSON.parse(str8);
        const extracted = [];
        const collectStrings = (val) => {
          if (typeof val === 'string' && val.trim().length > 2 && !/^[0-9a-f-]{20,}$/i.test(val)) {
            extracted.push(val);
          } else if (Array.isArray(val)) {
            val.forEach(collectStrings);
          } else if (val && typeof val === 'object') {
            Object.values(val).forEach(collectStrings);
          }
        };
        collectStrings(obj);
        if (extracted.length) candidates.push(extracted.join('\n'));
      } catch {
        // Ignorar JSON parcial
      }
    } else if (lower.includes('note') || lower.includes('text') || lower.includes('body')) {
      // Buscar bloques legibles UTF-8 o UTF-16LE
      const readable8 = (str8.match(/[\p{L}\p{N} \t.,;:!?'"()[\]#/\n-]{12,}/gu) || []).join('\n').trim();
      const str16 = utf16.decode(bytes);
      const readable16 = (str16.match(/[\p{L}\p{N} \t.,;:!?'"()[\]#/\n-]{12,}/gu) || []).join('\n').trim();
      const pick = readable16.length > readable8.length ? readable16 : readable8;
      if (pick.length > 12) candidates.push(pick);
    }
  }

  if (candidates.length === 0) {
    throw new Error('No se encontró texto editable dentro de la nota Samsung (.sdocx).');
  }

  candidates.sort((a, b) => b.length - a.length);
  return candidates[0].replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Decodifica formato Rich Text Format (.rtf) conservando saltos de párrafo y acentos latinos.
 */
export function parseRtfText(rtf = '') {
  let text = rtf
    .replace(/\\par\b\s?/g, '\n')
    .replace(/\\line\b\s?/g, '\n')
    .replace(/\\tab\b\s?/g, '    ');

  // Caracteres hexadecimales \'xx (Windows-1252 / Latin-1)
  text = text.replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => {
    const code = parseInt(hex, 16);
    return String.fromCharCode(code);
  });

  // Caracteres Unicode \uNNNN?
  text = text.replace(/\\u(-?\d+)\??/g, (_, num) => {
    let code = parseInt(num, 10);
    if (code < 0) code += 65536;
    return String.fromCharCode(code);
  });

  // Eliminar grupos de fuentes/estilos de cabecera
  text = text.replace(/\{\\(?:fonttbl|colortbl|stylesheet|info|\*\\[^}]+)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, '');
  // Eliminar comandos RTF restantes
  text = text.replace(/\\[a-zA-Z]+-?\d*\s?/g, '');
  text = text.replace(/[{}]/g, '');

  return text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Extrae texto musical desde HTML respetando bloques `<pre>`, `<br>` y párrafos.
 */
export function parseHtmlSongText(htmlString = '', fallbackTitle = '') {
  const doc = new DOMParser().parseFromString(htmlString, 'text/html');
  doc.querySelectorAll('script, style, nav, footer, header, noscript, svg, iframe').forEach((n) => n.remove());

  const pageTitle = doc.querySelector('h1')?.textContent?.trim() ||
    doc.querySelector('title')?.textContent?.split(/[|\-–]/)[0]?.trim() ||
    fallbackTitle;

  // Priorizar contenedores típicos de cifrados (<pre> o bloques de letra)
  const preBlocks = Array.from(doc.querySelectorAll('pre')).filter((el) => el.textContent.trim().length > 40);
  if (preBlocks.length > 0) {
    preBlocks.sort((a, b) => b.textContent.length - a.textContent.length);
    return {
      title: pageTitle || 'Canción Importada',
      content: preBlocks[0].textContent.replace(/\r\n/g, '\n').trim()
    };
  }

  // Convertir saltos estructurales a saltos de línea
  doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  doc.querySelectorAll('p, div, li, section, article, h2, h3').forEach((el) => {
    el.append('\n');
  });

  const bodyText = (doc.body?.textContent || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    title: pageTitle || 'Canción Importada',
    content: bodyText
  };
}

/**
 * Parsea un archivo CSV devolviendo múltiples canciones o letras si existen columnas tipo title/titulo, lyrics/content/letra, key/tono.
 */
export function parseCsvSongs(csvText = '') {
  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === ';') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n') {
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else if (ch !== '\r') {
      cur += ch;
    }
  }
  if (cur || row.length) {
    row.push(cur);
    rows.push(row);
  }

  if (rows.length === 0) return [];

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const hasHeader = header.some((h) => /^(title|titulo|título|nombre|song|cancion|canción|letra|lyrics|content|contenido)$/i.test(h));
  const dataRows = hasHeader ? rows.slice(1) : rows;

  const titleIdx = hasHeader
    ? Math.max(0, header.findIndex((h) => /^(title|titulo|título|nombre|song|cancion|canción)/.test(h)))
    : 0;
  const contentIdx = hasHeader
    ? header.findIndex((h) => /^(content|contenido|lyrics|letra|acordes|texto|body)/.test(h))
    : (rows[0].length > 1 ? 1 : 0);
  const artistIdx = hasHeader
    ? header.findIndex((h) => /^(artist|artista|autor|author)/.test(h))
    : -1;
  const keyIdx = hasHeader
    ? header.findIndex((h) => /^(key|tono|tonalidad)/.test(h))
    : -1;

  return dataRows
    .map((cols, idx) => {
      const title = (cols[titleIdx] || `Canción ${idx + 1}`).trim();
      const content = (cols[contentIdx >= 0 ? contentIdx : Math.min(1, cols.length - 1)] || '').trim();
      const artist = artistIdx >= 0 ? (cols[artistIdx] || '').trim() : '';
      const key = keyIdx >= 0 ? (cols[keyIdx] || '').trim() : '';
      return { title, content, artist, key };
    })
    .filter((item) => item.title && item.content);
}

/**
 * Parsea un libro Excel (.xlsx) extrayendo `xl/sharedStrings.xml` y `xl/worksheets/sheet1.xml` de forma nativa.
 */
async function readXlsxBuffer(arrayBuffer) {
  const entries = await unzipBufferEntries(arrayBuffer);
  const decoder = new TextDecoder('utf-8');

  const sharedStrings = [];
  if (entries['xl/sharedStrings.xml']) {
    const sstXml = new DOMParser().parseFromString(
      decoder.decode(entries['xl/sharedStrings.xml']),
      'application/xml'
    );
    const siNodes = Array.from(sstXml.getElementsByTagName('*')).filter((n) => n.localName === 'si');
    for (const si of siNodes) {
      sharedStrings.push(si.textContent || '');
    }
  }

  const sheetKey = Object.keys(entries).find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
  if (!sheetKey) throw new Error('No se encontró ninguna hoja de cálculo en el archivo .xlsx');

  const sheetXml = new DOMParser().parseFromString(
    decoder.decode(entries[sheetKey]),
    'application/xml'
  );
  const rowNodes = Array.from(sheetXml.getElementsByTagName('*')).filter((n) => n.localName === 'row');

  const matrix = rowNodes.map((r) => {
    const cells = Array.from(r.children).filter((c) => c.localName === 'c');
    return cells.map((c) => {
      const type = c.getAttribute('t');
      const vNode = Array.from(c.children).find((ch) => ch.localName === 'v' || ch.localName === 'is');
      const raw = vNode ? vNode.textContent || '' : '';
      if (type === 's') {
        const idx = parseInt(raw, 10);
        return sharedStrings[idx] ?? '';
      }
      return raw;
    });
  });

  const csvEquivalent = matrix
    .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    .join('\n');

  return parseCsvSongs(csvEquivalent);
}

/**
 * Extrae texto alineado espacialmente desde un PDF (conservando posiciones horizontales de acordes).
 */
export async function extractTextFromPdf(arrayBuffer) {
  const pdfjsLib = await ensurePdfJs();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer.slice(0) });
  const pdf = await loadingTask.promise;
  const pageTexts = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const textContent = await page.getTextContent();
    // Agrupar por coordenada Y aproximada (tolerancia 3pt)
    const rows = [];
    for (const item of textContent.items) {
      if (!item.str) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) < 3.5);
      if (!row) {
        row = { y, items: [] };
        rows.push(row);
      }
      row.items.push({ x, str: item.str, width: item.width || item.str.length * 5 });
    }

    rows.sort((a, b) => b.y - a.y);
    const lines = rows.map((r) => {
      r.items.sort((a, b) => a.x - b.x);
      let lineStr = '';
      let lastX = r.items.length ? Math.max(0, r.items[0].x - 36) : 0;
      for (const it of r.items) {
        const gap = it.x - lastX;
        if (gap > 8) {
          const spaces = Math.min(24, Math.max(1, Math.round(gap / 5.2)));
          lineStr += ' '.repeat(spaces);
        }
        lineStr += it.str;
        lastX = it.x + it.width;
      }
      return lineStr.trimEnd();
    });

    pageTexts.push(lines.join('\n'));
  }

  return {
    pageCount: pdf.numPages,
    text: pageTexts.join('\n\n').trim()
  };
}

/**
 * Convierte un PDF o lista de imágenes en un paquete comprimido de páginas WebP ligeras listo para IndexedDB.
 */
export async function convertPdfToWebpPages(arrayBuffer, { scale = 1.65, quality = 0.82, maxPages = 40, onProgress } = {}) {
  const pdfjsLib = await ensurePdfJs();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer.slice(0) });
  const pdf = await loadingTask.promise;
  const total = Math.min(pdf.numPages, maxPages);
  const pages = [];

  for (let p = 1; p <= total; p++) {
    if (onProgress) onProgress(p, total);
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;

    const blob = await canvasToWebpBlob(canvas, quality);
    pages.push({
      pageNumber: p,
      width: canvas.width,
      height: canvas.height,
      blob
    });
  }

  return {
    totalPages: pdf.numPages,
    importedPages: pages.length,
    pages
  };
}

/**
 * Convierte un archivo de imagen (JPG/PNG/WebP) en una página WebP optimizada para Partituras.
 */
export async function convertImageFileToWebpPage(file, { maxDimension = 1800, quality = 0.84 } = {}) {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;
  if (width > maxDimension || height > maxDimension) {
    const ratio = Math.min(maxDimension / width, maxDimension / height);
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  if (bitmap.close) bitmap.close();

  const blob = await canvasToWebpBlob(canvas, quality);
  return {
    pageNumber: 1,
    width,
    height,
    blob
  };
}

function canvasToWebpBlob(canvas, quality = 0.82) {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          canvas.toBlob((fallback) => resolve(fallback), 'image/jpeg', quality);
        }
      },
      'image/webp',
      quality
    );
  });
}

/**
 * Lector maestro universal: recibe cualquier `File` y devuelve una lista normalizada de elementos importados.
 * Cada elemento indica: `{ kind: 'song' | 'lyric' | 'score-analysis', title, artist, key, content, source, analysis }`
 */
export async function readAnyMusicalFile(file) {
  const name = file.name || 'archivo';
  const lower = name.toLowerCase();
  const baseTitle = cleanTitleFromFilename(name);

  // 1. MusicXML / MXL
  if (/\.(musicxml|mxl|xml)$/i.test(lower)) {
    const buf = await file.arrayBuffer();
    const analysis = await parseMusicXML(buf);
    return [{
      kind: 'score-analysis',
      title: analysis.title || baseTitle,
      artist: analysis.composer || '',
      key: analysis.key || 'C',
      content: analysis.chordSheetText,
      source: 'musicxml',
      analysis
    }];
  }

  // 2. MIDI
  if (/\.(mid|midi)$/i.test(lower)) {
    const buf = await file.arrayBuffer();
    const analysis = parseMIDI(buf);
    return [{
      kind: 'score-analysis',
      title: analysis.title !== 'Secuencia MIDI' ? analysis.title : baseTitle,
      artist: '',
      key: analysis.key || 'C',
      content: analysis.chordSheetText,
      source: 'midi',
      analysis
    }];
  }

  // 3. ChordPro / TXT / MD
  if (/\.(txt|cho|chordpro|chopro|crd|pro|md)$/i.test(lower)) {
    const rawText = await file.text();
    let title = baseTitle;
    let artist = '';
    let key = '';

    const titleDir = rawText.match(/\{(?:t|title):\s*([^}]+)\}/i);
    if (titleDir) title = titleDir[1].trim();
    const artistDir = rawText.match(/\{(?:st|subtitle|artist):\s*([^}]+)\}/i);
    if (artistDir) artist = artistDir[1].trim();
    const keyDir = rawText.match(/\{key:\s*([^}]+)\}/i);
    if (keyDir) key = keyDir[1].trim();

    const cleaned = rawText
      .replace(/\{(?:t|title|st|subtitle|artist|key):[^}]+\}\r?\n?/gi, '')
      .trim();

    const hasChords = /\.(cho|chordpro|chopro|crd|pro)$/i.test(lower) || detectTextHasChords(cleaned);
    return [{
      kind: hasChords ? 'song' : 'lyric',
      title,
      artist,
      key,
      content: cleaned,
      source: 'file'
    }];
  }

  // 4. DOCX
  if (/\.docx$/i.test(lower)) {
    const buf = await file.arrayBuffer();
    const text = await readDocxBuffer(buf);
    return [{
      kind: detectTextHasChords(text) ? 'song' : 'lyric',
      title: baseTitle,
      artist: '',
      key: '',
      content: text,
      source: 'docx'
    }];
  }

  // 5. ODT
  if (/\.odt$/i.test(lower)) {
    const buf = await file.arrayBuffer();
    const text = await readOdtBuffer(buf);
    return [{
      kind: detectTextHasChords(text) ? 'song' : 'lyric',
      title: baseTitle,
      artist: '',
      key: '',
      content: text,
      source: 'odt'
    }];
  }

  // 6. Samsung Notes (.sdocx)
  if (/\.sdocx$/i.test(lower)) {
    const buf = await file.arrayBuffer();
    const text = await readSdocxBuffer(buf);
    return [{
      kind: detectTextHasChords(text) ? 'song' : 'lyric',
      title: baseTitle,
      artist: '',
      key: '',
      content: text,
      source: 'sdocx'
    }];
  }

  // 7. RTF
  if (/\.rtf$/i.test(lower)) {
    const raw = await file.text();
    const text = parseRtfText(raw);
    return [{
      kind: detectTextHasChords(text) ? 'song' : 'lyric',
      title: baseTitle,
      artist: '',
      key: '',
      content: text,
      source: 'rtf'
    }];
  }

  // 8. HTML
  if (/\.(html|htm)$/i.test(lower)) {
    const raw = await file.text();
    const parsed = parseHtmlSongText(raw, baseTitle);
    return [{
      kind: detectTextHasChords(parsed.content) ? 'song' : 'lyric',
      title: parsed.title || baseTitle,
      artist: '',
      key: '',
      content: parsed.content,
      source: 'html'
    }];
  }

  // 9. CSV
  if (/\.csv$/i.test(lower)) {
    const raw = await file.text();
    const rows = parseCsvSongs(raw);
    return rows.map((r) => ({
      kind: detectTextHasChords(r.content) ? 'song' : 'lyric',
      title: r.title,
      artist: r.artist,
      key: r.key,
      content: r.content,
      source: 'csv'
    }));
  }

  // 10. XLSX
  if (/\.xlsx$/i.test(lower)) {
    const buf = await file.arrayBuffer();
    const rows = await readXlsxBuffer(buf);
    return rows.map((r) => ({
      kind: detectTextHasChords(r.content) ? 'song' : 'lyric',
      title: r.title,
      artist: r.artist,
      key: r.key,
      content: r.content,
      source: 'xlsx'
    }));
  }

  // 11. PDF (extracción de texto si contiene capa textual)
  if (/\.pdf$/i.test(lower)) {
    const buf = await file.arrayBuffer();
    const extracted = await extractTextFromPdf(buf);
    return [{
      kind: detectTextHasChords(extracted.text) ? 'song' : 'lyric',
      title: baseTitle,
      artist: '',
      key: '',
      content: extracted.text,
      pageCount: extracted.pageCount,
      pdfBuffer: buf,
      source: 'pdf'
    }];
  }

  // 12. Paquete ZIP (procesa recursivamente todos los documentos soportados dentro del ZIP)
  if (/\.zip$/i.test(lower)) {
    const buf = await file.arrayBuffer();
    const entries = await unzipBufferEntries(buf);
    const results = [];

    for (const [entryName, bytes] of Object.entries(entries)) {
      if (entryName.startsWith('__MACOSX') || entryName.includes('/.')) continue;
      if (!/\.(txt|cho|chordpro|crd|docx|odt|sdocx|rtf|html|htm|csv|xlsx|musicxml|mxl|mid|midi)$/i.test(entryName)) {
        continue;
      }
      const baseName = entryName.split('/').pop();
      const virtualFile = new File([bytes], baseName);
      try {
        const subItems = await readAnyMusicalFile(virtualFile);
        results.push(...subItems);
      } catch {
        // Continuar con los demás archivos del lote ZIP
      }
    }
    return results;
  }

  // Fallback texto plano
  const fallbackText = await file.text();
  return [{
    kind: detectTextHasChords(fallbackText) ? 'song' : 'lyric',
    title: baseTitle,
    artist: '',
    key: '',
    content: fallbackText.trim(),
    source: 'file'
  }];
}

/**
 * Búsqueda web de letras y acordes utilizando la API pública de LRCLIB (CORS habilitado)
 * o extracción limpia si el usuario introduce una URL directa.
 */
export async function searchOrExtractWeb(query = '') {
  const trimmed = query.trim();
  if (!trimmed) return { mode: 'empty', results: [] };

  // Caso 1: URL directa pegada por el usuario
  if (/^https?:\/\//i.test(trimmed)) {
    // Intento de lectura directa CORS o vía lector público Jina Reader (texto limpio)
    let rawContent = '';
    try {
      const directResp = await fetch(trimmed, { method: 'GET' });
      if (directResp.ok) {
        const ct = directResp.headers.get('content-type') || '';
        const text = await directResp.text();
        if (ct.includes('html') || /<html|<body|<pre/i.test(text)) {
          const parsed = parseHtmlSongText(text, cleanTitleFromFilename(new URL(trimmed).pathname));
          return {
            mode: 'url',
            results: [{
              id: 'url-1',
              title: parsed.title,
              artist: new URL(trimmed).hostname.replace(/^www\./, ''),
              content: parsed.content,
              hasChords: detectTextHasChords(parsed.content),
              sourceUrl: trimmed
            }]
          };
        }
        rawContent = text;
      }
    } catch {
      // Si el sitio destino bloquea CORS directo, usar extracción limpia mediante r.jina.ai
      const readerResp = await fetch(`https://r.jina.ai/${trimmed}`, {
        headers: { Accept: 'text/plain' }
      });
      if (!readerResp.ok) {
        throw new Error('No se pudo extraer la página solicitada (bloqueo de origen o sin conexión).');
      }
      rawContent = await readerResp.text();
    }

    const titleMatch = rawContent.match(/^Title:\s*(.+)$/m);
    const cleanedBody = rawContent
      .replace(/^Title:.*$/m, '')
      .replace(/^URL Source:.*$/m, '')
      .replace(/^Markdown Content:\s*/m, '')
      .trim();

    return {
      mode: 'url',
      results: [{
        id: 'url-extracted',
        title: titleMatch ? titleMatch[1].trim() : cleanTitleFromFilename(new URL(trimmed).pathname),
        artist: new URL(trimmed).hostname.replace(/^www\./, ''),
        content: cleanedBody,
        hasChords: detectTextHasChords(cleanedBody),
        sourceUrl: trimmed
      }]
    };
  }

  // Caso 2: Búsqueda de canciones por título/artista en catálogo abierto LRCLIB
  const apiUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(trimmed)}`;
  const resp = await fetch(apiUrl, { headers: { Accept: 'application/json' } });
  if (!resp.ok) {
    throw new Error('El servicio de búsqueda web no está disponible temporalmente.');
  }

  const data = await resp.json();
  const results = (Array.isArray(data) ? data : [])
    .filter((item) => item && (item.plainLyrics || item.syncedLyrics))
    .slice(0, 12)
    .map((item) => {
      const content = (item.plainLyrics || item.syncedLyrics.replace(/\[\d{2}:\d{2}\.\d{2,3}\]\s*/g, '')).trim();
      return {
        id: `web-${item.id}`,
        title: item.trackName || item.name || trimmed,
        artist: item.artistName || '',
        album: item.albumName || '',
        content,
        hasChords: detectTextHasChords(content)
      };
    });

  return {
    mode: 'search',
    results
  };
}
