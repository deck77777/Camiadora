import { APP_CONFIG } from './config.js';
import { TreadmillBLE } from './ble.js';
import { estimateCaloriesPerSecond, kmhToMph, mphToKmh } from './protocol.js';
import {
  getSupabaseConfig,
  saveSupabaseConfig,
  testSupabaseConnection,
  listWorkouts,
  saveWorkout,
  deleteWorkout,
  listPresets,
  savePreset,
  deletePreset,
  saveBleLog,
} from './supabase.js';

const LOCAL_WORKOUTS_KEY = 'nt_series5_local_workouts';
const LOCAL_PREFS_KEY = 'nt_series5_prefs';

const DEFAULT_PRESETS = [
  {
    id: 'local-1',
    name: 'Caminata Ligera 15 min',
    description: 'Calentamiento suave y caminata a ritmo cómodo',
    steps: [
      { duration: 180, speed_kmh: 3.2, incline: 0 },
      { duration: 420, speed_kmh: 4.8, incline: 2 },
      { duration: 180, speed_kmh: 5.5, incline: 4 },
      { duration: 120, speed_kmh: 3.0, incline: 0 },
    ],
  },
  {
    id: 'local-2',
    name: 'Intervalos Quema Grasa',
    description: 'Alterna trote rápido y recuperación en pendiente',
    steps: [
      { duration: 120, speed_kmh: 4.0, incline: 1 },
      { duration: 90, speed_kmh: 7.5, incline: 1 },
      { duration: 90, speed_kmh: 4.5, incline: 3 },
      { duration: 90, speed_kmh: 8.0, incline: 2 },
      { duration: 90, speed_kmh: 4.5, incline: 3 },
      { duration: 120, speed_kmh: 3.0, incline: 0 },
    ],
  },
  {
    id: 'local-3',
    name: 'Subida Constante 12-3-30 (Corta)',
    description: 'Caminata inclinada intensa de 20 minutos',
    steps: [
      { duration: 120, speed_kmh: 3.5, incline: 4 },
      { duration: 360, speed_kmh: 4.8, incline: 8 },
      { duration: 480, speed_kmh: 4.8, incline: 10 },
      { duration: 240, speed_kmh: 3.5, incline: 2 },
    ],
  },
];

// Estado global de la app
const prefs = loadPrefs();
const state = {
  connected: false,
  demoMode: false,
  deviceName: null,
  runState: 'idle', // 'idle' | 'running' | 'paused'
  unit: prefs.unit || APP_CONFIG.defaults.unit,
  weightKg: prefs.weightKg || APP_CONFIG.defaults.userWeightKg,
  targetSpeedKmh: 0,
  actualSpeedKmh: 0,
  targetIncline: 0,
  actualIncline: 0,
  treadmillModeLabel: null,
  treadmillModeCode: null,
  elapsedSeconds: 0,
  distanceKm: 0,
  calories: 0,
  speedSum: 0,
  inclineSum: 0,
  maxSpeed: 0,
  maxIncline: 0,
  sampleCount: 0,
  samples: [],
  tickTimer: null,
  activeRoutine: null, // { preset, stepIndex, stepElapsed, totalDuration, totalElapsed }
  bleLogs: [],
  discoveredServices: [],
  supabaseReady: false,
  presets: [...DEFAULT_PRESETS],
};

const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_PREFS_KEY) || '{}');
  } catch {
    return {};
  }
}

function savePrefs() {
  localStorage.setItem(
    LOCAL_PREFS_KEY,
    JSON.stringify({ unit: state.unit, weightKg: state.weightKg })
  );
}

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function displaySpeed(kmh) {
  return state.unit === 'mph' ? kmhToMph(kmh) : kmh;
}

function formatPace(speedKmh) {
  if (speedKmh < 0.5) return '--:--';
  const spd = state.unit === 'mph' ? kmhToMph(speedKmh) : speedKmh;
  const minPerUnit = 60 / spd;
  const m = Math.floor(minPerUnit);
  const s = Math.round((minPerUnit - m) * 60);
  return `${m}:${String(s === 60 ? 59 : s).padStart(2, '0')}`;
}

// Instancia BLE
const ble = new TreadmillBLE({
  onLog: (entry) => {
    state.bleLogs.push(entry);
    if (state.bleLogs.length > 250) state.bleLogs.shift();
    appendLogLine(entry);
  },
  onStateChange: ({ connected, demoMode, deviceName }) => {
    state.connected = connected;
    state.demoMode = demoMode;
    state.deviceName = deviceName;
    renderConnectionState();
  },
  onServicesDiscovered: (services, binding) => {
    state.discoveredServices = services;
    $('txCharDisplay').textContent = binding.writeUuid || 'Sin asignar';
    $('rxCharDisplay').textContent = binding.notifyUuid || 'Sin asignar';
    if (binding.profile) $('selectProfile').value = binding.profile;
    renderServices(services);
  },
  onTelemetry: (data) => {
    if (data.parsed && data.kind === 'telemetry') {
      if (typeof data.speedKmh === 'number') state.actualSpeedKmh = data.speedKmh;
      if (typeof data.incline === 'number') state.actualIncline = data.incline;
      if (typeof data.distanceKm === 'number' && data.distanceKm > 0) {
        state.distanceKm = data.distanceKm;
      }
      if (typeof data.modeCode === 'number') {
        state.treadmillModeCode = data.modeCode;
        state.treadmillModeLabel = data.modeLabel;
      }
      renderMetrics();
    }
  },
  onWriteResult: ({ label, parsed }) => {
    if (parsed && parsed.rejected) {
      showToast(`${label}: RECHAZADO (02 08 — pide llave 0x90)`);
    } else if (parsed && parsed.kind === 'ack') {
      showToast(`${label}: OK (ACK 02)`);
    }
  },
});

function appendLogLine(entry) {
  const box = $('bleLogBox');
  const div = document.createElement('div');
  div.className = `log-line ${entry.direction}`;
  const time = entry.ts.slice(11, 19);
  const arrow = entry.direction === 'tx' ? '→' : entry.direction === 'rx' ? '←' : '•';
  div.textContent = `[${time}] ${arrow} ${entry.message}${entry.hex ? ` | ${entry.hex}` : ''}`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

function renderConnectionState() {
  const badge = $('btnConnectTop');
  const badgeText = $('statusBadgeText');
  const sub = $('statusSubtitle');
  const connectCard = $('connectCard');

  badge.classList.remove('connected', 'demo');
  if (state.demoMode) {
    badge.classList.add('demo');
    badgeText.textContent = 'Demo';
    sub.textContent = 'Simulador activo · Sin BLE';
    connectCard.hidden = true;
  } else if (state.connected) {
    badge.classList.add('connected');
    badgeText.textContent = 'Conectada';
    sub.textContent = `Conectada · ${state.deviceName || 'I_TL'}`;
    connectCard.hidden = true;
  } else {
    badgeText.textContent = 'Conectar';
    sub.textContent = 'Desconectada · I_TL';
    connectCard.hidden = false;
  }
}

function renderSpeedChips() {
  const container = $('speedChips');
  const valuesKmh = state.unit === 'mph' ? [1.6, 3.2, 4.8, 6.4, 8.0, 9.7] : [2, 4, 6, 8, 10, 12];
  container.innerHTML = '';
  valuesKmh.forEach((kmh) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    if (Math.abs(state.targetSpeedKmh - kmh) < 0.25) btn.classList.add('active');
    btn.textContent =
      state.unit === 'mph' ? `${Math.round(kmhToMph(kmh) * 2) / 2}` : `${kmh}`;
    btn.addEventListener('click', () => setTargetSpeed(kmh));
    container.appendChild(btn);
  });
}

function renderInclineChips() {
  document.querySelectorAll('#inclineChips .chip').forEach((chip) => {
    const val = Number(chip.dataset.incline);
    chip.classList.toggle('active', Math.abs(state.targetIncline - val) < 0.1);
  });
}

function renderMetrics() {
  const spdUnit = state.unit === 'mph' ? 'mph' : 'km/h';
  const distVal = state.unit === 'mph' ? state.distanceKm * 0.621371 : state.distanceKm;

  $('btnUnitToggle').textContent = spdUnit;
  $('displaySpeedUnit').textContent = spdUnit;
  $('metricDistanceUnit').textContent = state.unit === 'mph' ? 'mi' : 'km';
  $('metricPaceUnit').textContent = state.unit === 'mph' ? 'min/mi' : 'min/km';

  $('metricTime').textContent = formatDuration(state.elapsedSeconds);
  $('metricDistance').textContent = distVal.toFixed(2);
  $('metricCalories').textContent = Math.round(state.calories);
  $('metricPace').textContent = formatPace(state.actualSpeedKmh || state.targetSpeedKmh);

  $('displaySpeed').textContent = displaySpeed(state.targetSpeedKmh).toFixed(1);
  $('sliderSpeed').value = String(state.targetSpeedKmh.toFixed(1));
  $('speedTargetHint').textContent = `Actual: ${displaySpeed(state.actualSpeedKmh).toFixed(1)} ${spdUnit}`;

  $('displayIncline').textContent = state.targetIncline.toFixed(1);
  $('sliderIncline').value = String(state.targetIncline.toFixed(1));
  $('inclineTargetHint').textContent = `Actual: ${state.actualIncline.toFixed(1)}%`;

  const pill = $('runStatePill');
  pill.classList.remove('running', 'paused');
  if (state.treadmillModeLabel && !state.demoMode && state.connected) {
    pill.textContent = state.treadmillModeLabel.toUpperCase();
    if (state.treadmillModeCode === 2 || state.treadmillModeCode === 10) pill.classList.add('running');
    if (state.treadmillModeCode === 3 || state.treadmillModeCode === 8) pill.classList.add('paused');
  } else if (state.runState === 'running') {
    pill.textContent = 'EN MARCHA';
    pill.classList.add('running');
  } else if (state.runState === 'paused') {
    pill.textContent = 'PAUSADA';
    pill.classList.add('paused');
  } else {
    pill.textContent = 'LISTA';
  }

  if (state.runState === 'running') {
    $('btnStartPauseLabel').textContent = 'Pausar';
    $('btnStartPause').classList.add('paused-action');
  } else if (state.runState === 'paused') {
    $('btnStartPauseLabel').textContent = 'Reanudar';
    $('btnStartPause').classList.remove('paused-action');
  } else {
    $('btnStartPauseLabel').textContent = 'Iniciar';
    $('btnStartPause').classList.remove('paused-action');
  }

  renderSpeedChips();
  renderInclineChips();
  renderActiveRoutineBanner();
  renderLiveChart();
}

function renderLiveChart() {
  const speedLine = $('liveSpeedLine');
  const inclineLine = $('liveInclineLine');
  const samples = state.samples;
  if (samples.length < 2) {
    speedLine.setAttribute('points', '');
    inclineLine.setAttribute('points', '');
    return;
  }
  const w = 320;
  const h = 96;
  const pad = 6;
  const maxS = Math.max(8, ...samples.map((p) => p.s));
  const maxI = Math.max(12, ...samples.map((p) => p.i));

  const sPts = samples
    .map((p, idx) => {
      const x = (idx / (samples.length - 1)) * w;
      const y = h - pad - (p.s / maxS) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const iPts = samples
    .map((p, idx) => {
      const x = (idx / (samples.length - 1)) * w;
      const y = h - pad - (p.i / maxI) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  speedLine.setAttribute('points', sPts);
  inclineLine.setAttribute('points', iPts);
}

function renderActiveRoutineBanner() {
  const banner = $('activeRoutineBanner');
  if (!state.activeRoutine) {
    banner.hidden = true;
    return;
  }
  const { preset, stepIndex, stepElapsed, totalDuration, totalElapsed } = state.activeRoutine;
  const step = preset.steps[stepIndex];
  const stepLeft = Math.max(0, step.duration - stepElapsed);
  const pct = totalDuration > 0 ? Math.min(100, (totalElapsed / totalDuration) * 100) : 0;

  banner.hidden = false;
  $('activeRoutineName').textContent = preset.name;
  $('activeRoutineProgress').style.width = `${pct}%`;
  $('activeRoutineStepLabel').textContent = `Bloque ${stepIndex + 1}/${preset.steps.length} · ${displaySpeed(step.speed_kmh).toFixed(1)} ${state.unit === 'mph' ? 'mph' : 'km/h'} · ${step.incline}%`;
  $('activeRoutineTimeLeft').textContent = formatDuration(stepLeft);
}

// Control de velocidad e inclinación
async function setTargetSpeed(kmh) {
  const clamped = Math.max(0, Math.min(APP_CONFIG.treadmill.limits.maxSpeedKmh, Number(kmh.toFixed(1))));
  state.targetSpeedKmh = clamped;
  if (state.demoMode || !ble.notifyChar) {
    state.actualSpeedKmh = clamped;
  }
  renderMetrics();
  if (state.connected) {
    try {
      await ble.sendSpeed(clamped);
    } catch (err) {
      showToast(err.message);
    }
  }
}

async function setTargetIncline(pct) {
  const clamped = Math.max(
    APP_CONFIG.treadmill.limits.minIncline,
    Math.min(APP_CONFIG.treadmill.limits.maxIncline, Math.round(pct * 2) / 2)
  );
  state.targetIncline = clamped;
  if (state.demoMode || !ble.notifyChar) {
    state.actualIncline = clamped;
  }
  renderMetrics();
  if (state.connected) {
    try {
      await ble.sendIncline(clamped);
    } catch (err) {
      showToast(err.message);
    }
  }
}

function startTicker() {
  stopTicker();
  state.tickTimer = setInterval(() => {
    if (state.runState !== 'running') return;
    state.elapsedSeconds += 1;

    // En modo Demo o si la caminadora aún no responde telemetría, suavizamos hacia el objetivo
    if (state.demoMode) {
      state.actualSpeedKmh += (state.targetSpeedKmh - state.actualSpeedKmh) * 0.45;
      if (Math.abs(state.actualSpeedKmh - state.targetSpeedKmh) < 0.08) {
        state.actualSpeedKmh = state.targetSpeedKmh;
      }
      state.actualIncline += (state.targetIncline - state.actualIncline) * 0.4;
      if (Math.abs(state.actualIncline - state.targetIncline) < 0.1) {
        state.actualIncline = state.targetIncline;
      }
    }

    const effSpeed = state.actualSpeedKmh > 0 ? state.actualSpeedKmh : state.targetSpeedKmh;
    const effIncline = state.actualIncline || state.targetIncline;
    state.distanceKm += effSpeed / 3600;
    state.calories += estimateCaloriesPerSecond(effSpeed, effIncline, state.weightKg);

    state.speedSum += effSpeed;
    state.inclineSum += effIncline;
    state.maxSpeed = Math.max(state.maxSpeed, effSpeed);
    state.maxIncline = Math.max(state.maxIncline, effIncline);
    state.sampleCount += 1;

    if (state.elapsedSeconds % 2 === 0 || state.samples.length === 0) {
      state.samples.push({
        t: state.elapsedSeconds,
        s: Number(effSpeed.toFixed(1)),
        i: Number(effIncline.toFixed(1)),
      });
      if (state.samples.length > 180) state.samples.shift();
    }

    // Avanzar rutina activa
    if (state.activeRoutine) {
      state.activeRoutine.stepElapsed += 1;
      state.activeRoutine.totalElapsed += 1;
      const cur = state.activeRoutine.preset.steps[state.activeRoutine.stepIndex];
      if (state.activeRoutine.stepElapsed >= cur.duration) {
        if (state.activeRoutine.stepIndex + 1 < state.activeRoutine.preset.steps.length) {
          state.activeRoutine.stepIndex += 1;
          state.activeRoutine.stepElapsed = 0;
          const next = state.activeRoutine.preset.steps[state.activeRoutine.stepIndex];
          setTargetSpeed(next.speed_kmh);
          setTargetIncline(next.incline);
          showToast(`Bloque ${state.activeRoutine.stepIndex + 1}: ${displaySpeed(next.speed_kmh).toFixed(1)} ${state.unit === 'mph' ? 'mph' : 'km/h'} · ${next.incline}%`);
        } else {
          showToast('¡Rutina completada!');
          state.activeRoutine = null;
          stopAndSaveSession();
          return;
        }
      }
    }

    renderMetrics();
  }, 1000);
}

function stopTicker() {
  if (state.tickTimer) {
    clearInterval(state.tickTimer);
    state.tickTimer = null;
  }
}

async function toggleStartPause() {
  if (!state.connected) {
    showToast('Primero conecta Bluetooth o activa el Modo Demo.');
    return;
  }

  if (state.runState === 'idle' || state.runState === 'paused') {
    if (state.targetSpeedKmh === 0) {
      state.targetSpeedKmh = state.unit === 'mph' ? mphToKmh(2.0) : 3.2;
    }
    state.runState = 'running';
    startTicker();
    try {
      await ble.sendStart();
      await ble.sendSpeed(state.targetSpeedKmh);
    } catch (err) {
      showToast(err.message);
    }
    renderMetrics();
  } else {
    state.runState = 'paused';
    stopTicker();
    try {
      await ble.sendPause();
    } catch (err) {
      showToast(err.message);
    }
    renderMetrics();
  }
}

async function emergencyStop() {
  stopTicker();
  state.activeRoutine = null;
  state.targetSpeedKmh = 0;
  state.actualSpeedKmh = 0;
  state.targetIncline = 0;
  state.actualIncline = 0;
  state.runState = 'idle';
  if (state.connected) {
    try {
      await ble.sendSpeed(0);
      await ble.sendIncline(0);
      await ble.sendStop();
    } catch {
      // ignorar si desconectada
    }
  }
  renderMetrics();
  showToast('Paro de emergencia enviado (0 km/h · 0%)');
}

function saveLocalWorkout(workout) {
  try {
    const arr = JSON.parse(localStorage.getItem(LOCAL_WORKOUTS_KEY) || '[]');
    arr.unshift({ ...workout, id: `local-${Date.now()}`, created_at: new Date().toISOString(), localOnly: true });
    localStorage.setItem(LOCAL_WORKOUTS_KEY, JSON.stringify(arr.slice(0, 50)));
  } catch {
    // ignorar
  }
}

async function stopAndSaveSession() {
  stopTicker();
  const duration = state.elapsedSeconds;
  const payload = {
    mode: state.demoMode ? 'demo' : 'real',
    device_name: state.deviceName || 'I_TL',
    duration_seconds: duration,
    distance_km: Number(state.distanceKm.toFixed(3)),
    calories: Number(state.calories.toFixed(1)),
    avg_speed_kmh: state.sampleCount ? Number((state.speedSum / state.sampleCount).toFixed(2)) : 0,
    max_speed_kmh: Number(state.maxSpeed.toFixed(2)),
    avg_incline: state.sampleCount ? Number((state.inclineSum / state.sampleCount).toFixed(1)) : 0,
    max_incline: Number(state.maxIncline.toFixed(1)),
    unit: state.unit,
    notes: state.activeRoutine ? state.activeRoutine.preset.name : '',
    samples: state.samples,
  };

  if (state.connected) {
    try {
      await ble.sendStop();
      await ble.sendSpeed(0);
    } catch {
      // ignorar error de red BLE al cerrar
    }
  }

  state.activeRoutine = null;
  state.runState = 'idle';
  state.targetSpeedKmh = 0;
  state.actualSpeedKmh = 0;
  state.targetIncline = 0;
  state.actualIncline = 0;
  state.elapsedSeconds = 0;
  state.distanceKm = 0;
  state.calories = 0;
  state.speedSum = 0;
  state.inclineSum = 0;
  state.maxSpeed = 0;
  state.maxIncline = 0;
  state.sampleCount = 0;
  state.samples = [];
  renderMetrics();

  if (duration >= 5) {
    try {
      await saveWorkout(payload);
      showToast('Sesión guardada en Supabase');
    } catch (err) {
      saveLocalWorkout(payload);
      showToast('Guardada localmente (falta tabla en Supabase)');
      console.warn(err);
    }
    loadHistory();
  } else {
    showToast('Sesión detenida');
  }
}

// Conexión Bluetooth
async function connectBluetooth(acceptAll = false) {
  try {
    await ble.connect({ acceptAll });
    showToast(`Conectada a ${state.deviceName || 'I_TL'}`);
    switchTab('control');
  } catch (err) {
    if (err.name === 'NotFoundError') return; // usuario canceló
    showToast(err.message || 'No se pudo conectar');
    ble.log('err', err.message || String(err));
  }
}

// Render Servicios descubiertos
function renderServices(services) {
  const container = $('servicesContainer');
  if (!services.length) {
    container.innerHTML = '<p class="muted">No se descubrieron servicios todavía.</p>';
    return;
  }
  container.innerHTML = '';
  services.forEach((svc) => {
    const box = document.createElement('div');
    box.className = 'svc-box';
    const title = document.createElement('div');
    title.className = 'svc-uuid mono';
    title.textContent = svc.uuid;
    box.appendChild(title);

    if (!svc.characteristics.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'Sin características accesibles';
      box.appendChild(p);
    } else {
      svc.characteristics.forEach((ch) => {
        const row = document.createElement('div');
        row.className = 'char-row';

        const uuid = document.createElement('div');
        uuid.className = 'char-uuid mono';
        uuid.textContent = ch.uuid;

        const meta = document.createElement('div');
        meta.className = 'char-meta';

        const props = document.createElement('span');
        props.className = 'char-props';
        props.textContent = ch.properties.join(', ') || 'sin props';

        const btns = document.createElement('div');
        btns.className = 'inline-actions';
        if (ch.properties.includes('write') || ch.properties.includes('writeWithoutResponse')) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'link-btn';
          b.textContent = 'Usar TX';
          b.addEventListener('click', () => ble.selectCharacteristic('write', svc.uuid, ch.uuid));
          btns.appendChild(b);
        }
        if (ch.properties.includes('notify') || ch.properties.includes('indicate')) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'link-btn';
          b.textContent = 'Usar RX';
          b.addEventListener('click', () => ble.selectCharacteristic('notify', svc.uuid, ch.uuid));
          btns.appendChild(b);
        }

        meta.appendChild(props);
        meta.appendChild(btns);
        row.appendChild(uuid);
        row.appendChild(meta);
        box.appendChild(row);
      });
    }
    container.appendChild(box);
  });
}

// Rutinas / Presets
async function loadPresets() {
  try {
    const rows = await listPresets();
    if (rows && rows.length) {
      state.presets = rows;
    }
  } catch {
    state.presets = [...DEFAULT_PRESETS];
  }
  renderPresets();
}

function renderPresets() {
  const list = $('presetsList');
  list.innerHTML = '';
  state.presets.forEach((preset) => {
    const totalSec = (preset.steps || []).reduce((acc, s) => acc + Number(s.duration || 0), 0);
    const maxSpd = Math.max(0, ...(preset.steps || []).map((s) => Number(s.speed_kmh || 0)));
    const maxInc = Math.max(0, ...(preset.steps || []).map((s) => Number(s.incline || 0)));

    const card = document.createElement('div');
    card.className = 'item-card';
    card.innerHTML = `
      <div class="item-card-top">
        <div>
          <h4>${escapeHtml(preset.name)}</h4>
          <p class="item-meta">${escapeHtml(preset.description || '')}</p>
        </div>
        <span class="badge">${formatDuration(totalSec)}</span>
      </div>
      <div class="item-badges">
        <span class="badge cyan">Máx ${displaySpeed(maxSpd).toFixed(1)} ${state.unit === 'mph' ? 'mph' : 'km/h'}</span>
        <span class="badge emerald">Inc máx ${maxInc}%</span>
        <span class="badge">${(preset.steps || []).length} bloques</span>
      </div>
    `;
    const actions = document.createElement('div');
    actions.className = 'item-actions';

    if (!String(preset.id).startsWith('local-')) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-ghost btn-small';
      delBtn.textContent = 'Borrar';
      delBtn.addEventListener('click', async () => {
        try {
          await deletePreset(preset.id);
          loadPresets();
          showToast('Rutina eliminada');
        } catch (err) {
          showToast(err.message);
        }
      });
      actions.appendChild(delBtn);
    }

    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'btn btn-primary btn-small';
    startBtn.textContent = 'Iniciar rutina';
    startBtn.addEventListener('click', () => startRoutine(preset));
    actions.appendChild(startBtn);

    card.appendChild(actions);
    list.appendChild(card);
  });
}

async function startRoutine(preset) {
  if (!state.connected) {
    showToast('Conecta Bluetooth o activa Modo Demo primero.');
    switchTab('control');
    return;
  }
  const steps = preset.steps || [];
  if (!steps.length) return;
  const totalDuration = steps.reduce((acc, s) => acc + Number(s.duration || 0), 0);

  state.activeRoutine = {
    preset,
    stepIndex: 0,
    stepElapsed: 0,
    totalDuration,
    totalElapsed: 0,
  };
  state.elapsedSeconds = 0;
  state.distanceKm = 0;
  state.calories = 0;
  state.speedSum = 0;
  state.inclineSum = 0;
  state.maxSpeed = 0;
  state.maxIncline = 0;
  state.sampleCount = 0;
  state.samples = [];

  switchTab('control');
  await setTargetIncline(steps[0].incline);
  await setTargetSpeed(steps[0].speed_kmh);
  state.runState = 'running';
  startTicker();
  try {
    await ble.sendStart();
  } catch (err) {
    showToast(err.message);
  }
  renderMetrics();
  showToast(`Iniciando: ${preset.name}`);
}

function addPresetStepRow(duration = 120, speed = 4.5, incline = 2) {
  const row = document.createElement('div');
  row.className = 'step-row';
  row.innerHTML = `
    <input type="number" class="st-dur" min="15" step="15" value="${duration}" title="Segundos" placeholder="seg" />
    <input type="number" class="st-spd" min="0.8" max="16" step="0.1" value="${speed}" title="km/h" placeholder="km/h" />
    <input type="number" class="st-inc" min="0" max="12" step="0.5" value="${incline}" title="Inclinación %" placeholder="%" />
    <button type="button" class="step-del" title="Quitar">×</button>
  `;
  row.querySelector('.step-del').addEventListener('click', () => row.remove());
  $('presetStepsBuilder').appendChild(row);
}

// Historial
async function loadHistory() {
  const note = $('historySyncNote');
  let workouts = [];
  try {
    workouts = await listWorkouts(40);
    note.textContent = `Sincronizado con Supabase (${workouts.length} sesiones).`;
    state.supabaseReady = true;
  } catch (err) {
    const local = JSON.parse(localStorage.getItem(LOCAL_WORKOUTS_KEY) || '[]');
    workouts = local;
    note.textContent = `Mostrando respaldo local (${local.length}). Ejecuta supabase/schema.sql en Supabase.`;
    console.warn(err);
  }

  const totalDistKm = workouts.reduce((a, w) => a + Number(w.distance_km || 0), 0);
  const totalSec = workouts.reduce((a, w) => a + Number(w.duration_seconds || 0), 0);
  $('statSessions').textContent = workouts.length;
  $('statDistance').textContent = (state.unit === 'mph' ? totalDistKm * 0.621371 : totalDistKm).toFixed(1);
  $('statDistanceUnit').textContent = state.unit === 'mph' ? 'mi' : 'km';
  $('statTime').textContent = `${Math.round(totalSec / 60)}m`;

  const list = $('historyList');
  list.innerHTML = '';
  if (!workouts.length) {
    list.innerHTML = '<div class="panel-card"><p class="muted">Aún no hay sesiones guardadas. Haz una prueba en Modo Demo o conecta tu caminadora.</p></div>';
    return;
  }

  workouts.forEach((w) => {
    const dateStr = new Date(w.created_at).toLocaleString('es-MX', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
    const dist = state.unit === 'mph' ? Number(w.distance_km || 0) * 0.621371 : Number(w.distance_km || 0);
    const spdAvg = displaySpeed(Number(w.avg_speed_kmh || 0)).toFixed(1);
    const card = document.createElement('div');
    card.className = 'item-card';
    card.innerHTML = `
      <div class="item-card-top">
        <div>
          <h4>${formatDuration(w.duration_seconds)} · ${dist.toFixed(2)} ${state.unit === 'mph' ? 'mi' : 'km'}</h4>
          <p class="item-meta">${dateStr}${w.notes ? ` · ${escapeHtml(w.notes)}` : ''}</p>
        </div>
        <span class="badge ${w.mode === 'demo' ? 'amber' : 'emerald'}">${w.mode === 'demo' ? 'DEMO' : 'REAL'}</span>
      </div>
      <div class="item-badges">
        <span class="badge cyan">Prom ${spdAvg} ${state.unit === 'mph' ? 'mph' : 'km/h'}</span>
        <span class="badge emerald">Inc ${Number(w.avg_incline || 0).toFixed(1)}%</span>
        <span class="badge">${Math.round(w.calories || 0)} kcal</span>
      </div>
    `;
    const actions = document.createElement('div');
    actions.className = 'item-actions';
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost btn-small';
    delBtn.textContent = 'Eliminar';
    delBtn.addEventListener('click', async () => {
      if (w.localOnly) {
        const local = JSON.parse(localStorage.getItem(LOCAL_WORKOUTS_KEY) || '[]').filter((x) => x.id !== w.id);
        localStorage.setItem(LOCAL_WORKOUTS_KEY, JSON.stringify(local));
        loadHistory();
        return;
      }
      try {
        await deleteWorkout(w.id);
        loadHistory();
        showToast('Sesión eliminada');
      } catch (err) {
        showToast(err.message);
      }
    });
    actions.appendChild(delBtn);
    card.appendChild(actions);
    list.appendChild(card);
  });
}

async function checkSupabase() {
  const pill = $('supabaseStatusPill');
  const msg = $('supabaseTestMsg');
  const res = await testSupabaseConnection();
  pill.classList.remove('ok', 'err');
  if (res.ok) {
    pill.textContent = 'Conectado';
    pill.classList.add('ok');
    state.supabaseReady = true;
  } else {
    pill.textContent = res.needsSchema ? 'Falta SQL' : 'Error';
    pill.classList.add('err');
    state.supabaseReady = false;
  }
  msg.textContent = res.message;
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
  $(`tab-${tabName}`).classList.add('active');
  document.querySelector(`.nav-btn[data-tab="${tabName}"]`).classList.add('active');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Eventos UI
function bindEvents() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btnConnectTop').addEventListener('click', () => {
    if (state.connected) {
      switchTab('settings');
    } else {
      connectBluetooth(false);
    }
  });
  $('btnConnectBle').addEventListener('click', () => connectBluetooth(false));
  $('btnScanAll').addEventListener('click', () => connectBluetooth(true));
  $('btnStartDemo').addEventListener('click', () => {
    ble.enableDemoMode();
    showToast('Modo Demo listo: prueba controles y Supabase');
  });
  $('btnDisconnectTop').addEventListener('click', () => {
    emergencyStop();
    ble.disconnect();
    showToast('Desconectada');
  });

  $('btnUnitToggle').addEventListener('click', () => {
    state.unit = state.unit === 'kmh' ? 'mph' : 'kmh';
    savePrefs();
    renderMetrics();
    renderPresets();
    loadHistory();
  });

  const speedStep = () => (state.unit === 'mph' ? mphToKmh(0.1) : 0.2);
  $('btnSpeedUp').addEventListener('click', () => setTargetSpeed(state.targetSpeedKmh + speedStep()));
  $('btnSpeedDown').addEventListener('click', () => setTargetSpeed(state.targetSpeedKmh - speedStep()));
  $('sliderSpeed').addEventListener('input', (e) => {
    state.targetSpeedKmh = Number(e.target.value);
    renderMetrics();
  });
  $('sliderSpeed').addEventListener('change', (e) => setTargetSpeed(Number(e.target.value)));

  $('btnInclineUp').addEventListener('click', () => setTargetIncline(state.targetIncline + 0.5));
  $('btnInclineDown').addEventListener('click', () => setTargetIncline(state.targetIncline - 0.5));
  $('sliderIncline').addEventListener('input', (e) => {
    state.targetIncline = Number(e.target.value);
    renderMetrics();
  });
  $('sliderIncline').addEventListener('change', (e) => setTargetIncline(Number(e.target.value)));

  document.querySelectorAll('#inclineChips .chip').forEach((chip) => {
    chip.addEventListener('click', () => setTargetIncline(Number(chip.dataset.incline)));
  });

  $('btnStartPause').addEventListener('click', toggleStartPause);
  $('btnStopSave').addEventListener('click', stopAndSaveSession);
  $('btnEmergencyStop').addEventListener('click', emergencyStop);
  $('btnCancelRoutine').addEventListener('click', () => {
    state.activeRoutine = null;
    renderMetrics();
  });

  // Presets builder
  $('btnToggleNewPreset').addEventListener('click', () => {
    const form = $('newPresetForm');
    form.hidden = !form.hidden;
    if (!form.hidden && !$('presetStepsBuilder').children.length) {
      addPresetStepRow(120, 4.0, 1);
      addPresetStepRow(180, 6.0, 3);
    }
  });
  $('btnAddStep').addEventListener('click', () => addPresetStepRow(120, 5.0, 2));
  $('newPresetForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('presetNameInput').value.trim();
    const description = $('presetDescInput').value.trim();
    const steps = Array.from(document.querySelectorAll('#presetStepsBuilder .step-row')).map((row) => ({
      duration: Math.max(15, Number(row.querySelector('.st-dur').value || 60)),
      speed_kmh: Math.max(0.8, Number(row.querySelector('.st-spd').value || 4)),
      incline: Math.max(0, Number(row.querySelector('.st-inc').value || 0)),
    }));
    if (!name || !steps.length) return;
    try {
      await savePreset({ name, description, steps });
      $('newPresetForm').reset();
      $('newPresetForm').hidden = true;
      $('presetStepsBuilder').innerHTML = '';
      showToast('Rutina guardada en Supabase');
      loadPresets();
    } catch (err) {
      showToast(err.message);
    }
  });

  $('btnRefreshHistory').addEventListener('click', loadHistory);

  // BLE Inspector
  $('selectProfile').addEventListener('change', (e) => ble.setProfile(e.target.value));
  $('chkPolling').addEventListener('change', (e) => ble.setPolling(e.target.checked));
  $('chkLogPoll').addEventListener('change', (e) => {
    ble.logRawPoll = e.target.checked;
  });
  $('btnTestStart').addEventListener('click', () => ble.sendStart().catch((err) => showToast(err.message)));
  $('btnTestSpeed2').addEventListener('click', () => ble.sendSpeed(2.0).catch((err) => showToast(err.message)));
  $('btnTestInc1').addEventListener('click', () => ble.sendIncline(1.0).catch((err) => showToast(err.message)));
  $('btnTestStop').addEventListener('click', () => ble.sendStop().catch((err) => showToast(err.message)));
  $('btnSendInit').addEventListener('click', async () => {
    try {
      await ble.sendInitSequence();
      showToast('Secuencia Init enviada');
    } catch (err) {
      showToast(err.message);
    }
  });

  $('hexForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = $('hexInput').value.trim();
    if (!val) return;
    try {
      await ble.sendHex(val);
    } catch (err) {
      showToast(err.message);
    }
  });

  document.querySelectorAll('[data-hex]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('hexInput').value = btn.dataset.hex;
      ble.sendHex(btn.dataset.hex).catch((err) => showToast(err.message));
    });
  });

  $('btnCopyLog').addEventListener('click', async () => {
    const text = state.bleLogs
      .map((l) => `[${l.ts.slice(11, 19)}] ${l.direction.toUpperCase()} ${l.message}${l.hex ? ` | ${l.hex}` : ''}`)
      .join('\n');
    const header = `DEVICE: ${state.deviceName || 'I_TL'}\nSERVICES: ${JSON.stringify(state.discoveredServices, null, 2)}\n---\n`;
    try {
      await navigator.clipboard.writeText(header + text);
      showToast('Reporte BLE copiado al portapapeles');
    } catch {
      showToast('No se pudo copiar automáticamente');
    }
  });

  $('btnClearLog').addEventListener('click', () => {
    state.bleLogs = [];
    $('bleLogBox').innerHTML = '';
  });

  $('btnUploadBleLog').addEventListener('click', async () => {
    try {
      await saveBleLog({
        device_name: state.deviceName || 'I_TL',
        services: state.discoveredServices,
        entries: state.bleLogs.slice(-150),
      });
      showToast('Diagnóstico BLE subido a Supabase');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Preferences
  $('inputWeight').value = state.weightKg;
  $('inputWeight').addEventListener('change', (e) => {
    state.weightKg = Math.max(30, Math.min(220, Number(e.target.value) || 75));
    savePrefs();
  });

  // Supabase settings
  const sbCfg = getSupabaseConfig();
  $('inputSbUrl').value = sbCfg.restUrl;
  $('inputSbKey').value = sbCfg.key;

  $('supabaseForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    saveSupabaseConfig($('inputSbUrl').value, $('inputSbKey').value);
    await checkSupabase();
    loadPresets();
    loadHistory();
  });
  $('btnTestSb').addEventListener('click', checkSupabase);
}

// Init
function init() {
  if (!TreadmillBLE.isSupported()) {
    const warn = $('bleSupportWarning');
    warn.hidden = false;
    warn.textContent =
      'Este navegador no soporta Web Bluetooth. En Android usa Chrome o Edge (por HTTPS). En iPhone usa Bluefy. Mientras tanto puedes probar el Modo Demo.';
  }

  bindEvents();
  renderConnectionState();
  renderMetrics();
  renderPresets();
  checkSupabase().then(() => {
    loadPresets();
    loadHistory();
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
