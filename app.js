/**
 * app.js
 * Motor principal de Atril Digital PWA.
 * - Estado global con aislamiento estricto por modo (state.modeUi para songs, scores, lyrics)
 * - 3 listados independientes en DOM (#songList, #scoreList, #lyricList) nunca mezclados
 * - Persistencia 100 % offline en localStorage + IndexedDB (paquetes WebP de partituras)
 * - Delegación única de eventos (cero listeners duplicados, cero alert/confirm/prompt nativos)
 * - Helper seguro setLucideIcon(id, name).
 */

import {
  parseChord,
  transposeChord,
  parseSongLines,
  extractUniqueChords,
  stripChordsToLyrics,
  stripSlashBassFromText,
  toggleChordProFormat,
  nudgeChordsInText,
  detectKey,
  getDiatonicChords,
  getChordNoteNames,
  renderPianoSVG,
  playChordAudio,
  playMetronomeClick
} from './modules/music-theory.js';

import {
  classifyFileRoute,
  cleanTitleFromFilename,
  detectTextHasChords,
  cleanPastedSongContent,
  readAnyMusicalFile,
  readTabularMatrix,
  convertPdfToWebpPages,
  convertImageFileToWebpPage,
  searchOrExtractWeb
} from './modules/file-readers.js';

import { runOcrPipeline } from './modules/ocr-engine.js';
import {
  parseMusicXML,
  parseMIDI,
  buildHarmonicAnalysisSummary,
  OMR_CACHE_PREFIX,
  loadHarmonicCorrections,
  saveHarmonicCorrection,
  applyHarmonicCorrectionsToChord,
  computeSha256Hex,
  buildTimedPlaybackEvents,
  GEMINI_MODELS_FALLBACK
} from './score-reader.js';

import {
  detectDeviceLabel,
  mergeCloudStateByItem,
  createRealtimeSyncClient,
  createChatAndShareController
} from './modules/realtime-chat.js';

const STORAGE_KEY = 'atril_digital_state_v1';
const ACCOUNTS_REGISTRY_KEY = 'atril_accounts_registry_v1';
const ACTIVE_ACCOUNT_KEY = 'atril_active_account_v1';
const DRAFT_KEY = 'atril_digital_editor_draft_v1';

function getActiveAccountId() {
  return localStorage.getItem(ACTIVE_ACCOUNT_KEY) || 'default';
}

function getStorageKeyForAccount(accountId = getActiveAccountId()) {
  if (!accountId || accountId === 'default' || accountId === 'guest') return STORAGE_KEY;
  return `${STORAGE_KEY}__${accountId}`;
}

function loadAccountsRegistry() {
  try {
    const arr = JSON.parse(localStorage.getItem(ACCOUNTS_REGISTRY_KEY) || '[]');
    if (Array.isArray(arr) && arr.length) return arr;
  } catch {}
  return [{ id: 'default', label: 'Personal (Local)', type: 'guest', name: 'Invitado', email: '', updatedAt: Date.now() }];
}

function saveAccountsRegistry(list) {
  try {
    localStorage.setItem(ACCOUNTS_REGISTRY_KEY, JSON.stringify(list));
  } catch {}
}
const IDB_NAME = 'AtrilDigitalScoresDB';
const IDB_VERSION = 1;
const IDB_STORE = 'score_packages';

const DEFAULT_TEN_COLORS = [
  '#047857', // 1. Verde Bosque / Esmeralda (Prioritario)
  '#059669', // 2. Esmeralda Vivo
  '#d97706', // 3. Ámbar Estudio
  '#2563eb', // 4. Azul Escenario
  '#0284c7', // 5. Cian Partitura
  '#7c3aed', // 6. Violeta Nocturno
  '#dc2626', // 7. Rojo Coral
  '#db2777', // 8. Magenta
  '#0f766e', // 9. Verde Azulado
  '#334155'  // 10. Pizarra Neutro
];

const BACKGROUND_THEMES = [
  { id: 'theme-warm',     name: 'Papel Ahuesado',   bg: '#f3efe6', sheet: '#fffdf8', ink: '#1c1917', dark: false },
  { id: 'theme-oled',     name: 'Negro Puro OLED',  bg: '#000000', sheet: '#0e0e0e', ink: '#f5f5f4', dark: true  },
  { id: 'theme-contrast', name: 'Alto Contraste',   bg: '#ffffff', sheet: '#ffffff', ink: '#000000', dark: false },
  { id: 'theme-midnight', name: 'Azul Medianoche',  bg: '#0b1220', sheet: '#142038', ink: '#eef2ff', dark: true  },
  { id: 'theme-forest',   name: 'Bosque Nocturno',  bg: '#091511', sheet: '#122820', ink: '#ecfdf5', dark: true  },
  { id: 'theme-slate',    name: 'Pizarra Moderna',  bg: '#0f172a', sheet: '#1e293b', ink: '#f1f5f9', dark: true  },
  { id: 'theme-espresso', name: 'Café Espresso',    bg: '#18110d', sheet: '#291e18', ink: '#f5ebe0', dark: true  },
  { id: 'theme-plum',     name: 'Ciruela Acústica', bg: '#160f1d', sheet: '#271b34', ink: '#f5f0ff', dark: true  },
  { id: 'theme-nordic',   name: 'Nórdico Claro',    bg: '#e8eef5', sheet: '#ffffff', ink: '#0f172a', dark: false },
  { id: 'theme-sage',     name: 'Salvia Suave',     bg: '#e8f0eb', sheet: '#fcfefd', ink: '#14261c', dark: false },
  { id: 'theme-sand',     name: 'Arena Dorada',     bg: '#f5ebd8', sheet: '#fffcf5', ink: '#292014', dark: false },
  { id: 'theme-lavender', name: 'Lavanda Estudio',  bg: '#efeaf7', sheet: '#fdfcff', ink: '#1f172d', dark: false },
  { id: 'theme-rosewood', name: 'Palo de Rosa',     bg: '#f6eaec', sheet: '#fffcfd', ink: '#2b171b', dark: false }
];

const SHEET_FORMATS = [
  { id: 'sheet-default',    name: 'Default (Blanco)', bg: '#ffffff', ink: '#1c1917', pattern: 'none', dark: false },
  { id: 'sheet-notebook',   name: 'Cuaderno Rayado',  bg: '#fffef9', ink: '#1e293b', pattern: 'linear-gradient(90deg, transparent 14px, rgba(239,68,68,0.45) 14px, rgba(239,68,68,0.45) 15px, transparent 15px), repeating-linear-gradient(to bottom, transparent 0, transparent 7px, rgba(59,130,246,0.22) 7px, rgba(59,130,246,0.22) 8px)', dark: false },
  { id: 'sheet-carbon',     name: 'Carbón',           bg: '#1b1c1f', ink: '#f4f4f5', pattern: 'none', dark: true  },
  { id: 'sheet-cream',      name: 'Papel Ahuesado',   bg: '#fdf8ec', ink: '#27211a', pattern: 'none', dark: false },
  { id: 'sheet-parchment',  name: 'Pergamino',        bg: '#f3e6cc', ink: '#2f2316', pattern: 'radial-gradient(circle at 20% 20%, rgba(255,255,255,0.4), transparent 60%)', dark: false },
  { id: 'sheet-grid',       name: 'Milimetrado',      bg: '#fbfdff', ink: '#1e293b', pattern: 'linear-gradient(to right, rgba(100,116,139,0.2) 1px, transparent 1px), linear-gradient(to bottom, rgba(100,116,139,0.2) 1px, transparent 1px)', bgSize: '8px 8px', dark: false },
  { id: 'sheet-staff',      name: 'Pentagrama',       bg: '#fffef9', ink: '#1c1917', pattern: 'repeating-linear-gradient(to bottom, transparent 0, transparent 4px, rgba(28,25,23,0.16) 4px, rgba(28,25,23,0.16) 5px)', dark: false },
  { id: 'sheet-chalkboard', name: 'Pizarra',          bg: '#162b22', ink: '#f1f5f2', pattern: 'none', dark: true  },
  { id: 'sheet-blueprint',  name: 'Plano Azul',       bg: '#0d2542', ink: '#e6f2ff', pattern: 'linear-gradient(to right, rgba(125,211,252,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(125,211,252,0.22) 1px, transparent 1px)', bgSize: '8px 8px', dark: true  },
  { id: 'sheet-kraft',      name: 'Papel Kraft',      bg: '#e6d3b3', ink: '#2b2116', pattern: 'none', dark: false },
  { id: 'sheet-minimal',    name: 'Minimalista',      bg: '#f8fafc', ink: '#334155', pattern: 'none', dark: false }
];

function hexToRgb(hex) {
  const clean = String(hex || '#047857').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return { r: 4, g: 120, b: 87 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function adjustHexBrightness(hex, amount) {
  const { r, g, b } = hexToRgb(hex);
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const nr = clamp(r + amount);
  const ng = clamp(g + amount);
  const nb = clamp(b + amount);
  return '#' + [nr, ng, nb].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function generateProfileCode(seed) {
  const base = String(seed || 'atril-' + Math.random().toString(36).slice(2, 8)).replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase().slice(0, 14) || 'MUSICO';
  return `ATRIL-PROFILE:${base}`;
}

function createDefaultSongs() {
  const now = Date.now();
  return [
    {
      id: 'song-demo-1',
      title: 'Sublime Gracia',
      artist: 'John Newton (Himno Tradicional)',
      key: 'G',
      bpm: 84,
      transpose: 0,
      favorite: true,
      folderId: 'fld-songs-himnos',
      source: 'manual',
      createdAt: now - 30000,
      updatedAt: now - 10000,
      content: `[Verso 1]
G                G7         C          G
Sublime gracia del Señor, que a un infeliz salvó;
G                  Em        A7         D
Fui ciego mas hoy veo yo, perdido y Él me halló.

[Coro]
G                G7         C          G
Su gracia me enseñó a temer, mis dudas ahuyentó;
Em               G/D       C     D7    G
¡Oh, cuán precioso fue a mi ser, cuando Él me transformó!`
    },
    {
      id: 'song-demo-2',
      title: 'Cuán Grande es Él',
      artist: 'Carl Boberg',
      key: 'A',
      bpm: 76,
      transpose: 0,
      favorite: false,
      folderId: 'fld-songs-adoracion',
      source: 'manual',
      createdAt: now - 25000,
      updatedAt: now - 20000,
      content: `[Verso 1]
A                  A7             D
Señor mi Dios, al contemplar los cielos,
A                  E7             A    E7
El firmamento y las estrellas mil;

[Coro]
A              D              A
Mi corazón entona la canción:
F#m          Bm7      E7         A
¡Cuán grande es Él! ¡Cuán grande es Él!`
    }
  ];
}

function createDefaultLyrics() {
  const now = Date.now();
  return [
    {
      id: 'lyric-demo-1',
      title: 'Santo, Santo, Santo (Proyección)',
      artist: 'Reginald Heber',
      favorite: true,
      folderId: 'fld-lyrics-domingo',
      source: 'manual',
      createdAt: now - 15000,
      updatedAt: now - 15000,
      content: `[Verso 1]
Santo, Santo, Santo, Señor Omnipotente,
Siempre el labio mío loores te dará.

[Coro]
Santo, Santo, Santo, te adoro reverente,
Dios en tres personas, bendita Trinidad.`
    }
  ];
}

function createInitialModeUi() {
  return {
    songs: { searchQuery: '', filter: 'all', favoritesOnly: false, sourceFilter: 'all', sortOrder: 'title-asc', folderId: 'all', scrollTop: 0, recentIds: ['song-demo-1'] },
    scores: { searchQuery: '', filter: 'all', favoritesOnly: false, sourceFilter: 'all', sortOrder: 'updated-desc', folderId: 'all', scrollTop: 0, recentIds: [] },
    lyrics: { searchQuery: '', filter: 'all', favoritesOnly: false, sourceFilter: 'all', sortOrder: 'title-asc', folderId: 'all', scrollTop: 0, recentIds: ['lyric-demo-1'] }
  };
}

function normalizeSearchStr(str) {
  return String(str || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const CHROMATIC_SEMITONES = {
  C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4,
  F: 5, 'E#': 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, Cb: 11
};

function computeSemitonesBetweenKeys(fromKey, toKey) {
  const m1 = String(fromKey || 'C').trim().match(/^([A-G][#b]?)/i);
  const m2 = String(toKey || '').trim().match(/^([A-G][#b]?)/i);
  if (!m1 || !m2) return 0;
  const k1 = m1[1][0].toUpperCase() + (m1[1][1] || '');
  const k2 = m2[1][0].toUpperCase() + (m2[1][1] || '');
  const s1 = CHROMATIC_SEMITONES[k1];
  const s2 = CHROMATIC_SEMITONES[k2];
  if (s1 === undefined || s2 === undefined) return 0;
  let diff = (s2 - s1 + 12) % 12;
  if (diff > 6) diff -= 12;
  return diff;
}

const FOLDER_PALETTE = ['#047857', '#2563eb', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#475569'];

// ============================================================================
// ESTADO GLOBAL
// ============================================================================
const state = {
  sessionMode: 'pending', // 'pending' | 'guest' | 'cloud'
  initialViewMode: 'hub',
  activeMode: 'hub',
  theme: 'theme-warm',
  sheetStyle: 'sheet-default',
  rehearsalMode: false,
  stageLocked: false,
  desktopSidebarCollapsed: false,
  mobileSidebarOpen: false,

  notation: 'american',
  accidentalPref: 'auto', // 'auto' | 'sharp' | 'flat'
  simplifyChords: false,
  lyricsOnly: false,
  chordWeight: 'bold', // 'bold' | 'normal'
  chordColors: [...DEFAULT_TEN_COLORS],
  activeChordColor: DEFAULT_TEN_COLORS[0],
  appIconStyle: 'photo',

  fontSize: 17,
  lineHeight: 1.65,
  scrollSpeed: 2,
  metronomeBpm: 100,

  activeSongId: 'song-demo-1',
  activeScoreId: null,
  activeScorePage: 0,
  scoreZoom: 100,
  scoreRotation: 0,
  scoreAnnotateMode: false,
  activeLyricId: 'lyric-demo-1',

  songs: createDefaultSongs(),
  scores: [],
  lyrics: createDefaultLyrics(),

  folders: [
    { id: 'fld-songs-himnos', name: 'Himnos Clásicos', color: '#047857', parentId: '' },
    { id: 'fld-songs-adoracion', name: 'Adoración', color: '#2563eb', parentId: '' }
  ],
  scoreFolders: [{ id: 'fld-scores-coro', name: 'Arreglos Corales' }],
  lyricFolders: [{ id: 'fld-lyrics-domingo', name: 'Servicio Domingo' }],

  customQuickChords: ['G', 'C', 'D', 'Em', 'Am7', 'D/F#'],
  medleys: [],
    lyricMedleys: [],
    activeLyricMedleyId: null,
    lyricFontSize: 18,
    lyricLineHeight: 1.6,
    lyricAlign: 'left',
    lyricScrollSpeed: 25,
  activeMedley: null,
  trash: [],
  deletedIds: {},
  songHistory: {},
  connectedDevices: [],
  sharedInbox: [],
  frequentContacts: [],
  inboxRouteFolder: true,
  privateNotes: {},
  personalTransposes: {},
  profile: {
    loggedIn: false,
    userId: '',
    accessToken: '',
    refreshToken: '',
    name: '',
    username: '',
    email: '',
    passwordHash: '',
    avatarDataUrl: '',
    avatarIcon: 'music',
    profileCode: generateProfileCode('LOCAL' + Date.now().toString().slice(-4)),
    searchable: true,
    showPresence: true,
    simplifyLevel: 0,
    pianoAudioEnabled: true,
    pianoVolume: 0.8,
    guestNoticeShown: false,
    autoStageLock: false,
    deviceReadOnly: false,
    backupReminderDays: 7,
    lastBackupAt: 0,
    requireLoginOnBoot: false
  },
  modeUi: createInitialModeUi(),

  cloud: {
    supabaseUrl: '',
    supabaseKey: '',
    profileId: 'atril-principal',
    geminiApiKey: '',
    syncStatus: 'local', // 'local' | 'pending' | 'synced' | 'error'
    lastSyncedAt: 0,
    lastLocalEditAt: 0,
    cloudUpdatedAt: ''
  }
};

const runtime = {
  autoScrollTimer: null,
  autoScrollPausedManually: false,
  metronomeTimer: null,
  metronomeBeat: 0,
  tapTimes: [],
  deferredInstallPrompt: null,
  waitingSwWorker: null,
  popoverChord: 'C',
  popoverInversion: 0,
  currentScoreObjectUrls: [],
  omrPendingFile: null,
  omrLastAnalysis: null,
  omrPendingWebpPages: null,
  pendingOcrFile: null,
  webResultsCache: [],
  editorUndoStack: [],
  visualPlacerActive: false,
  pendingDuplicatePayload: null,
  confirmResolver: null,
  medleyDraftSongIds: [],
  bulkQueue: [],
  medleySavedTransposes: null,
  pendingExcelMedleys: [],
  autoSyncTimer: null,
  lastVisibilityPullAt: 0,
  pendingCloudConflict: null,
  pendingRestoreData: null,
  realtimeClient: null,
  chatController: null,
  cloudConfigCache: null,
  pendingReceivedCard: null,
  lastSyncDeviceText: ''
};

// ============================================================================
// HELPER LUCIDE ICON SEGURO
// ============================================================================
export function setLucideIcon(id, name) {
  const existing = document.getElementById(id);
  if (!existing) return;
  const replacement = document.createElement('i');
  replacement.id = id;
  replacement.setAttribute('data-lucide', name);
  const cleanClasses = (existing.getAttribute('class') || 'h-4 w-4')
    .split(/\s+/).filter((c) => c && !c.startsWith('lucide')).join(' ');
  replacement.className = cleanClasses || 'h-4 w-4';
  existing.replaceWith(replacement);
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons({ nodes: [replacement] });
  }
}

function refreshAllLucideIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons({ attrs: { 'stroke-width': 2 }, nameAttr: 'data-lucide' });
  }
}

// ============================================================================
// INDEXEDDB
// ============================================================================
function openScoresDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: 'scoreId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveScorePackageToIdb(scoreId, pages) {
  const db = await openScoresDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put({ scoreId, pages, savedAt: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadScorePackageFromIdb(scoreId) {
  const db = await openScoresDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(scoreId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function deleteScorePackageFromIdb(scoreId) {
  const db = await openScoresDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(scoreId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ============================================================================
// PERSISTENCIA LOCALSTORAGE
// ============================================================================
function loadPersistedState() {
  try {
    const activeKey = getStorageKeyForAccount();
    const raw = localStorage.getItem(activeKey);
    if (!raw) return;
    const saved = JSON.parse(raw);
    const scalarKeys = [
      'sessionMode', 'initialViewMode', 'activeMode', 'theme', 'sheetStyle', 'inboxRouteFolder',
      'desktopSidebarCollapsed', 'notation', 'accidentalPref', 'simplifyChords', 'lyricsOnly',
      'chordWeight', 'activeChordColor', 'appIconStyle', 'fontSize', 'lineHeight', 'scrollSpeed', 'metronomeBpm',
      'activeSongId', 'activeScoreId', 'activeLyricId'
    ];
    for (const k of scalarKeys) {
      if (saved[k] !== undefined) state[k] = saved[k];
    }
    if (Array.isArray(saved.chordColors) && saved.chordColors.length === 10) state.chordColors = saved.chordColors;
    if (Array.isArray(saved.songs)) state.songs = saved.songs;
    if (Array.isArray(saved.scores)) state.scores = saved.scores;
    if (Array.isArray(saved.lyrics)) state.lyrics = saved.lyrics;
    if (Array.isArray(saved.folders)) state.folders = saved.folders;
    if (Array.isArray(saved.scoreFolders)) state.scoreFolders = saved.scoreFolders;
    if (Array.isArray(saved.lyricFolders)) state.lyricFolders = saved.lyricFolders;
    if (Array.isArray(saved.customQuickChords)) state.customQuickChords = saved.customQuickChords;
    if (Array.isArray(saved.medleys)) state.medleys = saved.medleys;
    if (Array.isArray(saved.lyricMedleys)) state.lyricMedleys = saved.lyricMedleys;
    if (Array.isArray(saved.trash)) state.trash = saved.trash;
    if (saved.deletedIds && typeof saved.deletedIds === 'object') state.deletedIds = saved.deletedIds;
    if (saved.songHistory && typeof saved.songHistory === 'object') state.songHistory = saved.songHistory;
    if (Array.isArray(saved.connectedDevices)) state.connectedDevices = saved.connectedDevices;
    if (Array.isArray(saved.sharedInbox)) state.sharedInbox = saved.sharedInbox;
    if (Array.isArray(saved.frequentContacts)) state.frequentContacts = saved.frequentContacts;
    if (saved.profile && typeof saved.profile === 'object') {
      state.profile = { ...state.profile, ...saved.profile };
    }

    if (saved.modeUi && typeof saved.modeUi === 'object') {
      const defaults = createInitialModeUi();
      for (const mode of ['songs', 'scores', 'lyrics']) {
        state.modeUi[mode] = {
          ...defaults[mode],
          ...(saved.modeUi[mode] || {}),
          recentIds: Array.isArray(saved.modeUi[mode]?.recentIds) ? saved.modeUi[mode].recentIds : defaults[mode].recentIds
        };
      }
    }
    if (saved.privateNotes && typeof saved.privateNotes === 'object') state.privateNotes = saved.privateNotes;
    if (saved.personalTransposes && typeof saved.personalTransposes === 'object') state.personalTransposes = saved.personalTransposes;
    if (saved.cloud && typeof saved.cloud === 'object') {
      state.cloud = { ...state.cloud, ...saved.cloud };
    }
    // Iniciar siempre desbloqueado (sin recordar Modo Ensayo ni Bloqueo de Escenario)
    state.rehearsalMode = false;
    state.stageLocked = false;
    // Purga automática de papelera local (> 30 días)
    if (Array.isArray(state.trash) && state.trash.length) {
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      const expired = state.trash.filter((t) => (t.deletedAt || 0) < cutoff);
      if (expired.length) {
        state.trash = state.trash.filter((t) => (t.deletedAt || 0) >= cutoff);
        for (const entry of expired) {
          if (entry.itemType === 'score' && entry.item?.id) deleteScorePackageFromIdb(entry.item.id).catch(() => {});
        }
      }
    }
  } catch {
    // Continuar con estado por defecto
  }
}

function saveState(options = {}) {
  const { skipCloudSchedule = false } = options;
  try {
    if (!skipCloudSchedule) {
      state.cloud.lastLocalEditAt = Date.now();
      if (state.sessionMode === 'cloud' && state.profile.loggedIn) {
        state.cloud.syncStatus = 'pending';
      }
    }
    const serializable = {
      sessionMode: state.sessionMode,
      initialViewMode: state.initialViewMode,
      activeMode: state.activeMode,
      theme: state.theme,
      sheetStyle: state.sheetStyle,
      desktopSidebarCollapsed: state.desktopSidebarCollapsed,
      notation: state.notation,
      accidentalPref: state.accidentalPref,
      simplifyChords: state.simplifyChords,
      lyricsOnly: state.lyricsOnly,
      chordWeight: state.chordWeight,
      chordColors: state.chordColors,
      activeChordColor: state.activeChordColor,
      appIconStyle: state.appIconStyle,
      fontSize: state.fontSize,
      lineHeight: state.lineHeight,
      scrollSpeed: state.scrollSpeed,
      metronomeBpm: state.metronomeBpm,
      activeSongId: state.activeSongId,
      activeScoreId: state.activeScoreId,
      activeLyricId: state.activeLyricId,
      songs: state.songs,
      scores: state.scores,
      lyrics: state.lyrics,
      folders: state.folders,
      scoreFolders: state.scoreFolders,
      lyricFolders: state.lyricFolders,
      customQuickChords: state.customQuickChords,
      medleys: state.medleys,
      lyricMedleys: state.lyricMedleys,
      trash: state.trash,
      deletedIds: state.deletedIds,
      songHistory: state.songHistory,
      connectedDevices: state.connectedDevices,
      sharedInbox: state.sharedInbox,
      frequentContacts: state.frequentContacts,
      inboxRouteFolder: state.inboxRouteFolder,
      privateNotes: state.privateNotes,
      personalTransposes: state.personalTransposes,
      profile: state.profile,
      modeUi: state.modeUi,
      cloud: state.cloud
    };
    localStorage.setItem(getStorageKeyForAccount(), JSON.stringify(serializable));
    syncActiveAccountInRegistry();
    updateHeaderProfileBadge();
    updateSyncStatusBadges();
    if (!skipCloudSchedule && state.sessionMode === 'cloud' && state.profile.loggedIn) {
      scheduleAutoCloudSync();
    }
  } catch {
    showToast('Almacenamiento local casi lleno. Revisa Diagnóstico.', 'warning');
  }
}

function syncActiveAccountInRegistry() {
  const id = getActiveAccountId();
  const list = loadAccountsRegistry();
  const idx = list.findIndex((a) => a.id === id);
  const entry = {
    id,
    label: state.profile.loggedIn ? (state.profile.name || state.profile.email || 'Cuenta') : (idx >= 0 ? list[idx].label : 'Personal (Local)'),
    type: state.profile.loggedIn ? 'cloud' : 'guest',
    name: state.profile.name || 'Invitado',
    email: state.profile.email || '',
    avatarDataUrl: state.profile.avatarDataUrl || '',
    avatarIcon: state.profile.avatarIcon || 'music',
    updatedAt: Date.now()
  };
  if (idx >= 0) list[idx] = { ...list[idx], ...entry };
  else list.push(entry);
  saveAccountsRegistry(list);
}

// ============================================================================
// TOASTS Y MODAL PROPIO (#appConfirmModal)
// ============================================================================
export function showToast(message, variant = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const palette = {
    info: 'border-stone-700 bg-stone-900 text-stone-100',
    success: 'border-emerald-600 bg-emerald-950 text-emerald-100',
    warning: 'border-amber-500 bg-amber-950 text-amber-100',
    error: 'border-red-600 bg-red-950 text-red-100'
  };
  const toast = document.createElement('div');
  toast.className = `pointer-events-auto flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-medium shadow-xl transition-all duration-200 ${palette[variant] || palette.info}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-1');
    setTimeout(() => toast.remove(), 220);
  }, 3400);
}

function openAppDialog({ title, message, acceptText = 'Aceptar', cancelText = 'Cancelar', inputMode = false, defaultValue = '', placeholder = '' }) {
  return new Promise((resolve) => {
    const modal = document.getElementById('appConfirmModal');
    document.getElementById('appConfirmTitle').textContent = title;
    document.getElementById('appConfirmMessage').textContent = message;
    document.getElementById('appConfirmAcceptBtn').textContent = acceptText;
    document.getElementById('appConfirmCancelBtn').textContent = cancelText;

    const inputWrap = document.getElementById('appPromptInputWrapper');
    const inputEl = document.getElementById('appPromptInput');
    if (inputMode) {
      inputWrap.classList.remove('hidden');
      inputEl.value = defaultValue;
      inputEl.placeholder = placeholder;
    } else {
      inputWrap.classList.add('hidden');
      inputEl.value = '';
    }

    modal.classList.remove('hidden');
    modal.classList.add('flex');

    runtime.confirmResolver = (confirmed) => {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      runtime.confirmResolver = null;
      resolve(inputMode ? (confirmed ? inputEl.value.trim() : null) : Boolean(confirmed));
    };

    setTimeout(() => (inputMode ? inputEl : document.getElementById('appConfirmAcceptBtn')).focus(), 30);
  });
}

function askConfirm(title, message, acceptText = 'Confirmar') {
  return openAppDialog({ title, message, acceptText, inputMode: false });
}

function askInputPrompt(title, message, defaultValue = '', placeholder = '') {
  return openAppDialog({ title, message, acceptText: 'Guardar', inputMode: true, defaultValue, placeholder });
}

// ============================================================================
// CIERRE DE UI TRANSITORIA Y SIDEBAR MÓVIL
// ============================================================================
function closeAllTransientUi() {
  const modalIds = [
    'chordPopover', 'editorModal', 'omrWizardModal', 'ocrModal',
    'medleyModal', 'medleyExcelModal', 'scoreMetaModal', 'scoreFullscreenOverlay', 'lyricProjectionOverlay', 'settingsModal', 'profileModal', 'sharedModal', 'shareUserModal', 'shareSheetModal', 'chatLibraryPickerModal', 'receivedCardPreviewModal', 'fullscreenOverlay'
  ];
  for (const id of modalIds) {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }
  }
  if (runtime.confirmResolver) runtime.confirmResolver(false);
  closeMobileSidebar();
}

function openModalById(id) {
  closeAllTransientUi();
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('hidden');
  el.classList.add('flex');
  if (id === 'ocrModal') syncOcrSaveButtons();
}

function syncMobileSidebarInert() {
  const sidebar = document.getElementById('appSidebar');
  if (!sidebar) return;
  const isMobileViewport = window.matchMedia('(max-width: 1023px)').matches;
  const shouldInert = isMobileViewport && !state.mobileSidebarOpen;
  sidebar.inert = shouldInert;
  if (shouldInert) {
    sidebar.setAttribute('aria-hidden', 'true');
  } else {
    sidebar.removeAttribute('aria-hidden');
  }
}

function openMobileSidebar() {
  if (state.activeMode === 'hub') return;
  state.mobileSidebarOpen = true;
  document.getElementById('appSidebar')?.classList.remove('-translate-x-full');
  document.getElementById('mobileSidebarBackdrop')?.classList.remove('hidden');
  syncMobileSidebarInert();
}

function closeMobileSidebar() {
  const sidebar = document.getElementById('appSidebar');
  const hadFocus = Boolean(sidebar && document.activeElement && sidebar.contains(document.activeElement));
  state.mobileSidebarOpen = false;
  sidebar?.classList.add('-translate-x-full');
  document.getElementById('mobileSidebarBackdrop')?.classList.add('hidden');
  if (hadFocus) {
    const mobileBtn = document.getElementById('mobileSidebarBtn');
    if (mobileBtn && !mobileBtn.classList.contains('invisible') && mobileBtn.offsetParent !== null) {
      mobileBtn.focus();
    } else {
      document.activeElement?.blur?.();
    }
  }
  syncMobileSidebarInert();
}

// ============================================================================
// TEMAS, 10 COLORES, MODO ENSAYO Y BLOQUEO DE ESCENARIO
// ============================================================================
const BRAND_GRAND_PIANO_SVG = (cls = 'h-5 w-5') =>
  `<svg viewBox="0 0 64 64" class="${cls}" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 14 L50 28"/><path d="M18 14 L16 17 L44 29"/><path d="M21 19 L16 28"/><path d="M14 28 H50 Q53 28 53 31 V34 H11 V31 Q11 28 14 28 Z"/><rect x="10" y="34" width="44" height="7" rx="1.5"/><path d="M18 34 V38 M26 34 V38 M34 34 V38 M42 34 V38 M48 34 V38"/><path d="M14 41 V55 M18 41 V55 M14 55 Q16 57 18 55"/><path d="M46 41 V55 M50 41 V55 M46 55 Q48 57 50 55"/><rect x="24" y="45" width="16" height="4" rx="2"/><rect x="26" y="49" width="12" height="6" rx="1"/></svg>`;

const BRAND_CLASSIC_PIANO_SVG = (cls = 'h-5 w-5') =>
  `<svg viewBox="0 0 24 24" class="${cls}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 4v9m4-9v9m4-9v9"/><path d="M7 4h2v7H7zm5 0h2v7h-2z" fill="currentColor" stroke="none"/></svg>`;

function buildTintedPianoIconDataUrl(styleMode, accentHex) {
  try {
    const svg = styleMode === 'classic'
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect width="192" height="192" rx="42" fill="${accentHex}"/><g transform="translate(36,36) scale(5)" fill="none" stroke="#ffffff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 4v9m4-9v9m4-9v9"/><path d="M7 4h2v7H7zm5 0h2v7h-2z" fill="#ffffff" stroke="none"/></g></svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect width="192" height="192" rx="42" fill="${accentHex}"/><g transform="translate(24,24) scale(2.25)" fill="none" stroke="#ffffff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="M18 14 L50 28"/><path d="M18 14 L16 17 L44 29"/><path d="M21 19 L16 28"/><path d="M14 28 H50 Q53 28 53 31 V34 H11 V31 Q11 28 14 28 Z"/><rect x="10" y="34" width="44" height="7" rx="1.5"/><path d="M18 34 V38 M26 34 V38 M34 34 V38 M42 34 V38 M48 34 V38"/><path d="M14 41 V55 M18 41 V55 M14 55 Q16 57 18 55"/><path d="M46 41 V55 M50 41 V55 M46 55 Q48 57 50 55"/><rect x="24" y="45" width="16" height="4" rx="2"/><rect x="26" y="49" width="12" height="6" rx="1"/></g></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  } catch {
    return './icons/icon-192.png';
  }
}

function applyAppIconStyle() {
  const mode = state.appIconStyle || 'photo';
  const accent = state.activeChordColor || DEFAULT_TEN_COLORS[0];
  const webWrap = document.getElementById('brandLogoIconWrap');
  const gateWrap = document.getElementById('loginGateLogoWrap');
  const usePhoto = mode === 'photo';
  const useClassic = mode === 'classic';

  if (webWrap) {
    webWrap.innerHTML = usePhoto
      ? `<img src="./icons/icon-192.png" alt="Atril Digital" class="h-full w-full rounded-xl object-cover" />`
      : (useClassic ? BRAND_CLASSIC_PIANO_SVG('h-5 w-5') : BRAND_GRAND_PIANO_SVG('h-5 w-5'));
  }
  if (gateWrap) {
    gateWrap.innerHTML = usePhoto
      ? `<img src="./icons/icon-192.png" alt="Atril Digital" class="h-full w-full rounded-2xl object-cover" />`
      : (useClassic ? BRAND_CLASSIC_PIANO_SVG('h-7 w-7') : BRAND_GRAND_PIANO_SVG('h-7 w-7'));
  }

  const faviconEl = document.getElementById('appFaviconLink');
  const appleEl = document.getElementById('appleTouchIconLink');
  const webIconHref = buildTintedPianoIconDataUrl(useClassic ? 'classic' : 'accent', accent);
  const mobileIconHref = mode === 'photo' ? './icons/icon-192.png' : buildTintedPianoIconDataUrl(mode, accent);
  if (faviconEl) faviconEl.setAttribute('href', webIconHref);
  if (appleEl) appleEl.setAttribute('href', mobileIconHref);
}

function renderAppIconStyleGrid() {
  const grid = document.getElementById('appIconStyleGrid');
  if (!grid) return;
  const cur = state.appIconStyle || 'photo';
  const accent = state.activeChordColor || DEFAULT_TEN_COLORS[0];
  const options = [
    {
      id: 'photo',
      label: 'Piano crema (Foto)',
      desc: 'Celular: foto original · Web: piano color principal',
      preview: `<img src="./icons/icon-192.png" alt="Piano original" class="h-10 w-10 rounded-xl object-cover border shrink-0" />`
    },
    {
      id: 'accent',
      label: 'Piano color principal',
      desc: 'Celular y Web con el piano de cola en tu color',
      preview: `<span class="flex h-10 w-10 items-center justify-center rounded-xl text-white shrink-0 shadow-xs" style="background:${escapeHtml(accent)}">${BRAND_GRAND_PIANO_SVG('h-6 w-6')}</span>`
    },
    {
      id: 'classic',
      label: 'Teclado Piano Acordes',
      desc: 'Ícono clásico de teclas en tu color principal',
      preview: `<span class="flex h-10 w-10 items-center justify-center rounded-xl text-white shrink-0 shadow-xs" style="background:${escapeHtml(accent)}">${BRAND_CLASSIC_PIANO_SVG('h-6 w-6')}</span>`
    }
  ];
  grid.innerHTML = options.map((opt) => `
    <button type="button" data-action="select-app-icon-style" data-icon-style="${opt.id}" class="flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition ${cur === opt.id ? 'border-emerald-500 ring-1 ring-emerald-500 bg-emerald-500/5' : 'studio-btn'}">
      ${opt.preview}
      <div class="min-w-0">
        <span class="block font-bold text-xs leading-tight">${opt.label}</span>
        <span class="block text-[10px] studio-muted mt-0.5 leading-snug">${opt.desc}</span>
      </div>
    </button>
  `).join('');
}

function applyRootHtmlClasses() {
  const html = document.documentElement;
  const allBgIds = BACKGROUND_THEMES.map((t) => t.id);
  const allSheetIds = SHEET_FORMATS.map((s) => s.id);
  html.classList.remove(...allBgIds, ...allSheetIds, 'chord-weight-bold', 'chord-weight-normal');

  const activeBg = BACKGROUND_THEMES.find((t) => t.id === state.theme) || BACKGROUND_THEMES[0];
  const activeSheet = SHEET_FORMATS.find((s) => s.id === state.sheetStyle) || SHEET_FORMATS[0];
  html.classList.add(activeBg.id);
  html.classList.add(activeSheet.id);
  html.classList.add(state.chordWeight === 'normal' ? 'chord-weight-normal' : 'chord-weight-bold');
  html.classList.toggle('rehearsal-mode', Boolean(state.rehearsalMode));
  html.classList.toggle('stage-locked', Boolean(state.stageLocked));
  html.classList.toggle('mode-hub', state.activeMode === 'hub');

  // Aplicar color principal global de toda la aplicación (10 colores en Preferencias)
  const accent = state.activeChordColor || DEFAULT_TEN_COLORS[0];
  const { r, g, b } = hexToRgb(accent);
  const isDarkSurface = activeBg.dark || activeSheet.dark;
  const chordReadable = isDarkSurface ? adjustHexBrightness(accent, 68) : accent;
  html.style.setProperty('--accent', accent);
  applyAppIconStyle();
  html.style.setProperty('--accent-hover', adjustHexBrightness(accent, -18));
  html.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.14)`);
  html.style.setProperty('--accent-soft-hover', `rgba(${r}, ${g}, ${b}, 0.25)`);
  html.style.setProperty('--accent-border', `rgba(${r}, ${g}, ${b}, 0.42)`);
  html.style.setProperty('--chord-color', chordReadable);
  html.style.setProperty('--chord-bg', `rgba(${r}, ${g}, ${b}, ${isDarkSurface ? 0.22 : 0.12})`);
  html.style.setProperty('--chord-hover-bg', `rgba(${r}, ${g}, ${b}, ${isDarkSurface ? 0.34 : 0.22})`);

  setLucideIcon('stageLockIcon', state.stageLocked ? 'lock' : 'unlock');
  const stageBtn = document.getElementById('stageLockBtn');
  if (stageBtn) {
    stageBtn.classList.toggle('is-active-pill', state.stageLocked);
    stageBtn.title = state.stageLocked ? 'Escenario Bloqueado (clic para desbloquear)' : 'Bloqueo de Escenario';
  }
  const rehBtn = document.getElementById('rehearsalModeBtn');
  if (rehBtn) {
    rehBtn.classList.toggle('is-active-pill', state.rehearsalMode);
    rehBtn.title = state.rehearsalMode ? 'Modo Ensayo Activo' : 'Modo Ensayo';
  }

  const profLabel = document.getElementById('headerProfileLabel');
  if (profLabel) {
    profLabel.textContent = (state.profile?.loggedIn && state.profile?.name) ? state.profile.name.split(' ')[0] : 'Perfil';
  }
  const unreadBadge = document.getElementById('sharedUnreadBadge');
  if (unreadBadge) {
    const count = state.sharedInbox.length;
    unreadBadge.textContent = String(count);
    unreadBadge.classList.toggle('hidden', count === 0);
  }

  const badge = document.getElementById('activeStatusBadge');
  if (badge) {
    if (state.stageLocked) badge.textContent = 'Escenario Bloqueado';
    else if (state.rehearsalMode) badge.textContent = 'Modo Ensayo Activo';
    else badge.textContent = state.sessionMode === 'cloud' ? 'Conectado a Nube' : 'Estudio & Escenario';
  }

  window.__atrilPianoAudioEnabled = state.profile.pianoAudioEnabled !== false;
  window.__atrilPianoVolume = typeof state.profile.pianoVolume === 'number' ? state.profile.pianoVolume : 0.8;
  updateHeaderProfileBadge();
}

function toggleRehearsalMode() {
  state.rehearsalMode = !state.rehearsalMode;
  if (state.rehearsalMode) closeMobileSidebar();
  applyRootHtmlClasses();
  saveState();
  showToast(state.rehearsalMode ? 'Modo Ensayo activado' : 'Modo Ensayo desactivado');
}

function toggleStageLock() {
  state.stageLocked = !state.stageLocked;
  if (state.stageLocked) {
    closeAllTransientUi();
    closeMobileSidebar();
  }
  applyRootHtmlClasses();
  saveState();
  showToast(state.stageLocked ? 'Escenario bloqueado' : 'Escenario desbloqueado');
}

function cycleTheme() {
  const order = ['theme-warm', 'theme-oled', 'theme-contrast'];
  const labels = { 'theme-warm': 'Papel Ahuesado Cálido', 'theme-oled': 'Negro Puro OLED', 'theme-contrast': 'Alto Contraste Escenario' };
  state.theme = order[(order.indexOf(state.theme) + 1) % order.length];
  applyRootHtmlClasses();
  saveState();
  showToast(`Tema: ${labels[state.theme]}`);
}

// ============================================================================
// NAVEGACIÓN Y AISLAMIENTO STATE.MODEUI
// ============================================================================
function saveCurrentSidebarScroll() {
  const mode = state.activeMode;
  if (!['songs', 'scores', 'lyrics'].includes(mode)) return;
  const viewport = document.getElementById('sidebarScrollViewport');
  if (viewport) state.modeUi[mode].scrollTop = viewport.scrollTop;
}

function restoreModeSidebarControls(mode) {
  if (!['songs', 'scores', 'lyrics'].includes(mode)) return;
  const ui = state.modeUi[mode];
  const searchInput = document.getElementById('sidebarSearchInput');
  const clearBtn = document.getElementById('clearSearchBtn');
  const sortSelect = document.getElementById('sidebarSortSelect');
  const sourceSelect = document.getElementById('sidebarSourceSelect');

  if (searchInput) searchInput.value = ui.searchQuery || '';
  if (clearBtn) clearBtn.classList.toggle('hidden', !ui.searchQuery);
  if (sortSelect) sortSelect.value = ui.sortOrder || 'title-asc';
  if (sourceSelect) sourceSelect.value = ui.sourceFilter || 'all';

  if (mode === 'scores' && ui.filter === 'medley') ui.filter = 'all';
  document.querySelectorAll('.mode-filter-btn').forEach((btn) => {
    const isMedleyBtn = btn.dataset.filter === 'medley';
    const hideBtn = mode === 'scores' && isMedleyBtn;
    btn.classList.toggle('hidden', hideBtn);
    btn.classList.toggle('is-active-tab', !hideBtn && btn.dataset.filter === ui.filter);
  });
  const segParent = document.querySelector('.mode-filter-btn')?.parentElement;
  if (segParent) {
    segParent.classList.toggle('grid-cols-2', mode === 'scores');
    segParent.classList.toggle('grid-cols-3', mode !== 'scores');
  }
  const favToggleBtn = document.getElementById('sidebarFavToggleBtn');
  if (favToggleBtn) {
    const active = Boolean(ui.favoritesOnly);
    favToggleBtn.textContent = active ? '♥' : '♡';
    favToggleBtn.classList.toggle('is-active-pill', active);
    favToggleBtn.title = active ? 'Mostrando solo favoritas (clic para ver todas)' : 'Filtrar solo favoritas';
  }
}

function restoreModeSidebarScroll(mode) {
  if (!['songs', 'scores', 'lyrics'].includes(mode)) return;
  const viewport = document.getElementById('sidebarScrollViewport');
  if (viewport) viewport.scrollTop = state.modeUi[mode].scrollTop || 0;
}

function switchMode(targetMode) {
  if (!['hub', 'songs', 'scores', 'lyrics'].includes(targetMode)) return;
  saveCurrentSidebarScroll();
  closeAllTransientUi();
  if (targetMode !== 'songs' && runtime.autoScrollTimer) stopAutoScroll();

  state.activeMode = targetMode;
  const views = {
    hub: document.getElementById('hubView'),
    songs: document.getElementById('songsView'),
    scores: document.getElementById('scoresView'),
    lyrics: document.getElementById('lyricsView')
  };
  for (const [key, el] of Object.entries(views)) {
    if (el) el.classList.toggle('hidden', key !== targetMode);
  }

  const sidebar = document.getElementById('appSidebar');
  const desktopToggleBtn = document.getElementById('desktopSidebarToggleBtn');
  const mobileMenuBtn = document.getElementById('mobileSidebarBtn');

  document.documentElement.classList.toggle('mode-hub', targetMode === 'hub');
  if (targetMode === 'hub') {
    sidebar?.classList.add('lg:hidden');
    if (desktopToggleBtn) {
      desktopToggleBtn.disabled = true;
      desktopToggleBtn.classList.add('opacity-40', 'cursor-not-allowed');
    }
    mobileMenuBtn?.classList.add('invisible');
  } else {
    mobileMenuBtn?.classList.remove('invisible');
    if (desktopToggleBtn) {
      desktopToggleBtn.disabled = false;
      desktopToggleBtn.classList.remove('opacity-40', 'cursor-not-allowed');
    }
    sidebar?.classList.toggle('lg:hidden', Boolean(state.desktopSidebarCollapsed));
    setLucideIcon('desktopSidebarIcon', state.desktopSidebarCollapsed ? 'panel-left-open' : 'panel-left-close');
  }

  document.querySelectorAll('[data-nav-mode]').forEach((btn) => {
    btn.classList.toggle('is-active-nav', btn.dataset.navMode === targetMode);
  });

  if (targetMode === 'hub') {
    renderHubCounters();
  } else {
    document.getElementById('songList')?.classList.toggle('hidden', targetMode !== 'songs');
    document.getElementById('scoreList')?.classList.toggle('hidden', targetMode !== 'scores');
    document.getElementById('lyricList')?.classList.toggle('hidden', targetMode !== 'lyrics');

    restoreModeSidebarControls(targetMode);
    renderSidebarHeaderAndFolders();
    renderActiveModeList();
    restoreModeSidebarScroll(targetMode);

    if (targetMode === 'songs') renderSongViewer();
    if (targetMode === 'scores') renderScoreViewer();
    if (targetMode === 'lyrics') renderLyricViewer();
  }
  saveState();
}

function toggleDesktopSidebar() {
  if (state.activeMode === 'hub') return;
  state.desktopSidebarCollapsed = !state.desktopSidebarCollapsed;
  document.getElementById('appSidebar').classList.toggle('lg:hidden', state.desktopSidebarCollapsed);
  setLucideIcon('desktopSidebarIcon', state.desktopSidebarCollapsed ? 'panel-left-open' : 'panel-left-close');
  saveState();
}

// ============================================================================
// CARPETAS, RECIENTES Y LISTADOS INDEPENDIENTES
// ============================================================================
function getModeConfig(mode = state.activeMode) {
  if (mode === 'scores') return { mode: 'scores', headerTitle: 'Partituras', dotClass: 'bg-sky-500', itemsKey: 'scores', foldersKey: 'scoreFolders', listElementId: 'scoreList', activeIdKey: 'activeScoreId' };
  if (mode === 'lyrics') return { mode: 'lyrics', headerTitle: 'Letras', dotClass: 'bg-amber-500', itemsKey: 'lyrics', foldersKey: 'lyricFolders', listElementId: 'lyricList', activeIdKey: 'activeLyricId' };
  return { mode: 'songs', headerTitle: 'Acordes', dotClass: 'bg-emerald-500', itemsKey: 'songs', foldersKey: 'folders', listElementId: 'songList', activeIdKey: 'activeSongId' };
}

function registerRecentOpen(mode, itemId) {
  if (!itemId || !state.modeUi[mode]) return;
  const recents = state.modeUi[mode].recentIds.filter((id) => id !== itemId);
  recents.unshift(itemId);
  state.modeUi[mode].recentIds = recents.slice(0, 30);
}

function matchesSourceFilter(itemSource = 'manual', filterVal = 'all') {
  if (filterVal === 'all') return true;
  const src = (itemSource || 'manual').toLowerCase();
  if (filterVal === 'manual') return src === 'manual';
  if (filterVal === 'omr') return ['omr', 'musicxml', 'midi'].includes(src);
  if (filterVal === 'imported') return !['manual', 'omr', 'musicxml', 'midi'].includes(src);
  return true;
}

function getFolderAndDescendantIds(folders, rootId) {
  const result = new Set([rootId]);
  let added = true;
  while (added) {
    added = false;
    for (const f of folders) {
      if (f.parentId && result.has(f.parentId) && !result.has(f.id)) {
        result.add(f.id);
        added = true;
      }
    }
  }
  return result;
}

function getCollectionLabel(item) {
  if (!item) return '';
  const typeLabel = item.sourceType === 'himnario' ? 'Himnario' : item.sourceType === 'canticos' ? 'Cánticos' : '';
  const num = (item.sourceNumber || '').trim();
  if (typeLabel && num) return `${typeLabel} #${num}`;
  if (typeLabel) return typeLabel;
  if (num) return `#${num}`;
  return '';
}

function getFilteredAndSortedItems(mode) {
  const cfg = getModeConfig(mode);
  const ui = state.modeUi[mode];
  const rawItems = state[cfg.itemsKey] || [];
  const folders = state[cfg.foldersKey] || [];
  const q = normalizeSearchStr(ui.searchQuery || '').trim();

  const allowedFolders = (ui.folderId && ui.folderId !== 'all')
    ? getFolderAndDescendantIds(folders, ui.folderId)
    : null;

  let list = rawItems.filter((item) => {
    if (allowedFolders && !allowedFolders.has(item.folderId || '')) return false;
    if (ui.favoritesOnly && !item.favorite) return false;
    if (ui.filter === 'recent' && !ui.recentIds.includes(item.id)) return false;
    if (!matchesSourceFilter(item.source, ui.sourceFilter)) return false;
    if (q) {
      const colStr = `${item.sourceType || ''} ${item.sourceType === 'canticos' ? 'cantico canticos' : ''} ${item.sourceNumber || ''} #${item.sourceNumber || ''}`;
      const hay = normalizeSearchStr(`${item.title || ''} ${item.key || ''} ${colStr} ${item.content || ''}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (ui.filter === 'recent') {
    const rank = new Map(ui.recentIds.map((id, idx) => [id, idx]));
    list.sort((a, b) => (rank.get(a.id) ?? 9999) - (rank.get(b.id) ?? 9999));
    return list;
  }

  list = [...list];
  if (ui.sortOrder === 'title-desc') list.sort((a, b) => (b.title || '').localeCompare(a.title || '', 'es'));
  else if (ui.sortOrder === 'updated-desc') list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  else if (ui.sortOrder === 'created-desc') list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  else list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'es'));

  return list;
}

function renderSidebarHeaderAndFolders() {
  if (state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const ui = state.modeUi[cfg.mode];
  const folders = state[cfg.foldersKey] || [];
  const totalItems = (state[cfg.itemsKey] || []).length;

  document.getElementById('sidebarColorDot').className = `h-3 w-3 shrink-0 rounded-full ${cfg.dotClass}`;
  document.getElementById('sidebarModeTitle').textContent = cfg.headerTitle;
  document.getElementById('sidebarCountText').textContent = `${totalItems} ${totalItems === 1 ? 'elemento' : 'elementos'}`;

  const chipsWrap = document.getElementById('sidebarFolderChips');
  if (!chipsWrap) return;
  const allActive = !ui.folderId || ui.folderId === 'all';
  let html = `<button type="button" data-action="select-folder-filter" data-folder-id="all" class="rounded-lg border px-2.5 py-1 text-xs font-medium ${allActive ? 'is-active-tab' : 'studio-btn'}">Todas</button>`;

  const renderFolderTree = (parentId = '', depth = 0) => {
    const children = folders.filter((f) => (f.parentId || '') === parentId);
    for (const fld of children) {
      const isAct = ui.folderId === fld.id;
      const color = fld.color || '#047857';
      const indent = depth > 0 ? 'ml-2' : '';
      html += `
        <div class="inline-flex items-center rounded-lg border overflow-hidden ${indent} ${isAct ? 'is-active-tab' : 'studio-btn'}" style="${!isAct ? `border-left: 3px solid ${escapeHtml(color)};` : ''}">
          <button type="button" data-action="select-folder-filter" data-folder-id="${escapeHtml(fld.id)}" class="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium">
            ${depth > 0 ? '<span class="opacity-60">↳</span>' : ''}
            <span class="folder-color-dot" style="background-color:${escapeHtml(color)}"></span>
            <span>${escapeHtml(fld.name)}</span>
          </button>
          <button type="button" data-action="cycle-folder-color" data-folder-id="${escapeHtml(fld.id)}" data-stage-hide="true" class="px-1 py-1 text-[10px] opacity-70 hover:opacity-100" title="Cambiar color de carpeta">🎨</button>
          <button type="button" data-action="create-subfolder" data-folder-id="${escapeHtml(fld.id)}" data-stage-hide="true" class="px-1 py-1 text-[10px] opacity-70 hover:opacity-100" title="Crear subcarpeta">+</button>
          <button type="button" data-action="rename-folder" data-folder-id="${escapeHtml(fld.id)}" data-stage-hide="true" class="px-1 py-1 text-[10px] opacity-70 hover:opacity-100" title="Renombrar">✎</button>
          <button type="button" data-action="delete-folder" data-folder-id="${escapeHtml(fld.id)}" data-stage-hide="true" class="px-1.5 py-1 text-[10px] text-red-500 opacity-75 hover:opacity-100" title="Eliminar">✕</button>
        </div>`;
      renderFolderTree(fld.id, depth + 1);
    }
  };
  renderFolderTree('', 0);
  chipsWrap.innerHTML = html;
}

function isLyricMedleyContext() {
  return state.activeMode === 'lyrics' || runtime.medleyContext === 'lyrics';
}

function getMedleyStore(forLyrics = isLyricMedleyContext()) {
  if (forLyrics) {
    if (!Array.isArray(state.lyricMedleys)) state.lyricMedleys = [];
    return {
      isLyrics: true,
      list: state.lyricMedleys,
      items: state.lyrics,
      folders: state.lyricFolders,
      activeMedleyIdKey: 'activeLyricMedleyId',
      itemLabel: 'letras'
    };
  }
  if (!Array.isArray(state.medleys)) state.medleys = [];
  return {
    isLyrics: false,
    list: state.medleys,
    items: state.songs,
    folders: state.folders,
    activeMedleyIdKey: 'activeMedleyId',
    itemLabel: 'canciones'
  };
}

function renderSidebarMedleyList() {
  const wrap = document.getElementById('sidebarMedleyList');
  if (!wrap) return;
  const forLyrics = state.activeMode === 'lyrics';
  const store = getMedleyStore(forLyrics);
  const now = Date.now();
  const filtered = store.list.filter((m) => !(m.durationType === 'temporary' && m.expiresAt && m.expiresAt < now));
  if (forLyrics) state.lyricMedleys = filtered;
  else state.medleys = filtered;

  if (!filtered.length) {
    wrap.innerHTML = `<p class="text-xs studio-muted text-center py-6">No tienes Medleys de ${store.itemLabel} guardados aún. Crea uno o importa desde Excel.</p>`;
    return;
  }
  wrap.innerHTML = filtered.map((m) => {
    const ids = m.songIds || [];
    const titles = ids.map((id) => store.items.find((s) => s.id === id)?.title).filter(Boolean);
    const isActive = forLyrics ? (state.activeLyricMedleyId === m.id) : (state.activeMedley?.id === m.id);
    const keyPill = !forLyrics && m.commonKey ? `<span class="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">Tono ${escapeHtml(m.commonKey)}</span>` : '';
    const tempPill = m.durationType === 'temporary' ? '<span class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-700">5d</span>' : '';
    return `
      <div class="rounded-xl border p-2.5 space-y-1.5 ${isActive ? 'is-active-item' : 'studio-subpanel'}">
        <div class="flex items-start justify-between gap-2">
          <button type="button" data-action="${forLyrics ? 'activate-lyric-medley' : 'activate-medley'}" data-medley-id="${escapeHtml(m.id)}" class="min-w-0 flex-1 text-left">
            <div class="text-xs font-bold truncate">${escapeHtml(m.name)}</div>
            <div class="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] studio-muted">
              <span>${titles.length} ${store.itemLabel}</span>
              ${keyPill}${tempPill}
            </div>
          </button>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" data-action="edit-medley" data-medley-id="${escapeHtml(m.id)}" class="rounded-md border px-1.5 py-0.5 text-[10px] studio-btn" title="Editar">✎</button>
            <button type="button" data-action="delete-medley" data-medley-id="${escapeHtml(m.id)}" class="rounded-md border px-1.5 py-0.5 text-[10px] text-red-600 studio-btn" title="Eliminar">✕</button>
          </div>
        </div>
        ${titles.length ? `<div class="text-[10px] studio-muted truncate">${escapeHtml(titles.join(' → '))}</div>` : ''}
      </div>`;
  }).join('');
}

function renderActiveModeList() {
  if (state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const ui = state.modeUi[cfg.mode];
  const ul = document.getElementById(cfg.listElementId);
  const medleyPanel = document.getElementById('sidebarMedleyPanel');
  if (!ul) return;

  const showMedleyTab = ui.filter === 'medley' && (cfg.mode === 'songs' || cfg.mode === 'lyrics');
  if (medleyPanel) medleyPanel.classList.toggle('hidden', !showMedleyTab);
  ul.classList.toggle('hidden', showMedleyTab);
  if (showMedleyTab) {
    renderSidebarMedleyList();
    return;
  }

  const items = getFilteredAndSortedItems(cfg.mode);
  const activeId = state[cfg.activeIdKey];
  const foldersMap = new Map((state[cfg.foldersKey] || []).map((f) => [f.id, f]));

  if (items.length === 0) {
    ul.innerHTML = `<li class="py-10 px-4 text-center"><p class="text-xs font-semibold studio-muted">No hay elementos que coincidan con el filtro.</p></li>`;
    return;
  }

  ul.innerHTML = items.map((item) => {
    const isSelected = item.id === activeId;
    const fld = item.folderId ? foldersMap.get(item.folderId) : null;
    const colLabel = getCollectionLabel(item);
    let badgeHtml = '';
    if (cfg.mode === 'songs') badgeHtml = `<span class="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 shrink-0">${escapeHtml(getEffectiveSongKey(item))}</span>`;
    else if (cfg.mode === 'scores') badgeHtml = `<span class="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 shrink-0">${item.pageCount || 1}p</span>`;

    const metaParts = [];
    if (colLabel) metaParts.push(`<span>${escapeHtml(colLabel)}</span>`);
    if (cfg.mode === 'songs' && item.bpm) metaParts.push(`<span>${item.bpm} BPM</span>`);
    if (fld) metaParts.push(`<span class="inline-flex items-center gap-1"><span class="folder-color-dot" style="background-color:${escapeHtml(fld.color || '#047857')}"></span>${escapeHtml(fld.name)}</span>`);

    return `
      <li class="border-none">
        <div class="group flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 transition cursor-pointer ${isSelected ? 'studio-list-active' : 'studio-list-item'}" data-action="open-list-item" data-item-mode="${cfg.mode}" data-item-id="${escapeHtml(item.id)}">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <span class="truncate text-sm font-semibold">${escapeHtml(item.title)}</span>
              ${badgeHtml}
            </div>
            ${metaParts.length ? `<div class="flex items-center gap-2 text-[11px] studio-muted truncate mt-0.5">${metaParts.join('<span>•</span>')}</div>` : ''}
          </div>
          <button type="button" data-action="toggle-item-fav-inline" data-item-mode="${cfg.mode}" data-item-id="${escapeHtml(item.id)}" class="shrink-0 rounded-lg px-1.5 py-1 text-sm ${item.favorite ? 'text-amber-500' : 'studio-muted opacity-60 hover:opacity-100'}">${item.favorite ? '♥' : '♡'}</button>
        </div>
      </li>`;
  }).join('');
}

function renderHubCounters() {
  document.getElementById('hubSongsCount').textContent = `${state.songs.length} ${state.songs.length === 1 ? 'canción' : 'canciones'}`;
  document.getElementById('hubScoresCount').textContent = `${state.scores.length} ${state.scores.length === 1 ? 'partitura' : 'partituras'}`;
  document.getElementById('hubLyricsCount').textContent = `${state.lyrics.length} ${state.lyrics.length === 1 ? 'letra' : 'letras'}`;
}

async function createFolderForActiveMode(parentId = '') {
  if (state.stageLocked || state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const parentFld = parentId ? state[cfg.foldersKey].find((f) => f.id === parentId) : null;
  const titlePrompt = parentFld ? `Nueva subcarpeta en "${parentFld.name}"` : `Nueva carpeta en ${cfg.headerTitle}`;
  const name = await askInputPrompt(titlePrompt, 'Nombre de la carpeta:', '', 'Ej. Repertorio Acústico');
  if (!name) return;
  const color = FOLDER_PALETTE[state[cfg.foldersKey].length % FOLDER_PALETTE.length];
  const folder = { id: `fld-${cfg.mode}-${Date.now()}`, name, color, parentId: parentId || '' };
  state[cfg.foldersKey].push(folder);
  state.modeUi[cfg.mode].folderId = folder.id;
  saveState();
  renderSidebarHeaderAndFolders();
  renderActiveModeList();
  refreshCurrentViewerFolderDropdown();
  showToast(parentFld ? `Subcarpeta "${name}" creada` : `Carpeta "${name}" creada`, 'success');
}

function cycleFolderColorForActiveMode(folderId) {
  if (state.stageLocked || state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const folder = state[cfg.foldersKey].find((f) => f.id === folderId);
  if (!folder) return;
  const curIdx = FOLDER_PALETTE.indexOf(folder.color || '#047857');
  folder.color = FOLDER_PALETTE[(curIdx + 1) % FOLDER_PALETTE.length];
  saveState();
  renderSidebarHeaderAndFolders();
  renderActiveModeList();
}

async function renameFolderForActiveMode(folderId) {
  if (state.stageLocked || state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const folder = state[cfg.foldersKey].find((f) => f.id === folderId);
  if (!folder) return;
  const nextName = await askInputPrompt('Renombrar carpeta', 'Nuevo nombre:', folder.name);
  if (!nextName) return;
  folder.name = nextName;
  saveState();
  renderSidebarHeaderAndFolders();
  renderActiveModeList();
  refreshCurrentViewerFolderDropdown();
}

async function deleteFolderForActiveMode(folderId) {
  if (state.stageLocked || state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const folder = state[cfg.foldersKey].find((f) => f.id === folderId);
  if (!folder) return;
  const ok = await askConfirm('Eliminar carpeta', `¿Quitar la carpeta "${folder.name}" y sus subcarpetas? Los elementos quedarán sin carpeta.`);
  if (!ok) return;
  const toRemove = getFolderAndDescendantIds(state[cfg.foldersKey], folderId);
  state[cfg.foldersKey] = state[cfg.foldersKey].filter((f) => !toRemove.has(f.id));
  for (const item of state[cfg.itemsKey]) if (toRemove.has(item.folderId)) item.folderId = '';
  if (toRemove.has(state.modeUi[cfg.mode].folderId)) state.modeUi[cfg.mode].folderId = 'all';
  saveState();
  renderSidebarHeaderAndFolders();
  renderActiveModeList();
  refreshCurrentViewerFolderDropdown();
}

function populateFolderSelect(selectEl, folders, selectedId = '') {
  if (!selectEl) return;
  const opts = ['<option value="">Sin carpeta</option>'];
  const buildOpts = (parentId = '', depth = 0) => {
    for (const f of folders.filter((x) => (x.parentId || '') === parentId)) {
      const prefix = depth > 0 ? '&nbsp;&nbsp;'.repeat(depth) + '↳ ' : '📁 ';
      opts.push(`<option value="${escapeHtml(f.id)}" ${f.id === selectedId ? 'selected' : ''}>${prefix}${escapeHtml(f.name)}</option>`);
      buildOpts(f.id, depth + 1);
    }
  };
  buildOpts('', 0);
  selectEl.innerHTML = opts.join('');
}

function refreshCurrentViewerFolderDropdown() {
  if (state.activeMode === 'songs') populateFolderSelect(document.getElementById('songFolderQuickSelect'), state.folders, getActiveSong()?.folderId || '');
  else if (state.activeMode === 'scores') populateFolderSelect(document.getElementById('scoreFolderQuickSelect'), state.scoreFolders, getActiveScore()?.folderId || '');
  else if (state.activeMode === 'lyrics') populateFolderSelect(document.getElementById('lyricFolderQuickSelect'), state.lyricFolders, getActiveLyric()?.folderId || '');
}

// ============================================================================
// VISOR 1: ACORDES
// ============================================================================
function getActiveSong() {
  let song = state.songs.find((s) => s.id === state.activeSongId);
  if (!song && state.songs.length > 0) {
    song = state.songs[0];
    state.activeSongId = song.id;
  }
  return song || null;
}

function getEffectiveSongKey(song) {
  if (!song) return 'C';
  const baseKey = song.key && parseChord(song.key) ? song.key : detectKey(song.content || '');
  return transposeChord(baseKey, song.transpose || 0, state.notation, false, state.accidentalPref);
}

function buildSongSheetHtml(song) {
  const semitones = song.transpose || 0;
  const parsedLines = parseSongLines(song.content, semitones, state.notation, state.simplifyChords, state.accidentalPref);
  const htmlLines = [];
  for (const row of parsedLines) {
    if (row.type === 'empty') htmlLines.push('<div class="h-4"></div>');
    else if (row.type === 'section') htmlLines.push(`<div class="song-section-tag mt-4 mb-1 inline-block rounded-md px-2 py-0.5 text-xs font-bold uppercase tracking-wider">${escapeHtml(row.text)}</div>`);
    else if (row.type === 'chords') {
      if (state.lyricsOnly) continue;
      const lineSpans = row.tokens.map((tok) => (!tok.isChord ? escapeHtml(tok.display) : `<button type="button" data-action="open-chord-popover" data-chord="${escapeHtml(tok.display)}" class="chord-token">${escapeHtml(tok.display)}</button>`)).join('');
      htmlLines.push(`<div class="chord-line whitespace-pre">${lineSpans}</div>`);
    } else if (row.type === 'lyrics') {
      htmlLines.push(`<div class="lyric-line whitespace-pre-wrap">${escapeHtml(row.text)}</div>`);
    }
  }
  return htmlLines.join('');
}

function renderSongViewer() {
  const song = getActiveSong();
  const titleEl = document.getElementById('songViewerTitle');
  const metaEl = document.getElementById('songViewerMeta');
  const keyBadge = document.getElementById('songKeyBadge');
  const favBtn = document.getElementById('songFavBtn');
  const transLabel = document.getElementById('songTransposeLabel');
  const sheetBody = document.getElementById('songSheetBody');
  const uniqueBar = document.getElementById('uniqueChordsBar');
  const diatonicWrap = document.getElementById('diatonicChordChips');

  document.getElementById('fontSizeRange').value = state.fontSize;
  document.getElementById('fontSizeValue').textContent = `${state.fontSize} px`;
  document.getElementById('lineHeightRange').value = state.lineHeight;
  document.getElementById('lineHeightValue').textContent = Number(state.lineHeight).toFixed(2);
  document.getElementById('scrollSpeedRange').value = state.scrollSpeed;
  document.getElementById('scrollSpeedValue').textContent = `${state.scrollSpeed}x`;
  document.getElementById('metronomeBpmRange').value = state.metronomeBpm;
  document.getElementById('metronomeBpmValue').textContent = String(state.metronomeBpm);
  document.getElementById('metronomeBpmBadge').textContent = `${state.metronomeBpm} BPM`;

  document.getElementById('simplifyChordsBtn').classList.toggle('is-active-tab', state.simplifyChords);
  document.getElementById('lyricsOnlyBtn').classList.toggle('is-active-tab', state.lyricsOnly);
  document.getElementById('chordWeightBtn').textContent = `Peso: ${state.chordWeight === 'normal' ? 'Normal' : 'Negrita'}`;
  document.getElementById('notationToggleLabel').textContent = state.notation === 'latin' ? 'Do Re Mi' : 'C D E';

  const accLabels = { auto: 'Auto #/b', sharp: 'Forzar #', flat: 'Forzar b' };
  document.getElementById('accidentalToggleLabel').textContent = accLabels[state.accidentalPref] || 'Auto #/b';

  renderActiveMedleyBanner();
  renderCustomQuickChords();

  if (!song) {
    titleEl.textContent = 'Sin canciones en Acordes';
    metaEl.textContent = 'Crea o importa una canción para comenzar.';
    keyBadge.textContent = '—';
    favBtn.textContent = '♡';
    uniqueBar.innerHTML = '';
    sheetBody.innerHTML = `<p class="studio-muted text-sm py-8 text-center">No hay ninguna canción seleccionada.</p>`;
    return;
  }

  const semitones = song.transpose || 0;
  const effectiveKey = getEffectiveSongKey(song);
  titleEl.textContent = song.title;
  titleEl.classList.toggle('is-long-title', (song.title || '').length > 28);
  const colLabel = getCollectionLabel(song);
  const colBadge = document.getElementById('songCollectionBadge');
  if (colBadge) {
    colBadge.textContent = colLabel;
    colBadge.classList.toggle('hidden', !colLabel);
  }
  metaEl.textContent = song.bpm ? `${song.bpm} BPM` : 'Tempo libre';
  keyBadge.textContent = `Tono: ${effectiveKey}`;
  favBtn.textContent = song.favorite ? '♥' : '♡';
  favBtn.classList.toggle('text-amber-500', Boolean(song.favorite));
  transLabel.textContent = `${semitones > 0 ? '+' : ''}${semitones} st`;

  populateFolderSelect(document.getElementById('songFolderQuickSelect'), state.folders, song.folderId || '');
  document.getElementById('printSongTitle').textContent = `${song.title} (${effectiveKey})`;
  document.getElementById('printSongMeta').textContent = song.artist || '';

  const uniqueChords = state.lyricsOnly ? [] : extractUniqueChords(song.content, semitones, state.notation, state.simplifyChords, state.accidentalPref);
  uniqueBar.innerHTML = uniqueChords.length > 0
    ? `<span class="text-[11px] font-semibold studio-muted shrink-0 mr-1">Acordes:</span>` +
      uniqueChords.map((ch) => `<button type="button" data-action="open-chord-popover" data-chord="${escapeHtml(ch)}" class="chord-chip shrink-0 rounded-lg border px-2.5 py-0.5 text-xs font-bold transition">${escapeHtml(ch)}</button>`).join('')
    : '';

  const baseKeyAmer = transposeChord(song.key && parseChord(song.key) ? song.key : detectKey(song.content || ''), semitones, 'american', false, state.accidentalPref);
  diatonicWrap.innerHTML = getDiatonicChords(baseKeyAmer, state.notation).map((d) =>
    `<button type="button" data-action="open-chord-popover" data-chord="${escapeHtml(d.chord)}" class="rounded-lg border px-2.5 py-1 text-xs font-semibold studio-btn"><span class="opacity-60 mr-1">${escapeHtml(d.roman)}</span>${escapeHtml(d.chord)}</button>`
  ).join('');

  sheetBody.style.fontSize = `${state.fontSize}px`;
  sheetBody.style.lineHeight = String(state.lineHeight);
  sheetBody.innerHTML = buildSongSheetHtml(song);

  // Sincronizar si el overlay fullscreen está abierto
  const fsOverlay = document.getElementById('fullscreenOverlay');
  const noteCard = document.getElementById('songPrivateNoteCard');
  const noteInput = document.getElementById('songPrivateNoteInput');
  if (noteCard && noteInput) {
    noteCard.classList.remove('hidden');
    noteInput.value = (state.privateNotes && state.privateNotes[song.id]) || '';
  }

  if (fsOverlay && !fsOverlay.classList.contains('hidden')) {
    document.getElementById('fsSongTitle').textContent = song.title;
    document.getElementById('fsKeyBadge').textContent = effectiveKey;
    const fsBody = document.getElementById('fullscreenSheetBody');
    fsBody.style.fontSize = `${state.fontSize}px`;
    fsBody.style.lineHeight = String(state.lineHeight);
    fsBody.innerHTML = sheetBody.innerHTML;
  }

  requestAnimationFrame(fitSongSheetToViewport);
}

function fitSongSheetToViewport() {
  const targets = [document.getElementById('songSheetBody')];
  const fsOverlay = document.getElementById('fullscreenOverlay');
  if (fsOverlay && !fsOverlay.classList.contains('hidden')) {
    targets.push(document.getElementById('fullscreenSheetBody'));
  }
  for (const sheet of targets) {
    if (!sheet || sheet.offsetParent === null) continue;
    sheet.style.fontSize = `${state.fontSize}px`;
    sheet.style.overflowX = 'hidden';
    const available = sheet.clientWidth;
    const needed = sheet.scrollWidth;
    if (available > 0 && needed > available) {
      const fitted = Math.max(10, Math.floor((state.fontSize * (available / needed)) * 10) / 10);
      sheet.style.fontSize = `${fitted}px`;
      if (sheet.scrollWidth > sheet.clientWidth) {
        sheet.style.overflowX = 'auto';
      }
    }
  }
}

function renderCustomQuickChords() {
  const wrap = document.getElementById('customQuickChordsList');
  if (!wrap) return;
  wrap.innerHTML = (state.customQuickChords || []).map((c) =>
    `<button type="button" data-action="open-chord-popover" data-chord="${escapeHtml(c)}" class="rounded-md border px-2 py-0.5 text-[11px] font-bold studio-btn">${escapeHtml(c)}</button>`
  ).join('');
}

function fitSongWidth() {
  const sheet = document.getElementById('songSheetBody');
  if (!sheet) return;
  let size = 22;
  sheet.style.fontSize = `${size}px`;
  while (size > 12 && sheet.scrollWidth > sheet.clientWidth + 4) {
    size--;
    sheet.style.fontSize = `${size}px`;
  }
  state.fontSize = size;
  document.getElementById('fontSizeRange').value = size;
  document.getElementById('fontSizeValue').textContent = `${size} px`;
  saveState();
  showToast(`Fuente ajustada a ${size} px`);
}

function openFullscreenStageOverlay() {
  const song = getActiveSong();
  if (!song) return;
  openModalById('fullscreenOverlay');
  renderSongViewer();
}

function openChordPopover(chordLabel) {
  runtime.popoverChord = chordLabel;
  runtime.popoverInversion = 0;
  updateChordPopoverContent(true);
  const pop = document.getElementById('chordPopover');
  pop.classList.remove('hidden');
  pop.classList.add('flex');
}

function updateChordPopoverContent(shouldPlayAudio = true) {
  const chord = runtime.popoverChord;
  const inv = runtime.popoverInversion;
  document.getElementById('chordPopoverTitle').textContent = chord;
  document.getElementById('chordPopoverNotes').textContent = `Notas activas: ${getChordNoteNames(chord, inv, state.notation).join(' · ')}`;
  document.getElementById('chordPianoSvgContainer').innerHTML = renderPianoSVG(chord, inv, state.notation);
  document.querySelectorAll('.chord-inv-btn').forEach((btn) => btn.classList.toggle('is-active-tab', Number(btn.dataset.inv) === inv));
  if (shouldPlayAudio) playChordAudio(chord, inv);
}

// Auto-scroll con pausa automática al tocar y botón Reanudar
function toggleAutoScroll() {
  if (runtime.autoScrollTimer) stopAutoScroll();
  else startAutoScroll();
}

function startAutoScroll() {
  stopAutoScroll();
  runtime.autoScrollPausedManually = false;
  document.getElementById('resumeScrollBtn')?.classList.add('hidden');
  document.getElementById('resumeScrollBtn')?.classList.remove('flex');

  const fsOpen = !document.getElementById('fullscreenOverlay')?.classList.contains('hidden');
  const viewport = fsOpen ? document.getElementById('fullscreenSheetViewport') : document.getElementById('mainWorkspace');

  runtime.autoScrollTimer = setInterval(() => {
    const px = 0.65 * state.scrollSpeed;
    if (viewport && viewport.scrollHeight > viewport.clientHeight) viewport.scrollTop += px;
    else window.scrollBy(0, px);
  }, 45);

  document.getElementById('autoScrollToggleBtn')?.classList.add('is-active-pill');
  setLucideIcon('autoScrollIcon', 'pause');
}

function stopAutoScroll(showResume = false) {
  if (runtime.autoScrollTimer) {
    clearInterval(runtime.autoScrollTimer);
    runtime.autoScrollTimer = null;
  }
  document.getElementById('autoScrollToggleBtn')?.classList.remove('is-active-pill');
  setLucideIcon('autoScrollIcon', 'play');
  if (showResume) {
    const btn = document.getElementById('resumeScrollBtn');
    btn?.classList.remove('hidden');
    btn?.classList.add('flex');
  }
}

// Metrónomo + Tap Tempo
function toggleMetronome() {
  if (runtime.metronomeTimer) stopMetronome();
  else startMetronome();
}

function startMetronome() {
  stopMetronome();
  runtime.metronomeBeat = 0;
  const intervalMs = Math.round(60000 / Math.max(40, Math.min(240, state.metronomeBpm)));
  const tick = () => {
    playMetronomeClick(runtime.metronomeBeat % 4 === 0);
    runtime.metronomeBeat++;
  };
  tick();
  runtime.metronomeTimer = setInterval(tick, intervalMs);
  document.getElementById('metronomeToggleBtn')?.classList.add('is-active-pill');
  setLucideIcon('metronomeIcon', 'pause');
}

function stopMetronome() {
  if (runtime.metronomeTimer) {
    clearInterval(runtime.metronomeTimer);
    runtime.metronomeTimer = null;
  }
  document.getElementById('metronomeToggleBtn')?.classList.remove('is-active-pill');
  setLucideIcon('metronomeIcon', 'activity');
}

function handleTapTempo() {
  const now = performance.now();
  runtime.tapTimes = runtime.tapTimes.filter((t) => now - t < 2500);
  runtime.tapTimes.push(now);
  if (runtime.tapTimes.length >= 2) {
    const diffs = [];
    for (let i = 1; i < runtime.tapTimes.length; i++) diffs.push(runtime.tapTimes[i] - runtime.tapTimes[i - 1]);
    const avgMs = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const bpm = Math.max(45, Math.min(220, Math.round(60000 / avgMs)));
    state.metronomeBpm = bpm;
    document.getElementById('metronomeBpmRange').value = bpm;
    document.getElementById('metronomeBpmValue').textContent = String(bpm);
    document.getElementById('metronomeBpmBadge').textContent = `${bpm} BPM`;
    if (runtime.metronomeTimer) startMetronome();
    saveState();
  }
}

// ============================================================================
// MEDLEYS (ESTILO PIANO ACORDES + TONO COMÚN + REORDENAR + EXPORTAR/IMPORTAR)
// ============================================================================
function openMedleyModal(editMedleyId = null) {
  runtime.medleyContext = state.activeMode === 'lyrics' ? 'lyrics' : 'songs';
  const store = getMedleyStore(runtime.medleyContext === 'lyrics');
  const editObj = editMedleyId ? store.list.find((m) => m.id === editMedleyId) : null;
  document.getElementById('medleyEditId').value = editObj ? editObj.id : '';
  document.getElementById('medleyNameInput').value = editObj ? editObj.name : '';
  document.getElementById('medleyDurationSelect').value = editObj?.durationType || 'permanent';
  document.getElementById('medleyCommonKeySelect').value = editObj?.commonKey || '';

  const heading = document.getElementById('medleyModalHeading');
  if (heading) heading.textContent = store.isLyrics ? 'Crear y Gestionar Medleys de Letras' : 'Crear y Gestionar Medleys';
  const keyWrap = document.getElementById('medleyCommonKeySelect')?.parentElement;
  if (keyWrap) keyWrap.classList.toggle('hidden', store.isLyrics);

  runtime.medleyDraftSongIds = editObj ? [...(editObj.songIds || [])] : [];
  openModalById('medleyModal');
  renderMedleyModalContent();
}

function renderMedleyModalContent() {
  const store = getMedleyStore(runtime.medleyContext === 'lyrics');
  const availWrap = document.getElementById('medleyAvailableList');
  const selWrap = document.getElementById('medleySelectedList');
  const countEl = document.getElementById('medleySelectedCount');
  const savedList = document.getElementById('medleySavedList');

  if (availWrap) {
    availWrap.innerHTML = store.items.length === 0
      ? `<p class="studio-muted p-2">Agrega ${store.itemLabel} primero.</p>`
      : store.items.map((s) => {
        const added = runtime.medleyDraftSongIds.includes(s.id);
        return `
          <button type="button" data-action="medley-toggle-song" data-song-id="${escapeHtml(s.id)}" class="w-full flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs ${added ? 'is-active-item font-bold' : 'studio-btn'}">
            <span class="truncate">${escapeHtml(s.title)}</span>
            <span class="text-[10px] font-bold shrink-0">${added ? '✓ En orden' : '+ Añadir'}</span>
          </button>`;
      }).join('');
  }

  if (selWrap) {
    if (countEl) countEl.textContent = `${runtime.medleyDraftSongIds.length} seleccionadas`;
    selWrap.innerHTML = runtime.medleyDraftSongIds.length === 0
      ? `<p class="studio-muted p-2">Toca ${store.itemLabel} de la izquierda para ordenar tu Medley.</p>`
      : runtime.medleyDraftSongIds.map((id, idx) => {
        const item = store.items.find((s) => s.id === id);
        if (!item) return '';
        return `
          <div class="flex items-center justify-between gap-1.5 rounded-lg border px-2 py-1 studio-sheet">
            <span class="text-[11px] font-semibold truncate">${idx + 1}. ${escapeHtml(item.title)}</span>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" data-action="medley-move-song" data-idx="${idx}" data-dir="-1" class="rounded border px-1.5 py-0.5 text-[10px] studio-btn">↑</button>
              <button type="button" data-action="medley-move-song" data-idx="${idx}" data-dir="1" class="rounded border px-1.5 py-0.5 text-[10px] studio-btn">↓</button>
              <button type="button" data-action="medley-remove-song" data-idx="${idx}" class="rounded border px-1.5 py-0.5 text-[10px] text-red-600 studio-btn">✕</button>
            </div>
          </div>`;
      }).join('');
  }

  if (savedList) {
    savedList.innerHTML = store.list.length === 0
      ? `<p class="text-xs studio-muted">Aún no hay Medleys de ${store.itemLabel}.</p>`
      : store.list.map((m) => `
        <div class="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs studio-subpanel">
          <div class="min-w-0">
            <div class="font-bold truncate">${escapeHtml(m.name)}</div>
            <div class="text-[10px] studio-muted">${(m.songIds || []).length} ${store.itemLabel}${!store.isLyrics && m.commonKey ? ` • Tono ${escapeHtml(m.commonKey)}` : ''}</div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" data-action="${store.isLyrics ? 'activate-lyric-medley' : 'activate-medley'}" data-medley-id="${escapeHtml(m.id)}" class="rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white">Abrir</button>
            <button type="button" data-action="edit-medley" data-medley-id="${escapeHtml(m.id)}" class="rounded-lg border px-2 py-1 text-[11px] studio-btn">Editar</button>
            <button type="button" data-action="delete-medley" data-medley-id="${escapeHtml(m.id)}" class="rounded-lg border px-2 py-1 text-[11px] text-red-600 studio-btn">✕</button>
          </div>
        </div>`).join('');
  }
}

function activateLyricMedley(medleyId) {
  const medley = (state.lyricMedleys || []).find((m) => m.id === medleyId);
  if (!medley || !(medley.songIds || []).length) return;
  state.activeLyricMedleyId = medley.id;
  state.activeLyricId = medley.songIds[0];
  saveState();
  closeAllTransientUi();
  switchMode('lyrics');
  renderLyricViewer();
  showToast(`Medley de Letras "${medley.name}" activado.`, 'success');
}

function stepLyricMedley(delta) {
  const medley = (state.lyricMedleys || []).find((m) => m.id === state.activeLyricMedleyId);
  if (!medley || !(medley.songIds || []).length) return;
  const idx = medley.songIds.indexOf(state.activeLyricId);
  const nextIdx = (idx + delta + medley.songIds.length) % medley.songIds.length;
  state.activeLyricId = medley.songIds[nextIdx];
  saveState();
  renderLyricViewer();
  if (runtime.lyricProjectionActive) openLyricProjection(0);
}

function applyMedleyCommonKeyToSong(songId) {
  if (!state.activeMedley?.commonKey) return;
  const song = state.songs.find((s) => s.id === songId);
  if (!song) return;
  if (!runtime.medleySavedTransposes) runtime.medleySavedTransposes = {};
  if (runtime.medleySavedTransposes[song.id] === undefined) {
    runtime.medleySavedTransposes[song.id] = song.transpose || 0;
  }
  const baseKey = song.key && parseChord(song.key) ? song.key : detectKey(song.content || '');
  song.transpose = computeSemitonesBetweenKeys(baseKey, state.activeMedley.commonKey);
}

function restoreMedleyTransposes() {
  if (runtime.medleySavedTransposes) {
    for (const [sid, prevT] of Object.entries(runtime.medleySavedTransposes)) {
      const s = state.songs.find((x) => x.id === sid);
      if (s) s.transpose = prevT;
    }
    runtime.medleySavedTransposes = null;
  }
}

function renderActiveMedleyBanner() {
  const bar = document.getElementById('activeMedleyBar');
  if (!bar) return;
  if (!state.activeMedley || !state.activeMedley.songIds.length) {
    bar.classList.add('hidden');
    bar.classList.remove('flex');
    return;
  }
  bar.classList.remove('hidden');
  bar.classList.add('flex');
  document.getElementById('activeMedleyTitle').textContent = state.activeMedley.name;
  document.getElementById('activeMedleyStep').textContent = `${state.activeMedley.index + 1} / ${state.activeMedley.songIds.length}`;
  const keyBadge = document.getElementById('activeMedleyKeyBadge');
  if (keyBadge) {
    const ck = state.activeMedley.commonKey || '';
    keyBadge.textContent = ck ? `Tono común: ${ck}` : '';
    keyBadge.classList.toggle('hidden', !ck);
  }
}

function stepActiveMedley(delta) {
  if (!state.activeMedley) return;
  const total = state.activeMedley.songIds.length;
  state.activeMedley.index = (state.activeMedley.index + delta + total) % total;
  const nextSongId = state.activeMedley.songIds[state.activeMedley.index];
  if (nextSongId) {
    state.activeSongId = nextSongId;
    applyMedleyCommonKeyToSong(nextSongId);
    registerRecentOpen('songs', nextSongId);
    renderActiveModeList();
    renderSongViewer();
    saveState();
  }
}

// ============================================================================
// VISOR 2: PARTITURAS WEBP + ZOOM/ROTAR/ANOTACIONES AVANZADAS + OMR
// ============================================================================
function getActiveScore() {
  let score = state.scores.find((s) => s.id === state.activeScoreId);
  if (!score && state.scores.length > 0) {
    score = state.scores[0];
    state.activeScoreId = score.id;
  }
  return score || null;
}

function revokeCurrentScoreUrls() {
  for (const u of runtime.currentScoreObjectUrls) URL.revokeObjectURL(u);
  runtime.currentScoreObjectUrls = [];
}

async function renderScoreViewer() {
  const score = getActiveScore();
  const titleEl = document.getElementById('scoreViewerTitle');
  const metaEl = document.getElementById('scoreViewerMeta');
  const pagesBadge = document.getElementById('scorePagesBadge');
  const favBtn = document.getElementById('scoreFavBtn');
  const emptyState = document.getElementById('scoreEmptyState');
  const canvasStage = document.getElementById('scoreCanvasStage');

  document.getElementById('scoreZoomLabel').textContent = `${state.scoreZoom}%`;

  const keyBadge = document.getElementById('scoreKeyBadge');
  const tsBadge = document.getElementById('scoreTimeSigBadge');
  const srcBadge = document.getElementById('scoreSourceBadge');
  const headerActions = document.getElementById('scoreHeaderActions');
  const scoreToolbar = document.getElementById('scoreToolbar');
  const chordPalette = document.getElementById('scoreChordPalette');
  const fsBtn = document.getElementById('scoreFullscreenBtn');
  const extractBtn = document.getElementById('scoreExtractChordsBtn');
  const setActionDisabled = (el, disabled) => {
    if (!el) return;
    el.disabled = disabled;
    el.classList.toggle('opacity-40', disabled);
    el.classList.toggle('cursor-not-allowed', disabled);
  };

  if (!score) {
    state.scoreAnnotateMode = false;
    titleEl.textContent = 'Partituras PDF / WebP';
    titleEl.classList.remove('is-long-title');
    keyBadge?.classList.add('hidden');
    tsBadge?.classList.add('hidden');
    srcBadge?.classList.add('hidden');
    metaEl.textContent = 'Sube un PDF o foto para comprimirlo a WebP en IndexedDB';
    pagesBadge.textContent = '0 págs';
    favBtn.textContent = '♡';
    document.getElementById('scorePageIndicator').textContent = 'Pág 0 / 0';
    document.getElementById('scoreTransposeLabel').textContent = '0 st';
    headerActions?.classList.add('hidden');
    headerActions?.querySelectorAll('button, select').forEach((ctrl) => setActionDisabled(ctrl, true));
    scoreToolbar?.classList.add('hidden');
    scoreToolbar?.querySelectorAll('button, select').forEach((ctrl) => setActionDisabled(ctrl, true));
    chordPalette?.classList.add('hidden');
    chordPalette?.classList.remove('flex');
    setActionDisabled(fsBtn, true);
    setActionDisabled(extractBtn, true);
    revokeCurrentScoreUrls();
    const imgEl = document.getElementById('scorePageImage');
    if (imgEl) imgEl.removeAttribute('src');
    emptyState.classList.remove('hidden');
    canvasStage.classList.add('hidden');
    return;
  }

  headerActions?.classList.remove('hidden');
  headerActions?.querySelectorAll('button, select').forEach((ctrl) => setActionDisabled(ctrl, false));
  scoreToolbar?.classList.remove('hidden');
  scoreToolbar?.querySelectorAll('button, select').forEach((ctrl) => setActionDisabled(ctrl, false));
  setActionDisabled(fsBtn, false);
  setActionDisabled(extractBtn, false);
  emptyState.classList.add('hidden');
  canvasStage.classList.remove('hidden');

  const totalPages = Math.max(1, score.pageCount || 1);
  if (state.activeScorePage >= totalPages) state.activeScorePage = 0;
  if (state.activeScorePage < 0) state.activeScorePage = 0;

  titleEl.textContent = score.title;
  titleEl.classList.toggle('is-long-title', (score.title || '').length > 26);
  if (keyBadge) {
    if (score.key) {
      keyBadge.textContent = `Tono: ${score.key}`;
      keyBadge.classList.remove('hidden');
    } else {
      keyBadge.classList.add('hidden');
    }
  }
  if (tsBadge) {
    if (score.timeSignature) {
      tsBadge.textContent = score.timeSignature;
      tsBadge.classList.remove('hidden');
    } else {
      tsBadge.classList.add('hidden');
    }
  }
  if (srcBadge) {
    if (score.sourceType && score.sourceType !== 'none') {
      const lbl = score.sourceType === 'himnario' ? 'Himnario' : 'Cánticos';
      srcBadge.textContent = score.sourceNumber ? `${lbl} N° ${score.sourceNumber}` : lbl;
      srcBadge.classList.remove('hidden');
    } else {
      srcBadge.classList.add('hidden');
    }
  }
  renderScoreQuickChordsRow(score);
  metaEl.textContent = `${score.artist || 'Partitura en Atril'} • Tono ref: ${score.key || 'C'} • Paquete WebP offline`;
  pagesBadge.textContent = `${totalPages} ${totalPages === 1 ? 'pág' : 'págs'}`;
  favBtn.textContent = score.favorite ? '♥' : '♡';
  favBtn.classList.toggle('text-amber-500', Boolean(score.favorite));
  document.getElementById('scorePageIndicator').textContent = `Pág ${state.activeScorePage + 1} / ${totalPages}`;
  const st = score.transpose || 0;
  document.getElementById('scoreTransposeLabel').textContent = `${st > 0 ? '+' : ''}${st} st`;

  populateFolderSelect(document.getElementById('scoreFolderQuickSelect'), state.scoreFolders, score.folderId || '');

  const safeZoom = Math.max(50, Math.min(200, state.scoreZoom || 100));
  const imgEl = document.getElementById('scorePageImage');
  const isZoomed = safeZoom > 100;
  canvasStage.classList.toggle('is-zoomed', isZoomed);
  canvasStage.style.width = '';
  canvasStage.style.maxWidth = '';
  if (!isZoomed) {
    imgEl.style.height = safeZoom === 100 ? '' : `calc((100dvh - 240px) * ${safeZoom / 100})`;
    imgEl.style.width = 'auto';
  } else {
    imgEl.style.height = `calc((100dvh - 240px) * ${safeZoom / 100})`;
    imgEl.style.width = 'auto';
  }
  imgEl.style.transform = `rotate(${state.scoreRotation}deg)`;

  revokeCurrentScoreUrls();
  const pkg = await loadScorePackageFromIdb(score.id);
  if (pkg && Array.isArray(pkg.pages) && pkg.pages[state.activeScorePage]?.blob) {
    const url = URL.createObjectURL(pkg.pages[state.activeScorePage].blob);
    runtime.currentScoreObjectUrls.push(url);
    imgEl.src = url;
  } else {
    imgEl.src = generateStaffSheetDataUrl(score);
  }

  renderScoreOverlayAnnotations(score);
  if (runtime.scoreFullscreenActive) syncScoreFullscreenView();
}

function generateStaffSheetDataUrl(score) {
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 1200;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fffdf9';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#1c1917';
  ctx.font = 'bold 28px Georgia, serif';
  ctx.fillText(score.title || 'Guion Armónico', 60, 70);
  ctx.font = '16px system-ui, sans-serif';
  ctx.fillStyle = '#57534e';
  ctx.fillText(`Tonalidad: ${score.key || 'C'} • Haz clic para añadir acordes transponibles`, 60, 102);

  ctx.strokeStyle = '#d6d3d1';
  ctx.lineWidth = 1.2;
  for (let sys = 0; sys < 7; sys++) {
    const baseY = 170 + sys * 140;
    for (let l = 0; l < 5; l++) {
      ctx.beginPath(); ctx.moveTo(60, baseY + l * 12); ctx.lineTo(840, baseY + l * 12); ctx.stroke();
    }
    for (let bar = 0; bar <= 4; bar++) {
      ctx.beginPath(); ctx.moveTo(60 + bar * 195, baseY); ctx.lineTo(60 + bar * 195, baseY + 48); ctx.stroke();
    }
  }
  if (score.harmonicSummary) {
    ctx.fillStyle = '#292524';
    ctx.font = '15px monospace';
    String(score.harmonicSummary).split('\n').slice(0, 14).forEach((ln, idx) => ctx.fillText(ln, 70, 155 + idx * 70));
  }
  return canvas.toDataURL('image/webp', 0.85);
}

function renderScoreQuickChordsRow(score, { syncInputToTonic = false } = {}) {
  const row = document.getElementById('scoreQuickChordsRow');
  const keySel = document.getElementById('pdfKeyQuickSelect');
  const inp = document.getElementById('pdfChordInput');
  if (!row) return;
  const baseKey = (score?.key || 'C').trim() || 'C';
  if (keySel) {
    if (![...keySel.options].some((o) => o.value === baseKey)) {
      const opt = document.createElement('option');
      opt.value = baseKey;
      opt.textContent = baseKey;
      keySel.appendChild(opt);
    }
    keySel.value = baseKey;
  }
  const diat = getDiatonicChords(baseKey, state.notation);
  if (inp && (syncInputToTonic || !inp.value.trim() || runtime.lastScoreQuickKey !== `${score?.id || ''}:${baseKey}`)) {
    if (diat[0]?.chord) inp.value = diat[0].chord;
    runtime.lastScoreQuickKey = `${score?.id || ''}:${baseKey}`;
  }
  const activeChord = inp?.value.trim() || diat[0]?.chord || baseKey;
  row.innerHTML = diat.map((d) => `
    <button type="button" data-action="pick-pdf-quick-chord" data-chord="${escapeHtml(d.chord)}" class="rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold ${activeChord === d.chord ? 'is-active-tab' : 'studio-btn'}" title="Grado ${escapeHtml(d.degree || '')} de ${escapeHtml(baseKey)}">${escapeHtml(d.chord)}</button>`).join('');
}

function renderScoreOverlayAnnotations(score) {
  const overlay = document.getElementById('scoreOverlayLayer');
  const annotateBtn = document.getElementById('toggleScoreAnnotateBtn');
  const annotateLbl = document.getElementById('scoreAnnotateLabel');
  const palette = document.getElementById('scoreChordPalette');
  if (!overlay) return;

  annotateBtn?.classList.toggle('is-active-pill', state.scoreAnnotateMode);
  if (annotateLbl) annotateLbl.textContent = state.scoreAnnotateMode ? 'Colocando acordes' : 'Añadir acordes';
  if (palette) {
    palette.classList.toggle('hidden', !state.scoreAnnotateMode || state.stageLocked);
    palette.classList.toggle('flex', state.scoreAnnotateMode && !state.stageLocked);
  }
  overlay.style.cursor = state.scoreAnnotateMode ? 'crosshair' : 'default';

  const pageKey = String(state.activeScorePage);
  const anns = (score.annotations && score.annotations[pageKey]) || [];
  const semitones = score.transpose || 0;
  const sizeMap = { sm: 'text-[10px] px-1.5 py-0', md: 'text-xs px-2 py-0.5', lg: 'text-sm px-2.5 py-0.5' };

  overlay.innerHTML = anns.map((ann) => {
    const parsed = parseChord(ann.text);
    const display = parsed ? transposeChord(ann.text, semitones, state.notation, state.simplifyChords, state.accidentalPref) : ann.text;
    const sz = sizeMap[ann.size || 'md'] || sizeMap.md;
    const color = ann.color || '#047857';
    const opaqueStyle = ann.opaque === false
      ? `background:rgba(255,255,255,0.68);color:${escapeHtml(color)};border:1px solid ${escapeHtml(color)};`
      : `background:#ffffff;color:${escapeHtml(color)};border:1.5px solid ${escapeHtml(color)};`;
    return `
      <div data-ann-id="${escapeHtml(ann.id)}" style="left:${ann.xPct}%; top:${ann.yPct}%; ${opaqueStyle}" class="score-annotation-badge ${state.scoreAnnotateMode && !state.stageLocked ? 'is-draggable' : ''} absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1 rounded-md font-mono font-extrabold shadow-md ${sz}">
        <button type="button" data-action="play-score-annotation" data-chord="${escapeHtml(display)}">${escapeHtml(display)}</button>
        <button type="button" data-action="edit-score-annotation" data-ann-id="${escapeHtml(ann.id)}" data-stage-hide="true" class="text-[10px] opacity-70 hover:opacity-100" title="Editar">✎</button>
        <button type="button" data-action="remove-score-annotation" data-ann-id="${escapeHtml(ann.id)}" data-stage-hide="true" class="text-[10px] opacity-70 hover:opacity-100" title="Quitar">✕</button>
      </div>`;
  }).join('');

  if (state.scoreAnnotateMode && !state.stageLocked) {
    overlay.querySelectorAll('.score-annotation-badge[data-ann-id]').forEach((badge) => {
      badge.addEventListener('pointerdown', (ev) => {
        if (ev.target.closest('[data-action="edit-score-annotation"], [data-action="remove-score-annotation"]')) return;
        ev.stopPropagation();
        const annId = badge.dataset.annId;
        const rect = overlay.getBoundingClientRect();
        let moved = false;
        const onMove = (me) => {
          moved = true;
          const xPct = Math.max(3, Math.min(97, ((me.clientX - rect.left) / rect.width) * 100));
          const yPct = Math.max(3, Math.min(97, ((me.clientY - rect.top) / rect.height) * 100));
          badge.style.left = `${xPct.toFixed(2)}%`;
          badge.style.top = `${yPct.toFixed(2)}%`;
          const targetAnn = anns.find((a) => a.id === annId);
          if (targetAnn) {
            targetAnn.xPct = Number(xPct.toFixed(2));
            targetAnn.yPct = Number(yPct.toFixed(2));
          }
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (moved) {
            score.updatedAt = Date.now();
            saveState();
            if (runtime.scoreFullscreenActive) syncScoreFullscreenView();
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    });
  }

  if (runtime.scoreFullscreenActive) syncScoreFullscreenView();
}

async function handleScoreOverlayClick(event) {
  if (!state.scoreAnnotateMode || state.stageLocked) return;
  if (event.target.closest('.score-annotation-badge') || event.target.closest('[data-action]')) return;
  const score = getActiveScore();
  if (!score) return;

  const overlay = document.getElementById('scoreOverlayLayer');
  const rect = overlay.getBoundingClientRect();
  const xPct = Math.max(3, Math.min(97, ((event.clientX - rect.left) / rect.width) * 100));
  const yPct = Math.max(3, Math.min(97, ((event.clientY - rect.top) / rect.height) * 100));

  const chordText = (document.getElementById('pdfChordInput')?.value || '').trim();
  if (!chordText) {
    showToast('Escribe o selecciona un acorde en la barra superior.', 'warning');
    document.getElementById('pdfChordInput')?.focus();
    return;
  }

  if (!score.annotations) score.annotations = {};
  if (!Array.isArray(score.undoStack)) score.undoStack = [];
  score.undoStack.push(JSON.stringify(score.annotations));
  if (score.undoStack.length > 25) score.undoStack.shift();

  const pageKey = String(state.activeScorePage);
  if (!Array.isArray(score.annotations[pageKey])) score.annotations[pageKey] = [];
  score.annotations[pageKey].push({
    id: `ann-${Date.now()}`,
    xPct: Number(xPct.toFixed(2)),
    yPct: Number(yPct.toFixed(2)),
    text: chordText,
    size: document.getElementById('pdfChordSize')?.value || 'md',
    color: document.getElementById('pdfChordColor')?.value || '#047857',
    opaque: document.getElementById('pdfChordOpaque')?.checked !== false
  });
  score.updatedAt = Date.now();
  saveState();
  renderScoreOverlayAnnotations(score);
}

function openScoreMetaModal() {
  const score = getActiveScore();
  if (!score) { showToast('Abre una partitura primero.', 'warning'); return; }
  document.getElementById('scoreMetaTitleInput').value = score.title || '';
  document.getElementById('scoreMetaKeyInput').value = score.key || '';
  document.getElementById('scoreMetaTimeSigInput').value = score.timeSignature || '';
  document.getElementById('scoreMetaSourceType').value = score.sourceType || 'none';
  document.getElementById('scoreMetaSourceNumber').value = score.sourceNumber || '';
  const folderSel = document.getElementById('scoreMetaFolderSelect');
  if (folderSel) {
    const folders = state.scoreFolders || [];
    folderSel.innerHTML = '<option value="">Sin carpeta</option>' + folders.map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name)}</option>`).join('');
    folderSel.value = score.folderId || '';
  }
  openModalById('scoreMetaModal');
}

function saveScoreMetaForm() {
  const score = getActiveScore();
  if (!score) return;
  const title = document.getElementById('scoreMetaTitleInput').value.trim();
  if (!title) { showToast('El título no puede estar vacío.', 'warning'); return; }
  score.title = title;
  score.key = document.getElementById('scoreMetaKeyInput').value.trim();
  score.timeSignature = document.getElementById('scoreMetaTimeSigInput').value;
  score.sourceType = document.getElementById('scoreMetaSourceType').value || 'none';
  score.sourceNumber = document.getElementById('scoreMetaSourceNumber').value.trim();
  score.folderId = document.getElementById('scoreMetaFolderSelect').value || '';
  score.updatedAt = Date.now();
  saveState();
  closeAllTransientUi();
  renderSidebar();
  renderScoreViewer();
  showToast('Metadatos de partitura actualizados.', 'success');
}

function openScoreFullscreen() {
  const score = getActiveScore();
  if (!score) { showToast('Abre una partitura primero para verla en pantalla completa.', 'warning'); return; }
  runtime.scoreFullscreenActive = true;
  const ov = document.getElementById('scoreFullscreenOverlay');
  if (ov) ov.classList.remove('hidden');
  syncScoreFullscreenView();
  document.documentElement.requestFullscreen?.().catch(() => {});
}

function closeScoreFullscreen() {
  runtime.scoreFullscreenActive = false;
  const ov = document.getElementById('scoreFullscreenOverlay');
  if (ov) ov.classList.add('hidden');
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}

function syncScoreFullscreenView() {
  const score = getActiveScore();
  const mainImg = document.getElementById('scorePageImage');
  const fsImg = document.getElementById('scoreFsImage');
  const fsStage = document.getElementById('scoreFsStage');
  const fsOverlay = document.getElementById('scoreFsOverlayLayer');
  if (!score || !fsImg || !fsStage) return;

  if (mainImg && mainImg.src) fsImg.src = mainImg.src;
  const widthPct = Math.max(50, Math.min(200, state.scoreZoom || 100));
  const fsWrap = document.getElementById('scoreFsCanvasWrap');
  const isZoomed = widthPct > 100;
  fsWrap?.classList.toggle('is-zoomed', isZoomed);
  fsStage.classList.toggle('is-zoomed', isZoomed);
  fsStage.style.width = '';
  fsStage.style.maxWidth = '';
  if (!isZoomed) {
    fsImg.style.height = widthPct === 100 ? '' : `calc((100dvh - 28px) * ${widthPct / 100})`;
    fsImg.style.width = 'auto';
  } else {
    fsImg.style.height = `calc((100dvh - 28px) * ${widthPct / 100})`;
    fsImg.style.width = 'auto';
  }
  fsImg.style.transform = `rotate(${state.scoreRotation || 0}deg)`;

  const pageBadge = document.getElementById('scoreFsPageBadge');
  const zoomBadge = document.getElementById('scoreFsZoomBadge');
  const trBadge = document.getElementById('scoreFsTransposeBadge');
  if (pageBadge) pageBadge.textContent = `${state.activeScorePage + 1}/${Math.max(1, score.pageCount || 1)}`;
  if (zoomBadge) zoomBadge.textContent = `${state.scoreZoom}%`;
  if (trBadge) trBadge.textContent = `${score.transpose > 0 ? '+' : ''}${score.transpose || 0} st`;

  if (fsOverlay) {
    const pageKey = String(state.activeScorePage);
    const anns = (score.annotations && score.annotations[pageKey]) || [];
    const semitones = score.transpose || 0;
    fsOverlay.innerHTML = anns.map((ann) => {
      const parsed = parseChord(ann.text);
      const display = parsed ? transposeChord(ann.text, semitones, state.notation, state.simplifyChords, state.accidentalPref) : ann.text;
      const color = ann.color || '#047857';
      return `<div style="left:${ann.xPct}%;top:${ann.yPct}%;background:#fff;color:${escapeHtml(color)};border:1.5px solid ${escapeHtml(color)};" class="absolute -translate-x-1/2 -translate-y-1/2 rounded-md px-2 py-0.5 font-mono text-xs font-extrabold shadow-md">${escapeHtml(display)}</div>`;
    }).join('');
  }
}

function undoScoreAnnotation() {
  if (state.stageLocked) return;
  const score = getActiveScore();
  if (!score || !Array.isArray(score.undoStack) || score.undoStack.length === 0) {
    showToast('No hay anotaciones recientes para deshacer');
    return;
  }
  score.annotations = JSON.parse(score.undoStack.pop());
  score.updatedAt = Date.now();
  saveState();
  renderScoreOverlayAnnotations(score);
}

function extractScoreToChords() {
  const score = getActiveScore();
  if (!score) return;
  const lines = [];
  if (score.harmonicSummary) lines.push(score.harmonicSummary);
  if (score.annotations) {
    for (const [pIdx, arr] of Object.entries(score.annotations)) {
      if (Array.isArray(arr) && arr.length) {
        lines.push(`[Página ${Number(pIdx) + 1}]`);
        lines.push(arr.map((a) => a.text).join('   '));
      }
    }
  }
  const content = lines.join('\n') || `[${score.title}]\nC   G   Am   F`;
  const newSong = {
    id: `song-${Date.now()}`,
    title: score.title,
    artist: score.artist || 'Extraído de Partitura',
    key: score.key || 'C',
    bpm: 100,
    transpose: score.transpose || 0,
    favorite: false,
    folderId: '',
    source: 'omr',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    content
  };
  state.songs.unshift(newSong);
  state.activeSongId = newSong.id;
  registerRecentOpen('songs', newSong.id);
  saveState();
  switchMode('songs');
  showToast('Armonía enviada a Acordes', 'success');
}

async function importPdfOrImageToScores(file) {
  const title = cleanTitleFromFilename(file.name);
  showToast(`Comprimiendo "${title}" a WebP...`);
  let pages = [];
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    const buf = await file.arrayBuffer();
    const res = await convertPdfToWebpPages(buf, { scale: 1.6, quality: 0.82 });
    pages = res.pages;
  } else {
    pages = [await convertImageFileToWebpPage(file, { maxDimension: 1800, quality: 0.84 })];
  }

  const scoreId = `score-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  await saveScorePackageToIdb(scoreId, pages);

  const newScore = {
    id: scoreId, title, artist: '', pageCount: pages.length, key: 'C', transpose: 0, favorite: false,
    folderId: state.modeUi.scores.folderId !== 'all' ? state.modeUi.scores.folderId : '',
    source: 'imported', annotations: {}, undoStack: [], createdAt: Date.now(), updatedAt: Date.now()
  };
  state.scores.unshift(newScore);
  state.activeScoreId = scoreId;
  state.activeScorePage = 0;
  registerRecentOpen('scores', scoreId);
  saveState();
  switchMode('scores');
  showToast(`Partitura guardada (${pages.length} págs WebP)`, 'success');
}

// ============================================================================
// LECTOR OMR 3 PASOS
// ============================================================================
function setOmrWizardStep(stepNum) {
  [1, 2, 3].forEach((n) => {
    document.getElementById(`omrStepPanel${n}`)?.classList.toggle('hidden', n !== stepNum);
    const badge = document.getElementById(`omrStepBadge${n}`);
    if (badge) {
      badge.className = n === stepNum ? 'rounded-xl border px-3 py-2 text-center bg-sky-500/15 text-sky-700 font-bold' : 'rounded-xl border px-3 py-2 text-center studio-muted';
    }
  });
}

function openOmrWizard() {
  runtime.omrPendingFile = null;
  runtime.omrLastAnalysis = null;
  runtime.omrPendingWebpPages = null;
  document.getElementById('omrSelectedFileLabel').textContent = 'Ningún archivo seleccionado';
  document.getElementById('omrFileInput').value = '';
  setOmrWizardStep(1);
  openModalById('omrWizardModal');
}

function parseOmrSheetMeasures(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const measures = [];
  let num = 1;
  lines.forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || /^\[.*\]$/.test(trimmed)) return;
    if (trimmed.includes('|')) {
      trimmed.split('|').map((s) => s.trim()).filter(Boolean).forEach((seg) => {
        const chords = seg.split(/\s+/).filter((tok) => Boolean(parseChord(tok)));
        if (chords.length) measures.push({ number: num++, chords });
      });
    } else {
      const parts = trimmed.split(/\s+/);
      if (parts.length && parts.every((p) => Boolean(parseChord(p)))) {
        parts.forEach((ch) => measures.push({ number: num++, chords: [ch] }));
      }
    }
  });
  return measures;
}

function renderOmrMeasuresAndCorrections() {
  const bar = document.getElementById('omrMeasuresChipBar');
  const badge = document.getElementById('omrCorrectionsCountBadge');
  const ta = document.getElementById('omrResultSheet');
  if (!bar || !ta) return;

  const corrections = loadHarmonicCorrections();
  if (badge) badge.textContent = `${corrections.length} correcciones activas`;

  const measures = parseOmrSheetMeasures(ta.value);
  if (!measures.length) {
    bar.innerHTML = '<span class="text-[11px] studio-muted">Sin compases con acordes detectados aún.</span>';
    return;
  }
  bar.innerHTML = measures.slice(0, 64).map((m, idx) => `
    <button type="button" data-action="omr-correct-measure" data-measure-idx="${idx}" data-measure-num="${m.number}" data-chords="${escapeHtml(m.chords.join(' '))}" class="omr-measure-chip" title="Clic para corregir armonía del compás ${m.number} en teclado">
      <span class="opacity-60">C${m.number}</span>
      <span>${escapeHtml(m.chords.join(' · '))}</span>
    </button>`).join('');
}

function stopOmrTimedPlayback() {
  if (Array.isArray(runtime.omrPlayTimers)) {
    runtime.omrPlayTimers.forEach((id) => clearTimeout(id));
  }
  runtime.omrPlayTimers = [];
  runtime.omrPlaying = false;
  document.getElementById('srPlayProgBtn')?.classList.remove('hidden');
  document.getElementById('srStopProgBtn')?.classList.add('hidden');
  document.querySelectorAll('.omr-measure-chip.is-playing').forEach((c) => c.classList.remove('is-playing'));
  const st = document.getElementById('omrPlaybackStatus');
  if (st) st.textContent = 'Listo · Gemini 3.5 Flash Lite';
}

function playOmrProgressionTimed() {
  stopOmrTimedPlayback();
  const ta = document.getElementById('omrResultSheet');
  const ts = document.getElementById('omrResultTimeSig')?.value || '4/4';
  const bpm = Number(document.getElementById('omrResultBpm')?.value) || 78;
  const measures = parseOmrSheetMeasures(ta?.value || '');
  if (!measures.length) {
    showToast('No hay acordes para reproducir.', 'warning');
    return;
  }
  const plan = buildTimedPlaybackEvents(measures, ts, bpm);
  if (!plan.events.length) {
    showToast('No se encontraron acordes reproducibles.', 'warning');
    return;
  }

  runtime.omrPlaying = true;
  runtime.omrPlayTimers = [];
  document.getElementById('srPlayProgBtn')?.classList.add('hidden');
  document.getElementById('srStopProgBtn')?.classList.remove('hidden');
  const statusEl = document.getElementById('omrPlaybackStatus');

  plan.events.forEach((ev) => {
    const timer = setTimeout(() => {
      if (!runtime.omrPlaying) return;
      playChordAudio(ev.chord, 0, Math.min(2.2, Math.max(0.35, ev.durationSec * 0.92)));
      if (statusEl) {
        statusEl.textContent = `Compás ${ev.measureNumber} · ${ev.chord} (${ev.beats} t · ${plan.timeSignature} @ ${plan.bpm} BPM)`;
      }
      document.querySelectorAll('.omr-measure-chip').forEach((chip) => {
        chip.classList.toggle('is-playing', Number(chip.dataset.measureNum) === ev.measureNumber);
      });
    }, Math.round(ev.startSec * 1000));
    runtime.omrPlayTimers.push(timer);
  });

  const endTimer = setTimeout(() => {
    stopOmrTimedPlayback();
  }, Math.round((plan.totalDurationSec + 0.25) * 1000));
  runtime.omrPlayTimers.push(endTimer);
}

function appendOmrChatMessage(role, text) {
  const box = document.getElementById('omrChatMessages');
  if (!box) return;
  const div = document.createElement('div');
  div.className = role === 'user' ? 'omr-chat-msg-user' : 'omr-chat-msg-ai';
  div.innerHTML = `<span class="font-bold">${role === 'user' ? 'Tú' : 'IA OMR'}:</span> ${escapeHtml(text)}`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

async function sendOmrChatImprovement() {
  const input = document.getElementById('omrChatInput');
  const ta = document.getElementById('omrResultSheet');
  const msg = (input?.value || '').trim();
  if (!msg || !ta) return;

  input.value = '';
  appendOmrChatMessage('user', msg);

  const curKey = document.getElementById('omrResultKey')?.value.trim() || 'C';
  const curTs = document.getElementById('omrResultTimeSig')?.value || '4/4';
  const curBpm = Number(document.getElementById('omrResultBpm')?.value) || 78;

  try {
    const headers = { 'Content-Type': 'application/json' };
    if (state.cloud.geminiApiKey) headers['X-Gemini-Api-Key'] = state.cloud.geminiApiKey;
    const resp = await fetch('/api/analyze-score', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mode: 'refine-chat',
        model: GEMINI_MODELS_FALLBACK[0],
        instruction: msg,
        currentKey: curKey,
        timeSignature: curTs,
        bpm: curBpm,
        currentSheet: ta.value
      })
    });
    if (resp.ok) {
      const data = await resp.json().catch(() => ({}));
      if (data.ok && data.updatedSheet) {
        ta.value = data.updatedSheet;
        if (data.key) document.getElementById('omrResultKey').value = data.key;
        if (data.timeSignature) document.getElementById('omrResultTimeSig').value = data.timeSignature;
        if (data.bpm) document.getElementById('omrResultBpm').value = data.bpm;
        renderOmrMeasuresAndCorrections();
        appendOmrChatMessage('ai', data.reply || 'Hoja actualizada con Gemini 3.5 Flash Lite.');
        return;
      }
    }
  } catch {
    // Fallback local inteligente
  }

  const lower = msg.toLowerCase();
  let updated = ta.value;
  const changes = [];

  const tsMatch = msg.match(/\b(2\/4|3\/4|4\/4|6\/8|6\/4|12\/8)\b/);
  if (tsMatch) {
    document.getElementById('omrResultTimeSig').value = tsMatch[1];
    changes.push(`compás ajustado a ${tsMatch[1]}`);
  }

  const bpmMatch = msg.match(/(?:bpm|tempo)\s*(?:a|=|:)?\s*(\d{2,3})/i) || msg.match(/(\d{2,3})\s*bpm/i);
  if (bpmMatch) {
    const nextBpm = Math.max(40, Math.min(200, Number(bpmMatch[1])));
    document.getElementById('omrResultBpm').value = String(nextBpm);
    changes.push(`tempo ajustado a ${nextBpm} BPM`);
  }

  const transMatch = msg.match(/(sube|subir|baja|bajar)\s+(\d+)\s*(semitono|st|tono)/i);
  if (transMatch) {
    const sign = /baja/i.test(transMatch[1]) ? -1 : 1;
    const mult = /^tono/i.test(transMatch[3]) ? 2 : 1;
    const delta = sign * Number(transMatch[2]) * mult;
    const lines = parseSongLines(updated, delta, 'american', false);
    updated = lines.map((r) => (r.type === 'chords' ? r.tokens.map((t) => t.display || t.text).join('') : r.text)).join('\n');
    const newKey = transposeChord(curKey, delta, 'american', false);
    if (newKey) document.getElementById('omrResultKey').value = newKey;
    changes.push(`transpuesto ${delta > 0 ? '+' : ''}${delta} semitonos (tonalidad ${newKey || curKey})`);
  }

  const repMatch = msg.match(/(?:cambia|cambiar|reemplaza|reemplazar|corrige|corregir)\s+([A-G][#b]?[^\s,]*)\s+(?:por|a|con)\s+([A-G][#b]?[^\s,]*)/i);
  if (repMatch && parseChord(repMatch[1]) && parseChord(repMatch[2])) {
    const fromC = repMatch[1];
    const toC = repMatch[2];
    const rx = new RegExp(`(^|[\\s|])${fromC.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}(?=[\\s|]|$)`, 'g');
    updated = updated.replace(rx, `$1${toC}`);
    saveHarmonicCorrection(fromC, toC, 'Aprendido desde chat OMR');
    changes.push(`cambiado ${fromC} → ${toC} y guardado en correcciones armónicas`);
  }

  if (/(quita|quitar|sin|elimina).*(barra|bajo|slash)/i.test(lower) || /simplifica/i.test(lower)) {
    updated = stripSlashBassFromText(updated);
    changes.push('simplificados los acordes con bajo /barra');
  }

  if (changes.length) {
    ta.value = updated;
    renderOmrMeasuresAndCorrections();
    appendOmrChatMessage('ai', `Listo: ${changes.join('; ')}. Puedes darle a ▶ Reproducir a tiempo para verificarlo.`);
  } else {
    appendOmrChatMessage('ai', 'Puedo aplicar cambios concretos como: "cambia Dm por F/A", "compás 6/8", "bpm 76", "sube 2 semitonos" o "quita bajos con barra". También puedes tocar cualquier chip de compás arriba para corregirlo en teclado.');
  }
}

async function runOmrThreeStepAnalysis() {
  const file = runtime.omrPendingFile;
  if (!file) { showToast('Selecciona primero un archivo MusicXML, MIDI, PDF o imagen.', 'warning'); return; }
  stopOmrTimedPlayback();
  setOmrWizardStep(2);
  const progressLabel = document.getElementById('omrProgressText');
  const lower = file.name.toLowerCase();

  try {
    const rawBuf = await file.arrayBuffer();
    const fileHash = await computeSha256Hex(rawBuf);
    const cacheKey = `${OMR_CACHE_PREFIX}${fileHash}`;
    let analysis = null;
    runtime.omrPendingWebpPages = null;

    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached && !document.getElementById('omrHintInput')?.value.trim()) {
        analysis = JSON.parse(cached);
        progressLabel.textContent = 'Recuperado al instante desde caché SHA-256...';
      }
    } catch {
      // ignore
    }

    if (!analysis) {
      if (/\.(musicxml|mxl|xml)$/i.test(lower)) {
        progressLabel.textContent = 'Leyendo compases desde MusicXML...';
        analysis = await parseMusicXML(rawBuf);
      } else if (/\.(mid|midi)$/i.test(lower)) {
        progressLabel.textContent = 'Analizando armonía desde MIDI...';
        analysis = parseMIDI(rawBuf);
      } else {
        progressLabel.textContent = 'Renderizando en alta definición y analizando con Gemini Flash OMR...';
        const pages = (/\.pdf$/i.test(lower) || file.type === 'application/pdf')
          ? (await convertPdfToWebpPages(rawBuf, { scale: 2.0, quality: 0.88, maxPages: 6 })).pages
          : [await convertImageFileToWebpPage(file, { maxDimension: 2200, quality: 0.90 })];
        runtime.omrPendingWebpPages = pages;

        const imagesPayload = [];
        for (const p of pages.slice(0, 4)) {
          imagesPayload.push({ mimeType: p.blob.type || 'image/webp', data: await blobToBase64Data(p.blob) });
        }
        const headers = { 'Content-Type': 'application/json' };
        if (state.cloud.geminiApiKey) headers['X-Gemini-Api-Key'] = state.cloud.geminiApiKey;

        const resp = await fetch('/api/analyze-score', {
          method: 'POST', headers,
          body: JSON.stringify({
            model: GEMINI_MODELS_FALLBACK[0],
            images: imagesPayload,
            hint: document.getElementById('omrHintInput').value.trim()
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data.error || `Error OMR HTTP ${resp.status}`);
        analysis = buildHarmonicAnalysisSummary({ ...data.analysis, title: data.analysis.title || cleanTitleFromFilename(file.name) });
      }

      const corrections = loadHarmonicCorrections();
      if (analysis?.chordSheetText) {
        analysis.chordSheetText = analysis.chordSheetText.split('\n').map((line) => {
          const toks = line.trim().split(/\s+/);
          if (toks.length && toks.every((t) => t === '|' || Boolean(parseChord(t)))) {
            return line.replace(/[^\s|]+/g, (tok) => applyHarmonicCorrectionsToChord(tok, corrections));
          }
          return line;
        }).join('\n');
      }

      try { localStorage.setItem(cacheKey, JSON.stringify(analysis)); } catch { /* ignore */ }
    }

    runtime.omrLastAnalysis = analysis;
    document.getElementById('omrResultTitle').value = analysis.title || cleanTitleFromFilename(file.name);
    document.getElementById('omrResultKey').value = analysis.key || 'C';
    if (document.getElementById('omrResultTimeSig')) {
      document.getElementById('omrResultTimeSig').value = analysis.timeSignature || '4/4';
    }
    if (document.getElementById('omrResultBpm')) {
      document.getElementById('omrResultBpm').value = String(analysis.bpm || 78);
    }
    document.getElementById('omrResultSheet').value = analysis.chordSheetText || '';
    renderOmrMeasuresAndCorrections();
    setOmrWizardStep(3);
  } catch (err) {
    setOmrWizardStep(1);
    showToast(err.message || 'Error al analizar partitura', 'error');
  }
}

function blobToBase64Data(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || '').replace(/^data:[^;]+;base64,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function saveOmrResultToScores() {
  const title = document.getElementById('omrResultTitle').value.trim() || 'Partitura OMR';
  const key = document.getElementById('omrResultKey').value.trim() || 'C';
  const sheet = document.getElementById('omrResultSheet').value.trim();
  const scoreId = `score-${Date.now()}`;
  const pages = runtime.omrPendingWebpPages || [];
  if (pages.length > 0) await saveScorePackageToIdb(scoreId, pages);

  state.scores.unshift({
    id: scoreId, title, artist: runtime.omrLastAnalysis?.composer || '',
    pageCount: Math.max(1, pages.length), key, transpose: 0, favorite: false,
    folderId: state.modeUi.scores.folderId !== 'all' ? state.modeUi.scores.folderId : '',
    source: 'omr', harmonicSummary: sheet, annotations: {}, undoStack: [], createdAt: Date.now(), updatedAt: Date.now()
  });
  state.activeScoreId = scoreId;
  state.activeScorePage = 0;
  registerRecentOpen('scores', scoreId);
  saveState();
  closeAllTransientUi();
  switchMode('scores');
  showToast('Partitura guardada en el atril', 'success');
}

function saveOmrResultToSongs() {
  const title = document.getElementById('omrResultTitle').value.trim() || 'Progresión OMR';
  const key = document.getElementById('omrResultKey').value.trim() || 'C';
  const content = document.getElementById('omrResultSheet').value.trim();
  const song = {
    id: `song-${Date.now()}`, title, artist: runtime.omrLastAnalysis?.composer || 'Lector OMR',
    key, bpm: runtime.omrLastAnalysis?.tempo || 100, transpose: 0, favorite: false,
    folderId: '', source: 'omr', createdAt: Date.now(), updatedAt: Date.now(), content
  };
  state.songs.unshift(song);
  state.activeSongId = song.id;
  registerRecentOpen('songs', song.id);
  saveState();
  closeAllTransientUi();
  switchMode('songs');
  showToast('Progresión enviada a Acordes', 'success');
}

// ============================================================================
// VISOR 3: ALMACÉN DE LETRAS
// ============================================================================
function getActiveLyric() {
  let lyric = state.lyrics.find((l) => l.id === state.activeLyricId);
  if (!lyric && state.lyrics.length > 0) {
    lyric = state.lyrics[0];
    state.activeLyricId = lyric.id;
  }
  return lyric || null;
}

function renderLyricViewer() {
  const lyric = getActiveLyric();
  const titleEl = document.getElementById('lyricViewerTitle');
  const metaEl = document.getElementById('lyricViewerMeta');
  const srcBadge = document.getElementById('lyricSourceBadge');
  const favBtn = document.getElementById('lyricFavBtn');
  const bodyEl = document.getElementById('lyricSheetBody');

  const medleyBanner = document.getElementById('lyricMedleyBanner');
  const activeMedley = (state.lyricMedleys || []).find((m) => m.id === state.activeLyricMedleyId);
  if (medleyBanner) {
    if (activeMedley && (activeMedley.songIds || []).length) {
      const pos = Math.max(0, activeMedley.songIds.indexOf(state.activeLyricId)) + 1;
      document.getElementById('lyricMedleyBannerName').textContent = activeMedley.name;
      document.getElementById('lyricMedleyBannerPos').textContent = `${pos} / ${activeMedley.songIds.length}`;
      medleyBanner.classList.remove('hidden');
    } else {
      medleyBanner.classList.add('hidden');
    }
  }

  const fs = Number(state.lyricFontSize) || 18;
  const lh = Number(state.lyricLineHeight) || 1.6;
  const align = state.lyricAlign === 'center' ? 'center' : 'left';
  const spd = Number(state.lyricScrollSpeed) || 25;
  if (document.getElementById('lyricFontSizeRange')) document.getElementById('lyricFontSizeRange').value = String(fs);
  if (document.getElementById('lyricFontSizeVal')) document.getElementById('lyricFontSizeVal').textContent = `${fs}px`;
  if (document.getElementById('lyricLineHeightRange')) document.getElementById('lyricLineHeightRange').value = String(lh);
  if (document.getElementById('lyricLineHeightVal')) document.getElementById('lyricLineHeightVal').textContent = lh.toFixed(2);
  if (document.getElementById('lyricScrollSpeedRange')) document.getElementById('lyricScrollSpeedRange').value = String(spd);
  if (document.getElementById('lyricScrollSpeedVal')) document.getElementById('lyricScrollSpeedVal').textContent = `${spd} px/s`;
  document.getElementById('lyricAlignLeftBtn')?.classList.toggle('is-active-tab', align === 'left');
  document.getElementById('lyricAlignCenterBtn')?.classList.toggle('is-active-tab', align === 'center');

  if (bodyEl) {
    bodyEl.style.fontSize = `${fs}px`;
    bodyEl.style.lineHeight = String(lh);
    bodyEl.style.textAlign = align;
  }

  if (!lyric) {
    titleEl.textContent = 'Sin letras guardadas';
    titleEl.classList.remove('is-long-title');
    srcBadge?.classList.add('hidden');
    metaEl.textContent = 'Importa documentos o crea una letra limpia';
    favBtn.textContent = '♡';
    bodyEl.innerHTML = '<p class="studio-muted text-sm">No hay ninguna letra abierta.</p>';
    return;
  }

  titleEl.textContent = lyric.title;
  titleEl.classList.toggle('is-long-title', (lyric.title || '').length > 26);
  if (srcBadge) {
    if (lyric.sourceType && lyric.sourceType !== 'none') {
      const lbl = lyric.sourceType === 'himnario' ? 'Himnario' : 'Cánticos';
      srcBadge.textContent = lyric.sourceNumber ? `${lbl} N° ${lyric.sourceNumber}` : lbl;
      srcBadge.classList.remove('hidden');
    } else {
      srcBadge.classList.add('hidden');
    }
  }
  metaEl.textContent = 'Letra limpia • Lista para canto y proyección';
  favBtn.textContent = lyric.favorite ? '♥' : '♡';
  favBtn.classList.toggle('text-amber-500', Boolean(lyric.favorite));
  populateFolderSelect(document.getElementById('lyricFolderQuickSelect'), state.lyricFolders, lyric.folderId || '');

  const lines = String(lyric.content || '').replace(/\r\n/g, '\n').split('\n');
  bodyEl.innerHTML = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return '<div class="h-3"></div>';
    if (/^\[.+\]$/.test(trimmed)) {
      return `<div><span class="lyric-section-badge">${escapeHtml(trimmed.slice(1, -1))}</span></div>`;
    }
    return `<div>${escapeHtml(line)}</div>`;
  }).join('');
}

function stopLyricAutoscroll() {
  if (runtime.lyricScrollRaf) cancelAnimationFrame(runtime.lyricScrollRaf);
  runtime.lyricScrollRaf = null;
  runtime.lyricAutoscrolling = false;
  const lbl = document.getElementById('lyricAutoscrollLabel');
  if (lbl) lbl.textContent = 'Scroll';
  document.getElementById('lyricAutoscrollBtn')?.classList.remove('is-active-pill');
}

function toggleLyricAutoscroll() {
  if (runtime.lyricAutoscrolling) {
    stopLyricAutoscroll();
    return;
  }
  runtime.lyricAutoscrolling = true;
  const lbl = document.getElementById('lyricAutoscrollLabel');
  if (lbl) lbl.textContent = 'Pausar';
  document.getElementById('lyricAutoscrollBtn')?.classList.add('is-active-pill');
  const mainEl = document.getElementById('mainWorkspace');
  let lastTs = performance.now();
  const tick = (now) => {
    if (!runtime.lyricAutoscrolling) return;
    const dt = (now - lastTs) / 1000;
    lastTs = now;
    const speed = Number(state.lyricScrollSpeed) || 25;
    if (mainEl) mainEl.scrollTop += speed * dt;
    runtime.lyricScrollRaf = requestAnimationFrame(tick);
  };
  runtime.lyricScrollRaf = requestAnimationFrame(tick);
}

function splitLyricIntoProjectionSlides(content) {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  const slides = [];
  let currentSection = '';
  let buffer = [];
  const flush = () => {
    const text = buffer.join('\n').trim();
    if (text) slides.push({ section: currentSection, text });
    buffer = [];
  };
  lines.forEach((line) => {
    const trimmed = line.trim();
    if (/^\[.+\]$/.test(trimmed)) {
      flush();
      currentSection = trimmed.slice(1, -1);
    } else if (!trimmed) {
      flush();
    } else {
      buffer.push(line);
    }
  });
  flush();
  return slides.length ? slides : [{ section: '', text: String(content || 'Sin contenido') }];
}

function openLyricProjection(startIdx = 0) {
  const lyric = getActiveLyric();
  if (!lyric) { showToast('Abre una letra primero para proyectar.', 'warning'); return; }
  runtime.lyricProjectionActive = true;
  runtime.lyricProjSlides = splitLyricIntoProjectionSlides(lyric.content);
  runtime.lyricProjIdx = Math.max(0, Math.min(runtime.lyricProjSlides.length - 1, startIdx));
  if (!runtime.lyricProjFontSize) runtime.lyricProjFontSize = 36;
  document.getElementById('lyricProjectionOverlay')?.classList.remove('hidden');
  renderLyricProjectionSlide();
}

function closeLyricProjection() {
  runtime.lyricProjectionActive = false;
  document.getElementById('lyricProjectionOverlay')?.classList.add('hidden');
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}

function renderLyricProjectionSlide() {
  const lyric = getActiveLyric();
  const slides = runtime.lyricProjSlides || [];
  const idx = Math.max(0, Math.min(slides.length - 1, runtime.lyricProjIdx || 0));
  const slide = slides[idx] || { section: '', text: '' };

  const titleEl = document.getElementById('lyricProjTitle');
  const counterEl = document.getElementById('lyricProjSlideCounter');
  const secEl = document.getElementById('lyricProjSectionTag');
  const textEl = document.getElementById('lyricProjSlideText');
  const pillsEl = document.getElementById('lyricProjPills');

  if (titleEl) titleEl.textContent = lyric?.title || 'Proyección';
  if (counterEl) counterEl.textContent = `${idx + 1} / ${Math.max(1, slides.length)}`;
  if (secEl) {
    if (slide.section) {
      secEl.textContent = slide.section;
      secEl.classList.remove('hidden');
    } else {
      secEl.classList.add('hidden');
    }
  }
  if (textEl) {
    textEl.style.fontSize = `${runtime.lyricProjFontSize || 36}px`;
    textEl.textContent = slide.text;
  }
  if (pillsEl) {
    pillsEl.innerHTML = slides.map((s, i) => `
      <button type="button" data-action="lyric-proj-goto" data-slide-idx="${i}" class="lyric-proj-pill ${i === idx ? 'is-active' : ''}">${escapeHtml(s.section || `Estrofa ${i + 1}`)}</button>`).join('');
  }
}

async function copyCurrentLyricForProjection() {
  const lyric = getActiveLyric();
  if (!lyric) return;
  try {
    await navigator.clipboard.writeText(lyric.content || '');
    showToast('Letra limpia copiada para proyección', 'success');
  } catch {
    showToast('No se pudo acceder al portapapeles', 'error');
  }
}

function sendCurrentLyricToChordEditor() {
  if (state.stageLocked) return;
  const lyric = getActiveLyric();
  if (!lyric) return;
  const existingLinked = state.songs.find((s) => s.linkedLyricId === lyric.id);
  if (existingLinked) {
    state.activeSongId = existingLinked.id;
    switchMode('songs');
    openItemEditor('song', existingLinked);
    return;
  }
  const preparedLines = String(lyric.content || '').split('\n').map((ln) => (!ln.trim() || /^\[.*\]$/.test(ln.trim()) ? ln : `\n${ln}`)).join('\n').replace(/^\n+/, '');
  switchMode('songs');
  openItemEditor('song', { id: '', title: lyric.title, artist: lyric.artist || '', key: 'C', bpm: 95, folderId: '', linkedLyricId: lyric.id, content: preparedLines });
  showToast('Letra cargada en el editor de Acordes', 'info');
}

// ============================================================================
// EDITOR AVANZADO (VISUAL PLACER, NUDGE, CHORDPRO, BORRADOR, DUPLICADOS, BULK)
// ============================================================================
function openItemEditor(type = 'song', item = null) {
  if (state.stageLocked) return;
  runtime.editorUndoStack = [];
  runtime.visualPlacerActive = false;
  document.getElementById('visualPlacerPanel')?.classList.add('hidden');
  document.getElementById('editorAdvancedPanel')?.classList.add('hidden');
  document.getElementById('duplicateWarningBar')?.classList.add('hidden');
  switchEditorTab('single');

  document.getElementById('editorItemType').value = type;
  document.getElementById('editorItemId').value = item?.id || '';
  document.getElementById('editorItemId').dataset.linkedLyricId = item?.linkedLyricId || '';

  const isSong = type === 'song';
  document.getElementById('editorModalHeading').textContent = item?.id ? (isSong ? 'Editar Canción' : 'Editar Letra') : (isSong ? 'Nueva Canción' : 'Nueva Letra');
  document.getElementById('editorTitleInput').value = item?.title || '';
  document.getElementById('editorKeyInput').value = item?.key || '';
  document.getElementById('editorBpmInput').value = item?.bpm || '';
  if (document.getElementById('editorSourceType')) document.getElementById('editorSourceType').value = item?.sourceType || 'none';
  if (document.getElementById('editorSourceNumber')) document.getElementById('editorSourceNumber').value = item?.sourceNumber || '';

  document.getElementById('editorSongExtraFields')?.classList.toggle('hidden', !isSong);
  document.getElementById('editorToolsBar')?.classList.toggle('hidden', !isSong);
  const lyrBar = document.getElementById('editorLyricFormatBar');
  if (lyrBar) {
    lyrBar.classList.toggle('hidden', isSong);
    lyrBar.classList.toggle('flex', !isSong);
  }

  const folders = isSong ? state.folders : state.lyricFolders;
  const defaultFolder = item?.folderId ?? (isSong ? (state.modeUi.songs.folderId !== 'all' ? state.modeUi.songs.folderId : '') : (state.modeUi.lyrics.folderId !== 'all' ? state.modeUi.lyrics.folderId : ''));
  populateFolderSelect(document.getElementById('editorFolderSelect'), folders, defaultFolder);
  populateFolderSelect(document.getElementById('bulkTargetFolder'), folders, defaultFolder);

  let initialContent = item?.content || '';
  const draftBar = document.getElementById('draftRestoredBar');
  draftBar?.classList.add('hidden');
  if (!item?.id && isSong) {
    try {
      const savedDraft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (savedDraft && savedDraft.content) {
        document.getElementById('editorTitleInput').value = savedDraft.title || '';
        initialContent = savedDraft.content;
        draftBar?.classList.remove('hidden');
        draftBar?.classList.add('flex');
      }
    } catch {}
  }

  document.getElementById('editorContentTextarea').value = initialContent;
  openModalById('editorModal');
}

function switchEditorTab(tabName) {
  const isSingle = tabName === 'single';
  document.getElementById('itemEditorForm')?.classList.toggle('hidden', !isSingle);
  document.getElementById('bulkUploadPanel')?.classList.toggle('hidden', isSingle);
  document.getElementById('editorTabSingleBtn')?.classList.toggle('is-active-tab', isSingle);
  document.getElementById('editorTabBulkBtn')?.classList.toggle('is-active-tab', !isSingle);
  if (!isSingle) renderBulkQueue();
}

function pushEditorUndo() {
  const ta = document.getElementById('editorContentTextarea');
  if (!ta) return;
  runtime.editorUndoStack.push(ta.value);
  if (runtime.editorUndoStack.length > 30) runtime.editorUndoStack.shift();
}

function parseTextToPlacerRows(rawText) {
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
  const rows = [];
  const isChordLineText = (l) => {
    const t = l.trim();
    if (!t || /^\[.*\]$/.test(t)) return false;
    const parts = t.split(/\s+/);
    return parts.length > 0 && parts.every((p) => Boolean(parseChord(p)));
  };

  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    if (isChordLineText(cur) && i + 1 < lines.length && lines[i + 1].trim() && !isChordLineText(lines[i + 1])) {
      const chords = [];
      const re = /\S+/g;
      let m;
      while ((m = re.exec(cur)) !== null) {
        chords.push({ col: m.index, chord: m[0] });
      }
      rows.push({ kind: 'lyric', text: lines[i + 1], chords });
      i += 2;
    } else if (/^\[.+\]$/.test(cur.trim())) {
      rows.push({ kind: 'section', text: cur.trim(), chords: [] });
      i += 1;
    } else if (!cur.trim()) {
      rows.push({ kind: 'empty', text: '', chords: [] });
      i += 1;
    } else {
      const chords = [];
      let cleanText = '';
      let idx = 0;
      const re = /\[([^\]]+)\]/g;
      let m;
      while ((m = re.exec(cur)) !== null) {
        cleanText += cur.slice(idx, m.index);
        if (parseChord(m[1])) {
          chords.push({ col: cleanText.length, chord: m[1] });
        } else {
          cleanText += m[0];
        }
        idx = m.index + m[0].length;
      }
      cleanText += cur.slice(idx);
      rows.push({ kind: 'lyric', text: cleanText, chords });
      i += 1;
    }
  }
  return rows;
}

function serializePlacerRowsToText(rows) {
  const out = [];
  for (const r of rows) {
    if (r.kind === 'empty') { out.push(''); continue; }
    if (r.kind === 'section') { out.push(r.text); continue; }
    if (r.chords && r.chords.length > 0) {
      const sorted = [...r.chords].sort((a, b) => a.col - b.col);
      let chordLine = '';
      for (const c of sorted) {
        const targetCol = Math.max(c.col, chordLine.length > 0 ? chordLine.length + 1 : 0);
        chordLine += ' '.repeat(Math.max(0, targetCol - chordLine.length)) + c.chord;
      }
      out.push(chordLine);
    }
    out.push(r.text);
  }
  return out.join('\n');
}

function splitWordIntoSyllables(word) {
  if (!word || word.length <= 2) return [word];
  const leadMatch = word.match(/^([^a-zA-ZáéíóúüñÁÉÍÓÚÜÑ]*)(.*?)([^a-zA-ZáéíóúüñÁÉÍÓÚÜÑ]*)$/);
  if (!leadMatch) return [word];
  const [, prefix, core, suffix] = leadMatch;
  if (!core || core.length <= 2) return [word];

  const isVowel = (c) => /[aeiouáéíóúüAEIOUÁÉÍÓÚÜ]/.test(c);
  const isWeakUnaccented = (c) => /[iuüIUÜ]/.test(c);
  const isStrongOrAccentedWeak = (c) => /[aeoáéóíúAEOÁÉÓÍÚ]/.test(c);
  const inseparable = new Set(['bl','br','cl','cr','dr','fl','fr','gl','gr','pl','pr','tr','ch','ll','rr']);

  // Find vowel nuclei (diphthongs/triphthongs stay together; strong+strong or accented weak split)
  const nuclei = [];
  let i = 0;
  while (i < core.length) {
    if (isVowel(core[i])) {
      let end = i + 1;
      while (end < core.length && isVowel(core[end])) {
        const prev = core[end - 1];
        const cur = core[end];
        // Hiatus: two strong/accented vowels split; diphthong: at least one unaccented weak vowel stays together
        if (isStrongOrAccentedWeak(prev) && isStrongOrAccentedWeak(cur)) break;
        if (isWeakUnaccented(prev) && isWeakUnaccented(cur) && prev.toLowerCase() === cur.toLowerCase()) break;
        end++;
      }
      nuclei.push([i, end]);
      i = end;
    } else {
      i++;
    }
  }
  if (nuclei.length <= 1) return [word];

  const cuts = [0];
  for (let n = 0; n < nuclei.length - 1; n++) {
    const prevEnd = nuclei[n][1];
    const nextStart = nuclei[n + 1][0];
    const cons = core.slice(prevEnd, nextStart);
    const len = cons.length;
    if (len === 0) {
      cuts.push(nextStart);
    } else if (len === 1) {
      cuts.push(prevEnd);
    } else if (len === 2) {
      if (inseparable.has(cons.toLowerCase())) cuts.push(prevEnd);
      else cuts.push(prevEnd + 1);
    } else if (len === 3) {
      if (inseparable.has(cons.slice(1).toLowerCase())) cuts.push(prevEnd + 1);
      else cuts.push(prevEnd + 2);
    } else {
      cuts.push(prevEnd + 2);
    }
  }
  cuts.push(core.length);

  const out = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    let part = core.slice(cuts[k], cuts[k + 1]);
    if (k === 0) part = prefix + part;
    if (k === cuts.length - 2) part = part + suffix;
    if (part) out.push(part);
  }
  return out.length ? out : [word];
}

function openMedleyExcelModal() {
  runtime.pendingExcelMedleys = [];
  const inp = document.getElementById('medleyExcelFileInput');
  if (inp) inp.value = '';
  const st = document.getElementById('medleyExcelStatus');
  if (st) { st.textContent = ''; st.classList.add('hidden'); }
  const prev = document.getElementById('medleyExcelPreview');
  if (prev) prev.innerHTML = '<p class="studio-muted text-center py-4">Selecciona un archivo Excel (.xlsx) o CSV para previsualizar los Medleys detectados.</p>';
  openModalById('medleyExcelModal');
}

function inferCommonKeyFromHeader(headerText) {
  const m = String(headerText || '').match(/\b([A-G][#b]?m?)\b/);
  if (m && parseChord(m[1])) return m[1];
  const latinMap = { do: 'C', re: 'D', mi: 'E', fa: 'F', sol: 'G', la: 'A', si: 'B' };
  const lm = String(headerText || '').toLowerCase().match(/\b(do|re|mi|fa|sol|la|si)(?:\s*(menor|m))?\b/);
  if (lm) return latinMap[lm[1]] + (lm[2] ? 'm' : '');
  return '';
}

function matchSongByTitleFuzzy(rawTitle) {
  const norm = normalizeSearchStr(rawTitle).replace(/^\d+[\.\-\)\s]+/, '').trim();
  if (!norm) return null;
  let exact = state.songs.find((s) => normalizeSearchStr(s.title) === norm);
  if (exact) return exact;
  return state.songs.find((s) => {
    const sn = normalizeSearchStr(s.title);
    return sn.includes(norm) || norm.includes(sn);
  }) || null;
}

function renderMedleyExcelPreview() {
  const prev = document.getElementById('medleyExcelPreview');
  const st = document.getElementById('medleyExcelStatus');
  if (!prev) return;
  if (!runtime.pendingExcelMedleys.length) {
    prev.innerHTML = '<p class="studio-muted text-center py-4">No se detectaron columnas con canciones en el archivo.</p>';
    return;
  }
  const totalSongs = runtime.pendingExcelMedleys.reduce((acc, m) => acc + m.entries.length, 0);
  const matched = runtime.pendingExcelMedleys.reduce((acc, m) => acc + m.entries.filter((e) => e.matchedSongId).length, 0);
  if (st) {
    st.textContent = `Detectados ${runtime.pendingExcelMedleys.length} Medleys · ${totalSongs} canciones (${matched} vinculadas a tu biblioteca, ${totalSongs - matched} nuevas)`;
    st.classList.remove('hidden');
  }
  prev.innerHTML = runtime.pendingExcelMedleys.map((m, idx) => `
    <div class="rounded-xl border p-3 studio-subpanel space-y-2">
      <div class="flex flex-wrap items-center gap-2">
        <input type="text" data-exm-idx="${idx}" data-exm-field="name" value="${escapeHtml(m.name)}" class="flex-1 min-w-[160px] rounded-lg border px-2.5 py-1 text-xs font-bold studio-input" />
        <input type="text" data-exm-idx="${idx}" data-exm-field="commonKey" value="${escapeHtml(m.commonKey || '')}" placeholder="Tono común (opc.)" class="w-32 rounded-lg border px-2 py-1 text-xs font-mono studio-input" />
        <button type="button" data-action="remove-excel-medley" data-idx="${idx}" class="rounded-lg border px-2 py-1 text-[11px] text-red-600 studio-btn">Quitar</button>
      </div>
      <div class="flex flex-wrap gap-1">
        ${m.entries.map((e) => `
          <span class="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${e.matchedSongId ? 'bg-emerald-500/15 text-emerald-700' : 'studio-sheet studio-muted'}">
            ${e.matchedSongId ? '✓' : '+'} ${escapeHtml(e.title)}
          </span>`).join('')}
      </div>
    </div>`).join('');
}

async function handleMedleyExcelFileChange(file) {
  if (!file) return;
  const folderInp = document.getElementById('medleyExcelFolderInput');
  if (folderInp && !folderInp.value.trim()) {
    folderInp.value = cleanTitleFromFilename(file.name);
  }
  try {
    const matrix = await readTabularMatrix(file);
    if (!matrix.length) { showToast('El archivo está vacío.', 'warning'); return; }
    const maxCols = Math.max(...matrix.map((r) => r.length));
    const parsed = [];
    for (let c = 0; c < maxCols; c++) {
      const colVals = matrix.map((r) => (r[c] || '').trim()).filter(Boolean);
      if (colVals.length < 2) continue;
      const header = colVals[0];
      const songTitles = colVals.slice(1);
      const entries = songTitles.map((t) => {
        const hit = matchSongByTitleFuzzy(t);
        return { title: t, matchedSongId: hit ? hit.id : null };
      });
      parsed.push({
        name: header,
        commonKey: inferCommonKeyFromHeader(header),
        entries
      });
    }
    runtime.pendingExcelMedleys = parsed;
    renderMedleyExcelPreview();
    if (!parsed.length) showToast('Cada columna debe tener un encabezado y al menos 1 canción.', 'warning');
  } catch (err) {
    showToast(`No se pudo leer el Excel/CSV: ${err.message || err}`, 'error');
  }
}

function confirmMedleyExcelImport() {
  if (!runtime.pendingExcelMedleys.length) { showToast('Primero carga un archivo Excel o CSV.', 'warning'); return; }
  const forLyrics = state.activeMode === 'lyrics' || runtime.medleyContext === 'lyrics';
  const store = getMedleyStore(forLyrics);
  const folderName = document.getElementById('medleyExcelFolderInput')?.value.trim();
  let targetFolderId = '';
  if (folderName) {
    let fld = store.folders.find((f) => normalizeSearchStr(f.name) === normalizeSearchStr(folderName));
    if (!fld) {
      fld = { id: `fld-${forLyrics ? 'lyrics' : 'songs'}-${Date.now()}`, name: folderName, color: FOLDER_PALETTE[store.folders.length % FOLDER_PALETTE.length], parentId: '' };
      store.folders.push(fld);
    }
    targetFolderId = fld.id;
  }
  const now = Date.now();
  let createdMedleys = 0;
  let createdItems = 0;

  runtime.pendingExcelMedleys.forEach((m, mIdx) => {
    const cleanName = (m.name || '').trim();
    const listEntries = Array.isArray(m.entries) ? m.entries : (Array.isArray(m.rows) ? m.rows : []);
    if (!cleanName || !listEntries.length) return;
    const itemIds = [];
    listEntries.forEach((r, rIdx) => {
      const targetNorm = normalizeSearchStr(r.title);
      let found = forLyrics
        ? state.lyrics.find((l) => normalizeSearchStr(l.title) === targetNorm || normalizeSearchStr(l.title).includes(targetNorm))
        : (r.matchedSongId ? state.songs.find((s) => s.id === r.matchedSongId) : matchSongByTitleFuzzy(r.title));
      if (!found) {
        if (forLyrics) {
          found = {
            id: `lyric-xl-${now}-${mIdx}-${rIdx}`,
            title: r.title,
            artist: '',
            sourceType: 'none',
            sourceNumber: '',
            favorite: false,
            folderId: targetFolderId,
            source: 'excel',
            createdAt: now,
            updatedAt: now,
            content: `[Verso 1]\n${r.title}\n(Agrega la letra aquí)`
          };
          state.lyrics.unshift(found);
        } else {
          found = {
            id: `song-xl-${now}-${mIdx}-${rIdx}`,
            title: r.title,
            artist: '',
            key: m.commonKey || 'C',
            bpm: 90,
            sourceType: 'none',
            sourceNumber: '',
            transpose: 0,
            favorite: false,
            folderId: targetFolderId,
            source: 'excel',
            createdAt: now,
            updatedAt: now,
            content: `[Verso 1]\n${r.title}\n(Agrega letra y acordes en el editor)`
          };
          state.songs.unshift(found);
        }
        createdItems += 1;
      }
      if (!itemIds.includes(found.id)) itemIds.push(found.id);
    });
    if (itemIds.length >= 1) {
      store.list.unshift({
        id: `${forLyrics ? 'lyrmedley' : 'medley'}-xl-${now}-${mIdx}`,
        name: cleanName,
        songIds: itemIds,
        durationType: 'permanent',
        commonKey: forLyrics ? '' : (m.commonKey || ''),
        expiresAt: null,
        createdAt: now
      });
      createdMedleys += 1;
    }
  });

  saveState();
  closeAllTransientUi();
  renderSidebarHeaderAndFolders();
  renderActiveModeList();
  renderHubCounters();
  showToast(`${createdMedleys} Medley(s) de ${store.itemLabel} importados${createdItems ? ` y ${createdItems} nuevas creadas` : ''}.`, 'success');
}

function renderVisualPlacer() {
  const wrap = document.getElementById('visualPlacerWords');
  const diatWrap = document.getElementById('placerDiatonicBar');
  const ta = document.getElementById('editorContentTextarea');
  if (!wrap || !ta) return;

  const editorModal = document.getElementById('editorModal');
  const prevWrapScrollTop = wrap.scrollTop;
  const prevWrapScrollLeft = wrap.scrollLeft;
  const prevModalScrollTop = editorModal ? editorModal.scrollTop : 0;
  const prevHeight = wrap.getBoundingClientRect().height;
  if (prevHeight > 0) wrap.style.minHeight = `${Math.ceil(prevHeight)}px`;

  if (diatWrap) {
    const keyVal = document.getElementById('editorKeyInput')?.value.trim() || detectKey(ta.value) || 'C';
    const diat = getDiatonicChords(keyVal, state.notation);
    const activeC = document.getElementById('placerActiveChordInput')?.value.trim() || 'C';
    diatWrap.innerHTML = diat.map((d) => `
      <button type="button" data-action="placer-pick-chord" data-chord="${escapeHtml(d.chord)}" class="rounded-lg border px-2.5 py-1 font-mono text-xs font-bold ${activeC === d.chord ? 'is-active-tab' : 'studio-btn'}">${escapeHtml(d.chord)}</button>`).join('');
  }

  // Medir ancho exacto de un carácter monoespaciado (idéntico al lyricLayer: text-sm font-bold)
  const probe = document.createElement('span');
  probe.className = 'font-mono text-sm font-bold invisible absolute';
  probe.style.fontVariantLigatures = 'none';
  probe.textContent = 'MMMMMMMMMM';
  wrap.appendChild(probe);
  const measuredW = probe.getBoundingClientRect().width / 10;
  const charW = measuredW > 2 ? measuredW : 8.4;
  wrap.removeChild(probe);

  const frag = document.createDocumentFragment();
  const rows = parseTextToPlacerRows(ta.value);
  rows.forEach((row, rowIdx) => {
    if (row.kind === 'empty') {
      const gap = document.createElement('div');
      gap.className = 'h-2';
      frag.appendChild(gap);
      return;
    }
    if (row.kind === 'section') {
      const sec = document.createElement('div');
      sec.className = 'text-[11px] font-bold uppercase tracking-wider studio-muted pt-1.5 px-2';
      sec.textContent = row.text;
      frag.appendChild(sec);
      return;
    }

    const hasChords = row.chords.length > 0;
    const rowEl = document.createElement('div');
    rowEl.className = `placer-row ${hasChords ? 'has-chords' : 'has-no-chords'}`;

    const chordLayer = document.createElement('div');
    chordLayer.className = 'placer-chord-track font-mono text-sm font-bold';
    const maxColEnd = row.chords.reduce((mx, c) => Math.max(mx, c.col + c.chord.length + 2), row.text.length + 6);
    chordLayer.style.minWidth = `${maxColEnd * charW}px`;

    if (hasChords) {
      row.chords.forEach((c, cIdx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'placer-chord-btn';
        btn.textContent = c.chord;
        btn.title = `Quitar ${c.chord}`;
        btn.style.left = `${c.col * charW}px`;
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          pushEditorUndo();
          const curRows = parseTextToPlacerRows(ta.value);
          if (curRows[rowIdx] && curRows[rowIdx].chords) {
            curRows[rowIdx].chords.splice(cIdx, 1);
            ta.value = serializePlacerRowsToText(curRows);
            renderVisualPlacer();
          }
        });
        chordLayer.appendChild(btn);
      });
    }

    const lyricLayer = document.createElement('div');
    lyricLayer.className = 'placer-lyric-track font-mono text-sm font-bold';
    lyricLayer.textContent = row.text;

    const cursorIndicator = document.createElement('div');
    cursorIndicator.className = 'placer-cursor-bar hidden';
    cursorIndicator.innerHTML = '<div class="placer-cursor-badge" data-float-chord></div><div class="placer-cursor-line"></div>';

    rowEl.appendChild(chordLayer);
    rowEl.appendChild(lyricLayer);
    rowEl.appendChild(cursorIndicator);

    let activeCol = 0;
    const updateCursor = (clientX) => {
      const rect = lyricLayer.getBoundingClientRect();
      const relX = Math.max(0, clientX - rect.left);
      activeCol = Math.max(0, Math.min(row.text.length + 4, Math.round(relX / charW)));
      const chordVal = (document.getElementById('placerActiveChordInput')?.value || 'G').trim() || 'G';
      const badge = cursorIndicator.querySelector('[data-float-chord]');
      if (badge) badge.textContent = chordVal;
      cursorIndicator.style.left = `${lyricLayer.offsetLeft + activeCol * charW}px`;
      cursorIndicator.classList.remove('hidden');
    };

    rowEl.addEventListener('pointermove', (e) => updateCursor(e.clientX));
    rowEl.addEventListener('pointerenter', (e) => updateCursor(e.clientX));
    rowEl.addEventListener('pointerleave', () => cursorIndicator.classList.add('hidden'));
    rowEl.addEventListener('click', (e) => {
      updateCursor(e.clientX);
      const chordVal = (document.getElementById('placerActiveChordInput')?.value || 'G').trim();
      if (!parseChord(chordVal)) {
        showToast('Escribe un acorde válido (ej: G, Am7, C/E).', 'warning');
        return;
      }
      pushEditorUndo();
      const curRows = parseTextToPlacerRows(ta.value);
      if (curRows[rowIdx] && curRows[rowIdx].kind === 'lyric') {
        const existingIdx = curRows[rowIdx].chords.findIndex((c) => Math.abs(c.col - activeCol) <= 1);
        if (existingIdx >= 0) curRows[rowIdx].chords[existingIdx] = { col: activeCol, chord: chordVal };
        else curRows[rowIdx].chords.push({ col: activeCol, chord: chordVal });
        curRows[rowIdx].chords.sort((a, b) => a.col - b.col);
        ta.value = serializePlacerRowsToText(curRows);
        renderVisualPlacer();
      }
    });

    frag.appendChild(rowEl);
  });

  wrap.replaceChildren(frag);
  wrap.scrollTop = prevWrapScrollTop;
  wrap.scrollLeft = prevWrapScrollLeft;
  if (editorModal) editorModal.scrollTop = prevModalScrollTop;
  wrap.style.minHeight = '';
  requestAnimationFrame(() => {
    wrap.scrollTop = prevWrapScrollTop;
    wrap.scrollLeft = prevWrapScrollLeft;
    if (editorModal) editorModal.scrollTop = prevModalScrollTop;
  });
}

function saveEditorRecord({ addAnother = false, duplicateResolution = null } = {}) {
  const type = document.getElementById('editorItemType').value;
  const idInput = document.getElementById('editorItemId');
  let existingId = idInput.value.trim();
  const linkedLyricId = idInput.dataset.linkedLyricId || '';
  const title = document.getElementById('editorTitleInput').value.trim();
  const key = document.getElementById('editorKeyInput').value.trim();
  const bpm = Number(document.getElementById('editorBpmInput').value) || 0;
  const sourceType = document.getElementById('editorSourceType')?.value || 'none';
  const sourceNumber = document.getElementById('editorSourceNumber')?.value.trim() || '';
  const folderId = document.getElementById('editorFolderSelect').value;
  const rawContent = document.getElementById('editorContentTextarea').value.replace(/\r\n/g, '\n').trimEnd();

  if (!title || !rawContent.trim()) { showToast('Completa el título y el contenido.', 'warning'); return; }

  if (type === 'song' && !existingId && !duplicateResolution) {
    const dup = state.songs.find((s) => s.title.toLowerCase() === title.toLowerCase());
    if (dup) {
      runtime.pendingDuplicatePayload = { addAnother, dupId: dup.id };
      const bar = document.getElementById('duplicateWarningBar');
      bar?.classList.remove('hidden');
      bar?.classList.add('flex');
      return;
    }
  }
  if (duplicateResolution === 'replace' && runtime.pendingDuplicatePayload?.dupId) {
    existingId = runtime.pendingDuplicatePayload.dupId;
  }
  runtime.pendingDuplicatePayload = null;
  document.getElementById('duplicateWarningBar')?.classList.add('hidden');

  const now = Date.now();
  if (type === 'song') {
    const inferredKey = key || detectKey(rawContent);
    if (existingId) {
      const song = state.songs.find((s) => s.id === existingId);
      if (song) Object.assign(song, { title, key: inferredKey, bpm: bpm || song.bpm, sourceType, sourceNumber, folderId, content: rawContent, updatedAt: now });
    } else {
      const newSong = { id: `song-${now}`, title, artist: '', key: inferredKey, bpm: bpm || 96, sourceType, sourceNumber, transpose: 0, favorite: false, folderId, linkedLyricId, source: 'manual', createdAt: now, updatedAt: now, content: rawContent };
      state.songs.unshift(newSong);
      state.activeSongId = newSong.id;
      registerRecentOpen('songs', newSong.id);
    }
    localStorage.removeItem(DRAFT_KEY);
    saveState();
    if (addAnother) {
      openItemEditor('song', null);
      showToast('Canción guardada. Lista para añadir otra.', 'success');
    } else {
      closeAllTransientUi();
      switchMode('songs');
      showToast('Canción guardada en Acordes', 'success');
    }
  } else {
    if (existingId) {
      const ly = state.lyrics.find((l) => l.id === existingId);
      if (ly) Object.assign(ly, { title, sourceType, sourceNumber, folderId, content: rawContent, updatedAt: now });
    } else {
      const newLy = { id: `lyric-${now}`, title, artist: '', sourceType, sourceNumber, favorite: false, folderId, source: 'manual', createdAt: now, updatedAt: now, content: rawContent };
      state.lyrics.unshift(newLy);
      state.activeLyricId = newLy.id;
      registerRecentOpen('lyrics', newLy.id);
    }
    saveState();
    if (addAnother) {
      openItemEditor('lyric', null);
      showToast('Letra guardada. Lista para añadir otra.', 'success');
    } else {
      closeAllTransientUi();
      switchMode('lyrics');
      showToast('Letra guardada', 'success');
    }
  }
  if (state.sessionMode === 'guest' && !state.profile.loggedIn && !state.profile.guestNoticeShown) {
    state.profile.guestNoticeShown = true;
    saveState({ skipCloudSchedule: true });
    setTimeout(() => {
      showToast('Modo Invitado: tus datos se guardan solo en este dispositivo. Puedes crear una cuenta en Perfil cuando quieras.', 'info');
    }, 600);
  }
}

function renderBulkQueue() {
  const wrap = document.getElementById('bulkQueueWrap');
  const listEl = document.getElementById('bulkQueueList');
  const countEl = document.getElementById('bulkQueueCount');
  if (!wrap || !listEl) return;
  if (!runtime.bulkQueue.length) {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  if (countEl) countEl.textContent = `${runtime.bulkQueue.length} ${runtime.bulkQueue.length === 1 ? 'canción lista' : 'canciones listas'} para revisar y editar`;
  listEl.innerHTML = runtime.bulkQueue.map((item, idx) => `
    <div class="rounded-xl border p-2.5 studio-sheet space-y-2">
      <div class="grid grid-cols-12 gap-1.5 items-center">
        <input type="text" data-bulk-idx="${idx}" data-bulk-field="title" value="${escapeHtml(item.title)}" placeholder="Título" class="col-span-5 rounded-lg border px-2 py-1 text-xs font-semibold studio-input" />
        <input type="text" data-bulk-idx="${idx}" data-bulk-field="key" value="${escapeHtml(item.key)}" placeholder="Tono" class="col-span-2 rounded-lg border px-2 py-1 text-xs font-mono studio-input" />
        <select data-bulk-idx="${idx}" data-bulk-field="sourceType" class="col-span-3 rounded-lg border px-1.5 py-1 text-xs studio-input">
          <option value="none" ${item.sourceType === 'none' ? 'selected' : ''}>Ninguna</option>
          <option value="himnario" ${item.sourceType === 'himnario' ? 'selected' : ''}>Himnario</option>
          <option value="canticos" ${item.sourceType === 'canticos' ? 'selected' : ''}>Cánticos</option>
        </select>
        <input type="text" data-bulk-idx="${idx}" data-bulk-field="sourceNumber" value="${escapeHtml(item.sourceNumber || '')}" placeholder="N°" class="col-span-2 rounded-lg border px-2 py-1 text-xs studio-input" />
      </div>
      <div class="flex items-center justify-between gap-2">
        <span class="text-[10px] studio-muted truncate">${item.content.split('\n').length} líneas</span>
        <div class="flex items-center gap-1">
          <button type="button" data-action="bulk-edit-single" data-idx="${idx}" class="rounded-lg border px-2 py-0.5 text-[11px] font-semibold studio-btn">Editar detalle</button>
          <button type="button" data-action="bulk-save-one" data-idx="${idx}" class="rounded-lg bg-emerald-700 px-2 py-0.5 text-[11px] font-semibold text-white">Guardar</button>
          <button type="button" data-action="bulk-remove-one" data-idx="${idx}" class="rounded-lg border px-1.5 py-0.5 text-[11px] text-red-600 studio-btn">✕</button>
        </div>
      </div>
    </div>`).join('');
}

function importBulkSongsFromText() {
  const raw = document.getElementById('bulkTextInput')?.value.trim();
  if (!raw) { showToast('Pega al menos una canción separada por ===', 'warning'); return; }
  const blocks = raw.split(/\n===\n|\r\n===\r\n/).map((b) => b.trim()).filter(Boolean);
  for (const block of blocks) {
    const lines = block.split('\n');
    const title = cleanTitleFromFilename(lines[0] || 'Sin título');
    const content = lines.slice(1).join('\n').trim() || block;
    runtime.bulkQueue.push({
      title,
      key: detectKey(content) || 'C',
      sourceType: 'none',
      sourceNumber: '',
      content
    });
  }
  document.getElementById('bulkTextInput').value = '';
  renderBulkQueue();
  showToast(`${blocks.length} canciones enviadas a la cola editable`, 'success');
}

async function handleBulkFilesSelected(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  let added = 0;
  for (const file of files) {
    try {
      const res = await readAnyMusicalFile(file);
      const items = Array.isArray(res) ? res : (res ? [res] : []);
      for (const it of items) {
        const text = (it.content || it.text || '').trim();
        if (!text) continue;
        runtime.bulkQueue.push({
          title: cleanTitleFromFilename(it.title || file.name),
          key: it.key || detectKey(text) || 'C',
          bpm: it.bpm || 96,
          sourceType: 'none',
          sourceNumber: '',
          folderPath: it.folderPath || '',
          content: text
        });
        added++;
      }
    } catch {
      try {
        const txt = await file.text();
        if (txt.trim()) {
          runtime.bulkQueue.push({
            title: cleanTitleFromFilename(file.name),
            key: detectKey(txt) || 'C',
            sourceType: 'none',
            sourceNumber: '',
            content: txt.trim()
          });
          added++;
        }
      } catch {}
    }
  }
  renderBulkQueue();
  showToast(added ? `${added} archivo(s) listos en la cola editable` : 'No se pudo extraer texto de los archivos', added ? 'success' : 'warning');
}

// ============================================================================
// PAPELERA, RESPALDO JSON/TXT, COMPARTIR QR Y DIAGNÓSTICO
// ============================================================================
async function moveActiveItemToTrash(itemType) {
  if (state.stageLocked) return;
  const map = { song: ['songs', 'activeSongId', 'canción'], score: ['scores', 'activeScoreId', 'partitura'], lyric: ['lyrics', 'activeLyricId', 'letra'] };
  const [listKey, activeKey, label] = map[itemType];
  const item = state[listKey].find((x) => x.id === state[activeKey]);
  if (!item) return;
  if (!(await askConfirm('Enviar a la papelera', `¿Mover "${item.title}" a la papelera?`, 'Mover'))) return;
  state[listKey] = state[listKey].filter((x) => x.id !== item.id);
  state.deletedIds = state.deletedIds || {};
  state.deletedIds[item.id] = Date.now();
  state.trash.unshift({ trashId: `trash-${Date.now()}`, itemType, deletedAt: Date.now(), item });
  state[activeKey] = state[listKey][0]?.id || null;
  saveState();
  renderSidebarHeaderAndFolders();
  renderActiveModeList();
  if (itemType === 'song') renderSongViewer();
  if (itemType === 'score') renderScoreViewer();
  if (itemType === 'lyric') renderLyricViewer();
  showToast(`La ${label} se movió a la papelera`);
}

function renderTrashList() {
  const wrap = document.getElementById('trashListContainer');
  if (!wrap) return;
  if (state.trash.length === 0) { wrap.innerHTML = '<p class="studio-muted py-2">La papelera está limpia.</p>'; return; }
  const badgeLabels = { song: 'Acordes', score: 'Partitura', lyric: 'Letra' };
  wrap.innerHTML = state.trash.map((entry) => `
    <div class="flex items-center justify-between gap-2 rounded-xl border px-3 py-2">
      <div class="min-w-0"><span class="font-semibold truncate block">${escapeHtml(entry.item?.title || 'Sin título')}</span><span class="text-[10px] studio-muted">${badgeLabels[entry.itemType] || entry.itemType}</span></div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" data-action="restore-trash-item" data-trash-id="${escapeHtml(entry.trashId)}" class="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white">Restaurar</button>
        <button type="button" data-action="purge-trash-item" data-trash-id="${escapeHtml(entry.trashId)}" class="rounded-lg border px-2 py-1 text-[11px] text-red-600 studio-btn">Eliminar</button>
      </div>
    </div>`).join('');
}

function renderTenColorPalette() {
  const grid = document.getElementById('tenColorPaletteGrid');
  if (!grid) return;
  grid.innerHTML = state.chordColors.map((hex, idx) => `
    <div class="flex flex-col items-center gap-1">
      <button type="button" data-action="select-chord-color" data-color="${escapeHtml(hex)}" style="background-color:${escapeHtml(hex)}" class="h-8 w-full rounded-lg border-2 ${state.activeChordColor === hex ? 'border-amber-400 shadow-md' : 'border-transparent'}" title="Color principal ${idx + 1}"></button>
      <input type="color" data-color-idx="${idx}" value="${escapeHtml(hex)}" class="h-5 w-full cursor-pointer rounded border-none" aria-label="Personalizar color ${idx + 1}" />
    </div>`).join('');
}

function renderBackgroundThemesGrid() {
  const grid = document.getElementById('bgThemesGrid');
  if (!grid) return;
  const accent = state.activeChordColor || DEFAULT_TEN_COLORS[0];
  grid.innerHTML = BACKGROUND_THEMES.map((t) => {
    const selected = state.theme === t.id;
    return `
      <button type="button" data-action="select-bg-theme" data-bg-theme="${t.id}" class="preview-choice-card ${selected ? 'is-selected' : ''}">
        <div class="preview-mini-box" style="background-color:${t.bg};">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
            <span class="preview-mini-bar" style="background-color:${accent};width:40%;"></span>
            <span style="width:6px;height:6px;border-radius:999px;background-color:${t.ink};opacity:0.4;"></span>
          </div>
          <div style="background-color:${t.sheet};border-radius:4px;padding:3px 4px;display:flex;flex-direction:column;gap:2px;">
            <span class="preview-mini-line" style="background-color:${t.ink};width:75%;"></span>
            <span class="preview-mini-line" style="background-color:${t.ink};width:48%;"></span>
          </div>
        </div>
        <span class="text-[11px] font-semibold truncate">${escapeHtml(t.name)}</span>
      </button>`;
  }).join('');
}

function renderSheetFormatsGrid() {
  const grid = document.getElementById('sheetFormatsGrid');
  if (!grid) return;
  const accent = state.activeChordColor || DEFAULT_TEN_COLORS[0];
  grid.innerHTML = SHEET_FORMATS.map((s) => {
    const selected = state.sheetStyle === s.id;
    const bgImg = s.pattern && s.pattern !== 'none' ? `background-image:${s.pattern};` : '';
    const bgSize = s.bgSize ? `background-size:${s.bgSize};` : '';
    return `
      <button type="button" data-action="select-sheet-format" data-sheet-format="${s.id}" class="preview-choice-card ${selected ? 'is-selected' : ''}">
        <div class="preview-mini-box" style="background-color:${s.bg};${bgImg}${bgSize}">
          <span class="preview-mini-bar" style="background-color:${accent};width:34%;"></span>
          <div class="preview-mini-lines">
            <span class="preview-mini-line" style="background-color:${s.ink};width:82%;"></span>
            <span class="preview-mini-line" style="background-color:${s.ink};width:60%;"></span>
          </div>
        </div>
        <span class="text-[11px] font-semibold truncate">${escapeHtml(s.name)}</span>
      </button>`;
  }).join('');
}

let currentProfileAuthMode = 'login';

function setProfileAuthMode(mode) {
  currentProfileAuthMode = mode === 'register' ? 'register' : 'login';
  document.getElementById('authNameRow')?.classList.toggle('hidden', currentProfileAuthMode !== 'register');
  document.getElementById('authModeLoginBtn')?.classList.toggle('is-active-tab', currentProfileAuthMode === 'login');
  document.getElementById('authModeRegisterBtn')?.classList.toggle('is-active-tab', currentProfileAuthMode === 'register');
  const submitBtn = document.getElementById('authSubmitBtn');
  if (submitBtn) submitBtn.textContent = currentProfileAuthMode === 'register' ? 'Crear cuenta' : 'Entrar a mi cuenta';
}

function getProfileInitials(name = '') {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'AD';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function renderAvatarIntoElement(el, profile) {
  if (!el) return;
  const p = profile || state.profile;
  if (p.avatarDataUrl) {
    el.innerHTML = `<img src="${escapeHtml(p.avatarDataUrl)}" alt="Avatar" class="h-full w-full rounded-full object-cover" />`;
    return;
  }
  if (p.loggedIn && p.name) {
    el.innerHTML = `<span>${escapeHtml(getProfileInitials(p.name))}</span>`;
    return;
  }
  const iconName = p.avatarIcon || 'music';
  el.innerHTML = `<i data-lucide="${escapeHtml(iconName)}" class="h-4 w-4"></i>`;
}

function updateHeaderProfileBadge() {
  const badge = document.getElementById('headerAvatarBadge');
  const label = document.getElementById('headerProfileLabel');
  const p = state.profile;
  if (badge) renderAvatarIntoElement(badge, p);
  if (label) {
    label.textContent = p.loggedIn ? (p.name || p.email?.split('@')[0] || 'Cuenta') : (p.name || 'Invitado');
  }
  refreshAllLucideIcons();
}

function registerCurrentDeviceInState() {
  const label = detectDeviceLabel();
  const list = Array.isArray(state.connectedDevices) ? [...state.connectedDevices] : [];
  const now = Date.now();
  const idx = list.findIndex((d) => d.label === label);
  const entry = { label, lastSeenAt: now };
  if (idx >= 0) list[idx] = entry;
  else list.unshift(entry);
  state.connectedDevices = list.slice(0, 6);
}

function renderConnectedDevicesUi() {
  const wrap = document.getElementById('connectedDevicesList');
  const lastDevEl = document.getElementById('lastSyncDeviceBadge');
  if (lastDevEl) {
    lastDevEl.textContent = runtime.lastSyncDeviceText || (state.cloud.lastSyncedAt ? new Date(state.cloud.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—');
  }
  if (!wrap) return;
  if (!state.profile.loggedIn) {
    wrap.textContent = 'Inicia sesión para ver tus dispositivos conectados.';
    return;
  }
  const curLabel = detectDeviceLabel();
  const list = Array.isArray(state.connectedDevices) && state.connectedDevices.length
    ? state.connectedDevices
    : [{ label: curLabel, lastSeenAt: Date.now() }];
  wrap.innerHTML = list.map((d) => {
    const mins = Math.max(0, Math.floor((Date.now() - (d.lastSeenAt || 0)) / 60000));
    const when = mins < 2 ? 'Activo ahora' : (mins < 60 ? `Hace ${mins} min` : `Hace ${Math.floor(mins / 60)} h`);
    return `<div class="flex items-center justify-between gap-2">
      <span>${escapeHtml(d.label)}${d.label === curLabel ? ' (este equipo)' : ''}</span>
      <span class="${mins < 3 ? 'text-emerald-600 font-semibold' : ''}">${when}</span>
    </div>`;
  }).join('');
}

function updateLiveSyncHeaderPill(rtStatus = '') {
  const dot = document.getElementById('liveSyncDot');
  const txt = document.getElementById('liveSyncText');
  if (!dot || !txt) return;
  if (!state.profile.loggedIn || state.sessionMode !== 'cloud') {
    dot.className = 'h-2 w-2 rounded-full bg-stone-400';
    txt.textContent = 'Local';
    return;
  }
  if (navigator.onLine === false || rtStatus === 'offline') {
    dot.className = 'h-2 w-2 rounded-full bg-red-500';
    txt.textContent = 'Sin conexión';
    return;
  }
  if (state.cloud.syncStatus === 'pending' || rtStatus === 'connecting') {
    dot.className = 'h-2 w-2 rounded-full bg-amber-500 animate-pulse';
    txt.textContent = 'Sincronizando...';
    return;
  }
  const devNote = runtime.lastSyncDeviceText ? ` · ${runtime.lastSyncDeviceText}` : '';
  dot.className = 'h-2 w-2 rounded-full bg-emerald-500';
  txt.textContent = rtStatus === 'live' ? `En vivo${devNote}` : `Sincronizado${devNote}`;
}

function updateSyncStatusBadges() {
  const status = state.cloud.syncStatus || 'local';
  const lastAt = state.cloud.lastSyncedAt ? new Date(state.cloud.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
  const pill = document.getElementById('profileSyncPill');
  const badge = document.getElementById('cloudSyncStatusBadge');

  let text = 'Solo local';
  let cls = 'border-stone-500/30 bg-stone-500/10 text-stone-400';
  if (state.sessionMode === 'cloud' && state.profile.loggedIn) {
    if (status === 'synced') {
      const origin = runtime.lastSyncDeviceText ? ` · ${runtime.lastSyncDeviceText}` : '';
      text = lastAt ? `Sincronizado ${lastAt}${origin}` : `Sincronizado${origin}`;
      cls = 'border-emerald-500/40 bg-emerald-500/15 text-emerald-500';
    } else if (status === 'pending') {
      text = 'Sincronizando...';
      cls = 'border-amber-500/40 bg-amber-500/15 text-amber-500';
    } else if (status === 'error') {
      text = 'Error al sincronizar';
      cls = 'border-red-500/40 bg-red-500/15 text-red-400';
    } else {
      text = 'Nube lista';
      cls = 'border-emerald-500/40 bg-emerald-500/15 text-emerald-500';
    }
  }
  if (pill) {
    pill.textContent = text;
    pill.className = `rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${cls}`;
  }
  if (badge) {
    badge.textContent = text;
    badge.className = `rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${cls}`;
  }
  updateLiveSyncHeaderPill(runtime.realtimeClient?.getStatus?.() || '');
  renderConnectedDevicesUi();
}

async function estimateTotalStoragePercent() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      if (est && est.quota) {
        const pct = Math.min(100, Math.max(1, Math.round(((est.usage || 0) / est.quota) * 100)));
        return pct;
      }
    }
  } catch {}
  let bytes = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i) || '';
    bytes += (k.length + (localStorage.getItem(k) || '').length) * 2;
  }
  return Math.min(100, Math.max(1, Math.round((bytes / (5 * 1024 * 1024)) * 100)));
}

function renderAccountSwitcher() {
  const sel = document.getElementById('accountSwitcherSelect');
  if (!sel) return;
  const list = loadAccountsRegistry();
  const activeId = getActiveAccountId();
  sel.innerHTML = list.map((acc) => {
    const tag = acc.type === 'cloud' ? 'Nube' : 'Local';
    return `<option value="${escapeHtml(acc.id)}" ${acc.id === activeId ? 'selected' : ''}>${escapeHtml(acc.label || acc.name || 'Perfil')} (${tag})</option>`;
  }).join('');
}

function renderProfileModal() {
  const p = state.profile;
  const loggedIn = Boolean(p.loggedIn);
  const nameEl = document.getElementById('activeUserDisplay');
  const emailEl = document.getElementById('activeUserEmail');
  if (nameEl) nameEl.textContent = loggedIn ? (p.name || 'Músico') : (p.name || 'Invitado (Local)');
  if (emailEl) emailEl.textContent = loggedIn ? (p.email || 'Cuenta conectada en la nube') : 'Guardado solo en este dispositivo';

  renderAvatarIntoElement(document.getElementById('profileAvatarPreview'), p);
  document.getElementById('profileLogoutBtn')?.classList.toggle('hidden', !loggedIn);
  document.getElementById('authProfileSection')?.classList.toggle('hidden', !loggedIn);
  document.getElementById('authGuestSection')?.classList.toggle('hidden', loggedIn);

  const hasLocalItems = state.songs.length + state.scores.length + state.lyrics.length > 0;
  document.getElementById('migrateLocalBanner')?.classList.toggle('hidden', loggedIn || !hasLocalItems);

  const sSongs = document.getElementById('profStatSongs');
  const sScores = document.getElementById('profStatScores');
  const sLyrics = document.getElementById('profStatLyrics');
  const sPct = document.getElementById('profStatStoragePct');
  if (sSongs) sSongs.textContent = String(state.songs.length);
  if (sScores) sScores.textContent = String(state.scores.length);
  if (sLyrics) sLyrics.textContent = String(state.lyrics.length);
  if (sPct) {
    estimateTotalStoragePercent().then((pct) => {
      sPct.textContent = `${pct}%`;
    });
  }

  // Estadísticas visuales: tonalidades más usadas + medleys
  const keyCounts = {};
  for (const s of state.songs) {
    const k = getEffectiveSongKey(s);
    if (k && k !== '—') keyCounts[k] = (keyCounts[k] || 0) + 1;
  }
  const topKeys = Object.entries(keyCounts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, c]) => `${k} (${c})`);
  const topKeysEl = document.getElementById('profTopKeysLabel');
  const medCountEl = document.getElementById('profMedleysCountLabel');
  if (topKeysEl) topKeysEl.textContent = topKeys.length ? `Tonos frecuentes: ${topKeys.join(' · ')}` : 'Tonos frecuentes: —';
  if (medCountEl) medCountEl.textContent = `Medleys: ${state.medleys.length}`;

  // Selector rápido de íconos musicales
  const iconWrap = document.getElementById('profileIconChoices');
  if (iconWrap) {
    const icons = ['music', 'disc-3', 'guitar', 'mic-2', 'headphones', 'sparkles'];
    iconWrap.innerHTML = icons.map((ic) => `
      <button type="button" data-action="pick-profile-icon" data-icon="${ic}"
        class="h-8 w-8 rounded-lg border flex items-center justify-center transition-colors ${p.avatarIcon === ic && !p.avatarDataUrl ? 'border-emerald-500 bg-emerald-500/15 text-emerald-500' : 'studio-border hover:bg-stone-500/10'}"
        title="${ic}">
        <i data-lucide="${ic}" class="h-4 w-4"></i>
      </button>
    `).join('');
  }

  renderAccountSwitcher();
  updateSyncStatusBadges();

  const codeIn = document.getElementById('myProfileCodeInput');
  if (codeIn) codeIn.value = p.profileCode || generateProfileCode(p.name || 'LOCAL');

  const nIn = document.getElementById('profileNameInput');
  if (nIn) nIn.value = p.name || '';
  const uIn = document.getElementById('profileUsernameInput');
  if (uIn) uIn.value = p.username || '';
  const srchChk = document.getElementById('profileSearchableChk');
  if (srchChk) srchChk.checked = p.searchable !== false;
  const presChk = document.getElementById('profilePresenceChk');
  if (presChk) presChk.checked = p.showPresence !== false;
  renderConnectedDevicesUi();
  if (loggedIn) {
    const eIn = document.getElementById('profileEmailInput');
    if (eIn) eIn.value = p.email || '';
  }

  const notSel = document.getElementById('prefNotationSelect');
  const accSel = document.getElementById('prefAccidentalSelect');
  const simpSel = document.getElementById('prefSimplifyLevelSelect');
  const fsIn = document.getElementById('prefFontSizeInput');
  const scIn = document.getElementById('prefScrollSpeedInput');
  const volIn = document.getElementById('prefPianoVolumeInput');
  const audChk = document.getElementById('prefPianoAudioChk');
  const remSel = document.getElementById('backupReminderDaysSelect');
  const reqLoginChk = document.getElementById('requireLoginOnBootChk');

  if (notSel) notSel.value = state.notation || 'american';
  if (accSel) accSel.value = state.accidentalPref || 'auto';
  if (simpSel) simpSel.value = String(p.simplifyLevel ?? (state.simplifyChords ? 1 : 0));
  if (fsIn) fsIn.value = String(state.fontSize || 17);
  if (scIn) scIn.value = String(state.scrollSpeed || 2);
  if (volIn) volIn.value = String(Math.round((p.pianoVolume ?? 0.8) * 100));
  if (audChk) audChk.checked = p.pianoAudioEnabled !== false;
  if (remSel) remSel.value = String(p.backupReminderDays ?? 7);
  if (reqLoginChk) reqLoginChk.checked = Boolean(p.requireLoginOnBoot);

  const sbUrl = document.getElementById('supabaseUrlInput');
  const sbKey = document.getElementById('supabaseKeyInput');
  const sbProf = document.getElementById('supabaseProfileInput');
  const gemKey = document.getElementById('customGeminiKeyInput');
  if (sbUrl) sbUrl.value = state.cloud.supabaseUrl || '';
  if (sbKey) sbKey.value = state.cloud.supabaseKey || '';
  if (sbProf) sbProf.value = state.cloud.profileId || 'atril-principal';
  if (gemKey) gemKey.value = state.cloud.geminiApiKey || '';

  refreshAllLucideIcons();
}

function populateSharedItemSelect() {
  const catSel = document.getElementById('sharedCategorySelect');
  const itemSel = document.getElementById('sharedItemSelect');
  const wrap = document.getElementById('sharedItemSelectWrap');
  if (!catSel || !itemSel) return;
  const cat = catSel.value;
  if (cat === 'batch') {
    wrap?.classList.add('hidden');
    return;
  }
  wrap?.classList.remove('hidden');
  const list = cat === 'song' ? state.songs : cat === 'score' ? state.scores : state.lyrics;
  if (!list.length) {
    itemSel.innerHTML = '<option value="">Sin elementos en esta sección</option>';
    return;
  }
  itemSel.innerHTML = list.map((it) => `<option value="${escapeHtml(it.id)}">${escapeHtml(it.title || 'Sin título')}</option>`).join('');
}

function renderSharedInboxList() {
  const wrap = document.getElementById('sharedInboxList');
  if (!wrap) return;
  if (!state.sharedInbox.length) {
    wrap.innerHTML = '<p class="text-xs studio-muted italic">No hay elementos recibidos todavía.</p>';
    return;
  }
  const labels = { song: 'Acordes', score: 'Partitura', lyric: 'Letra', batch: 'Lote' };
  wrap.innerHTML = state.sharedInbox.map((entry) => `
    <div class="flex items-center justify-between gap-2 rounded-xl border px-3 py-2">
      <div class="min-w-0">
        <span class="font-semibold truncate block">${escapeHtml(entry.title || 'Elemento compartido')}</span>
        <span class="text-[10px] studio-muted">${labels[entry.type] || entry.type} · ${new Date(entry.receivedAt || Date.now()).toLocaleDateString()}</span>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" data-action="open-inbox-item" data-inbox-id="${escapeHtml(entry.id)}" class="rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white">Abrir</button>
        <button type="button" data-action="remove-inbox-item" data-inbox-id="${escapeHtml(entry.id)}" class="rounded-lg border px-2 py-1 text-[11px] text-red-600 studio-btn">✕</button>
      </div>
    </div>`).join('');
}

function renderFrequentContacts() {
  const wrap = document.getElementById('frequentContactsList');
  if (!wrap) return;
  if (!state.frequentContacts.length) {
    wrap.innerHTML = '<span class="text-[11px] studio-muted italic">Aún no hay músicos frecuentes guardados.</span>';
    return;
  }
  wrap.innerHTML = state.frequentContacts.map((c, idx) => `
    <span class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold studio-subpanel">
      <span>${escapeHtml(c)}</span>
      <button type="button" data-action="remove-frequent-contact" data-contact-idx="${idx}" class="text-red-600 hover:opacity-75" aria-label="Quitar contacto">×</button>
    </span>`).join('');
}

function renderSharedModal() {
  const routeChk = document.getElementById('inboxRouteFolderChk');
  if (routeChk) routeChk.checked = Boolean(state.inboxRouteFolder);
  populateSharedItemSelect();
  renderSharedInboxList();
  renderFrequentContacts();
}

function importShareCodeText(rawCode) {
  const cleaned = String(rawCode || '').trim().replace(/^(ATRIL-SHARE:|PA-SHARE:)/i, '');
  if (!cleaned) { showToast('Pega un código válido primero.', 'warning'); return; }
  try {
    const decoded = JSON.parse(decodeURIComponent(escape(atob(cleaned))));
    const now = Date.now();
    let importedTitle = 'Elemento compartido';
    let importedType = decoded.type || 'song';
    let targetId = null;

    if (decoded.type === 'song' && decoded.item) {
      targetId = `song-${now}`;
      importedTitle = decoded.item.title || 'Canción compartida';
      state.songs.unshift({ ...decoded.item, id: targetId, source: 'imported', updatedAt: now });
      state.activeSongId = targetId;
      state.sharedInbox.unshift({ id: `inb-${now}`, type: 'song', itemId: targetId, title: importedTitle, receivedAt: now });
      saveState(); applyRootHtmlClasses(); closeAllTransientUi(); switchMode('songs');
      showToast(`Acordes "${importedTitle}" importados`, 'success');
    } else if (decoded.type === 'lyric' && decoded.item) {
      targetId = `lyric-${now}`;
      importedTitle = decoded.item.title || 'Letra compartida';
      state.lyrics.unshift({ ...decoded.item, id: targetId, source: 'imported', updatedAt: now });
      state.activeLyricId = targetId;
      state.sharedInbox.unshift({ id: `inb-${now}`, type: 'lyric', itemId: targetId, title: importedTitle, receivedAt: now });
      saveState(); applyRootHtmlClasses(); closeAllTransientUi(); switchMode('lyrics');
      showToast(`Letra "${importedTitle}" importada`, 'success');
    } else if (decoded.type === 'score' && decoded.item) {
      targetId = `score-${now}`;
      importedTitle = decoded.item.title || 'Partitura compartida';
      state.scores.unshift({ ...decoded.item, id: targetId, source: 'imported', updatedAt: now });
      state.activeScoreId = targetId;
      state.sharedInbox.unshift({ id: `inb-${now}`, type: 'score', itemId: targetId, title: importedTitle, receivedAt: now });
      saveState(); applyRootHtmlClasses(); closeAllTransientUi(); switchMode('scores');
      showToast(`Partitura "${importedTitle}" importada`, 'success');
    } else if (decoded.type === 'batch' && Array.isArray(decoded.songs)) {
      decoded.songs.forEach((sg, i) => state.songs.unshift({ ...sg, id: `song-${now + i}`, source: 'imported' }));
      if (Array.isArray(decoded.lyrics)) {
        decoded.lyrics.forEach((ly, i) => state.lyrics.unshift({ ...ly, id: `lyric-${now + i}`, source: 'imported' }));
      }
      state.sharedInbox.unshift({ id: `inb-${now}`, type: 'batch', title: `Lote (${decoded.songs.length} canciones)`, receivedAt: now });
      saveState(); applyRootHtmlClasses(); closeAllTransientUi(); switchMode('songs');
      showToast(`Lote importado (${decoded.songs.length} canciones)`, 'success');
    } else {
      showToast('Formato de código no reconocido.', 'error');
    }
  } catch {
    showToast('Código inválido o incompleto.', 'error');
  }
}

async function updateStorageDiagnostics() {
  const textEl = document.getElementById('diagStorageText');
  const barEl = document.getElementById('diagStorageBar');
  if (!textEl || !barEl) return;
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      const usedMb = ((est.usage || 0) / (1024 * 1024)).toFixed(2);
      const quotaMb = ((est.quota || 1) / (1024 * 1024)).toFixed(0);
      const pct = Math.min(100, Math.max(3, Math.round(((est.usage || 0) / (est.quota || 1)) * 100)));
      textEl.textContent = `${usedMb} MB / ${quotaMb} MB`;
      barEl.style.width = `${pct}%`;
    } else {
      textEl.textContent = `${(JSON.stringify(state).length / 1024).toFixed(1)} KB (localStorage)`;
    }
  } catch {
    textEl.textContent = 'Disponible offline';
  }
}

function openShareModalWithPayload(payloadObj) {
  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(payloadObj))));
  document.getElementById('shareCodeTextarea').value = encoded;
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(encoded.slice(0, 900))}`;
  document.getElementById('shareQrContainer').innerHTML = `<img src="${qrUrl}" alt="Código QR Atril Digital" width="180" height="180" />`;
  openModalById('shareUserModal');
}

function exportAllLibraryTxt() {
  const parts = state.songs.map((s) => `=== ${s.title} (${s.key || 'C'}) ===\n${s.artist || ''}\n\n${s.content}\n\n`);
  const blob = new Blob([parts.join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `atril-digital-cancionero-${new Date().toISOString().slice(0, 10)}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// ENRUTADOR UNIVERSAL DE ARCHIVOS Y OCR
// ============================================================================
/**
 * Crea o reutiliza carpetas/subcarpetas a partir de una ruta interna de ZIP (ej. "Himnos/Adoración").
 */
function ensureFolderPathForMode(mode, folderPath = '') {
  const parts = String(folderPath || '')
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return '';
  const storeKey = mode === 'lyrics' ? 'lyricFolders' : (mode === 'scores' ? 'scoreFolders' : 'folders');
  if (!Array.isArray(state[storeKey])) state[storeKey] = [];

  let parentId = null;
  for (const name of parts) {
    let found = state[storeKey].find(
      (f) => f.name.toLowerCase() === name.toLowerCase() && (f.parentId || null) === parentId
    );
    if (!found) {
      found = {
        id: `fld-${mode}-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
        name,
        color: '#047857',
        parentId
      };
      state[storeKey].push(found);
    }
    parentId = found.id;
  }
  return parentId || '';
}

async function processIncomingFiles(fileList) {
  if (state.stageLocked) { showToast('Desbloquea el modo Escenario antes de importar.', 'warning'); return; }
  const files = Array.from(fileList || []);
  if (!files.length) return;
  let lastTargetMode = null;

  for (const file of files) {
    try {
      const route = classifyFileRoute(file);
      if (route === 'image') {
        if (state.activeMode === 'scores') {
          await importPdfOrImageToScores(file);
          lastTargetMode = 'scores';
        } else {
          openModalById('ocrModal');
          runtime.pendingOcrFile = file;
          document.getElementById('ocrFileNameLabel').textContent = file.name;
          return;
        }
        continue;
      }
      if (route === 'pdf' && state.activeMode === 'scores') {
        await importPdfOrImageToScores(file);
        lastTargetMode = 'scores';
        continue;
      }
      const parsedItems = await readAnyMusicalFile(file);
      if (route === 'pdf' && (!parsedItems[0]?.content || parsedItems[0].content.trim().length < 20)) {
        await importPdfOrImageToScores(file);
        lastTargetMode = 'scores';
        continue;
      }
      for (const item of parsedItems) {
        const now = Date.now() + Math.floor(Math.random() * 1000);
        if (item.kind === 'score-analysis' || item.kind === 'song') {
          const autoFolderId = item.folderPath ? ensureFolderPathForMode('songs', item.folderPath) : '';
          const newSong = {
            id: `song-${now}`, title: item.title, artist: item.artist || '',
            key: item.key || detectKey(item.content), bpm: item.bpm || item.analysis?.tempo || 96,
            transpose: 0, favorite: false, folderId: autoFolderId, source: item.kind === 'score-analysis' ? 'omr' : 'imported',
            createdAt: now, updatedAt: now, content: item.content
          };
          state.songs.unshift(newSong);
          state.activeSongId = newSong.id;
          registerRecentOpen('songs', newSong.id);
          lastTargetMode = 'songs';
        } else {
          const autoFolderId = item.folderPath ? ensureFolderPathForMode('lyrics', item.folderPath) : '';
          const newLyric = {
            id: `lyric-${now}`, title: item.title, artist: item.artist || '',
            favorite: false, folderId: autoFolderId, source: 'imported', createdAt: now, updatedAt: now,
            content: stripChordsToLyrics(item.content) || item.content
          };
          state.lyrics.unshift(newLyric);
          state.activeLyricId = newLyric.id;
          registerRecentOpen('lyrics', newLyric.id);
          if (!lastTargetMode) lastTargetMode = 'lyrics';
        }
      }
    } catch (err) {
      showToast(`Error en ${file.name}: ${err.message}`, 'error');
    }
  }
  saveState();
  renderHubCounters();
  if (lastTargetMode) switchMode(lastTargetMode);
}

function syncOcrSaveButtons() {
  const ta = document.getElementById('ocrResultTextarea');
  const hasText = Boolean(ta && ta.value.trim());
  for (const id of ['saveOcrLyricBtn', 'saveOcrSongBtn']) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    btn.disabled = !hasText;
    btn.classList.toggle('opacity-40', !hasText);
    btn.classList.toggle('cursor-not-allowed', !hasText);
  }
}

async function executeOcrExtraction() {
  const file = document.getElementById('ocrImageInput').files?.[0] || runtime.pendingOcrFile;
  if (!file) { showToast('Elige primero una imagen.', 'warning'); return; }
  const statusLbl = document.getElementById('ocrStatusLabel');
  statusLbl.textContent = 'Preprocesando imagen...';
  try {
    const res = await runOcrPipeline(file, {
      rotation: Number(document.getElementById('ocrRotationSelect').value) || 0,
      autoDeskew: document.getElementById('ocrAutoDeskewCheck').checked,
      colorMode: document.getElementById('ocrColorModeSelect').value,
      twoColumns: document.getElementById('ocrTwoColumnsCheck').checked,
      onProgress: (pct) => { statusLbl.textContent = `Reconociendo texto... ${pct}%`; }
    });
    document.getElementById('ocrResultTextarea').value = res.text;
    syncOcrSaveButtons();
    statusLbl.textContent = `Completado (deskew: ${res.deskewAngle.toFixed(1)}°).`;
  } catch (err) {
    statusLbl.textContent = err.message || 'Error en OCR';
  }
}

function saveOcrOutputAs(targetKind) {
  const text = document.getElementById('ocrResultTextarea').value.trim();
  if (!text) {
    showToast('Primero selecciona una imagen y extrae texto (o escribe contenido) antes de guardar.', 'warning');
    syncOcrSaveButtons();
    return;
  }
  const file = document.getElementById('ocrImageInput').files?.[0] || runtime.pendingOcrFile;
  const title = file ? cleanTitleFromFilename(file.name) : `OCR ${new Date().toLocaleTimeString('es')}`;
  const now = Date.now();
  if (targetKind === 'song') {
    state.songs.unshift({ id: `song-${now}`, title, artist: 'OCR', key: detectKey(text), bpm: 95, transpose: 0, favorite: false, folderId: '', source: 'imported', createdAt: now, updatedAt: now, content: text });
    state.activeSongId = `song-${now}`;
    registerRecentOpen('songs', state.activeSongId);
    saveState(); closeAllTransientUi(); switchMode('songs');
  } else {
    state.lyrics.unshift({ id: `lyric-${now}`, title, artist: 'OCR', favorite: false, folderId: '', source: 'imported', createdAt: now, updatedAt: now, content: stripChordsToLyrics(text) || text });
    state.activeLyricId = `lyric-${now}`;
    registerRecentOpen('lyrics', state.activeLyricId);
    saveState(); closeAllTransientUi(); switchMode('lyrics');
  }
}

// ============================================================================
// RESPALDO Y SUPABASE
// ============================================================================
function buildLightweightCloudPayload() {
  registerCurrentDeviceInState();
  const lightweightScores = (state.scores || []).map((sc) => ({
    id: sc.id,
    title: sc.title,
    artist: sc.artist || '',
    key: sc.key || 'C',
    timeSignature: sc.timeSignature || '',
    sourceType: sc.sourceType || 'none',
    sourceNumber: sc.sourceNumber || '',
    pageCount: sc.pageCount || 1,
    transpose: sc.transpose || 0,
    favorite: Boolean(sc.favorite),
    folderId: sc.folderId || '',
    source: sc.source || 'imported',
    harmonicSummary: sc.harmonicSummary || '',
    annotations: sc.annotations || {},
    createdAt: sc.createdAt || Date.now(),
    updatedAt: sc.updatedAt || Date.now()
  }));
  return {
    songs: state.songs,
    lyrics: state.lyrics,
    scores: lightweightScores,
    folders: state.folders,
    scoreFolders: state.scoreFolders,
    lyricFolders: state.lyricFolders,
    medleys: state.medleys,
    lyricMedleys: state.lyricMedleys,
    trash: state.trash,
    deletedIds: state.deletedIds || {},
    devices: state.connectedDevices || [],
    lastEditDevice: detectDeviceLabel(),
    frequentContacts: state.frequentContacts,
    privateNotes: state.privateNotes,
    personalTransposes: state.personalTransposes,
    appearance: {
      theme: state.theme,
      sheetStyle: state.sheetStyle,
      activeChordColor: state.activeChordColor,
      chordColors: state.chordColors,
      appIconStyle: state.appIconStyle,
      notation: state.notation,
      accidentalPref: state.accidentalPref,
      lineHeight: state.lineHeight,
      scrollSpeed: state.scrollSpeed
    },
    profileMeta: {
      name: state.profile.name,
      username: state.profile.username || '',
      searchable: state.profile.searchable !== false,
      showPresence: state.profile.showPresence !== false,
      avatarIcon: state.profile.avatarIcon,
      avatarDataUrl: state.profile.avatarDataUrl || '',
      simplifyLevel: state.profile.simplifyLevel ?? 0,
      pianoAudioEnabled: state.profile.pianoAudioEnabled !== false,
      pianoVolume: state.profile.pianoVolume ?? 0.8
    },
    modeUiRecents: {
      songs: state.modeUi?.songs?.recentIds || [],
      lyrics: state.modeUi?.lyrics?.recentIds || []
    }
  };
}

function applyLightweightCloudPayload(payload = {}, mode = 'replace') {
  if (mode === 'replace') {
    const merged = mergeCloudStateByItem(state, payload);
    state.songs = merged.songs;
    state.lyrics = merged.lyrics;
    state.scores = merged.scores;
    state.folders = merged.folders;
    state.scoreFolders = merged.scoreFolders;
    state.lyricFolders = merged.lyricFolders;
    state.medleys = merged.medleys;
    state.lyricMedleys = merged.lyricMedleys;
    state.trash = merged.trash;
    state.deletedIds = merged.deletedIds;
    state.songHistory = merged.songHistory;
    state.frequentContacts = merged.frequentContacts;
    state.privateNotes = merged.privateNotes;
    state.personalTransposes = merged.personalTransposes;
    if (Array.isArray(payload.devices)) {
      state.connectedDevices = payload.devices;
      registerCurrentDeviceInState();
    }
  } else if (mode === 'duplicate') {
    const existingIds = new Set(state.songs.map((s) => s.id));
    for (const s of (payload.songs || [])) {
      if (existingIds.has(s.id)) state.songs.push({ ...s, id: `${s.id}_cloud_${Date.now().toString(36)}`, title: `${s.title} (Nube)` });
      else state.songs.push(s);
    }
    const existingLyIds = new Set(state.lyrics.map((l) => l.id));
    for (const l of (payload.lyrics || [])) {
      if (existingLyIds.has(l.id)) state.lyrics.push({ ...l, id: `${l.id}_cloud_${Date.now().toString(36)}`, title: `${l.title} (Nube)` });
      else state.lyrics.push(l);
    }
    const existingMedIds = new Set(state.medleys.map((m) => m.id));
    for (const m of (payload.medleys || [])) {
      if (!existingMedIds.has(m.id)) state.medleys.push(m);
    }
  }
  if (payload.appearance && typeof payload.appearance === 'object') {
    const a = payload.appearance;
    if (a.theme) state.theme = a.theme;
    if (a.sheetStyle) state.sheetStyle = a.sheetStyle;
    if (a.activeChordColor) state.activeChordColor = a.activeChordColor;
    if (Array.isArray(a.chordColors) && a.chordColors.length === 10) state.chordColors = a.chordColors;
    if (a.appIconStyle) state.appIconStyle = a.appIconStyle;
    if (a.notation) state.notation = a.notation;
    if (a.accidentalPref) state.accidentalPref = a.accidentalPref;
    if (a.lineHeight) state.lineHeight = a.lineHeight;
    if (a.scrollSpeed) state.scrollSpeed = a.scrollSpeed;
  }
  if (payload.profileMeta && typeof payload.profileMeta === 'object') {
    const pm = payload.profileMeta;
    if (pm.name) state.profile.name = pm.name;
    if (typeof pm.username === 'string') state.profile.username = pm.username;
    if (pm.searchable !== undefined) state.profile.searchable = Boolean(pm.searchable);
    if (pm.showPresence !== undefined) state.profile.showPresence = Boolean(pm.showPresence);
    if (pm.avatarIcon) state.profile.avatarIcon = pm.avatarIcon;
    if (typeof pm.avatarDataUrl === 'string') state.profile.avatarDataUrl = pm.avatarDataUrl;
    if (pm.simplifyLevel !== undefined) {
      state.profile.simplifyLevel = pm.simplifyLevel;
      state.simplifyChords = Number(pm.simplifyLevel) >= 1;
    }
    if (pm.pianoAudioEnabled !== undefined) state.profile.pianoAudioEnabled = Boolean(pm.pianoAudioEnabled);
    if (pm.pianoVolume !== undefined) state.profile.pianoVolume = Number(pm.pianoVolume);
  }
}

function getAuthSyncHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (state.cloud.supabaseUrl) headers['x-sb-url'] = state.cloud.supabaseUrl;
  if (state.cloud.supabaseKey) headers['x-sb-key'] = state.cloud.supabaseKey;
  return headers;
}

function getEffectiveCloudRowId() {
  if (state.profile.userId) return `user_${state.profile.userId}`;
  if (state.profile.email) return `email_${state.profile.email.toLowerCase()}`;
  return state.cloud.profileId || 'atril-principal';
}

function scheduleAutoCloudSync() {
  clearTimeout(runtime.autoSyncTimer);
  runtime.autoSyncTimer = setTimeout(() => {
    if (state.sessionMode === 'cloud' && state.profile.loggedIn && navigator.onLine !== false) {
      syncPushToSupabase({ silent: true });
    }
  }, 450);
}

function exportFullBackupJson(silentToast = false) {
  const payload = {
    app: 'Atril Digital',
    version: 3,
    exportedAt: new Date().toISOString(),
    data: {
      songs: state.songs,
      scores: state.scores,
      lyrics: state.lyrics,
      folders: state.folders,
      scoreFolders: state.scoreFolders,
      lyricFolders: state.lyricFolders,
      medleys: state.medleys,
      frequentContacts: state.frequentContacts,
      privateNotes: state.privateNotes,
      personalTransposes: state.personalTransposes
    }
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `atril-digital-respaldo-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  state.profile.lastBackupAt = Date.now();
  saveState({ skipCloudSchedule: true });
  if (!silentToast) showToast('Respaldo .JSON descargado', 'success');
}

// Generador ZIP sin dependencias externas (STORE method) para respaldo completo con partituras
function buildMinimalZipBlob(entries) {
  const encoder = new TextEncoder();
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (u8) => {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, bytes } of entries) {
    const nameU8 = encoder.encode(name);
    const dataU8 = bytes instanceof Uint8Array ? bytes : encoder.encode(String(bytes));
    const crc = crc32(dataU8);
    const lh = new ArrayBuffer(30);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataU8.length, true);
    lv.setUint32(22, dataU8.length, true);
    lv.setUint16(26, nameU8.length, true);
    parts.push(new Uint8Array(lh), nameU8, dataU8);

    const ch = new ArrayBuffer(46);
    const cv = new DataView(ch);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataU8.length, true);
    cv.setUint32(24, dataU8.length, true);
    cv.setUint16(28, nameU8.length, true);
    cv.setUint32(42, offset, true);
    central.push(new Uint8Array(ch), nameU8);
    offset += 30 + nameU8.length + dataU8.length;
  }
  let centralSize = 0;
  for (const c of central) centralSize += c.length;
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(eocd)], { type: 'application/zip' });
}

async function exportFullBackupZip() {
  try {
    showToast('Preparando respaldo .ZIP completo...');
    const entries = [
      {
        name: 'biblioteca.json',
        bytes: JSON.stringify({
          app: 'Atril Digital',
          version: 3,
          exportedAt: new Date().toISOString(),
          data: {
            songs: state.songs, scores: state.scores, lyrics: state.lyrics,
            folders: state.folders, scoreFolders: state.scoreFolders, lyricFolders: state.lyricFolders,
            medleys: state.medleys, frequentContacts: state.frequentContacts,
            privateNotes: state.privateNotes, personalTransposes: state.personalTransposes
          }
        }, null, 2)
      }
    ];
    for (const sc of state.scores) {
      try {
        const pkg = await loadScorePackageFromIdb(sc.id);
        if (pkg && Array.isArray(pkg.pages)) {
          for (let i = 0; i < pkg.pages.length; i++) {
            const p = pkg.pages[i];
            if (p instanceof Blob) {
              entries.push({ name: `partituras/${sc.id}_p${i + 1}.webp`, bytes: new Uint8Array(await p.arrayBuffer()) });
            }
          }
        }
      } catch {}
    }
    const zipBlob = buildMinimalZipBlob(entries);
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `atril-digital-completo-${new Date().toISOString().slice(0, 10)}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    state.profile.lastBackupAt = Date.now();
    saveState({ skipCloudSchedule: true });
    showToast('Respaldo .ZIP completo descargado', 'success');
  } catch (err) {
    showToast(err?.message || 'Error al generar .ZIP', 'error');
  }
}

async function restoreBackupFromJsonFile(file) {
  try {
    const parsed = JSON.parse(await file.text());
    const d = parsed.data || parsed;
    if (!Array.isArray(d.songs) && !Array.isArray(d.lyrics)) throw new Error('Archivo JSON inválido');
    runtime.pendingRestoreData = d;
    const desc = document.getElementById('restoreChoiceDesc');
    if (desc) {
      desc.textContent = `Se encontraron ${(d.songs || []).length} canciones y ${(d.lyrics || []).length} letras. ¿Cómo quieres restaurar?`;
    }
    openModalById('restoreChoiceModal');
  } catch (err) {
    showToast(err?.message || 'No se pudo leer el respaldo', 'error');
  }
}

function applyRestoreChoice(mode = 'merge') {
  const d = runtime.pendingRestoreData;
  if (!d) return;
  if (mode === 'replace') {
    if (Array.isArray(d.songs)) state.songs = d.songs;
    if (Array.isArray(d.scores)) state.scores = d.scores;
    if (Array.isArray(d.lyrics)) state.lyrics = d.lyrics;
    if (Array.isArray(d.folders)) state.folders = d.folders;
    if (Array.isArray(d.scoreFolders)) state.scoreFolders = d.scoreFolders;
    if (Array.isArray(d.lyricFolders)) state.lyricFolders = d.lyricFolders;
    if (Array.isArray(d.medleys)) state.medleys = d.medleys;
    if (d.privateNotes) state.privateNotes = d.privateNotes;
    if (d.personalTransposes) state.personalTransposes = d.personalTransposes;
  } else {
    const songIds = new Set(state.songs.map((s) => s.id));
    for (const s of (d.songs || [])) if (!songIds.has(s.id)) state.songs.push(s);
    const lyricIds = new Set(state.lyrics.map((l) => l.id));
    for (const l of (d.lyrics || [])) if (!lyricIds.has(l.id)) state.lyrics.push(l);
    const medIds = new Set(state.medleys.map((m) => m.id));
    for (const m of (d.medleys || [])) if (!medIds.has(m.id)) state.medleys.push(m);
  }
  runtime.pendingRestoreData = null;
  saveState();
  closeAllTransientUi();
  switchMode(state.activeMode);
  showToast(mode === 'replace' ? 'Biblioteca reemplazada' : 'Respaldo fusionado con tu biblioteca', 'success');
}

function exportSongbookPdf() {
  if (!state.songs.length && !state.lyrics.length) {
    showToast('No hay canciones o letras para exportar.', 'warning');
    return;
  }
  const win = window.open('', '_blank', 'width=900,height=700');
  if (!win) { showToast('Permite ventanas emergentes para imprimir el cancionero.', 'warning'); return; }
  const songsHtml = state.songs.map((s, idx) => `
    <section class="song-page">
      <h2>${idx + 1}. ${escapeHtml(s.title)}</h2>
      <p class="meta">Tono: ${escapeHtml(getEffectiveSongKey(s))} ${s.bpm ? `· ${s.bpm} BPM` : ''}</p>
      <pre>${escapeHtml(s.content || '')}</pre>
    </section>
  `).join('');
  const lyricsHtml = state.lyrics.map((l, idx) => `
    <section class="song-page">
      <h2>L${idx + 1}. ${escapeHtml(l.title)}</h2>
      <pre>${escapeHtml(l.content || '')}</pre>
    </section>
  `).join('');
  win.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Cancionero - Atril Digital</title>
  <style>
    body{font-family:Georgia,serif;color:#1c1917;margin:28px;line-height:1.45}
    h1{font-size:24px;border-bottom:2px solid #047857;padding-bottom:8px}
    .song-page{page-break-inside:avoid;margin-bottom:26px;border-bottom:1px dashed #d6d3d1;padding-bottom:18px}
    h2{font-size:17px;margin:0 0 4px;color:#047857}
    .meta{font-family:sans-serif;font-size:11px;color:#57534e;margin:0 0 10px}
    pre{font-family:ui-monospace,monospace;font-size:12.5px;white-space:pre-wrap;margin:0}
  </style></head><body>
  <h1>Cancionero — ${escapeHtml(state.profile.name || 'Atril Digital')}</h1>
  ${songsHtml}${lyricsHtml}
  <script>setTimeout(()=>window.print(),300);<\/script>
  </body></html>`);
  win.document.close();
}

function saveCloudSettingsFromInputs() {
  state.cloud.supabaseUrl = (document.getElementById('supabaseUrlInput')?.value || '').trim().replace(/\/$/, '');
  state.cloud.supabaseKey = (document.getElementById('supabaseKeyInput')?.value || '').trim();
  state.cloud.profileId = (document.getElementById('supabaseProfileInput')?.value || '').trim() || 'atril-principal';
  state.cloud.geminiApiKey = (document.getElementById('customGeminiKeyInput')?.value || '').trim();
  saveState({ skipCloudSchedule: true });
  showToast('Opciones avanzadas guardadas', 'success');
}

async function syncPushToSupabase(options = {}) {
  const { silent = false } = options;
  const rowId = getEffectiveCloudRowId();
  const payload = buildLightweightCloudPayload();
  try {
    const resp = await fetch('/api/auth-sync', {
      method: 'POST',
      headers: getAuthSyncHeaders(),
      body: JSON.stringify({
        action: 'push',
        rowId,
        accessToken: state.profile.accessToken || '',
        refreshToken: state.profile.refreshToken || '',
        payload
      })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    if (data.newAccessToken) {
      state.profile.accessToken = data.newAccessToken;
      runtime.realtimeClient?.updateToken?.(data.newAccessToken);
    }
    if (data.newRefreshToken) state.profile.refreshToken = data.newRefreshToken;
    state.cloud.syncStatus = 'synced';
    state.cloud.lastSyncedAt = Date.now();
    state.cloud.cloudUpdatedAt = data.updatedAt || new Date().toISOString();
    runtime.lastSyncDeviceText = detectDeviceLabel();
    saveState({ skipCloudSchedule: true });
    runtime.realtimeClient?.sendSyncPing?.({ updatedAt: state.cloud.cloudUpdatedAt, device: detectDeviceLabel() });
    runtime.realtimeClient?.broadcastTabSync?.(payload, state.cloud.cloudUpdatedAt);
    if (!silent) showToast('Sincronizado en la nube', 'success');
  } catch (err) {
    state.cloud.syncStatus = 'error';
    updateSyncStatusBadges();
    if (!silent) showToast(err.message || 'No se pudo sincronizar', 'error');
  }
}

async function syncPullFromSupabase(options = {}) {
  const { silent = false, fromDevice = '' } = options;
  const rowId = getEffectiveCloudRowId();
  try {
    const resp = await fetch('/api/auth-sync', {
      method: 'POST',
      headers: getAuthSyncHeaders(),
      body: JSON.stringify({
        action: 'pull',
        rowId,
        accessToken: state.profile.accessToken || '',
        refreshToken: state.profile.refreshToken || ''
      })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    if (data.newAccessToken) {
      state.profile.accessToken = data.newAccessToken;
      runtime.realtimeClient?.updateToken?.(data.newAccessToken);
    }
    if (data.newRefreshToken) state.profile.refreshToken = data.newRefreshToken;
    if (!data.found || !data.payload) {
      if (data.newAccessToken) saveState({ skipCloudSchedule: true });
      if (!silent) showToast('Tu nube está vacía aún; se subirá tu copia local.', 'info');
      if (state.songs.length || state.lyrics.length) await syncPushToSupabase({ silent: true });
      return;
    }

    const cloudTime = data.updatedAt ? new Date(data.updatedAt).getTime() : 0;
    if (silent && data.updatedAt && data.updatedAt === state.cloud.cloudUpdatedAt) {
      if (data.newAccessToken) saveState({ skipCloudSchedule: true });
      return;
    }

    const preMerge = mergeCloudStateByItem(state, data.payload);
    const hasUnsyncedLocal = (state.cloud.lastLocalEditAt || 0) > (state.cloud.lastSyncedAt || 0) && (state.songs.length > 0 || state.lyrics.length > 0);
    if (hasUnsyncedLocal && preMerge.conflicts.length > 0 && cloudTime && data.updatedAt !== state.cloud.cloudUpdatedAt) {
      runtime.pendingCloudConflict = { payload: data.payload, updatedAt: data.updatedAt };
      const desc = document.getElementById('syncConflictDesc');
      if (desc) {
        const names = preMerge.conflicts.slice(0, 2).map((c) => `"${c.local.title}"`).join(', ');
        desc.textContent = `Ambos dispositivos editaron ${names} sin conexión (${new Date(cloudTime).toLocaleString()}). ¿Qué deseas conservar?`;
      }
      openModalById('syncConflictModal');
      return;
    }

    const mainScrollY = window.scrollY;
    const sheetBodyScroll = document.getElementById('songSheetBody')?.scrollTop || 0;
    const lyricScroll = document.getElementById('lyricSheetBody')?.scrollTop || 0;

    applyLightweightCloudPayload(data.payload, 'replace');
    state.cloud.syncStatus = 'synced';
    state.cloud.lastSyncedAt = Date.now();
    state.cloud.cloudUpdatedAt = data.updatedAt || '';
    const originDev = fromDevice || data.payload?.lastEditDevice || '';
    if (originDev) runtime.lastSyncDeviceText = originDev;
    saveState({ skipCloudSchedule: true });
    applyRootHtmlClasses();
    updateHeaderProfileBadge();
    if (!document.getElementById('profileModal')?.classList.contains('hidden')) {
      renderProfileModal();
    }
    if (!silent) {
      closeAllTransientUi();
      switchMode(state.activeMode);
      showToast('Descargado desde la nube', 'success');
    } else {
      if (state.activeMode === 'hub') renderHubCounters();
      else {
        renderSidebarHeaderAndFolders();
        renderActiveModeList();
        if (state.activeMode === 'songs') renderSongViewer();
        else if (state.activeMode === 'scores') renderScoreViewer();
        else if (state.activeMode === 'lyrics') renderLyricViewer();
      }
      requestAnimationFrame(() => {
        window.scrollTo(0, mainScrollY);
        const sb = document.getElementById('songSheetBody');
        const lb = document.getElementById('lyricSheetBody');
        if (sb) sb.scrollTop = sheetBodyScroll;
        if (lb) lb.scrollTop = lyricScroll;
      });
      if (originDev && originDev !== detectDeviceLabel()) {
        showToast(`Actualizado desde ${originDev}`, 'info');
      }
    }
  } catch (err) {
    if (!silent) showToast(err.message || 'Error al descargar de la nube', 'error');
  }
}

function switchLocalProfile(targetId) {
  saveState({ skipCloudSchedule: true });
  localStorage.setItem(ACTIVE_ACCOUNT_KEY, targetId);
  state.songs = []; state.scores = []; state.lyrics = [];
  state.folders = []; state.scoreFolders = []; state.lyricFolders = [];
  state.medleys = []; state.trash = []; state.sharedInbox = [];
  state.privateNotes = {}; state.personalTransposes = {};
  state.profile = {
    loggedIn: false, userId: '', accessToken: '', name: '', email: '', passwordHash: '',
    avatarDataUrl: '', avatarIcon: 'music', profileCode: generateProfileCode('LOCAL' + Date.now().toString().slice(-4)),
    simplifyLevel: 0, pianoAudioEnabled: true, pianoVolume: 0.8, guestNoticeShown: false,
    autoStageLock: false, deviceReadOnly: false, backupReminderDays: 7, lastBackupAt: 0, requireLoginOnBoot: false
  };
  loadPersistedState();
  applyRootHtmlClasses();
  renderProfileModal();
  switchMode(state.activeMode || 'hub');
  showToast('Perfil cambiado', 'success');
}

async function createLocalProfile() {
  const label = await askInputPrompt('Nuevo perfil local', 'Ej: Iglesia, Personal, Ensayo', '', 'Nombre del perfil');
  if (!label || !label.trim()) return;
  const newId = 'prof_' + Date.now().toString(36);
  const list = loadAccountsRegistry();
  list.push({ id: newId, label: label.trim(), type: 'guest', name: label.trim(), email: '', updatedAt: Date.now() });
  saveAccountsRegistry(list);
  switchLocalProfile(newId);
}

async function handleOAuthHashOnBoot() {
  const hash = window.location.hash || '';
  if (!hash.includes('access_token=')) return;
  try {
    const params = new URLSearchParams(hash.slice(1));
    const accessToken = params.get('access_token');
    if (!accessToken) return;
    const refreshToken = params.get('refresh_token') || '';
    const authType = params.get('type') || '';
    let email = '';
    let userId = '';
    let name = '';
    try {
      const payload = JSON.parse(atob(accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      email = payload.email || '';
      userId = payload.sub || '';
      name = payload.user_metadata?.full_name || payload.user_metadata?.name || email.split('@')[0] || 'Músico';
    } catch {}
    state.profile.loggedIn = true;
    state.profile.accessToken = accessToken;
    if (refreshToken) state.profile.refreshToken = refreshToken;
    state.profile.userId = userId;
    state.profile.email = email;
    state.profile.name = name || state.profile.name || 'Músico';
    state.sessionMode = 'cloud';
    window.history.replaceState({}, '', window.location.pathname + window.location.search);
    document.getElementById('loginGateOverlay')?.classList.add('hidden');
    saveState({ skipCloudSchedule: true });
    applyRootHtmlClasses();
    updateHeaderProfileBadge();
    await syncPullFromSupabase({ silent: true });
    await onCloudSessionReady();
    if (authType === 'recovery') {
      openModalById('profileModal');
      renderProfileModal();
      const passInput = document.getElementById('profileNewPassInput');
      passInput?.focus();
      showToast('Enlace de recuperación verificado. Escribe tu nueva contraseña y pulsa Actualizar.', 'info');
    } else {
      showToast(`¡Sesión iniciada (${state.profile.name})!`, 'success');
    }
  } catch {}
}

// ============================================================================
// UTILIDADES Y DELEGACIÓN GLOBAL ÚNICA DE EVENTOS
// ============================================================================
function escapeHtml(str = '') {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function bindGlobalEvents() {
  document.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    if (await runtime.chatController?.handleAction(action, actionEl)) return;

    switch (action) {
      case 'enter-guest-mode':
        state.sessionMode = 'guest';
        document.getElementById('loginGateOverlay')?.classList.add('hidden');
        saveState();
        applyRootHtmlClasses();
        break;
      case 'apply-sw-update':
        if (runtime.waitingSwWorker) {
          runtime.waitingSwWorker.postMessage({ type: 'SKIP_WAITING' });
          window.location.reload();
        }
        break;
      case 'switch-mode': switchMode(actionEl.dataset.mode); break;
      case 'toggle-mobile-sidebar': state.mobileSidebarOpen ? closeMobileSidebar() : openMobileSidebar(); break;
      case 'close-mobile-sidebar': closeMobileSidebar(); break;
      case 'toggle-desktop-sidebar': toggleDesktopSidebar(); break;
      case 'toggle-rehearsal': toggleRehearsalMode(); break;
      case 'toggle-stage-lock': toggleStageLock(); break;
      case 'cycle-theme': cycleTheme(); break;
      case 'install-pwa':
        if (runtime.deferredInstallPrompt) {
          runtime.deferredInstallPrompt.prompt();
          await runtime.deferredInstallPrompt.userChoice.catch(() => {});
          runtime.deferredInstallPrompt = null;
          document.getElementById('installPwaBtn')?.classList.add('hidden');
        }
        break;
      case 'open-settings-modal':
        if (document.getElementById('prefViewModeSelect')) {
          document.getElementById('prefViewModeSelect').value = state.initialViewMode || 'hub';
        }
        renderTenColorPalette();
        renderAppIconStyleGrid();
        renderBackgroundThemesGrid();
        renderSheetFormatsGrid();
        renderTrashList();
        updateStorageDiagnostics();
        openModalById('settingsModal');
        break;
      case 'switch-settings-tab': {
        const stab = actionEl.dataset.stab;
        const tabMap = { prefs: 'settingsTabPrefs', diag: 'settingsTabDiag', bg: 'settingsTabBg', sheet: 'settingsTabSheet' };
        Object.entries(tabMap).forEach(([k, id]) => {
          document.getElementById(id)?.classList.toggle('hidden', k !== stab);
        });
        document.querySelectorAll('.settings-tab-btn').forEach((b) => b.classList.toggle('is-active-tab', b.dataset.stab === stab));
        if (stab === 'bg') renderBackgroundThemesGrid();
        if (stab === 'sheet') renderSheetFormatsGrid();
        if (stab === 'diag') { renderTrashList(); updateStorageDiagnostics(); }
        break;
      }
      case 'select-app-icon-style': {
        const styleId = actionEl.dataset.iconStyle || 'photo';
        state.appIconStyle = styleId;
        applyAppIconStyle();
        renderAppIconStyleGrid();
        saveState();
        showToast('Ícono de la aplicación actualizado.', 'success');
        break;
      }
      case 'select-chord-color':
        state.activeChordColor = actionEl.dataset.color;
        applyRootHtmlClasses();
        renderTenColorPalette();
        renderAppIconStyleGrid();
        renderBackgroundThemesGrid();
        renderSheetFormatsGrid();
        saveState();
        showToast('Color principal actualizado en toda la app', 'success');
        break;
      case 'select-bg-theme':
        state.theme = actionEl.dataset.bgTheme || 'theme-warm';
        applyRootHtmlClasses();
        renderBackgroundThemesGrid();
        saveState();
        showToast(`Fondo: ${(BACKGROUND_THEMES.find((t) => t.id === state.theme) || {}).name || state.theme}`);
        break;
      case 'select-sheet-format':
        state.sheetStyle = actionEl.dataset.sheetFormat || 'sheet-default';
        applyRootHtmlClasses();
        renderSheetFormatsGrid();
        saveState();
        showToast(`Hoja: ${(SHEET_FORMATS.find((s) => s.id === state.sheetStyle) || {}).name || state.sheetStyle}`);
        break;
      case 'open-profile-modal':
        renderProfileModal();
        openModalById('profileModal');
        break;
      case 'switch-profile-tab': {
        const ptab = actionEl.dataset.ptab;
        document.getElementById('profileTabAccount')?.classList.toggle('hidden', ptab !== 'account');
        document.getElementById('profileTabCloud')?.classList.toggle('hidden', ptab !== 'cloud');
        document.querySelectorAll('.profile-tab-btn').forEach((b) => b.classList.toggle('is-active-tab', b.dataset.ptab === ptab));
        break;
      }
      case 'set-auth-mode':
        setProfileAuthMode(actionEl.dataset.authmode);
        break;
      case 'copy-profile-code': {
        const code = document.getElementById('myProfileCodeInput')?.value || '';
        if (code) {
          try { await navigator.clipboard.writeText(code); } catch {
            const tmp = document.getElementById('myProfileCodeInput');
            tmp?.select(); document.execCommand('copy');
          }
          showToast('Código de perfil copiado', 'success');
        }
        break;
      }
      case 'set-gate-auth-mode': {
        const gmode = (actionEl.dataset.gatemode || actionEl.dataset.mode) === 'register' ? 'register' : 'login';
        runtime.gateAuthMode = gmode;
        document.getElementById('gateTabLoginBtn')?.classList.toggle('is-active-tab', gmode === 'login');
        document.getElementById('gateTabRegisterBtn')?.classList.toggle('is-active-tab', gmode === 'register');
        document.getElementById('gateNameRow')?.classList.toggle('hidden', gmode !== 'register');
        const subBtn = document.getElementById('gateSubmitBtn');
        if (subBtn) subBtn.textContent = gmode === 'register' ? 'Crear cuenta y entrar' : 'Iniciar sesión';
        break;
      }
      case 'google-oauth-login': {
        try {
          const redirectTo = window.location.origin + window.location.pathname;
          const resp = await fetch(`/api/auth-sync?action=config&redirect_to=${encodeURIComponent(redirectTo)}`, {
            headers: getAuthSyncHeaders()
          });
          const data = await resp.json().catch(() => ({}));
          if (!data.configured || !data.googleUrl) {
            showToast('Configura SUPABASE_URL y SUPABASE_ANON_KEY en Cloudflare (o en Opciones avanzadas) para usar Google.', 'warning');
            break;
          }
          window.location.href = data.googleUrl;
        } catch {
          showToast('No se pudo conectar con Google Auth.', 'error');
        }
        break;
      }
      case 'send-magic-link-gate':
      case 'send-magic-link-profile': {
        const email = (action === 'send-magic-link-gate'
          ? document.getElementById('gateEmailInput')?.value
          : document.getElementById('authEmailInput')?.value || state.profile.email || '').trim();
        if (!email) { showToast('Escribe tu correo electrónico primero.', 'warning'); break; }
        try {
          const resp = await fetch('/api/auth-sync', {
            method: 'POST',
            headers: getAuthSyncHeaders(),
            body: JSON.stringify({ action: 'magic-link', email, redirectTo: window.location.origin + window.location.pathname })
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || !data.ok) throw new Error(data.error || 'No se pudo enviar el enlace.');
          showToast(`Enlace mágico enviado a ${email}. Revisa tu correo.`, 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
        break;
      }
      case 'recover-password-gate':
      case 'recover-password-profile':
      case 'recover-password-email': {
        const email = (action === 'recover-password-gate'
          ? document.getElementById('gateEmailInput')?.value
          : action === 'recover-password-profile'
            ? document.getElementById('authEmailInput')?.value
            : document.getElementById('profileEmailInput')?.value || state.profile.email || '').trim();
        if (!email) { showToast('Escribe tu correo para enviarte el enlace de recuperación.', 'warning'); break; }
        try {
          const resp = await fetch('/api/auth-sync', {
            method: 'POST',
            headers: getAuthSyncHeaders(),
            body: JSON.stringify({ action: 'recover', email, redirectTo: window.location.origin + window.location.pathname })
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || !data.ok) throw new Error(data.error || 'No se pudo enviar la recuperación.');
          showToast(`Correo de recuperación enviado a ${email}.`, 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
        break;
      }
      case 'change-account-password': {
        const newPass = document.getElementById('profileNewPassInput')?.value || '';
        if (newPass.length < 6) { showToast('La nueva contraseña debe tener al menos 6 caracteres.', 'warning'); break; }
        if (!state.profile.accessToken) {
          state.profile.passwordHash = btoa(newPass);
          saveState({ skipCloudSchedule: true });
          showToast('Contraseña local actualizada.', 'success');
          break;
        }
        try {
          const resp = await fetch('/api/auth-sync', {
            method: 'POST',
            headers: getAuthSyncHeaders(),
            body: JSON.stringify({ action: 'update-password', accessToken: state.profile.accessToken, password: newPass })
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || !data.ok) throw new Error(data.error || 'Error al cambiar contraseña.');
          document.getElementById('profileNewPassInput').value = '';
          showToast('Contraseña actualizada en tu cuenta.', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
        break;
      }
      case 'create-local-profile':
        await createLocalProfile();
        break;
      case 'switch-local-profile': {
        const targetId = document.getElementById('accountSwitcherSelect')?.value;
        if (targetId && targetId !== getActiveAccountId()) switchLocalProfile(targetId);
        break;
      }
      case 'focus-migrate-cloud':
        setProfileAuthMode('register');
        document.getElementById('authEmailInput')?.focus();
        showToast('Crea tu cuenta abajo para migrar tus canciones en 1 clic.', 'info');
        break;
      case 'upload-profile-avatar':
        document.getElementById('profileAvatarFileInput')?.click();
        break;
      case 'pick-profile-icon': {
        const icon = actionEl.dataset.icon || 'music';
        state.profile.avatarDataUrl = '';
        state.profile.avatarIcon = icon;
        saveState(); renderProfileModal();
        break;
      }
      case 'save-profile-info': {
        const n = document.getElementById('profileNameInput')?.value.trim();
        const u = document.getElementById('profileUsernameInput')?.value.trim().toLowerCase().replace(/^@+/, '').replace(/[^a-z0-9._-]/g, '');
        const srch = document.getElementById('profileSearchableChk');
        const pres = document.getElementById('profilePresenceChk');
        if (n !== undefined) state.profile.name = n;
        if (u !== undefined) state.profile.username = u;
        if (srch) state.profile.searchable = Boolean(srch.checked);
        if (pres) state.profile.showPresence = Boolean(pres.checked);
        saveState(); applyRootHtmlClasses(); renderProfileModal();
        await runtime.chatController?.syncMyPublicProfile?.();
        showToast('Perfil y privacidad actualizados', 'success');
        break;
      }
      case 'profile-logout':
        // Guardar el estado actual en su propio storage key y ocultar canciones en dispositivo compartido
        saveState({ skipCloudSchedule: true });
        runtime.realtimeClient?.disconnect?.();
        state.profile.loggedIn = false;
        state.profile.accessToken = '';
        state.profile.refreshToken = '';
        state.sessionMode = 'guest';
        state.songs = []; state.scores = []; state.lyrics = [];
        state.folders = []; state.scoreFolders = []; state.lyricFolders = [];
        state.medleys = []; state.privateNotes = {}; state.personalTransposes = {};
        localStorage.setItem(ACTIVE_ACCOUNT_KEY, 'guest_hidden');
        saveState({ skipCloudSchedule: true });
        applyRootHtmlClasses(); renderProfileModal(); switchMode('hub');
        runtime.chatController?.updateUnreadBadgeUi?.();
        showToast('Sesión cerrada. Tus canciones quedaron ocultas hasta volver a entrar.', 'info');
        break;
      case 'delete-profile-account':
        if (await askConfirm('Eliminar cuenta (Paso 1 de 2)', '¿Seguro que deseas eliminar los datos de esta cuenta en este dispositivo?')) {
          if (await askConfirm('Confirmación final (Paso 2 de 2)', 'Se descargará un respaldo .JSON de seguridad antes de limpiar la cuenta. ¿Continuar?')) {
            exportFullBackupJson(true);
            state.profile.loggedIn = false;
            state.profile.userId = '';
            state.profile.accessToken = '';
            state.profile.name = '';
            state.profile.email = '';
            state.profile.passwordHash = '';
            state.profile.avatarDataUrl = '';
            state.songs = []; state.scores = []; state.lyrics = [];
            state.medleys = []; state.privateNotes = {}; state.personalTransposes = {};
            saveState({ skipCloudSchedule: true });
            applyRootHtmlClasses(); renderProfileModal(); switchMode('hub');
            showToast('Cuenta eliminada y respaldo descargado.', 'info');
          }
        }
        break;
      case 'save-musician-prefs': {
        state.notation = document.getElementById('prefNotationSelect')?.value || 'american';
        state.accidentalPref = document.getElementById('prefAccidentalSelect')?.value || 'auto';
        const simpLvl = Number(document.getElementById('prefSimplifyLevelSelect')?.value || 0);
        state.profile.simplifyLevel = simpLvl;
        state.simplifyChords = simpLvl >= 1;
        state.fontSize = Math.max(12, Math.min(28, Number(document.getElementById('prefFontSizeInput')?.value) || 17));
        state.scrollSpeed = Math.max(1, Math.min(10, Number(document.getElementById('prefScrollSpeedInput')?.value) || 2));
        state.profile.pianoAudioEnabled = Boolean(document.getElementById('prefPianoAudioChk')?.checked);
        state.profile.pianoVolume = Math.max(0, Math.min(1, (Number(document.getElementById('prefPianoVolumeInput')?.value) || 80) / 100));
        saveState(); applyRootHtmlClasses();
        if (state.activeMode === 'songs') renderSongViewer();
        showToast('Preferencias guardadas', 'success');
        break;
      }
      case 'prepare-offline-profile': {
        let cachedCount = 0;
        if ('caches' in window) {
          try {
            const c = await caches.open('atril-digital-manual');
            await c.addAll(['./', './index.html', './styles.css', './app.js', './score-reader.js', './modules/music-theory.js', './modules/file-readers.js', './modules/ocr-engine.js']);
            cachedCount += 1;
          } catch {}
        }
        let idbOk = 0;
        for (const sc of state.scores) {
          try {
            const pkg = await loadScorePackageFromIdb(sc.id);
            if (pkg?.pages?.length) idbOk++;
          } catch {}
        }
        showToast(`Modo sin internet listo: ${state.songs.length} acordes, ${idbOk}/${state.scores.length} partituras y ${state.lyrics.length} letras disponibles offline.`, 'success');
        break;
      }
      case 'show-profile-migration-qr': {
        const migPayload = JSON.stringify({
          app: 'AtrilDigitalPrefs',
          name: state.profile.name,
          theme: state.theme,
          sheetStyle: state.sheetStyle,
          activeChordColor: state.activeChordColor,
          notation: state.notation,
          accidentalPref: state.accidentalPref,
          simplifyLevel: state.profile.simplifyLevel ?? 0,
          fontSize: state.fontSize,
          scrollSpeed: state.scrollSpeed
        });
        const encoded = btoa(unescape(encodeURIComponent(migPayload)));
        const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(encoded.slice(0, 900))}`;
        const qrBox = document.getElementById('shareQrContainer');
        const txtBox = document.getElementById('shareCodeTextarea');
        if (txtBox) txtBox.value = encoded;
        if (qrBox) qrBox.innerHTML = `<img src="${qrUrl}" alt="QR Migración de Perfil" width="180" height="180" />`;
        openModalById('shareUserModal');
        break;
      }
      case 'open-shared-modal':
        renderSharedModal();
        openModalById('sharedModal');
        break;
      case 'share-selected-unified': {
        const cat = document.getElementById('sharedCategorySelect')?.value || 'song';
        const readOnly = Boolean(document.getElementById('shareReadOnlyChk')?.checked);
        const allowTranspose = Boolean(document.getElementById('shareAllowTransposeChk')?.checked);
        if (cat === 'batch') {
          openShareModalWithPayload({ type: 'batch', songs: state.songs.slice(0, 15), lyrics: state.lyrics.slice(0, 15), readOnly, allowTranspose });
          break;
        }
        const id = document.getElementById('sharedItemSelect')?.value;
        const list = cat === 'song' ? state.songs : cat === 'score' ? state.scores : state.lyrics;
        const item = list.find((x) => x.id === id);
        if (!item) { showToast('No hay elemento seleccionado para compartir.', 'warning'); break; }
        openShareModalWithPayload({ type: cat, item, readOnly, allowTranspose });
        break;
      }
      case 'import-share-code-inline': {
        const inp = document.getElementById('importShareCodeInput');
        if (inp) {
          importShareCodeText(inp.value);
          inp.value = '';
        }
        break;
      }
      case 'add-frequent-contact': {
        const inp = document.getElementById('newContactInput');
        const val = inp?.value.trim();
        if (!val) break;
        if (!state.frequentContacts.includes(val)) {
          state.frequentContacts.push(val);
          saveState(); renderFrequentContacts();
          showToast('Contacto agregado', 'success');
        }
        if (inp) inp.value = '';
        break;
      }
      case 'remove-frequent-contact': {
        const idx = Number(actionEl.dataset.contactIdx);
        if (!Number.isNaN(idx)) {
          state.frequentContacts.splice(idx, 1);
          saveState(); renderFrequentContacts();
        }
        break;
      }
      case 'open-inbox-item': {
        const entry = state.sharedInbox.find((x) => x.id === actionEl.dataset.inboxId);
        if (entry) {
          closeAllTransientUi();
          if (entry.type === 'song') { if (entry.itemId) state.activeSongId = entry.itemId; switchMode('songs'); }
          else if (entry.type === 'score') { if (entry.itemId) state.activeScoreId = entry.itemId; switchMode('scores'); }
          else if (entry.type === 'lyric') { if (entry.itemId) state.activeLyricId = entry.itemId; switchMode('lyrics'); }
          else switchMode('songs');
        }
        break;
      }
      case 'remove-inbox-item':
        state.sharedInbox = state.sharedInbox.filter((x) => x.id !== actionEl.dataset.inboxId);
        saveState(); applyRootHtmlClasses(); renderSharedInboxList();
        break;
      case 'close-modals': closeAllTransientUi(); break;
      case 'toggle-collapse': document.getElementById(actionEl.dataset.target)?.classList.toggle('hidden'); break;
      case 'set-mode-filter':
        if (state.activeMode !== 'hub') {
          state.modeUi[state.activeMode].filter = actionEl.dataset.filter || 'all';
          restoreModeSidebarControls(state.activeMode);
          renderActiveModeList();
          saveState();
        }
        break;
      case 'clear-sidebar-search':
        if (state.activeMode !== 'hub') {
          state.modeUi[state.activeMode].searchQuery = '';
          restoreModeSidebarControls(state.activeMode);
          renderActiveModeList();
          saveState();
        }
        break;
      case 'create-folder': await createFolderForActiveMode(); break;
      case 'select-folder-filter':
        if (state.activeMode !== 'hub') {
          state.modeUi[state.activeMode].folderId = actionEl.dataset.folderId || 'all';
          renderSidebarHeaderAndFolders();
          renderActiveModeList();
          saveState();
        }
        break;
      case 'rename-folder': event.stopPropagation(); await renameFolderForActiveMode(actionEl.dataset.folderId); break;
      case 'delete-folder': event.stopPropagation(); await deleteFolderForActiveMode(actionEl.dataset.folderId); break;
      case 'sidebar-quick-add':
        if (state.activeMode === 'songs') openItemEditor('song', null);
        else if (state.activeMode === 'scores') document.getElementById('universalFileInput')?.click();
        else if (state.activeMode === 'lyrics') openItemEditor('lyric', null);
        break;
      case 'new-song-direct': switchMode('songs'); openItemEditor('song', null); break;
      case 'new-lyric-direct': switchMode('lyrics'); openItemEditor('lyric', null); break;
      case 'open-list-item': {
        const m = actionEl.dataset.itemMode;
        const id = actionEl.dataset.itemId;
        if (m === 'songs') { state.activeSongId = id; registerRecentOpen('songs', id); renderActiveModeList(); renderSongViewer(); }
        else if (m === 'scores') { state.activeScoreId = id; state.activeScorePage = 0; registerRecentOpen('scores', id); renderActiveModeList(); renderScoreViewer(); }
        else if (m === 'lyrics') { state.activeLyricId = id; registerRecentOpen('lyrics', id); renderActiveModeList(); renderLyricViewer(); }
        closeMobileSidebar(); saveState();
        break;
      }
      case 'toggle-item-fav-inline': {
        event.stopPropagation();
        const m = actionEl.dataset.itemMode;
        const item = state[getModeConfig(m).itemsKey].find((x) => x.id === actionEl.dataset.itemId);
        if (item) {
          item.favorite = !item.favorite;
          saveState(); renderActiveModeList();
          if (m === 'songs') renderSongViewer();
          if (m === 'scores') renderScoreViewer();
          if (m === 'lyrics') renderLyricViewer();
        }
        break;
      }
      case 'toggle-song-favorite': {
        const s = getActiveSong();
        if (s) { s.favorite = !s.favorite; saveState(); renderActiveModeList(); renderSongViewer(); }
        break;
      }
      case 'transpose-step': {
        const s = getActiveSong();
        if (!s) break;
        let next = (s.transpose || 0) + (Number(actionEl.dataset.step) || 0);
        if (next > 11) next -= 12; if (next < -11) next += 12;
        s.transpose = next; s.updatedAt = Date.now();
        state.personalTransposes[s.id] = next;
        saveState(); renderActiveModeList(); renderSongViewer();
        break;
      }
      case 'transpose-reset': {
        const s = getActiveSong();
        if (s) {
          s.transpose = 0;
          state.personalTransposes[s.id] = 0;
          saveState(); renderActiveModeList(); renderSongViewer();
        }
        break;
      }
      case 'set-original-key': {
        const s = getActiveSong();
        if (!s || !(s.transpose || 0)) break;
        const lines = parseSongLines(s.content, s.transpose, 'american', false, state.accidentalPref);
        s.content = lines.map((r) => {
          if (r.type === 'empty') return '';
          if (r.type === 'section') return `[${r.text}]`;
          if (r.type === 'chords') return r.tokens.map((t) => t.display || t.text).join('').trimEnd();
          return r.text;
        }).join('\n');
        s.key = getEffectiveSongKey(s);
        s.transpose = 0;
        saveState(); renderActiveModeList(); renderSongViewer();
        showToast(`Tono fijado permanentemente en ${s.key}`, 'success');
        break;
      }
      case 'toggle-accidental': {
        const order = ['auto', 'sharp', 'flat'];
        state.accidentalPref = order[(order.indexOf(state.accidentalPref) + 1) % order.length];
        saveState(); renderSongViewer();
        break;
      }
      case 'toggle-notation':
        state.notation = state.notation === 'american' ? 'latin' : 'american';
        saveState(); renderActiveModeList(); renderSongViewer();
        if (state.activeMode === 'scores') renderScoreViewer();
        break;
      case 'toggle-simplify-chords': state.simplifyChords = !state.simplifyChords; saveState(); renderSongViewer(); break;
      case 'toggle-lyrics-only': state.lyricsOnly = !state.lyricsOnly; saveState(); renderSongViewer(); break;
      case 'toggle-chord-weight':
        state.chordWeight = state.chordWeight === 'bold' ? 'normal' : 'bold';
        applyRootHtmlClasses(); saveState(); renderSongViewer();
        break;
      case 'fit-song-width': fitSongWidth(); break;
      case 'add-custom-quick-chord': {
        const c = await askInputPrompt('Nuevo acorde rápido', 'Escribe el acorde (ej. F#m7, Cadd9):');
        if (c && parseChord(c)) {
          state.customQuickChords.push(c);
          saveState(); renderCustomQuickChords();
        }
        break;
      }
      case 'copy-chords-lyrics': {
        const s = getActiveSong();
        if (s) { await navigator.clipboard.writeText(s.content || ''); showToast('Acordes y letra copiados', 'success'); }
        break;
      }
      case 'copy-clean-lyrics': {
        const s = getActiveSong();
        if (s) { await navigator.clipboard.writeText(stripChordsToLyrics(s.content || '')); showToast('Letra limpia copiada', 'success'); }
        break;
      }
      case 'download-song-txt': {
        const s = getActiveSong();
        if (s) {
          const blob = new Blob([`${s.title}\n${s.artist || ''}\n\n${s.content}`], { type: 'text/plain;charset=utf-8' });
          const u = URL.createObjectURL(blob);
          const a = document.createElement('a'); a.href = u; a.download = `${s.title}.txt`; a.click();
          setTimeout(() => URL.revokeObjectURL(u), 1000);
        }
        break;
      }
      case 'export-song-to-lyrics': {
        const s = getActiveSong();
        if (!s) break;
        const now = Date.now();
        state.lyrics.unshift({ id: `lyric-${now}`, title: s.title, artist: s.artist || '', favorite: false, folderId: '', source: 'manual', createdAt: now, updatedAt: now, content: stripChordsToLyrics(s.content) });
        state.activeLyricId = `lyric-${now}`;
        saveState(); switchMode('lyrics');
        showToast('Canción enviada al Almacén de Letras', 'success');
        break;
      }
      case 'toggle-autoscroll': toggleAutoScroll(); break;
      case 'resume-autoscroll': startAutoScroll(); break;
      case 'toggle-metronome': toggleMetronome(); break;
      case 'tap-tempo': handleTapTempo(); break;
      case 'print-current-song': window.print(); break;
      case 'open-fullscreen-stage': openFullscreenStageOverlay(); break;
      case 'close-fullscreen-stage': closeAllTransientUi(); break;
      case 'open-chord-popover': openChordPopover(actionEl.dataset.chord); break;
      case 'close-chord-popover':
        document.getElementById('chordPopover')?.classList.add('hidden');
        document.getElementById('chordPopover')?.classList.remove('flex');
        break;
      case 'set-chord-inversion': runtime.popoverInversion = Number(actionEl.dataset.inv) || 0; updateChordPopoverContent(true); break;
      case 'replay-popover-chord': playChordAudio(runtime.popoverChord, runtime.popoverInversion); break;
      case 'edit-current-song': { const s = getActiveSong(); if (s) openItemEditor('song', s); break; }
      case 'delete-current-song': await moveActiveItemToTrash('song'); break;

      // Editor avanzado
      case 'switch-editor-tab': switchEditorTab(actionEl.dataset.tab); break;
      case 'clean-editor-title': {
        const inp = document.getElementById('editorTitleInput');
        inp.value = inp.value.replace(/\b(acordes|letra|cifrado|pdf|hd|oficial)\b/gi, '').replace(/[-_|]+/g, ' ').replace(/\s+/g, ' ').trim();
        break;
      }
      case 'editor-undo':
        if (runtime.editorUndoStack.length) {
          document.getElementById('editorContentTextarea').value = runtime.editorUndoStack.pop();
        }
        break;
      case 'nudge-chords': {
        pushEditorUndo();
        const ta = document.getElementById('editorContentTextarea');
        ta.value = nudgeChordsInText(ta.value, Number(actionEl.dataset.delta) || 1);
        break;
      }
      case 'toggle-chordpro-editor': {
        pushEditorUndo();
        const ta = document.getElementById('editorContentTextarea');
        const res = toggleChordProFormat(ta.value);
        ta.value = res.text;
        showToast(res.mode === 'chordpro' ? 'Convertido a [ChordPro]' : 'Convertido a líneas arriba');
        break;
      }
      case 'toggle-visual-placer':
        runtime.visualPlacerActive = !runtime.visualPlacerActive;
        document.getElementById('visualPlacerPanel')?.classList.toggle('hidden', !runtime.visualPlacerActive);
        if (runtime.visualPlacerActive) renderVisualPlacer();
        break;
      case 'toggle-sidebar-fav-filter':
        if (state.activeMode !== 'hub') {
          state.modeUi[state.activeMode].favoritesOnly = !state.modeUi[state.activeMode].favoritesOnly;
          restoreModeSidebarControls(state.activeMode);
          renderActiveModeList();
          saveState();
        }
        break;
      case 'cycle-folder-color':
        cycleFolderColorForActiveMode(actionEl.dataset.folderId);
        break;
      case 'create-subfolder':
        await createFolderForActiveMode(actionEl.dataset.folderId);
        break;
      case 'placer-pick-chord': {
        const inp = document.getElementById('placerActiveChordInput');
        if (inp) inp.value = actionEl.dataset.chord || 'G';
        renderVisualPlacer();
        break;
      }
      case 'placer-insert-chord': {
        pushEditorUndo();
        const chord = document.getElementById('placerActiveChordInput')?.value.trim() || 'G';
        const rowIdx = Number(actionEl.dataset.row);
        const col = Number(actionEl.dataset.col) || 0;
        const ta = document.getElementById('editorContentTextarea');
        const rows = parseTextToPlacerRows(ta.value);
        if (rows[rowIdx] && rows[rowIdx].kind === 'lyric') {
          const existingIdx = rows[rowIdx].chords.findIndex((c) => Math.abs(c.col - col) <= 1);
          if (existingIdx !== -1) rows[rowIdx].chords[existingIdx].chord = chord;
          else rows[rowIdx].chords.push({ col, chord });
          ta.value = serializePlacerRowsToText(rows);
          renderVisualPlacer();
        }
        break;
      }
      case 'placer-remove-chord': {
        pushEditorUndo();
        const rowIdx = Number(actionEl.dataset.row);
        const cIdx = Number(actionEl.dataset.cidx);
        const ta = document.getElementById('editorContentTextarea');
        const rows = parseTextToPlacerRows(ta.value);
        if (rows[rowIdx] && rows[rowIdx].chords) {
          rows[rowIdx].chords.splice(cIdx, 1);
          ta.value = serializePlacerRowsToText(rows);
          renderVisualPlacer();
        }
        break;
      }
      case 'bulk-edit-single': {
        const idx = Number(actionEl.dataset.idx);
        const item = runtime.bulkQueue[idx];
        if (item) {
          runtime.bulkQueue.splice(idx, 1);
          switchEditorTab('single');
          document.getElementById('editorItemId').value = '';
          document.getElementById('editorTitleInput').value = item.title;
          document.getElementById('editorKeyInput').value = item.key;
          if (document.getElementById('editorSourceType')) document.getElementById('editorSourceType').value = item.sourceType || 'none';
          if (document.getElementById('editorSourceNumber')) document.getElementById('editorSourceNumber').value = item.sourceNumber || '';
          document.getElementById('editorContentTextarea').value = item.content;
        }
        break;
      }
      case 'bulk-save-one': {
        const idx = Number(actionEl.dataset.idx);
        const item = runtime.bulkQueue[idx];
        if (item) {
          const isLyric = document.getElementById('editorItemType')?.value === 'lyric' || state.activeMode === 'lyrics';
          const folderId = document.getElementById('bulkTargetFolder')?.value || '';
          const now = Date.now();
          if (isLyric) {
            const resolvedFolderId = folderId || (item.folderPath ? ensureFolderPathForMode('lyrics', item.folderPath) : '');
            state.lyrics.unshift({
              id: `lyric-${now}`, title: item.title || 'Sin título', artist: '',
              sourceType: item.sourceType || 'none', sourceNumber: item.sourceNumber || '',
              favorite: false, folderId: resolvedFolderId, source: 'imported', createdAt: now, updatedAt: now,
              content: stripChordsToLyrics(item.content) || item.content
            });
            state.activeLyricId = state.lyrics[0]?.id || state.activeLyricId;
          } else {
            const resolvedFolderId = folderId || (item.folderPath ? ensureFolderPathForMode('songs', item.folderPath) : '');
            state.songs.unshift({
              id: `song-${now}`, title: item.title || 'Sin título', artist: '', key: item.key || detectKey(item.content),
              bpm: item.bpm || 96, sourceType: item.sourceType || 'none', sourceNumber: item.sourceNumber || '', transpose: 0,
              favorite: false, folderId: resolvedFolderId, source: 'imported', createdAt: now, updatedAt: now, content: item.content
            });
            state.activeSongId = state.songs[0]?.id || state.activeSongId;
          }
          runtime.bulkQueue.splice(idx, 1);
          saveState(); renderBulkQueue(); renderActiveModeList(); renderHubCounters();
          showToast(`"${item.title}" guardada en ${isLyric ? 'Letras' : 'Acordes'}`, 'success');
        }
        break;
      }
      case 'bulk-remove-one': {
        const idx = Number(actionEl.dataset.idx);
        runtime.bulkQueue.splice(idx, 1);
        renderBulkQueue();
        break;
      }
      case 'clear-bulk-queue':
        runtime.bulkQueue = [];
        renderBulkQueue();
        break;
      case 'save-all-bulk-queue': {
        if (!runtime.bulkQueue.length) break;
        const isLyric = document.getElementById('editorItemType')?.value === 'lyric' || state.activeMode === 'lyrics';
        const folderId = document.getElementById('bulkTargetFolder')?.value || '';
        const now = Date.now();
        const count = runtime.bulkQueue.length;
        runtime.bulkQueue.forEach((item, i) => {
          if (isLyric) {
            const resolvedFolderId = folderId || (item.folderPath ? ensureFolderPathForMode('lyrics', item.folderPath) : '');
            state.lyrics.unshift({
              id: `lyric-${now + i}`, title: item.title || 'Sin título', artist: '',
              sourceType: item.sourceType || 'none', sourceNumber: item.sourceNumber || '',
              favorite: false, folderId: resolvedFolderId, source: 'imported', createdAt: now + i, updatedAt: now + i,
              content: stripChordsToLyrics(item.content) || item.content
            });
          } else {
            const resolvedFolderId = folderId || (item.folderPath ? ensureFolderPathForMode('songs', item.folderPath) : '');
            state.songs.unshift({
              id: `song-${now + i}`, title: item.title || 'Sin título', artist: '', key: item.key || detectKey(item.content),
              bpm: item.bpm || 96, sourceType: item.sourceType || 'none', sourceNumber: item.sourceNumber || '', transpose: 0,
              favorite: false, folderId: resolvedFolderId, source: 'imported', createdAt: now + i, updatedAt: now + i, content: item.content
            });
          }
        });
        if (isLyric) state.activeLyricId = state.lyrics[0]?.id || state.activeLyricId;
        else state.activeSongId = state.songs[0]?.id || state.activeSongId;
        runtime.bulkQueue = [];
        saveState(); closeAllTransientUi(); switchMode(isLyric ? 'lyrics' : 'songs');
        showToast(`${count} ${isLyric ? 'letras' : 'canciones'} guardadas en ${isLyric ? 'Letras' : 'Acordes'}`, 'success');
        break;
      }
      case 'ai-suggest-chords': {
        const ta = document.getElementById('editorContentTextarea');
        const detected = detectKey(ta.value);
        const diat = getDiatonicChords(detected, state.notation).map((d) => d.chord).join(' · ');
        showToast(`Tonalidad estimada: ${detected} (${diat})`, 'info');
        break;
      }
      case 'discard-editor-draft':
        localStorage.removeItem(DRAFT_KEY);
        document.getElementById('draftRestoredBar')?.classList.add('hidden');
        document.getElementById('editorTitleInput').value = '';
        document.getElementById('editorContentTextarea').value = '';
        break;
      case 'confirm-duplicate-replace': saveEditorRecord({ duplicateResolution: 'replace' }); break;
      case 'confirm-duplicate-new': saveEditorRecord({ duplicateResolution: 'new' }); break;
      case 'save-editor-and-another': saveEditorRecord({ addAnother: true }); break;
      case 'import-bulk-text': importBulkSongsFromText(); break;

      // Medleys
      case 'open-medley-modal': openMedleyModal(); break;
      case 'open-medley-excel-modal': openMedleyExcelModal(); break;
      case 'remove-excel-medley': {
        const idx = Number(actionEl.dataset.idx);
        runtime.pendingExcelMedleys.splice(idx, 1);
        renderMedleyExcelPreview();
        break;
      }
      case 'confirm-medley-excel-import': confirmMedleyExcelImport(); break;
      case 'trigger-import-medley': document.getElementById('medleyImportInput')?.click(); break;
      case 'export-medley-json': {
        const m = state.medleys.find((x) => x.id === actionEl.dataset.medleyId);
        if (m) {
          const blob = new Blob([JSON.stringify(m, null, 2)], { type: 'application/json' });
          const u = URL.createObjectURL(blob);
          const a = document.createElement('a'); a.href = u; a.download = `${m.name}.medley.json`; a.click();
          setTimeout(() => URL.revokeObjectURL(u), 1000);
        }
        break;
      }
      case 'print-medley': {
        const m = state.medleys.find((x) => x.id === actionEl.dataset.medleyId);
        if (m) {
          state.activeMedley = { id: m.id, name: m.name, songIds: [...m.songIds], index: 0 };
          state.activeSongId = m.songIds[0];
          closeAllTransientUi(); switchMode('songs');
          setTimeout(() => window.print(), 150);
        }
        break;
      }
      case 'move-medley-song': {
        const m = state.medleys.find((x) => x.id === actionEl.dataset.medleyId);
        const idx = Number(actionEl.dataset.idx);
        const dir = Number(actionEl.dataset.dir);
        const target = idx + dir;
        if (m && target >= 0 && target < m.songIds.length) {
          [m.songIds[idx], m.songIds[target]] = [m.songIds[target], m.songIds[idx]];
          saveState(); renderMedleyModalContent();
        }
        break;
      }
      case 'medley-toggle-song': {
        const sid = actionEl.dataset.songId;
        if (sid) {
          const existingIdx = runtime.medleyDraftSongIds.indexOf(sid);
          if (existingIdx >= 0) runtime.medleyDraftSongIds.splice(existingIdx, 1);
          else runtime.medleyDraftSongIds.push(sid);
          renderMedleyModalContent();
        }
        break;
      }
      case 'medley-draft-add': {
        const sid = actionEl.dataset.songId;
        if (sid && !runtime.medleyDraftSongIds.includes(sid)) {
          runtime.medleyDraftSongIds.push(sid);
          renderMedleyModalContent();
        }
        break;
      }
      case 'medley-move-song':
      case 'medley-draft-move': {
        const idx = Number(actionEl.dataset.idx);
        const dir = Number(actionEl.dataset.dir);
        const target = idx + dir;
        if (target >= 0 && target < runtime.medleyDraftSongIds.length) {
          [runtime.medleyDraftSongIds[idx], runtime.medleyDraftSongIds[target]] = [runtime.medleyDraftSongIds[target], runtime.medleyDraftSongIds[idx]];
          renderMedleyModalContent();
        }
        break;
      }
      case 'medley-remove-song':
      case 'medley-draft-remove': {
        const idx = Number(actionEl.dataset.idx);
        runtime.medleyDraftSongIds.splice(idx, 1);
        renderMedleyModalContent();
        break;
      }
      case 'reset-medley-form':
        openMedleyModal(null);
        break;
      case 'edit-medley':
        openMedleyModal(actionEl.dataset.medleyId);
        break;
      case 'activate-medley':
      case 'start-medley': {
        const m = state.medleys.find((x) => x.id === actionEl.dataset.medleyId);
        if (m && m.songIds.length) {
          restoreMedleyTransposes();
          state.activeMedley = { id: m.id, name: m.name, songIds: [...m.songIds], commonKey: m.commonKey || '', index: 0 };
          state.activeSongId = m.songIds[0];
          applyMedleyCommonKeyToSong(state.activeSongId);
          registerRecentOpen('songs', state.activeSongId);
          closeAllTransientUi(); switchMode('songs');
          if (m.commonKey) showToast(`Medley iniciado en tono común ${m.commonKey}`, 'success');
        }
        break;
      }
      case 'delete-medley': {
        const delId = actionEl.dataset.medleyId;
        state.medleys = (state.medleys || []).filter((m) => m.id !== delId);
        state.lyricMedleys = (state.lyricMedleys || []).filter((m) => m.id !== delId);
        if (state.activeMedley?.id === delId) { restoreMedleyTransposes(); state.activeMedley = null; }
        if (state.activeLyricMedleyId === delId) state.activeLyricMedleyId = null;
        saveState(); renderMedleyModalContent(); renderSidebarMedleyList(); renderSongViewer(); renderLyricViewer();
        break;
      }
      case 'medley-prev': stepActiveMedley(-1); break;
      case 'medley-next': stepActiveMedley(1); break;
      case 'medley-exit':
        restoreMedleyTransposes();
        state.activeMedley = null;
        renderActiveMedleyBanner();
        renderSongViewer();
        break;

      // Partituras & OMR
      case 'toggle-score-favorite': { const sc = getActiveScore(); if (sc) { sc.favorite = !sc.favorite; saveState(); renderActiveModeList(); renderScoreViewer(); } break; }
      case 'upload-score-direct': switchMode('scores'); document.getElementById('universalFileInput')?.click(); break;
      case 'score-extract-to-chords': extractScoreToChords(); break;
      case 'score-prev-page': if (state.activeScorePage > 0) { state.activeScorePage--; renderScoreViewer(); } break;
      case 'score-next-page': { const sc = getActiveScore(); if (sc && state.activeScorePage < (sc.pageCount || 1) - 1) { state.activeScorePage++; renderScoreViewer(); } break; }
      case 'score-zoom': state.scoreZoom = Math.max(50, Math.min(200, state.scoreZoom + (Number(actionEl.dataset.delta) || 0))); renderScoreViewer(); break;
      case 'score-fit-width': state.scoreZoom = 100; renderScoreViewer(); break;
      case 'score-rotate': state.scoreRotation = (state.scoreRotation + 90) % 360; renderScoreViewer(); break;
      case 'score-transpose': {
        const sc = getActiveScore();
        if (!sc) break;
        let next = (sc.transpose || 0) + (Number(actionEl.dataset.step) || 0);
        if (next > 11) next -= 12; if (next < -11) next += 12;
        sc.transpose = next; saveState(); renderScoreViewer();
        break;
      }
      case 'toggle-score-annotate':
        state.scoreAnnotateMode = !state.scoreAnnotateMode;
        if (getActiveScore()) {
          renderScoreQuickChordsRow(getActiveScore());
          renderScoreOverlayAnnotations(getActiveScore());
        }
        break;
      case 'pick-pdf-quick-chord': {
        const inp = document.getElementById('pdfChordInput');
        if (inp) inp.value = actionEl.dataset.chord || 'C';
        renderScoreQuickChordsRow(getActiveScore());
        break;
      }
      case 'open-score-meta-modal':
        openScoreMetaModal();
        break;
      case 'share-current-score': {
        const sc = getActiveScore();
        if (sc) {
          await openShareSheetForItem('score', sc);
        } else {
          showToast('Abre una partitura para compartirla.', 'warning');
        }
        break;
      }
      case 'open-score-fullscreen':
        openScoreFullscreen();
        break;
      case 'close-score-fullscreen':
        closeScoreFullscreen();
        break;
      case 'toggle-score-fs-menu': {
        const body = document.getElementById('scoreFsMiniMenuBody');
        const btn = document.getElementById('scoreFsMenuToggleBtn');
        if (body) {
          const collapsed = !body.classList.contains('hidden');
          body.classList.toggle('hidden', collapsed);
          if (btn) btn.textContent = collapsed ? '«' : '»';
        }
        break;
      }
      case 'score-undo-annotation': undoScoreAnnotation(); break;
      case 'score-clear-page-annotations': {
        const sc = getActiveScore();
        if (sc && !state.stageLocked) {
          sc.undoStack = sc.undoStack || [];
          sc.undoStack.push(JSON.stringify(sc.annotations || {}));
          if (sc.annotations) sc.annotations[String(state.activeScorePage)] = [];
          saveState(); renderScoreOverlayAnnotations(sc);
        }
        break;
      }
      case 'play-score-annotation': if (parseChord(actionEl.dataset.chord)) openChordPopover(actionEl.dataset.chord); break;
      case 'edit-score-annotation': {
        const sc = getActiveScore();
        const pk = String(state.activeScorePage);
        const ann = sc?.annotations?.[pk]?.find((a) => a.id === actionEl.dataset.annId);
        if (ann && !state.stageLocked) {
          const nextText = await askInputPrompt('Editar anotación', 'Nuevo acorde o texto:', ann.text);
          if (nextText) { ann.text = nextText; saveState(); renderScoreOverlayAnnotations(sc); }
        }
        break;
      }
      case 'duplicate-score-annotation': {
        const sc = getActiveScore();
        const pk = String(state.activeScorePage);
        const ann = sc?.annotations?.[pk]?.find((a) => a.id === actionEl.dataset.annId);
        if (ann && !state.stageLocked) {
          sc.annotations[pk].push({ ...ann, id: `ann-${Date.now()}`, xPct: Math.min(95, ann.xPct + 5) });
          saveState(); renderScoreOverlayAnnotations(sc);
        }
        break;
      }
      case 'remove-score-annotation': {
        const sc = getActiveScore();
        const pk = String(state.activeScorePage);
        if (sc?.annotations?.[pk] && !state.stageLocked) {
          sc.undoStack = sc.undoStack || []; sc.undoStack.push(JSON.stringify(sc.annotations));
          sc.annotations[pk] = sc.annotations[pk].filter((a) => a.id !== actionEl.dataset.annId);
          saveState(); renderScoreOverlayAnnotations(sc);
        }
        break;
      }
      case 'delete-current-score': await moveActiveItemToTrash('score'); break;
      case 'open-omr-wizard': openOmrWizard(); break;
      case 'open-omr-camera': document.getElementById('omrCameraInput')?.click(); break;
      case 'run-omr-analysis': await runOmrThreeStepAnalysis(); break;
      case 'omr-reset-step1': setOmrWizardStep(1); break;
      case 'omr-play-progression':
        playOmrProgressionTimed();
        break;
      case 'omr-stop-progression':
        stopOmrTimedPlayback();
        break;
      case 'omr-correct-measure': {
        const mNum = actionEl.dataset.measureNum || '';
        const oldChords = actionEl.dataset.chords || '';
        const nextChord = await askInputPrompt(
          `Corregir compás ${mNum} en teclado`,
          `Acorde actual: ${oldChords}. Escribe la corrección (se guardará en las correcciones armónicas):`,
          oldChords,
          'Ej. F/A o G7'
        );
        if (nextChord && nextChord.trim() && nextChord.trim() !== oldChords) {
          const ta = document.getElementById('omrResultSheet');
          const firstOld = oldChords.split(/\s+/)[0];
          const firstNew = nextChord.trim().split(/\s+/)[0];
          if (ta && firstOld) {
            const rx = new RegExp(`(^|[\s|])${firstOld.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\s|]|$)`);
            ta.value = ta.value.replace(rx, `$1${nextChord.trim()}`);
            saveHarmonicCorrection(firstOld, firstNew, `Corrección en compás ${mNum}`);
            renderOmrMeasuresAndCorrections();
            playChordAudio(firstNew, 0, 1.0);
            showToast(`Compás ${mNum} corregido (${firstOld} → ${firstNew}) y guardado.`, 'success');
          }
        }
        break;
      }
      case 'omr-chat-send':
        await sendOmrChatImprovement();
        break;
      case 'omr-easy-key': {
        const ta = document.getElementById('omrResultSheet');
        const curKey = document.getElementById('omrResultKey').value || 'C';
        const isMin = /m$/i.test(curKey);
        const target = isMin ? 'Am' : 'C';
        const parsedCur = parseChord(curKey);
        const diff = parsedCur ? ((isMin ? 9 : 0) - parsedCur.rootSemitone + 12) % 12 : 0;
        const lines = parseSongLines(ta.value, diff, 'american', true);
        ta.value = lines.map((r) => (r.type === 'chords' ? r.tokens.map((t) => t.display || t.text).join('') : r.text)).join('\n');
        document.getElementById('omrResultKey').value = target;
        showToast(`Simplificado a ${target}`, 'success');
        break;
      }
      case 'omr-strip-slash': {
        const ta = document.getElementById('omrResultSheet');
        ta.value = stripSlashBassFromText(ta.value);
        break;
      }
      case 'omr-save-to-scores': await saveOmrResultToScores(); break;
      case 'omr-save-to-songs': saveOmrResultToSongs(); break;

      // Letras
      case 'toggle-lyric-favorite': { const l = getActiveLyric(); if (l) { l.favorite = !l.favorite; saveState(); renderActiveModeList(); renderLyricViewer(); } break; }
      case 'copy-lyric-projection': await copyCurrentLyricForProjection(); break;
      case 'share-current-lyric': {
        const ly = getActiveLyric();
        if (ly) {
          await openShareSheetForItem('lyric', ly);
        } else {
          showToast('Abre una letra para compartirla.', 'warning');
        }
        break;
      }
      case 'toggle-lyric-tools':
        document.getElementById('lyricToolsPanel')?.classList.toggle('hidden');
        document.getElementById('toggleLyricToolsBtn')?.classList.toggle('is-active-pill');
        break;
      case 'set-lyric-align':
        state.lyricAlign = actionEl.dataset.align === 'center' ? 'center' : 'left';
        saveState();
        renderLyricViewer();
        break;
      case 'toggle-lyric-autoscroll':
        toggleLyricAutoscroll();
        break;
      case 'open-lyric-projection':
        openLyricProjection(0);
        break;
      case 'close-lyric-projection':
        closeLyricProjection();
        break;
      case 'lyric-proj-prev':
        if (runtime.lyricProjIdx > 0) {
          runtime.lyricProjIdx -= 1;
          renderLyricProjectionSlide();
        } else if (state.activeLyricMedleyId) {
          stepLyricMedley(-1);
        }
        break;
      case 'lyric-proj-next':
        if (runtime.lyricProjIdx < (runtime.lyricProjSlides?.length || 1) - 1) {
          runtime.lyricProjIdx += 1;
          renderLyricProjectionSlide();
        } else if (state.activeLyricMedleyId) {
          stepLyricMedley(1);
        }
        break;
      case 'lyric-proj-goto':
        runtime.lyricProjIdx = Number(actionEl.dataset.slideIdx) || 0;
        renderLyricProjectionSlide();
        break;
      case 'lyric-proj-font':
        runtime.lyricProjFontSize = Math.max(20, Math.min(72, (runtime.lyricProjFontSize || 36) + (Number(actionEl.dataset.delta) || 0)));
        renderLyricProjectionSlide();
        break;
      case 'lyric-proj-toggle-theme':
        document.getElementById('lyricProjectionOverlay')?.classList.toggle('is-light-proj');
        break;
      case 'lyric-proj-browser-fs':
        if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
        else document.exitFullscreen?.().catch(() => {});
        break;
      case 'activate-lyric-medley':
        activateLyricMedley(actionEl.dataset.medleyId);
        break;
      case 'lyric-medley-prev':
        stepLyricMedley(-1);
        break;
      case 'lyric-medley-next':
        stepLyricMedley(1);
        break;
      case 'exit-lyric-medley':
        state.activeLyricMedleyId = null;
        saveState();
        renderLyricViewer();
        renderSidebar();
        break;
      case 'lyric-editor-clean-spaces': {
        const ta = document.getElementById('editorContentTextarea');
        if (ta) {
          pushEditorUndo();
          ta.value = ta.value.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
          showToast('Espacios limpiados.', 'success');
        }
        break;
      }
      case 'lyric-editor-format-stanzas': {
        const ta = document.getElementById('editorContentTextarea');
        if (ta) {
          pushEditorUndo();
          const lines = ta.value.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim());
          const out = [];
          lines.forEach((l) => {
            if (/^(verso|estrofa|coro|estribillo|puente|pre-coro|intro|final|outro)\b/i.test(l) && !/^\[.*\]$/.test(l)) {
              if (out.length && out[out.length - 1] !== '') out.push('');
              out.push(`[${l.replace(/:$/, '')}]`);
            } else {
              out.push(l);
            }
          });
          ta.value = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
          showToast('Estrofas y secciones formateadas.', 'success');
        }
        break;
      }
      case 'send-lyric-to-chords': sendCurrentLyricToChordEditor(); break;
      case 'edit-current-lyric': { const l = getActiveLyric(); if (l) openItemEditor('lyric', l); break; }
      case 'delete-current-lyric': await moveActiveItemToTrash('lyric'); break;

      // Carga universal, OCR, Web
      case 'trigger-universal-upload': document.getElementById('universalFileInput')?.click(); break;
      case 'open-ocr-modal': openModalById('ocrModal'); break;
      case 'execute-ocr': await executeOcrExtraction(); break;
      case 'save-ocr-as-song': saveOcrOutputAs('song'); break;
      case 'save-ocr-as-lyric': saveOcrOutputAs('lyric'); break;
      case 'import-web-result': {
        const item = runtime.webResultsCache[Number(actionEl.dataset.idx)];
        if (!item) break;
        const now = Date.now();
        if (actionEl.dataset.dest === 'songs') {
          state.songs.unshift({ id: `song-${now}`, title: item.title, artist: item.artist || '', key: detectKey(item.content), bpm: 95, transpose: 0, favorite: false, folderId: '', source: 'imported', createdAt: now, updatedAt: now, content: item.content });
          state.activeSongId = `song-${now}`;
          saveState(); switchMode('songs');
        } else {
          state.lyrics.unshift({ id: `lyric-${now}`, title: item.title, artist: item.artist || '', favorite: false, folderId: '', source: 'imported', createdAt: now, updatedAt: now, content: stripChordsToLyrics(item.content) || item.content });
          state.activeLyricId = `lyric-${now}`;
          saveState(); switchMode('lyrics');
        }
        break;
      }

      // Compartir, Respaldo, Diagnóstico y Papelera
      case 'share-current-item': {
        const s = getActiveSong();
        if (s) await openShareSheetForItem('song', s);
        break;
      }
      case 'share-sheet-copy-link':
      case 'share-sheet-whatsapp':
      case 'share-sheet-qr': {
        const snap = buildCurrentShareModalSnapshot();
        if (!snap) break;
        if (action === 'share-sheet-qr') {
          openShareModalWithPayload({ type: snap.kind, item: snap });
        } else if (action === 'share-sheet-copy-link') {
          const code = btoa(unescape(encodeURIComponent(JSON.stringify({ type: snap.kind, item: snap }))));
          const url = `${window.location.origin}${window.location.pathname}#import=${encodeURIComponent(snap.content || snap.title)}`;
          await navigator.clipboard.writeText(`${snap.title}\n${url}\n\nCódigo Atril:\n${code}`).catch(() => {});
          showToast('Enlace y código copiados', 'success');
        } else {
          const text = `*${snap.title}*${snap.key ? ` (${snap.key})` : ''}\n\n${snap.content || ''}`;
          window.open(`https://wa.me/?text=${encodeURIComponent(text.slice(0, 1800))}`, '_blank', 'noopener');
        }
        break;
      }
      case 'received-card-save-only':
        await saveReceivedCardItem(false);
        break;
      case 'received-card-save-open':
        await saveReceivedCardItem(true);
        break;
      case 'test-realtime-connection': {
        if (!state.profile.loggedIn) {
          showToast('Inicia sesión para probar la conexión en vivo.', 'warning');
          break;
        }
        showToast('Probando conexión en tiempo real...', 'info');
        const res = await runtime.realtimeClient?.testConnection?.();
        updateLiveSyncHeaderPill(res?.status || '');
        if (res?.ok) {
          showToast(`Conexión en vivo activa (${res.latencyMs} ms).`, 'success');
        } else {
          showToast('WebSocket bloqueado o reconectando; respaldo HTTP activo cada 30 s.', 'warning');
        }
        break;
      }
      case 'share-library-batch': openShareModalWithPayload({ type: 'batch', songs: state.songs.slice(0, 15) }); break;
      case 'copy-share-code':
        await navigator.clipboard.writeText(document.getElementById('shareCodeTextarea').value);
        showToast('Código copiado', 'success');
        break;
      case 'import-share-code': {
        const code = await askInputPrompt('Importar código compartido', 'Pega el código recibido:');
        if (!code) break;
        try {
          const decoded = JSON.parse(decodeURIComponent(escape(atob(code.trim()))));
          if (decoded.type === 'song' && decoded.item) {
            state.songs.unshift({ ...decoded.item, id: `song-${Date.now()}` });
            saveState(); switchMode('songs'); showToast('Canción importada', 'success');
          } else if (decoded.type === 'batch' && Array.isArray(decoded.songs)) {
            decoded.songs.forEach((sg, i) => state.songs.unshift({ ...sg, id: `song-${Date.now() + i}` }));
            saveState(); switchMode('songs'); showToast(`${decoded.songs.length} canciones importadas`, 'success');
          }
        } catch {
          showToast('Código inválido', 'error');
        }
        break;
      }
      case 'export-backup-json': exportFullBackupJson(); break;
      case 'export-backup-zip': await exportFullBackupZip(); break;
      case 'export-songbook-pdf': exportSongbookPdf(); break;
      case 'resolve-conflict-local':
        runtime.pendingCloudConflict = null;
        document.getElementById('syncConflictModal')?.classList.add('hidden');
        await syncPushToSupabase();
        break;
      case 'resolve-conflict-cloud':
        if (runtime.pendingCloudConflict) {
          applyLightweightCloudPayload(runtime.pendingCloudConflict.payload, 'replace');
          state.cloud.cloudUpdatedAt = runtime.pendingCloudConflict.updatedAt || '';
          state.cloud.syncStatus = 'synced';
          state.cloud.lastSyncedAt = Date.now();
          runtime.pendingCloudConflict = null;
          saveState({ skipCloudSchedule: true });
          applyRootHtmlClasses(); switchMode(state.activeMode);
          document.getElementById('syncConflictModal')?.classList.add('hidden');
          showToast('Versión de la nube aplicada', 'success');
        }
        break;
      case 'resolve-conflict-duplicate':
        if (runtime.pendingCloudConflict) {
          applyLightweightCloudPayload(runtime.pendingCloudConflict.payload, 'duplicate');
          runtime.pendingCloudConflict = null;
          document.getElementById('syncConflictModal')?.classList.add('hidden');
          saveState(); applyRootHtmlClasses(); switchMode(state.activeMode);
          await syncPushToSupabase();
          showToast('Ambas versiones conservadas y sincronizadas', 'success');
        }
        break;
      case 'confirm-restore-merge':
        document.getElementById('restoreChoiceModal')?.classList.add('hidden');
        applyRestoreChoice('merge');
        break;
      case 'confirm-restore-replace':
        document.getElementById('restoreChoiceModal')?.classList.add('hidden');
        applyRestoreChoice('replace');
        break;
      case 'close-restore-choice':
        runtime.pendingRestoreData = null;
        document.getElementById('restoreChoiceModal')?.classList.add('hidden');
        break;
      case 'export-all-txt': exportAllLibraryTxt(); break;
      case 'trigger-restore-json': document.getElementById('backupRestoreInput')?.click(); break;
      case 'save-cloud-settings': saveCloudSettingsFromInputs(); break;
      case 'supabase-push': await syncPushToSupabase(); break;
      case 'supabase-pull': await syncPullFromSupabase(); break;
      case 'prefetch-offline-shell':
        if ('caches' in window) {
          const c = await caches.open('atril-digital-manual');
          await c.addAll(['./', './index.html', './styles.css', './app.js', './score-reader.js']);
          showToast('Archivos principales precargados offline', 'success');
        }
        break;
      case 'clear-sw-cache':
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
          showToast('Caché del Service Worker limpiada', 'success');
        }
        break;
      case 'restore-trash-item': {
        const idx = state.trash.findIndex((t) => t.trashId === actionEl.dataset.trashId);
        if (idx !== -1) {
          const entry = state.trash.splice(idx, 1)[0];
          if (entry.item?.id && state.deletedIds) delete state.deletedIds[entry.item.id];
          if (entry.itemType === 'song') state.songs.unshift(entry.item);
          else if (entry.itemType === 'score') state.scores.unshift(entry.item);
          else state.lyrics.unshift(entry.item);
          saveState(); renderTrashList(); renderHubCounters();
        }
        break;
      }
      case 'purge-trash-item': {
        const idx = state.trash.findIndex((t) => t.trashId === actionEl.dataset.trashId);
        if (idx !== -1) {
          const entry = state.trash.splice(idx, 1)[0];
          if (entry.itemType === 'score' && entry.item?.id) await deleteScorePackageFromIdb(entry.item.id).catch(() => {});
          saveState(); renderTrashList();
        }
        break;
      }
      case 'empty-trash':
        if (await askConfirm('Vaciar papelera', '¿Eliminar definitivamente todo?')) {
          for (const entry of state.trash) if (entry.itemType === 'score' && entry.item?.id) await deleteScorePackageFromIdb(entry.item.id).catch(() => {});
          state.trash = []; saveState(); renderTrashList();
        }
        break;
    }
  });

  // Login Gate Form (Real Supabase Auth via /api/auth-sync)
  document.getElementById('loginGateForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = (document.getElementById('gateEmailInput')?.value || '').trim();
    const pass = document.getElementById('gatePassInput')?.value || '';
    const nameInput = (document.getElementById('gateNameInput')?.value || '').trim();
    const customUrl = (document.getElementById('gateSbUrlInput')?.value || '').trim().replace(/\/$/, '');
    const customKey = (document.getElementById('gateSbKeyInput')?.value || '').trim();
    const customProf = (document.getElementById('gateProfileInput')?.value || '').trim();
    if (customUrl) state.cloud.supabaseUrl = customUrl;
    if (customKey) state.cloud.supabaseKey = customKey;
    if (customProf) state.cloud.profileId = customProf;

    const isReg = runtime.gateAuthMode === 'register';
    if (!email || !pass) { showToast('Escribe tu correo y contraseña.', 'warning'); return; }
    try {
      const resp = await fetch('/api/auth-sync', {
        method: 'POST',
        headers: getAuthSyncHeaders(),
        body: JSON.stringify({ action: isReg ? 'signup' : 'login', email, password: pass, name: nameInput || email.split('@')[0] })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) throw new Error(data.error || 'No se pudo iniciar sesión.');
      state.profile.loggedIn = true;
      state.profile.email = email;
      state.profile.userId = data.user?.id || '';
      state.profile.accessToken = data.session?.access_token || '';
      state.profile.refreshToken = data.session?.refresh_token || '';
      state.profile.name = data.user?.user_metadata?.name || nameInput || email.split('@')[0] || 'Músico';
      state.sessionMode = 'cloud';
      document.getElementById('loginGateOverlay')?.classList.add('hidden');
      saveState({ skipCloudSchedule: true });
      applyRootHtmlClasses();
      await syncPullFromSupabase({ silent: true });
      await onCloudSessionReady();
      switchMode(state.activeMode || 'hub');
      showToast(`¡Bienvenido, ${state.profile.name}!`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Nota privada por canción
  let noteDebounceTimer = null;
  document.getElementById('songPrivateNoteInput')?.addEventListener('input', (e) => {
    const s = getActiveSong();
    if (!s) return;
    state.privateNotes[s.id] = e.target.value;
    clearTimeout(noteDebounceTimer);
    noteDebounceTimer = setTimeout(() => {
      saveState();
      const savedLbl = document.getElementById('songPrivateNoteSaved');
      if (savedLbl) {
        savedLbl.classList.remove('hidden');
        setTimeout(() => savedLbl.classList.add('hidden'), 1500);
      }
    }, 500);
  });

  // Subida de Avatar (128x128 WebP)
  document.getElementById('profileAvatarFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const img = new Image();
      const objUrl = URL.createObjectURL(file);
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = 128; canvas.height = 128;
        const ctx = canvas.getContext('2d');
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, 128, 128);
        state.profile.avatarDataUrl = canvas.toDataURL('image/webp', 0.82);
        URL.revokeObjectURL(objUrl);
        saveState(); renderProfileModal();
        showToast('Foto de perfil actualizada', 'success');
      };
      img.src = objUrl;
    } catch {
      showToast('No se pudo procesar la imagen.', 'error');
    } finally {
      e.target.value = '';
    }
  });

  // Color pickers en Preferencias
  document.getElementById('tenColorPaletteGrid')?.addEventListener('input', (e) => {
    const idx = e.target.dataset?.colorIdx;
    if (idx !== undefined) {
      state.chordColors[Number(idx)] = e.target.value;
      state.activeChordColor = e.target.value;
      applyRootHtmlClasses(); saveState();
    }
  });

  document.getElementById('prefViewModeSelect')?.addEventListener('change', (e) => {
    state.initialViewMode = e.target.value;
    saveState();
  });

  document.getElementById('sharedCategorySelect')?.addEventListener('change', () => {
    populateSharedItemSelect();
  });

  document.getElementById('inboxRouteFolderChk')?.addEventListener('change', (e) => {
    state.inboxRouteFolder = Boolean(e.target.checked);
    saveState();
  });

  document.getElementById('backupReminderDaysSelect')?.addEventListener('change', (e) => {
    state.profile.backupReminderDays = Number(e.target.value) || 0;
    saveState();
    showToast('Recordatorio de respaldo actualizado');
  });

  document.getElementById('requireLoginOnBootChk')?.addEventListener('change', (e) => {
    state.profile.requireLoginOnBoot = Boolean(e.target.checked);
    saveState();
  });

  document.getElementById('profileAuthForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('authEmailInput')?.value.trim();
    const pass = document.getElementById('authPassInput')?.value || '';
    const nameInput = document.getElementById('authNameInput')?.value.trim();
    if (!email || !pass) { showToast('Completa correo y contraseña.', 'warning'); return; }
    const isReg = currentProfileAuthMode === 'register';
    try {
      const resp = await fetch('/api/auth-sync', {
        method: 'POST',
        headers: getAuthSyncHeaders(),
        body: JSON.stringify({ action: isReg ? 'signup' : 'login', email, password: pass, name: nameInput || email.split('@')[0] })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) throw new Error(data.error || 'No se pudo autenticar.');
      state.profile.loggedIn = true;
      state.profile.email = email;
      state.profile.userId = data.user?.id || '';
      state.profile.accessToken = data.session?.access_token || '';
      state.profile.refreshToken = data.session?.refresh_token || '';
      state.profile.name = data.user?.user_metadata?.name || (isReg && nameInput ? nameInput : (state.profile.name || email.split('@')[0] || 'Músico'));
      state.profile.profileCode = generateProfileCode(state.profile.name);
      state.sessionMode = 'cloud';
      saveState({ skipCloudSchedule: true });
      applyRootHtmlClasses();
      renderProfileModal();
      await syncPullFromSupabase({ silent: true });
      await onCloudSessionReady();
      showToast(`¡Cuenta conectada (${state.profile.name})!`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Auto-guardado de borrador en editor
  document.getElementById('editorContentTextarea')?.addEventListener('input', () => {
    if (!document.getElementById('editorItemId').value && document.getElementById('editorItemType').value === 'song') {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        title: document.getElementById('editorTitleInput').value,
        content: document.getElementById('editorContentTextarea').value
      }));
    }
  });

  // Pausa automática de auto-scroll al tocar pantalla manualmente
  ['wheel', 'touchstart'].forEach((evt) => {
    document.getElementById('mainWorkspace')?.addEventListener(evt, () => {
      if (runtime.autoScrollTimer) stopAutoScroll(true);
    }, { passive: true });
  });

  // Atajos de teclado en escritorio (←/→, Espacio, M, F, Escape)
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { closeAllTransientUi(); return; }
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;

    if (state.activeMode === 'songs') {
      if (event.key === ' ') { event.preventDefault(); toggleAutoScroll(); }
      else if (event.key.toLowerCase() === 'm') toggleMetronome();
      else if (event.key.toLowerCase() === 'f') openFullscreenStageOverlay();
      else if (event.key === 'ArrowRight') document.querySelector('[data-action="transpose-step"][data-step="1"]')?.click();
      else if (event.key === 'ArrowLeft') document.querySelector('[data-action="transpose-step"][data-step="-1"]')?.click();
    } else if (state.activeMode === 'scores') {
      if (event.key === 'ArrowRight') document.querySelector('[data-action="score-next-page"]')?.click();
      else if (event.key === 'ArrowLeft') document.querySelector('[data-action="score-prev-page"]')?.click();
    }
  });

  document.getElementById('appConfirmAcceptBtn')?.addEventListener('click', () => { if (runtime.confirmResolver) runtime.confirmResolver(true); });
  document.getElementById('appConfirmCancelBtn')?.addEventListener('click', () => { if (runtime.confirmResolver) runtime.confirmResolver(false); });
  document.getElementById('appPromptInput')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && runtime.confirmResolver) { e.preventDefault(); runtime.confirmResolver(true); } });

  document.getElementById('sidebarSearchInput')?.addEventListener('input', (e) => {
    if (state.activeMode === 'hub') return;
    state.modeUi[state.activeMode].searchQuery = e.target.value;
    document.getElementById('clearSearchBtn')?.classList.toggle('hidden', !e.target.value);
    renderActiveModeList(); saveState();
  });
  document.getElementById('sidebarSortSelect')?.addEventListener('change', (e) => { if (state.activeMode !== 'hub') { state.modeUi[state.activeMode].sortOrder = e.target.value; renderActiveModeList(); saveState(); } });
  document.getElementById('sidebarSourceSelect')?.addEventListener('change', (e) => { if (state.activeMode !== 'hub') { state.modeUi[state.activeMode].sourceFilter = e.target.value; renderActiveModeList(); saveState(); } });
  document.getElementById('sidebarScrollViewport')?.addEventListener('scroll', saveCurrentSidebarScroll, { passive: true });

  document.getElementById('songFolderQuickSelect')?.addEventListener('change', (e) => { const s = getActiveSong(); if (s) { s.folderId = e.target.value; saveState(); renderActiveModeList(); } });
  document.getElementById('scoreFolderQuickSelect')?.addEventListener('change', (e) => { const sc = getActiveScore(); if (sc) { sc.folderId = e.target.value; saveState(); renderActiveModeList(); } });
  document.getElementById('lyricFolderQuickSelect')?.addEventListener('change', (e) => { const l = getActiveLyric(); if (l) { l.folderId = e.target.value; saveState(); renderActiveModeList(); } });

  document.getElementById('fontSizeRange')?.addEventListener('input', (e) => { state.fontSize = Number(e.target.value); document.getElementById('fontSizeValue').textContent = `${state.fontSize} px`; document.getElementById('songSheetBody').style.fontSize = `${state.fontSize}px`; fitSongSheetToViewport(); saveState(); });
  document.getElementById('lineHeightRange')?.addEventListener('input', (e) => { state.lineHeight = Number(e.target.value); document.getElementById('lineHeightValue').textContent = state.lineHeight.toFixed(2); document.getElementById('songSheetBody').style.lineHeight = String(state.lineHeight); saveState(); });
  document.getElementById('scrollSpeedRange')?.addEventListener('input', (e) => { state.scrollSpeed = Number(e.target.value); document.getElementById('scrollSpeedValue').textContent = `${state.scrollSpeed}x`; saveState(); });
  document.getElementById('metronomeBpmRange')?.addEventListener('input', (e) => { state.metronomeBpm = Number(e.target.value); document.getElementById('metronomeBpmValue').textContent = String(state.metronomeBpm); document.getElementById('metronomeBpmBadge').textContent = `${state.metronomeBpm} BPM`; if (runtime.metronomeTimer) startMetronome(); saveState(); });

  document.getElementById('itemEditorForm')?.addEventListener('submit', (e) => { e.preventDefault(); saveEditorRecord({ addAnother: false }); });
  ;

  document.getElementById('medleyCreateForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = document.getElementById('medleyEditId')?.value.trim();
    const nameInput = document.getElementById('medleyNameInput');
    const name = nameInput.value.trim();
    const durationType = document.getElementById('medleyDurationSelect')?.value || 'permanent';
    const commonKey = document.getElementById('medleyCommonKeySelect')?.value || '';
    const songIds = [...runtime.medleyDraftSongIds];
    if (!name || songIds.length < 2) { showToast('Elige nombre y al menos 2 canciones en orden.', 'warning'); return; }
    const expiresAt = durationType === 'temporary' ? Date.now() + 5 * 24 * 60 * 60 * 1000 : null;
    const store = getMedleyStore(runtime.medleyContext === 'lyrics');
    if (editId) {
      const m = store.list.find((x) => x.id === editId);
      if (m) Object.assign(m, { name, songIds, durationType, expiresAt, commonKey: store.isLyrics ? '' : commonKey });
    } else {
      store.list.unshift({ id: `${store.isLyrics ? 'lyrmedley' : 'medley'}-${Date.now()}`, name, songIds, durationType, expiresAt, commonKey: store.isLyrics ? '' : commonKey });
    }
    document.getElementById('medleyEditId').value = '';
    nameInput.value = '';
    runtime.medleyDraftSongIds = [];
    saveState(); renderMedleyModalContent(); renderSidebarMedleyList();
    showToast(commonKey ? `Medley "${name}" guardado (Tono común: ${commonKey})` : `Medley "${name}" guardado`, 'success');
  });

  document.getElementById('bulkFileInput')?.addEventListener('change', async (e) => {
    if (e.target.files?.length) {
      await handleBulkFilesSelected(e.target.files);
      e.target.value = '';
    }
  });

  document.getElementById('bulkQueueList')?.addEventListener('input', (e) => {
    const idx = e.target.dataset?.bulkIdx;
    const field = e.target.dataset?.bulkField;
    if (idx !== undefined && field && runtime.bulkQueue[Number(idx)]) {
      runtime.bulkQueue[Number(idx)][field] = e.target.value;
    }
  });

  document.getElementById('bulkQueueList')?.addEventListener('change', (e) => {
    const idx = e.target.dataset?.bulkIdx;
    const field = e.target.dataset?.bulkField;
    if (idx !== undefined && field && runtime.bulkQueue[Number(idx)]) {
      runtime.bulkQueue[Number(idx)][field] = e.target.value;
    }
  });

  document.getElementById('editorQuickFileInput')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const res = await readAnyMusicalFile(f);
      const first = Array.isArray(res) ? res[0] : res;
      const text = (first?.content || first?.text || '').trim();
      if (text) {
        if (!document.getElementById('editorTitleInput').value.trim()) {
          document.getElementById('editorTitleInput').value = cleanTitleFromFilename(first?.title || f.name);
        }
        document.getElementById('editorContentTextarea').value = text;
        if (!document.getElementById('editorKeyInput').value.trim()) {
          document.getElementById('editorKeyInput').value = first?.key || detectKey(text) || '';
        }
        if (runtime.visualPlacerActive) renderVisualPlacer();
        showToast(`Archivo "${f.name}" cargado al editor`, 'success');
      }
    } catch {
      showToast('No se pudo leer el archivo seleccionado.', 'error');
    }
    e.target.value = '';
  });

  document.getElementById('scoreOverlayLayer')?.addEventListener('click', handleScoreOverlayClick);
  document.getElementById('universalFileInput')?.addEventListener('change', async (e) => { if (e.target.files?.length) { await processIncomingFiles(e.target.files); e.target.value = ''; } });
  document.getElementById('omrFileInput')?.addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) { runtime.omrPendingFile = f; document.getElementById('omrSelectedFileLabel').textContent = f.name; } });
  document.getElementById('omrCameraInput')?.addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) { runtime.omrPendingFile = f; document.getElementById('omrSelectedFileLabel').textContent = `📷 ${f.name}`; } });
  document.getElementById('ocrImageInput')?.addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) { runtime.pendingOcrFile = f; document.getElementById('ocrFileNameLabel').textContent = f.name; } });
  document.getElementById('ocrResultTextarea')?.addEventListener('input', syncOcrSaveButtons);
  window.addEventListener('resize', () => {
    syncMobileSidebarInert();
    fitSongSheetToViewport();
  });
  document.getElementById('backupRestoreInput')?.addEventListener('change', async (e) => { const f = e.target.files?.[0]; if (f) { await restoreBackupFromJsonFile(f); e.target.value = ''; } });
  document.getElementById('medleyExcelFileInput')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (f) await handleMedleyExcelFileChange(f);
  });
  document.getElementById('scoreMetaForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    saveScoreMetaForm();
  });
  document.getElementById('omrChatInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendOmrChatImprovement();
    }
  });
  document.getElementById('omrResultSheet')?.addEventListener('input', () => {
    renderOmrMeasuresAndCorrections();
  });
  document.getElementById('pdfChordInput')?.addEventListener('input', () => {
    renderScoreQuickChordsRow(getActiveScore());
  });
  document.getElementById('pdfKeyQuickSelect')?.addEventListener('change', (e) => {
    const sc = getActiveScore();
    const nextKey = e.target.value || 'C';
    if (sc) {
      sc.key = nextKey;
      sc.updatedAt = Date.now();
      saveState();
      renderScoreViewer();
      renderScoreQuickChordsRow(sc, { syncInputToTonic: true });
      showToast(`Tonalidad de la partitura cambiada a ${nextKey}`, 'success');
    } else {
      renderScoreQuickChordsRow({ key: nextKey }, { syncInputToTonic: true });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && runtime.scoreFullscreenActive) {
      closeScoreFullscreen();
    }
  });
  document.getElementById('scoreFsCanvasWrap')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget && runtime.scoreFullscreenActive) {
      closeScoreFullscreen();
    }
  });
  document.getElementById('lyricFontSizeRange')?.addEventListener('input', (e) => {
    state.lyricFontSize = Number(e.target.value) || 18;
    saveState();
    renderLyricViewer();
  });
  document.getElementById('lyricLineHeightRange')?.addEventListener('input', (e) => {
    state.lyricLineHeight = Number(e.target.value) || 1.6;
    saveState();
    renderLyricViewer();
  });
  document.getElementById('lyricScrollSpeedRange')?.addEventListener('input', (e) => {
    state.lyricScrollSpeed = Number(e.target.value) || 25;
    saveState();
    renderLyricViewer();
  });
  document.addEventListener('keydown', (e) => {
    if (!runtime.lyricProjectionActive) return;
    if (e.key === 'Escape') {
      closeLyricProjection();
    } else if (e.key === 'ArrowRight' || e.key === ' ') {
      e.preventDefault();
      if (runtime.lyricProjIdx < (runtime.lyricProjSlides?.length || 1) - 1) {
        runtime.lyricProjIdx += 1;
        renderLyricProjectionSlide();
      } else if (state.activeLyricMedleyId) {
        stepLyricMedley(1);
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (runtime.lyricProjIdx > 0) {
        runtime.lyricProjIdx -= 1;
        renderLyricProjectionSlide();
      } else if (state.activeLyricMedleyId) {
        stepLyricMedley(-1);
      }
    }
  });

  document.getElementById('medleyExcelPreview')?.addEventListener('input', (e) => {
    const idx = e.target.dataset?.exmIdx;
    const field = e.target.dataset?.exmField;
    if (idx !== undefined && field && runtime.pendingExcelMedleys[Number(idx)]) {
      runtime.pendingExcelMedleys[Number(idx)][field] = e.target.value;
    }
  });

  document.getElementById('medleyImportInput')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (f) {
      try {
        const m = JSON.parse(await f.text());
        if (m.name && Array.isArray(m.songIds)) { state.medleys.unshift({ ...m, id: `medley-${Date.now()}` }); saveState(); renderMedleyModalContent(); showToast('Medley importado', 'success'); }
      } catch { showToast('JSON de Medley inválido', 'error'); }
      e.target.value = '';
    }
  });

  let dragDepth = 0;
  const dropOverlay = document.getElementById('globalDropOverlay');
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); dragDepth++; dropOverlay?.classList.remove('hidden'); dropOverlay?.classList.add('flex'); } });
  window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) { dropOverlay?.classList.add('hidden'); dropOverlay?.classList.remove('flex'); } });
  window.addEventListener('drop', async (e) => { e.preventDefault(); dragDepth = 0; dropOverlay?.classList.add('hidden'); dropOverlay?.classList.remove('flex'); if (e.dataTransfer?.files?.length) await processIncomingFiles(e.dataTransfer.files); });

  // Pegado inteligente interno en el editor (limpia HTML/LaCuerda/CifraClub/ChordPro y extrae URLs pegadas)
  document.getElementById('editorContentTextarea')?.addEventListener('paste', async (e) => {
    const ta = e.currentTarget;
    const htmlData = e.clipboardData?.getData('text/html') || '';
    const plainData = e.clipboardData?.getData('text/plain') || '';
    const trimmedPlain = plainData.trim();

    // Si pega una URL directa sobre el editor vacío, extraer automáticamente la canción de esa web
    if (/^https?:\/\/\S+$/i.test(trimmedPlain) && !ta.value.trim()) {
      e.preventDefault();
      try {
        showToast('Importando desde la página...', 'info');
        const res = await searchOrExtractWeb(trimmedPlain);
        const first = res?.results?.[0];
        if (first?.content) {
          pushEditorUndo();
          ta.value = first.content;
          const titleEl = document.getElementById('editorTitleInput');
          const keyEl = document.getElementById('editorKeyInput');
          if (titleEl && !titleEl.value.trim() && first.title) titleEl.value = first.title;
          if (keyEl && !keyEl.value.trim() && (first.key || detectKey(first.content))) {
            keyEl.value = first.key || detectKey(first.content);
          }
          if (!document.getElementById('visualPlacerPanel')?.classList.contains('hidden')) renderVisualPlacer();
          showToast('Letra y acordes importados desde la web.', 'success');
        } else {
          ta.value = trimmedPlain;
        }
      } catch {
        ta.value = trimmedPlain;
      }
      return;
    }

    const needsSmartClean =
      (htmlData && /<pre[\s>]/i.test(htmlData)) ||
      /\{(?:t|title|key|tempo|bpm|soc|start_of_chorus|sov|sob|c|comment)/i.test(plainData) ||
      /\[([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[^[\]]{0,10}\]/.test(plainData) ||
      /[\u00A0\u200B\u200C\u200D\uFEFF\t]/.test(plainData);

    if (!needsSmartClean) return;

    e.preventDefault();
    const cleaned = cleanPastedSongContent(htmlData, plainData);
    pushEditorUndo();
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, start) + cleaned.text + ta.value.slice(end);
    const nextPos = start + cleaned.text.length;
    ta.setSelectionRange(nextPos, nextPos);

    const titleEl = document.getElementById('editorTitleInput');
    const keyEl = document.getElementById('editorKeyInput');
    const bpmEl = document.getElementById('editorBpmInput');
    if (titleEl && !titleEl.value.trim() && cleaned.title) titleEl.value = cleaned.title;
    if (keyEl && !keyEl.value.trim() && cleaned.key) keyEl.value = cleaned.key;
    if (bpmEl && cleaned.bpm) bpmEl.value = String(cleaned.bpm);
    if (!document.getElementById('visualPlacerPanel')?.classList.contains('hidden')) renderVisualPlacer();
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); runtime.deferredInstallPrompt = e;
    const btn = document.getElementById('installPwaBtn');
    btn?.classList.remove('hidden'); btn?.classList.add('inline-flex');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.profile.loggedIn && navigator.onLine !== false) {
      runtime.realtimeClient?.connect?.();
      runtime.chatController?.flushPendingOutbox?.();
      const now = Date.now();
      if (now - (runtime.lastVisibilityPullAt || 0) > 5000) {
        runtime.lastVisibilityPullAt = now;
        syncPullFromSupabase({ silent: true });
        runtime.chatController?.loadChats?.({ silent: true });
      }
    }
  });

  window.addEventListener('online', () => {
    updateLiveSyncHeaderPill();
    if (state.profile.loggedIn && state.sessionMode === 'cloud') {
      runtime.realtimeClient?.connect?.();
      syncPushToSupabase({ silent: true });
      runtime.chatController?.flushPendingOutbox?.();
    }
  });

  window.addEventListener('offline', () => {
    updateLiveSyncHeaderPill('offline');
  });

  // Fallback de seguridad cada 30 s solo si WebSocket no está en línea
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (state.sessionMode !== 'cloud' || !state.profile.loggedIn || navigator.onLine === false) return;
    if (runtime.realtimeClient?.getStatus?.() === 'live') return;
    const editorOpen = !document.getElementById('editorModal')?.classList.contains('hidden');
    const conflictOpen = !document.getElementById('syncConflictModal')?.classList.contains('hidden');
    if (editorOpen || conflictOpen) return;
    syncPullFromSupabase({ silent: true });
  }, 30000);

  // Renovación proactiva del token JWT cada 45 min para sesiones largas (> 1 h)
  setInterval(() => {
    proactiveRefreshSession();
  }, 45 * 60 * 1000);
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', async () => {
      try {
        const reg = await navigator.serviceWorker.register('./sw.js');
        if (reg.waiting) {
          runtime.waitingSwWorker = reg.waiting;
          document.getElementById('swUpdateBanner')?.classList.remove('hidden');
          document.getElementById('swUpdateBanner')?.classList.add('flex');
        }
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          nw?.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              runtime.waitingSwWorker = nw;
              document.getElementById('swUpdateBanner')?.classList.remove('hidden');
              document.getElementById('swUpdateBanner')?.classList.add('flex');
            }
          });
        });
      } catch {}
    });
  }
}

async function getCloudRealtimeConfig() {
  if (state.cloud.supabaseUrl && state.cloud.supabaseKey) {
    return { supabaseUrl: state.cloud.supabaseUrl, supabaseAnonKey: state.cloud.supabaseKey };
  }
  if (runtime.cloudConfigCache?.supabaseUrl && runtime.cloudConfigCache?.supabaseAnonKey) {
    return runtime.cloudConfigCache;
  }
  try {
    const resp = await fetch('/api/auth-sync?action=config', { headers: getAuthSyncHeaders() });
    const data = await resp.json().catch(() => ({}));
    if (data.supabaseUrl && data.supabaseAnonKey) {
      runtime.cloudConfigCache = { supabaseUrl: data.supabaseUrl, supabaseAnonKey: data.supabaseAnonKey };
      return runtime.cloudConfigCache;
    }
  } catch {}
  return null;
}

async function proactiveRefreshSession() {
  if (!state.profile.loggedIn || !state.profile.refreshToken || navigator.onLine === false) return;
  try {
    const resp = await fetch('/api/auth-sync', {
      method: 'POST',
      headers: getAuthSyncHeaders(),
      body: JSON.stringify({ action: 'refresh', refreshToken: state.profile.refreshToken })
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data.ok && data.newAccessToken) {
      state.profile.accessToken = data.newAccessToken;
      if (data.newRefreshToken) state.profile.refreshToken = data.newRefreshToken;
      saveState({ skipCloudSchedule: true });
      runtime.realtimeClient?.updateToken?.(data.newAccessToken);
    }
  } catch {}
}

function initRealtimeAndChat() {
  if (!runtime.realtimeClient) {
    runtime.realtimeClient = createRealtimeSyncClient({
      getConfig: getCloudRealtimeConfig,
      getAuth: () => state.profile,
      getRowId: getEffectiveCloudRowId,
      onSyncEvent: (ev) => {
        if (!state.profile.loggedIn || state.sessionMode !== 'cloud') return;
        if (ev?.source === 'tab' && ev.payload) {
          applyLightweightCloudPayload(ev.payload, 'replace');
          state.cloud.cloudUpdatedAt = ev.updatedAt || state.cloud.cloudUpdatedAt;
          saveState({ skipCloudSchedule: true });
          applyRootHtmlClasses();
          switchMode(state.activeMode);
          return;
        }
        const editorOpen = !document.getElementById('editorModal')?.classList.contains('hidden');
        if (!editorOpen) {
          syncPullFromSupabase({ silent: true, fromDevice: ev?.device || '' });
        }
      },
      onChatEvent: (ev) => {
        runtime.chatController?.onRealtimeEvent?.(ev);
      },
      onTypingEvent: (ev) => {
        runtime.chatController?.onTypingEvent?.(ev);
      },
      onStatusChange: (st) => {
        updateLiveSyncHeaderPill(st);
      }
    });
  }

  if (!runtime.chatController) {
    runtime.chatController = createChatAndShareController({
      getAuth: () => state.profile,
      getHeaders: getAuthSyncHeaders,
      getConnectedDevices: () => {
        registerCurrentDeviceInState();
        return state.connectedDevices || [];
      },
      onTokenRefreshed: (acc, ref) => {
        if (acc) {
          state.profile.accessToken = acc;
          runtime.realtimeClient?.updateToken?.(acc);
        }
        if (ref) state.profile.refreshToken = ref;
        saveState({ skipCloudSchedule: true });
      },
      buildSharePayloadSnapshot: (rawPayload, opts) => buildShareSnapshotWithOptions(rawPayload, opts),
      buildSharePayloadById: (kind, id) => buildShareSnapshotById(kind, id),
      getAllShareableItems: () => ([
        ...(state.songs || []).map((s) => ({ kind: 'song', kindLabel: 'Acordes', id: s.id, title: s.title, key: getEffectiveSongKey(s) })),
        ...(state.lyrics || []).map((l) => ({ kind: 'lyric', kindLabel: 'Letra', id: l.id, title: l.title, key: '' })),
        ...(state.medleys || []).map((m) => ({ kind: 'medley', kindLabel: 'Medley', id: m.id, title: m.name, key: m.commonKey || '' })),
        ...(state.scores || []).map((sc) => ({ kind: 'score', kindLabel: 'Partitura', id: sc.id, title: sc.title, key: sc.key || '' }))
      ]),
      isSharedItemAlreadySaved: (p) => {
        const norm = normalizeSearchStr(p.title || '');
        if (!norm) return false;
        if (p.kind === 'lyric') return (state.lyrics || []).some((l) => normalizeSearchStr(l.title) === norm);
        if (p.kind === 'medley') return (state.medleys || []).some((m) => normalizeSearchStr(m.name) === norm);
        if (p.kind === 'score') return (state.scores || []).some((sc) => normalizeSearchStr(sc.title) === norm);
        return (state.songs || []).some((s) => normalizeSearchStr(s.title) === norm);
      },
      openReceivedCardPreview: (payload) => openReceivedCardPreview(payload),
      notifyPeerPing: (peerId, data) => runtime.realtimeClient?.sendChatPing?.(peerId, data),
      sendTyping: (peerId, chatId) => runtime.realtimeClient?.sendTyping?.(peerId, chatId),
      isStageProtected: () => state.stageLocked || !document.getElementById('fullscreenOverlay')?.classList.contains('hidden') || runtime.lyricProjectionActive || runtime.scoreFullscreenActive,
      openModal: (id) => openModalById(id),
      closeModals: () => closeAllTransientUi(),
      openProfileModal: () => { renderProfileModal(); openModalById('profileModal'); },
      showToast
    });
  }
}

async function onCloudSessionReady() {
  if (!state.profile.loggedIn) return;
  registerCurrentDeviceInState();
  initRealtimeAndChat();
  await runtime.realtimeClient?.connect?.();
  await runtime.chatController?.syncMyPublicProfile?.();
  await runtime.chatController?.loadChats?.({ silent: true });
  await runtime.chatController?.flushPendingOutbox?.();
  updateSyncStatusBadges();
}

function buildShareSnapshotById(kind, id) {
  if (kind === 'song') {
    const s = (state.songs || []).find((x) => x.id === id);
    if (!s) return null;
    return buildShareSnapshotWithOptions({
      kind: 'song', kindLabel: 'Acordes', sourceId: s.id, title: s.title, artist: s.artist || '',
      key: getEffectiveSongKey(s), baseKey: s.key || 'C', transpose: s.transpose || 0, bpm: s.bpm || 95,
      content: s.content || '', privateNote: state.privateNotes?.[s.id] || '', hasPrivateNote: Boolean(state.privateNotes?.[s.id])
    }, { useTransposed: true, includeNotes: false });
  }
  if (kind === 'lyric') {
    const l = (state.lyrics || []).find((x) => x.id === id);
    if (!l) return null;
    return { kind: 'lyric', sourceId: l.id, title: l.title, artist: l.artist || '', content: l.content || '' };
  }
  if (kind === 'score') {
    const sc = (state.scores || []).find((x) => x.id === id);
    if (!sc) return null;
    return { kind: 'score', sourceId: sc.id, title: sc.title, artist: sc.artist || '', key: sc.key || 'C', timeSignature: sc.timeSignature || '', harmonicSummary: sc.harmonicSummary || '', annotations: sc.annotations || {} };
  }
  if (kind === 'medley') {
    const m = (state.medleys || []).find((x) => x.id === id);
    if (!m) return null;
    const items = (m.songIds || []).map((sid) => state.songs.find((s) => s.id === sid)).filter(Boolean).map((s) => ({
      id: s.id, title: s.title, artist: s.artist || '', key: s.key || 'C', bpm: s.bpm || 95, content: s.content || ''
    }));
    return { kind: 'medley', sourceId: m.id, title: m.name, key: m.commonKey || '', commonKey: m.commonKey || '', items };
  }
  return null;
}

function buildShareSnapshotWithOptions(rawPayload, { useTransposed = true, includeNotes = false } = {}) {
  const out = { ...rawPayload };
  if (out.kind === 'song' && useTransposed && Number(out.transpose || 0) !== 0) {
    const lines = parseSongLines(out.content || '', Number(out.transpose), 'american', false);
    out.content = lines.map((r) => (r.type === 'chords' ? r.tokens.map((t) => t.display || t.text).join('') : r.text)).join('\n');
    out.key = transposeChord(out.baseKey || out.key || 'C', Number(out.transpose), 'american', false) || out.key;
    out.transpose = 0;
  } else if (out.kind === 'song' && !useTransposed) {
    out.key = out.baseKey || out.key || 'C';
    out.transpose = 0;
  }
  if (!includeNotes) delete out.privateNote;
  return out;
}

function buildCurrentShareModalSnapshot() {
  const activeMode = state.activeMode;
  if (activeMode === 'songs' && getActiveSong()) return buildShareSnapshotById('song', getActiveSong().id);
  if (activeMode === 'lyrics' && getActiveLyric()) return buildShareSnapshotById('lyric', getActiveLyric().id);
  if (activeMode === 'scores' && getActiveScore()) return buildShareSnapshotById('score', getActiveScore().id);
  return null;
}

async function openShareSheetForItem(kind, item) {
  initRealtimeAndChat();
  const snap = buildShareSnapshotById(kind, item.id);
  if (!snap) return;
  const labels = { song: 'Acordes', lyric: 'Letra', medley: 'Medley', score: 'Partitura' };
  await runtime.chatController.openShareSheet({
    ...snap,
    kindLabel: labels[kind] || 'Canción',
    baseKey: item.key || snap.key || 'C',
    transpose: item.transpose || 0,
    hasPrivateNote: Boolean(state.privateNotes?.[item.id])
  });
}

function openReceivedCardPreview(payload) {
  runtime.pendingReceivedCard = payload;
  const heading = document.getElementById('receivedCardHeading');
  const meta = document.getElementById('receivedCardMeta');
  const body = document.getElementById('receivedCardBody');
  const fldSel = document.getElementById('receivedCardFolderSelect');

  if (heading) heading.textContent = payload.title || 'Elemento recibido';
  if (meta) meta.textContent = `${payload.kind || 'song'}${payload.key ? ` · Tono ${payload.key}` : ''}${payload.bpm ? ` · ${payload.bpm} BPM` : ''}`;
  if (body) {
    body.textContent = payload.kind === 'medley' && Array.isArray(payload.items)
      ? payload.items.map((it, idx) => `${idx + 1}. ${it.title} (${it.key || 'C'})`).join('\n')
      : (payload.content || payload.harmonicSummary || '(Metadatos de partitura)');
  }
  if (fldSel) {
    const folders = payload.kind === 'lyric' ? state.lyricFolders : (payload.kind === 'score' ? state.scoreFolders : state.folders);
    fldSel.innerHTML = `<option value="Recibidos">Recibidos (automático)</option><option value="">Sin carpeta</option>` +
      (folders || []).map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name)}</option>`).join('');
  }
  openModalById('receivedCardPreviewModal');
}

async function saveReceivedCardItem(openAfter = false) {
  const p = runtime.pendingReceivedCard;
  if (!p) return;
  const folderChoice = document.getElementById('receivedCardFolderSelect')?.value ?? 'Recibidos';
  const now = Date.now();
  let savedId = '';
  let targetMode = 'songs';

  const resolveTargetFolder = (modeKey) => {
    if (folderChoice === 'Recibidos') return ensureFolderPathForMode(modeKey, 'Recibidos');
    return folderChoice;
  };

  if (p.kind === 'lyric') {
    targetMode = 'lyrics';
    const fldId = resolveTargetFolder('lyrics');
    const existing = state.lyrics.find((l) => normalizeSearchStr(l.title) === normalizeSearchStr(p.title || ''));
    if (existing) {
      const updateExisting = await askConfirm('Ya tienes esta letra', `"${existing.title}" ya existe en Letras. ¿Deseas actualizar la existente? (Pulsa Cancelar para guardarla como copia nueva)`, 'Actualizar existente');
      if (updateExisting) {
        existing.content = p.content || existing.content;
        existing.updatedAt = now;
        savedId = existing.id;
      }
    }
    if (!savedId) {
      savedId = `lyric-chat-${now}`;
      state.lyrics.unshift({
        id: savedId, title: p.title || 'Letra recibida', artist: p.artist || '',
        favorite: false, folderId: fldId, source: 'shared', createdAt: now, updatedAt: now, content: p.content || ''
      });
    }
    state.activeLyricId = savedId;
  } else if (p.kind === 'medley' && Array.isArray(p.items)) {
    targetMode = 'songs';
    const fldId = resolveTargetFolder('songs');
    const songIds = [];
    p.items.forEach((it, idx) => {
      let existing = state.songs.find((s) => normalizeSearchStr(s.title) === normalizeSearchStr(it.title || ''));
      if (!existing) {
        existing = {
          id: `song-chat-${now + idx}`, title: it.title || 'Canción', artist: it.artist || '',
          key: it.key || 'C', bpm: it.bpm || 95, transpose: 0, favorite: false,
          folderId: fldId, source: 'shared', createdAt: now + idx, updatedAt: now + idx, content: it.content || ''
        };
        state.songs.unshift(existing);
      }
      songIds.push(existing.id);
    });
    const mId = `medley-chat-${now}`;
    state.medleys.unshift({ id: mId, name: p.title || 'Medley compartido', songIds, commonKey: p.commonKey || '', durationType: 'permanent', createdAt: now });
    savedId = songIds[0] || '';
    if (savedId) state.activeSongId = savedId;
  } else if (p.kind === 'score') {
    targetMode = 'scores';
    const fldId = resolveTargetFolder('scores');
    savedId = `score-chat-${now}`;
    state.scores.unshift({
      id: savedId, title: p.title || 'Partitura compartida', artist: p.artist || '',
      key: p.key || 'C', timeSignature: p.timeSignature || '', harmonicSummary: p.harmonicSummary || '',
      annotations: p.annotations || {}, pageCount: 1, transpose: 0, favorite: false,
      folderId: fldId, source: 'shared', createdAt: now, updatedAt: now
    });
    state.activeScoreId = savedId;
  } else {
    targetMode = 'songs';
    const fldId = resolveTargetFolder('songs');
    const existing = state.songs.find((s) => normalizeSearchStr(s.title) === normalizeSearchStr(p.title || ''));
    if (existing) {
      const updateExisting = await askConfirm('Ya tienes esta canción', `"${existing.title}" ya existe en Acordes. ¿Deseas actualizar la existente? (Pulsa Cancelar para guardarla como copia nueva)`, 'Actualizar existente');
      if (updateExisting) {
        existing.content = p.content || existing.content;
        existing.key = p.key || existing.key;
        existing.updatedAt = now;
        savedId = existing.id;
      }
    }
    if (!savedId) {
      savedId = `song-chat-${now}`;
      state.songs.unshift({
        id: savedId, title: p.title || 'Canción compartida', artist: p.artist || '',
        key: p.key || 'C', bpm: p.bpm || 95, transpose: 0, favorite: false,
        folderId: fldId, source: 'shared', createdAt: now, updatedAt: now, content: p.content || ''
      });
    }
    if (p.privateNote && savedId) state.privateNotes[savedId] = p.privateNote;
    state.activeSongId = savedId;
  }

  runtime.pendingReceivedCard = null;
  saveState();
  closeAllTransientUi();
  if (openAfter) {
    runtime.chatController?.closeChatDrawer?.();
    switchMode(targetMode);
  } else {
    renderSidebarHeaderAndFolders();
    renderActiveModeList();
    renderHubCounters();
  }
  showToast('Guardado en tu atril', 'success');
}

async function initApp() {
  loadPersistedState();
  applyRootHtmlClasses();
  bindGlobalEvents();
  initRealtimeAndChat();
  await handleOAuthHashOnBoot();

  if (state.profile.loggedIn && state.sessionMode === 'cloud') {
    await onCloudSessionReady();
  }

  // Mostrar Login Gate si aún no eligió invitado/cuenta o si activó pedir cuenta al iniciar
  if (state.sessionMode === 'pending' || (state.profile.requireLoginOnBoot && !state.profile.loggedIn)) {
    document.getElementById('loginGateOverlay')?.classList.remove('hidden');
    document.getElementById('loginGateOverlay')?.classList.add('flex');
  }

  // Recordatorio suave cada 7 días sin respaldo manual
  const remDays = Number(state.profile.backupReminderDays ?? 7);
  if (!state.profile.lastBackupAt) {
    state.profile.lastBackupAt = Date.now();
    saveState({ skipCloudSchedule: true });
  } else if (remDays > 0 && (state.songs.length + state.lyrics.length > 0)) {
    if ((Date.now() - state.profile.lastBackupAt) > remDays * 24 * 60 * 60 * 1000) {
      setTimeout(() => {
        showToast('Recordatorio: lleva varios días sin descargar un respaldo desde Perfil.', 'info');
      }, 2600);
    }
  }

  // Leer ?mode= de shortcuts PWA o share_target
  const params = new URLSearchParams(window.location.search);
  const urlMode = params.get('mode');
  const startMode = ['hub', 'songs', 'scores', 'lyrics'].includes(urlMode)
    ? urlMode
    : (state.initialViewMode || state.activeMode || 'hub');

  switchMode(startMode);
  syncMobileSidebarInert();
  syncOcrSaveButtons();
  updateSyncStatusBadges();
  runtime.chatController?.updateUnreadBadgeUi?.();
  refreshAllLucideIcons();
  window.addEventListener('load', refreshAllLucideIcons, { once: true });
  registerServiceWorker();
  handleIncomingShareOrImport(params);
}

/**
 * Receptor interno de PWA Share Target (Android Compartir -> Atril Digital)
 * y enlaces directos / bookmarklet (?import_url=... o #import=...).
 */

async function handleIncomingShareOrImport(params) {
  const shareTitle = (params.get('share_title') || '').trim();
  const shareText = (params.get('share_text') || '').trim();
  const shareUrl = (params.get('share_url') || params.get('import_url') || '').trim();
  const hashImport = (window.location.hash || '').startsWith('#import=')
    ? decodeURIComponent(window.location.hash.slice('#import='.length))
    : '';

  const embeddedUrlMatch = !shareUrl ? shareText.match(/https?:\/\/\S+/i) : null;
  const targetUrl = shareUrl || (embeddedUrlMatch ? embeddedUrlMatch[0] : '');

  if (!targetUrl && !shareText && !hashImport) return;

  // Limpiar query/hash para evitar re-importar al recargar
  try {
    const cleanUrl = `${window.location.pathname}${params.get('mode') ? `?mode=${encodeURIComponent(params.get('mode'))}` : ''}`;
    window.history.replaceState({}, '', cleanUrl);
  } catch {}

  let title = shareTitle;
  let content = hashImport || shareText;
  let key = '';

  if (targetUrl) {
    try {
      const res = await searchOrExtractWeb(targetUrl);
      const first = res?.results?.[0];
      if (first?.content) {
        title = first.title || title;
        content = first.content;
        key = first.key || '';
      }
    } catch {
      // Si falla la extracción remota, conservar texto compartido si existía
    }
  }

  if (!content || !content.trim()) return;
  const cleaned = cleanPastedSongContent('', content);
  const finalContent = cleaned.text || content;
  const finalTitle = title || cleaned.title || 'Canción compartida';
  const isSong = detectTextHasChords(finalContent);
  const targetMode = isSong ? 'songs' : 'lyrics';

  switchMode(targetMode);
  openItemEditor(isSong ? 'song' : 'lyric', null);
  const titleEl = document.getElementById('editorTitleInput');
  const keyEl = document.getElementById('editorKeyInput');
  const ta = document.getElementById('editorContentTextarea');
  if (titleEl) titleEl.value = finalTitle;
  if (keyEl && isSong) keyEl.value = key || cleaned.key || detectKey(finalContent) || 'C';
  if (ta) ta.value = finalContent;
  showToast('Contenido compartido listo en el editor.', 'success');
}

initApp();
