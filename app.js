/**
 * app.js
 * Motor principal de Atril Digital PWA.
 * - Estado global con aislamiento estricto por modo (state.modeUi para songs, scores, lyrics)
 * - 3 listados independientes en DOM (#songList, #scoreList, #lyricList) nunca mezclados
 * - Persistencia 100 % offline en localStorage + IndexedDB (paquetes WebP de partituras)
 * - Delegación única de eventos (cero listeners duplicados, cero alert/confirm/prompt nativos)
 * - Helper seguro setLucideIcon(id, name) que reemplaza el nodo completo antes de re-renderizar.
 */

import {
  parseChord,
  transposeChord,
  parseSongLines,
  extractUniqueChords,
  stripChordsToLyrics,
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
const IDB_NAME = 'AtrilDigitalScoresDB';
const IDB_VERSION = 1;
const IDB_STORE = 'score_packages';

// ============================================================================
// DATOS SEMILLA INICIALES (Para experiencia inmediata al primer arranque)
// ============================================================================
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
      title: ' Santo, Santo, Santo (Proyección)',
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
    songs: {
      searchQuery: '',
      filter: 'all', // 'all' | 'favorites' | 'recent'
      sourceFilter: 'all',
      sortOrder: 'title-asc',
      folderId: 'all',
      scrollTop: 0,
      recentIds: ['song-demo-1']
    },
    scores: {
      searchQuery: '',
      filter: 'all',
      sourceFilter: 'all',
      sortOrder: 'updated-desc',
      folderId: 'all',
      scrollTop: 0,
      recentIds: []
    },
    lyrics: {
      searchQuery: '',
      filter: 'all',
      sourceFilter: 'all',
      sortOrder: 'title-asc',
      folderId: 'all',
      scrollTop: 0,
      recentIds: ['lyric-demo-1']
    }
  };
}

// ============================================================================
// ESTADO GLOBAL
// ============================================================================
const state = {
  activeMode: 'hub', // 'hub' | 'songs' | 'scores' | 'lyrics'
  theme: 'theme-warm', // 'theme-warm' | 'theme-oled' | 'theme-contrast'
  rehearsalMode: false,
  stageLocked: false,
  desktopSidebarCollapsed: false,
  mobileSidebarOpen: false,

  notation: 'american', // 'american' | 'latin'
  simplifyChords: false,
  lyricsOnly: false,
  fontSize: 17,
  lineHeight: 1.65,
  scrollSpeed: 2,
  metronomeBpm: 100,

  activeSongId: 'song-demo-1',
  activeScoreId: null,
  activeScorePage: 0,
  scoreAnnotateMode: false,
  activeLyricId: 'lyric-demo-1',

  songs: createDefaultSongs(),
  scores: [], // Metadatos: { id, title, artist, pageCount, key, transpose, favorite, folderId, source, annotations: { [pageIdx]: [{ id, xPct, yPct, text }] }, undoStack: [], createdAt, updatedAt }
  lyrics: createDefaultLyrics(),

  // Carpetas independientes para los 3 modos
  folders: [
    { id: 'fld-songs-himnos', name: 'Himnos Clásicos' },
    { id: 'fld-songs-adoracion', name: 'Adoración' }
  ],
  scoreFolders: [
    { id: 'fld-scores-coro', name: 'Arreglos Corales' }
  ],
  lyricFolders: [
    { id: 'fld-lyrics-domingo', name: 'Servicio Domingo' }
  ],

  // Medleys encadenados
  medleys: [],
  activeMedley: null, // { id, name, songIds: [], index: 0 }

  // Papelera recuperable
  trash: [], // { trashId, itemType: 'song'|'score'|'lyric', deletedAt, item }

  // Estado aislado de UI por sección
  modeUi: createInitialModeUi(),

  // Credenciales opcionales nube
  cloud: {
    supabaseUrl: '',
    supabaseKey: '',
    profileId: 'atril-principal',
    geminiApiKey: ''
  }
};

// Estado efímero de runtime (no se guarda en localStorage)
const runtime = {
  autoScrollTimer: null,
  metronomeTimer: null,
  metronomeBeat: 0,
  deferredInstallPrompt: null,
  popoverChord: 'C',
  popoverInversion: 0,
  currentScoreObjectUrls: [],
  omrPendingFile: null,
  omrLastAnalysis: null,
  omrPendingWebpPages: null,
  webResultsCache: [],
  confirmResolver: null
};

// ============================================================================
// HELPER OBLIGATORIO DE ÍCONOS LUCIDE SIN CONGELARSE
// ============================================================================
export function setLucideIcon(id, name) {
  const existing = document.getElementById(id);
  if (!existing) return;

  const replacement = document.createElement('i');
  replacement.id = id;
  replacement.setAttribute('data-lucide', name);

  // Conservar clases de dimensión (evitando clases internas de svg previas)
  const cleanClasses = (existing.getAttribute('class') || 'h-4 w-4')
    .split(/\s+/)
    .filter((c) => c && !c.startsWith('lucide'))
    .join(' ');
  replacement.className = cleanClasses || 'h-4 w-4';

  existing.replaceWith(replacement);

  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons({
      nodes: [replacement]
    });
  }
}

function refreshAllLucideIcons(root = document) {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons({
      attrs: { 'stroke-width': 2 },
      nameAttr: 'data-lucide'
    });
  }
}

// ============================================================================
// INDEXEDDB PARA PAQUETES WEBP DE PARTITURAS
// ============================================================================
function openScoresDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'scoreId' });
      }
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
      'activeMode', 'theme', 'rehearsalMode', 'stageLocked', 'desktopSidebarCollapsed',
      'notation', 'simplifyChords', 'lyricsOnly', 'fontSize', 'lineHeight',
      'scrollSpeed', 'metronomeBpm', 'activeSongId', 'activeScoreId', 'activeLyricId'
    ];
    for (const k of scalarKeys) {
      if (saved[k] !== undefined) state[k] = saved[k];
    }

    if (Array.isArray(saved.songs)) state.songs = saved.songs;
    if (Array.isArray(saved.scores)) state.scores = saved.scores;
    if (Array.isArray(saved.lyrics)) state.lyrics = saved.lyrics;
    if (Array.isArray(saved.folders)) state.folders = saved.folders;
    if (Array.isArray(saved.scoreFolders)) state.scoreFolders = saved.scoreFolders;
    if (Array.isArray(saved.lyricFolders)) state.lyricFolders = saved.lyricFolders;
    if (Array.isArray(saved.medleys)) state.medleys = saved.medleys;
    if (Array.isArray(saved.trash)) state.trash = saved.trash;

    if (saved.modeUi && typeof saved.modeUi === 'object') {
      const defaults = createInitialModeUi();
      for (const mode of ['songs', 'scores', 'lyrics']) {
        state.modeUi[mode] = {
          ...defaults[mode],
          ...(saved.modeUi[mode] || {}),
          recentIds: Array.isArray(saved.modeUi[mode]?.recentIds)
            ? saved.modeUi[mode].recentIds
            : defaults[mode].recentIds
        };
      }
    }

    if (saved.cloud && typeof saved.cloud === 'object') {
      state.cloud = { ...state.cloud, ...saved.cloud };
    }
  } catch {
    // Continuar con estado semilla seguro si localStorage está corrupto
  }
}

function saveState() {
  try {
    const serializable = {
      activeMode: state.activeMode,
      theme: state.theme,
      rehearsalMode: state.rehearsalMode,
      stageLocked: state.stageLocked,
      desktopSidebarCollapsed: state.desktopSidebarCollapsed,
      notation: state.notation,
      simplifyChords: state.simplifyChords,
      lyricsOnly: state.lyricsOnly,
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
      medleys: state.medleys,
      trash: state.trash,
      modeUi: state.modeUi,
      cloud: state.cloud
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
  } catch {
    showToast('Almacenamiento local casi lleno. Libera elementos en la papelera.', 'warning');
  }
}

// ============================================================================
// SISTEMA DE TOASTS Y MODAL PROPIO (appConfirmModal) — CERO ALERT/CONFIRM/PROMPT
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
    const titleEl = document.getElementById('appConfirmTitle');
    const msgEl = document.getElementById('appConfirmMessage');
    const inputWrap = document.getElementById('appPromptInputWrapper');
    const inputEl = document.getElementById('appPromptInput');
    const acceptBtn = document.getElementById('appConfirmAcceptBtn');
    const cancelBtn = document.getElementById('appConfirmCancelBtn');

    titleEl.textContent = title;
    msgEl.textContent = message;
    acceptBtn.textContent = acceptText;
    cancelBtn.textContent = cancelText;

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
      if (inputMode) {
        resolve(confirmed ? inputEl.value.trim() : null);
      } else {
        resolve(Boolean(confirmed));
      }
    };

    setTimeout(() => {
      if (inputMode) inputEl.focus();
      else acceptBtn.focus();
    }, 30);
  });
}

function askConfirm(title, message, acceptText = 'Confirmar') {
  return openAppDialog({ title, message, acceptText, inputMode: false });
}

function askInputPrompt(title, message, defaultValue = '', placeholder = '') {
  return openAppDialog({
    title,
    message,
    acceptText: 'Guardar',
    inputMode: true,
    defaultValue,
    placeholder
  });
}

// ============================================================================
// LIMPIEZA AUTOMÁTICA DE UI AL NAVEGAR O PULSAR ESCAPE
// ============================================================================
function closeAllTransientUi() {
  const modalIds = [
    'chordPopover',
    'editorModal',
    'omrWizardModal',
    'ocrModal',
    'medleyModal',
    'settingsModal'
  ];

  for (const id of modalIds) {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('hidden');
      el.classList.remove('flex');
    }
  }

  if (runtime.confirmResolver) {
    runtime.confirmResolver(false);
  }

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
  const sidebar = document.getElementById('appSidebar');
  const backdrop = document.getElementById('mobileSidebarBackdrop');
  sidebar.classList.remove('-translate-x-full');
  backdrop.classList.remove('hidden');
}

function closeMobileSidebar() {
  state.mobileSidebarOpen = false;
  const sidebar = document.getElementById('appSidebar');
  const backdrop = document.getElementById('mobileSidebarBackdrop');
  if (sidebar) sidebar.classList.add('-translate-x-full');
  if (backdrop) backdrop.classList.add('hidden');
}

// ============================================================================
// GESTIÓN DE TEMAS, MODO ENSAYO Y BLOQUEO DE ESCENARIO REALES EN <HTML>
// ============================================================================
function applyRootHtmlClasses() {
  const html = document.documentElement;
  html.classList.remove('theme-warm', 'theme-oled', 'theme-contrast');
  html.classList.add(state.theme);

  html.classList.toggle('rehearsal-mode', Boolean(state.rehearsalMode));
  html.classList.toggle('stage-locked', Boolean(state.stageLocked));

  // Actualizar íconos dinámicos con setLucideIcon para no congelar SVGs
  const themeIcons = {
    'theme-warm': 'sun-medium',
    'theme-oled': 'moon-star',
    'theme-contrast': 'contrast'
  };
  setLucideIcon('themeCycleIcon', themeIcons[state.theme] || 'sun-medium');
  setLucideIcon('stageLockIcon', state.stageLocked ? 'lock' : 'unlock');

  const lockBtn = document.getElementById('stageLockBtn');
  const lockLabel = document.getElementById('stageLockLabel');
  if (lockBtn) {
    lockBtn.classList.toggle('is-active-pill', state.stageLocked);
  }
  if (lockLabel) {
    lockLabel.textContent = state.stageLocked ? 'Bloqueado' : 'Escenario';
  }

  const rehBtn = document.getElementById('rehearsalModeBtn');
  if (rehBtn) {
    rehBtn.classList.toggle('is-active-pill', state.rehearsalMode);
  }

  const badge = document.getElementById('activeStatusBadge');
  if (badge) {
    if (state.stageLocked) badge.textContent = 'Escenario Bloqueado';
    else if (state.rehearsalMode) badge.textContent = 'Modo Ensayo Activo';
    else badge.textContent = 'Estudio & Escenario';
  }
}

function toggleRehearsalMode() {
  state.rehearsalMode = !state.rehearsalMode;
  if (state.rehearsalMode) {
    closeMobileSidebar();
  }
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
  showToast(
    state.stageLocked
      ? 'Escenario bloqueado: controles de edición ocultos'
      : 'Escenario desbloqueado'
  );
}

function cycleTheme() {
  const order = ['theme-warm', 'theme-oled', 'theme-contrast'];
  const labels = {
    'theme-warm': 'Papel Ahuesado Cálido',
    'theme-oled': 'Negro Puro OLED',
    'theme-contrast': 'Alto Contraste Escenario'
  };
  const next = order[(order.indexOf(state.theme) + 1) % order.length];
  state.theme = next;
  applyRootHtmlClasses();
  saveState();
  showToast(`Tema aplicado: ${labels[next]}`);
}

// ============================================================================
// NAVEGACIÓN ENTRE LOS 4 ESPACIOS Y AISLAMIENTO DE STATE.MODEUI
// ============================================================================
function saveCurrentSidebarScroll() {
  const mode = state.activeMode;
  if (!['songs', 'scores', 'lyrics'].includes(mode)) return;
  const viewport = document.getElementById('sidebarScrollViewport');
  if (viewport) {
    state.modeUi[mode].scrollTop = viewport.scrollTop;
  }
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
    const active = btn.dataset.filter === ui.filter;
    btn.classList.toggle('is-active-tab', active);
  });
}

function restoreModeSidebarScroll(mode) {
  if (!['songs', 'scores', 'lyrics'].includes(mode)) return;
  const viewport = document.getElementById('sidebarScrollViewport');
  if (viewport) {
    viewport.scrollTop = state.modeUi[mode].scrollTop || 0;
  }
}

function switchMode(targetMode) {
  if (!['hub', 'songs', 'scores', 'lyrics'].includes(targetMode)) return;

  saveCurrentSidebarScroll();
  closeAllTransientUi();

  if (targetMode !== 'songs' && runtime.autoScrollTimer) {
    stopAutoScroll();
  }

  state.activeMode = targetMode;

  // Mostrar únicamente la vista seleccionada
  const views = {
    hub: document.getElementById('hubView'),
    songs: document.getElementById('songsView'),
    scores: document.getElementById('scoresView'),
    lyrics: document.getElementById('lyricsView')
  };

  for (const [key, el] of Object.entries(views)) {
    if (el) el.classList.toggle('hidden', key !== targetMode);
  }

  // Configurar visibilidad de Sidebar y botón de colapso en escritorio
  const sidebar = document.getElementById('appSidebar');
  const desktopToggleBtn = document.getElementById('desktopSidebarToggleBtn');
  const mobileMenuBtn = document.getElementById('mobileSidebarBtn');

  if (targetMode === 'hub') {
    sidebar.classList.add('lg:hidden');
    if (desktopToggleBtn) {
      desktopToggleBtn.disabled = true;
      desktopToggleBtn.classList.add('opacity-40', 'cursor-not-allowed');
    }
    if (mobileMenuBtn) {
      mobileMenuBtn.classList.add('invisible');
    }
  } else {
    if (mobileMenuBtn) mobileMenuBtn.classList.remove('invisible');
    if (desktopToggleBtn) {
      desktopToggleBtn.disabled = false;
      desktopToggleBtn.classList.remove('opacity-40', 'cursor-not-allowed');
    }
    sidebar.classList.toggle('lg:hidden', Boolean(state.desktopSidebarCollapsed));
    setLucideIcon(
      'desktopSidebarIcon',
      state.desktopSidebarCollapsed ? 'panel-left-open' : 'panel-left-close'
    );
  }

  // Actualizar estado activo de navegación superior e inferior
  document.querySelectorAll('[data-nav-mode]').forEach((btn) => {
    const active = btn.dataset.navMode === targetMode;
    btn.classList.toggle('is-active-nav', active);
  });

  if (targetMode === 'hub') {
    renderHubCounters();
  } else {
    // Alternar exclusivamente el contenedor UL correspondiente (#songList, #scoreList, #lyricList)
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
  const sidebar = document.getElementById('appSidebar');
  sidebar.classList.toggle('lg:hidden', state.desktopSidebarCollapsed);
  setLucideIcon(
    'desktopSidebarIcon',
    state.desktopSidebarCollapsed ? 'panel-left-open' : 'panel-left-close'
  );
  saveState();
}

// ============================================================================
// GESTIÓN DE CARPETAS, RECIENTES Y LISTADOS INDEPENDIENTES POR MODO
// ============================================================================
function getModeConfig(mode = state.activeMode) {
  if (mode === 'scores') {
    return {
      mode: 'scores',
      headerTitle: 'Partituras PDF / WebP',
      dotClass: 'bg-sky-500',
      itemsKey: 'scores',
      foldersKey: 'scoreFolders',
      listElementId: 'scoreList',
      activeIdKey: 'activeScoreId'
    };
  }
  if (mode === 'lyrics') {
    return {
      mode: 'lyrics',
      headerTitle: 'Almacén de Letras',
      dotClass: 'bg-emerald-500',
      itemsKey: 'lyrics',
      foldersKey: 'lyricFolders',
      listElementId: 'lyricList',
      activeIdKey: 'activeLyricId'
    };
  }
  return {
    mode: 'songs',
    headerTitle: 'Alabanzas y Acordes',
    dotClass: 'bg-amber-500',
    itemsKey: 'songs',
    foldersKey: 'folders',
    listElementId: 'songList',
    activeIdKey: 'activeSongId'
  };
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
    if (ui.folderId && ui.folderId !== 'all') {
      if ((item.folderId || '') !== ui.folderId) return false;
    }
    if (ui.filter === 'favorites' && !item.favorite) return false;
    if (ui.filter === 'recent' && !ui.recentIds.includes(item.id)) return false;
    if (!matchesSourceFilter(item.source, ui.sourceFilter)) return false;

    if (q) {
      const hay = `${item.title || ''} ${item.artist || ''} ${item.key || ''} ${item.content || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // En la pestaña Recientes, ordenar estrictamente por orden real de apertura reciente (recentIds)
  if (ui.filter === 'recent') {
    const rank = new Map(ui.recentIds.map((id, idx) => [id, idx]));
    list.sort((a, b) => (rank.get(a.id) ?? 9999) - (rank.get(b.id) ?? 9999));
    return list;
  }

  // Orden estándar configurado en el modo
  list = [...list];
  switch (ui.sortOrder) {
    case 'title-desc':
      list.sort((a, b) => (b.title || '').localeCompare(a.title || '', 'es'));
      break;
    case 'updated-desc':
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      break;
    case 'created-desc':
      list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      break;
    case 'title-asc':
    default:
      list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'es'));
      break;
  }

  return list;
}

function renderSidebarHeaderAndFolders() {
  if (state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const ui = state.modeUi[cfg.mode];
  const folders = state[cfg.foldersKey] || [];
  const totalItems = (state[cfg.itemsKey] || []).length;

  const dot = document.getElementById('sidebarColorDot');
  const titleEl = document.getElementById('sidebarModeTitle');
  const countEl = document.getElementById('sidebarCountText');

  if (dot) dot.className = `h-3 w-3 shrink-0 rounded-full ${cfg.dotClass}`;
  if (titleEl) titleEl.textContent = cfg.headerTitle;
  if (countEl) countEl.textContent = `${totalItems} ${totalItems === 1 ? 'elemento' : 'elementos'}`;

  // Renderizar chips de carpetas con edición y borrado propios del modo activo
  const chipsWrap = document.getElementById('sidebarFolderChips');
  if (!chipsWrap) return;

  const allActive = !ui.folderId || ui.folderId === 'all';
  let html = `<button type="button" data-action="select-folder-filter" data-folder-id="all" class="rounded-lg border px-2.5 py-1 text-xs font-medium ${allActive ? 'is-active-tab' : 'studio-btn'}">Todas</button>`;

  for (const fld of folders) {
    const isAct = ui.folderId === fld.id;
    html += `
      <div class="inline-flex items-center rounded-lg border overflow-hidden ${isAct ? 'is-active-tab' : 'studio-btn'}">
        <button type="button" data-action="select-folder-filter" data-folder-id="${escapeHtml(fld.id)}" class="px-2.5 py-1 text-xs font-medium">
          ${escapeHtml(fld.name)}
        </button>
        <button type="button" data-action="rename-folder" data-folder-id="${escapeHtml(fld.id)}" data-stage-hide="true" class="px-1 py-1 text-[10px] opacity-70 hover:opacity-100" title="Renombrar carpeta">✎</button>
        <button type="button" data-action="delete-folder" data-folder-id="${escapeHtml(fld.id)}" data-stage-hide="true" class="px-1.5 py-1 text-[10px] text-red-500 opacity-75 hover:opacity-100" title="Eliminar carpeta">✕</button>
      </div>`;
  }

  chipsWrap.innerHTML = html;
}

/**
 * Renderiza EXCLUSIVAMENTE el contenedor UL del modo activo (#songList, #scoreList o #lyricList).
 */
function renderActiveModeList() {
  if (state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const ul = document.getElementById(cfg.listElementId);
  if (!ul) return;

  const items = getFilteredAndSortedItems(cfg.mode);
  const activeId = state[cfg.activeIdKey];
  const foldersMap = new Map((state[cfg.foldersKey] || []).map((f) => [f.id, f.name]));

  if (items.length === 0) {
    ul.innerHTML = `
      <li class="py-10 px-4 text-center space-y-2">
        <p class="text-xs font-semibold studio-muted">No hay elementos que coincidan con el filtro actual.</p>
      </li>`;
    return;
  }

  ul.innerHTML = items.map((item) => {
    const isSelected = item.id === activeId;
    const folderName = item.folderId ? foldersMap.get(item.folderId) : '';
    let badgeHtml = '';

    if (cfg.mode === 'songs') {
      const effectiveKey = getEffectiveSongKey(item);
      badgeHtml = `<span class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-700">${escapeHtml(effectiveKey)}</span>`;
    } else if (cfg.mode === 'scores') {
      badgeHtml = `<span class="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-700">${item.pageCount || 1}p</span>`;
    }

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
          <button type="button" data-action="toggle-item-fav-inline" data-item-mode="${cfg.mode}" data-item-id="${escapeHtml(item.id)}" class="shrink-0 rounded-lg px-1.5 py-1 text-sm ${item.favorite ? 'text-amber-500' : 'studio-muted opacity-60 hover:opacity-100'}" title="Alternar favorita" aria-label="Favorita">
            ${item.favorite ? '♥' : '♡'}
          </button>
        </div>
      </li>`;
  }).join('');
}

function renderHubCounters() {
  const sCount = document.getElementById('hubSongsCount');
  const scCount = document.getElementById('hubScoresCount');
  const lCount = document.getElementById('hubLyricsCount');

  if (sCount) sCount.textContent = `${state.songs.length} ${state.songs.length === 1 ? 'canción' : 'canciones'}`;
  if (scCount) scCount.textContent = `${state.scores.length} ${state.scores.length === 1 ? 'partitura' : 'partituras'}`;
  if (lCount) lCount.textContent = `${state.lyrics.length} ${state.lyrics.length === 1 ? 'letra' : 'letras'}`;
}

// Operaciones CRUD de Carpetas en cualquiera de los 3 modos
async function createFolderForActiveMode() {
  if (state.stageLocked || state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const name = await askInputPrompt(
    `Nueva carpeta en ${cfg.headerTitle}`,
    'Escribe un nombre corto para organizar tu repertorio:',
    '',
    'Ej. Repertorio Acústico'
  );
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

  const nextName = await askInputPrompt('Renombrar carpeta', 'Nuevo nombre de la carpeta:', folder.name);
  if (!nextName) return;

  folder.name = nextName;
  saveState();
  renderSidebarHeaderAndFolders();
  renderActiveModeList();
  refreshCurrentViewerFolderDropdown();
  showToast('Carpeta actualizada');
}

async function deleteFolderForActiveMode(folderId) {
  if (state.stageLocked || state.activeMode === 'hub') return;
  const cfg = getModeConfig(state.activeMode);
  const folder = state[cfg.foldersKey].find((f) => f.id === folderId);
  if (!folder) return;

  const ok = await askConfirm(
    'Eliminar carpeta',
    `¿Quitar la carpeta "${folder.name}"? Los elementos dentro de ella NO se borrarán, solo quedarán sin carpeta.`
  );
  if (!ok) return;

  state[cfg.foldersKey] = state[cfg.foldersKey].filter((f) => f.id !== folderId);
  for (const item of state[cfg.itemsKey]) {
    if (item.folderId === folderId) item.folderId = '';
  }
  if (state.modeUi[cfg.mode].folderId === folderId) {
    state.modeUi[cfg.mode].folderId = 'all';
  }

  saveState();
  renderSidebarHeaderAndFolders();
  renderActiveModeList();
  refreshCurrentViewerFolderDropdown();
  showToast('Carpeta eliminada');
}

function populateFolderSelect(selectEl, folders, selectedId = '') {
  if (!selectEl) return;
  selectEl.innerHTML = `<option value="">Sin carpeta</option>` +
    folders.map((f) => `<option value="${escapeHtml(f.id)}" ${f.id === selectedId ? 'selected' : ''}>📁 ${escapeHtml(f.name)}</option>`).join('');
}

function refreshCurrentViewerFolderDropdown() {
  if (state.activeMode === 'songs') {
    const song = getActiveSong();
    populateFolderSelect(document.getElementById('songFolderQuickSelect'), state.folders, song?.folderId || '');
  } else if (state.activeMode === 'scores') {
    const score = getActiveScore();
    populateFolderSelect(document.getElementById('scoreFolderQuickSelect'), state.scoreFolders, score?.folderId || '');
  } else if (state.activeMode === 'lyrics') {
    const lyric = getActiveLyric();
    populateFolderSelect(document.getElementById('lyricFolderQuickSelect'), state.lyricFolders, lyric?.folderId || '');
  }
}

// ============================================================================
// VISOR 1: ACORDES (ANTES TECLADO)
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
  return transposeChord(baseKey, song.transpose || 0, state.notation, false);
}

function renderSongViewer() {
  const song = getActiveSong();
  const titleEl = document.getElementById('songViewerTitle');
  const metaEl = document.getElementById('songViewerMeta');
  const keyBadge = document.getElementById('songKeyBadge');
  const favBtn = document.getElementById('songFavBtn');
  const transLabel = document.getElementById('songTransposeLabel');
  const notationLabel = document.getElementById('notationToggleLabel');
  const sheetBody = document.getElementById('songSheetBody');
  const uniqueBar = document.getElementById('uniqueChordsBar');
  const diatonicWrap = document.getElementById('diatonicChordChips');

  // Actualizar controles de lectura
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
  notationLabel.textContent = state.notation === 'latin' ? 'Do Re Mi' : 'C D E';

  renderActiveMedleyBanner();

  if (!song) {
    titleEl.textContent = 'Sin canciones en Acordes';
    metaEl.textContent = 'Crea o importa una canción para comenzar.';
    keyBadge.textContent = '—';
    favBtn.textContent = '♡';
    uniqueBar.innerHTML = '';
    sheetBody.innerHTML = `<p class="studio-muted text-sm py-8 text-center">No hay ninguna canción seleccionada. Pulsa el botón + del listado lateral o importa un archivo.</p>`;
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

  // Cabecera para impresión limpia
  document.getElementById('printSongTitle').textContent = `${song.title} (${effectiveKey})`;
  document.getElementById('printSongMeta').textContent = song.artist || '';

  // Barra resumen de acordes únicos interactivos
  const uniqueChords = state.lyricsOnly
    ? []
    : extractUniqueChords(song.content, semitones, state.notation, state.simplifyChords);

  if (uniqueChords.length > 0) {
    uniqueBar.innerHTML = `<span class="text-[11px] font-semibold studio-muted shrink-0 mr-1">Acordes:</span>` +
      uniqueChords.map((ch) =>
        `<button type="button" data-action="open-chord-popover" data-chord="${escapeHtml(ch)}" class="chord-chip shrink-0 rounded-lg border px-2.5 py-0.5 text-xs font-bold transition">${escapeHtml(ch)}</button>`
      ).join('');
  } else {
    uniqueBar.innerHTML = '';
  }

  // Acordes diatónicos sugeridos
  const baseKeyAmer = transposeChord(
    song.key && parseChord(song.key) ? song.key : detectKey(song.content || ''),
    semitones,
    'american',
    false
  );
  const diatonics = getDiatonicChords(baseKeyAmer, state.notation);
  diatonicWrap.innerHTML = diatonics.map((d) =>
    `<button type="button" data-action="open-chord-popover" data-chord="${escapeHtml(d.chord)}" class="rounded-lg border px-2.5 py-1 text-xs font-semibold studio-btn">
      <span class="opacity-60 mr-1">${escapeHtml(d.roman)}</span>${escapeHtml(d.chord)}
    </button>`
  ).join('');

  // Renderizar líneas alineadas de la hoja
  const parsedLines = parseSongLines(song.content, semitones, state.notation, state.simplifyChords);
  sheetBody.style.fontSize = `${state.fontSize}px`;
  sheetBody.style.lineHeight = String(state.lineHeight);

  const htmlLines = [];
  for (const row of parsedLines) {
    if (row.type === 'empty') {
      htmlLines.push('<div class="h-4"></div>');
    } else if (row.type === 'section') {
      htmlLines.push(`<div class="song-section-tag mt-4 mb-1 inline-block rounded-md px-2 py-0.5 text-xs font-bold uppercase tracking-wider">${escapeHtml(row.text)}</div>`);
    } else if (row.type === 'chords') {
      if (state.lyricsOnly) continue;
      const lineSpans = row.tokens.map((tok) => {
        if (!tok.isChord) return escapeHtml(tok.display);
        return `<button type="button" data-action="open-chord-popover" data-chord="${escapeHtml(tok.display)}" class="chord-token">${escapeHtml(tok.display)}</button>`;
      }).join('');
      htmlLines.push(`<div class="chord-line whitespace-pre">${lineSpans}</div>`);
    } else if (row.type === 'lyrics') {
      htmlLines.push(`<div class="lyric-line whitespace-pre-wrap">${escapeHtml(row.text)}</div>`);
    }
  }

  sheetBody.innerHTML = htmlLines.join('');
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
  const notes = getChordNoteNames(chord, inv, state.notation);
  document.getElementById('chordPopoverNotes').textContent = `Notas activas: ${notes.join(' · ')}`;
  document.getElementById('chordPianoSvgContainer').innerHTML = renderPianoSVG(chord, inv, state.notation);

  document.querySelectorAll('.chord-inv-btn').forEach((btn) => {
    const active = Number(btn.dataset.inv) === inv;
    btn.classList.toggle('is-active-tab', active);
  });

  if (shouldPlayAudio) {
    playChordAudio(chord, inv);
  }
}

// Auto-scroll con velocidad configurable
function toggleAutoScroll() {
  if (runtime.autoScrollTimer) {
    stopAutoScroll();
  } else {
    startAutoScroll();
  }
}

function startAutoScroll() {
  stopAutoScroll();
  const viewport = document.getElementById('mainWorkspace');
  runtime.autoScrollTimer = setInterval(() => {
    const px = 0.65 * state.scrollSpeed;
    if (viewport && viewport.scrollHeight > viewport.clientHeight) {
      viewport.scrollTop += px;
    } else {
      window.scrollBy(0, px);
    }
  }, 45);
  document.getElementById('autoScrollToggleBtn')?.classList.add('is-active-pill');
  setLucideIcon('autoScrollIcon', 'pause');
}

function stopAutoScroll() {
  if (runtime.autoScrollTimer) {
    clearInterval(runtime.autoScrollTimer);
    runtime.autoScrollTimer = null;
  }
  document.getElementById('autoScrollToggleBtn')?.classList.remove('is-active-pill');
  setLucideIcon('autoScrollIcon', 'play');
}

// Metrónomo BPM preciso
function toggleMetronome() {
  if (runtime.metronomeTimer) {
    stopMetronome();
  } else {
    startMetronome();
  }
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

// Medleys
function openMedleyModal() {
  openModalById('medleyModal');
  renderMedleyModalContent();
}

function renderMedleyModalContent() {
  const checklist = document.getElementById('medleySongChecklist');
  const savedList = document.getElementById('medleySavedList');

  if (state.songs.length === 0) {
    checklist.innerHTML = '<p class="studio-muted p-2">Agrega canciones primero.</p>';
  } else {
    checklist.innerHTML = state.songs.map((s) => `
      <label class="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-amber-500/10 cursor-pointer">
        <span class="flex items-center gap-2 truncate">
          <input type="checkbox" name="medleySongId" value="${escapeHtml(s.id)}" class="accent-amber-600" />
          <span class="font-medium truncate">${escapeHtml(s.title)}</span>
        </span>
        <span class="text-[10px] font-bold text-amber-600">${escapeHtml(getEffectiveSongKey(s))}</span>
      </label>
    `).join('');
  }

  if (state.medleys.length === 0) {
    savedList.innerHTML = '<p class="text-xs studio-muted py-3">Aún no has guardado ningún Medley encadenado.</p>';
  } else {
    savedList.innerHTML = state.medleys.map((m) => {
      const titles = m.songIds
        .map((id) => state.songs.find((s) => s.id === id)?.title)
        .filter(Boolean);
      return `
        <div class="flex items-center justify-between gap-2 rounded-xl border p-3">
          <div class="min-w-0">
            <p class="text-xs font-bold truncate">${escapeHtml(m.name)} (${titles.length})</p>
            <p class="text-[11px] studio-muted truncate">${escapeHtml(titles.join(' → ') || 'Sin canciones')}</p>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" data-action="start-medley" data-medley-id="${escapeHtml(m.id)}" class="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700">Iniciar</button>
            <button type="button" data-action="delete-medley" data-medley-id="${escapeHtml(m.id)}" data-stage-hide="true" class="rounded-lg border px-2 py-1.5 text-xs text-red-600 studio-btn">✕</button>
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
  const nextIdx = (state.activeMedley.index + delta + total) % total;
  state.activeMedley.index = nextIdx;
  const nextSongId = state.activeMedley.songIds[nextIdx];
  if (nextSongId) {
    state.activeSongId = nextSongId;
    registerRecentOpen('songs', nextSongId);
    renderActiveModeList();
    renderSongViewer();
    saveState();
  }
}

// ============================================================================
// VISOR 2: PARTITURAS WEBP (INDEXEDDB) + CAPA TRANSPONIBLE CON UNDO + OMR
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
  for (const u of runtime.currentScoreObjectUrls) {
    URL.revokeObjectURL(u);
  }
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
  const pageIndicator = document.getElementById('scorePageIndicator');
  const transLabel = document.getElementById('scoreTransposeLabel');

  if (!score) {
    titleEl.textContent = 'Partituras PDF / WebP';
    metaEl.textContent = 'Sube un PDF o foto para comprimirlo a WebP en IndexedDB';
    pagesBadge.textContent = '0 págs';
    favBtn.textContent = '♡';
    pageIndicator.textContent = 'Pág 0 / 0';
    transLabel.textContent = '0 st';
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
  pageIndicator.textContent = `Pág ${state.activeScorePage + 1} / ${totalPages}`;
  const st = score.transpose || 0;
  transLabel.textContent = `${st > 0 ? '+' : ''}${st} st`;

  populateFolderSelect(document.getElementById('scoreFolderQuickSelect'), state.scoreFolders, score.folderId || '');

  // Cargar página WebP desde IndexedDB
  revokeCurrentScoreUrls();
  const pkg = await loadScorePackageFromIdb(score.id);
  const imgEl = document.getElementById('scorePageImage');

  if (pkg && Array.isArray(pkg.pages) && pkg.pages[state.activeScorePage]?.blob) {
    const url = URL.createObjectURL(pkg.pages[state.activeScorePage].blob);
    runtime.currentScoreObjectUrls.push(url);
    imgEl.src = url;
  } else {
    // Generar lienzo pautado limpio si la partitura provino solo de MusicXML/MIDI sin PDF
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
  ctx.fillText(`Tonalidad: ${score.key || 'C'}  •  Haz clic sobre cualquier compás para añadir acordes transponibles`, 60, 102);

  // Pentagramas guía limpios
  ctx.strokeStyle = '#d6d3d1';
  ctx.lineWidth = 1.2;
  for (let sys = 0; sys < 7; sys++) {
    const baseY = 170 + sys * 140;
    for (let l = 0; l < 5; l++) {
      const y = baseY + l * 12;
      ctx.beginPath();
      ctx.moveTo(60, y);
      ctx.lineTo(840, y);
      ctx.stroke();
    }
    for (let bar = 0; bar <= 4; bar++) {
      const x = 60 + bar * 195;
      ctx.beginPath();
      ctx.moveTo(x, baseY);
      ctx.lineTo(x, baseY + 48);
      ctx.stroke();
    }
  }

  if (score.harmonicSummary) {
    ctx.fillStyle = '#292524';
    ctx.font = '15px monospace';
    const lines = String(score.harmonicSummary).split('\n').slice(0, 14);
    lines.forEach((ln, idx) => {
      ctx.fillText(ln, 70, 155 + idx * 70);
    });
  }

  return canvas.toDataURL('image/webp', 0.85);
}

function renderScoreOverlayAnnotations(score) {
  const overlay = document.getElementById('scoreOverlayLayer');
  const annotateBtn = document.getElementById('toggleScoreAnnotateBtn');
  const annotateLbl = document.getElementById('scoreAnnotateLabel');
  if (!overlay) return;

  annotateBtn?.classList.toggle('is-active-pill', state.scoreAnnotateMode);
  if (annotateLbl) {
    annotateLbl.textContent = state.scoreAnnotateMode ? 'Clic en hoja para fijar' : 'Añadir acorde en hoja';
  }
  overlay.style.cursor = state.scoreAnnotateMode ? 'crosshair' : 'default';

  const pageKey = String(state.activeScorePage);
  const anns = (score.annotations && score.annotations[pageKey]) || [];
  const semitones = score.transpose || 0;

  overlay.innerHTML = anns.map((ann) => {
    const parsed = parseChord(ann.text);
    const display = parsed
      ? transposeChord(ann.text, semitones, state.notation, state.simplifyChords)
      : ann.text;

    return `
      <div style="left:${ann.xPct}%; top:${ann.yPct}%;" class="score-annotation-badge absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-extrabold shadow-md">
        <button type="button" data-action="play-score-annotation" data-chord="${escapeHtml(display)}">${escapeHtml(display)}</button>
        <button type="button" data-action="remove-score-annotation" data-ann-id="${escapeHtml(ann.id)}" data-stage-hide="true" class="ml-0.5 text-[10px] opacity-70 hover:opacity-100" title="Quitar">✕</button>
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

  const text = await askInputPrompt(
    'Añadir acorde o anotación en partitura',
    'Si escribes un acorde (ej. F#m7, Sol, Bb/D) se transpondrá automáticamente con los botones − / +:',
    '',
    'Ej. Dm7, G/B o Coda'
  );
  if (!text) return;

  if (!score.annotations) score.annotations = {};
  if (!Array.isArray(score.undoStack)) score.undoStack = [];

  // Guardar snapshot para Deshacer (Undo)
  score.undoStack.push(JSON.stringify(score.annotations));
  if (score.undoStack.length > 25) score.undoStack.shift();

  const pageKey = String(state.activeScorePage);
  if (!Array.isArray(score.annotations[pageKey])) score.annotations[pageKey] = [];
  score.annotations[pageKey].push({
    id: `ann-${Date.now()}`,
    xPct: Number(xPct.toFixed(2)),
    yPct: Number(yPct.toFixed(2)),
    text
  });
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
  const previous = score.undoStack.pop();
  score.annotations = JSON.parse(previous);
  score.updatedAt = Date.now();
  saveState();
  renderScoreOverlayAnnotations(score);
  showToast('Última anotación deshecha');
}

async function importPdfOrImageToScores(file) {
  const title = cleanTitleFromFilename(file.name);
  showToast(`Comprimiendo "${title}" a paquete WebP ligero...`);

  let pages = [];
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    const buf = await file.arrayBuffer();
    const res = await convertPdfToWebpPages(buf, { scale: 1.6, quality: 0.82 });
    pages = res.pages;
  } else {
    const singlePage = await convertImageFileToWebpPage(file, { maxDimension: 1800, quality: 0.84 });
    pages = [singlePage];
  }

  const scoreId = `score-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  await saveScorePackageToIdb(scoreId, pages);

  const newScore = {
    id: scoreId,
    title,
    artist: '',
    pageCount: pages.length,
    key: 'C',
    transpose: 0,
    favorite: false,
    folderId: state.modeUi.scores.folderId !== 'all' ? state.modeUi.scores.folderId : '',
    source: 'imported',
    annotations: {},
    undoStack: [],
    createdAt: Date.now(),
    updatedAt: Date.now()
  };

  state.scores.unshift(newScore);
  state.activeScoreId = scoreId;
  state.activeScorePage = 0;
  registerRecentOpen('scores', scoreId);
  saveState();

  switchMode('scores');
  showToast(`Partitura guardada (${pages.length} págs WebP en IndexedDB)`, 'success');
}

// ============================================================================
// LECTOR DE PARTITURAS EN 3 PASOS (OMR / MusicXML / MIDI)
// ============================================================================
function setOmrWizardStep(stepNum) {
  [1, 2, 3].forEach((n) => {
    document.getElementById(`omrStepPanel${n}`)?.classList.toggle('hidden', n !== stepNum);
    const badge = document.getElementById(`omrStepBadge${n}`);
    if (badge) {
      badge.className = n === stepNum
        ? 'rounded-xl border px-3 py-2 text-center bg-sky-500/15 text-sky-700 font-bold'
        : 'rounded-xl border px-3 py-2 text-center studio-muted';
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
  if (!file) {
    showToast('Selecciona primero un archivo MusicXML, MIDI, PDF o imagen.', 'warning');
    return;
  }

  setOmrWizardStep(2);
  const progressLabel = document.getElementById('omrProgressText');
  const lower = file.name.toLowerCase();

  try {
    let analysis = null;
    runtime.omrPendingWebpPages = null;

    if (/\.(musicxml|mxl|xml)$/i.test(lower)) {
      progressLabel.textContent = 'Leyendo compases y voces desde MusicXML nativo...';
      const buf = await file.arrayBuffer();
      analysis = await parseMusicXML(buf);
    } else if (/\.(mid|midi)$/i.test(lower)) {
      progressLabel.textContent = 'Analizando pistas y armonía desde secuencia MIDI...';
      const buf = await file.arrayBuffer();
      analysis = parseMIDI(buf);
    } else {
      // PDF o Imagen -> Convertir a WebP ligero y enviar a Cloudflare Pages Function /api/analyze-score
      progressLabel.textContent = 'Preparando páginas WebP y consultando motor OMR...';
      let pages = [];
      if (/\.pdf$/i.test(lower) || file.type === 'application/pdf') {
        const buf = await file.arrayBuffer();
        const conv = await convertPdfToWebpPages(buf, { scale: 1.5, quality: 0.82, maxPages: 4 });
        pages = conv.pages;
      } else {
        const page = await convertImageFileToWebpPage(file, { maxDimension: 1650, quality: 0.84 });
        pages = [page];
      }
      runtime.omrPendingWebpPages = pages;

      const imagesPayload = [];
      for (const p of pages.slice(0, 3)) {
        const b64 = await blobToBase64Data(p.blob);
        imagesPayload.push({
          mimeType: p.blob.type || 'image/webp',
          data: b64
        });
      }

      const headers = { 'Content-Type': 'application/json' };
      if (state.cloud.geminiApiKey) {
        headers['X-Gemini-Api-Key'] = state.cloud.geminiApiKey;
      }

      const resp = await fetch('/api/analyze-score', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          images: imagesPayload,
          hint: document.getElementById('omrHintInput').value.trim()
        })
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `No se pudo completar OMR en servidor (HTTP ${resp.status}).`);
      }

      analysis = buildHarmonicAnalysisSummary({
        ...data.analysis,
        title: data.analysis.title || cleanTitleFromFilename(file.name)
      });
    }

    runtime.omrLastAnalysis = analysis;
    document.getElementById('omrResultTitle').value = analysis.title || cleanTitleFromFilename(file.name);
    document.getElementById('omrResultKey').value = analysis.key || 'C';
    document.getElementById('omrResultSheet').value = analysis.chordSheetText || '';
    setOmrWizardStep(3);
  } catch (err) {
    setOmrWizardStep(1);
    showToast(err.message || 'Error al analizar la partitura', 'error');
  }
}

function blobToBase64Data(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = String(reader.result || '');
      resolve(str.replace(/^data:[^;]+;base64,/, ''));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function saveOmrResultToScores() {
  const title = document.getElementById('omrResultTitle').value.trim() || 'Partitura OMR';
  const key = document.getElementById('omrResultKey').value.trim() || 'C';
  const sheet = document.getElementById('omrResultSheet').value.trim();

  const scoreId = `score-${Date.now()}`;
  const pages = runtime.omrPendingWebpPages || [];
  if (pages.length > 0) {
    await saveScorePackageToIdb(scoreId, pages);
  }

  // Pre-poblar primeros acordes detectados en la parte superior si se desea editar
  const newScore = {
    id: scoreId,
    title,
    artist: runtime.omrLastAnalysis?.composer || '',
    pageCount: Math.max(1, pages.length),
    key,
    transpose: 0,
    favorite: false,
    folderId: state.modeUi.scores.folderId !== 'all' ? state.modeUi.scores.folderId : '',
    source: 'omr',
    harmonicSummary: sheet,
    annotations: {},
    undoStack: [],
    createdAt: Date.now(),
    updatedAt: Date.now()
  };

  state.scores.unshift(newScore);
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
    id: `song-${Date.now()}`,
    title,
    artist: runtime.omrLastAnalysis?.composer || 'Extraído por Lector OMR',
    key,
    bpm: runtime.omrLastAnalysis?.tempo || 100,
    transpose: 0,
    favorite: false,
    folderId: '',
    source: 'omr',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    content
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
// VISOR 3: ALMACÉN DE LETRAS Y ACCIÓN "COLOCAR ACORDES EN TECLADO"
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
    metaEl.textContent = 'Importa documentos o crea una letra limpia para proyección';
    favBtn.textContent = '♡';
    bodyEl.textContent = 'No hay ninguna letra abierta en este momento.';
    return;
  }

  titleEl.textContent = lyric.title;
  metaEl.textContent = `${lyric.artist || 'Letra limpia'} • Lista para proyección o cifrado`;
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
    showToast('Letra limpia copiada al portapapeles para proyección', 'success');
  } catch {
    showToast('No se pudo acceder al portapapeles del navegador', 'error');
  }
}

/**
 * Acción directa "Colocar acordes en Teclado": vincula la letra limpia abriendo el editor de canciones en Acordes
 * con líneas espaciadas listas para escribir los acordes encima.
 */
function sendCurrentLyricToChordEditor() {
  if (state.stageLocked) return;
  const lyric = getActiveLyric();
  if (!lyric) return;

  // Verificar si ya existe canción vinculada con esta letra
  const existingLinked = state.songs.find((s) => s.linkedLyricId === lyric.id);
  if (existingLinked) {
    state.activeSongId = existingLinked.id;
    switchMode('songs');
    openItemEditor('song', existingLinked);
    return;
  }

  // Preparar plantilla dejando espacio sobre cada verso para colocar acordes cómodamente
  const preparedLines = String(lyric.content || '')
    .split('\n')
    .map((ln) => {
      const t = ln.trim();
      if (!t || /^\[.*\]$/.test(t)) return ln;
      return `\n${ln}`;
    })
    .join('\n')
    .replace(/^\n+/, '');

  switchMode('songs');
  openItemEditor('song', {
    id: '',
    title: lyric.title,
    artist: lyric.artist || '',
    key: 'C',
    bpm: 95,
    folderId: '',
    linkedLyricId: lyric.id,
    content: preparedLines
  });
  showToast('Letra cargada en el editor de Acordes lista para cifrar', 'info');
}

// ============================================================================
// EDITOR MODAL UNIFICADO (CANCIONES Y LETRAS) Y PAPELERA RECUPERABLE
// ============================================================================
function openItemEditor(type = 'song', item = null) {
  if (state.stageLocked) return;

  document.getElementById('editorItemType').value = type;
  document.getElementById('editorItemId').value = item?.id || '';
  document.getElementById('editorItemId').dataset.linkedLyricId = item?.linkedLyricId || '';

  const isSong = type === 'song';
  document.getElementById('editorModalHeading').textContent = item?.id
    ? (isSong ? 'Editar Canción con Acordes' : 'Editar Letra Limpia')
    : (isSong ? 'Nueva Canción en Acordes' : 'Nueva Letra en Almacén');

  document.getElementById('editorTitleInput').value = item?.title || '';
  document.getElementById('editorArtistInput').value = item?.artist || '';
  document.getElementById('editorKeyInput').value = item?.key || '';
  document.getElementById('editorBpmInput').value = item?.bpm || '';

  const keyWrap = document.getElementById('editorKeyInput').parentElement;
  const bpmWrap = document.getElementById('editorBpmInput').parentElement;
  keyWrap.classList.toggle('hidden', !isSong);
  bpmWrap.classList.toggle('hidden', !isSong);

  const folders = isSong ? state.folders : state.lyricFolders;
  const defaultFolder = item?.folderId ?? (
    isSong
      ? (state.modeUi.songs.folderId !== 'all' ? state.modeUi.songs.folderId : '')
      : (state.modeUi.lyrics.folderId !== 'all' ? state.modeUi.lyrics.folderId : '')
  );
  populateFolderSelect(document.getElementById('editorFolderSelect'), folders, defaultFolder);

  document.getElementById('editorContentTextarea').value = item?.content || '';
  openModalById('editorModal');
}

function handleEditorSubmit(event) {
  event.preventDefault();
  if (state.stageLocked) return;

  const type = document.getElementById('editorItemType').value;
  const idInput = document.getElementById('editorItemId');
  const existingId = idInput.value.trim();
  const linkedLyricId = idInput.dataset.linkedLyricId || '';

  const title = document.getElementById('editorTitleInput').value.trim();
  const artist = document.getElementById('editorArtistInput').value.trim();
  const key = document.getElementById('editorKeyInput').value.trim();
  const bpm = Number(document.getElementById('editorBpmInput').value) || 0;
  const folderId = document.getElementById('editorFolderSelect').value;
  const rawContent = document.getElementById('editorContentTextarea').value.replace(/\r\n/g, '\n').trimEnd();

  if (!title || !rawContent.trim()) {
    showToast('Completa el título y el contenido.', 'warning');
    return;
  }

  const now = Date.now();

  if (type === 'song') {
    const inferredKey = key || detectKey(rawContent);
    if (existingId) {
      const song = state.songs.find((s) => s.id === existingId);
      if (song) {
        song.title = title;
        song.artist = artist;
        song.key = inferredKey;
        song.bpm = bpm || song.bpm;
        song.folderId = folderId;
        song.content = rawContent;
        song.updatedAt = now;
      }
    } else {
      const newSong = {
        id: `song-${now}`,
        title,
        artist,
        key: inferredKey,
        bpm: bpm || 96,
        transpose: 0,
        favorite: false,
        folderId,
        linkedLyricId,
        source: 'manual',
        createdAt: now,
        updatedAt: now,
        content: rawContent
      };
      state.songs.unshift(newSong);
      state.activeSongId = newSong.id;
      registerRecentOpen('songs', newSong.id);
    }

    saveState();
    closeAllTransientUi();
    switchMode('songs');
    showToast('Canción guardada en Acordes', 'success');
  } else {
    const cleanLyrics = stripChordsToLyrics(rawContent) || rawContent.trim();
    if (existingId) {
      const lyric = state.lyrics.find((l) => l.id === existingId);
      if (lyric) {
        lyric.title = title;
        lyric.artist = artist;
        lyric.folderId = folderId;
        lyric.content = cleanLyrics;
        lyric.updatedAt = now;
      }
    } else {
      const newLyric = {
        id: `lyric-${now}`,
        title,
        artist,
        favorite: false,
        folderId,
        source: 'manual',
        createdAt: now,
        updatedAt: now,
        content: cleanLyrics
      };
      state.lyrics.unshift(newLyric);
      state.activeLyricId = newLyric.id;
      registerRecentOpen('lyrics', newLyric.id);
    }

    saveState();
    closeAllTransientUi();
    switchMode('lyrics');
    showToast('Letra guardada en el Almacén', 'success');
  }
}

async function moveActiveItemToTrash(itemType) {
  if (state.stageLocked) return;

  let listKey = 'songs';
  let activeKey = 'activeSongId';
  let label = 'canción';

  if (itemType === 'score') {
    listKey = 'scores';
    activeKey = 'activeScoreId';
    label = 'partitura';
  } else if (itemType === 'lyric') {
    listKey = 'lyrics';
    activeKey = 'activeLyricId';
    label = 'letra';
  }

  const item = state[listKey].find((x) => x.id === state[activeKey]);
  if (!item) return;

  const ok = await askConfirm(
    'Enviar a la papelera',
    `¿Mover "${item.title}" a la papelera de reciclaje? Podrás restaurarla cuando quieras desde Ajustes.`,
    'Mover a papelera'
  );
  if (!ok) return;

  state[listKey] = state[listKey].filter((x) => x.id !== item.id);
  state.trash.unshift({
    trashId: `trash-${Date.now()}`,
    itemType,
    deletedAt: Date.now(),
    item
  });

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

  if (state.trash.length === 0) {
    wrap.innerHTML = '<p class="studio-muted py-2">La papelera está limpia.</p>';
    return;
  }

  const badgeLabels = { song: 'Acordes', score: 'Partitura', lyric: 'Letra' };
  wrap.innerHTML = state.trash.map((entry) => `
    <div class="flex items-center justify-between gap-2 rounded-xl border px-3 py-2">
      <div class="min-w-0">
        <span class="font-semibold truncate block">${escapeHtml(entry.item?.title || 'Sin título')}</span>
        <span class="text-[10px] studio-muted">${badgeLabels[entry.itemType] || entry.itemType}</span>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" data-action="restore-trash-item" data-trash-id="${escapeHtml(entry.trashId)}" class="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white">Restaurar</button>
        <button type="button" data-action="purge-trash-item" data-trash-id="${escapeHtml(entry.trashId)}" class="rounded-lg border px-2 py-1 text-[11px] text-red-600 studio-btn">Eliminar</button>
      </div>
    </div>
  `).join('');
}

async function restoreTrashEntry(trashId) {
  const idx = state.trash.findIndex((t) => t.trashId === trashId);
  if (idx === -1) return;
  const entry = state.trash[idx];
  state.trash.splice(idx, 1);

  if (entry.itemType === 'song') {
    state.songs.unshift(entry.item);
    state.activeSongId = entry.item.id;
  } else if (entry.itemType === 'score') {
    state.scores.unshift(entry.item);
    state.activeScoreId = entry.item.id;
  } else if (entry.itemType === 'lyric') {
    state.lyrics.unshift(entry.item);
    state.activeLyricId = entry.item.id;
  }

  saveState();
  renderTrashList();
  renderHubCounters();
  if (state.activeMode !== 'hub') {
    renderSidebarHeaderAndFolders();
    renderActiveModeList();
  }
  showToast(`"${entry.item.title}" restaurado`, 'success');
}

async function purgeTrashEntry(trashId) {
  const idx = state.trash.findIndex((t) => t.trashId === trashId);
  if (idx === -1) return;
  const entry = state.trash[idx];
  state.trash.splice(idx, 1);
  if (entry.itemType === 'score' && entry.item?.id) {
    await deleteScorePackageFromIdb(entry.item.id).catch(() => {});
  }
  saveState();
  renderTrashList();
}

async function emptyAllTrash() {
  if (state.trash.length === 0) return;
  const ok = await askConfirm(
    'Vaciar papelera definitivamente',
    `¿Eliminar de forma permanente los ${state.trash.length} elementos en la papelera?`,
    'Vaciar todo'
  );
  if (!ok) return;

  for (const entry of state.trash) {
    if (entry.itemType === 'score' && entry.item?.id) {
      await deleteScorePackageFromIdb(entry.item.id).catch(() => {});
    }
  }
  state.trash = [];
  saveState();
  renderTrashList();
  showToast('Papelera vaciada');
}

// ============================================================================
// ENRUTADOR UNIVERSAL DE ARCHIVOS Y DRAG & DROP (#globalDropOverlay)
// ============================================================================
async function processIncomingFiles(fileList) {
  if (state.stageLocked) {
    showToast('Desbloquea el modo Escenario antes de importar archivos.', 'warning');
    return;
  }

  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  let addedSongs = 0;
  let addedLyrics = 0;
  let addedScores = 0;
  let lastTargetMode = null;

  for (const file of files) {
    try {
      const route = classifyFileRoute(file);

      // Si estamos en Partituras y suelta PDF/imagen, o si es un PDF sin texto seleccionable -> Partituras WebP
      if (route === 'image') {
        if (state.activeMode === 'scores') {
          await importPdfOrImageToScores(file);
          addedScores++;
          lastTargetMode = 'scores';
        } else {
          // Abrir escáner OCR con la imagen precargada
          openModalById('ocrModal');
          runtime.pendingOcrFile = file;
          document.getElementById('ocrFileNameLabel').textContent = file.name;
          showToast('Imagen lista en Escáner OCR: pulsa Extraer Texto y Acordes');
          return;
        }
        continue;
      }

      if (route === 'pdf' && state.activeMode === 'scores') {
        await importPdfOrImageToScores(file);
        addedScores++;
        lastTargetMode = 'scores';
        continue;
      }

      const parsedItems = await readAnyMusicalFile(file);

      // Si es un PDF escaneado (sin texto extraíble), guardarlo directamente como Partitura WebP en IndexedDB
      if (route === 'pdf' && (!parsedItems[0]?.content || parsedItems[0].content.trim().length < 20)) {
        await importPdfOrImageToScores(file);
        addedScores++;
        lastTargetMode = 'scores';
        continue;
      }

      for (const item of parsedItems) {
        const now = Date.now() + Math.floor(Math.random() * 1000);
        if (item.kind === 'score-analysis') {
          const newSong = {
            id: `song-${now}`,
            title: item.title,
            artist: item.artist || `Importado (${item.source.toUpperCase()})`,
            key: item.key || 'C',
            bpm: item.analysis?.tempo || 100,
            transpose: 0,
            favorite: false,
            folderId: '',
            source: 'omr',
            createdAt: now,
            updatedAt: now,
            content: item.content
          };
          state.songs.unshift(newSong);
          state.activeSongId = newSong.id;
          registerRecentOpen('songs', newSong.id);
          addedSongs++;
          lastTargetMode = 'songs';
        } else if (item.kind === 'song') {
          const newSong = {
            id: `song-${now}`,
            title: item.title,
            artist: item.artist || '',
            key: item.key || detectKey(item.content),
            bpm: 96,
            transpose: 0,
            favorite: false,
            folderId: '',
            source: 'imported',
            createdAt: now,
            updatedAt: now,
            content: item.content
          };
          state.songs.unshift(newSong);
          state.activeSongId = newSong.id;
          registerRecentOpen('songs', newSong.id);
          addedSongs++;
          lastTargetMode = 'songs';
        } else {
          const newLyric = {
            id: `lyric-${now}`,
            title: item.title,
            artist: item.artist || '',
            favorite: false,
            folderId: '',
            source: 'imported',
            createdAt: now,
            updatedAt: now,
            content: stripChordsToLyrics(item.content) || item.content
          };
          state.lyrics.unshift(newLyric);
          state.activeLyricId = newLyric.id;
          registerRecentOpen('lyrics', newLyric.id);
          addedLyrics++;
          if (!lastTargetMode) lastTargetMode = 'lyrics';
        }
      }
    } catch (err) {
      showToast(`Error en ${file.name}: ${err.message}`, 'error');
    }
  }

  saveState();
  renderHubCounters();

  if (lastTargetMode) {
    switchMode(lastTargetMode);
  }

  const summary = [];
  if (addedSongs) summary.push(`${addedSongs} a Acordes`);
  if (addedScores) summary.push(`${addedScores} a Partituras`);
  if (addedLyrics) summary.push(`${addedLyrics} a Letras`);
  if (summary.length) {
    showToast(`Importación completada: ${summary.join(', ')}`, 'success');
  }
}

// ============================================================================
// ESCÁNER OCR MUSICAL
// ============================================================================
async function executeOcrExtraction() {
  const fileInput = document.getElementById('ocrImageInput');
  const file = fileInput.files?.[0] || runtime.pendingOcrFile;
  if (!file) {
    showToast('Elige primero una imagen o foto de cancionero.', 'warning');
    return;
  }

  const statusLbl = document.getElementById('ocrStatusLabel');
  const colorMode = document.getElementById('ocrColorModeSelect').value;
  const rotation = Number(document.getElementById('ocrRotationSelect').value) || 0;
  const twoColumns = document.getElementById('ocrTwoColumnsCheck').checked;
  const autoDeskew = document.getElementById('ocrAutoDeskewCheck').checked;

  statusLbl.textContent = 'Preprocesando imagen (contraste adaptativo y deskew)...';

  try {
    const res = await runOcrPipeline(file, {
      rotation,
      autoDeskew,
      colorMode,
      twoColumns,
      onProgress: (pct) => {
        statusLbl.textContent = `Reconociendo texto y acordes... ${pct}%`;
      }
    });

    document.getElementById('ocrResultTextarea').value = res.text;
    statusLbl.textContent = `Completado (inclinación corregida: ${res.deskewAngle.toFixed(1)}°). Revisa antes de guardar.`;
  } catch (err) {
    statusLbl.textContent = err.message || 'No se pudo ejecutar OCR.';
    showToast(err.message || 'Error en motor OCR', 'error');
  }
}

function saveOcrOutputAs(targetKind) {
  const text = document.getElementById('ocrResultTextarea').value.trim();
  if (!text) {
    showToast('No hay texto extraído para guardar.', 'warning');
    return;
  }
  const file = document.getElementById('ocrImageInput').files?.[0] || runtime.pendingOcrFile;
  const defaultTitle = file ? cleanTitleFromFilename(file.name) : `Captura OCR ${new Date().toLocaleTimeString('es')}`;
  const now = Date.now();

  if (targetKind === 'song') {
    const newSong = {
      id: `song-${now}`,
      title: defaultTitle,
      artist: 'Escaneado con OCR',
      key: detectKey(text),
      bpm: 95,
      transpose: 0,
      favorite: false,
      folderId: '',
      source: 'imported',
      createdAt: now,
      updatedAt: now,
      content: text
    };
    state.songs.unshift(newSong);
    state.activeSongId = newSong.id;
    registerRecentOpen('songs', newSong.id);
    saveState();
    closeAllTransientUi();
    switchMode('songs');
    showToast('Guardado en Acordes desde OCR', 'success');
  } else {
    const newLyric = {
      id: `lyric-${now}`,
      title: defaultTitle,
      artist: 'Escaneado con OCR',
      favorite: false,
      folderId: '',
      source: 'imported',
      createdAt: now,
      updatedAt: now,
      content: stripChordsToLyrics(text) || text
    };
    state.lyrics.unshift(newLyric);
    state.activeLyricId = newLyric.id;
    registerRecentOpen('lyrics', newLyric.id);
    saveState();
    closeAllTransientUi();
    switchMode('lyrics');
    showToast('Guardado en Almacén de Letras', 'success');
  }
}

// ============================================================================
// BUSCADOR WEB RÁPIDO EN INICIO (HUB)
// ============================================================================
async function handleHubWebSearch(event) {
  event.preventDefault();
  const input = document.getElementById('hubWebSearchInput');
  const container = document.getElementById('hubWebResultsContainer');
  const query = input.value.trim();
  if (!query) return;

  container.classList.remove('hidden');
  container.innerHTML = `<p class="text-xs studio-muted py-3">Consultando catálogo y extrayendo texto limpio...</p>`;

  try {
    const { results } = await searchOrExtractWeb(query);
    runtime.webResultsCache = results;

    if (results.length === 0) {
      container.innerHTML = `<p class="text-xs studio-muted py-3">No se encontraron resultados para "${escapeHtml(query)}".</p>`;
      return;
    }

    container.innerHTML = results.map((r, idx) => `
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3">
        <div class="min-w-0 flex-1">
          <p class="text-sm font-bold truncate">${escapeHtml(r.title)}</p>
          <p class="text-xs studio-muted truncate">${escapeHtml(r.artist || 'Fuente web')} ${r.hasChords ? '• Cifrado detectado' : '• Letra limpia'}</p>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" data-action="import-web-result" data-idx="${idx}" data-dest="lyrics" class="rounded-lg border px-2.5 py-1.5 text-xs font-semibold studio-btn">+ Letras</button>
          <button type="button" data-action="import-web-result" data-idx="${idx}" data-dest="songs" class="rounded-lg bg-amber-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-700">+ Acordes</button>
        </div>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = `<p class="text-xs text-red-500 py-2">${escapeHtml(err.message)}</p>`;
  }
}

function importWebResultItem(idx, destination) {
  const item = runtime.webResultsCache[idx];
  if (!item) return;
  const now = Date.now();

  if (destination === 'songs') {
    const newSong = {
      id: `song-${now}`,
      title: item.title,
      artist: item.artist || '',
      key: detectKey(item.content),
      bpm: 95,
      transpose: 0,
      favorite: false,
      folderId: '',
      source: 'imported',
      createdAt: now,
      updatedAt: now,
      content: item.content
    };
    state.songs.unshift(newSong);
    state.activeSongId = newSong.id;
    registerRecentOpen('songs', newSong.id);
    saveState();
    switchMode('songs');
    showToast(`"${item.title}" importada a Acordes`, 'success');
  } else {
    const newLyric = {
      id: `lyric-${now}`,
      title: item.title,
      artist: item.artist || '',
      favorite: false,
      folderId: '',
      source: 'imported',
      createdAt: now,
      updatedAt: now,
      content: stripChordsToLyrics(item.content) || item.content
    };
    state.lyrics.unshift(newLyric);
    state.activeLyricId = newLyric.id;
    registerRecentOpen('lyrics', newLyric.id);
    saveState();
    switchMode('lyrics');
    showToast(`"${item.title}" guardada en Letras`, 'success');
  }
}

// ============================================================================
// RESPALDO / RESTAURACIÓN JSON Y SINCRONIZACIÓN OPCIONAL CON SUPABASE
// ============================================================================
function exportFullBackupJson() {
  const payload = {
    app: 'Atril Digital',
    exportedAt: new Date().toISOString(),
    version: 1,
    data: {
      songs: state.songs,
      scores: state.scores,
      lyrics: state.lyrics,
      folders: state.folders,
      scoreFolders: state.scoreFolders,
      lyricFolders: state.lyricFolders,
      medleys: state.medleys,
      modeUi: state.modeUi
    }
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `atril-digital-respaldo-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Respaldo JSON descargado', 'success');
}

async function restoreBackupFromJsonFile(file) {
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const d = parsed.data || parsed;

    if (!Array.isArray(d.songs) && !Array.isArray(d.lyrics)) {
      throw new Error('El archivo JSON no tiene un formato de respaldo válido de Atril Digital.');
    }

    const ok = await askConfirm(
      'Restaurar respaldo JSON',
      '¿Reemplazar tu biblioteca actual con los datos del archivo de respaldo seleccionado?',
      'Restaurar ahora'
    );
    if (!ok) return;

    if (Array.isArray(d.songs)) state.songs = d.songs;
    if (Array.isArray(d.scores)) state.scores = d.scores;
    if (Array.isArray(d.lyrics)) state.lyrics = d.lyrics;
    if (Array.isArray(d.folders)) state.folders = d.folders;
    if (Array.isArray(d.scoreFolders)) state.scoreFolders = d.scoreFolders;
    if (Array.isArray(d.lyricFolders)) state.lyricFolders = d.lyricFolders;
    if (Array.isArray(d.medleys)) state.medleys = d.medleys;

    state.activeSongId = state.songs[0]?.id || null;
    state.activeScoreId = state.scores[0]?.id || null;
    state.activeLyricId = state.lyrics[0]?.id || null;

    saveState();
    closeAllTransientUi();
    switchMode(state.activeMode);
    showToast('Biblioteca restaurada con éxito', 'success');
  } catch (err) {
    showToast(err.message || 'Archivo JSON inválido', 'error');
  }
}

function saveCloudSettingsFromInputs() {
  state.cloud.supabaseUrl = document.getElementById('supabaseUrlInput').value.trim().replace(/\/$/, '');
  state.cloud.supabaseKey = document.getElementById('supabaseKeyInput').value.trim();
  state.cloud.profileId = document.getElementById('supabaseProfileInput').value.trim() || 'atril-principal';
  state.cloud.geminiApiKey = document.getElementById('customGeminiKeyInput').value.trim();
  saveState();
  showToast('Credenciales guardadas localmente', 'success');
}

/**
 * Sincronización REST directa con tabla `atril_backups` (id text primary key, payload jsonb, updated_at timestamptz) en Supabase.
 */
async function syncPushToSupabase() {
  saveCloudSettingsFromInputs();
  const { supabaseUrl, supabaseKey, profileId } = state.cloud;
  if (!supabaseUrl || !supabaseKey) {
    showToast('Configura Supabase URL y Anon Key primero.', 'warning');
    return;
  }

  try {
    const resp = await fetch(`${supabaseUrl}/rest/v1/atril_backups`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        Prefer: 'resolution=merge-duplicates'
      },
      body: JSON.stringify({
        id: profileId,
        updated_at: new Date().toISOString(),
        payload: {
          songs: state.songs,
          scores: state.scores,
          lyrics: state.lyrics,
          folders: state.folders,
          scoreFolders: state.scoreFolders,
          lyricFolders: state.lyricFolders,
          medleys: state.medleys
        }
      })
    });

    if (!resp.ok) {
      throw new Error(`Supabase devolvió HTTP ${resp.status}. Verifica que exista la tabla atril_backups.`);
    }
    showToast('Repertorio sincronizado en Supabase', 'success');
  } catch (err) {
    showToast(err.message || 'Error al subir a Supabase', 'error');
  }
}

async function syncPullFromSupabase() {
  saveCloudSettingsFromInputs();
  const { supabaseUrl, supabaseKey, profileId } = state.cloud;
  if (!supabaseUrl || !supabaseKey) {
    showToast('Configura Supabase URL y Anon Key primero.', 'warning');
    return;
  }

  try {
    const resp = await fetch(
      `${supabaseUrl}/rest/v1/atril_backups?id=eq.${encodeURIComponent(profileId)}&select=payload,updated_at`,
      {
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`
        }
      }
    );
    if (!resp.ok) throw new Error(`Error HTTP ${resp.status} al consultar Supabase.`);
    const rows = await resp.json();
    if (!Array.isArray(rows) || !rows[0]?.payload) {
      showToast(`No existe respaldo en la nube para el perfil "${profileId}".`, 'warning');
      return;
    }

    const d = rows[0].payload;
    if (Array.isArray(d.songs)) state.songs = d.songs;
    if (Array.isArray(d.scores)) state.scores = d.scores;
    if (Array.isArray(d.lyrics)) state.lyrics = d.lyrics;
    if (Array.isArray(d.folders)) state.folders = d.folders;
    if (Array.isArray(d.scoreFolders)) state.scoreFolders = d.scoreFolders;
    if (Array.isArray(d.lyricFolders)) state.lyricFolders = d.lyricFolders;
    if (Array.isArray(d.medleys)) state.medleys = d.medleys;

    saveState();
    closeAllTransientUi();
    switchMode(state.activeMode);
    showToast('Repertorio descargado desde Supabase', 'success');
  } catch (err) {
    showToast(err.message || 'Error al descargar de Supabase', 'error');
  }
}

// ============================================================================
// UTILIDADES Y DELEGACIÓN GLOBAL ÚNICA DE EVENTOS
// ============================================================================
function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function bindGlobalEvents() {
  // 1. Delegación central de clics por [data-action]
  document.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;

    const action = actionEl.dataset.action;

    switch (action) {
      case 'switch-mode':
        switchMode(actionEl.dataset.mode);
        break;

      case 'toggle-mobile-sidebar':
        if (state.mobileSidebarOpen) closeMobileSidebar();
        else openMobileSidebar();
        break;

      case 'close-mobile-sidebar':
        closeMobileSidebar();
        break;

      case 'toggle-desktop-sidebar':
        toggleDesktopSidebar();
        break;

      case 'toggle-rehearsal':
        toggleRehearsalMode();
        break;

      case 'toggle-stage-lock':
        toggleStageLock();
        break;

      case 'cycle-theme':
        cycleTheme();
        break;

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
        renderTrashList();
        openModalById('settingsModal');
        break;

      case 'close-modals':
        closeAllTransientUi();
        break;

      case 'toggle-collapse': {
        const target = document.getElementById(actionEl.dataset.target);
        if (target) target.classList.toggle('hidden');
        break;
      }

      case 'set-mode-filter': {
        if (state.activeMode === 'hub') break;
        state.modeUi[state.activeMode].filter = actionEl.dataset.filter || 'all';
        restoreModeSidebarControls(state.activeMode);
        renderActiveModeList();
        saveState();
        break;
      }

      case 'clear-sidebar-search': {
        if (state.activeMode === 'hub') break;
        state.modeUi[state.activeMode].searchQuery = '';
        restoreModeSidebarControls(state.activeMode);
        renderActiveModeList();
        saveState();
        break;
      }

      case 'create-folder':
        await createFolderForActiveMode();
        break;

      case 'select-folder-filter': {
        if (state.activeMode === 'hub') break;
        state.modeUi[state.activeMode].folderId = actionEl.dataset.folderId || 'all';
        renderSidebarHeaderAndFolders();
        renderActiveModeList();
        saveState();
        break;
      }

      case 'rename-folder':
        event.stopPropagation();
        await renameFolderForActiveMode(actionEl.dataset.folderId);
        break;

      case 'delete-folder':
        event.stopPropagation();
        await deleteFolderForActiveMode(actionEl.dataset.folderId);
        break;

      case 'sidebar-quick-add':
        if (state.activeMode === 'songs') openItemEditor('song', null);
        else if (state.activeMode === 'scores') document.getElementById('universalFileInput')?.click();
        else if (state.activeMode === 'lyrics') openItemEditor('lyric', null);
        break;

      case 'new-song-direct':
        switchMode('songs');
        openItemEditor('song', null);
        break;

      case 'new-lyric-direct':
        switchMode('lyrics');
        openItemEditor('lyric', null);
        break;

      case 'open-list-item': {
        const itemMode = actionEl.dataset.itemMode;
        const itemId = actionEl.dataset.itemId;
        if (!itemId) break;
        if (itemMode === 'songs') {
          state.activeSongId = itemId;
          registerRecentOpen('songs', itemId);
          renderActiveModeList();
          renderSongViewer();
        } else if (itemMode === 'scores') {
          state.activeScoreId = itemId;
          state.activeScorePage = 0;
          registerRecentOpen('scores', itemId);
          renderActiveModeList();
          renderScoreViewer();
        } else if (itemMode === 'lyrics') {
          state.activeLyricId = itemId;
          registerRecentOpen('lyrics', itemId);
          renderActiveModeList();
          renderLyricViewer();
        }
        closeMobileSidebar();
        saveState();
        break;
      }

      case 'toggle-item-fav-inline': {
        event.stopPropagation();
        const itemMode = actionEl.dataset.itemMode;
        const itemId = actionEl.dataset.itemId;
        const cfg = getModeConfig(itemMode);
        const item = state[cfg.itemsKey].find((x) => x.id === itemId);
        if (item) {
          item.favorite = !item.favorite;
          saveState();
          renderActiveModeList();
          if (itemMode === 'songs') renderSongViewer();
          if (itemMode === 'scores') renderScoreViewer();
          if (itemMode === 'lyrics') renderLyricViewer();
        }
        break;
      }

      // Acciones de Acordes
      case 'toggle-song-favorite': {
        const song = getActiveSong();
        if (song) {
          song.favorite = !song.favorite;
          saveState();
          renderActiveModeList();
          renderSongViewer();
        }
        break;
      }

      case 'transpose-step': {
        const song = getActiveSong();
        if (!song) break;
        const step = Number(actionEl.dataset.step) || 0;
        let next = (song.transpose || 0) + step;
        if (next > 11) next -= 12;
        if (next < -11) next += 12;
        song.transpose = next;
        song.updatedAt = Date.now();
        saveState();
        renderActiveModeList();
        renderSongViewer();
        break;
      }

      case 'transpose-reset': {
        const song = getActiveSong();
        if (!song) break;
        song.transpose = 0;
        saveState();
        renderActiveModeList();
        renderSongViewer();
        break;
      }

      case 'toggle-notation':
        state.notation = state.notation === 'american' ? 'latin' : 'american';
        saveState();
        renderActiveModeList();
        renderSongViewer();
        if (state.activeMode === 'scores') renderScoreViewer();
        break;

      case 'toggle-simplify-chords':
        state.simplifyChords = !state.simplifyChords;
        saveState();
        renderSongViewer();
        break;

      case 'toggle-lyrics-only':
        state.lyricsOnly = !state.lyricsOnly;
        saveState();
        renderSongViewer();
        break;

      case 'toggle-autoscroll':
        toggleAutoScroll();
        break;

      case 'toggle-metronome':
        toggleMetronome();
        break;

      case 'print-current-song':
        window.print();
        break;

      case 'toggle-fullscreen':
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen?.().catch(() => {});
        } else {
          document.exitFullscreen?.().catch(() => {});
        }
        break;

      case 'open-chord-popover':
        openChordPopover(actionEl.dataset.chord);
        break;

      case 'close-chord-popover':
        document.getElementById('chordPopover')?.classList.add('hidden');
        document.getElementById('chordPopover')?.classList.remove('flex');
        break;

      case 'set-chord-inversion':
        runtime.popoverInversion = Number(actionEl.dataset.inv) || 0;
        updateChordPopoverContent(true);
        break;

      case 'replay-popover-chord':
        playChordAudio(runtime.popoverChord, runtime.popoverInversion);
        break;

      case 'edit-current-song': {
        const song = getActiveSong();
        if (song) openItemEditor('song', song);
        break;
      }

      case 'delete-current-song':
        await moveActiveItemToTrash('song');
        break;

      // Medleys
      case 'open-medley-modal':
        openMedleyModal();
        break;

      case 'start-medley': {
        const medley = state.medleys.find((m) => m.id === actionEl.dataset.medleyId);
        if (medley && medley.songIds.length > 0) {
          state.activeMedley = {
            id: medley.id,
            name: medley.name,
            songIds: [...medley.songIds],
            index: 0
          };
          state.activeSongId = medley.songIds[0];
          registerRecentOpen('songs', state.activeSongId);
          closeAllTransientUi();
          switchMode('songs');
          showToast(`Medley "${medley.name}" iniciado`, 'success');
        }
        break;
      }

      case 'delete-medley': {
        state.medleys = state.medleys.filter((m) => m.id !== actionEl.dataset.medleyId);
        if (state.activeMedley?.id === actionEl.dataset.medleyId) state.activeMedley = null;
        saveState();
        renderMedleyModalContent();
        renderActiveMedleyBanner();
        break;
      }

      case 'medley-prev':
        stepActiveMedley(-1);
        break;

      case 'medley-next':
        stepActiveMedley(1);
        break;

      case 'medley-exit':
        state.activeMedley = null;
        renderActiveMedleyBanner();
        break;

      // Partituras & OMR
      case 'toggle-score-favorite': {
        const score = getActiveScore();
        if (score) {
          score.favorite = !score.favorite;
          saveState();
          renderActiveModeList();
          renderScoreViewer();
        }
        break;
      }

      case 'upload-score-direct':
        switchMode('scores');
        document.getElementById('universalFileInput')?.click();
        break;

      case 'score-prev-page': {
        const score = getActiveScore();
        if (score && state.activeScorePage > 0) {
          state.activeScorePage--;
          renderScoreViewer();
        }
        break;
      }

      case 'score-next-page': {
        const score = getActiveScore();
        if (score && state.activeScorePage < (score.pageCount || 1) - 1) {
          state.activeScorePage++;
          renderScoreViewer();
        }
        break;
      }

      case 'score-transpose': {
        const score = getActiveScore();
        if (!score) break;
        const step = Number(actionEl.dataset.step) || 0;
        let next = (score.transpose || 0) + step;
        if (next > 11) next -= 12;
        if (next < -11) next += 12;
        score.transpose = next;
        saveState();
        renderScoreViewer();
        break;
      }

      case 'toggle-score-annotate':
        state.scoreAnnotateMode = !state.scoreAnnotateMode;
        if (getActiveScore()) renderScoreOverlayAnnotations(getActiveScore());
        break;

      case 'score-undo-annotation':
        undoScoreAnnotation();
        break;

      case 'play-score-annotation':
        if (parseChord(actionEl.dataset.chord)) {
          openChordPopover(actionEl.dataset.chord);
        }
        break;

      case 'remove-score-annotation': {
        const score = getActiveScore();
        if (!score || state.stageLocked) break;
        const annId = actionEl.dataset.annId;
        const pageKey = String(state.activeScorePage);
        if (score.annotations?.[pageKey]) {
          score.undoStack = score.undoStack || [];
          score.undoStack.push(JSON.stringify(score.annotations));
          score.annotations[pageKey] = score.annotations[pageKey].filter((a) => a.id !== annId);
          saveState();
          renderScoreOverlayAnnotations(score);
        }
        break;
      }

      case 'delete-current-score':
        await moveActiveItemToTrash('score');
        break;

      case 'open-omr-wizard':
        openOmrWizard();
        break;

      case 'run-omr-analysis':
        await runOmrThreeStepAnalysis();
        break;

      case 'omr-reset-step1':
        setOmrWizardStep(1);
        break;

      case 'omr-save-to-scores':
        await saveOmrResultToScores();
        break;

      case 'omr-save-to-songs':
        saveOmrResultToSongs();
        break;

      // Letras
      case 'toggle-lyric-favorite': {
        const lyric = getActiveLyric();
        if (lyric) {
          lyric.favorite = !lyric.favorite;
          saveState();
          renderActiveModeList();
          renderLyricViewer();
        }
        break;
      }

      case 'copy-lyric-projection':
        await copyCurrentLyricForProjection();
        break;

      case 'send-lyric-to-chords':
        sendCurrentLyricToChordEditor();
        break;

      case 'edit-current-lyric': {
        const lyric = getActiveLyric();
        if (lyric) openItemEditor('lyric', lyric);
        break;
      }

      case 'delete-current-lyric':
        await moveActiveItemToTrash('lyric');
        break;

      // Carga universal, OCR y Web
      case 'trigger-universal-upload':
        document.getElementById('universalFileInput')?.click();
        break;

      case 'open-ocr-modal':
        openModalById('ocrModal');
        break;

      case 'execute-ocr':
        await executeOcrExtraction();
        break;

      case 'save-ocr-as-song':
        saveOcrOutputAs('song');
        break;

      case 'save-ocr-as-lyric':
        saveOcrOutputAs('lyric');
        break;

      case 'import-web-result':
        importWebResultItem(Number(actionEl.dataset.idx), actionEl.dataset.dest);
        break;

      // Ajustes, Respaldo y Papelera
      case 'export-backup-json':
        exportFullBackupJson();
        break;

      case 'trigger-restore-json':
        document.getElementById('backupRestoreInput')?.click();
        break;

      case 'save-cloud-settings':
        saveCloudSettingsFromInputs();
        break;

      case 'supabase-push':
        await syncPushToSupabase();
        break;

      case 'supabase-pull':
        await syncPullFromSupabase();
        break;

      case 'restore-trash-item':
        await restoreTrashEntry(actionEl.dataset.trashId);
        break;

      case 'purge-trash-item':
        await purgeTrashEntry(actionEl.dataset.trashId);
        break;

      case 'empty-trash':
        await emptyAllTrash();
        break;
    }
  });

  // 2. Modal propio de confirmación (appConfirmModal)
  document.getElementById('appConfirmAcceptBtn')?.addEventListener('click', () => {
    if (runtime.confirmResolver) runtime.confirmResolver(true);
  });
  document.getElementById('appConfirmCancelBtn')?.addEventListener('click', () => {
    if (runtime.confirmResolver) runtime.confirmResolver(false);
  });
  document.getElementById('appPromptInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && runtime.confirmResolver) {
      e.preventDefault();
      runtime.confirmResolver(true);
    }
  });

  // 3. Tecla Escape cierra todos los modales, popovers y sidebar móvil
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeAllTransientUi();
    }
  });

  // 4. Controles de búsqueda y ordenamiento del sidebar aislados por modo
  document.getElementById('sidebarSearchInput')?.addEventListener('input', (e) => {
    if (state.activeMode === 'hub') return;
    const val = e.target.value;
    state.modeUi[state.activeMode].searchQuery = val;
    document.getElementById('clearSearchBtn')?.classList.toggle('hidden', !val);
    renderActiveModeList();
    saveState();
  });

  document.getElementById('sidebarSortSelect')?.addEventListener('change', (e) => {
    if (state.activeMode === 'hub') return;
    state.modeUi[state.activeMode].sortOrder = e.target.value;
    renderActiveModeList();
    saveState();
  });

  document.getElementById('sidebarSourceSelect')?.addEventListener('change', (e) => {
    if (state.activeMode === 'hub') return;
    state.modeUi[state.activeMode].sourceFilter = e.target.value;
    renderActiveModeList();
    saveState();
  });

  // Guardar scrollTop del sidebar por modo
  document.getElementById('sidebarScrollViewport')?.addEventListener('scroll', () => {
    saveCurrentSidebarScroll();
  }, { passive: true });

  // 5. Selectores rápidos de carpeta en cada visor
  document.getElementById('songFolderQuickSelect')?.addEventListener('change', (e) => {
    const song = getActiveSong();
    if (song) {
      song.folderId = e.target.value;
      saveState();
      renderActiveModeList();
    }
  });

  document.getElementById('scoreFolderQuickSelect')?.addEventListener('change', (e) => {
    const score = getActiveScore();
    if (score) {
      score.folderId = e.target.value;
      saveState();
      renderActiveModeList();
    }
  });

  document.getElementById('lyricFolderQuickSelect')?.addEventListener('change', (e) => {
    const lyric = getActiveLyric();
    if (lyric) {
      lyric.folderId = e.target.value;
      saveState();
      renderActiveModeList();
    }
  });

  // 6. Sliders de Herramientas de Lectura
  document.getElementById('fontSizeRange')?.addEventListener('input', (e) => {
    state.fontSize = Number(e.target.value);
    document.getElementById('fontSizeValue').textContent = `${state.fontSize} px`;
    document.getElementById('songSheetBody').style.fontSize = `${state.fontSize}px`;
    saveState();
  });

  document.getElementById('lineHeightRange')?.addEventListener('input', (e) => {
    state.lineHeight = Number(e.target.value);
    document.getElementById('lineHeightValue').textContent = state.lineHeight.toFixed(2);
    document.getElementById('songSheetBody').style.lineHeight = String(state.lineHeight);
    saveState();
  });

  document.getElementById('scrollSpeedRange')?.addEventListener('input', (e) => {
    state.scrollSpeed = Number(e.target.value);
    document.getElementById('scrollSpeedValue').textContent = `${state.scrollSpeed}x`;
    saveState();
  });

  document.getElementById('metronomeBpmRange')?.addEventListener('input', (e) => {
    state.metronomeBpm = Number(e.target.value);
    document.getElementById('metronomeBpmValue').textContent = String(state.metronomeBpm);
    document.getElementById('metronomeBpmBadge').textContent = `${state.metronomeBpm} BPM`;
    if (runtime.metronomeTimer) startMetronome();
    saveState();
  });

  // 7. Formularios (Editor, Buscador Web, Medleys)
  document.getElementById('itemEditorForm')?.addEventListener('submit', handleEditorSubmit);
  document.getElementById('hubWebSearchForm')?.addEventListener('submit', handleHubWebSearch);

  document.getElementById('medleyCreateForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const nameInput = document.getElementById('medleyNameInput');
    const name = nameInput.value.trim();
    const checked = Array.from(document.querySelectorAll('input[name="medleySongId"]:checked')).map((el) => el.value);

    if (!name || checked.length < 2) {
      showToast('Escribe un nombre y marca al menos 2 canciones para crear un Medley.', 'warning');
      return;
    }

    state.medleys.unshift({
      id: `medley-${Date.now()}`,
      name,
      songIds: checked
    });
    nameInput.value = '';
    saveState();
    renderMedleyModalContent();
    showToast(`Medley "${name}" creado`, 'success');
  });

  // 8. Capa interactiva de acordes sobre Partitura
  document.getElementById('scoreOverlayLayer')?.addEventListener('click', handleScoreOverlayClick);

  // 9. Inputs de archivos (Universal, OMR, OCR, Restaurar JSON)
  document.getElementById('universalFileInput')?.addEventListener('change', async (e) => {
    if (e.target.files?.length) {
      await processIncomingFiles(e.target.files);
      e.target.value = '';
    }
  });

  document.getElementById('omrFileInput')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) {
      runtime.omrPendingFile = f;
      document.getElementById('omrSelectedFileLabel').textContent = f.name;
    }
  });

  document.getElementById('ocrImageInput')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) {
      runtime.pendingOcrFile = f;
      document.getElementById('ocrFileNameLabel').textContent = f.name;
    }
  });

  document.getElementById('backupRestoreInput')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (f) {
      await restoreBackupFromJsonFile(f);
      e.target.value = '';
    }
  });

  // 10. Drag & Drop Global (#globalDropOverlay)
  let dragDepth = 0;
  const dropOverlay = document.getElementById('globalDropOverlay');

  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    dropOverlay?.classList.remove('hidden');
    dropOverlay?.classList.add('flex');
  });

  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  });

  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      dropOverlay?.classList.add('hidden');
      dropOverlay?.classList.remove('flex');
    }
  });

  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay?.classList.add('hidden');
    dropOverlay?.classList.remove('flex');
    if (e.dataTransfer?.files?.length) {
      await processIncomingFiles(e.dataTransfer.files);
    }
  });

  // 11. Evento beforeinstallprompt (único prompt nativo permitido para instalación PWA)
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    runtime.deferredInstallPrompt = e;
    const btn = document.getElementById('installPwaBtn');
    if (btn) {
      btn.classList.remove('hidden');
      btn.classList.add('inline-flex');
    }
  });
}

// ============================================================================
// INICIALIZACIÓN Y REGISTRO DE SERVICE WORKER
// ============================================================================
function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

function initApp() {
  loadPersistedState();
  applyRootHtmlClasses();
  bindGlobalEvents();
  switchMode(state.activeMode || 'hub');
  refreshAllLucideIcons();
  window.addEventListener('load', () => refreshAllLucideIcons(), { once: true });
  registerServiceWorker();
}

initApp();
