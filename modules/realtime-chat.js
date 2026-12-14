/**
 * modules/realtime-chat.js
 * Motor de Sincronización Instantánea (WebSocket + fusión por canción + tombstones)
 * y sistema completo de Compartir + Chat 1 a 1 con tarjetas musicales.
 */

const CHAT_CACHE_KEY = 'atril_chat_cache_v1';

export function detectDeviceLabel() {
  const ua = (navigator.userAgent || '').toLowerCase();
  if (/android/.test(ua)) return 'Celular Android';
  if (/iphone|ipad|ipod/.test(ua)) return /ipad/.test(ua) ? 'iPad' : 'iPhone';
  if (/windows/.test(ua)) return 'PC Windows';
  if (/mac os/.test(ua)) return 'Mac';
  if (/linux/.test(ua)) return 'PC Linux';
  return 'Navegador';
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeStr(s = '') {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/**
 * Fusión inteligente elemento por elemento (songs, lyrics, scores metadata, folders, medleys, trash)
 * usando `updatedAt` y marcas de borrado (`deletedIds` tombstones).
 * Preserva el tamaño de fuente independiente por dispositivo y guarda hasta 3 versiones previas por canción.
 */
export function mergeCloudStateByItem(localState, cloudPayload = {}) {
  const deletedMap = { ...(localState.deletedIds || {}), ...(cloudPayload.deletedIds || {}) };
  const lastSyncedAt = Number(localState.cloud?.lastSyncedAt || 0);
  const songHistory = { ...(localState.songHistory || {}) };
  const conflicts = [];

  const pushSongHistory = (prevSong) => {
    if (!prevSong || !prevSong.id) return;
    const list = Array.isArray(songHistory[prevSong.id]) ? [...songHistory[prevSong.id]] : [];
    const lastEntry = list[0];
    if (!lastEntry || lastEntry.content !== prevSong.content || lastEntry.key !== prevSong.key) {
      list.unshift({
        savedAt: Date.now(),
        title: prevSong.title,
        key: prevSong.key || 'C',
        transpose: prevSong.transpose || 0,
        content: prevSong.content || ''
      });
      songHistory[prevSong.id] = list.slice(0, 3);
    }
  };

  const mergeList = (localArr = [], cloudArr = [], { trackHistory = false, detectConflict = false, mergeScoreLocal = false } = {}) => {
    const map = new Map();
    for (const item of (Array.isArray(localArr) ? localArr : [])) {
      if (!item || !item.id) continue;
      const delTs = Number(deletedMap[item.id] || 0);
      const itemTs = Number(item.updatedAt || item.createdAt || 0);
      if (delTs > itemTs) continue;
      map.set(item.id, item);
    }

    for (const cItem of (Array.isArray(cloudArr) ? cloudArr : [])) {
      if (!cItem || !cItem.id) continue;
      const delTs = Number(deletedMap[cItem.id] || 0);
      const cTs = Number(cItem.updatedAt || cItem.createdAt || 0);
      if (delTs > cTs) continue;

      const lItem = map.get(cItem.id);
      if (!lItem) {
        map.set(cItem.id, cItem);
        continue;
      }

      if (mergeScoreLocal) {
        const lTs = Number(lItem.updatedAt || lItem.createdAt || 0);
        const winner = cTs > lTs ? cItem : lItem;
        const mergedScore = {
          ...lItem,
          ...winner,
          pageCount: lItem.pageCount || winner.pageCount || 1,
          annotations: (Number(cItem.updatedAt || 0) >= Number(lItem.updatedAt || 0))
            ? (cItem.annotations || lItem.annotations || {})
            : (lItem.annotations || {})
        };
        map.set(cItem.id, mergedScore);
        continue;
      }

      const lTs = Number(lItem.updatedAt || lItem.createdAt || 0);
      if (detectConflict && lastSyncedAt > 0 && lTs > lastSyncedAt && cTs > lastSyncedAt && lItem.content !== cItem.content) {
        conflicts.push({ local: lItem, cloud: cItem });
      }

      if (cTs > lTs) {
        if (trackHistory && lItem.content !== cItem.content) pushSongHistory(lItem);
        map.set(cItem.id, cItem);
      }
    }
    return [...map.values()];
  };

  const mergedSongs = mergeList(localState.songs, cloudPayload.songs, { trackHistory: true, detectConflict: true });
  const mergedLyrics = mergeList(localState.lyrics, cloudPayload.lyrics, { detectConflict: true });
  const mergedScores = mergeList(localState.scores, cloudPayload.scores, { mergeScoreLocal: true });
  const mergedFolders = mergeList(localState.folders, cloudPayload.folders);
  const mergedScoreFolders = mergeList(localState.scoreFolders, cloudPayload.scoreFolders);
  const mergedLyricFolders = mergeList(localState.lyricFolders, cloudPayload.lyricFolders);
  const mergedMedleys = mergeList(localState.medleys, cloudPayload.medleys);
  const mergedLyricMedleys = mergeList(localState.lyricMedleys, cloudPayload.lyricMedleys);
  const mergedTrash = mergeList(localState.trash, cloudPayload.trash);

  return {
    songs: mergedSongs,
    lyrics: mergedLyrics,
    scores: mergedScores,
    folders: mergedFolders,
    scoreFolders: mergedScoreFolders,
    lyricFolders: mergedLyricFolders,
    medleys: mergedMedleys,
    lyricMedleys: mergedLyricMedleys,
    trash: mergedTrash,
    deletedIds: deletedMap,
    songHistory,
    conflicts,
    frequentContacts: Array.isArray(cloudPayload.frequentContacts) && cloudPayload.frequentContacts.length
      ? cloudPayload.frequentContacts
      : (localState.frequentContacts || []),
    privateNotes: { ...(localState.privateNotes || {}), ...(cloudPayload.privateNotes || {}) },
    personalTransposes: { ...(localState.personalTransposes || {}), ...(cloudPayload.personalTransposes || {}) }
  };
}

/**
 * Cliente de Supabase Realtime (WebSocket Phoenix Channels v2 + BroadcastChannel entre pestañas).
 */
export function createRealtimeSyncClient({
  getConfig,
  getAuth,
  getRowId,
  onSyncEvent,
  onChatEvent,
  onTypingEvent,
  onStatusChange
}) {
  let ws = null;
  let refCounter = 1;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let backoffMs = 1500;
  let status = 'offline';
  let joinedTopics = new Set();
  let lastConnectedUserId = '';
  let lastConnectedRowId = '';

  const tabId = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('atril_digital_tabs_v1') : null;

  if (bc) {
    bc.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || msg.tabId === tabId) return;
      if (msg.type === 'sync-update' && typeof onSyncEvent === 'function') {
        onSyncEvent({ source: 'tab', device: msg.device || 'Otra pestaña', updatedAt: msg.updatedAt, payload: msg.payload });
      } else if (msg.type === 'chat-update' && typeof onChatEvent === 'function') {
        onChatEvent(msg.data || {});
      }
    };
  }

  function setStatus(next) {
    status = next;
    if (typeof onStatusChange === 'function') onStatusChange(status);
  }

  function sendFrame(topic, event, payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify({ topic, event, payload, ref: String(refCounter++) }));
    return true;
  }

  function joinChannel(topic, extraConfig = {}) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const auth = getAuth();
    joinedTopics.add(topic);
    sendFrame(topic, 'phx_join', {
      config: {
        broadcast: { self: false },
        presence: { key: auth.userId || tabId },
        ...extraConfig
      },
      access_token: auth.accessToken || undefined
    });
  }

  function disconnect() {
    clearInterval(heartbeatTimer);
    clearTimeout(reconnectTimer);
    heartbeatTimer = null;
    reconnectTimer = null;
    joinedTopics.clear();
    if (ws) {
      try { ws.close(); } catch {}
      ws = null;
    }
    setStatus(navigator.onLine === false ? 'offline' : 'idle');
  }

  async function connect() {
    const auth = getAuth();
    if (!auth.loggedIn || !auth.accessToken || navigator.onLine === false) {
      disconnect();
      return;
    }
    const cfg = await getConfig();
    if (!cfg?.supabaseUrl || !cfg?.supabaseAnonKey) {
      setStatus('fallback');
      return;
    }

    const rowId = getRowId();
    if (ws && ws.readyState === WebSocket.OPEN && lastConnectedUserId === auth.userId && lastConnectedRowId === rowId) {
      return;
    }

    disconnect();
    setStatus('connecting');
    lastConnectedUserId = auth.userId || '';
    lastConnectedRowId = rowId || '';

    const wsBase = cfg.supabaseUrl.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
    const wsUrl = `${wsBase}/realtime/v1/websocket?apikey=${encodeURIComponent(cfg.supabaseAnonKey)}&vsn=1.0.0`;

    try {
      ws = new WebSocket(wsUrl);
    } catch {
      setStatus('fallback');
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      backoffMs = 1500;
      setStatus('live');
      const syncTopic = `realtime:atril-sync-${rowId}`;
      const chatTopic = auth.userId ? `realtime:atril-chat-${auth.userId}` : '';

      joinChannel(syncTopic, {
        postgres_changes: [{ event: '*', schema: 'public', table: 'atril_backups', filter: `id=eq.${rowId}` }]
      });
      if (chatTopic) {
        joinChannel(chatTopic, {
          postgres_changes: [
            { event: '*', schema: 'public', table: 'atril_messages', filter: `recipient_id=eq.${auth.userId}` },
            { event: '*', schema: 'public', table: 'atril_messages', filter: `sender_id=eq.${auth.userId}` },
            { event: '*', schema: 'public', table: 'atril_chats' }
          ]
        });
      }

      clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        sendFrame('phoenix', 'heartbeat', {});
      }, 25000);
    };

    ws.onmessage = (ev) => {
      let frame;
      try { frame = JSON.parse(ev.data); } catch { return; }
      const { topic, event, payload } = frame || {};

      if (event === 'broadcast') {
        const innerEvent = payload?.event;
        const innerData = payload?.payload || {};
        if (innerEvent === 'sync_push' && innerData.originTabId !== tabId) {
          onSyncEvent?.({ source: 'realtime', device: innerData.device || 'Otro dispositivo', updatedAt: innerData.updatedAt });
        } else if (innerEvent === 'typing' && innerData.fromUserId !== getAuth().userId) {
          onTypingEvent?.(innerData);
        } else if (innerEvent === 'chat_ping') {
          onChatEvent?.(innerData);
        }
      } else if (event === 'postgres_changes') {
        const table = payload?.data?.table;
        if (table === 'atril_backups') {
          onSyncEvent?.({ source: 'postgres', device: 'Nube', updatedAt: payload?.data?.record?.updated_at });
        } else if (table === 'atril_messages' || table === 'atril_chats') {
          onChatEvent?.({ table, type: payload?.data?.type, record: payload?.data?.record });
        }
      } else if (event === 'phx_error') {
        setStatus('fallback');
      }
    };

    ws.onclose = () => {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
      const curAuth = getAuth();
      if (curAuth.loggedIn && navigator.onLine !== false) {
        setStatus('fallback');
        scheduleReconnect();
      } else {
        setStatus('offline');
      }
    };

    ws.onerror = () => {
      setStatus('fallback');
    };
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      backoffMs = Math.min(20000, Math.round(backoffMs * 1.5));
      connect();
    }, backoffMs);
  }

  function updateToken(newAccessToken) {
    if (!ws || ws.readyState !== WebSocket.OPEN || !newAccessToken) return;
    for (const topic of joinedTopics) {
      sendFrame(topic, 'access_token', { access_token: newAccessToken });
    }
  }

  function sendSyncPing({ updatedAt, device }) {
    const rowId = getRowId();
    const syncTopic = `realtime:atril-sync-${rowId}`;
    sendFrame(syncTopic, 'broadcast', {
      type: 'broadcast',
      event: 'sync_push',
      payload: { originTabId: tabId, updatedAt, device: device || detectDeviceLabel() }
    });
  }

  function broadcastTabSync(payload, updatedAt) {
    bc?.postMessage({
      tabId,
      type: 'sync-update',
      device: detectDeviceLabel(),
      updatedAt,
      payload
    });
  }

  function sendTyping(peerId, chatId) {
    if (!peerId) return;
    const auth = getAuth();
    const peerTopic = `realtime:atril-chat-${peerId}`;
    joinChannel(peerTopic);
    setTimeout(() => {
      sendFrame(peerTopic, 'broadcast', {
        type: 'broadcast',
        event: 'typing',
        payload: { chatId, fromUserId: auth.userId, at: Date.now() }
      });
    }, 60);
  }

  function sendChatPing(peerId, data) {
    if (!peerId) return;
    const peerTopic = `realtime:atril-chat-${peerId}`;
    joinChannel(peerTopic);
    setTimeout(() => {
      sendFrame(peerTopic, 'broadcast', {
        type: 'broadcast',
        event: 'chat_ping',
        payload: data
      });
    }, 80);
  }

  async function testConnection() {
    const start = performance.now();
    await connect();
    await new Promise((r) => setTimeout(r, 450));
    const ms = Math.round(performance.now() - start);
    return { ok: ws?.readyState === WebSocket.OPEN, status, latencyMs: ms };
  }

  return {
    connect,
    disconnect,
    updateToken,
    sendSyncPing,
    broadcastTabSync,
    sendTyping,
    sendChatPing,
    testConnection,
    getStatus: () => status
  };
}

/**
 * Controlador completo de Hoja de Compartir + Chat 1 a 1.
 */
export function createChatAndShareController(deps) {
  const chatState = {
    chats: [],
    profiles: {},
    messagesByChat: {},
    pendingOutbox: [],
    inboxFilter: 'primary',
    activeChatId: null,
    selectedShareRecipients: new Set(),
    sharePayload: null,
    forwardMessage: null,
    replyTo: null,
    editingMessageId: null,
    chatTabFilter: 'all', // 'all' | 'songs'
    chatInternalQuery: '',
    typingMap: {},
    directoryResults: []
  };

  // Cargar caché offline inicial
  try {
    const raw = localStorage.getItem(CHAT_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.chats)) chatState.chats = parsed.chats;
      if (parsed.profiles) chatState.profiles = parsed.profiles;
      if (parsed.messagesByChat) chatState.messagesByChat = parsed.messagesByChat;
      if (Array.isArray(parsed.pendingOutbox)) chatState.pendingOutbox = parsed.pendingOutbox;
    }
  } catch {}

  function persistCache() {
    try {
      const trimmedMsgs = {};
      for (const [cid, list] of Object.entries(chatState.messagesByChat)) {
        trimmedMsgs[cid] = Array.isArray(list) ? list.slice(-80) : [];
      }
      localStorage.setItem(CHAT_CACHE_KEY, JSON.stringify({
        chats: chatState.chats.slice(0, 40),
        profiles: chatState.profiles,
        messagesByChat: trimmedMsgs,
        pendingOutbox: chatState.pendingOutbox.slice(0, 30)
      }));
    } catch {}
  }

  async function callApi(action, body = {}) {
    const auth = deps.getAuth();
    const resp = await fetch('/api/auth-sync', {
      method: 'POST',
      headers: deps.getHeaders(),
      body: JSON.stringify({
        action,
        accessToken: auth.accessToken || '',
        refreshToken: auth.refreshToken || '',
        ...body
      })
    });
    const data = await resp.json().catch(() => ({}));
    if (data.newAccessToken || data.newRefreshToken) {
      deps.onTokenRefreshed(data.newAccessToken, data.newRefreshToken);
    }
    if (!resp.ok || !data.ok) {
      throw new Error(data.error || `Error HTTP ${resp.status}`);
    }
    return data;
  }

  function getPeerId(chat) {
    const myId = deps.getAuth().userId;
    return chat.user_a === myId ? chat.user_b : chat.user_a;
  }

  function getPeerProfile(peerId) {
    return chatState.profiles[peerId] || {
      user_id: peerId,
      display_name: 'Músico',
      username: '',
      avatar_data_url: '',
      show_presence: true,
      last_seen_at: null
    };
  }

  function renderProfileAvatarHtml(p, sizeCls = 'h-11 w-11') {
    if (p?.avatar_data_url) {
      return `<img src="${escapeHtml(p.avatar_data_url)}" alt="${escapeHtml(p.display_name || 'Avatar')}" class="${sizeCls} rounded-full object-cover border shrink-0" />`;
    }
    const initials = (p?.display_name || p?.username || 'M').trim().slice(0, 2).toUpperCase();
    return `<span class="${sizeCls} rounded-full bg-emerald-700 text-white font-bold text-xs flex items-center justify-center shrink-0">${escapeHtml(initials)}</span>`;
  }

  function isUserOnline(p) {
    if (!p || p.show_presence === false || !p.last_seen_at) return false;
    return (Date.now() - new Date(p.last_seen_at).getTime()) < 3 * 60 * 1000;
  }

  function formatPresenceText(p) {
    if (!p || p.show_presence === false || !p.last_seen_at) return p?.username ? `@${p.username}` : '';
    const diffMin = Math.floor((Date.now() - new Date(p.last_seen_at).getTime()) / 60000);
    const handle = p.username ? `@${p.username} · ` : '';
    if (diffMin < 3) return `${handle}En línea`;
    if (diffMin < 60) return `${handle}Activo hace ${diffMin} min`;
    const hrs = Math.floor(diffMin / 60);
    if (hrs < 24) return `${handle}Activo hace ${hrs} h`;
    return `${handle}Visto recientemente`;
  }

  function getTotalUnreadCount() {
    const myId = deps.getAuth().userId;
    if (!myId) return 0;
    return chatState.chats.reduce((acc, c) => {
      if (c.status === 'rejected') return acc;
      const muted = Boolean(c.muted_by?.[myId]);
      if (muted) return acc;
      return acc + Number(c.unread_for?.[myId] || 0);
    }, 0);
  }

  function updateUnreadBadgeUi() {
    const count = getTotalUnreadCount();
    for (const id of ['chatUnreadBadge', 'mobileChatUnreadBadge']) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.textContent = count > 99 ? '99+' : String(count);
      el.classList.toggle('hidden', count === 0);
    }
    const reqCount = chatState.chats.filter((c) => c.status === 'pending' && c.initiator_id !== deps.getAuth().userId).length;
    const reqEl = document.getElementById('chatRequestsCountBadge');
    if (reqEl) {
      reqEl.textContent = String(reqCount);
      reqEl.classList.toggle('hidden', reqCount === 0);
    }
  }

  async function syncMyPublicProfile() {
    const auth = deps.getAuth();
    if (!auth.loggedIn || !auth.userId || navigator.onLine === false) return;
    try {
      await callApi('profile-upsert', {
        userId: auth.userId,
        username: auth.username || '',
        displayName: auth.name || auth.email?.split('@')[0] || 'Músico',
        email: auth.email || '',
        avatarDataUrl: auth.avatarDataUrl || '',
        profileCode: auth.profileCode || '',
        searchable: auth.searchable !== false,
        showPresence: auth.showPresence !== false,
        devices: deps.getConnectedDevices()
      });
    } catch {}
  }

  async function loadChats({ silent = true } = {}) {
    const auth = deps.getAuth();
    if (!auth.loggedIn || navigator.onLine === false) {
      updateUnreadBadgeUi();
      renderChatThreads();
      return;
    }
    try {
      const data = await callApi('chat-list');
      chatState.chats = data.chats || [];
      for (const p of (data.profiles || [])) {
        if (p?.user_id) chatState.profiles[p.user_id] = p;
      }
      persistCache();
      updateUnreadBadgeUi();
      renderChatThreads();
      if (chatState.activeChatId) renderActiveChatHeader();
    } catch (err) {
      if (!silent) deps.showToast(err.message, 'error');
    }
  }

  async function searchDirectory(query = '') {
    const auth = deps.getAuth();
    if (!auth.loggedIn || navigator.onLine === false) return [];
    try {
      const data = await callApi('profile-search', { query });
      chatState.directoryResults = data.profiles || [];
      for (const p of chatState.directoryResults) {
        if (p?.user_id) chatState.profiles[p.user_id] = p;
      }
      return chatState.directoryResults;
    } catch {
      return [];
    }
  }

  async function flushPendingOutbox() {
    if (navigator.onLine === false || !chatState.pendingOutbox.length) return;
    const queue = [...chatState.pendingOutbox];
    chatState.pendingOutbox = [];
    persistCache();
    for (const item of queue) {
      try {
        const res = await callApi('chat-send', item);
        const list = chatState.messagesByChat[item.chatId] || [];
        const idx = list.findIndex((m) => m.id === item.id);
        if (idx >= 0 && res.message) list[idx] = res.message;
        deps.notifyPeerPing(item.recipientId, { chatId: item.chatId, fromUserId: deps.getAuth().userId });
      } catch {
        chatState.pendingOutbox.push(item);
      }
    }
    persistCache();
    renderChatMessages();
    await loadChats({ silent: true });
  }

  // ---- SHARE SHEET ----
  async function openShareSheet(sharePayload) {
    chatState.sharePayload = sharePayload;
    chatState.selectedShareRecipients.clear();
    const noteEl = document.getElementById('shareSheetMessageInput');
    if (noteEl) noteEl.value = '';
    const qEl = document.getElementById('shareSheetSearchInput');
    if (qEl) qEl.value = '';

    const titleEl = document.getElementById('shareSheetItemTitle');
    const metaEl = document.getElementById('shareSheetItemMeta');
    const transposeRow = document.getElementById('shareSheetTransposeRow');
    const notesRow = document.getElementById('shareSheetNotesRow');
    const transCheck = document.getElementById('shareUseTransposedCheck');
    const notesCheck = document.getElementById('shareIncludeNotesCheck');

    if (titleEl) titleEl.textContent = sharePayload.title || 'Elemento';
    if (metaEl) metaEl.textContent = `${sharePayload.kindLabel || 'Canción'} ${sharePayload.key ? `· Tono ${sharePayload.key}` : ''}`;
    if (transposeRow) transposeRow.classList.toggle('hidden', sharePayload.kind !== 'song' || !sharePayload.transpose);
    if (transCheck) transCheck.checked = true;
    if (notesRow) notesRow.classList.toggle('hidden', !sharePayload.hasPrivateNote);
    if (notesCheck) notesCheck.checked = false;

    deps.openModal('shareSheetModal');
    renderShareRecipientsGrid();
    if (deps.getAuth().loggedIn) {
      await Promise.all([loadChats({ silent: true }), searchDirectory('')]);
      renderShareRecipientsGrid();
    }
  }

  function renderShareRecipientsGrid() {
    const grid = document.getElementById('shareSheetContactsGrid');
    const sendBtn = document.getElementById('shareSheetSendBtn');
    const countEl = document.getElementById('shareSheetSelectedCount');
    if (!grid) return;

    const auth = deps.getAuth();
    if (!auth.loggedIn) {
      grid.innerHTML = `<div class="col-span-full rounded-xl border p-3 text-center text-xs studio-muted space-y-2">
        <p>Inicia sesión con tu cuenta en la nube para enviar canciones al chat de otro músico.</p>
        <button type="button" data-action="open-profile-modal" class="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white">Ir a Perfil / Iniciar sesión</button>
      </div>`;
      if (sendBtn) { sendBtn.disabled = true; sendBtn.classList.add('opacity-40', 'cursor-not-allowed'); }
      return;
    }

    const q = normalizeStr(document.getElementById('shareSheetSearchInput')?.value || '');
    const candidateMap = new Map();
    for (const c of chatState.chats) {
      if (c.status === 'rejected') continue;
      const pid = getPeerId(c);
      if (pid && pid !== auth.userId) candidateMap.set(pid, getPeerProfile(pid));
    }
    for (const p of chatState.directoryResults) {
      if (p?.user_id && p.user_id !== auth.userId && !candidateMap.has(p.user_id)) {
        candidateMap.set(p.user_id, p);
      }
    }

    const list = [...candidateMap.values()].filter((p) => {
      if (!q) return true;
      return normalizeStr(`${p.display_name} ${p.username} ${p.email} ${p.profile_code}`).includes(q);
    }).slice(0, 12);

    grid.innerHTML = list.length ? list.map((p) => {
      const sel = chatState.selectedShareRecipients.has(p.user_id);
      return `
        <button type="button" data-action="share-toggle-recipient" data-peer-id="${escapeHtml(p.user_id)}"
          class="flex flex-col items-center gap-1.5 rounded-xl border p-2 text-center transition ${sel ? 'border-emerald-600 ring-1 ring-emerald-500' : 'border-transparent hover:border-stone-500/30'}">
          <div class="relative">
            ${renderProfileAvatarHtml(p, 'h-12 w-12')}
            ${sel ? '<span class="absolute -bottom-0.5 -right-0.5 h-5 w-5 rounded-full bg-emerald-600 text-white text-[10px] font-bold flex items-center justify-center border border-white">✓</span>' : ''}
          </div>
          <span class="text-xs font-semibold truncate w-full">${escapeHtml((p.display_name || 'Músico').split(' ')[0])}</span>
          <span class="text-[11px] studio-muted truncate w-full">${escapeHtml(p.username ? '@' + p.username : (p.profile_code || ''))}</span>
        </button>`;
    }).join('') : `<p class="col-span-full text-xs studio-muted text-center py-4">No se encontraron músicos registrados con "${escapeHtml(q)}".</p>`;

    const n = chatState.selectedShareRecipients.size;
    if (countEl) countEl.textContent = `${n} ${n === 1 ? 'seleccionado' : 'seleccionados'}`;
    if (sendBtn) {
      sendBtn.disabled = n === 0;
      sendBtn.classList.toggle('opacity-40', n === 0);
      sendBtn.classList.toggle('cursor-not-allowed', n === 0);
      sendBtn.textContent = n > 1 ? `Enviar (${n})` : 'Enviar';
    }
  }

  async function sendShareSheetToSelected() {
    if (!chatState.sharePayload || !chatState.selectedShareRecipients.size) return;
    const msgText = (document.getElementById('shareSheetMessageInput')?.value || '').trim();
    const useTransposed = document.getElementById('shareUseTransposedCheck')?.checked !== false;
    const includeNotes = Boolean(document.getElementById('shareIncludeNotesCheck')?.checked);
    const builtPayload = deps.buildSharePayloadSnapshot(chatState.sharePayload, { useTransposed, includeNotes });
    const recipients = [...chatState.selectedShareRecipients];

    const sendBtn = document.getElementById('shareSheetSendBtn');
    if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = 'Enviando...'; }

    let sentCount = 0;
    for (const peerId of recipients) {
      try {
        const res = await callApi('chat-open', { peerId, selfId: deps.getAuth().userId });
        const chat = res.chat;
        if (!chat) continue;
        if (msgText) {
          await callApi('chat-send', { chatId: chat.id, recipientId: peerId, kind: 'text', textBody: msgText });
        }
        await callApi('chat-send', {
          chatId: chat.id,
          recipientId: peerId,
          kind: builtPayload.kind,
          textBody: builtPayload.title || '',
          payload: builtPayload
        });
        deps.notifyPeerPing(peerId, { chatId: chat.id, fromUserId: deps.getAuth().userId, title: builtPayload.title });
        sentCount++;
      } catch (err) {
        deps.showToast(err.message, 'error');
      }
    }

    if (sentCount > 0) {
      deps.closeModals();
      deps.showToast(`Enviado a ${sentCount} ${sentCount === 1 ? 'chat' : 'chats'}`, 'success');
      await loadChats({ silent: true });
    } else if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.textContent = 'Enviar';
    }
  }

  // ---- CHAT INBOX & CONVERSATION ----
  async function openChatDrawer(targetPeerId = null) {
    const auth = deps.getAuth();
    if (!auth.loggedIn) {
      deps.showToast('Inicia sesión en Perfil para abrir tus chats y compartir con otros músicos.', 'info');
      deps.openProfileModal();
      return;
    }
    const overlay = document.getElementById('chatDrawerOverlay');
    if (!overlay) return;
    overlay.classList.remove('hidden');
    overlay.classList.add('flex');

    await loadChats({ silent: true });
    await flushPendingOutbox();

    if (targetPeerId) {
      try {
        const res = await callApi('chat-open', { peerId: targetPeerId, selfId: auth.userId });
        if (res.chat) {
          chatState.activeChatId = res.chat.id;
          await loadChats({ silent: true });
          await openConversation(res.chat.id);
        }
      } catch (err) {
        deps.showToast(err.message, 'error');
      }
    } else {
      syncMobileChatLayout();
      renderChatThreads();
    }
  }

  function closeChatDrawer() {
    const overlay = document.getElementById('chatDrawerOverlay');
    if (!overlay) return;
    overlay.classList.add('hidden');
    overlay.classList.remove('flex');
  }

  function syncMobileChatLayout() {
    const listCol = document.getElementById('chatInboxColumn');
    const threadCol = document.getElementById('chatThreadColumn');
    if (!listCol || !threadCol) return;
    const hasActive = Boolean(chatState.activeChatId);
    listCol.classList.toggle('hidden', hasActive);
    listCol.classList.add('lg:flex');
    threadCol.classList.toggle('hidden', !hasActive);
    threadCol.classList.add('lg:flex');
  }

  function renderChatThreads() {
    const wrap = document.getElementById('chatThreadsList');
    if (!wrap) return;
    const myId = deps.getAuth().userId;
    const q = normalizeStr(document.getElementById('chatInboxSearchInput')?.value || '');

    const filtered = chatState.chats.filter((c) => {
      if (c.status === 'rejected') return false;
      const isIncomingReq = c.status === 'pending' && c.initiator_id !== myId;
      if (chatState.inboxFilter === 'requests' && !isIncomingReq) return false;
      if (chatState.inboxFilter === 'primary' && isIncomingReq) return false;
      if (!q) return true;
      const p = getPeerProfile(getPeerId(c));
      return normalizeStr(`${p.display_name} ${p.username} ${c.last_message_text}`).includes(q);
    });

    wrap.innerHTML = filtered.length ? filtered.map((c) => {
      const pid = getPeerId(c);
      const p = getPeerProfile(pid);
      const active = c.id === chatState.activeChatId;
      const unread = Number(c.unread_for?.[myId] || 0);
      const muted = Boolean(c.muted_by?.[myId]);
      const online = isUserOnline(p);
      return `
        <button type="button" data-action="chat-select-thread" data-chat-id="${escapeHtml(c.id)}"
          class="w-full flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition ${active ? 'border-emerald-600 ring-1 ring-emerald-500' : 'border-transparent hover:bg-stone-500/10'}">
          <div class="relative shrink-0">
            ${renderProfileAvatarHtml(p, 'h-10 w-10')}
            ${online ? '<span class="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-emerald-500 border border-white"></span>' : ''}
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex items-center justify-between gap-1">
              <span class="text-xs font-bold truncate">${escapeHtml(p.display_name || 'Músico')}</span>
              <span class="flex items-center gap-1 shrink-0">
                ${muted ? '<span class="text-[10px] studio-muted" title="Silenciado">🔇</span>' : ''}
                ${unread > 0 ? `<span class="rounded-full bg-emerald-600 text-white px-1.5 py-0.5 text-[10px] font-bold">${unread}</span>` : ''}
              </span>
            </div>
            <p class="text-[11px] studio-muted truncate">${escapeHtml(c.last_message_text || (p.username ? '@' + p.username : 'Nueva conversación'))}</p>
          </div>
        </button>`;
    }).join('') : `<p class="text-xs studio-muted text-center py-6 px-3">${chatState.inboxFilter === 'requests' ? 'No tienes solicitudes pendientes.' : 'Aún no hay conversaciones. Busca un músico arriba o comparte una canción.'}</p>`;

    document.querySelectorAll('[data-action="chat-inbox-tab"]').forEach((tab) => {
      const on = tab.dataset.filter === chatState.inboxFilter;
      tab.classList.toggle('is-active-tab', on);
    });
  }

  async function openConversation(chatId) {
    chatState.activeChatId = chatId;
    chatState.replyTo = null;
    chatState.editingMessageId = null;
    chatState.chatTabFilter = 'all';
    syncMobileChatLayout();
    renderChatThreads();
    renderActiveChatHeader();
    renderChatMessages();

    if (navigator.onLine !== false) {
      try {
        const data = await callApi('chat-messages', { chatId });
        chatState.messagesByChat[chatId] = data.messages || [];
        persistCache();
        renderChatMessages();
        await callApi('chat-seen', { chatId });
        const chat = chatState.chats.find((c) => c.id === chatId);
        if (chat) {
          chat.unread_for = { ...(chat.unread_for || {}), [deps.getAuth().userId]: 0 };
        }
        updateUnreadBadgeUi();
        renderChatThreads();
      } catch {}
    }
  }

  function renderActiveChatHeader() {
    const emptyEl = document.getElementById('chatThreadEmptyState');
    const bodyEl = document.getElementById('chatThreadActiveWrap');
    const chat = chatState.chats.find((c) => c.id === chatState.activeChatId);
    if (!chat) {
      emptyEl?.classList.remove('hidden');
      bodyEl?.classList.add('hidden');
      return;
    }
    emptyEl?.classList.add('hidden');
    bodyEl?.classList.remove('hidden');

    const myId = deps.getAuth().userId;
    const p = getPeerProfile(getPeerId(chat));
    const av = document.getElementById('chatActivePeerAvatar');
    const nm = document.getElementById('chatActivePeerName');
    const st = document.getElementById('chatActivePeerStatus');
    const muteBtn = document.getElementById('chatMuteBtn');
    const reqBanner = document.getElementById('chatRequestBanner');

    if (av) av.innerHTML = renderProfileAvatarHtml(p, 'h-9 w-9');
    if (nm) nm.textContent = p.display_name || 'Músico';
    const typingUntil = chatState.typingMap[chat.id] || 0;
    if (st) st.textContent = Date.now() < typingUntil ? 'Escribiendo...' : formatPresenceText(p);

    const muted = Boolean(chat.muted_by?.[myId]);
    if (muteBtn) muteBtn.textContent = muted ? '🔔 Activar' : '🔇 Silenciar';

    const isPendingIncoming = chat.status === 'pending' && chat.initiator_id !== myId;
    reqBanner?.classList.toggle('hidden', !isPendingIncoming);

    document.querySelectorAll('[data-action="chat-view-filter"]').forEach((btn) => {
      btn.classList.toggle('is-active-tab', btn.dataset.mode === chatState.chatTabFilter);
    });

    // Pinned messages bar
    const pinnedBar = document.getElementById('chatPinnedBar');
    const pinnedIds = Array.isArray(chat.pinned_message_ids) ? chat.pinned_message_ids : [];
    const msgs = chatState.messagesByChat[chat.id] || [];
    const pinnedMsgs = pinnedIds.map((id) => msgs.find((m) => m.id === id && !m.deleted_at)).filter(Boolean);
    if (pinnedBar) {
      if (!pinnedMsgs.length) {
        pinnedBar.classList.add('hidden');
      } else {
        pinnedBar.classList.remove('hidden');
        pinnedBar.innerHTML = pinnedMsgs.map((pm) => `
          <div class="flex items-center justify-between gap-2 text-[11px]">
            <span class="truncate">📌 ${escapeHtml(pm.payload?.title || pm.text_body || 'Elemento fijado')}</span>
            <button type="button" data-action="chat-unpin-msg" data-msg-id="${escapeHtml(pm.id)}" class="studio-muted hover:text-red-500 font-bold">✕</button>
          </div>`).join('');
      }
    }
  }

  function renderChatMessages() {
    const feed = document.getElementById('chatMessagesFeed');
    const chat = chatState.chats.find((c) => c.id === chatState.activeChatId);
    if (!feed || !chat) return;
    const myId = deps.getAuth().userId;
    const clearedAt = chat.cleared_at_for?.[myId] ? new Date(chat.cleared_at_for[myId]).getTime() : 0;
    const q = normalizeStr(chatState.chatInternalQuery);

    const rawMsgs = [
      ...(chatState.messagesByChat[chat.id] || []),
      ...chatState.pendingOutbox.filter((o) => o.chatId === chat.id).map((o) => ({
        id: o.id,
        chat_id: o.chatId,
        sender_id: myId,
        recipient_id: o.recipientId,
        kind: o.kind,
        text_body: o.textBody,
        payload: o.payload,
        reply_preview: o.replyPreview,
        liked_by: [],
        pendingOffline: true,
        created_at: new Date().toISOString()
      }))
    ].filter((m) => {
      if (clearedAt && new Date(m.created_at).getTime() <= clearedAt) return false;
      if (chatState.chatTabFilter === 'songs' && m.kind === 'text') return false;
      if (q) {
        const hay = normalizeStr(`${m.text_body} ${m.payload?.title || ''} ${m.payload?.content || ''}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    feed.innerHTML = rawMsgs.length ? rawMsgs.map((m) => {
      const isMe = m.sender_id === myId;
      const likes = Array.isArray(m.liked_by) ? m.liked_by : [];
      const timeStr = m.created_at ? new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

      if (m.deleted_at) {
        return `<div class="flex ${isMe ? 'justify-end' : 'justify-start'}"><div class="rounded-2xl border px-3 py-1.5 text-[11px] italic studio-muted">Mensaje anulado</div></div>`;
      }

      const statusLabel = m.pendingOffline ? 'Pendiente ⏱' : (isMe ? (m.seen_at ? 'Visto' : 'Enviado') : '');
      const replyHtml = m.reply_preview ? `<div class="mb-1 border-l-2 pl-2 text-[11px] opacity-80 truncate">↩ ${escapeHtml(m.reply_preview)}</div>` : '';
      const heartHtml = likes.length ? `<span class="inline-flex items-center gap-0.5 text-xs ml-1">❤️${likes.length > 1 ? likes.length : ''}</span>` : '';

      const controlsHtml = `
        <div class="flex flex-wrap items-center gap-1.5 mt-1 text-[10px] opacity-75">
          <button type="button" data-action="chat-reply-msg" data-msg-id="${escapeHtml(m.id)}" class="hover:underline">Responder</button>
          <button type="button" data-action="chat-pin-msg" data-msg-id="${escapeHtml(m.id)}" class="hover:underline">Fijar</button>
          ${isMe && !m.pendingOffline && m.kind === 'text' ? `<button type="button" data-action="chat-edit-msg" data-msg-id="${escapeHtml(m.id)}" class="hover:underline">Editar</button>` : ''}
          ${isMe && !m.pendingOffline ? `<button type="button" data-action="chat-unsend-msg" data-msg-id="${escapeHtml(m.id)}" class="hover:underline text-red-400">Anular</button>` : ''}
        </div>`;

      if (m.kind === 'image' && m.payload?.imageDataUrl) {
        return `
          <div class="flex ${isMe ? 'justify-end' : 'justify-start'}">
            <div data-msg-dbl="${escapeHtml(m.id)}" class="max-w-[82%] rounded-2xl border p-2 space-y-1.5 ${isMe ? 'chat-bubble-me' : 'chat-bubble-them'}">
              ${replyHtml}
              <img src="${escapeHtml(m.payload.imageDataUrl)}" alt="Foto compartida" class="rounded-xl max-h-60 object-contain" />
              ${m.text_body ? `<p class="text-xs">${escapeHtml(m.text_body)}</p>` : ''}
              <div class="flex items-center justify-between gap-2 text-[10px] opacity-75">
                <span>${timeStr} ${statusLabel}</span>
                ${heartHtml}
              </div>
              ${controlsHtml}
            </div>
          </div>`;
      }

      if (m.kind !== 'text' && m.payload) {
        const p = m.payload;
        const alreadySaved = deps.isSharedItemAlreadySaved(p);
        const kindBadge = p.kind === 'medley' ? 'Medley' : p.kind === 'lyric' ? 'Letra' : p.kind === 'score' ? 'Partitura' : 'Acordes';
        const previewLines = String(p.content || p.harmonicSummary || '').split('\n').slice(0, 2).join('\n');
        return `
          <div class="flex ${isMe ? 'justify-end' : 'justify-start'}">
            <div data-msg-dbl="${escapeHtml(m.id)}" class="w-full max-w-[88%] sm:max-w-[78%] rounded-2xl border p-3 space-y-2 studio-sheet">
              ${replyHtml}
              <div class="flex items-center justify-between gap-2">
                <span class="text-[11px] font-bold text-emerald-600">${kindBadge}${p.key ? ` · ${escapeHtml(p.key)}` : ''}${p.bpm ? ` · ${p.bpm} BPM` : ''}</span>
                ${alreadySaved ? '<span class="text-[11px] font-semibold text-emerald-600">Guardada ✓</span>' : ''}
              </div>
              <div class="text-xs font-extrabold">${escapeHtml(p.title || 'Elemento musical')}</div>
              ${previewLines ? `<pre class="rounded-lg border p-2 font-mono text-[11px] overflow-x-auto max-h-20 studio-subpanel">${escapeHtml(previewLines)}</pre>` : ''}
              ${p.kind === 'medley' && Array.isArray(p.items) ? `<p class="text-[11px] studio-muted">${p.items.length} canciones incluidas</p>` : ''}
              <div class="flex flex-wrap items-center gap-1.5">
                <button type="button" data-action="chat-preview-card" data-chat-id="${escapeHtml(chat.id)}" data-msg-id="${escapeHtml(m.id)}" class="rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white">${alreadySaved ? 'Ver / Abrir' : 'Guardar en mi atril'}</button>
                <button type="button" data-action="chat-forward-card" data-chat-id="${escapeHtml(chat.id)}" data-msg-id="${escapeHtml(m.id)}" class="rounded-lg border px-2.5 py-1 text-[11px] font-semibold studio-btn">Reenviar</button>
                ${isMe && p.sourceId ? `<button type="button" data-action="chat-send-update" data-chat-id="${escapeHtml(chat.id)}" data-msg-id="${escapeHtml(m.id)}" class="rounded-lg border px-2.5 py-1 text-[11px] font-semibold studio-btn">Enviar actualización</button>` : ''}
                ${heartHtml}
              </div>
              <div class="flex items-center justify-between text-[10px] studio-muted">
                <span>${timeStr} ${statusLabel}</span>
              </div>
              ${controlsHtml}
            </div>
          </div>`;
      }

      return `
        <div class="flex ${isMe ? 'justify-end' : 'justify-start'}">
          <div data-msg-dbl="${escapeHtml(m.id)}" class="max-w-[82%] rounded-2xl px-3.5 py-2 text-xs select-none ${isMe ? 'chat-bubble-me' : 'chat-bubble-them'}">
            ${replyHtml}
            <div class="whitespace-pre-wrap break-words">${escapeHtml(m.text_body || '')}${heartHtml}</div>
            <div class="mt-1 text-[10px] opacity-75 text-right">${timeStr}${m.edited_at ? ' · editado' : ''}${statusLabel ? ` · ${statusLabel}` : ''}</div>
            ${controlsHtml}
          </div>
        </div>`;
    }).join('') : `<p class="text-xs studio-muted text-center py-8">${chatState.chatTabFilter === 'songs' ? 'No hay canciones compartidas aún en este chat.' : 'Envía una canción o un mensaje para iniciar la conversación.'}</p>`;

    feed.querySelectorAll('[data-msg-dbl]').forEach((el) => {
      el.addEventListener('dblclick', () => toggleHeartReaction(el.dataset.msgDbl));
    });
    feed.scrollTop = feed.scrollHeight;
  }

  async function toggleHeartReaction(messageId) {
    const chatId = chatState.activeChatId;
    const msgs = chatState.messagesByChat[chatId] || [];
    const msg = msgs.find((m) => m.id === messageId);
    const myId = deps.getAuth().userId;
    if (!msg || !myId) return;
    const current = Array.isArray(msg.liked_by) ? [...msg.liked_by] : [];
    const idx = current.indexOf(myId);
    if (idx >= 0) current.splice(idx, 1);
    else current.push(myId);
    msg.liked_by = current;
    persistCache();
    renderChatMessages();
    try {
      await callApi('chat-react', { messageId, likedBy: current });
      const chat = chatState.chats.find((c) => c.id === chatId);
      if (chat) deps.notifyPeerPing(getPeerId(chat), { chatId, fromUserId: myId });
    } catch {}
  }

  async function sendTextOrPayload({ kind = 'text', textBody = '', payload = null }) {
    const chat = chatState.chats.find((c) => c.id === chatState.activeChatId);
    if (!chat) return;
    const myId = deps.getAuth().userId;
    const recipientId = getPeerId(chat);

    if (chatState.editingMessageId && kind === 'text') {
      const editId = chatState.editingMessageId;
      chatState.editingMessageId = null;
      try {
        const res = await callApi('chat-edit-delete', { messageId: editId, op: 'edit', textBody });
        const list = chatState.messagesByChat[chat.id] || [];
        const i = list.findIndex((x) => x.id === editId);
        if (i >= 0 && res.message) list[i] = res.message;
        persistCache();
        renderChatMessages();
      } catch (err) {
        deps.showToast(err.message, 'error');
      }
      return;
    }

    const reqBody = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      chatId: chat.id,
      recipientId,
      kind,
      textBody,
      payload,
      replyToId: chatState.replyTo?.id || null,
      replyPreview: chatState.replyTo?.preview || null
    };
    chatState.replyTo = null;
    document.getElementById('chatReplyBar')?.classList.add('hidden');

    if (navigator.onLine === false) {
      chatState.pendingOutbox.push(reqBody);
      persistCache();
      renderChatMessages();
      deps.showToast('Sin conexión: guardado como Pendiente para enviarse solo.', 'info');
      return;
    }

    try {
      const res = await callApi('chat-send', reqBody);
      if (!chatState.messagesByChat[chat.id]) chatState.messagesByChat[chat.id] = [];
      if (res.message) chatState.messagesByChat[chat.id].push(res.message);
      persistCache();
      renderChatMessages();
      deps.notifyPeerPing(recipientId, { chatId: chat.id, fromUserId: myId, title: payload?.title || '' });
      await loadChats({ silent: true });
    } catch (err) {
      chatState.pendingOutbox.push(reqBody);
      persistCache();
      renderChatMessages();
      deps.showToast(err.message || 'Guardado en cola pendiente', 'warning');
    }
  }

  async function handleAction(action, el) {
    switch (action) {
      case 'open-chat-inbox':
        await openChatDrawer();
        return true;
      case 'close-chat-drawer':
        closeChatDrawer();
        return true;
      case 'chat-back-to-inbox':
        chatState.activeChatId = null;
        syncMobileChatLayout();
        return true;
      case 'chat-inbox-tab':
        chatState.inboxFilter = el.dataset.filter || 'primary';
        renderChatThreads();
        return true;
      case 'chat-select-thread':
        if (el.dataset.chatId) await openConversation(el.dataset.chatId);
        return true;
      case 'share-toggle-recipient': {
        const pid = el.dataset.peerId;
        if (pid) {
          if (chatState.selectedShareRecipients.has(pid)) chatState.selectedShareRecipients.delete(pid);
          else chatState.selectedShareRecipients.add(pid);
          renderShareRecipientsGrid();
        }
        return true;
      }
      case 'share-sheet-send':
        await sendShareSheetToSelected();
        return true;
      case 'chat-accept-request':
      case 'chat-reject-request': {
        const chatId = chatState.activeChatId;
        if (!chatId) return true;
        const nextStatus = action === 'chat-accept-request' ? 'accepted' : 'rejected';
        await callApi('chat-update', { chatId, status: nextStatus });
        if (nextStatus === 'rejected') chatState.activeChatId = null;
        await loadChats({ silent: true });
        renderActiveChatHeader();
        syncMobileChatLayout();
        return true;
      }
      case 'chat-toggle-mute': {
        const chat = chatState.chats.find((c) => c.id === chatState.activeChatId);
        if (!chat) return true;
        const myId = deps.getAuth().userId;
        const mutedBy = { ...(chat.muted_by || {}), [myId]: !chat.muted_by?.[myId] };
        chat.muted_by = mutedBy;
        renderActiveChatHeader();
        renderChatThreads();
        updateUnreadBadgeUi();
        await callApi('chat-update', { chatId: chat.id, mutedBy });
        return true;
      }
      case 'chat-mark-unread': {
        const chat = chatState.chats.find((c) => c.id === chatState.activeChatId);
        if (!chat) return true;
        const myId = deps.getAuth().userId;
        const unreadFor = { ...(chat.unread_for || {}), [myId]: Math.max(1, Number(chat.unread_for?.[myId] || 0)) };
        chat.unread_for = unreadFor;
        updateUnreadBadgeUi();
        renderChatThreads();
        await callApi('chat-update', { chatId: chat.id, unreadFor });
        deps.showToast('Chat marcado como no leído', 'info');
        return true;
      }
      case 'chat-clear-thread': {
        const chat = chatState.chats.find((c) => c.id === chatState.activeChatId);
        if (!chat) return true;
        const myId = deps.getAuth().userId;
        const clearedAtFor = { ...(chat.cleared_at_for || {}), [myId]: new Date().toISOString() };
        chat.cleared_at_for = clearedAtFor;
        renderChatMessages();
        await callApi('chat-update', { chatId: chat.id, clearedAtFor });
        deps.showToast('Conversación limpiada de tu vista (tus canciones guardadas siguen intactas).', 'info');
        return true;
      }
      case 'chat-view-filter':
        chatState.chatTabFilter = el.dataset.mode === 'songs' ? 'songs' : 'all';
        renderActiveChatHeader();
        renderChatMessages();
        return true;
      case 'chat-reply-msg': {
        const msgs = chatState.messagesByChat[chatState.activeChatId] || [];
        const msg = msgs.find((m) => m.id === el.dataset.msgId);
        if (msg) {
          chatState.replyTo = { id: msg.id, preview: msg.payload?.title || msg.text_body || 'Elemento' };
          const bar = document.getElementById('chatReplyBar');
          const txt = document.getElementById('chatReplyBarText');
          if (txt) txt.textContent = `Respondiendo a: ${chatState.replyTo.preview}`;
          bar?.classList.remove('hidden');
          document.getElementById('chatMessageInput')?.focus();
        }
        return true;
      }
      case 'chat-cancel-reply':
        chatState.replyTo = null;
        chatState.editingMessageId = null;
        document.getElementById('chatReplyBar')?.classList.add('hidden');
        return true;
      case 'chat-pin-msg':
      case 'chat-unpin-msg': {
        const chat = chatState.chats.find((c) => c.id === chatState.activeChatId);
        if (!chat) return true;
        let pinned = Array.isArray(chat.pinned_message_ids) ? [...chat.pinned_message_ids] : [];
        const mid = el.dataset.msgId;
        if (action === 'chat-pin-msg') {
          if (!pinned.includes(mid)) pinned = [mid, ...pinned].slice(0, 3);
        } else {
          pinned = pinned.filter((x) => x !== mid);
        }
        chat.pinned_message_ids = pinned;
        renderActiveChatHeader();
        await callApi('chat-update', { chatId: chat.id, pinnedMessageIds: pinned });
        return true;
      }
      case 'chat-edit-msg': {
        const msgs = chatState.messagesByChat[chatState.activeChatId] || [];
        const msg = msgs.find((m) => m.id === el.dataset.msgId);
        if (msg) {
          chatState.editingMessageId = msg.id;
          const inp = document.getElementById('chatMessageInput');
          if (inp) { inp.value = msg.text_body || ''; inp.focus(); }
          const bar = document.getElementById('chatReplyBar');
          const txt = document.getElementById('chatReplyBarText');
          if (txt) txt.textContent = 'Editando mensaje...';
          bar?.classList.remove('hidden');
        }
        return true;
      }
      case 'chat-unsend-msg': {
        const msgId = el.dataset.msgId;
        const chatId = chatState.activeChatId;
        if (!msgId || !chatId) return true;
        const res = await callApi('chat-edit-delete', { messageId: msgId, op: 'delete' });
        const list = chatState.messagesByChat[chatId] || [];
        const i = list.findIndex((x) => x.id === msgId);
        if (i >= 0 && res.message) list[i] = res.message;
        persistCache();
        renderChatMessages();
        return true;
      }
      case 'chat-attach-image':
        document.getElementById('chatImageFileInput')?.click();
        return true;
      case 'chat-open-library-picker':
        renderChatLibraryPicker();
        deps.openModal('chatLibraryPickerModal');
        return true;
      case 'chat-send-library-item': {
        const kind = el.dataset.kind;
        const itemId = el.dataset.id;
        const built = deps.buildSharePayloadById(kind, itemId);
        if (built) {
          deps.closeModals();
          await sendTextOrPayload({ kind: built.kind, textBody: built.title, payload: built });
        }
        return true;
      }
      case 'chat-preview-card': {
        const msgs = chatState.messagesByChat[el.dataset.chatId] || [];
        const msg = msgs.find((m) => m.id === el.dataset.msgId);
        if (msg?.payload) deps.openReceivedCardPreview(msg.payload);
        return true;
      }
      case 'chat-forward-card': {
        const msgs = chatState.messagesByChat[el.dataset.chatId] || [];
        const msg = msgs.find((m) => m.id === el.dataset.msgId);
        if (msg?.payload) await openShareSheet({ ...msg.payload, kindLabel: msg.payload.kind });
        return true;
      }
      case 'chat-send-update': {
        const msgs = chatState.messagesByChat[el.dataset.chatId] || [];
        const msg = msgs.find((m) => m.id === el.dataset.msgId);
        if (msg?.payload?.sourceId) {
          const fresh = deps.buildSharePayloadById(msg.payload.kind, msg.payload.sourceId);
          if (fresh) {
            await sendTextOrPayload({ kind: fresh.kind, textBody: `Actualización: ${fresh.title}`, payload: fresh });
          } else {
            deps.showToast('No se encontró el original en tu biblioteca.', 'warning');
          }
        }
        return true;
      }
      case 'chat-banner-open': {
        const cid = el.dataset.chatId;
        document.getElementById('chatLiveBanner')?.classList.add('hidden');
        if (cid) {
          await openChatDrawer();
          await openConversation(cid);
        }
        return true;
      }
      default:
        return false;
    }
  }

  function renderChatLibraryPicker() {
    const wrap = document.getElementById('chatLibraryPickerList');
    if (!wrap) return;
    const q = normalizeStr(document.getElementById('chatLibrarySearchInput')?.value || '');
    const items = deps.getAllShareableItems().filter((it) => !q || normalizeStr(it.title).includes(q)).slice(0, 40);
    wrap.innerHTML = items.length ? items.map((it) => `
      <button type="button" data-action="chat-send-library-item" data-kind="${escapeHtml(it.kind)}" data-id="${escapeHtml(it.id)}"
        class="w-full flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs studio-btn hover:border-emerald-500">
        <span class="truncate font-semibold">${escapeHtml(it.title)}</span>
        <span class="text-[11px] studio-muted shrink-0">${escapeHtml(it.kindLabel)}${it.key ? ` · ${escapeHtml(it.key)}` : ''}</span>
      </button>`).join('') : '<p class="text-xs studio-muted text-center py-4">Sin elementos coincidentes.</p>';
  }

  function bindUiEvents() {
    document.getElementById('shareSheetSearchInput')?.addEventListener('input', () => {
      renderShareRecipientsGrid();
      const val = (document.getElementById('shareSheetSearchInput')?.value || '').trim();
      clearTimeout(window.__shareDirTimer);
      window.__shareDirTimer = setTimeout(async () => {
        await searchDirectory(val);
        renderShareRecipientsGrid();
      }, 280);
    });

    document.getElementById('chatInboxSearchInput')?.addEventListener('input', () => renderChatThreads());
    document.getElementById('chatInternalSearchInput')?.addEventListener('input', (e) => {
      chatState.chatInternalQuery = e.target.value || '';
      renderChatMessages();
    });
    document.getElementById('chatLibrarySearchInput')?.addEventListener('input', renderChatLibraryPicker);

    const msgInput = document.getElementById('chatMessageInput');
    let lastTypingSent = 0;
    msgInput?.addEventListener('input', () => {
      if (Date.now() - lastTypingSent < 2200) return;
      const chat = chatState.chats.find((c) => c.id === chatState.activeChatId);
      if (chat) {
        lastTypingSent = Date.now();
        deps.sendTyping(getPeerId(chat), chat.id);
      }
    });

    document.getElementById('chatComposerForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const inp = document.getElementById('chatMessageInput');
      const txt = (inp?.value || '').trim();
      if (!txt) return;
      inp.value = '';
      await sendTextOrPayload({ kind: 'text', textBody: txt });
    });

    // Compresión WebP ligera <= 1 MB para fotos en chat
    document.getElementById('chatImageFileInput')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = async () => {
          const maxDim = 1080;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          URL.revokeObjectURL(url);
          let dataUrl = canvas.toDataURL('image/webp', 0.78);
          if (dataUrl.length > 980000) dataUrl = canvas.toDataURL('image/webp', 0.58);
          await sendTextOrPayload({
            kind: 'image',
            textBody: '',
            payload: { kind: 'image', imageDataUrl: dataUrl }
          });
        };
        img.src = url;
      } catch {
        deps.showToast('No se pudo comprimir la foto.', 'error');
      }
    });
  }

  async function onRealtimeEvent(ev) {
    if (ev?.fromUserId && ev.fromUserId !== deps.getAuth().userId && ev.title && !deps.isStageProtected()) {
      const banner = document.getElementById('chatLiveBanner');
      const textEl = document.getElementById('chatLiveBannerText');
      const p = getPeerProfile(ev.fromUserId);
      if (banner && textEl) {
        textEl.textContent = `${p.display_name || 'Un músico'} te envió: ${ev.title}`;
        banner.dataset.chatId = ev.chatId || '';
        banner.classList.remove('hidden');
        clearTimeout(window.__chatBannerTimer);
        window.__chatBannerTimer = setTimeout(() => banner.classList.add('hidden'), 4500);
      }
    }
    await loadChats({ silent: true });
    const overlayOpen = !document.getElementById('chatDrawerOverlay')?.classList.contains('hidden');
    if (overlayOpen && chatState.activeChatId) {
      await openConversation(chatState.activeChatId);
    }
  }

  function onTypingEvent({ chatId }) {
    if (!chatId) return;
    chatState.typingMap[chatId] = Date.now() + 3200;
    if (chatId === chatState.activeChatId) {
      renderActiveChatHeader();
      setTimeout(() => {
        if (chatState.activeChatId === chatId) renderActiveChatHeader();
      }, 3300);
    }
  }

  bindUiEvents();

  return {
    syncMyPublicProfile,
    loadChats,
    flushPendingOutbox,
    openShareSheet,
    openChatDrawer,
    closeChatDrawer,
    handleAction,
    onRealtimeEvent,
    onTypingEvent,
    updateUnreadBadgeUi
  };
}
