import { APP_CONFIG } from './config.js';
import {
  bytesToHex,
  hexToBytes,
  chunkIfitMessage,
  IfitPacketReassembler,
  buildIfitInitSequence,
  buildReadTelemetryMessage,
  buildWriteSpeedMessage,
  buildWriteInclineMessage,
  buildWriteModeMessage,
  parseIfitMessage,
  parseFtmsTreadmillData,
} from './protocol.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normalizeUuid(uuid) {
  if (typeof uuid === 'number') {
    return `0000${uuid.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
  }
  return String(uuid).toLowerCase();
}

function getPropertiesList(char) {
  const p = char.properties;
  const list = [];
  if (p.read) list.push('read');
  if (p.write) list.push('write');
  if (p.writeWithoutResponse) list.push('writeWithoutResponse');
  if (p.notify) list.push('notify');
  if (p.indicate) list.push('indicate');
  return list;
}

export class TreadmillBLE {
  constructor({ onLog, onStateChange, onTelemetry, onServicesDiscovered, onWriteResult } = {}) {
    this.onLog = onLog || (() => {});
    this.onStateChange = onStateChange || (() => {});
    this.onTelemetry = onTelemetry || (() => {});
    this.onServicesDiscovered = onServicesDiscovered || (() => {});
    this.onWriteResult = onWriteResult || (() => {});

    this.device = null;
    this.server = null;
    this.writeChar = null;
    this.notifyChar = null;
    this.discoveredServices = [];
    this.charMap = new Map();

    this.profile = 'ifit_100'; // 'ifit_100' | 'ifit_10' | 'ftms'
    this.connected = false;
    this.demoMode = false;
    this.pollingEnabled = true;
    this.pollActive = false;
    this.txQueue = Promise.resolve();

    this.reassembler = new IfitPacketReassembler();
    this.pendingResolve = null;
    this.logRawPoll = false;
  }

  static isSupported() {
    return typeof navigator !== 'undefined' && Boolean(navigator.bluetooth);
  }

  log(direction, message, bytes = null) {
    this.onLog({
      ts: new Date().toISOString(),
      direction, // 'info' | 'tx' | 'rx' | 'warn' | 'err'
      message,
      hex: bytes ? bytesToHex(bytes) : null,
    });
  }

  setProfile(profile) {
    this.profile = profile;
    this.log('info', `Perfil de protocolo cambiado a: ${profile}`);
  }

  async connect({ acceptAll = false } = {}) {
    if (!TreadmillBLE.isSupported()) {
      throw new Error(
        'Este navegador no soporta Web Bluetooth. En Android usa Chrome o Edge (por HTTPS); en iPhone usa Bluefy.'
      );
    }

    const optionalServices = [
      APP_CONFIG.treadmill.services.ifitPrimary,
      APP_CONFIG.treadmill.services.dfu,
      APP_CONFIG.treadmill.services.customAux,
      APP_CONFIG.treadmill.services.ftms,
      APP_CONFIG.treadmill.services.deviceInfo,
    ];

    const requestOptions = acceptAll
      ? { acceptAllDevices: true, optionalServices }
      : {
          filters: [
            { services: [APP_CONFIG.treadmill.services.ifitPrimary] },
            { services: [APP_CONFIG.treadmill.services.ftms] },
            { name: APP_CONFIG.treadmill.defaultName },
          ],
          optionalServices,
        };

    this.log('info', 'Abriendo selector Bluetooth...');
    this.device = await navigator.bluetooth.requestDevice(requestOptions);
    this.device.addEventListener('gattserverdisconnected', this._handleDisconnect, { once: true });

    this.log('info', `Conectando a ${this.device.name || 'I_TL'}...`);
    this.server = await this.device.gatt.connect();
    this.connected = true;
    this.demoMode = false;
    this.reassembler.reset();

    await this.discoverServices();
    this.onStateChange({ connected: true, demoMode: false, deviceName: this.device.name || 'I_TL' });

    // Inicia automáticamente la lectura verificada cada 500 ms
    if (this.pollingEnabled && this.writeChar && this.notifyChar && this.profile !== 'ftms') {
      this.startPolling();
    }
  }

  async discoverServices() {
    this.discoveredServices = [];
    this.charMap.clear();
    this.writeChar = null;
    this.notifyChar = null;

    const services = await this.server.getPrimaryServices();
    const targetWrite = normalizeUuid(APP_CONFIG.treadmill.characteristics.ifitWrite);
    const targetNotify = normalizeUuid(APP_CONFIG.treadmill.characteristics.ifitNotify);
    const ftmsControl = normalizeUuid(APP_CONFIG.treadmill.characteristics.ftmsControlPoint);
    const ftmsData = normalizeUuid(APP_CONFIG.treadmill.characteristics.ftmsTreadmillData);
    const primaryIfitService = normalizeUuid(APP_CONFIG.treadmill.services.ifitPrimary);

    for (const svc of services) {
      const svcUuid = svc.uuid.toLowerCase();
      let chars = [];
      try {
        chars = await svc.getCharacteristics();
      } catch (err) {
        this.log('warn', `No se pudieron leer características de ${svcUuid}: ${err.message}`);
      }

      const svcEntry = { uuid: svcUuid, characteristics: [] };
      for (const ch of chars) {
        const chUuid = ch.uuid.toLowerCase();
        const props = getPropertiesList(ch);
        this.charMap.set(`${svcUuid}::${chUuid}`, ch);
        svcEntry.characteristics.push({ uuid: chUuid, properties: props });

        if (chUuid === targetWrite) this.writeChar = ch;
        if (chUuid === targetNotify) this.notifyChar = ch;

        if (!this.writeChar && chUuid === ftmsControl) {
          this.writeChar = ch;
          this.profile = 'ftms';
        }
        if (!this.notifyChar && chUuid === ftmsData) {
          this.notifyChar = ch;
          this.profile = 'ftms';
        }
      }

      if (svcUuid === primaryIfitService) {
        if (!this.writeChar) {
          this.writeChar = chars.find((c) => c.properties.write || c.properties.writeWithoutResponse) || null;
        }
        if (!this.notifyChar) {
          this.notifyChar = chars.find((c) => c.properties.notify || c.properties.indicate) || null;
        }
      }
      this.discoveredServices.push(svcEntry);
    }

    this.log('info', `Servicios descubiertos: ${this.discoveredServices.length}`);
    this.onServicesDiscovered(this.discoveredServices, {
      writeUuid: this.writeChar?.uuid || null,
      notifyUuid: this.notifyChar?.uuid || null,
      profile: this.profile,
    });

    if (this.notifyChar) {
      await this.subscribeNotifications(this.notifyChar);
    } else {
      this.log('warn', 'No se encontró característica Notify automática.');
    }

    if (this.writeChar) {
      this.log('info', `Canal TX listo: ${this.writeChar.uuid}`);
    } else {
      this.log('warn', 'No se encontró característica Write automática.');
    }
  }

  async selectCharacteristic(role, serviceUuid, charUuid) {
    const ch = this.charMap.get(`${serviceUuid.toLowerCase()}::${charUuid.toLowerCase()}`);
    if (!ch) throw new Error('Característica no encontrada.');
    if (role === 'write') {
      this.writeChar = ch;
      this.log('info', `TX asignado manualmente a ${ch.uuid}`);
    } else {
      await this.subscribeNotifications(ch);
      this.log('info', `RX asignado manualmente a ${ch.uuid}`);
    }
    this.onServicesDiscovered(this.discoveredServices, {
      writeUuid: this.writeChar?.uuid || null,
      notifyUuid: this.notifyChar?.uuid || null,
      profile: this.profile,
    });
  }

  async subscribeNotifications(char) {
    try {
      if (this.notifyChar && this.notifyChar !== char) {
        this.notifyChar.removeEventListener('characteristicvaluechanged', this._handleNotification);
      }
      this.notifyChar = char;
      char.removeEventListener('characteristicvaluechanged', this._handleNotification);
      char.addEventListener('characteristicvaluechanged', this._handleNotification);
      await char.startNotifications();
      this.log('info', `Suscrito a avisos RX: ${char.uuid}`);
    } catch (err) {
      this.log('err', `Error al suscribirse a ${char.uuid}: ${err.message}`);
    }
  }

  _handleNotification = (event) => {
    const dv = event.target.value;
    const bytes = new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength));

    if (this.profile === 'ftms') {
      const parsed = parseFtmsTreadmillData(bytes);
      if (parsed) this.onTelemetry(parsed);
      return;
    }

    const complete = this.reassembler.push(bytes);
    if (!complete) return;

    if (this.pendingResolve) {
      const fn = this.pendingResolve;
      this.pendingResolve = null;
      fn(complete);
    }

    const parsed = parseIfitMessage(complete);
    if (parsed.kind === 'telemetry') {
      this.onTelemetry(parsed);
      if (this.logRawPoll) {
        this.log('rx', `Telemetría (${parsed.speedKmh} km/h, ${parsed.incline}%, ${parsed.distanceMeters} m, ${parsed.modeLabel})`, complete);
      }
    } else if (parsed.kind === 'rejected') {
      this.log('err', 'Caminadora RECHAZÓ el comando (código 02 08 — requiere llave 0x90)', complete);
    } else if (parsed.kind === 'ack') {
      this.log('rx', 'ACK recibido (código 02)', complete);
    } else {
      this.log('rx', `Respuesta (${complete.length} bytes)`, complete);
    }
  };

  _handleDisconnect = () => {
    this.stopPolling();
    this.connected = false;
    this.reassembler.reset();
    if (this.pendingResolve) {
      this.pendingResolve(null);
      this.pendingResolve = null;
    }
    this.log('warn', 'Caminadora desconectada.');
    this.onStateChange({ connected: false, demoMode: this.demoMode, deviceName: this.device?.name || 'I_TL' });
  };

  async _writeRawPacket(packet) {
    if (this.writeChar.properties.writeWithoutResponse) {
      await this.writeChar.writeValueWithoutResponse(packet);
    } else {
      await this.writeChar.writeValueWithResponse(packet);
    }
  }

  /**
   * Envía un mensaje completo I_TL fragmentado en paquetes de 20 bytes (verificado)
   * y espera la respuesta reensamblada (máx timeoutMs).
   */
  sendIfitMessage(message, { label = 'Comando', logTx = true, timeoutMs = 1500 } = {}) {
    if (this.demoMode) {
      if (logTx) this.log('tx', `[DEMO] ${label}`, message);
      return Promise.resolve(null);
    }
    if (!this.connected || !this.writeChar) {
      return Promise.reject(new Error('No hay conexión BLE ni característica Write seleccionada.'));
    }

    const run = async () => {
      if (!this.connected || !this.writeChar) return null;
      this.reassembler.reset();
      const responsePromise = new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (this.pendingResolve === done) this.pendingResolve = null;
          resolve(null);
        }, timeoutMs);
        const done = (msg) => {
          clearTimeout(timer);
          resolve(msg);
        };
        this.pendingResolve = done;
      });

      if (this.profile === 'ftms') {
        if (logTx) this.log('tx', label, message);
        await this._writeRawPacket(message);
      } else {
        const packets = chunkIfitMessage(message);
        if (logTx) this.log('tx', `${label} (${packets.length} pqts)`, message);
        for (const p of packets) {
          if (!this.connected) break;
          await this._writeRawPacket(p);
          await sleep(50);
        }
      }

      const reply = await responsePromise;
      if (!reply && logTx) {
        this.log('warn', `Sin respuesta a ${label}`);
      } else if (reply && logTx) {
        const parsed = parseIfitMessage(reply);
        this.onWriteResult({ label, reply, parsed });
      }
      return reply;
    };

    const next = this.txQueue.then(run, run);
    this.txQueue = next.catch(() => {});
    return next;
  }

  async sendHex(hexString) {
    const bytes = hexToBytes(hexString);
    if (!bytes.length) throw new Error('Ingresa al menos un byte hexadecimal.');
    if (this.demoMode) {
      this.log('tx', '[DEMO] Hex manual', bytes);
      return null;
    }
    if (!this.connected || !this.writeChar) {
      throw new Error('No hay conexión BLE ni característica Write seleccionada.');
    }
    const run = async () => {
      this.log('tx', 'Hex raw', bytes);
      await this._writeRawPacket(bytes);
    };
    const next = this.txQueue.then(run, run);
    this.txQueue = next.catch(() => {});
    return next;
  }

  async sendInitSequence() {
    if (this.demoMode) {
      this.log('info', '[DEMO] Init enviado.');
      return;
    }
    if (!this.connected || !this.writeChar) {
      throw new Error('Primero conecta la caminadora.');
    }
    const frames = buildIfitInitSequence();
    this.log('info', 'Enviando secuencia de inicio I_TL...');
    for (let i = 0; i < frames.length; i += 1) {
      await this.sendHex(bytesToHex(frames[i]));
      await sleep(100);
    }
  }

  async sendStart() {
    return this.sendIfitMessage(buildWriteModeMessage(2, this.profile), { label: 'START (Modo 2)' });
  }

  async sendPause() {
    return this.sendIfitMessage(buildWriteModeMessage(3, this.profile), { label: 'PAUSE (Modo 3)' });
  }

  async sendStop() {
    return this.sendIfitMessage(buildWriteModeMessage(1, this.profile), { label: 'STOP (Modo 1)' });
  }

  async sendSpeed(speedKmh) {
    return this.sendIfitMessage(buildWriteSpeedMessage(speedKmh, this.profile), {
      label: `Velocidad ${speedKmh.toFixed(1)} km/h`,
    });
  }

  async sendIncline(inclinePct) {
    return this.sendIfitMessage(buildWriteInclineMessage(inclinePct, this.profile), {
      label: `Inclinación ${inclinePct.toFixed(1)}%`,
    });
  }

  setPolling(enabled) {
    this.pollingEnabled = enabled;
    if (enabled) {
      this.startPolling();
    } else {
      this.stopPolling();
    }
  }

  startPolling() {
    if (this.pollActive || this.demoMode || !this.connected || this.profile === 'ftms') return;
    this.pollActive = true;
    this.log('info', 'Lectura automática activa (cada 500 ms)');

    const loop = async () => {
      while (this.pollActive && this.connected && !this.demoMode) {
        try {
          await this.sendIfitMessage(buildReadTelemetryMessage(), {
            label: 'Consulta',
            logTx: this.logRawPoll,
            timeoutMs: 1200,
          });
        } catch (err) {
          this.log('err', `Error lectura: ${err.message}`);
          break;
        }
        await sleep(500);
      }
      this.pollActive = false;
    };
    loop();
  }

  stopPolling() {
    if (this.pollActive) {
      this.pollActive = false;
      this.log('info', 'Lectura automática detenida');
    }
  }

  enableDemoMode() {
    this.stopPolling();
    this.demoMode = true;
    this.connected = true;
    this.log('info', 'Modo Demo activado (sin conexión Bluetooth física).');
    this.onStateChange({ connected: true, demoMode: true, deviceName: 'I_TL (Simulador)' });
  }

  disconnect() {
    this.stopPolling();
    this.demoMode = false;
    this.connected = false;
    if (this.device && this.device.gatt && this.device.gatt.connected) {
      this.device.gatt.disconnect();
    }
    this.onStateChange({ connected: false, demoMode: false, deviceName: null });
  }
}
