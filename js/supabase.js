import { APP_CONFIG } from './config.js';

const STORAGE_KEY = 'nt_series5_supabase_cfg';

export function getSupabaseConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && saved.restUrl && saved.key) {
      return saved;
    }
  } catch {
    // ignorar errores de localStorage
  }
  return {
    restUrl: APP_CONFIG.supabase.restUrl.replace(/\/+$/, ''),
    key: APP_CONFIG.supabase.publishableKey,
  };
}

export function saveSupabaseConfig(urlOrRest, key) {
  let clean = String(urlOrRest || '').trim().replace(/\/+$/, '');
  if (clean && !clean.endsWith('/rest/v1')) {
    clean = `${clean}/rest/v1`;
  }
  const cfg = { restUrl: clean, key: String(key || '').trim() };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  return cfg;
}

function buildHeaders(key, extra = {}) {
  const headers = {
    apikey: key,
    'Content-Type': 'application/json',
    ...extra,
  };
  // Importante: las claves nuevas "sb_publishable_..." NO son JWT y no deben
  // enviarse en "Authorization: Bearer ...". Solo usar Bearer para JWT legacy ("eyJ...").
  if (key.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

async function supabaseRequest(path, { method = 'GET', body = null, prefer = null } = {}) {
  const { restUrl, key } = getSupabaseConfig();
  if (!restUrl || !key) {
    throw new Error('Falta configurar URL o clave de Supabase.');
  }

  const extra = {};
  if (prefer) extra.Prefer = prefer;

  const res = await fetch(`${restUrl}${path}`, {
    method,
    headers: buildHeaders(key, extra),
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    let detail = '';
    try {
      const errJson = await res.json();
      detail = errJson.message || errJson.hint || errJson.error || JSON.stringify(errJson);
    } catch {
      detail = await res.text();
    }
    const err = new Error(`Supabase (${res.status}): ${detail || res.statusText}`);
    err.status = res.status;
    throw err;
  }

  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

export async function testSupabaseConnection() {
  try {
    // Consultamos la tabla real (no /rest/v1/ raíz, ya que publishable keys no acceden a OpenAPI root)
    await supabaseRequest('/workouts?select=id&limit=1');
    return { ok: true, message: 'Conectado correctamente con tabla workouts.' };
  } catch (err) {
    if (err.status === 404 || /relation .* does not exist|Could not find the table/i.test(err.message)) {
      return {
        ok: false,
        needsSchema: true,
        message: 'La conexión responde, pero falta ejecutar supabase/schema.sql en el SQL Editor.',
      };
    }
    return { ok: false, message: err.message };
  }
}

export async function listWorkouts(limit = 30) {
  return (await supabaseRequest(`/workouts?select=*&order=created_at.desc&limit=${limit}`)) || [];
}

export async function saveWorkout(workout) {
  const rows = await supabaseRequest('/workouts', {
    method: 'POST',
    body: workout,
    prefer: 'return=representation',
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

export async function deleteWorkout(id) {
  return supabaseRequest(`/workouts?id=eq.${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function listPresets() {
  return (await supabaseRequest('/presets?select=*&order=created_at.desc')) || [];
}

export async function savePreset(preset) {
  const rows = await supabaseRequest('/presets', {
    method: 'POST',
    body: preset,
    prefer: 'return=representation',
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

export async function deletePreset(id) {
  return supabaseRequest(`/presets?id=eq.${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function saveBleLog(payload) {
  const rows = await supabaseRequest('/ble_logs', {
    method: 'POST',
    body: payload,
    prefer: 'return=representation',
  });
  return Array.isArray(rows) ? rows[0] : rows;
}
