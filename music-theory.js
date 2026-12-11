/**
 * modules/music-theory.js
 * Motor de teoría musical, transposición, notación Americana/Latina,
 * detección de tonalidad, acordes diatónicos, teclado SVG y síntesis Web Audio API.
 */

export const CHROMATIC_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const CHROMATIC_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export const LATIN_MAP = {
  C: 'Do',
  'C#': 'Do#',
  Db: 'Reb',
  D: 'Re',
  'D#': 'Re#',
  Eb: 'Mib',
  E: 'Mi',
  F: 'Fa',
  'F#': 'Fa#',
  Gb: 'Solb',
  G: 'Sol',
  'G#': 'Sol#',
  Ab: 'Lab',
  A: 'La',
  'A#': 'La#',
  Bb: 'Sib',
  B: 'Si'
};

export const REVERSE_LATIN_MAP = {
  do: 'C',
  re: 'D',
  mi: 'E',
  fa: 'F',
  sol: 'G',
  la: 'A',
  si: 'B'
};

const ENHARMONIC_INDEX = {
  C: 0, 'B#': 0,
  'C#': 1, Db: 1,
  D: 2,
  'D#': 3, Eb: 3,
  E: 4, Fb: 4,
  F: 5, 'E#': 5,
  'F#': 6, Gb: 6,
  G: 7,
  'G#': 8, Ab: 8,
  A: 9,
  'A#': 10, Bb: 10,
  B: 11, Cb: 11
};

const FLAT_KEYS = new Set(['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm']);

const CHORD_INTERVALS = [
  // Ordenados por longitud de sufijo para emparejar con precisión
  { match: /^(maj9|M9)/, intervals: [0, 4, 7, 11, 14] },
  { match: /^(maj7|M7|Δ7|Δ)/, intervals: [0, 4, 7, 11] },
  { match: /^(mMaj7|m\(maj7\))/, intervals: [0, 3, 7, 11] },
  { match: /^(m11|min11|-11)/, intervals: [0, 3, 7, 10, 14, 17] },
  { match: /^(m9|min9|-9)/, intervals: [0, 3, 7, 10, 14] },
  { match: /^(m7b5|ø7|ø)/, intervals: [0, 3, 6, 10] },
  { match: /^(dim7|°7)/, intervals: [0, 3, 6, 9] },
  { match: /^(dim|°)/, intervals: [0, 3, 6] },
  { match: /^(aug7|\+7)/, intervals: [0, 4, 8, 10] },
  { match: /^(aug|\+)/, intervals: [0, 4, 8] },
  { match: /^(m7|min7|-7)/, intervals: [0, 3, 7, 10] },
  { match: /^(m6|min6)/, intervals: [0, 3, 7, 9] },
  { match: /^(madd9)/, intervals: [0, 3, 7, 14] },
  { match: /^(m|min|-)(?!aj)/, intervals: [0, 3, 7] },
  { match: /^(7sus4|7sus)/, intervals: [0, 5, 7, 10] },
  { match: /^(sus4|sus)/, intervals: [0, 5, 7] },
  { match: /^(sus2)/, intervals: [0, 2, 7] },
  { match: /^(add9|2)/, intervals: [0, 4, 7, 14] },
  { match: /^(6\/9|69)/, intervals: [0, 4, 7, 9, 14] },
  { match: /^(13)/, intervals: [0, 4, 7, 10, 14, 21] },
  { match: /^(11)/, intervals: [0, 4, 7, 10, 14, 17] },
  { match: /^(9)/, intervals: [0, 4, 7, 10, 14] },
  { match: /^(7b9)/, intervals: [0, 4, 7, 10, 13] },
  { match: /^(7#9)/, intervals: [0, 4, 7, 10, 15] },
  { match: /^(7)/, intervals: [0, 4, 7, 10] },
  { match: /^(6)/, intervals: [0, 4, 7, 9] },
  { match: /^(5)/, intervals: [0, 7] }
];

// Sufijos válidos para distinguir acordes de palabras comunes en español/inglés
const VALID_QUALITY_REGEX = /^(?:m|min|maj|dim|aug|sus|add|M|-|\+|°|ø|Δ)?(?:2|4|5|6|7|9|11|13|6\/9)?(?:sus2|sus4|sus|add9|add11|add2|b5|#5|b9|#9|#11|b13|maj7|maj9)?$/;

/**
 * Normaliza una raíz musical (Americana o Latina) a notación Americana estándar (C..B con # o b).
 */
export function normalizeRoot(rawRoot) {
  if (!rawRoot) return null;
  const cleaned = rawRoot.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  const latinMatch = cleaned.match(/^(Do|Re|Mi|Fa|Sol|La|Si)([#b])?$/i);
  if (latinMatch) {
    const base = REVERSE_LATIN_MAP[latinMatch[1].toLowerCase()];
    const acc = latinMatch[2] || '';
    return base + acc;
  }
  const amerMatch = cleaned.match(/^([A-G])([#b])?$/);
  if (amerMatch) {
    return amerMatch[1] + (amerMatch[2] || '');
  }
  return null;
}

/**
 * Parsea un token de acorde completo (ej. "F#m7/C#", "Solm7/Re", "Bbadd9").
 */
export function parseChord(token) {
  if (!token || typeof token !== 'string') return null;
  const trimmed = token.trim().replace(/^\(|\)$/g, '');
  if (!trimmed || trimmed.length > 18) return null;

  const cleanToken = trimmed.replace(/♯/g, '#').replace(/♭/g, 'b');

  // Intentar coincidencia Latina o Americana
  const rootMatch = cleanToken.match(/^(Do|Re|Mi|Fa|Sol|La|Si|[A-G])([#b])?(.*)$/);
  if (!rootMatch) return null;

  // Evitar falsos positivos frecuentes en español como "La", "Si", "Mi", "Sol", "Do", "A" sueltos
  // Se aceptan en línea de acordes contextualmente, pero validamos el resto del token
  const rawRootPart = rootMatch[1] + (rootMatch[2] || '');
  const isLatin = /^(Do|Re|Mi|Fa|Sol|La|Si)/i.test(rootMatch[1]);
  // Si es latino, exigir capitalización inicial (Do, Re, Mi, Sol, La, Si) para no confundir con "la", "si", "mi" en minúscula
  if (isLatin && rootMatch[1][0] !== rootMatch[1][0].toUpperCase()) {
    return null;
  }

  const root = normalizeRoot(rawRootPart);
  if (!root || !(root in ENHARMONIC_INDEX)) return null;

  let rest = rootMatch[3] || '';
  let bass = null;

  // Separar bajo si contiene barra "/" (excepto 6/9)
  const slashIdx = rest.indexOf('/');
  if (slashIdx !== -1 && !rest.startsWith('6/9')) {
    const qualityCandidate = rest.slice(0, slashIdx);
    const bassCandidate = rest.slice(slashIdx + 1);
    const parsedBass = normalizeRoot(bassCandidate);
    if (!parsedBass || !(parsedBass in ENHARMONIC_INDEX)) return null;
    rest = qualityCandidate;
    bass = parsedBass;
  } else if (rest.startsWith('6/9/')) {
    const bassCandidate = rest.slice(4);
    const parsedBass = normalizeRoot(bassCandidate);
    if (!parsedBass) return null;
    rest = '6/9';
    bass = parsedBass;
  }

  // Validar sufijo armónico
  const normalizedQuality = rest.replace(/\((#9|b9|#5|b5|#11|b13|add9|maj7)\)/g, '$1');
  if (!VALID_QUALITY_REGEX.test(normalizedQuality)) {
    return null;
  }

  const rootSemitone = ENHARMONIC_INDEX[root];
  const bassSemitone = bass ? ENHARMONIC_INDEX[bass] : null;
  const preferFlats = root.includes('b') || (bass && bass.includes('b')) || FLAT_KEYS.has(root + (rest.startsWith('m') && !rest.startsWith('maj') ? 'm' : ''));

  return {
    original: token,
    root,
    rootSemitone,
    quality: rest,
    bass,
    bassSemitone,
    isMinor: /^m(?!aj)/i.test(rest) || /^min/i.test(rest) || /^-/.test(rest),
    isLatinOrigin: isLatin,
    preferFlats
  };
}

/**
 * Formatea una nota raíz en Americano o Latino.
 */
export function formatNote(semitone, notation = 'american', preferFlats = false) {
  const idx = ((semitone % 12) + 12) % 12;
  const american = preferFlats ? CHROMATIC_FLAT[idx] : CHROMATIC_SHARP[idx];
  if (notation === 'latin') {
    return LATIN_MAP[american] || american;
  }
  return american;
}

/**
 * Transpone un acorde N semitonos y lo devuelve en la notación y preferencia de enarmonía elegidas.
 * @param {string} accidentalPref - 'auto' | 'sharp' | 'flat'
 */
export function transposeChord(chordToken, semitones = 0, notation = 'american', simplify = false, accidentalPref = 'auto') {
  const parsed = parseChord(chordToken);
  if (!parsed) return chordToken;

  const newRootIdx = ((parsed.rootSemitone + semitones) % 12 + 12) % 12;
  let useFlats = false;
  if (accidentalPref === 'flat') {
    useFlats = true;
  } else if (accidentalPref === 'sharp') {
    useFlats = false;
  } else {
    useFlats = semitones === 0
      ? parsed.preferFlats
      : [1, 3, 5, 8, 10].includes(newRootIdx) && parsed.preferFlats;
  }

  const rootStr = formatNote(newRootIdx, notation, useFlats);
  let qualityStr = parsed.quality;

  if (simplify) {
    qualityStr = simplifyChordQuality(qualityStr);
  }

  let bassStr = '';
  if (parsed.bassSemitone !== null && !simplify) {
    const newBassIdx = ((parsed.bassSemitone + semitones) % 12 + 12) % 12;
    bassStr = '/' + formatNote(newBassIdx, notation, useFlats);
  }

  return `${rootStr}${qualityStr}${bassStr}`;
}

/**
 * Elimina bajos cambiados (/G, /F#) de un texto de cifrado.
 */
export function stripSlashBassFromText(text = '') {
  return String(text || '').replace(/\b([A-G][#b]?(?:m|maj|dim|aug|sus|add|M)?\d*)\/([A-G][#b]?)\b/g, '$1');
}

/**
 * Convierte texto entre formato ChordPro ([G]Señor) y líneas de acordes arriba de la letra, o viceversa.
 */
export function toggleChordProFormat(content = '') {
  const text = String(content || '').replace(/\r\n/g, '\n');
  const hasInlineBrackets = /\[([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[^[\]]{0,12}\]/.test(text);

  if (hasInlineBrackets) {
    // ChordPro [G] -> Líneas separadas
    const parsed = parseSongLines(text, 0, 'american', false);
    const out = [];
    for (const row of parsed) {
      if (row.type === 'empty') out.push('');
      else if (row.type === 'section') out.push(`[${row.text}]`);
      else if (row.type === 'chords') out.push(row.tokens.map((t) => t.display || t.text).join('').trimEnd());
      else if (row.type === 'lyrics') out.push(row.text);
    }
    return { mode: 'above', text: out.join('\n') };
  }

  // Líneas separadas -> ChordPro [G]
  const rawLines = text.split('\n');
  const out = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (isChordLine(line) && i + 1 < rawLines.length && !isChordLine(rawLines[i + 1]) && rawLines[i + 1].trim()) {
      const lyric = rawLines[i + 1];
      const tokens = tokenizeChordLine(line);
      let cursor = 0;
      const insertions = [];
      for (const tok of tokens) {
        if (tok.isChord) {
          insertions.push({ pos: cursor, chord: `[${tok.text}]` });
        }
        cursor += tok.text.length;
      }
      let merged = lyric;
      for (let j = insertions.length - 1; j >= 0; j--) {
        const ins = insertions[j];
        const safePos = Math.min(ins.pos, merged.length);
        merged = merged.slice(0, safePos) + ins.chord + merged.slice(safePos);
      }
      out.push(merged);
      i++;
    } else {
      out.push(line);
    }
  }
  return { mode: 'chordpro', text: out.join('\n') };
}

/**
 * Desplaza todos los acordes de cada línea de cifrado N espacios a la izquierda (-1) o derecha (+1).
 */
export function nudgeChordsInText(content = '', delta = 1) {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  return lines.map((line) => {
    if (!isChordLine(line)) return line;
    if (delta > 0) return ' '.repeat(delta) + line;
    const leading = line.match(/^\s*/)?.[0]?.length || 0;
    const remove = Math.min(leading, Math.abs(delta));
    return line.slice(remove);
  }).join('\n');
}

/**
 * Simplifica extensiones complejas dejando tríada mayor, menor, sus o dim básica.
 */
export function simplifyChordQuality(quality = '') {
  if (!quality) return '';
  if (/^(m7b5|ø|dim|°)/.test(quality)) return 'dim';
  if (/^(m|min|-)(?!aj)/.test(quality)) return 'm';
  if (/^(aug|\+)/.test(quality)) return 'aug';
  if (/sus4/.test(quality)) return 'sus4';
  if (/sus2/.test(quality)) return 'sus2';
  return '';
}

/**
 * Determina si una línea de texto es una línea predominantemente de acordes.
 */
export function isChordLine(line) {
  if (!line || !line.trim()) return false;
  const trimmed = line.trim();
  // Ignorar encabezados de secciones como [Coro], [Verso 1], Intro:
  if (/^\[.*\]$/.test(trimmed) && !parseChord(trimmed.slice(1, -1))) {
    return false;
  }
  // Quitar barras de compás y separadores rítmicos
  const cleaned = trimmed.replace(/[|\-–—•·.,()[\]]/g, ' ').replace(/\b(x\d+|\d+x|intro|outro|puente|solo|bis)\b/gi, ' ');
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;

  let chordCount = 0;
  let ambiguousSpanishWords = 0;

  for (const tok of tokens) {
    const parsed = parseChord(tok);
    if (parsed) {
      chordCount++;
      if (/^(La|Si|Mi|Sol|Do|A)$/i.test(tok)) {
        ambiguousSpanishWords++;
      }
    }
  }

  if (chordCount === 0) return false;

  // Si hay un único token ambiguo como "La" o "Si" sin espacios de alineación ni otros acordes, verificar contexto
  if (tokens.length === 1 && ambiguousSpanishWords === 1 && !/^(Do|Re|Fa|[B-G])/.test(tokens[0])) {
    // Si tiene sangría de posicionamiento (>= 2 espacios iniciales), suele ser acorde
    return /^\s{2,}/.test(line);
  }

  const ratio = chordCount / tokens.length;
  // Si tiene múltiples espacios consecutivos entre palabras cortas, fuerte señal de línea de acordes
  const hasAlignmentSpaces = /\S\s{2,}\S/.test(trimmed);
  return ratio >= 0.65 || (hasAlignmentSpaces && ratio >= 0.5 && chordCount >= 2);
}

/**
 * Convierte formato ChordPro (ej: "Sublime [G]gracia del [C]Señor") a dos líneas alineadas (acordes sobre letra),
 * o procesa líneas mixtas y las estructura para el visor.
 */
export function parseSongLines(content = '', semitones = 0, notation = 'american', simplify = false, accidentalPref = 'auto') {
  const rawLines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  const structured = [];

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) {
      structured.push({ type: 'empty', text: '' });
      continue;
    }

    // Directivas ChordPro {title: ...}, {c: Coro}, {soc}
    const directiveMatch = trimmed.match(/^\{(\w+)(?::\s*(.*))?\}$/);
    if (directiveMatch) {
      const key = directiveMatch[1].toLowerCase();
      const val = directiveMatch[2] || '';
      if (['c', 'comment', 'chorus', 'soc'].includes(key)) {
        structured.push({ type: 'section', text: val || 'Coro' });
      }
      continue;
    }

    // Etiqueta de sección tipo [Coro], [Verso 1], CORO:
    if ((/^\[[^[\]]{2,32}\]$/.test(trimmed) && !parseChord(trimmed.slice(1, -1))) ||
        /^(INTRO|VERSO|ESTROFA|PRE-?CORO|CORO|PUENTE|INSTRUMENTAL|FINAL|OUTRO|CODA)(\s+\d+)?\s*:?$/i.test(trimmed)) {
      structured.push({
        type: 'section',
        text: trimmed.replace(/^\[|\]$/g, '').replace(/:$/, '')
      });
      continue;
    }

    // Línea con acordes inline estilo ChordPro: "Cuan [G]grande es [D/F#]Él"
    if (/\[([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[^[\]]{0,12}\]/.test(line)) {
      let chordRow = '';
      let lyricRow = '';
      const segments = [];
      let regex = /\[([^[\]]+)\]/g;
      let lastIdx = 0;
      let match;

      while ((match = regex.exec(line)) !== null) {
        const before = line.slice(lastIdx, match.index);
        lyricRow += before;
        while (chordRow.length < lyricRow.length) chordRow += ' ';
        const rawChord = match[1].trim();
        const parsed = parseChord(rawChord);
        const transposed = parsed ? transposeChord(rawChord, semitones, notation, simplify, accidentalPref) : rawChord;
        const col = chordRow.length;
        chordRow += transposed + ' ';
        if (parsed) {
          segments.push({ chord: transposed, raw: rawChord, col });
        }
        lastIdx = regex.lastIndex;
      }
      lyricRow += line.slice(lastIdx);

      if (chordRow.trim()) {
        structured.push({
          type: 'chords',
          raw: chordRow,
          tokens: tokenizeChordLine(chordRow)
        });
      }
      if (lyricRow.trim()) {
        structured.push({ type: 'lyrics', text: lyricRow });
      }
      continue;
    }

    // Línea tradicional de acordes sobre letra
    if (isChordLine(line)) {
      const transposedTokens = tokenizeChordLine(line).map((part) => {
        if (!part.isChord) return part;
        const nextChord = transposeChord(part.text, semitones, notation, simplify, accidentalPref);
        return {
          ...part,
          display: nextChord
        };
      });
      structured.push({
        type: 'chords',
        raw: line,
        tokens: transposedTokens
      });
    } else {
      structured.push({
        type: 'lyrics',
        text: line
      });
    }
  }

  return structured;
}

/**
 * Tokeniza una línea de acordes conservando exactamente los espacios intermedios para no perder la alineación sobre la sílaba.
 */
export function tokenizeChordLine(line) {
  const parts = line.split(/(\s+|\||\/(?=\s)|[()])/g).filter((x) => x !== '');
  const result = [];
  for (const part of parts) {
    if (/^\s+$/.test(part) || part === '|' || part === '(' || part === ')') {
      result.push({ isChord: false, text: part, display: part });
      continue;
    }
    const parsed = parseChord(part);
    if (parsed) {
      result.push({ isChord: true, text: part, display: part, parsed });
    } else {
      result.push({ isChord: false, text: part, display: part });
    }
  }
  return result;
}

/**
 * Extrae todos los acordes únicos (ya transpuestos y formateados) presentes en una canción.
 */
export function extractUniqueChords(content = '', semitones = 0, notation = 'american', simplify = false, accidentalPref = 'auto') {
  const lines = parseSongLines(content, semitones, notation, simplify, accidentalPref);
  const seen = new Set();
  const list = [];
  for (const row of lines) {
    if (row.type !== 'chords') continue;
    for (const tok of row.tokens) {
      if (tok.isChord) {
        const label = tok.display || tok.text;
        if (!seen.has(label)) {
          seen.add(label);
          list.push(label);
        }
      }
    }
  }
  return list;
}

/**
 * Extrae únicamente la letra limpia sin líneas de acordes ni corchetes ChordPro.
 */
export function stripChordsToLyrics(content = '') {
  const lines = parseSongLines(content, 0, 'american', false);
  const out = [];
  for (const row of lines) {
    if (row.type === 'empty') {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
    } else if (row.type === 'section') {
      out.push(`[${row.text}]`);
    } else if (row.type === 'lyrics') {
      out.push(row.text.trimEnd());
    }
  }
  return out.join('\n').trim();
}

/**
 * Detecta la tonalidad más probable de un texto con acordes analizando peso diatónico, primer y último acorde.
 */
export function detectKey(content = '') {
  const chords = extractUniqueChords(content, 0, 'american', false);
  if (chords.length === 0) return 'C';

  const parsedChords = [];
  const lines = parseSongLines(content, 0, 'american', false);
  for (const row of lines) {
    if (row.type !== 'chords') continue;
    for (const tok of row.tokens) {
      if (tok.isChord && tok.parsed) parsedChords.push(tok.parsed);
    }
  }
  if (parsedChords.length === 0) return 'C';

  const majorScaleSteps = [
    { offset: 0, minor: false, weight: 3.2 },
    { offset: 2, minor: true, weight: 2.0 },
    { offset: 4, minor: true, weight: 1.8 },
    { offset: 5, minor: false, weight: 2.6 },
    { offset: 7, minor: false, weight: 2.8 },
    { offset: 9, minor: true, weight: 2.4 }
  ];

  let bestKey = 'C';
  let bestScore = -1;

  for (let tonic = 0; tonic < 12; tonic++) {
    let majorScore = 0;
    let minorScore = 0;
    const relMinor = (tonic + 9) % 12;

    for (const ch of parsedChords) {
      for (const deg of majorScaleSteps) {
        const expectedPitch = (tonic + deg.offset) % 12;
        if (ch.rootSemitone === expectedPitch) {
          majorScore += ch.isMinor === deg.minor ? deg.weight : deg.weight * 0.45;
        }
      }
      // Dominante secundario de menor relativa (V7/vi, ej. E7 en Am)
      if (ch.rootSemitone === (relMinor + 7) % 12 && !ch.isMinor) {
        minorScore += 2.5;
      }
    }

    minorScore += majorScore * 0.92;

    const first = parsedChords[0];
    const last = parsedChords[parsedChords.length - 1];

    if (first.rootSemitone === tonic && !first.isMinor) majorScore += 3.5;
    if (last.rootSemitone === tonic && !last.isMinor) majorScore += 4.5;

    if (first.rootSemitone === relMinor && first.isMinor) minorScore += 3.8;
    if (last.rootSemitone === relMinor && last.isMinor) minorScore += 4.8;

    const useFlatMajor = [1, 3, 5, 8, 10].includes(tonic);
    const majorName = formatNote(tonic, 'american', useFlatMajor);
    if (majorScore > bestScore) {
      bestScore = majorScore;
      bestKey = majorName;
    }

    const useFlatMinor = [2, 5, 7, 10, 0].includes(relMinor) && relMinor !== 9 && relMinor !== 4;
    const minorName = formatNote(relMinor, 'american', useFlatMinor) + 'm';
    if (minorScore > bestScore) {
      bestScore = minorScore;
      bestKey = minorName;
    }
  }

  return bestKey;
}

/**
 * Devuelve los 7 acordes diatónicos para una tonalidad (mayor o menor).
 */
export function getDiatonicChords(keyStr = 'C', notation = 'american') {
  const parsed = parseChord(keyStr) || { rootSemitone: 0, isMinor: false, preferFlats: false };
  const tonic = parsed.rootSemitone;
  const preferFlats = FLAT_KEYS.has(keyStr) || parsed.preferFlats;

  if (parsed.isMinor) {
    // Escala menor natural + V7 armónico opcional
    const degrees = [
      { step: 0, suffix: 'm', roman: 'i' },
      { step: 2, suffix: 'dim', roman: 'ii°' },
      { step: 3, suffix: '', roman: 'III' },
      { step: 5, suffix: 'm', roman: 'iv' },
      { step: 7, suffix: 'm', roman: 'v' },
      { step: 7, suffix: '7', roman: 'V7' },
      { step: 8, suffix: '', roman: 'VI' },
      { step: 10, suffix: '', roman: 'VII' }
    ];
    return degrees.map((d) => ({
      roman: d.roman,
      chord: formatNote(tonic + d.step, notation, preferFlats) + d.suffix
    }));
  }

  const degrees = [
    { step: 0, suffix: '', roman: 'I' },
    { step: 2, suffix: 'm', roman: 'ii' },
    { step: 4, suffix: 'm', roman: 'iii' },
    { step: 5, suffix: '', roman: 'IV' },
    { step: 7, suffix: '', roman: 'V' },
    { step: 9, suffix: 'm', roman: 'vi' },
    { step: 11, suffix: 'dim', roman: 'vii°' }
  ];

  return degrees.map((d) => ({
    roman: d.roman,
    chord: formatNote(tonic + d.step, notation, preferFlats) + d.suffix
  }));
}

/**
 * Calcula las notas MIDI de un acorde con soporte para inversión (0 = fundamental, 1 = 1ª inv, 2 = 2ª inv) y bajo cambiado.
 */
export function getChordMidiNotes(chordToken, inversion = 0, baseOctave = 4) {
  const parsed = parseChord(chordToken);
  if (!parsed) return [60, 64, 67];

  let intervals = [0, 4, 7]; // Mayor por defecto
  const q = parsed.quality || '';
  for (const rule of CHORD_INTERVALS) {
    if (rule.match.test(q)) {
      intervals = [...rule.intervals];
      break;
    }
  }

  const rootMidi = 12 * (baseOctave + 1) + parsed.rootSemitone; // C4 = 60
  let notes = intervals.map((iv) => rootMidi + iv);

  // Aplicar inversión rotando las voces inferiores una octava arriba
  const invCount = ((inversion % notes.length) + notes.length) % notes.length;
  for (let i = 0; i < invCount; i++) {
    notes[i] += 12;
  }
  notes.sort((a, b) => a - b);

  // Mantener tesitura cómoda cerca de C4-G5
  while (notes[0] > 71) {
    notes = notes.map((n) => n - 12);
  }

  // Añadir nota de bajo explícita en octava grave si es acorde con bajo (slash chord)
  if (parsed.bassSemitone !== null) {
    let bassMidi = 12 * baseOctave + parsed.bassSemitone; // Octava 3
    if (bassMidi >= notes[0]) bassMidi -= 12;
    notes.unshift(bassMidi);
  }

  return notes;
}

/**
 * Devuelve los nombres legibles de las notas activas del acorde en una inversión dada.
 */
export function getChordNoteNames(chordToken, inversion = 0, notation = 'american') {
  const parsed = parseChord(chordToken);
  const preferFlats = parsed ? parsed.preferFlats : false;
  const midiNotes = getChordMidiNotes(chordToken, inversion, 4);
  return midiNotes.map((m) => formatNote(m % 12, notation, preferFlats));
}

/**
 * Genera un teclado de piano en SVG limpio (2.5 octavas desde C3 o C4 según tesitura) resaltando las teclas activas.
 */
export function renderPianoSVG(chordToken, inversion = 0, notation = 'american') {
  const midiNotes = getChordMidiNotes(chordToken, inversion, 4);
  const parsed = parseChord(chordToken);
  const preferFlats = parsed ? parsed.preferFlats : false;

  const minMidi = Math.min(...midiNotes);
  const maxMidi = Math.max(...midiNotes);

  // Determinar inicio de octava (C3 = 48 o C4 = 60)
  const startMidi = minMidi < 60 ? 48 : 60;
  const endMidi = Math.max(startMidi + 24, maxMidi + 2);
  const activeSet = new Set(midiNotes);

  const whiteSemitones = new Set([0, 2, 4, 5, 7, 9, 11]);
  const whiteW = 28;
  const whiteH = 112;
  const blackW = 18;
  const blackH = 68;

  const whiteKeys = [];
  const blackKeys = [];
  let whiteIndex = 0;

  for (let m = startMidi; m <= endMidi; m++) {
    const pc = m % 12;
    const isActive = activeSet.has(m);
    const isRoot = parsed && pc === parsed.rootSemitone;
    const label = formatNote(pc, notation, preferFlats);

    if (whiteSemitones.has(pc)) {
      const x = whiteIndex * whiteW;
      whiteKeys.push({ midi: m, x, isActive, isRoot, label });
      whiteIndex++;
    } else {
      const x = whiteIndex * whiteW - blackW / 2;
      blackKeys.push({ midi: m, x, isActive, isRoot, label });
    }
  }

  const totalWidth = Math.max(whiteKeys.length * whiteW, 196);

  const whiteRects = whiteKeys.map((k) => {
    const fill = k.isActive ? (k.isRoot ? '#d97706' : '#f59e0b') : '#fafaf9';
    const textFill = k.isActive ? '#ffffff' : '#78716c';
    return `
      <g>
        <rect x="${k.x}" y="0" width="${whiteW}" height="${whiteH}" rx="4"
          fill="${fill}" stroke="#cbd5e1" stroke-width="1.2" />
        ${k.isActive || k.midi % 12 === 0 ? `<text x="${k.x + whiteW / 2}" y="${whiteH - 10}" text-anchor="middle" font-size="9.5" font-weight="${k.isActive ? '700' : '500'}" fill="${textFill}" font-family="system-ui, sans-serif">${k.label}</text>` : ''}
      </g>`;
  }).join('');

  const blackRects = blackKeys.map((k) => {
    const fill = k.isActive ? (k.isRoot ? '#b45309' : '#d97706') : '#1c1917';
    return `
      <g>
        <rect x="${k.x}" y="0" width="${blackW}" height="${blackH}" rx="3"
          fill="${fill}" stroke="#0c0a09" stroke-width="1" />
        ${k.isActive ? `<text x="${k.x + blackW / 2}" y="${blackH - 8}" text-anchor="middle" font-size="8" font-weight="700" fill="#ffffff" font-family="system-ui, sans-serif">${k.label}</text>` : ''}
      </g>`;
  }).join('');

  return `<svg viewBox="0 0 ${totalWidth} ${whiteH}" width="100%" height="118" role="img" aria-label="Diagrama de piano para ${chordToken}" class="piano-svg select-none">
    ${whiteRects}
    ${blackRects}
  </svg>`;
}

// Síntesis polifónica cálida tipo piano eléctrico / Rhodes con Web Audio API
let sharedAudioCtx = null;

function getAudioContext() {
  if (!sharedAudioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) sharedAudioCtx = new Ctx();
  }
  if (sharedAudioCtx && sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume();
  }
  return sharedAudioCtx;
}

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Reproduce un acorde con ligero arpegio humano y timbre cálido de piano de estudio.
 */
export function playChordAudio(chordToken, inversion = 0, duration = 1.6, volumeScale = null) {
  if (typeof window !== 'undefined' && window.__atrilPianoAudioEnabled === false) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const midiNotes = getChordMidiNotes(chordToken, inversion, 4);
  const now = ctx.currentTime;
  const prefVol = volumeScale !== null
    ? Number(volumeScale)
    : (typeof window !== 'undefined' && typeof window.__atrilPianoVolume === 'number' ? window.__atrilPianoVolume : 0.8);
  const gainLevel = Math.max(0, Math.min(1, prefVol)) * (0.28 / Math.sqrt(midiNotes.length));

  const masterGain = ctx.createGain();
  masterGain.gain.setValueAtTime(gainLevel, now);
  masterGain.connect(ctx.destination);

  midiNotes.forEach((midi, idx) => {
    const start = now + idx * 0.028; // Rasgueo/arpegio sutil
    const freq = midiToFreq(midi);

    const oscFund = ctx.createOscillator();
    const oscWarm = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const noteGain = ctx.createGain();

    oscFund.type = 'triangle';
    oscFund.frequency.setValueAtTime(freq, start);

    oscWarm.type = 'sine';
    oscWarm.frequency.setValueAtTime(freq * 2, start); // 2º armónico suave

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, start);
    filter.frequency.exponentialRampToValueAtTime(650, start + duration);

    const warmGain = ctx.createGain();
    warmGain.gain.setValueAtTime(0.18, start);
    warmGain.gain.exponentialRampToValueAtTime(0.01, start + 0.45);

    noteGain.gain.setValueAtTime(0.0001, start);
    noteGain.gain.linearRampToValueAtTime(0.9, start + 0.016);
    noteGain.gain.exponentialRampToValueAtTime(0.32, start + 0.35);
    noteGain.gain.exponentialRampToValueAtTime(0.0008, start + duration);

    oscFund.connect(filter);
    oscWarm.connect(warmGain);
    warmGain.connect(filter);
    filter.connect(noteGain);
    noteGain.connect(masterGain);

    oscFund.start(start);
    oscWarm.start(start);
    oscFund.stop(start + duration + 0.05);
    oscWarm.stop(start + duration + 0.05);
  });
}

/**
 * Pulso de metrónomo de baja latencia usando Web Audio API.
 */
export function playMetronomeClick(isDownbeat = false) {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = 'triangle';
  osc.frequency.setValueAtTime(isDownbeat ? 1180 : 820, now);

  gain.gain.setValueAtTime(0.001, now);
  gain.gain.linearRampToValueAtTime(isDownbeat ? 0.32 : 0.2, now + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.065);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + 0.075);
}
