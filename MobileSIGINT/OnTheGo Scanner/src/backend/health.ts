import { WebSocketServer } from 'ws';

import type { ServiceKey } from '../types/services.js';
import { SERVICE_KEYS } from '../types/services.js';

import { BluetoothRidClient } from './clients/bluetoothRidClient.js';
import { KismetRidClient, RemoteIdPayload } from './clients/kismetRid.js';
import { MAX_AIRCRAFT } from './constants.js';
import { Dump1090Client, Dump1090Snapshot } from './dump1090Client.js';
import { GpsClient, GpsStatus } from './gpsClient.js';
import { KismetClient, KismetStatus } from './kismetClient.js';
import { MockDump1090Client, MockGpsClient, MockKismetClient } from './mockClients.js';
import type { RtlTcpStatus } from './rtlTcpClient.js';
import type { AppSettings } from './services/settingsParser.js';
import { TypedEventEmitter } from './utils/typedEventEmitter.js';

const TELEMETRY_INTERVAL_MS = 1_000;
const DEFAULT_WS_PORT = 8_787;

export interface HealthSnapshot {
  rtlTcp: RtlTcpStatus;
  dump1090: ReturnType<Dump1090Client['getStatus']>;
  kismet: KismetStatus;
  gps: GpsStatus;
  timestamp: number;
}

export interface TelemetryFrame {
  persistent?: boolean;
  recordingError?: string;
  mode: 'live' | 'mock';
  timestamp: string;
  health: HealthSnapshot;
  aircraft: Dump1090Snapshot['aircraft'];
  drone: {
    ridAvailable: boolean;
    bluetoothAvailable: boolean;
    detections: RemoteIdPayload[];
  };
  signals: {
    rtlTcpConnected: boolean;
    gpsConnected: boolean;
  };
}

interface HealthMonitorOptions {
  wsPort?: number;
  radio?: { getStatus: () => RtlTcpStatus; retry: () => Promise<boolean> };
  services?: AppSettings['services'];
  useMockData?: boolean;
  disableWebSocket?: boolean;
}

type HealthEvents = {
  aircraft: (snapshot: Dump1090Snapshot) => void;
  detections: (rows: RemoteIdPayload[]) => void;
  health: (snapshot: TelemetryFrame) => void;
  error: (err: Error) => void;
};

type DumpClient = Dump1090Client | MockDump1090Client;
type KismetLikeClient = KismetClient | MockKismetClient;
type GpsLikeClient = GpsClient | MockGpsClient;

export class HealthMonitor extends TypedEventEmitter<HealthEvents> {
  private readonly mock: boolean;
  private readonly dump1090: DumpClient;
  private readonly kismet: KismetLikeClient;
  private readonly kismetRidClient: KismetRidClient;
  private readonly bluetoothRidClient: BluetoothRidClient;
  private readonly gps: GpsLikeClient;
  private wsServer: WebSocketServer | null = null;
  private telemetryTimer: NodeJS.Timeout | null = null;
  private lastDumpSnapshot: Dump1090Snapshot | null = null;
  private readonly wsPort: number;
  private readonly disableWebSocket: boolean;

  constructor(private readonly options: HealthMonitorOptions = {}) {
    super();
    const useMockData =
      typeof options.useMockData === 'boolean'
        ? options.useMockData
        : parseBooleanEnv(process.env.USE_MOCK_DATA);
    this.disableWebSocket =
      typeof options.disableWebSocket === 'boolean' ? options.disableWebSocket : false;
    this.wsPort = typeof options.wsPort === 'number' ? options.wsPort : DEFAULT_WS_PORT;
    this.mock = useMockData;
    const clients = useMockData ? createMockClients() : createRealClients(options.services);
    this.dump1090 = clients.dump1090;
    this.kismet = clients.kismet;
    this.kismetRidClient = clients.kismetRidClient;
    this.bluetoothRidClient = clients.bluetoothRidClient;
    this.gps = clients.gps;
    this.attachClientEvents();
  }

  async start(): Promise<void> {
    await this.startClients();
    // Start Bluetooth scanning (gracefully handles failures)
    if (!this.mock && !parseBooleanEnv(process.env.SCANNER_DISABLE_BLE))
      await this.bluetoothRidClient.start();
    this.startTelemetryPipeline();
  }

  stop(): void {
    this.telemetryTimer && clearInterval(this.telemetryTimer);
    this.telemetryTimer = null;
    if (this.wsServer) {
      this.wsServer.close();
      this.wsServer = null;
    }
    this.dump1090.stop();
    this.kismet.stop();
    this.bluetoothRidClient.stop();

    this.gps.stop();
  }

  async getSnapshot(): Promise<TelemetryFrame> {
    return this.buildTelemetryFrame();
  }

  async retry(service: string): Promise<boolean> {
    if (!service) {
      return false;
    }
    const normalized = service.trim() as ServiceKey;
    if (!SERVICE_KEYS.includes(normalized)) {
      return false;
    }

    try {
      switch (normalized) {
        case 'rtlTcp':
          return this.options.radio ? await this.options.radio.retry() : false;
        case 'dump1090':
          this.dump1090.stop();
          this.dump1090.start();
          return true;
        case 'kismet':
          this.kismet.stop();
          this.kismet.start();
          return true;
        case 'gps':
          this.gps.stop();
          await this.gps.start();
          return true;
        default: {
          const unknownService: string = typeof service === 'string' ? service : 'unknown';
          throw new Error(`Unsupported service retry: ${unknownService}`);
        }
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.emit('error', error);
      return false;
    }
  }

  getGpsFix() {
    const status = this.gps.getStatus();
    return status.connected ? (status.lastFix ?? null) : null;
  }

  private attachClientEvents(): void {
    this.dump1090.on('data', (snapshot) => {
      this.lastDumpSnapshot = snapshot;
      this.emit('aircraft', snapshot);
      this.emitHealth();
    });
    this.dump1090.on('error', (err) => this.emit('error', err));

    this.kismet.on('status', () => this.emitHealth());
    this.kismet.on('error', (err) => this.emit('error', err));

    this.gps.on('connected', () => this.emitHealth());
    this.gps.on('disconnected', () => this.emitHealth());
    this.gps.on('error', (err) => this.emit('error', err));
  }

  private async startClients(): Promise<void> {
    this.dump1090.start();
    this.kismet.start();

    try {
      await this.gps.start();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.emit('error', error);
    }
  }

  private startTelemetryPipeline(): void {
    if (!this.disableWebSocket && !this.wsServer) {
      this.wsServer = new WebSocketServer({ host: '127.0.0.1', port: this.wsPort });

      this.wsServer.on('connection', (socket) => {
        // Send initial telemetry frame asynchronously
        void this.buildTelemetryFrame()
          .then((frame) => socket.send(JSON.stringify(frame)))
          .catch(() => {
            // ignore initial send errors
          });
      });

      this.wsServer.on('error', (err) => this.emit('error', err as Error));
    }

    if (this.telemetryTimer) {
      return;
    }

    this.telemetryTimer = setInterval(() => this.emitHealth(), TELEMETRY_INTERVAL_MS);
  }

  private updating = false;
  private emitHealth(): void {
    if (this.updating || !this.telemetryTimer) return;
    this.updating = true;
    void this.buildTelemetryFrame()
      .then((frame) => {
        if (!this.telemetryTimer) return;
        if (this.wsServer) {
          const payload = JSON.stringify(frame);
          for (const client of this.wsServer.clients)
            if (client.readyState === client.OPEN) client.send(payload);
        }
        this.emit('health', frame);
      })
      .catch((err) => this.emit('error', err))
      .finally(() => {
        this.updating = false;
      });
  }

  private async buildTelemetryFrame(): Promise<TelemetryFrame> {
    const kismetDrones = this.mock ? [] : await this.kismetRidClient.fetchRemoteId();
    const rtlStatus = this.options.radio?.getStatus() ?? { connected: false };
    const rawDumpStatus = this.dump1090.getStatus();
    const kismetStatus = {
      ...this.kismet.getStatus(),
      ridEnabled: !this.mock && this.kismetRidClient.available,
    };
    const gpsStatus = this.gps.getStatus();
    const now = Date.now();

    const dumpStatus = {
      ...rawDumpStatus,
      healthy:
        rawDumpStatus.healthy &&
        typeof rawDumpStatus.lastUpdated === 'number' &&
        now - rawDumpStatus.lastUpdated < 5_000,
    };

    const gpsDerived = gpsStatus;
    const healthSnapshot: HealthSnapshot = {
      rtlTcp: rtlStatus,
      dump1090: dumpStatus,
      kismet: kismetStatus,
      gps: gpsDerived,
      timestamp: now,
    };

    const aircraft =
      this.lastDumpSnapshot?.aircraft ?? this.dump1090.getLastSnapshot()?.aircraft ?? [];
    const limitedAircraft = dumpStatus.healthy
      ? aircraft
          .filter((a) => typeof a.observedAt !== 'number' || now - a.observedAt <= 60000)
          .slice(0, MAX_AIRCRAFT)
      : [];

    // Fetch drone detections from multiple sources

    const bluetoothDrones = this.bluetoothRidClient.getDetections();

    // Merge and deduplicate detections from both sources
    const detections = [...kismetDrones, ...bluetoothDrones];
    this.emit('detections', detections);
    const droneDetections = this.mergeDroneDetections(detections);

    return {
      mode: this.mock ? 'mock' : 'live',
      timestamp: new Date().toISOString(),
      health: healthSnapshot,
      aircraft: limitedAircraft,
      drone: {
        ridAvailable: kismetStatus.ridEnabled || this.bluetoothRidClient.isScanning(),
        bluetoothAvailable: this.bluetoothRidClient.isScanning(),
        detections: droneDetections,
      },
      signals: {
        rtlTcpConnected: rtlStatus.connected,
        gpsConnected: gpsDerived.connected && !!gpsDerived.lastFix,
      },
    };
  }

  /**
   * Merge and deduplicate drone detections from multiple sources
   * Prefers Bluetooth data (more complete) over Wi-Fi when both available
   */
  private mergeDroneDetections(drones: RemoteIdPayload[]): RemoteIdPayload[] {
    const map = new Map<string, RemoteIdPayload>();

    for (const drone of drones) {
      const existing = map.get(drone.droneId);

      if (!existing) {
        // First time seeing this drone
        map.set(drone.droneId, drone);
      } else {
        // Merge data - prefer Bluetooth (has operator location) over Wi-Fi
        const merged: RemoteIdPayload = { ...existing, source: 'merged' };

        // Prefer non-null values from either source
        if (drone.manufacturer && !merged.manufacturer) {
          merged.manufacturer = drone.manufacturer;
        }
        if (drone.model && !merged.model) {
          merged.model = drone.model;
        }
        if (drone.uaType && !merged.uaType) {
          merged.uaType = drone.uaType;
        }
        if (drone.droneLat !== null) {
          merged.droneLat = drone.droneLat;
        }
        if (drone.droneLon !== null) {
          merged.droneLon = drone.droneLon;
        }
        if (drone.droneAltitude !== null) {
          merged.droneAltitude = drone.droneAltitude;
        }
        if (drone.operatorLat !== null) {
          merged.operatorLat = drone.operatorLat;
        }
        if (drone.operatorLon !== null) {
          merged.operatorLon = drone.operatorLon;
        }
        if (drone.speed !== null) {
          merged.speed = drone.speed;
        }
        if (drone.heading !== null) {
          merged.heading = drone.heading;
        }

        // Use most recent lastSeen
        merged.lastSeen = Math.max(existing.lastSeen, drone.lastSeen);

        map.set(drone.droneId, merged);
      }
    }

    return Array.from(map.values());
  }
}

function parseBooleanEnv(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(normalized);
}

function createRealClients(services?: AppSettings['services']) {
  const dumpHost = process.env.DUMP1090_HOST || services?.dump1090Host || '127.0.0.1';
  const kismetHost = process.env.KISMET_HOST || services?.kismetHost || '127.0.0.1';
  const dumpPort = Number(process.env.DUMP1090_PORT) || services?.dump1090Port || 8080;
  const kismetPort = Number(process.env.KISMET_PORT) || services?.kismetPort || 2501;
  const url = 'http://' + kismetHost + ':' + kismetPort;
  return {
    dump1090: new Dump1090Client('http://' + dumpHost + ':' + dumpPort + '/data/aircraft.json'),
    kismet: new KismetClient(url + '/system/status.json'),
    kismetRidClient: new KismetRidClient(url),
    bluetoothRidClient: new BluetoothRidClient(),
    gps: new GpsClient(
      process.env.GPSD_HOST || services?.gpsdHost,
      Number(process.env.GPSD_PORT) || services?.gpsdPort,
    ),
  };
}

function createMockClients(): {
  dump1090: MockDump1090Client;
  kismet: MockKismetClient;
  kismetRidClient: KismetRidClient;
  bluetoothRidClient: BluetoothRidClient;
  gps: MockGpsClient;
} {
  return {
    dump1090: new MockDump1090Client(),
    kismet: new MockKismetClient(),
    kismetRidClient: new KismetRidClient(),
    bluetoothRidClient: new BluetoothRidClient(),
    gps: new MockGpsClient(),
  };
}
