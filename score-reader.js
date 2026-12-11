/**
 * score-reader.js
 * Parser nativo de MusicXML (.xml / .musicxml / .mxl comprimido) y MIDI (.mid / .midi),
 * utilidades de análisis armónico por compás y constante oficial GEMINI_MODELS_FALLBACK.
 * Compatible tanto con navegador como con Cloudflare Pages Functions (ESM puro).
 */

export const GEMINI_MODELS_FALLBACK = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite'
];

const PITCH_NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PITCH_NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

const STEP_TO_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const FIFTHS_TO_KEY = {
  '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb', '-2': 'Bb', '-1': 'F',
  '0': 'C', '1': 'G', '2': 'D', '3': 'A', '4': 'E', '5': 'B', '6': 'F#', '7': 'C#'
};

const FIFTHS_TO_MINOR_KEY = {
  '-7': 'Abm', '-6': 'Ebm', '-5': 'Bbm', '-4': 'Fm', '-3': 'Cm', '-2': 'Gm', '-1': 'Dm',
  '0': 'Am', '1': 'Em', '2': 'Bm', '3': 'F#m', '4': 'C#m', '5': 'G#m', '6': 'D#m', '7': 'A#m'
};

const KIND_MAP = {
  major: '',
  minor: 'm',
  augmented: 'aug',
  diminished: 'dim',
  dominant: '7',
  'major-seventh': 'maj7',
  'minor-seventh': 'm7',
  'diminished-seventh': 'dim7',
  'augmented-seventh': 'aug7',
  'half-diminished': 'm7b5',
  'major-minor': 'mMaj7',
  'major-sixth': '6',
  'minor-sixth': 'm6',
  'dominant-ninth': '9',
  'major-ninth': 'maj9',
  'minor-ninth': 'm9',
  'dominant-11th': '11',
  'minor-11th': 'm11',
  'dominant-13th': '13',
  'suspended-second': 'sus2',
  'suspended-fourth': 'sus4',
  power: '5'
};

/**
 * Plantillas de acordes para inferencia armónica desde conjuntos de alturas (pitch classes)
 */
const CHORD_TEMPLATES = [
  { suffix: '', intervals: [0, 4, 7], bonus: 0.25 },
  { suffix: 'm', intervals: [0, 3, 7], bonus: 0.24 },
  { suffix: '7', intervals: [0, 4, 7, 10], bonus: 0.18 },
  { suffix: 'm7', intervals: [0, 3, 7, 10], bonus: 0.18 },
  { suffix: 'maj7', intervals: [0, 4, 7, 11], bonus: 0.16 },
  { suffix: 'sus4', intervals: [0, 5, 7], bonus: 0.1 },
  { suffix: 'sus2', intervals: [0, 2, 7], bonus: 0.08 },
  { suffix: 'dim', intervals: [0, 3, 6], bonus: 0.12 },
  { suffix: 'm7b5', intervals: [0, 3, 6, 10], bonus: 0.12 },
  { suffix: 'aug', intervals: [0, 4, 8], bonus: 0.08 }
];

function formatPitchClass(pc, preferFlats = false) {
  const idx = ((pc % 12) + 12) % 12;
  return preferFlats ? PITCH_NAMES_FLAT[idx] : PITCH_NAMES_SHARP[idx];
}

/**
 * Infiere el acorde más probable a partir de notas ponderadas por duración [{ pc, midi, weight }]
 */
export function inferChordFromNotes(notes = [], preferFlats = false) {
  if (!notes || notes.length === 0) return null;

  const pcWeights = new Array(12).fill(0);
  let lowestMidi = Infinity;
  let lowestPc = null;
  let totalWeight = 0;

  for (const n of notes) {
    const pc = ((n.pc % 12) + 12) % 12;
    const w = n.weight || 1;
    pcWeights[pc] += w;
    totalWeight += w;
    if (typeof n.midi === 'number' && n.midi < lowestMidi) {
      lowestMidi = n.midi;
      lowestPc = pc;
    }
  }

  if (totalWeight <= 0) return null;

  // Si solo suena una clase de altura, devolver nota con quinta o acorde mayor simple
  const activePcs = pcWeights.map((w, i) => (w > 0 ? i : -1)).filter((i) => i !== -1);
  if (activePcs.length === 1) {
    return formatPitchClass(activePcs[0], preferFlats);
  }

  let bestChord = null;
  let bestScore = -Infinity;

  for (let root = 0; root < 12; root++) {
    for (const tpl of CHORD_TEMPLATES) {
      const chordPcs = new Set(tpl.intervals.map((iv) => (root + iv) % 12));
      let inChordWeight = 0;
      let outChordWeight = 0;
      let matchedTones = 0;

      for (let pc = 0; pc < 12; pc++) {
        if (pcWeights[pc] <= 0) continue;
        if (chordPcs.has(pc)) {
          inChordWeight += pcWeights[pc];
          matchedTones++;
        } else {
          outChordWeight += pcWeights[pc];
        }
      }

      if (pcWeights[root] <= 0) continue; // Exigir presencia de la fundamental

      let score = (inChordWeight - outChordWeight * 0.85) / totalWeight + tpl.bonus;
      score += (matchedTones / tpl.intervals.length) * 0.35;
      if (lowestPc === root) score += 0.28;

      if (score > bestScore) {
        bestScore = score;
        const rootName = formatPitchClass(root, preferFlats);
        let slash = '';
        if (lowestPc !== null && lowestPc !== root && chordPcs.has(lowestPc) && pcWeights[lowestPc] / totalWeight > 0.26) {
          slash = '/' + formatPitchClass(lowestPc, preferFlats);
        }
        bestChord = `${rootName}${tpl.suffix}${slash}`;
      }
    }
  }

  return bestChord;
}

/**
 * Descomprime un archivo ZIP / MXL en memoria usando DecompressionStream nativo.
 * Devuelve un mapa { filename: Uint8Array }.
 */
export async function unzipBufferEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const decoder = new TextDecoder('utf-8');
  const entries = {};

  // Buscar End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new Error('Archivo comprimido ZIP/MXL inválido.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  let ptr = centralDirOffset;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (ptr + 46 > bytes.length || view.getUint32(ptr, true) !== 0x02014b50) break;

    const compressionMethod = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const fileNameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);

    const fileName = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + fileNameLen));
    ptr += 46 + fileNameLen + extraLen + commentLen;

    if (fileName.endsWith('/')) continue;

    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedSlice = bytes.subarray(dataStart, dataStart + compressedSize);

    if (compressionMethod === 0) {
      entries[fileName] = compressedSlice;
    } else if (compressionMethod === 8 && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(compressedSlice);
      writer.close();
      const resp = new Response(ds.readable);
      const outBuf = await resp.arrayBuffer();
      entries[fileName] = new Uint8Array(outBuf);
    }
  }

  return entries;
}

/**
 * Parsea un documento MusicXML (texto XML o binario .mxl comprimido).
 */
export async function parseMusicXML(input) {
  let xmlText = '';
  if (typeof input === 'string') {
    xmlText = input;
  } else if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    const buf = input instanceof ArrayBuffer ? input : input.buffer;
    const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    // Detectar firma PK (archivo .mxl comprimido)
    if (head[0] === 0x50 && head[1] === 0x4b) {
      const entries = await unzipBufferEntries(buf);
      const decoder = new TextDecoder('utf-8');
      let rootFile = null;
      if (entries['META-INF/container.xml']) {
        const containerXml = decoder.decode(entries['META-INF/container.xml']);
        const m = containerXml.match(/full-path=["']([^"']+)["']/i);
        if (m && entries[m[1]]) rootFile = m[1];
      }
      if (!rootFile) {
        rootFile = Object.keys(entries).find(
          (name) => !name.startsWith('META-INF/') && /\.(musicxml|xml)$/i.test(name)
        );
      }
      if (!rootFile) throw new Error('No se encontró partitura XML dentro del contenedor .mxl');
      xmlText = decoder.decode(entries[rootFile]);
    } else {
      xmlText = new TextDecoder('utf-8').decode(buf);
    }
  }

  if (typeof DOMParser === 'undefined') {
    throw new Error('DOMParser no está disponible en este entorno.');
  }

  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const parserErr = doc.querySelector('parsererror');
  if (parserErr) {
    throw new Error('El archivo MusicXML contiene XML mal formado.');
  }

  const title =
    doc.querySelector('work > work-title')?.textContent?.trim() ||
    doc.querySelector('movement-title')?.textContent?.trim() ||
    'Partitura MusicXML';

  const composer =
    doc.querySelector('identification > creator[type="composer"]')?.textContent?.trim() ||
    doc.querySelector('identification > creator')?.textContent?.trim() ||
    '';

  let fifths = 0;
  let mode = 'major';
  const fifthsEl = doc.querySelector('attributes > key > fifths');
  const modeEl = doc.querySelector('attributes > key > mode');
  if (fifthsEl) fifths = parseInt(fifthsEl.textContent.trim(), 10) || 0;
  if (modeEl) mode = modeEl.textContent.trim().toLowerCase();

  const beats = doc.querySelector('attributes > time > beats')?.textContent?.trim() || '4';
  const beatType = doc.querySelector('attributes > time > beat-type')?.textContent?.trim() || '4';
  const timeSignature = `${beats}/${beatType}`;

  const tempoAttr = doc.querySelector('sound[tempo]')?.getAttribute('tempo') ||
    doc.querySelector('per-minute')?.textContent?.trim();
  const tempo = tempoAttr ? Math.round(parseFloat(tempoAttr)) : 100;

  const key = mode === 'minor'
    ? (FIFTHS_TO_MINOR_KEY[String(fifths)] || 'Am')
    : (FIFTHS_TO_KEY[String(fifths)] || 'C');
  const preferFlats = fifths < 0;

  // Recopilar notas, armonía explícita (<harmony>) y letra (<lyric>) por número de compás en todas las partes
  const measureMap = new Map();
  const parts = Array.from(doc.querySelectorAll('part'));

  parts.forEach((part, partIdx) => {
    const measures = Array.from(part.querySelectorAll('measure'));
    measures.forEach((measureEl, mIdx) => {
      const mNum = measureEl.getAttribute('number') || String(mIdx + 1);
      if (!measureMap.has(mNum)) {
        measureMap.set(mNum, {
          number: mNum,
          explicitChords: [],
          notes: [],
          lyrics: []
        });
      }
      const bucket = measureMap.get(mNum);

      // Extraer etiquetas <harmony> explícitas
      const harmonies = Array.from(measureEl.querySelectorAll('harmony'));
      for (const h of harmonies) {
        const rootStep = h.querySelector('root > root-step')?.textContent?.trim();
        if (!rootStep) continue;
        const rootAlter = parseInt(h.querySelector('root > root-alter')?.textContent || '0', 10);
        const kindRaw = h.querySelector('kind')?.textContent?.trim() || 'major';
        const kindText = h.querySelector('kind')?.getAttribute('text');
        const bassStep = h.querySelector('bass > bass-step')?.textContent?.trim();
        const bassAlter = parseInt(h.querySelector('bass > bass-alter')?.textContent || '0', 10);

        const rootPc = ((STEP_TO_SEMITONE[rootStep] || 0) + rootAlter + 12) % 12;
        const rootStr = formatPitchClass(rootPc, rootAlter < 0 || preferFlats);
        const suffix = kindText !== null && kindText !== undefined && KIND_MAP[kindRaw] === undefined
          ? kindText
          : (KIND_MAP[kindRaw] ?? '');

        let bassStr = '';
        if (bassStep) {
          const bassPc = ((STEP_TO_SEMITONE[bassStep] || 0) + bassAlter + 12) % 12;
          bassStr = '/' + formatPitchClass(bassPc, bassAlter < 0 || preferFlats);
        }

        const fullChord = `${rootStr}${suffix}${bassStr}`;
        if (bucket.explicitChords[bucket.explicitChords.length - 1] !== fullChord) {
          bucket.explicitChords.push(fullChord);
        }
      }

      // Extraer notas y sílabas de letra
      const noteEls = Array.from(measureEl.querySelectorAll('note'));
      for (const nEl of noteEls) {
        if (nEl.querySelector('rest') || nEl.querySelector('grace')) continue;
        const step = nEl.querySelector('pitch > step')?.textContent?.trim();
        const octave = parseInt(nEl.querySelector('pitch > octave')?.textContent || '4', 10);
        const alter = parseFloat(nEl.querySelector('pitch > alter')?.textContent || '0');
        const duration = parseInt(nEl.querySelector('duration')?.textContent || '1', 10) || 1;

        if (step && step in STEP_TO_SEMITONE) {
          const pc = ((STEP_TO_SEMITONE[step] + Math.round(alter)) % 12 + 12) % 12;
          const midi = 12 * (octave + 1) + pc;
          bucket.notes.push({ pc, midi, weight: duration });
        }

        // Sílabas solo de la primera parte con letra para no duplicar coros
        if (partIdx === 0) {
          const lyricText = nEl.querySelector('lyric > text')?.textContent;
          const syllabic = nEl.querySelector('lyric > syllabic')?.textContent?.trim();
          if (lyricText) {
            const suffix = syllabic === 'begin' || syllabic === 'middle' ? '' : ' ';
            bucket.lyrics.push(lyricText + suffix);
          }
        }
      }
    });
  });

  const measures = [];
  for (const [, m] of measureMap) {
    const chords = m.explicitChords.length > 0
      ? m.explicitChords
      : [inferChordFromNotes(m.notes, preferFlats)].filter(Boolean);
    measures.push({
      measure: m.number,
      chords: chords.length ? chords : ['N.C.'],
      lyrics: m.lyrics.join('').replace(/\s+/g, ' ').trim()
    });
  }

  return buildHarmonicAnalysisSummary({
    sourceType: 'MusicXML',
    title,
    composer,
    key,
    timeSignature,
    tempo,
    measures
  });
}

/**
 * Lee un entero de longitud variable (VLQ) estándar en archivos MIDI.
 */
function readMidiVLQ(bytes, offset) {
  let value = 0;
  let pos = offset;
  while (pos < bytes.length) {
    const b = bytes[pos++];
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) break;
  }
  return { value, nextOffset: pos };
}

/**
 * Parsea un archivo MIDI binario (.mid / .midi) extrayendo compases, tempo, tonalidad y progresión de acordes.
 */
export function parseMIDI(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const decoder = new TextDecoder('utf-8', { fatal: false });

  if (bytes.length < 14 || decoder.decode(bytes.subarray(0, 4)) !== 'MThd') {
    throw new Error('El archivo no tiene una cabecera MIDI estándar (MThd).');
  }

  const headerLen = view.getUint32(4, false);
  const numTracks = view.getUint16(10, false);
  const division = view.getUint16(12, false);
  const ticksPerQuarter = (division & 0x8000) === 0 ? division : 480;

  let offset = 8 + headerLen;
  let title = '';
  let tempo = 120;
  let numerator = 4;
  let denominator = 4;
  let fifths = 0;
  let isMinorKey = false;
  let hasKeySig = false;

  const noteEvents = []; // { startTick, endTick, midi, channel, velocity }
  const lyricEvents = []; // { tick, text }

  for (let t = 0; t < numTracks && offset + 8 <= bytes.length; t++) {
    const chunkId = decoder.decode(bytes.subarray(offset, offset + 4));
    const chunkLen = view.getUint32(offset + 4, false);
    const trackEnd = Math.min(bytes.length, offset + 8 + chunkLen);
    let pos = offset + 8;
    offset = trackEnd;

    if (chunkId !== 'MTrk') continue;

    let absTick = 0;
    let runningStatus = 0;
    const activeNotes = new Map();

    while (pos < trackEnd) {
      const vlq = readMidiVLQ(bytes, pos);
      absTick += vlq.value;
      pos = vlq.nextOffset;
      if (pos >= trackEnd) break;

      let status = bytes[pos];
      if (status < 0x80) {
        status = runningStatus;
      } else {
        pos++;
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        // Meta evento
        const metaType = bytes[pos++];
        const lenInfo = readMidiVLQ(bytes, pos);
        const metaLen = lenInfo.value;
        pos = lenInfo.nextOffset;
        const metaData = bytes.subarray(pos, pos + metaLen);
        pos += metaLen;

        if (metaType === 0x03 && !title) {
          const candidate = decoder.decode(metaData).trim();
          if (candidate) title = candidate;
        } else if (metaType === 0x05 || metaType === 0x01) {
          const txt = decoder.decode(metaData);
          if (txt && !txt.startsWith('@')) lyricEvents.push({ tick: absTick, text: txt });
        } else if (metaType === 0x51 && metaLen === 3) {
          const microPerBeat = (metaData[0] << 16) | (metaData[1] << 8) | metaData[2];
          if (microPerBeat > 0) tempo = Math.round(60000000 / microPerBeat);
        } else if (metaType === 0x58 && metaLen >= 2) {
          numerator = metaData[0] || 4;
          denominator = Math.pow(2, metaData[1] || 2);
        } else if (metaType === 0x59 && metaLen >= 2) {
          fifths = metaData[0] > 127 ? metaData[0] - 256 : metaData[0];
          isMinorKey = metaData[1] === 1;
          hasKeySig = true;
        }
      } else if (status === 0xf0 || status === 0xf7) {
        // SysEx
        const lenInfo = readMidiVLQ(bytes, pos);
        pos = lenInfo.nextOffset + lenInfo.value;
      } else {
        const highNibble = status & 0xf0;
        const channel = status & 0x0f;

        if (highNibble === 0xc0 || highNibble === 0xd0) {
          pos += 1;
        } else {
          const data1 = bytes[pos++];
          const data2 = bytes[pos++];

          if (channel === 9) continue; // Ignorar canal 10 de percusión GM

          if (highNibble === 0x90 && data2 > 0) {
            const key = `${channel}:${data1}`;
            activeNotes.set(key, { startTick: absTick, velocity: data2, midi: data1, channel });
          } else if (highNibble === 0x80 || (highNibble === 0x90 && data2 === 0)) {
            const key = `${channel}:${data1}`;
            const started = activeNotes.get(key);
            if (started) {
              noteEvents.push({
                startTick: started.startTick,
                endTick: Math.max(absTick, started.startTick + 1),
                midi: started.midi,
                velocity: started.velocity
              });
              activeNotes.delete(key);
            }
          }
        }
      }
    }
  }

  const ticksPerMeasure = Math.max(1, Math.round(ticksPerQuarter * numerator * (4 / denominator)));
  const maxTick = noteEvents.reduce((acc, ev) => Math.max(acc, ev.endTick), 0);
  const totalMeasures = Math.min(256, Math.max(1, Math.ceil(maxTick / ticksPerMeasure)));

  // Si no trae meta evento de armadura, estimar por perfil cromático
  let key = 'C';
  let preferFlats = false;
  if (hasKeySig) {
    key = isMinorKey
      ? (FIFTHS_TO_MINOR_KEY[String(fifths)] || 'Am')
      : (FIFTHS_TO_KEY[String(fifths)] || 'C');
    preferFlats = fifths < 0;
  } else if (noteEvents.length > 0) {
    const inferredKey = inferGlobalKeyFromMidiNotes(noteEvents);
    key = inferredKey.key;
    preferFlats = inferredKey.preferFlats;
  }

  const measures = [];
  for (let m = 0; m < totalMeasures; m++) {
    const mStart = m * ticksPerMeasure;
    const mEnd = mStart + ticksPerMeasure;
    const mMid = mStart + ticksPerMeasure / 2;

    const firstHalf = [];
    const secondHalf = [];

    for (const ev of noteEvents) {
      if (ev.endTick <= mStart || ev.startTick >= mEnd) continue;
      // Primera mitad del compás
      const ov1 = Math.min(ev.endTick, mMid) - Math.max(ev.startTick, mStart);
      if (ov1 > 0) {
        firstHalf.push({ pc: ev.midi % 12, midi: ev.midi, weight: ov1 });
      }
      // Segunda mitad del compás
      const ov2 = Math.min(ev.endTick, mEnd) - Math.max(ev.startTick, mMid);
      if (ov2 > 0) {
        secondHalf.push({ pc: ev.midi % 12, midi: ev.midi, weight: ov2 });
      }
    }

    const c1 = inferChordFromNotes(firstHalf, preferFlats);
    const c2 = inferChordFromNotes(secondHalf, preferFlats);
    const mChords = [];
    if (c1) mChords.push(c1);
    if (c2 && c2 !== c1) mChords.push(c2);

    const mLyrics = lyricEvents
      .filter((l) => l.tick >= mStart && l.tick < mEnd)
      .map((l) => l.text)
      .join('')
      .replace(/\s+/g, ' ')
      .trim();

    if (mChords.length > 0 || mLyrics) {
      measures.push({
        measure: String(m + 1),
        chords: mChords.length ? mChords : ['N.C.'],
        lyrics: mLyrics
      });
    }
  }

  return buildHarmonicAnalysisSummary({
    sourceType: 'MIDI',
    title: title || 'Secuencia MIDI',
    composer: '',
    key,
    timeSignature: `${numerator}/${denominator}`,
    tempo,
    measures
  });
}

function inferGlobalKeyFromMidiNotes(noteEvents) {
  const majorProfile = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const minorProfile = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const hist = new Array(12).fill(0);

  for (const ev of noteEvents) {
    hist[ev.midi % 12] += Math.max(1, ev.endTick - ev.startTick);
  }

  let bestScore = -Infinity;
  let bestKey = 'C';
  let preferFlats = false;

  for (let root = 0; root < 12; root++) {
    let maj = 0;
    let min = 0;
    for (let i = 0; i < 12; i++) {
      const w = hist[(root + i) % 12];
      maj += w * majorProfile[i];
      min += w * minorProfile[i];
    }
    const flatMajor = [1, 3, 5, 8, 10].includes(root);
    if (maj > bestScore) {
      bestScore = maj;
      bestKey = formatPitchClass(root, flatMajor);
      preferFlats = flatMajor;
    }
    const flatMinor = [0, 2, 3, 5, 7, 10].includes(root);
    if (min > bestScore) {
      bestScore = min;
      bestKey = formatPitchClass(root, flatMinor) + 'm';
      preferFlats = flatMinor;
    }
  }

  return { key: bestKey, preferFlats };
}

/**
 * Construye el resumen estructurado y texto listo para Teclado & Acordes o Capa de Partitura.
 */
export function buildHarmonicAnalysisSummary({
  sourceType = 'OMR',
  title = 'Partitura Analizada',
  composer = '',
  key = 'C',
  timeSignature = '4/4',
  tempo = 100,
  measures = [],
  notes = ''
}) {
  const lines = [];
  const measuresPerRow = 4;

  for (let i = 0; i < measures.length; i += measuresPerRow) {
    const slice = measures.slice(i, i + measuresPerRow);
    const chordBar = slice
      .map((m) => (Array.isArray(m.chords) ? m.chords.join(' ') : String(m.chords || 'N.C.')).padEnd(10, ' '))
      .join('| ');
    lines.push(`| ${chordBar.trimEnd()} |`);

    const hasLyrics = slice.some((m) => m.lyrics && m.lyrics.trim());
    if (hasLyrics) {
      const lyricBar = slice.map((m) => (m.lyrics || '').padEnd(11, ' ')).join(' ');
      lines.push('  ' + lyricBar.trimEnd());
    }
  }

  const uniqueChords = [];
  const seen = new Set();
  for (const m of measures) {
    for (const c of m.chords || []) {
      if (c && c !== 'N.C.' && !seen.has(c)) {
        seen.add(c);
        uniqueChords.push(c);
      }
    }
  }

  const chordSheetText = lines.length > 0
    ? `[Progresión ${sourceType} · ${timeSignature} · ${tempo} BPM]\n` + lines.join('\n')
    : `[Análisis ${sourceType}]\nC   G   Am   F`;

  return {
    sourceType,
    title,
    composer,
    key,
    timeSignature,
    tempo,
    measureCount: measures.length,
    uniqueChords,
    measures,
    notes,
    chordSheetText
  };
}


// ==========================================================================
// UNIFICACIÓN PIANO ACORDES: CACHÉ SHA-256, 12 CORRECCIONES ARMÓNICAS Y PLAY A TIEMPO
// ==========================================================================
export const OMR_CACHE_PREFIX = 'atril_omr_sha256_v2_';
export const HARMONIC_CORRECTIONS_KEY = 'atril_harmonic_corrections_v1';

export const REFERENCE_HYMNS_LEARNING = [
  { id: 'ref-101', title: '101. ¡El Vive!', key: 'Ab', timeSignature: '6/8', bpm: 78 },
  { id: 'ref-48', title: '48. Te Mereces Toda Gloria', key: 'C', timeSignature: '6/4', bpm: 72 }
];

export const DEFAULT_HARMONIC_CORRECTIONS = [
  { id: 'hc-1', from: 'B#', to: 'C', reason: 'Enarmónico estándar en teclado' },
  { id: 'hc-2', from: 'E#', to: 'F', reason: 'Enarmónico estándar en teclado' },
  { id: 'hc-3', from: 'Cb', to: 'B', reason: 'Enarmónico estándar en teclado' },
  { id: 'hc-4', from: 'Fb', to: 'E', reason: 'Enarmónico estándar en teclado' },
  { id: 'hc-5', from: 'Cbm', to: 'Bm', reason: 'Menor enarmónico legible' },
  { id: 'hc-6', from: 'E#m', to: 'Fm', reason: 'Menor enarmónico legible' },
  { id: 'hc-7', from: 'G#maj7', to: 'Abmaj7', reason: 'Tonalidad bemol habitual en himnarios' },
  { id: 'hc-8', from: 'D#maj7', to: 'Ebmaj7', reason: 'Tonalidad bemol habitual en himnarios' },
  { id: 'hc-9', from: 'A#7', to: 'Bb7', reason: 'Dominante bemol en teclado' },
  { id: 'hc-10', from: 'D#7', to: 'Eb7', reason: 'Dominante bemol en teclado' },
  { id: 'hc-11', from: 'G#7', to: 'Ab7', reason: 'Dominante bemol en teclado' },
  { id: 'hc-12', from: 'F7/C', to: 'F7/C', reason: 'Segunda inversión cadencial preservada' }
];

export function loadHarmonicCorrections() {
  try {
    const raw = localStorage.getItem(HARMONIC_CORRECTIONS_KEY);
    if (!raw) return [...DEFAULT_HARMONIC_CORRECTIONS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length) return [...DEFAULT_HARMONIC_CORRECTIONS];
    return parsed;
  } catch {
    return [...DEFAULT_HARMONIC_CORRECTIONS];
  }
}

export function saveHarmonicCorrection(fromChord, toChord, reason = 'Corrección manual en teclado') {
  const from = String(fromChord || '').trim();
  const to = String(toChord || '').trim();
  if (!from || !to) return loadHarmonicCorrections();
  const list = loadHarmonicCorrections();
  const idx = list.findIndex((item) => item.from.toLowerCase() === from.toLowerCase());
  const entry = { id: idx >= 0 ? list[idx].id : `hc-${Date.now()}`, from, to, reason };
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
  try {
    localStorage.setItem(HARMONIC_CORRECTIONS_KEY, JSON.stringify(list));
  } catch {
    // ignore quota errors
  }
  return list;
}

export function applyHarmonicCorrectionsToChord(chordText, corrections = loadHarmonicCorrections()) {
  const raw = String(chordText || '').trim();
  if (!raw) return raw;
  const exact = corrections.find((c) => c.from.toLowerCase() === raw.toLowerCase());
  if (exact) return exact.to;
  for (const c of corrections) {
    if (c.from !== c.to && raw.startsWith(c.from) && (raw.length === c.from.length || /^[/m0-9a-z]/i.test(raw[c.from.length]))) {
      if (c.from.length <= 2 && /^[#b]/.test(raw[c.from.length] || '')) continue;
      return c.to + raw.slice(c.from.length);
    }
  }
  return raw;
}

export async function computeSha256Hex(arrayBuffer) {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && arrayBuffer) {
      const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // fallback below
  }
  const bytes = new Uint8Array(arrayBuffer || new ArrayBuffer(0));
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i += Math.max(1, Math.floor(bytes.length / 2048))) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return `fnv-${(h >>> 0).toString(16)}-${bytes.length}`;
}

export function parseTimeSignatureInfo(timeSignature = '4/4') {
  const m = String(timeSignature || '4/4').trim().match(/^(\d+)\s*\/\s*(\d+)$/);
  const num = m ? Math.max(1, Math.min(12, Number(m[1]))) : 4;
  const den = m ? Math.max(2, Math.min(16, Number(m[2]))) : 4;
  const isCompound = den === 8 && num % 3 === 0 && num >= 6;
  const beatsPerMeasure = isCompound ? num / 3 : num;
  return { raw: `${num}/${den}`, num, den, isCompound, beatsPerMeasure };
}

export function buildTimedPlaybackEvents(measures = [], timeSignature = '4/4', bpm = 80) {
  const ts = parseTimeSignatureInfo(timeSignature);
  const safeBpm = Math.max(36, Math.min(220, Number(bpm) || 80));
  const beatSec = 60 / safeBpm;
  const measureSec = beatSec * ts.beatsPerMeasure;
  const events = [];
  let t = 0;

  measures.forEach((m, mIdx) => {
    const chordList = Array.isArray(m.chords) && m.chords.length
      ? m.chords
      : (m.chord ? [m.chord] : []);
    if (!chordList.length) {
      t += measureSec;
      return;
    }
    const perChordSec = (Number(m.beats) > 0 ? Number(m.beats) * beatSec : measureSec) / chordList.length;
    chordList.forEach((ch, cIdx) => {
      const chordName = typeof ch === 'string' ? ch : (ch.chord || '');
      if (!chordName) return;
      const beatsForThis = typeof ch === 'object' && Number(ch.beats) > 0
        ? Number(ch.beats)
        : Number((perChordSec / beatSec).toFixed(2));
      const durSec = Math.max(0.25, beatsForThis * beatSec);
      events.push({
        index: events.length,
        measureNumber: m.number || mIdx + 1,
        chord: chordName,
        startSec: t,
        durationSec: durSec,
        beats: beatsForThis,
        beatInMeasure: cIdx + 1,
        totalInMeasure: chordList.length,
        timeSignature: ts.raw
      });
      t += durSec;
    });
  });
  return { events, totalDurationSec: t, bpm: safeBpm, timeSignature: ts.raw, beatsPerMeasure: ts.beatsPerMeasure };
}
