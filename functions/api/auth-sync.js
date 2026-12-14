/**
 * Cloudflare Pages Function: /api/auth-sync
 * Puente híbrido para Supabase Auth (Correo+Contraseña, Google OAuth, Enlace mágico, Recuperar/Cambiar clave)
 * y sincronización ligera de repertorio en `atril_backups`.
 * Usa variables de entorno de Cloudflare (SUPABASE_URL, SUPABASE_ANON_KEY) por defecto,
 * o cabeceras opcionales x-sb-url / x-sb-key si el usuario configura su propio proyecto.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-sb-url, x-sb-key'
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS }
  });
}

function getCreds(request, env) {
  const hdrUrl = (request.headers.get('x-sb-url') || '').trim().replace(/\/$/, '');
  const hdrKey = (request.headers.get('x-sb-key') || '').trim();
  const envUrl = String(env?.SUPABASE_URL || '').trim().replace(/\/$/, '');
  const envAnon = String(env?.SUPABASE_ANON_KEY || '').trim();
  const envKey = envAnon || String(env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const url = hdrUrl || envUrl;
  const key = hdrKey || envKey;
  const publicAnonKey = hdrKey || envAnon;
  return {
    url,
    key,
    publicAnonKey,
    configured: Boolean(url && key),
    source: hdrUrl ? 'custom' : (envUrl ? 'cloudflare' : 'none')
  };
}

function parseJwtSub(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return '';
    const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    const data = JSON.parse(json);
    return String(data?.sub || '').trim();
  } catch {
    return '';
  }
}

async function fetchUserRest(creds, baseHeaders, body, url, initBuilder) {
  let token = String(body.accessToken || '').trim();
  let refreshed = null;

  if (!token && body.refreshToken) {
    refreshed = await refreshSupabaseSession(creds, baseHeaders, body.refreshToken);
    if (refreshed?.accessToken) token = refreshed.accessToken;
  }
  if (!token) {
    return { resp: null, refreshed: null, userId: '', missingAuth: true };
  }

  let resp = await fetch(url, initBuilder(token));
  if (resp.status === 401 && body.refreshToken) {
    const nextSession = await refreshSupabaseSession(creds, baseHeaders, body.refreshToken);
    if (nextSession?.accessToken) {
      refreshed = nextSession;
      token = nextSession.accessToken;
      resp = await fetch(url, initBuilder(token));
    }
  }

  return { resp, refreshed, userId: parseJwtSub(token), missingAuth: false };
}

async function refreshSupabaseSession(creds, baseHeaders, refreshToken) {
  const rt = String(refreshToken || '').trim();
  if (!rt) return null;
  try {
    const resp = await fetch(`${creds.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({ refresh_token: rt })
    });
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    if (data?.access_token) {
      return { accessToken: data.access_token, refreshToken: data.refresh_token || rt };
    }
  } catch {}
  return null;
}

async function fetchAtrilBackupWithRetry(creds, baseHeaders, body, url, initBuilder) {
  const initialBearer = String(body.accessToken || '').trim() || creds.key;
  let refreshed = null;
  let resp = await fetch(url, initBuilder(initialBearer));

  if (resp.status === 401) {
    if (body.refreshToken) {
      const nextSession = await refreshSupabaseSession(creds, baseHeaders, body.refreshToken);
      if (nextSession?.accessToken) {
        refreshed = nextSession;
        resp = await fetch(url, initBuilder(nextSession.accessToken));
      }
    }
    if (!resp.ok && initialBearer !== creds.key) {
      resp = await fetch(url, initBuilder(creds.key));
    }
  }

  return { resp, refreshed };
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const creds = getCreds(request, env);
  const reqUrl = new URL(request.url);
  const action = reqUrl.searchParams.get('action') || 'config';

  if (action === 'config') {
    const redirectTo = reqUrl.searchParams.get('redirect_to') || reqUrl.origin;
    const googleUrl = creds.configured
      ? `${creds.url}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectTo)}`
      : '';
    return jsonResponse({
      ok: true,
      configured: creds.configured,
      source: creds.source,
      googleUrl,
      supabaseUrl: creds.url,
      supabaseAnonKey: creds.publicAnonKey
    });
  }

  return jsonResponse({ ok: false, error: 'Acción GET no soportada' }, 400);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const creds = getCreds(request, env);

  if (!creds.configured) {
    return jsonResponse({
      ok: false,
      configured: false,
      error: 'Supabase no está configurado en Cloudflare ni en Opciones avanzadas.'
    }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'JSON inválido.' }, 400);
  }

  const action = String(body?.action || '').trim();
  const baseHeaders = {
    'Content-Type': 'application/json',
    apikey: creds.key
  };

  try {
    if (action === 'signup') {
      const resp = await fetch(`${creds.url}/auth/v1/signup`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          email: String(body.email || '').trim(),
          password: String(body.password || ''),
          data: { name: String(body.name || '').trim() }
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return jsonResponse({ ok: false, error: data.msg || data.error_description || data.message || `Error ${resp.status}` }, resp.status);
      }
      return jsonResponse({ ok: true, user: data.user || data, session: data.access_token ? data : data.session || null });
    }

    if (action === 'login') {
      const resp = await fetch(`${creds.url}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          email: String(body.email || '').trim(),
          password: String(body.password || '')
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return jsonResponse({ ok: false, error: data.error_description || data.msg || 'Correo o contraseña incorrectos.' }, resp.status);
      }
      return jsonResponse({ ok: true, user: data.user || null, session: data });
    }

    if (action === 'magic-link') {
      const resp = await fetch(`${creds.url}/auth/v1/otp`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          email: String(body.email || '').trim(),
          create_user: true,
          options: body.redirectTo ? { emailRedirectTo: String(body.redirectTo) } : undefined
        })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return jsonResponse({ ok: false, error: data.msg || data.error_description || 'No se pudo enviar el enlace.' }, resp.status);
      }
      return jsonResponse({ ok: true });
    }

    if (action === 'recover') {
      const rUrl = body.redirectTo ? `?redirect_to=${encodeURIComponent(String(body.redirectTo))}` : '';
      const resp = await fetch(`${creds.url}/auth/v1/recover${rUrl}`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          email: String(body.email || '').trim(),
          redirect_to: body.redirectTo ? String(body.redirectTo) : undefined
        })
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        return jsonResponse({ ok: false, error: data.msg || data.error_description || 'No se pudo enviar el correo de recuperación.' }, resp.status);
      }
      return jsonResponse({ ok: true });
    }

    if (action === 'update-password') {
      const accessToken = String(body.accessToken || '').trim();
      if (!accessToken) return jsonResponse({ ok: false, error: 'Sesión requerida para cambiar contraseña.' }, 401);
      const resp = await fetch(`${creds.url}/auth/v1/user`, {
        method: 'PUT',
        headers: { ...baseHeaders, Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ password: String(body.password || '') })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return jsonResponse({ ok: false, error: data.msg || data.error_description || 'No se pudo actualizar la contraseña.' }, resp.status);
      }
      return jsonResponse({ ok: true, user: data });
    }

    if (action === 'push') {
      const rowId = String(body.rowId || '').trim();
      if (!rowId) return jsonResponse({ ok: false, error: 'Falta identificador de respaldo.' }, 400);
      const updatedAt = new Date().toISOString();
      const { resp, refreshed } = await fetchAtrilBackupWithRetry(
        creds,
        baseHeaders,
        body,
        `${creds.url}/rest/v1/atril_backups`,
        (bearer) => ({
          method: 'POST',
          headers: {
            ...baseHeaders,
            Authorization: `Bearer ${bearer}`,
            Prefer: 'resolution=merge-duplicates'
          },
          body: JSON.stringify({ id: rowId, updated_at: updatedAt, payload: body.payload || {} })
        })
      );
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        const detail = errData.message || errData.error || errData.msg || '';
        return jsonResponse({ ok: false, error: `Error al sincronizar (HTTP ${resp.status})${detail ? `: ${detail}` : ''}` }, 502);
      }
      return jsonResponse({
        ok: true,
        updatedAt,
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'pull') {
      const rowId = String(body.rowId || '').trim();
      if (!rowId) return jsonResponse({ ok: false, error: 'Falta identificador de respaldo.' }, 400);
      const { resp, refreshed } = await fetchAtrilBackupWithRetry(
        creds,
        baseHeaders,
        body,
        `${creds.url}/rest/v1/atril_backups?id=eq.${encodeURIComponent(rowId)}&select=payload,updated_at`,
        (bearer) => ({
          headers: { apikey: creds.key, Authorization: `Bearer ${bearer}` }
        })
      );
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        const detail = errData.message || errData.error || errData.msg || '';
        return jsonResponse({ ok: false, error: `Error al descargar (HTTP ${resp.status})${detail ? `: ${detail}` : ''}` }, 502);
      }
      const rows = await resp.json().catch(() => []);
      const row = Array.isArray(rows) ? rows[0] : null;
      return jsonResponse({
        ok: true,
        found: Boolean(row?.payload),
        updatedAt: row?.updated_at || null,
        payload: row?.payload || null,
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'refresh') {
      const nextSession = await refreshSupabaseSession(creds, baseHeaders, body.refreshToken);
      if (!nextSession) return jsonResponse({ ok: false, error: 'Sesión expirada. Inicia sesión de nuevo.' }, 401);
      return jsonResponse({
        ok: true,
        newAccessToken: nextSession.accessToken,
        newRefreshToken: nextSession.refreshToken
      });
    }

    if (action === 'profile-upsert') {
      const cleanUsername = String(body.username || '').trim().toLowerCase().replace(/^@+/, '').replace(/[^a-z0-9._-]/g, '');
      const { resp, refreshed, userId, missingAuth } = await fetchUserRest(
        creds, baseHeaders, body,
        `${creds.url}/rest/v1/atril_profiles`,
        (bearer) => ({
          method: 'POST',
          headers: { ...baseHeaders, Authorization: `Bearer ${bearer}`, Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify({
            user_id: String(body.userId || '').trim() || undefined,
            username: cleanUsername || null,
            display_name: String(body.displayName || '').trim(),
            email: String(body.email || '').trim().toLowerCase(),
            avatar_data_url: String(body.avatarDataUrl || ''),
            profile_code: String(body.profileCode || '').trim(),
            searchable: body.searchable !== false,
            show_presence: body.showPresence !== false,
            last_seen_at: new Date().toISOString(),
            devices: Array.isArray(body.devices) ? body.devices.slice(0, 8) : [],
            updated_at: new Date().toISOString()
          })
        })
      );
      if (missingAuth) return jsonResponse({ ok: false, error: 'Sesión requerida.' }, 401);
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        const msg = errData.code === '23505' ? 'Ese @usuario ya está en uso. Elige otro.' : (errData.message || `Error HTTP ${resp.status}`);
        return jsonResponse({ ok: false, error: msg }, errData.code === '23505' ? 409 : resp.status);
      }
      const rows = await resp.json().catch(() => []);
      return jsonResponse({
        ok: true,
        profile: rows[0] || { user_id: userId },
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'profile-search') {
      const q = String(body.query || '').trim().replace(/^@+/, '');
      const peerIds = Array.isArray(body.userIds) ? body.userIds.filter(Boolean).slice(0, 30) : [];
      let restUrl = `${creds.url}/rest/v1/atril_profiles?select=user_id,username,display_name,email,avatar_data_url,profile_code,searchable,show_presence,last_seen_at&limit=20`;
      if (peerIds.length) {
        restUrl = `${creds.url}/rest/v1/atril_profiles?user_id=in.(${peerIds.map((id) => `"${String(id).replace(/"/g, '')}"`).join(',')})&select=user_id,username,display_name,email,avatar_data_url,profile_code,searchable,show_presence,last_seen_at`;
      } else if (q) {
        const safeQ = q.replace(/[*,()]/g, '');
        restUrl = `${creds.url}/rest/v1/atril_profiles?or=(username.ilike.*${encodeURIComponent(safeQ)}*,display_name.ilike.*${encodeURIComponent(safeQ)}*,email.ilike.*${encodeURIComponent(safeQ)}*,profile_code.ilike.*${encodeURIComponent(safeQ)}*)&select=user_id,username,display_name,email,avatar_data_url,profile_code,searchable,show_presence,last_seen_at&limit=20`;
      } else {
        restUrl += '&order=last_seen_at.desc';
      }
      const { resp, refreshed, userId, missingAuth } = await fetchUserRest(
        creds, baseHeaders, body, restUrl,
        (bearer) => ({ headers: { apikey: creds.key, Authorization: `Bearer ${bearer}` } })
      );
      if (missingAuth) return jsonResponse({ ok: false, error: 'Sesión requerida.' }, 401);
      if (!resp.ok) return jsonResponse({ ok: false, error: `Error buscando músicos (HTTP ${resp.status})` }, resp.status);
      const rows = await resp.json().catch(() => []);
      const filtered = (Array.isArray(rows) ? rows : []).filter((r) => peerIds.length || r.user_id !== userId);
      return jsonResponse({
        ok: true,
        profiles: filtered,
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'chat-list') {
      const { resp, refreshed, userId, missingAuth } = await fetchUserRest(
        creds, baseHeaders, body,
        `${creds.url}/rest/v1/atril_chats?order=last_message_at.desc&limit=60`,
        (bearer) => ({ headers: { apikey: creds.key, Authorization: `Bearer ${bearer}` } })
      );
      if (missingAuth) return jsonResponse({ ok: false, error: 'Sesión requerida.' }, 401);
      if (!resp.ok) return jsonResponse({ ok: false, error: `Error cargando chats (HTTP ${resp.status})` }, resp.status);
      const chats = await resp.json().catch(() => []);
      const peerIds = [...new Set((Array.isArray(chats) ? chats : []).map((c) => (c.user_a === userId ? c.user_b : c.user_a)).filter(Boolean))];
      let profiles = [];
      if (peerIds.length) {
        const pResp = await fetch(
          `${creds.url}/rest/v1/atril_profiles?user_id=in.(${peerIds.map((id) => `"${String(id).replace(/"/g, '')}"`).join(',')})&select=user_id,username,display_name,email,avatar_data_url,profile_code,show_presence,last_seen_at`,
          { headers: { apikey: creds.key, Authorization: `Bearer ${refreshed?.accessToken || body.accessToken}` } }
        );
        if (pResp.ok) profiles = await pResp.json().catch(() => []);
      }
      return jsonResponse({
        ok: true,
        chats: Array.isArray(chats) ? chats : [],
        profiles: Array.isArray(profiles) ? profiles : [],
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'chat-open') {
      const peerId = String(body.peerId || '').trim();
      const tokenCheck = parseJwtSub(body.accessToken) || (body.refreshToken ? '' : '');
      const { resp: existingResp, refreshed, userId, missingAuth } = await fetchUserRest(
        creds, baseHeaders, body,
        `${creds.url}/rest/v1/atril_chats?id=eq.${encodeURIComponent([peerId, String(body.selfId || tokenCheck || '')].filter(Boolean).sort().join('__'))}`,
        (bearer) => ({ headers: { apikey: creds.key, Authorization: `Bearer ${bearer}` } })
      );
      if (missingAuth) return jsonResponse({ ok: false, error: 'Sesión requerida.' }, 401);
      const activeBearer = refreshed?.accessToken || String(body.accessToken || '').trim();
      const me = userId || String(body.selfId || '').trim();
      if (!peerId || !me || peerId === me) return jsonResponse({ ok: false, error: 'Destinatario inválido.' }, 400);
      const [userA, userB] = [me, peerId].sort();
      const chatId = `${userA}__${userB}`;
      const lookupResp = existingResp && existingResp.ok && userA && userB && chatId.includes(me)
        ? existingResp
        : await fetch(`${creds.url}/rest/v1/atril_chats?id=eq.${encodeURIComponent(chatId)}`, {
            headers: { apikey: creds.key, Authorization: `Bearer ${activeBearer}` }
          });
      const existing = lookupResp.ok ? await lookupResp.json().catch(() => []) : [];
      let chat = Array.isArray(existing) ? existing[0] : null;
      if (!chat) {
        const createResp = await fetch(`${creds.url}/rest/v1/atril_chats`, {
          method: 'POST',
          headers: { ...baseHeaders, Authorization: `Bearer ${activeBearer}`, Prefer: 'return=representation' },
          body: JSON.stringify({
            id: chatId,
            user_a: userA,
            user_b: userB,
            initiator_id: me,
            status: 'pending',
            last_message_text: '',
            last_message_at: new Date().toISOString()
          })
        });
        if (!createResp.ok) return jsonResponse({ ok: false, error: `No se pudo abrir chat (HTTP ${createResp.status})` }, createResp.status);
        const createdRows = await createResp.json().catch(() => []);
        chat = createdRows[0] || null;
      }
      return jsonResponse({
        ok: true,
        chat,
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'chat-update') {
      const chatId = String(body.chatId || '').trim();
      if (!chatId) return jsonResponse({ ok: false, error: 'Falta chatId.' }, 400);
      const patch = {};
      if (['accepted', 'pending', 'rejected'].includes(body.status)) patch.status = body.status;
      if (Array.isArray(body.pinnedMessageIds)) patch.pinned_message_ids = body.pinnedMessageIds.slice(0, 3);
      if (body.mutedBy && typeof body.mutedBy === 'object') patch.muted_by = body.mutedBy;
      if (body.unreadFor && typeof body.unreadFor === 'object') patch.unread_for = body.unreadFor;
      if (body.clearedAtFor && typeof body.clearedAtFor === 'object') patch.cleared_at_for = body.clearedAtFor;
      patch.updated_at = new Date().toISOString();

      const { resp, refreshed, missingAuth } = await fetchUserRest(
        creds, baseHeaders, body,
        `${creds.url}/rest/v1/atril_chats?id=eq.${encodeURIComponent(chatId)}`,
        (bearer) => ({
          method: 'PATCH',
          headers: { ...baseHeaders, Authorization: `Bearer ${bearer}`, Prefer: 'return=representation' },
          body: JSON.stringify(patch)
        })
      );
      if (missingAuth) return jsonResponse({ ok: false, error: 'Sesión requerida.' }, 401);
      if (!resp.ok) return jsonResponse({ ok: false, error: `Error actualizando chat (HTTP ${resp.status})` }, resp.status);
      const rows = await resp.json().catch(() => []);
      return jsonResponse({
        ok: true,
        chat: rows[0] || null,
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'chat-messages') {
      const chatId = String(body.chatId || '').trim();
      if (!chatId) return jsonResponse({ ok: false, error: 'Falta chatId.' }, 400);
      const sinceIso = String(body.sinceIso || '').trim();
      let url = `${creds.url}/rest/v1/atril_messages?chat_id=eq.${encodeURIComponent(chatId)}&order=created_at.asc&limit=150`;
      if (sinceIso) url += `&created_at=gt.${encodeURIComponent(sinceIso)}`;
      const { resp, refreshed, missingAuth } = await fetchUserRest(
        creds, baseHeaders, body, url,
        (bearer) => ({ headers: { apikey: creds.key, Authorization: `Bearer ${bearer}` } })
      );
      if (missingAuth) return jsonResponse({ ok: false, error: 'Sesión requerida.' }, 401);
      if (!resp.ok) return jsonResponse({ ok: false, error: `Error cargando mensajes (HTTP ${resp.status})` }, resp.status);
      const messages = await resp.json().catch(() => []);
      return jsonResponse({
        ok: true,
        messages: Array.isArray(messages) ? messages : [],
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'chat-send') {
      const chatId = String(body.chatId || '').trim();
      const recipientId = String(body.recipientId || '').trim();
      const msgId = String(body.id || `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
      const kind = ['text', 'song', 'lyric', 'medley', 'score', 'image'].includes(body.kind) ? body.kind : 'text';
      const nowIso = new Date().toISOString();
      if (!chatId || !recipientId) return jsonResponse({ ok: false, error: 'Falta chatId o recipientId.' }, 400);

      const { resp, refreshed, userId, missingAuth } = await fetchUserRest(
        creds, baseHeaders, body,
        `${creds.url}/rest/v1/atril_messages`,
        (bearer) => ({
          method: 'POST',
          headers: { ...baseHeaders, Authorization: `Bearer ${bearer}`, Prefer: 'return=representation' },
          body: JSON.stringify({
            id: msgId,
            chat_id: chatId,
            sender_id: parseJwtSub(bearer),
            recipient_id: recipientId,
            kind,
            text_body: String(body.textBody || ''),
            payload: body.payload || null,
            reply_to_id: body.replyToId || null,
            reply_preview: body.replyPreview || null,
            created_at: nowIso
          })
        })
      );
      if (missingAuth) return jsonResponse({ ok: false, error: 'Sesión requerida.' }, 401);
      if (!resp.ok) return jsonResponse({ ok: false, error: `No se pudo enviar (HTTP ${resp.status})` }, resp.status);
      const rows = await resp.json().catch(() => []);
      const sentMsg = rows[0] || null;
      const activeBearer = refreshed?.accessToken || String(body.accessToken || '').trim();

      // Update chat summary + unread count for recipient
      try {
        const cResp = await fetch(`${creds.url}/rest/v1/atril_chats?id=eq.${encodeURIComponent(chatId)}`, {
          headers: { apikey: creds.key, Authorization: `Bearer ${activeBearer}` }
        });
        const cRows = cResp.ok ? await cResp.json().catch(() => []) : [];
        const chatObj = cRows[0];
        if (chatObj) {
          const unreadFor = { ...(chatObj.unread_for || {}) };
          unreadFor[recipientId] = Number(unreadFor[recipientId] || 0) + 1;
          unreadFor[userId] = 0;
          const nextStatus = chatObj.status === 'pending' && chatObj.initiator_id !== userId ? 'accepted' : chatObj.status;
          const summaryText = kind === 'text'
            ? String(body.textBody || '').slice(0, 80)
            : (kind === 'image' ? '📷 Foto' : `🎹 ${body.payload?.title || body.textBody || 'Elemento compartido'}`.slice(0, 80));
          await fetch(`${creds.url}/rest/v1/atril_chats?id=eq.${encodeURIComponent(chatId)}`, {
            method: 'PATCH',
            headers: { ...baseHeaders, Authorization: `Bearer ${activeBearer}` },
            body: JSON.stringify({
              status: nextStatus,
              unread_for: unreadFor,
              last_message_text: summaryText,
              last_message_at: nowIso,
              updated_at: nowIso
            })
          });
        }
      } catch {}

      return jsonResponse({
        ok: true,
        message: sentMsg,
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'chat-react') {
      const messageId = String(body.messageId || '').trim();
      const likedBy = Array.isArray(body.likedBy) ? body.likedBy : [];
      if (!messageId) return jsonResponse({ ok: false, error: 'Falta messageId.' }, 400);
      const { resp, refreshed, missingAuth } = await fetchUserRest(
        creds, baseHeaders, body,
        `${creds.url}/rest/v1/atril_messages?id=eq.${encodeURIComponent(messageId)}`,
        (bearer) => ({
          method: 'PATCH',
          headers: { ...baseHeaders, Authorization: `Bearer ${bearer}`, Prefer: 'return=representation' },
          body: JSON.stringify({ liked_by: likedBy })
        })
      );
      if (missingAuth) return jsonResponse({ ok: false, error: 'Sesión requerida.' }, 401);
      if (!resp.ok) return jsonResponse({ ok: false, error: `Error al reaccionar (HTTP ${resp.status})` }, resp.status);
      const rows = await resp.json().catch(() => []);
      return jsonResponse({
        ok: true,
        message: rows[0] || null,
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'chat-seen') {
      const chatId = String(body.chatId || '').trim();
      if (!chatId) return jsonResponse({ ok: false, error: 'Falta chatId.' }, 400);
      const nowIso = new Date().toISOString();
      const { resp, refreshed, userId, missingAuth } = await fetchUserRest(
        creds, baseHeaders, body,
        `${creds.url}/rest/v1/atril_chats?id=eq.${encodeURIComponent(chatId)}`,
        (bearer) => ({ headers: { apikey: creds.key, Authorization: `Bearer ${bearer}` } })
      );
      if (missingAuth) return jsonResponse({ ok: false, error: 'Sesión requerida.' }, 401);
      const activeBearer = refreshed?.accessToken || String(body.accessToken || '').trim();
      if (userId) {
        await fetch(
          `${creds.url}/rest/v1/atril_messages?chat_id=eq.${encodeURIComponent(chatId)}&recipient_id=eq.${encodeURIComponent(userId)}&seen_at=is.null`,
          { method: 'PATCH', headers: { ...baseHeaders, Authorization: `Bearer ${activeBearer}` }, body: JSON.stringify({ seen_at: nowIso }) }
        ).catch(() => {});
        try {
          const cRows = resp && resp.ok ? await resp.json().catch(() => []) : [];
          if (cRows[0]) {
            const unreadFor = { ...(cRows[0].unread_for || {}), [userId]: 0 };
            await fetch(`${creds.url}/rest/v1/atril_chats?id=eq.${encodeURIComponent(chatId)}`, {
              method: 'PATCH',
              headers: { ...baseHeaders, Authorization: `Bearer ${activeBearer}` },
              body: JSON.stringify({ unread_for: unreadFor })
            });
          }
        } catch {}
      }
      return jsonResponse({
        ok: Boolean(resp),
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    if (action === 'chat-edit-delete') {
      const messageId = String(body.messageId || '').trim();
      const op = body.op === 'delete' ? 'delete' : 'edit';
      if (!messageId) return jsonResponse({ ok: false, error: 'Falta messageId.' }, 400);
      const patch = op === 'delete'
        ? { deleted_at: new Date().toISOString(), text_body: '', payload: null }
        : { text_body: String(body.textBody || ''), edited_at: new Date().toISOString() };
      const { resp, refreshed, missingAuth } = await fetchUserRest(
        creds, baseHeaders, body,
        `${creds.url}/rest/v1/atril_messages?id=eq.${encodeURIComponent(messageId)}`,
        (bearer) => ({
          method: 'PATCH',
          headers: { ...baseHeaders, Authorization: `Bearer ${bearer}`, Prefer: 'return=representation' },
          body: JSON.stringify(patch)
        })
      );
      if (missingAuth) return jsonResponse({ ok: false, error: 'Sesión requerida.' }, 401);
      if (!resp.ok) return jsonResponse({ ok: false, error: `Error al modificar mensaje (HTTP ${resp.status})` }, resp.status);
      const rows = await resp.json().catch(() => []);
      return jsonResponse({
        ok: true,
        message: rows[0] || null,
        ...(refreshed ? { newAccessToken: refreshed.accessToken, newRefreshToken: refreshed.refreshToken } : {})
      });
    }

    return jsonResponse({ ok: false, error: 'Acción no reconocida.' }, 400);
  } catch (err) {
    return jsonResponse({ ok: false, error: err?.message || 'Error de red con Supabase.' }, 502);
  }
}
