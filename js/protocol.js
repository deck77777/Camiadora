// Protocolo BLE verificado para NordicTrack Series 5 (I_TL / Icon Health & Fitness)
// Servicio principal:
//   00001533-1412-efde-1523-785feabcd123
// Características verificadas:
//   TX (App -> Caminadora): 00001534-1412-efde-1523-785feabcd123
//   RX (Caminadora -> App): 00001535-1412-efde-1523-785feabcd123
//
// Transporte verificado (multi-paquete 20 bytes):
//   Paquete 0: [0xFE, 0x02, msgLen, numChunks + 1]
//   Paquete i: [i (o 0xFF en el último), chunkLen, ...hasta 18 bytes]

export const IFIT_MODES = {
  1: 'En espera',
  2: 'En marcha',
  3: 'Pausa',
  4: 'Resumen',
  8: 'Falta el clip',
  10: 'Calentamiento',
};

export function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

export function hexToBytes(hexString) {
  const clean = String(hexString || '').replace(/[^0-9a-fA-F]/g, '');
  if (!clean.length) return new Uint8Array(0);
  if (clean.length % 2 !== 0) {
    throw new Error('La cadena hexadecimal debe tener una cantidad par de caracteres.');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function uint16LE(value) {
  const v = Math.max(0, Math.min(0xffff, Math.round(value)));
  return [v & 0xff, (v >> 8) & 0xff];
}

function int16LE(value) {
  const v = Math.max(-32768, Math.min(32767, Math.round(value)));
  const u = v < 0 ? 0x10000 + v : v;
  return [u & 0xff, (u >> 8) & 0xff];
}

/**
 * Fragmenta un mensaje interno I_TL en paquetes BLE de máximo 20 bytes
 * usando la cabecera verificada [0xFE, 0x02, largo, n+1] y cierre 0xFF.
 */
export function chunkIfitMessage(message) {
  const n = Math.ceil(message.length / 18);
  const out = [Uint8Array.from([0xfe, 0x02, message.length, n + 1])];
  for (let i = 0; i < n; i += 1) {
    const packet = new Uint8Array(20);
    const part = message.subarray(i * 18, (i + 1) * 18);
    packet[0] = i === n - 1 ? 0xff : i;
    packet[1] = part.length;
    packet.set(part, 2);
    out.push(packet);
  }
  return out;
}

/**
 * Ensamblador de notificaciones multi-paquete recibidas desde 00001535.
 */
export class IfitPacketReassembler {
  constructor() {
    this.buffer = null;
  }

  reset() {
    this.buffer = null;
  }

  push(packet) {
    if (!packet || packet.length === 0) return null;
    if (packet[0] === 0xfe) {
      this.buffer = [];
      return null;
    }
    if (!this.buffer) return null;

    const len = packet[1] || 0;
    const end = Math.min(packet.length, 2 + len);
    for (let i = 2; i < end; i += 1) {
      this.buffer.push(packet[i]);
    }
    if (packet[0] === 0xff) {
      const complete = Uint8Array.from(this.buffer);
      this.buffer = null;
      return complete;
    }
    return null;
  }
}

/**
 * Construye un mensaje interno ReadWrite (cmd = 0x02) con el checksum exacto
 * verificado en la NordicTrack Series 5 del usuario.
 *   datos = [writeMaskLen, ...writeMask, ...writeValues, readMaskLen, ...readMask]
 */
export function buildIfitReadWriteMessage(datos) {
  const largo = datos.length + 4;
  let suma = 4 + largo + 2;
  for (let i = 0; i < datos.length; i += 1) {
    suma += datos[i];
  }
  return Uint8Array.from([0x02, 0x04, 0x02, largo, 0x04, largo, 0x02, ...datos, suma & 0xff]);
}

/**
 * Consulta de SOLO LECTURA (verificada funcionando en la Series 5):
 *   Bitmask [0x13, 0x10]:
 *     bit 0  (0x01): velocidad (uint16 LE / 100 -> km/h)
 *     bit 1  (0x02): inclinación (int16 LE / 100 -> %)
 *     bit 4  (0x10): distancia (uint32 LE -> metros)
 *     bit 12 (0x10 en byte 1): modo (uint8)
 */
export function buildReadTelemetryMessage() {
  return buildIfitReadWriteMessage([0x00, 0x02, 0x13, 0x10]);
}

/**
 * Comandos de ESCRITURA usando exactamente la misma máscara de bits ReadWrite.
 * Nota: en firmwares I_TL que piden llave 0x90, la caminadora responderá con m[7] === 0x08.
 */
export function buildWriteSpeedMessage(speedKmh, profile = 'ifit_100') {
  if (profile === 'ftms') {
    return new Uint8Array([0x02, ...uint16LE(speedKmh * 100)]);
  }
  const scaled = profile === 'ifit_10' ? speedKmh * 10 : speedKmh * 100;
  // writeMaskLen=1, writeMask=0x01 (velocidad), value=uint16LE, readMaskLen=0
  return buildIfitReadWriteMessage([0x01, 0x01, ...uint16LE(scaled), 0x00]);
}

export function buildWriteInclineMessage(inclinePct, profile = 'ifit_100') {
  if (profile === 'ftms') {
    return new Uint8Array([0x03, ...int16LE(inclinePct * 10)]);
  }
  const scaled = profile === 'ifit_10' ? inclinePct * 10 : inclinePct * 100;
  // writeMaskLen=1, writeMask=0x02 (inclinación), value=int16LE, readMaskLen=0
  return buildIfitReadWriteMessage([0x01, 0x02, ...int16LE(scaled), 0x00]);
}

export function buildWriteModeMessage(modeCode, profile = 'ifit_100') {
  if (profile === 'ftms') {
    if (modeCode === 2) return new Uint8Array([0x07]); // Start/Resume
    if (modeCode === 3) return new Uint8Array([0x08, 0x02]); // Pause
    return new Uint8Array([0x08, 0x01]); // Stop
  }
  // writeMaskLen=2, writeMask=[0x00, 0x10] (bit 12 = modo), value=uint8, readMaskLen=0
  return buildIfitReadWriteMessage([0x02, 0x00, 0x10, modeCode & 0xff, 0x00]);
}

export function buildSpeedCommand(speedKmh, profile = 'ifit_100') {
  return buildWriteSpeedMessage(speedKmh, profile);
}

export function buildInclineCommand(inclinePct, profile = 'ifit_100') {
  return buildWriteInclineMessage(inclinePct, profile);
}

export function buildStartCommand(profile = 'ifit_100') {
  return buildWriteModeMessage(2, profile);
}

export function buildPauseCommand(profile = 'ifit_100') {
  return buildWriteModeMessage(3, profile);
}

export function buildStopCommand(profile = 'ifit_100') {
  return buildWriteModeMessage(1, profile);
}

export function buildIfitInitSequence() {
  // Secuencia base (opcional): cabecera 0x90 de sesión
  return [
    new Uint8Array([0xfe, 0x02, 0x2c, 0x04]),
    new Uint8Array([0x00, 0x12, 0x02, 0x04, 0x02, 0x28, 0x04, 0x28, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
  ];
}

/**
 * Decodifica un mensaje completo ya reensamblado desde 00001535.
 */
export function parseIfitMessage(m) {
  if (!m || m.length < 8) {
    return { parsed: false, status: null, rawHex: m ? bytesToHex(m) : '' };
  }

  const status = m[7];
  const result = {
    parsed: false,
    status,
    rawHex: bytesToHex(m),
    length: m.length,
    rejected: status === 0x08,
  };

  // Respuesta de lectura de telemetría: 8 cabecera + 9 valores + 1 suma = 18 bytes
  if (m.length >= 18 && m[6] === 0x02 && m[7] === 0x02) {
    const dv = new DataView(m.buffer, m.byteOffset, m.byteLength);
    const speedKmh = dv.getUint16(8, true) / 100;
    const incline = dv.getInt16(10, true) / 100;
    const distanceMeters = dv.getUint32(12, true);
    const modeCode = m[16];

    result.parsed = true;
    result.kind = 'telemetry';
    result.speedKmh = Number(speedKmh.toFixed(2));
    result.incline = Number(incline.toFixed(1));
    result.distanceMeters = distanceMeters;
    result.distanceKm = Number((distanceMeters / 1000).toFixed(3));
    result.modeCode = modeCode;
    result.modeLabel = IFIT_MODES[modeCode] || `Código ${modeCode}`;
    return result;
  }

  if (m[7] === 0x02) {
    result.kind = 'ack';
    result.parsed = true;
  } else if (m[7] === 0x08) {
    result.kind = 'rejected';
    result.parsed = true;
  }

  return result;
}

export function parseFtmsTreadmillData(bytes) {
  if (!bytes || bytes.length < 4) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = dv.getUint16(0, true);
  let offset = 2;
  const result = { rawHex: bytesToHex(bytes), length: bytes.length, parsed: true, kind: 'telemetry' };

  if ((flags & 0x0001) === 0 && offset + 2 <= bytes.length) {
    result.speedKmh = Number((dv.getUint16(offset, true) / 100).toFixed(2));
    offset += 2;
  }
  if ((flags & 0x0002) !== 0 && offset + 2 <= bytes.length) offset += 2;
  if ((flags & 0x0004) !== 0 && offset + 3 <= bytes.length) {
    const d = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
    result.distanceMeters = d;
    result.distanceKm = Number((d / 1000).toFixed(3));
    offset += 3;
  }
  if ((flags & 0x0008) !== 0 && offset + 4 <= bytes.length) {
    result.incline = Number((dv.getInt16(offset, true) / 10).toFixed(1));
    offset += 4;
  }
  return result;
}

/**
 * Estima kcal/segundo usando la ecuación metabólica ACSM para caminata / trote.
 */
export function estimateCaloriesPerSecond(speedKmh, inclinePct, weightKg = 75) {
  if (speedKmh <= 0.1) return 0;
  const speedMMin = (speedKmh * 1000) / 60;
  const grade = Math.max(0, inclinePct) / 100;
  const vo2 =
    speedKmh < 6.4
      ? 0.1 * speedMMin + 1.8 * speedMMin * grade + 3.5
      : 0.2 * speedMMin + 0.9 * speedMMin * grade + 3.5;
  const kcalPerMin = (vo2 * weightKg) / 200;
  return kcalPerMin / 60;
}

export function kmhToMph(kmh) {
  return kmh * 0.621371;
}

export function mphToKmh(mph) {
  return mph / 0.621371;
}
