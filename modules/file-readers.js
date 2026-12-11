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

/**
 * Expande una línea ChordPro con [Acordes] intercalados a formato monoespaciado de acordes arriba.
 */
function expandInlineChordProLine(line = '') {
  if (!/\[([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[^[\]]{0,12}\]/.test(line)) {
    return [line];
  }
  const rx = /\[([^\]]+)\]/g;
  let lyric = '';
  const chords = [];
  let lastIdx = 0;
  let m;
  while ((m = rx.exec(line)) !== null) {
    lyric += line.slice(lastIdx, m.index);
    const tok = m[1].trim();
    if (/^([A-G]|Do|Re|Mi|Fa|Sol|La|Si)/i.test(tok) && tok.length <= 12) {
      chords.push({ col: lyric.length, chord: tok });
    } else {
      lyric += `[${tok}]`;
    }
    lastIdx = rx.lastIndex;
  }
  lyric += line.slice(lastIdx);
  if (!chords.length) return [line];

  let chordLine = '';
  for (const c of chords) {
    const target = Math.max(c.col, chordLine.length ? chordLine.length + 1 : 0);
    if (target > chordLine.length) chordLine += ' '.repeat(target - chordLine.length);
    chordLine += c.chord;
  }
  return [chordLine.replace(/\s+$/, ''), lyric];
}

/**
 * Parser completo de ChordPro (.cho, .chopro, .crd, .pro):
 * extrae metadatos ({title}, {key}, {tempo}, {artist}), secciones ({soc}/{sov}/{sob}/{c})
 * y expande acordes [G] inline a formato alineado sobre la letra.
 */
export function parseChordProText(rawText = '', fallbackTitle = '') {
  const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
  let title = fallbackTitle;
  let artist = '';
  let key = '';
  let bpm = null;
  const out = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('#')) continue;

    const dir = trimmed.match(/^\{([a-z_]+)(?::\s*([^}]*))?\}$/i);
    if (dir) {
      const name = dir[1].toLowerCase();
      const val = (dir[2] || '').trim();
      if ((name === 't' || name === 'title') && val) { title = val; continue; }
      if ((name === 'st' || name === 'subtitle' || name === 'artist' || name === 'a') && val) { artist = val; continue; }
      if (name === 'key' && val) { key = val; continue; }
      if ((name === 'tempo' || name === 'bpm') && val) {
        const n = parseInt(val, 10);
        if (n >= 30 && n <= 240) bpm = n;
        continue;
      }
      if (name === 'soc' || name === 'start_of_chorus') { out.push('[Coro]'); continue; }
      if (name === 'sov' || name === 'start_of_verse') { out.push(val ? `[${val}]` : '[Verso]'); continue; }
      if (name === 'sob' || name === 'start_of_bridge') { out.push(val ? `[${val}]` : '[Puente]'); continue; }
      if ((name === 'c' || name === 'comment' || name === 'ci') && val) { out.push(`[${val}]`); continue; }
      // Ignorar cierres {eoc}, {eov}, {eob}, {capo}, etc.
      continue;
    }

    const expanded = expandInlineChordProLine(rawLine);
    out.push(...expanded);
  }

  return {
    title: title || fallbackTitle || 'Canción sin título',
    artist,
    key,
    bpm,
    content: out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  };
}

/**
 * Parser interno para archivos XML de OpenSong y OpenLP (OpenLyrics).
 * Devuelve null si el XML no es de letra/acordes (ej. MusicXML).
 */
export function parseOpenSongOrOpenLpXml(xmlText = '', fallbackTitle = '') {
  if (!/<song[\s>]/i.test(xmlText)) return null;
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) return null;

  // Caso A: OpenLP / OpenLyrics (<properties><titles><title> + <lyrics><verse>)
  const verses = Array.from(doc.getElementsByTagName('*')).filter((el) => el.localName === 'verse');
  if (verses.length > 0) {
    const titleEl = Array.from(doc.getElementsByTagName('*')).find((el) => el.localName === 'title');
    const keyEl = Array.from(doc.getElementsByTagName('*')).find((el) => el.localName === 'key');
    const tempoEl = Array.from(doc.getElementsByTagName('*')).find((el) => el.localName === 'tempo');
    const blocks = [];

    for (const v of verses) {
      const nameAttr = (v.getAttribute('name') || '').toLowerCase();
      let label = '';
      if (/^c/.test(nameAttr)) label = `[Coro${nameAttr.slice(1) ? ' ' + nameAttr.slice(1) : ''}]`;
      else if (/^v/.test(nameAttr)) label = `[Verso${nameAttr.slice(1) ? ' ' + nameAttr.slice(1) : ''}]`;
      else if (/^b|^p/.test(nameAttr)) label = `[Puente${nameAttr.slice(1) ? ' ' + nameAttr.slice(1) : ''}]`;
      else if (nameAttr) label = `[${nameAttr.toUpperCase()}]`;

      const linesNodes = Array.from(v.getElementsByTagName('*')).filter((el) => el.localName === 'lines');
      const verseLines = [];
      for (const ln of linesNodes.length ? linesNodes : [v]) {
        let cur = '';
        const walk = (node) => {
          if (node.nodeType === 3) cur += node.nodeValue || '';
          else if (node.localName === 'br') cur += '\n';
          else if (node.localName === 'chord') {
            const cname = node.getAttribute('name') || node.textContent || '';
            if (cname) cur += `[${cname.trim()}]`;
          } else {
            for (const ch of node.childNodes || []) walk(ch);
          }
        };
        walk(ln);
        for (const sub of cur.split('\n')) {
          const expanded = expandInlineChordProLine(sub.trimEnd());
          verseLines.push(...expanded);
        }
      }
      const body = verseLines.join('\n').trim();
      if (body) blocks.push(label ? `${label}\n${body}` : body);
    }

    const content = blocks.join('\n\n').trim();
    if (!content) return null;
    const bpmNum = tempoEl ? parseInt(tempoEl.textContent, 10) : null;
    return {
      kind: detectTextHasChords(content) ? 'song' : 'lyric',
      title: (titleEl?.textContent || '').trim() || fallbackTitle,
      artist: '',
      key: (keyEl?.textContent || '').trim(),
      bpm: bpmNum >= 30 && bpmNum <= 240 ? bpmNum : null,
      content,
      source: 'openlp'
    };
  }

  // Caso B: OpenSong (<song><title> + <lyrics> con líneas ".G  C" y "[V1]")
  const lyricsEl = Array.from(doc.getElementsByTagName('*')).find((el) => el.localName === 'lyrics');
  if (lyricsEl && lyricsEl.textContent) {
    const titleEl = Array.from(doc.getElementsByTagName('*')).find((el) => el.localName === 'title');
    const keyEl = Array.from(doc.getElementsByTagName('*')).find((el) => el.localName === 'key');
    const tempoEl = Array.from(doc.getElementsByTagName('*')).find((el) => el.localName === 'tempo');
    const rawLines = lyricsEl.textContent.replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    for (const ln of rawLines) {
      if (ln.startsWith(';')) continue;
      if (/^\[V(\d*)\]$/i.test(ln.trim())) {
        const n = ln.trim().match(/^\[V(\d*)\]$/i)[1];
        out.push(n ? `[Verso ${n}]` : '[Verso]');
      } else if (/^\[C(\d*)\]$/i.test(ln.trim())) {
        const n = ln.trim().match(/^\[C(\d*)\]$/i)[1];
        out.push(n ? `[Coro ${n}]` : '[Coro]');
      } else if (/^\[B(\d*)\]$/i.test(ln.trim())) {
        const n = ln.trim().match(/^\[B(\d*)\]$/i)[1];
        out.push(n ? `[Puente ${n}]` : '[Puente]');
      } else if (ln.startsWith('.')) {
        out.push(ln.slice(1).replace(/\s+$/, ''));
      } else if (ln.startsWith(' ')) {
        out.push(ln.slice(1).replace(/_/g, ''));
      } else {
        out.push(ln.replace(/_/g, ''));
      }
    }
    const content = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    const bpmNum = tempoEl ? parseInt(tempoEl.textContent, 10) : null;
    return {
      kind: detectTextHasChords(content) ? 'song' : 'lyric',
      title: (titleEl?.textContent || '').trim() || fallbackTitle,
      artist: '',
      key: (keyEl?.textContent || '').trim(),
      bpm: bpmNum >= 30 && bpmNum <= 240 ? bpmNum : null,
      content,
      source: 'opensong'
    };
  }

  return null;
}

/**
 * Parser interno para FreeShow (.show) y colecciones JSON de canciones/letras.
 */
export function parseFreeShowOrJsonSongs(jsonText = '', fallbackTitle = '') {
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch {
    return [];
  }

  // FreeShow .show suele ser [id, { name, slides, layouts }] o { name, slides }
  const showObj = Array.isArray(data) && data.length === 2 && data[1]?.slides ? data[1] : (data?.slides ? data : null);
  if (showObj && showObj.slides && typeof showObj.slides === 'object') {
    const title = String(showObj.name || fallbackTitle || 'Canción').trim();
    const blocks = [];
    for (const slide of Object.values(showObj.slides)) {
      const group = slide?.group ? `[${slide.group}]` : '';
      const slideLines = [];
      for (const item of slide?.items || []) {
        for (const line of item?.lines || []) {
          const txt = (line?.text || []).map((t) => t?.value || '').join('').trimEnd();
          if (txt) slideLines.push(txt);
        }
      }
      if (slideLines.length) {
        blocks.push(group ? `${group}\n${slideLines.join('\n')}` : slideLines.join('\n'));
      }
    }
    const content = blocks.join('\n\n').trim();
    if (content) {
      return [{
        kind: detectTextHasChords(content) ? 'song' : 'lyric',
        title,
        artist: '',
        key: '',
        content,
        source: 'freeshow'
      }];
    }
  }

  // Arreglo o envoltorio JSON estándar { songs: [...] } / [...]
  const list = Array.isArray(data) ? data : (Array.isArray(data?.songs) ? data.songs : (Array.isArray(data?.lyrics) ? data.lyrics : (data?.content ? [data] : [])));
  return list
    .filter((it) => it && typeof (it.content || it.text || it.lyrics) === 'string' && (it.content || it.text || it.lyrics).trim())
    .map((it, idx) => {
      const text = String(it.content || it.text || it.lyrics).trim();
      return {
        kind: detectTextHasChords(text) ? 'song' : 'lyric',
        title: String(it.title || it.name || `${fallbackTitle} ${idx + 1}`).trim(),
        artist: String(it.artist || '').trim(),
        key: String(it.key || it.originalKey || '').trim(),
        content: text,
        source: 'json'
      };
    });
}

/**
 * Descomprime archivos .zip y .osz (OpenLP) respetando la jerarquía de carpetas como folderPath.
 */
async function readZipMusicalArchive(arrayBuffer) {
  const entries = await unzipBufferEntries(arrayBuffer);
  const results = [];
  const decoder = new TextDecoder('utf-8');

  for (const [entryPath, bytes] of Object.entries(entries)) {
    if (!entryPath || entryPath.endsWith('/') || entryPath.includes('__MACOSX/') || entryPath.split('/').pop().startsWith('.')) {
      continue;
    }
    const parts = entryPath.split('/').filter(Boolean);
    const fileName = parts.pop() || 'archivo';
    const folderPath = parts.join('/');
    const lower = fileName.toLowerCase();

    try {
      let subItems = [];
      if (/\.(txt|cho|chordpro|chopro|crd|pro|md)$/i.test(lower)) {
        const raw = decoder.decode(bytes);
        const parsed = parseChordProText(raw, cleanTitleFromFilename(fileName));
        const hasChords = /\.(cho|chordpro|chopro|crd|pro)$/i.test(lower) || detectTextHasChords(parsed.content);
        subItems = [{ kind: hasChords ? 'song' : 'lyric', ...parsed, source: 'zip' }];
      } else if (/\.xml$/i.test(lower)) {
        const raw = decoder.decode(bytes);
        const osItem = parseOpenSongOrOpenLpXml(raw, cleanTitleFromFilename(fileName));
        if (osItem) subItems = [osItem];
      } else if (/\.(show|json)$/i.test(lower)) {
        subItems = parseFreeShowOrJsonSongs(decoder.decode(bytes), cleanTitleFromFilename(fileName));
      } else if (/\.html?$/i.test(lower)) {
        const parsed = parseHtmlSongText(decoder.decode(bytes), cleanTitleFromFilename(fileName));
        subItems = [{ kind: detectTextHasChords(parsed.content) ? 'song' : 'lyric', title: parsed.title, artist: '', key: '', content: parsed.content, source: 'zip' }];
      } else if (/\.rtf$/i.test(lower)) {
        const text = parseRtfText(decoder.decode(bytes));
        subItems = [{ kind: detectTextHasChords(text) ? 'song' : 'lyric', title: cleanTitleFromFilename(fileName), artist: '', key: '', content: text, source: 'zip' }];
      } else if (/\.csv$/i.test(lower)) {
        subItems = parseCsvSongs(decoder.decode(bytes)).map((r) => ({
          kind: detectTextHasChords(r.content) ? 'song' : 'lyric',
          title: r.title, artist: r.artist, key: r.key, content: r.content, source: 'zip'
        }));
      } else if (/\.docx$/i.test(lower)) {
        const text = await readDocxBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        subItems = [{ kind: detectTextHasChords(text) ? 'song' : 'lyric', title: cleanTitleFromFilename(fileName), artist: '', key: '', content: text, source: 'zip' }];
      } else if (/\.odt$/i.test(lower)) {
        const text = await readOdtBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        subItems = [{ kind: detectTextHasChords(text) ? 'song' : 'lyric', title: cleanTitleFromFilename(fileName), artist: '', key: '', content: text, source: 'zip' }];
      }

      for (const item of subItems) {
        if ((item.content || '').trim()) {
          results.push({ ...item, folderPath });
        }
      }
    } catch {
      // Omitir archivos no soportados o dañados dentro del ZIP sin detener el lote
    }
  }
  return results;
}

/**
 * Limpiador inteligente para pegado desde portapapeles (LaCuerda, CifraClub, Word, ChordPro, WhatsApp).
 */
export function cleanPastedSongContent(htmlStr = '', plainStr = '') {
  let meta = { title: '', key: '', bpm: null };
  let text = '';

  if (htmlStr && /<pre[\s>]/i.test(htmlStr)) {
    const doc = new DOMParser().parseFromString(htmlStr, 'text/html');
    doc.querySelectorAll('script, style, nav, footer, button').forEach((n) => n.remove());
    const pres = Array.from(doc.querySelectorAll('pre'));
    if (pres.length) {
      pres.sort((a, b) => (b.textContent || '').length - (a.textContent || '').length);
      text = (pres[0].textContent || '').replace(/\u00A0/g, ' ');
    }
  }

  if (!text) {
    text = String(plainStr || '').replace(/\u00A0/g, ' ');
  }

  text = text
    .replace(/\u200B|\u200C|\u200D|\uFEFF/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ');

  // Si contiene directivas ChordPro o acordes inline [G], convertir automáticamente
  if (/\{(?:t|title|key|tempo|bpm|soc|start_of_chorus|sov|sob|c|comment)/i.test(text) || /\[([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[^[\]]{0,10}\]/.test(text)) {
    const parsed = parseChordProText(text, '');
    meta.title = parsed.title && parsed.title !== 'Canción sin título' ? parsed.title : '';
    meta.key = parsed.key || '';
    meta.bpm = parsed.bpm || null;
    text = parsed.content;
  } else {
    text = text
      .split('\n')
      .map((ln) => ln.replace(/[ \t]+$/g, ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');
  }

  return { text, ...meta };
}

export async function readAnyMusicalFile(file) {
  const name = file.name || 'archivo';
  const lower = name.toLowerCase();
  const baseTitle = cleanTitleFromFilename(name);

  // 1. XML: detectar primero OpenSong / OpenLP antes de MusicXML
  if (/\.xml$/i.test(lower)) {
    const rawXml = await file.text();
    const osItem = parseOpenSongOrOpenLpXml(rawXml, baseTitle);
    if (osItem) return [osItem];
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

  // 1b. MusicXML / MXL
  if (/\.(musicxml|mxl)$/i.test(lower)) {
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

  // 3. ChordPro / TXT / MD (con soporte completo de directivas y expansión [Acordes])
  if (/\.(txt|cho|chordpro|chopro|crd|pro|md)$/i.test(lower)) {
    const rawText = await file.text();
    const parsed = parseChordProText(rawText, baseTitle);
    const hasChords = /\.(cho|chordpro|chopro|crd|pro)$/i.test(lower) || detectTextHasChords(parsed.content);
    return [{
      kind: hasChords ? 'song' : 'lyric',
      title: parsed.title,
      artist: parsed.artist,
      key: parsed.key,
      bpm: parsed.bpm,
      content: parsed.content,
      source: 'file'
    }];
  }

  // 3b. Archivos .zip y .osz (OpenLP) respetando estructura de carpetas
  if (/\.(zip|osz)$/i.test(lower)) {
    const buf = await file.arrayBuffer();
    return readZipMusicalArchive(buf);
  }

  // 3c. FreeShow (.show) y colecciones JSON
  if (/\.(show|json)$/i.test(lower)) {
    const raw = await file.text();
    return parseFreeShowOrJsonSongs(raw, baseTitle);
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
    // Intento 1: Proxy interno Cloudflare Pages Function (/api/import-url) sin bloqueos CORS
    try {
      const apiResp = await fetch('/api/import-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed })
      });
      if (apiResp.ok) {
        const data = await apiResp.json();
        if (data?.content && String(data.content).trim().length >= 20) {
          return {
            mode: 'url',
            results: [{
              id: 'url-cf-1',
              title: data.title || cleanTitleFromFilename(new URL(trimmed).pathname),
              artist: new URL(trimmed).hostname.replace(/^www\./, ''),
              key: data.key || '',
              content: String(data.content).trim(),
              hasChords: detectTextHasChords(data.content),
              sourceUrl: trimmed
            }]
          };
        }
      }
    } catch {
      // Fallback transparente si corre en modo offline o sin Cloudflare Functions
    }

    // Intento 2: lectura directa CORS o vía lector público Jina Reader (texto limpio)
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

/**
 * Extrae una matriz 2D [fila][columna] desde archivos Excel (.xlsx) o CSV/TSV
 * preservando el índice real de columna (atributo r="B3") para importar Medleys.
 */
/**
 * Extrae columnas o recuadros lado a lado desde un PDF como matriz tabular (string[][]) para importar Medleys.
 */
async function extractPdfTabularMatrix(arrayBuffer) {
  const pdfjsLib = await ensurePdfJs();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer.slice(0) });
  const pdf = await loadingTask.promise;
  const pageMatrices = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const textContent = await page.getTextContent();
    const rawItems = [];
    for (const item of textContent.items) {
      const str = String(item.str || '').trim();
      if (!str) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      const width = item.width || str.length * 5;
      rawItems.push({ x, y, endX: x + width, str });
    }
    if (!rawItems.length) continue;

    // Agrupar en filas horizontales (tolerancia 4pt)
    const yRows = [];
    for (const it of rawItems) {
      let row = yRows.find((r) => Math.abs(r.y - it.y) < 4);
      if (!row) {
        row = { y: it.y, items: [] };
        yRows.push(row);
      }
      row.items.push(it);
    }
    yRows.sort((a, b) => b.y - a.y);

    // Combinar fragmentos cercanos de la misma celda (separación <= 14pt)
    const cellRows = yRows.map((r) => {
      r.items.sort((a, b) => a.x - b.x);
      const cells = [];
      for (const it of r.items) {
        const last = cells[cells.length - 1];
        if (last && (it.x - last.endX) <= 14) {
          last.text += ((it.x - last.endX) > 2 ? ' ' : '') + it.str;
          last.endX = Math.max(last.endX, it.endX);
        } else {
          cells.push({ x: it.x, endX: it.endX, text: it.str });
        }
      }
      return cells;
    });

    // Agrupar coordenadas X iniciales en columnas lógicas (tolerancia 28pt)
    const allX = cellRows.flat().map((c) => c.x).sort((a, b) => a - b);
    const colAnchors = [];
    for (const xVal of allX) {
      if (!colAnchors.length || (xVal - colAnchors[colAnchors.length - 1]) > 28) {
        colAnchors.push(xVal);
      }
    }
    if (!colAnchors.length) continue;

    const pageMatrix = cellRows.map((cells) => {
      const rowArr = new Array(colAnchors.length).fill('');
      for (const c of cells) {
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < colAnchors.length; i++) {
          const d = Math.abs(c.x - colAnchors[i]);
          if (d < bestDist) { bestDist = d; bestIdx = i; }
        }
        rowArr[bestIdx] = rowArr[bestIdx] ? `${rowArr[bestIdx]} ${c.text.trim()}` : c.text.trim();
      }
      return rowArr;
    }).filter((rowArr) => rowArr.some((v) => v !== ''));

    if (pageMatrix.length) pageMatrices.push(pageMatrix);
  }

  if (!pageMatrices.length) return [];
  if (pageMatrices.length === 1) return pageMatrices[0];

  // Combinar páginas como columnas contiguas para preservar todos los Medleys de cada hoja
  const totalCols = pageMatrices.reduce((sum, m) => sum + (m[0]?.length || 0), 0);
  const maxRows = Math.max(...pageMatrices.map((m) => m.length));
  const combined = Array.from({ length: maxRows }, () => new Array(totalCols).fill(''));
  let colOffset = 0;
  for (const pm of pageMatrices) {
    const cols = pm[0]?.length || 0;
    for (let r = 0; r < pm.length; r++) {
      for (let c = 0; c < cols; c++) {
        combined[r][colOffset + c] = pm[r][c] || '';
      }
    }
    colOffset += cols;
  }
  return combined;
}

export async function readTabularMatrix(file) {
  const lower = (file?.name || '').toLowerCase();
  if (lower.endsWith('.pdf') || file?.type === 'application/pdf') {
    const buf = await file.arrayBuffer();
    return extractPdfTabularMatrix(buf);
  }
  if (lower.endsWith('.xlsx')) {
    const buf = await file.arrayBuffer();
    const entries = await unzipBufferEntries(buf);
    const decoder = new TextDecoder('utf-8');
    const sharedStrings = [];
    if (entries['xl/sharedStrings.xml']) {
      const sstXml = new DOMParser().parseFromString(decoder.decode(entries['xl/sharedStrings.xml']), 'application/xml');
      const siNodes = Array.from(sstXml.getElementsByTagName('*')).filter((n) => n.localName === 'si');
      for (const si of siNodes) sharedStrings.push(si.textContent || '');
    }
    const sheetKey = Object.keys(entries).find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
    if (!sheetKey) throw new Error('No se encontró ninguna hoja en el archivo Excel (.xlsx).');
    const sheetXml = new DOMParser().parseFromString(decoder.decode(entries[sheetKey]), 'application/xml');
    const rowNodes = Array.from(sheetXml.getElementsByTagName('*')).filter((n) => n.localName === 'row');
    const colLettersToIndex = (ref) => {
      const m = String(ref || '').match(/^([A-Z]+)/i);
      if (!m) return -1;
      let idx = 0;
      for (const ch of m[1].toUpperCase()) idx = idx * 26 + (ch.charCodeAt(0) - 64);
      return idx - 1;
    };
    const matrix = [];
    for (const r of rowNodes) {
      const cells = Array.from(r.children).filter((c) => c.localName === 'c');
      const rowArr = [];
      let fallbackCol = 0;
      for (const c of cells) {
        const colIdx = colLettersToIndex(c.getAttribute('r'));
        const target = colIdx >= 0 ? colIdx : fallbackCol;
        fallbackCol = target + 1;
        const type = c.getAttribute('t');
        const vNode = Array.from(c.children).find((ch) => ch.localName === 'v' || ch.localName === 'is');
        const raw = vNode ? vNode.textContent || '' : '';
        const val = type === 's' ? (sharedStrings[parseInt(raw, 10)] ?? '') : raw;
        while (rowArr.length <= target) rowArr.push('');
        rowArr[target] = String(val).trim();
      }
      if (rowArr.some((v) => v !== '')) matrix.push(rowArr);
    }
    return matrix;
  }

  // CSV / TSV
  const text = await file.text();
  const sep = text.includes('\t') && !text.includes(',') ? '\t' : (text.includes(';') && !text.includes(',') ? ';' : ',');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '"' && inQuotes && next === '"') { cell += '"'; i++; }
    else if (ch === '"') { inQuotes = !inQuotes; }
    else if (ch === sep && !inQuotes) { row.push(cell.trim()); cell = ''; }
    else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && next === '\n') i++;
      row.push(cell.trim());
      if (row.some((v) => v !== '')) rows.push(row);
      row = []; cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}
