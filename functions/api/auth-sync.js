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
  const envKey = String(env?.SUPABASE_ANON_KEY || env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const url = hdrUrl || envUrl;
  const key = hdrKey || envKey;
  return { url, key, configured: Boolean(url && key), source: hdrUrl ? 'custom' : (envUrl ? 'cloudflare' : 'none') };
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
      googleUrl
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

    return jsonResponse({ ok: false, error: 'Acción no reconocida.' }, 400);
  } catch (err) {
    return jsonResponse({ ok: false, error: err?.message || 'Error de red con Supabase.' }, 502);
  }
}
