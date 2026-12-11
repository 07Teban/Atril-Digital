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
  readAnyMusicalFile,
  convertPdfToWebpPages,
  convertImageFileToWebpPage,
  searchOrExtractWeb
} from './modules/file-readers.js';

import { runOcrPipeline } from './modules/ocr-engine.js';
import { parseMusicXML, parseMIDI, buildHarmonicAnalysisSummary } from './score-reader.js';

const STORAGE_KEY = 'atril_digital_state_v1';
const DRAFT_KEY = 'atril_digital_editor_draft_v1';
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
    songs: { searchQuery: '', filter: 'all', sourceFilter: 'all', sortOrder: 'title-asc', folderId: 'all', scrollTop: 0, recentIds: ['song-demo-1'] },
    scores: { searchQuery: '', filter: 'all', sourceFilter: 'all', sortOrder: 'updated-desc', folderId: 'all', scrollTop: 0, recentIds: [] },
    lyrics: { searchQuery: '', filter: 'all', sourceFilter: 'all', sortOrder: 'title-asc', folderId: 'all', scrollTop: 0, recentIds: ['lyric-demo-1'] }
  };
}

// ============================================================================
// ESTADO GLOBAL
// ============================================================================
const state = {
  sessionMode: 'pending', // 'pending' | 'guest' | 'cloud'
  initialViewMode: 'hub',
  activeMode: 'hub',
  theme: 'theme-warm',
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
    { id: 'fld-songs-himnos', name: 'Himnos Clásicos' },
    { id: 'fld-songs-adoracion', name: 'Adoración' }
  ],
  scoreFolders: [{ id: 'fld-scores-coro', name: 'Arreglos Corales' }],
  lyricFolders: [{ id: 'fld-lyrics-domingo', name: 'Servicio Domingo' }],

  customQuickChords: ['G', 'C', 'D', 'Em', 'Am7', 'D/F#'],
  medleys: [],
  activeMedley: null,
  trash: [],
  sharedInbox: [],
  modeUi: createInitialModeUi(),

  cloud: {
    supabaseUrl: '',
    supabaseKey: '',
    profileId: 'atril-principal',
    geminiApiKey: ''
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
  confirmResolver: null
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
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    const scalarKeys = [
      'sessionMode', 'initialViewMode', 'activeMode', 'theme', 'rehearsalMode', 'stageLocked',
      'desktopSidebarCollapsed', 'notation', 'accidentalPref', 'simplifyChords', 'lyricsOnly',
      'chordWeight', 'activeChordColor', 'fontSize', 'lineHeight', 'scrollSpeed', 'metronomeBpm',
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
    if (Array.isArray(saved.trash)) state.trash = saved.trash;
    if (Array.isArray(saved.sharedInbox)) state.sharedInbox = saved.sharedInbox;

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
    if (saved.cloud && typeof saved.cloud === 'object') {
      state.cloud = { ...state.cloud, ...saved.cloud };
    }
  } catch {
    // Continuar con estado por defecto
  }
}

function saveState() {
  try {
    const serializable = {
      sessionMode: state.sessionMode,
      initialViewMode: state.initialViewMode,
      activeMode: state.activeMode,
      theme: state.theme,
      rehearsalMode: state.rehearsalMode,
      stageLocked: state.stageLocked,
      desktopSidebarCollapsed: state.desktopSidebarCollapsed,
      notation: state.notation,
      accidentalPref: state.accidentalPref,
      simplifyChords: state.simplifyChords,
      lyricsOnly: state.lyricsOnly,
      chordWeight: state.chordWeight,
      chordColors: state.chordColors,
      activeChordColor: state.activeChordColor,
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
      trash: state.trash,
      sharedInbox: state.sharedInbox,
      modeUi: state.modeUi,
      cloud: state.cloud
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
  } catch {
    showToast('Almacenamiento local casi lleno. Revisa Diagnóstico.', 'warning');
  }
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
    'medleyModal', 'settingsModal', 'shareUserModal', 'fullscreenOverlay'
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
}

function openMobileSidebar() {
  if (state.activeMode === 'hub') return;
  state.mobileSidebarOpen = true;
  document.getElementById('appSidebar')?.classList.remove('-translate-x-full');
  document.getElementById('mobileSidebarBackdrop')?.classList.remove('hidden');
}

function closeMobileSidebar() {
  state.mobileSidebarOpen = false;
  document.getElementById('appSidebar')?.classList.add('-translate-x-full');
  document.getElementById('mobileSidebarBackdrop')?.classList.add('hidden');
}

// ============================================================================
// TEMAS, 10 COLORES, MODO ENSAYO Y BLOQUEO DE ESCENARIO
// ============================================================================
function applyRootHtmlClasses() {
  const html = document.documentElement;
  html.classList.remove('theme-warm', 'theme-oled', 'theme-contrast', 'chord-weight-bold', 'chord-weight-normal');
  html.classList.add(state.theme);
  html.classList.add(state.chordWeight === 'normal' ? 'chord-weight-normal' : 'chord-weight-bold');
  html.classList.toggle('rehearsal-mode', Boolean(state.rehearsalMode));
  html.classList.toggle('stage-locked', Boolean(state.stageLocked));

  // Aplicar color principal de acordes elegido de la paleta de 10 colores
  if (state.activeChordColor) {
    html.style.setProperty('--chord-color', state.activeChordColor);
  }

  const themeIcons = { 'theme-warm': 'sun-medium', 'theme-oled': 'moon-star', 'theme-contrast': 'contrast' };
  setLucideIcon('themeCycleIcon', themeIcons[state.theme] || 'sun-medium');
  setLucideIcon('stageLockIcon', state.stageLocked ? 'lock' : 'unlock');

  document.getElementById('stageLockBtn')?.classList.toggle('is-active-pill', state.stageLocked);
  const lockLabel = document.getElementById('stageLockLabel');
  if (lockLabel) lockLabel.textContent = state.stageLocked ? 'Bloqueado' : 'Escenario';
  document.getElementById('rehearsalModeBtn')?.classList.toggle('is-active-pill', state.rehearsalMode);

  const badge = document.getElementById('activeStatusBadge');
  if (badge) {
    if (state.stageLocked) badge.textContent = 'Escenario Bloqueado';
    else if (state.rehearsalMode) badge.textContent = 'Modo Ensayo Activo';
    else badge.textContent = state.sessionMode === 'cloud' ? 'Conectado a Nube' : 'Estudio & Escenario';
  }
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

  document.querySelectorAll('.mode-filter-btn').forEach((btn) => {
    btn.classList.toggle('is-active-tab', btn.dataset.filter === ui.filter);
  });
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

  if (targetMode === 'hub') {
    sidebar.classList.add('lg:hidden');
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
    sidebar.classList.toggle('lg:hidden', Boolean(state.desktopSidebarCollapsed));
    setLucideIcon('desktopSidebarIcon', state.desktopSidebarCollapsed ? 'panel-left-open' : 'panel-left-close');
  }

  document.querySelectorAll('[data-nav-mode]').forEach((btn) => {
    btn.classList.toggle('is-active-nav', btn.dataset.navMode === targetMode);
  });

  if (targetMode === 'hub') {
    renderHubCounters();
  } else {
    document.getElementById('songList').classList.toggle('hidden', targetMode !== 'songs');
    document.getElementById('scoreList').classList.toggle('hidden', targetMode !== 'scores');
    document.getElementById('lyricList').classList.toggle('hidden', targetMode !== 'lyrics');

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
  if (mode === 'scores') return { mode: 'scores', headerTitle: 'Partituras PDF / WebP', dotClass: 'bg-sky-500', itemsKey: 'scores', foldersKey: 'scoreFolders', listElementId: 'scoreList', activeIdKey: 'activeScoreId' };
  if (mode === 'lyrics') return { mode: 'lyrics', headerTitle: 'Almacén de Letras', dotClass: 'bg-amber-500', itemsKey: 'lyrics', foldersKey: 'lyricFolders', listElementId: 'lyricList', activeIdKey: 'activeLyricId' };
  return { mode: 'songs', headerTitle: 'Alabanzas y Acordes', dotClass: 'bg-emerald-500', itemsKey: 'songs', foldersKey: 'folders', listElementId: 'songList', activeIdKey: 'activeSongId' };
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

function getFilteredAndSortedItems(mode) {
  const cfg = getModeConfig(mode);
  const ui = state.modeUi[mode];
  const rawItems = state[cfg.itemsKey] || [];
  const q = (ui.searchQuery || '').trim().toLowerCase();

  let list = rawItems.filter((item) => {
    if (ui.folderId && ui.folderId !== 'all' && (item.folderId || '') !== ui.folderId) return false;
    if (ui.filter === 'favorites' && !item.favorite) return false;
    if (ui.filter === 'recent' && !ui.recentIds.includes(item.id)) return false;
    if (!matchesSourceFilter(item.source, ui.sourceFilter)) return false;
    if (q) {
      const hay = `${item.title || ''} ${item.artist || ''} ${item.key || ''} ${item.content || ''}`.toLowerCase();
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

  for (const fld of folders) {
    const isAct = ui.folderId === fld.id;
    html += `
      <div class="inline-flex items-center rounded-lg border overflow-hidden ${isAct ? 'is-active-tab' : 'studio-btn'}">
        <button type="button" data-action="select-folder-filter" data-folder-id="${escapeHtml(fld.id)}" class="px-2.5 py-1 text-xs font-medium">${escapeHtml(fld.name)}</button>
        <button type="button" data-action="rename-folder" data-folder-id="${escapeHtml(fld.id)}" data-stage-hide="true" class="px-1 py-1 text-[10px] opacity-70 hover:opacity-100">✎</button>
        <button type="button" data-action="delete-folder" data-folder-id="${escapeHtml(fld.id)}" data-stage-hide="true" class="px-1.5 py-1 text-[10px] text-red-500 opacity-75 hover:opacity-100">✕</button>
      </div>`;
  }
  chipsWrap.innerHTML = html;
}

function renderActiveModeList() {
  if (state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const ul = document.getElementById(cfg.listElementId);
  if (!ul) return;

  const items = getFilteredAndSortedItems(cfg.mode);
  const activeId = state[cfg.activeIdKey];
  const foldersMap = new Map((state[cfg.foldersKey] || []).map((f) => [f.id, f.name]));

  if (items.length === 0) {
    ul.innerHTML = `<li class="py-10 px-4 text-center"><p class="text-xs font-semibold studio-muted">No hay elementos que coincidan con el filtro.</p></li>`;
    return;
  }

  ul.innerHTML = items.map((item) => {
    const isSelected = item.id === activeId;
    const folderName = item.folderId ? foldersMap.get(item.folderId) : '';
    let badgeHtml = '';
    if (cfg.mode === 'songs') badgeHtml = `<span class="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">${escapeHtml(getEffectiveSongKey(item))}</span>`;
    else if (cfg.mode === 'scores') badgeHtml = `<span class="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-700">${item.pageCount || 1}p</span>`;

    return `
      <li class="border-none">
        <div class="group flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 transition cursor-pointer ${isSelected ? 'studio-list-active' : 'studio-list-item'}" data-action="open-list-item" data-item-mode="${cfg.mode}" data-item-id="${escapeHtml(item.id)}">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <span class="truncate text-sm font-semibold">${escapeHtml(item.title)}</span>
              ${badgeHtml}
            </div>
            <div class="flex items-center gap-2 text-[11px] studio-muted truncate mt-0.5">
              <span>${escapeHtml(item.artist || 'Sin autor')}</span>
              ${folderName ? `<span>• 📁 ${escapeHtml(folderName)}</span>` : ''}
            </div>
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

async function createFolderForActiveMode() {
  if (state.stageLocked || state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const name = await askInputPrompt(`Nueva carpeta en ${cfg.headerTitle}`, 'Nombre de la carpeta:', '', 'Ej. Repertorio Acústico');
  if (!name) return;
  const folder = { id: `fld-${cfg.mode}-${Date.now()}`, name };
  state[cfg.foldersKey].push(folder);
  state.modeUi[cfg.mode].folderId = folder.id;
  saveState();
  renderSidebarHeaderAndFolders();
  renderActiveModeList();
  refreshCurrentViewerFolderDropdown();
  showToast(`Carpeta "${name}" creada`, 'success');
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
  const ok = await askConfirm('Eliminar carpeta', `¿Quitar la carpeta "${folder.name}"? Los elementos quedarán sin carpeta.`);
  if (!ok) return;
  state[cfg.foldersKey] = state[cfg.foldersKey].filter((f) => f.id !== folderId);
  for (const item of state[cfg.itemsKey]) if (item.folderId === folderId) item.folderId = '';
  if (state.modeUi[cfg.mode].folderId === folderId) state.modeUi[cfg.mode].folderId = 'all';
  saveState();
  renderSidebarHeaderAndFolders();
  renderActiveModeList();
  refreshCurrentViewerFolderDropdown();
}

function populateFolderSelect(selectEl, folders, selectedId = '') {
  if (!selectEl) return;
  selectEl.innerHTML = `<option value="">Sin carpeta</option>` +
    folders.map((f) => `<option value="${escapeHtml(f.id)}" ${f.id === selectedId ? 'selected' : ''}>📁 ${escapeHtml(f.name)}</option>`).join('');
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
  metaEl.textContent = `${song.artist || 'Autor desconocido'} • ${song.bpm ? `${song.bpm} BPM` : 'Tempo libre'}`;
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
  if (fsOverlay && !fsOverlay.classList.contains('hidden')) {
    document.getElementById('fsSongTitle').textContent = song.title;
    document.getElementById('fsKeyBadge').textContent = effectiveKey;
    const fsBody = document.getElementById('fullscreenSheetBody');
    fsBody.style.fontSize = `${state.fontSize}px`;
    fsBody.style.lineHeight = String(state.lineHeight);
    fsBody.innerHTML = sheetBody.innerHTML;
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
// MEDLEYS (REORDENAR ↑/↓, EXPORTAR/IMPORTAR JSON, IMPRIMIR)
// ============================================================================
function openMedleyModal() {
  openModalById('medleyModal');
  renderMedleyModalContent();
}

function renderMedleyModalContent() {
  const checklist = document.getElementById('medleySongChecklist');
  const savedList = document.getElementById('medleySavedList');

  checklist.innerHTML = state.songs.length === 0
    ? '<p class="studio-muted p-2">Agrega canciones primero.</p>'
    : state.songs.map((s) => `
      <label class="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-amber-500/10 cursor-pointer">
        <span class="flex items-center gap-2 truncate">
          <input type="checkbox" name="medleySongId" value="${escapeHtml(s.id)}" class="accent-amber-600" />
          <span class="font-medium truncate">${escapeHtml(s.title)}</span>
        </span>
        <span class="text-[10px] font-bold text-emerald-700">${escapeHtml(getEffectiveSongKey(s))}</span>
      </label>`).join('');

  if (state.medleys.length === 0) {
    savedList.innerHTML = '<p class="text-xs studio-muted py-3">Aún no has guardado ningún Medley encadenado.</p>';
  } else {
    savedList.innerHTML = state.medleys.map((m) => {
      const titles = m.songIds.map((id) => state.songs.find((s) => s.id === id)?.title).filter(Boolean);
      return `
        <div class="rounded-xl border p-3 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0">
              <p class="text-xs font-bold truncate">${escapeHtml(m.name)} (${titles.length})</p>
              <p class="text-[11px] studio-muted truncate">${escapeHtml(titles.join(' → ') || 'Sin canciones')}</p>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" data-action="start-medley" data-medley-id="${escapeHtml(m.id)}" class="rounded-lg bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white">Iniciar</button>
              <button type="button" data-action="export-medley-json" data-medley-id="${escapeHtml(m.id)}" class="rounded-lg border px-2 py-1 text-[11px] studio-btn" title="Exportar JSON">JSON</button>
              <button type="button" data-action="print-medley" data-medley-id="${escapeHtml(m.id)}" class="rounded-lg border px-2 py-1 text-[11px] studio-btn" title="Imprimir Medley">🖨</button>
              <button type="button" data-action="delete-medley" data-medley-id="${escapeHtml(m.id)}" data-stage-hide="true" class="rounded-lg border px-2 py-1 text-xs text-red-600 studio-btn">✕</button>
            </div>
          </div>
          <div class="flex flex-wrap gap-1">
            ${m.songIds.map((sid, idx) => {
              const sg = state.songs.find((s) => s.id === sid);
              if (!sg) return '';
              return `<span class="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px]">
                ${escapeHtml(sg.title)}
                <button type="button" data-action="move-medley-song" data-medley-id="${escapeHtml(m.id)}" data-idx="${idx}" data-dir="-1" title="Subir">↑</button>
                <button type="button" data-action="move-medley-song" data-medley-id="${escapeHtml(m.id)}" data-idx="${idx}" data-dir="1" title="Bajar">↓</button>
              </span>`;
            }).join('')}
          </div>
        </div>`;
    }).join('');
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
}

function stepActiveMedley(delta) {
  if (!state.activeMedley) return;
  const total = state.activeMedley.songIds.length;
  state.activeMedley.index = (state.activeMedley.index + delta + total) % total;
  const nextSongId = state.activeMedley.songIds[state.activeMedley.index];
  if (nextSongId) {
    state.activeSongId = nextSongId;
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

  if (!score) {
    titleEl.textContent = 'Partituras PDF / WebP';
    metaEl.textContent = 'Sube un PDF o foto para comprimirlo a WebP en IndexedDB';
    pagesBadge.textContent = '0 págs';
    favBtn.textContent = '♡';
    document.getElementById('scorePageIndicator').textContent = 'Pág 0 / 0';
    document.getElementById('scoreTransposeLabel').textContent = '0 st';
    emptyState.classList.remove('hidden');
    canvasStage.classList.add('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  canvasStage.classList.remove('hidden');

  const totalPages = Math.max(1, score.pageCount || 1);
  if (state.activeScorePage >= totalPages) state.activeScorePage = 0;
  if (state.activeScorePage < 0) state.activeScorePage = 0;

  titleEl.textContent = score.title;
  metaEl.textContent = `${score.artist || 'Partitura en Atril'} • Tono ref: ${score.key || 'C'} • Paquete WebP offline`;
  pagesBadge.textContent = `${totalPages} ${totalPages === 1 ? 'pág' : 'págs'}`;
  favBtn.textContent = score.favorite ? '♥' : '♡';
  favBtn.classList.toggle('text-amber-500', Boolean(score.favorite));
  document.getElementById('scorePageIndicator').textContent = `Pág ${state.activeScorePage + 1} / ${totalPages}`;
  const st = score.transpose || 0;
  document.getElementById('scoreTransposeLabel').textContent = `${st > 0 ? '+' : ''}${st} st`;

  populateFolderSelect(document.getElementById('scoreFolderQuickSelect'), state.scoreFolders, score.folderId || '');

  canvasStage.style.width = `${state.scoreZoom}%`;
  const imgEl = document.getElementById('scorePageImage');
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

function renderScoreOverlayAnnotations(score) {
  const overlay = document.getElementById('scoreOverlayLayer');
  const annotateBtn = document.getElementById('toggleScoreAnnotateBtn');
  const annotateLbl = document.getElementById('scoreAnnotateLabel');
  if (!overlay) return;

  annotateBtn?.classList.toggle('is-active-pill', state.scoreAnnotateMode);
  if (annotateLbl) annotateLbl.textContent = state.scoreAnnotateMode ? 'Clic en hoja' : 'Añadir acorde';
  overlay.style.cursor = state.scoreAnnotateMode ? 'crosshair' : 'default';

  const pageKey = String(state.activeScorePage);
  const anns = (score.annotations && score.annotations[pageKey]) || [];
  const semitones = score.transpose || 0;

  overlay.innerHTML = anns.map((ann) => {
    const parsed = parseChord(ann.text);
    const display = parsed ? transposeChord(ann.text, semitones, state.notation, state.simplifyChords, state.accidentalPref) : ann.text;
    return `
      <div style="left:${ann.xPct}%; top:${ann.yPct}%;" class="score-annotation-badge absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-extrabold shadow-md">
        <button type="button" data-action="play-score-annotation" data-chord="${escapeHtml(display)}">${escapeHtml(display)}</button>
        <button type="button" data-action="edit-score-annotation" data-ann-id="${escapeHtml(ann.id)}" data-stage-hide="true" class="text-[10px] opacity-70 hover:opacity-100" title="Editar">✎</button>
        <button type="button" data-action="duplicate-score-annotation" data-ann-id="${escapeHtml(ann.id)}" data-stage-hide="true" class="text-[10px] opacity-70 hover:opacity-100" title="Duplicar">❐</button>
        <button type="button" data-action="remove-score-annotation" data-ann-id="${escapeHtml(ann.id)}" data-stage-hide="true" class="text-[10px] opacity-70 hover:opacity-100" title="Quitar">✕</button>
      </div>`;
  }).join('');
}

async function handleScoreOverlayClick(event) {
  if (!state.scoreAnnotateMode || state.stageLocked) return;
  if (event.target.closest('[data-action]')) return;
  const score = getActiveScore();
  if (!score) return;

  const overlay = document.getElementById('scoreOverlayLayer');
  const rect = overlay.getBoundingClientRect();
  const xPct = Math.max(4, Math.min(96, ((event.clientX - rect.left) / rect.width) * 100));
  const yPct = Math.max(4, Math.min(96, ((event.clientY - rect.top) / rect.height) * 100));

  const text = await askInputPrompt('Añadir acorde en partitura', 'Acorde o indicación (transponible):', '', 'Ej. Dm7, G/B');
  if (!text) return;

  if (!score.annotations) score.annotations = {};
  if (!Array.isArray(score.undoStack)) score.undoStack = [];
  score.undoStack.push(JSON.stringify(score.annotations));
  if (score.undoStack.length > 25) score.undoStack.shift();

  const pageKey = String(state.activeScorePage);
  if (!Array.isArray(score.annotations[pageKey])) score.annotations[pageKey] = [];
  score.annotations[pageKey].push({ id: `ann-${Date.now()}`, xPct: Number(xPct.toFixed(2)), yPct: Number(yPct.toFixed(2)), text });
  score.updatedAt = Date.now();
  saveState();
  renderScoreOverlayAnnotations(score);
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

async function runOmrThreeStepAnalysis() {
  const file = runtime.omrPendingFile;
  if (!file) { showToast('Selecciona primero un archivo MusicXML, MIDI, PDF o imagen.', 'warning'); return; }
  setOmrWizardStep(2);
  const progressLabel = document.getElementById('omrProgressText');
  const lower = file.name.toLowerCase();

  try {
    let analysis = null;
    runtime.omrPendingWebpPages = null;

    if (/\.(musicxml|mxl|xml)$/i.test(lower)) {
      progressLabel.textContent = 'Leyendo compases desde MusicXML...';
      analysis = await parseMusicXML(await file.arrayBuffer());
    } else if (/\.(mid|midi)$/i.test(lower)) {
      progressLabel.textContent = 'Analizando armonía desde MIDI...';
      analysis = parseMIDI(await file.arrayBuffer());
    } else {
      progressLabel.textContent = 'Comprimiendo WebP y consultando OMR...';
      const pages = (/\.pdf$/i.test(lower) || file.type === 'application/pdf')
        ? (await convertPdfToWebpPages(await file.arrayBuffer(), { scale: 1.5, quality: 0.82, maxPages: 4 })).pages
        : [await convertImageFileToWebpPage(file, { maxDimension: 1650, quality: 0.84 })];
      runtime.omrPendingWebpPages = pages;

      const imagesPayload = [];
      for (const p of pages.slice(0, 3)) {
        imagesPayload.push({ mimeType: p.blob.type || 'image/webp', data: await blobToBase64Data(p.blob) });
      }
      const headers = { 'Content-Type': 'application/json' };
      if (state.cloud.geminiApiKey) headers['X-Gemini-Api-Key'] = state.cloud.geminiApiKey;

      const resp = await fetch('/api/analyze-score', {
        method: 'POST', headers,
        body: JSON.stringify({ images: imagesPayload, hint: document.getElementById('omrHintInput').value.trim() })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) throw new Error(data.error || `Error OMR HTTP ${resp.status}`);
      analysis = buildHarmonicAnalysisSummary({ ...data.analysis, title: data.analysis.title || cleanTitleFromFilename(file.name) });
    }

    runtime.omrLastAnalysis = analysis;
    document.getElementById('omrResultTitle').value = analysis.title || cleanTitleFromFilename(file.name);
    document.getElementById('omrResultKey').value = analysis.key || 'C';
    document.getElementById('omrResultSheet').value = analysis.chordSheetText || '';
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
  const favBtn = document.getElementById('lyricFavBtn');
  const bodyEl = document.getElementById('lyricSheetBody');

  if (!lyric) {
    titleEl.textContent = 'Sin letras guardadas';
    metaEl.textContent = 'Importa documentos o crea una letra limpia';
    favBtn.textContent = '♡';
    bodyEl.textContent = 'No hay ninguna letra abierta.';
    return;
  }
  titleEl.textContent = lyric.title;
  metaEl.textContent = `${lyric.artist || 'Letra limpia'} • Lista para canto y proyección`;
  favBtn.textContent = lyric.favorite ? '♥' : '♡';
  favBtn.classList.toggle('text-amber-500', Boolean(lyric.favorite));
  populateFolderSelect(document.getElementById('lyricFolderQuickSelect'), state.lyricFolders, lyric.folderId || '');
  bodyEl.textContent = lyric.content || '';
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
  document.getElementById('duplicateWarningBar')?.classList.add('hidden');
  switchEditorTab('single');

  document.getElementById('editorItemType').value = type;
  document.getElementById('editorItemId').value = item?.id || '';
  document.getElementById('editorItemId').dataset.linkedLyricId = item?.linkedLyricId || '';

  const isSong = type === 'song';
  document.getElementById('editorModalHeading').textContent = item?.id ? (isSong ? 'Editar Canción' : 'Editar Letra') : (isSong ? 'Nueva Canción' : 'Nueva Letra');
  document.getElementById('editorTitleInput').value = item?.title || '';
  document.getElementById('editorArtistInput').value = item?.artist || '';
  document.getElementById('editorKeyInput').value = item?.key || '';
  document.getElementById('editorBpmInput').value = item?.bpm || '';

  document.getElementById('editorKeyInput').parentElement.classList.toggle('hidden', !isSong);
  document.getElementById('editorBpmInput').parentElement.classList.toggle('hidden', !isSong);
  document.getElementById('editorToolsBar').classList.toggle('hidden', !isSong);

  const folders = isSong ? state.folders : state.lyricFolders;
  const defaultFolder = item?.folderId ?? (isSong ? (state.modeUi.songs.folderId !== 'all' ? state.modeUi.songs.folderId : '') : (state.modeUi.lyrics.folderId !== 'all' ? state.modeUi.lyrics.folderId : ''));
  populateFolderSelect(document.getElementById('editorFolderSelect'), folders, defaultFolder);

  let initialContent = item?.content || '';
  // Restaurar borrador si es canción nueva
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
}

function pushEditorUndo() {
  const ta = document.getElementById('editorContentTextarea');
  if (!ta) return;
  runtime.editorUndoStack.push(ta.value);
  if (runtime.editorUndoStack.length > 30) runtime.editorUndoStack.shift();
}

function renderVisualPlacer() {
  const wrap = document.getElementById('visualPlacerWords');
  const ta = document.getElementById('editorContentTextarea');
  if (!wrap || !ta) return;
  const lines = ta.value.replace(/\r\n/g, '\n').split('\n');
  wrap.innerHTML = lines.map((line, lineIdx) => {
    if (!line.trim()) return '<div class="h-2"></div>';
    const words = line.split(/(\s+)/);
    return `<div>${words.map((w, wIdx) => (/^\s+$/.test(w) || !w ? escapeHtml(w) : `<button type="button" data-action="placer-insert-chord" data-line="${lineIdx}" data-word="${wIdx}" class="placer-word-btn">${escapeHtml(w)}</button>`)).join('')}</div>`;
  }).join('');
}

function saveEditorRecord({ addAnother = false, duplicateResolution = null } = {}) {
  const type = document.getElementById('editorItemType').value;
  const idInput = document.getElementById('editorItemId');
  let existingId = idInput.value.trim();
  const linkedLyricId = idInput.dataset.linkedLyricId || '';
  const title = document.getElementById('editorTitleInput').value.trim();
  const artist = document.getElementById('editorArtistInput').value.trim();
  const key = document.getElementById('editorKeyInput').value.trim();
  const bpm = Number(document.getElementById('editorBpmInput').value) || 0;
  const folderId = document.getElementById('editorFolderSelect').value;
  const rawContent = document.getElementById('editorContentTextarea').value.replace(/\r\n/g, '\n').trimEnd();

  if (!title || !rawContent.trim()) { showToast('Completa el título y el contenido.', 'warning'); return; }

  // Detector de duplicados en canciones nuevas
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
      if (song) Object.assign(song, { title, artist, key: inferredKey, bpm: bpm || song.bpm, folderId, content: rawContent, updatedAt: now });
    } else {
      const newSong = { id: `song-${now}`, title, artist, key: inferredKey, bpm: bpm || 96, transpose: 0, favorite: false, folderId, linkedLyricId, source: 'manual', createdAt: now, updatedAt: now, content: rawContent };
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
    const cleanLyrics = stripChordsToLyrics(rawContent) || rawContent.trim();
    if (existingId) {
      const lyric = state.lyrics.find((l) => l.id === existingId);
      if (lyric) Object.assign(lyric, { title, artist, folderId, content: cleanLyrics, updatedAt: now });
    } else {
      const newLyric = { id: `lyric-${now}`, title, artist, favorite: false, folderId, source: 'manual', createdAt: now, updatedAt: now, content: cleanLyrics };
      state.lyrics.unshift(newLyric);
      state.activeLyricId = newLyric.id;
      registerRecentOpen('lyrics', newLyric.id);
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
}

function importBulkSongsFromText() {
  const raw = document.getElementById('bulkTextInput').value.trim();
  if (!raw) return;
  const blocks = raw.split(/\n===\n/).map((b) => b.trim()).filter(Boolean);
  let count = 0;
  for (const blk of blocks) {
    const lines = blk.split('\n');
    const title = lines[0]?.trim() || `Canción ${count + 1}`;
    const content = lines.slice(1).join('\n').trim() || blk;
    const now = Date.now() + count;
    state.songs.unshift({
      id: `song-${now}`, title, artist: 'Carga Masiva', key: detectKey(content),
      bpm: 96, transpose: 0, favorite: false, folderId: '', source: 'imported',
      createdAt: now, updatedAt: now, content
    });
    count++;
  }
  saveState();
  closeAllTransientUi();
  switchMode('songs');
  showToast(`${count} canciones importadas en lote`, 'success');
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
      <button type="button" data-action="select-chord-color" data-color="${escapeHtml(hex)}" style="background-color:${escapeHtml(hex)}" class="h-8 w-full rounded-lg border-2 ${state.activeChordColor === hex ? 'border-amber-400 shadow-md' : 'border-transparent'}" title="Color ${idx + 1}"></button>
      <input type="color" data-color-idx="${idx}" value="${escapeHtml(hex)}" class="h-5 w-full cursor-pointer rounded border-none" aria-label="Personalizar color ${idx + 1}" />
    </div>`).join('');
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
          const newSong = {
            id: `song-${now}`, title: item.title, artist: item.artist || '',
            key: item.key || detectKey(item.content), bpm: item.analysis?.tempo || 96,
            transpose: 0, favorite: false, folderId: '', source: item.kind === 'score-analysis' ? 'omr' : 'imported',
            createdAt: now, updatedAt: now, content: item.content
          };
          state.songs.unshift(newSong);
          state.activeSongId = newSong.id;
          registerRecentOpen('songs', newSong.id);
          lastTargetMode = 'songs';
        } else {
          const newLyric = {
            id: `lyric-${now}`, title: item.title, artist: item.artist || '',
            favorite: false, folderId: '', source: 'imported', createdAt: now, updatedAt: now,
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
    statusLbl.textContent = `Completado (deskew: ${res.deskewAngle.toFixed(1)}°).`;
  } catch (err) {
    statusLbl.textContent = err.message || 'Error en OCR';
  }
}

function saveOcrOutputAs(targetKind) {
  const text = document.getElementById('ocrResultTextarea').value.trim();
  if (!text) return;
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
function exportFullBackupJson() {
  const blob = new Blob([JSON.stringify({ app: 'Atril Digital', version: 2, data: { songs: state.songs, scores: state.scores, lyrics: state.lyrics, folders: state.folders, scoreFolders: state.scoreFolders, lyricFolders: state.lyricFolders, medleys: state.medleys } }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `atril-digital-respaldo-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function restoreBackupFromJsonFile(file) {
  try {
    const parsed = JSON.parse(await file.text());
    const d = parsed.data || parsed;
    if (!Array.isArray(d.songs) && !Array.isArray(d.lyrics)) throw new Error('JSON inválido');
    if (!(await askConfirm('Restaurar respaldo', '¿Reemplazar biblioteca actual con este respaldo?'))) return;
    if (Array.isArray(d.songs)) state.songs = d.songs;
    if (Array.isArray(d.scores)) state.scores = d.scores;
    if (Array.isArray(d.lyrics)) state.lyrics = d.lyrics;
    if (Array.isArray(d.folders)) state.folders = d.folders;
    if (Array.isArray(d.scoreFolders)) state.scoreFolders = d.scoreFolders;
    if (Array.isArray(d.lyricFolders)) state.lyricFolders = d.lyricFolders;
    if (Array.isArray(d.medleys)) state.medleys = d.medleys;
    saveState(); closeAllTransientUi(); switchMode(state.activeMode);
    showToast('Biblioteca restaurada', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function saveCloudSettingsFromInputs() {
  state.cloud.supabaseUrl = document.getElementById('supabaseUrlInput').value.trim().replace(/\/$/, '');
  state.cloud.supabaseKey = document.getElementById('supabaseKeyInput').value.trim();
  state.cloud.profileId = document.getElementById('supabaseProfileInput').value.trim() || 'atril-principal';
  state.cloud.geminiApiKey = document.getElementById('customGeminiKeyInput').value.trim();
  saveState();
  showToast('Credenciales guardadas', 'success');
}

async function syncPushToSupabase() {
  saveCloudSettingsFromInputs();
  const { supabaseUrl, supabaseKey, profileId } = state.cloud;
  if (!supabaseUrl || !supabaseKey) { showToast('Configura Supabase URL y Key.', 'warning'); return; }
  try {
    const resp = await fetch(`${supabaseUrl}/rest/v1/atril_backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: supabaseKey, Authorization: `Bearer ${supabaseKey}`, Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ id: profileId, updated_at: new Date().toISOString(), payload: { songs: state.songs, scores: state.scores, lyrics: state.lyrics, folders: state.folders, scoreFolders: state.scoreFolders, lyricFolders: state.lyricFolders, medleys: state.medleys } })
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    showToast('Sincronizado en Supabase', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function syncPullFromSupabase() {
  saveCloudSettingsFromInputs();
  const { supabaseUrl, supabaseKey, profileId } = state.cloud;
  if (!supabaseUrl || !supabaseKey) { showToast('Configura Supabase URL y Key.', 'warning'); return; }
  try {
    const resp = await fetch(`${supabaseUrl}/rest/v1/atril_backups?id=eq.${encodeURIComponent(profileId)}&select=payload`, {
      headers: { apikey: supabaseKey, Authorization: `Bearer ${supabaseKey}` }
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const rows = await resp.json();
    if (!rows[0]?.payload) { showToast('Sin respaldo en nube para este perfil.', 'warning'); return; }
    Object.assign(state, rows[0].payload);
    saveState(); closeAllTransientUi(); switchMode(state.activeMode);
    showToast('Descargado desde Supabase', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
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
        document.getElementById('supabaseUrlInput').value = state.cloud.supabaseUrl || '';
        document.getElementById('supabaseKeyInput').value = state.cloud.supabaseKey || '';
        document.getElementById('supabaseProfileInput').value = state.cloud.profileId || 'atril-principal';
        document.getElementById('customGeminiKeyInput').value = state.cloud.geminiApiKey || '';
        document.getElementById('prefViewModeSelect').value = state.initialViewMode || 'hub';
        renderTenColorPalette();
        renderTrashList();
        updateStorageDiagnostics();
        openModalById('settingsModal');
        break;
      case 'switch-settings-tab': {
        const stab = actionEl.dataset.stab;
        ['prefs', 'cloud', 'inbox', 'diag'].forEach((t) => {
          document.getElementById(`settingsTab${t.charAt(0).toUpperCase() + t.slice(1)}`)?.classList.toggle('hidden', t !== stab);
        });
        document.querySelectorAll('.settings-tab-btn').forEach((b) => b.classList.toggle('is-active-tab', b.dataset.stab === stab));
        break;
      }
      case 'select-chord-color':
        state.activeChordColor = actionEl.dataset.color;
        applyRootHtmlClasses();
        renderTenColorPalette();
        saveState();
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
        saveState(); renderActiveModeList(); renderSongViewer();
        break;
      }
      case 'transpose-reset': {
        const s = getActiveSong();
        if (s) { s.transpose = 0; saveState(); renderActiveModeList(); renderSongViewer(); }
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
      case 'placer-insert-chord': {
        pushEditorUndo();
        const chord = document.getElementById('placerActiveChordInput').value.trim() || 'G';
        const lineIdx = Number(actionEl.dataset.line);
        const wordIdx = Number(actionEl.dataset.word);
        const ta = document.getElementById('editorContentTextarea');
        const lines = ta.value.replace(/\r\n/g, '\n').split('\n');
        const words = lines[lineIdx].split(/(\s+)/);
        words[wordIdx] = `[${chord}]` + words[wordIdx];
        lines[lineIdx] = words.join('');
        ta.value = lines.join('\n');
        renderVisualPlacer();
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
      case 'start-medley': {
        const m = state.medleys.find((x) => x.id === actionEl.dataset.medleyId);
        if (m && m.songIds.length) {
          state.activeMedley = { id: m.id, name: m.name, songIds: [...m.songIds], index: 0 };
          state.activeSongId = m.songIds[0];
          registerRecentOpen('songs', state.activeSongId);
          closeAllTransientUi(); switchMode('songs');
        }
        break;
      }
      case 'delete-medley':
        state.medleys = state.medleys.filter((m) => m.id !== actionEl.dataset.medleyId);
        if (state.activeMedley?.id === actionEl.dataset.medleyId) state.activeMedley = null;
        saveState(); renderMedleyModalContent(); renderActiveMedleyBanner();
        break;
      case 'medley-prev': stepActiveMedley(-1); break;
      case 'medley-next': stepActiveMedley(1); break;
      case 'medley-exit': state.activeMedley = null; renderActiveMedleyBanner(); break;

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
      case 'toggle-score-annotate': state.scoreAnnotateMode = !state.scoreAnnotateMode; if (getActiveScore()) renderScoreOverlayAnnotations(getActiveScore()); break;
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
      case 'omr-play-progression': {
        const chords = extractUniqueChords(document.getElementById('omrResultSheet').value, 0, 'american', false).slice(0, 8);
        chords.forEach((c, idx) => setTimeout(() => playChordAudio(c, 0, 0.9), idx * 650));
        break;
      }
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
        if (s) openShareModalWithPayload({ type: 'song', item: s });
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

  // Login Gate Form
  document.getElementById('loginGateForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    state.cloud.profileId = document.getElementById('gateProfileInput').value.trim() || 'atril-principal';
    state.cloud.supabaseUrl = document.getElementById('gateSbUrlInput').value.trim().replace(/\/$/, '');
    state.cloud.supabaseKey = document.getElementById('gateSbKeyInput').value.trim();
    state.sessionMode = 'cloud';
    document.getElementById('loginGateOverlay')?.classList.add('hidden');
    saveState(); applyRootHtmlClasses();
    if (state.cloud.supabaseUrl && state.cloud.supabaseKey) await syncPullFromSupabase();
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

  document.getElementById('fontSizeRange')?.addEventListener('input', (e) => { state.fontSize = Number(e.target.value); document.getElementById('fontSizeValue').textContent = `${state.fontSize} px`; document.getElementById('songSheetBody').style.fontSize = `${state.fontSize}px`; saveState(); });
  document.getElementById('lineHeightRange')?.addEventListener('input', (e) => { state.lineHeight = Number(e.target.value); document.getElementById('lineHeightValue').textContent = state.lineHeight.toFixed(2); document.getElementById('songSheetBody').style.lineHeight = String(state.lineHeight); saveState(); });
  document.getElementById('scrollSpeedRange')?.addEventListener('input', (e) => { state.scrollSpeed = Number(e.target.value); document.getElementById('scrollSpeedValue').textContent = `${state.scrollSpeed}x`; saveState(); });
  document.getElementById('metronomeBpmRange')?.addEventListener('input', (e) => { state.metronomeBpm = Number(e.target.value); document.getElementById('metronomeBpmValue').textContent = String(state.metronomeBpm); document.getElementById('metronomeBpmBadge').textContent = `${state.metronomeBpm} BPM`; if (runtime.metronomeTimer) startMetronome(); saveState(); });

  document.getElementById('itemEditorForm')?.addEventListener('submit', (e) => { e.preventDefault(); saveEditorRecord({ addAnother: false }); });
  document.getElementById('hubWebSearchForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = document.getElementById('hubWebSearchInput').value.trim();
    if (!q) return;
    const container = document.getElementById('hubWebResultsContainer');
    container.classList.remove('hidden');
    container.innerHTML = '<p class="text-xs studio-muted py-3">Buscando...</p>';
    try {
      const { results } = await searchOrExtractWeb(q);
      runtime.webResultsCache = results;
      container.innerHTML = results.length === 0 ? '<p class="text-xs studio-muted py-3">Sin resultados.</p>' : results.map((r, idx) => `
        <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3">
          <div class="min-w-0 flex-1"><p class="text-sm font-bold truncate">${escapeHtml(r.title)}</p><p class="text-xs studio-muted truncate">${escapeHtml(r.artist || 'Web')}</p></div>
          <div class="flex gap-1.5"><button type="button" data-action="import-web-result" data-idx="${idx}" data-dest="lyrics" class="rounded-lg border px-2.5 py-1.5 text-xs font-semibold studio-btn">+ Letras</button><button type="button" data-action="import-web-result" data-idx="${idx}" data-dest="songs" class="rounded-lg bg-emerald-700 px-2.5 py-1.5 text-xs font-semibold text-white">+ Acordes</button></div>
        </div>`).join('');
    } catch (err) { container.innerHTML = `<p class="text-xs text-red-500 py-2">${escapeHtml(err.message)}</p>`; }
  });

  document.getElementById('medleyCreateForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const nameInput = document.getElementById('medleyNameInput');
    const name = nameInput.value.trim();
    const checked = Array.from(document.querySelectorAll('input[name="medleySongId"]:checked')).map((el) => el.value);
    if (!name || checked.length < 2) { showToast('Elige nombre y al menos 2 canciones.', 'warning'); return; }
    state.medleys.unshift({ id: `medley-${Date.now()}`, name, songIds: checked });
    nameInput.value = ''; saveState(); renderMedleyModalContent();
  });

  document.getElementById('scoreOverlayLayer')?.addEventListener('click', handleScoreOverlayClick);
  document.getElementById('universalFileInput')?.addEventListener('change', async (e) => { if (e.target.files?.length) { await processIncomingFiles(e.target.files); e.target.value = ''; } });
  document.getElementById('omrFileInput')?.addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) { runtime.omrPendingFile = f; document.getElementById('omrSelectedFileLabel').textContent = f.name; } });
  document.getElementById('omrCameraInput')?.addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) { runtime.omrPendingFile = f; document.getElementById('omrSelectedFileLabel').textContent = `📷 ${f.name}`; } });
  document.getElementById('ocrImageInput')?.addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) { runtime.pendingOcrFile = f; document.getElementById('ocrFileNameLabel').textContent = f.name; } });
  document.getElementById('backupRestoreInput')?.addEventListener('change', async (e) => { const f = e.target.files?.[0]; if (f) { await restoreBackupFromJsonFile(f); e.target.value = ''; } });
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

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); runtime.deferredInstallPrompt = e;
    const btn = document.getElementById('installPwaBtn');
    btn?.classList.remove('hidden'); btn?.classList.add('inline-flex');
  });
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

function initApp() {
  loadPersistedState();
  applyRootHtmlClasses();
  bindGlobalEvents();

  // Mostrar Login Gate si aún no eligió invitado o nube
  if (state.sessionMode === 'pending') {
    document.getElementById('loginGateOverlay')?.classList.remove('hidden');
    document.getElementById('loginGateOverlay')?.classList.add('flex');
  }

  // Leer ?mode= de shortcuts PWA o share_target
  const params = new URLSearchParams(window.location.search);
  const urlMode = params.get('mode');
  const startMode = ['hub', 'songs', 'scores', 'lyrics'].includes(urlMode)
    ? urlMode
    : (state.initialViewMode || state.activeMode || 'hub');

  switchMode(startMode);
  refreshAllLucideIcons();
  window.addEventListener('load', refreshAllLucideIcons, { once: true });
  registerServiceWorker();
}

initApp();
