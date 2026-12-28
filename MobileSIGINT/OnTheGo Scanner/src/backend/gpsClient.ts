import net from 'node:net';

import { GPSD_CONFIG } from '../config/index.js';

import { LAT_MAX, LAT_MIN, LON_MAX, LON_MIN } from './constants.js';
import { TypedEventEmitter } from './utils/typedEventEmitter.js';

export interface GpsStatus {
  connected: boolean;
  lastError?: string;
  lastFix?: GpsFix | null;
  lastChecked?: number;
}

export interface GpsFix {
  lat: number;
  lon: number;
  alt?: number;
  timestamp: number;
}

type GpsEvents = {
  connected: () => void;
  disconnected: () => void;
  error: (err: Error) => void;
};

export class GpsClient extends TypedEventEmitter<GpsEvents> {
  private socket: net.Socket | null = null;
  private status: GpsStatus = { connected: false, lastFix: null };

  constructor(
    private readonly host = GPSD_CONFIG.host,
    private readonly port = GPSD_CONFIG.port,
  ) {
    super();
  }

  async start(): Promise<void> {
    if (this.socket && !this.socket.destroyed) return;
    return new Promise<void>((resolve, reject) => {
      let pending = '';
      const socket = net.createConnection({ host: this.host, port: this.port });
      this.socket = socket;
      const timeout = setTimeout(() => socket.destroy(new Error('GPS connection timed out')), 2000);
      socket.once('connect', () => {
        clearTimeout(timeout);
        this.status = { connected: true, lastFix: null, lastChecked: Date.now() };
        socket.write('?WATCH={"enable":true,"json":true};\n');
        this.emit('connected');
        resolve();
      });
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        pending += chunk;
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        if (pending.length > 65536) {
          socket.destroy(new Error('Oversized GPS message'));
          return;
        }
        for (const line of lines) {
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg?.class !== 'TPV') continue;
          const { lat, lon, mode, time, altMSL, alt } = msg;
          const now = Date.now();
          const timestamp = time === undefined ? now : Date.parse(time);
          this.status.lastChecked = now;
          this.status.lastFix = null;
          if (
            (mode !== 2 && mode !== 3) ||
            !Number.isFinite(lat) ||
            !Number.isFinite(lon) ||
            lat < LAT_MIN ||
            lat > LAT_MAX ||
            lon < LON_MIN ||
            lon > LON_MAX ||
            !Number.isFinite(timestamp) ||
            timestamp > now + 1000 ||
            now - timestamp > 10000
          )
            continue;
          const height = altMSL ?? alt;
          this.status.lastFix = {
            lat,
            lon,
            timestamp,
            alt: mode === 3 && Number.isFinite(height) ? height : undefined,
          };
        }
      });
      socket.once('error', (err) => {
        clearTimeout(timeout);
        this.status = { connected: false, lastFix: null, lastError: err.message };
        reject(err);
        if (this.listenerCount('error')) this.emit('error', err);
      });
      socket.once('close', () => {
        clearTimeout(timeout);
        reject(new Error('GPS socket closed'));
        if (this.socket !== socket) return;
        this.status.connected = false;
        this.status.lastFix = null;
        this.socket = null;
        this.emit('disconnected');
      });
    });
  }

  stop(): void {
    this.socket?.destroy();
    this.socket = null;
    this.status = { connected: false, lastFix: null };
  }

  getStatus(): GpsStatus {
    const fix = this.status.lastFix;
    return {
      ...this.status,
      lastFix:
        this.status.connected && fix && Date.now() - fix.timestamp <= 10000 ? { ...fix } : null,
    };
  }
}
