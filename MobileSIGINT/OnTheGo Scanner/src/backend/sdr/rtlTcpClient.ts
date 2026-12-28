import net from 'node:net';

import { RTL_TCP_CONFIG } from '../../config/index.js';
import { TypedEventEmitter } from '../utils/typedEventEmitter.js';

export interface RtlTcpOptions {
  host?: string;
  port?: number;
  centerHz: number;
  sampleRate: number;
  gain?: number | 'auto';
}

type RtlTcpEvents = {
  connect: () => void;
  disconnect: () => void;
  error: (err: Error) => void;
  iq: (buffer: Buffer) => void;
};

export class RtlTcpClient extends TypedEventEmitter<RtlTcpEvents> {
  private socket: net.Socket | null = null;
  private connected = false;
  private discard = 0;
  private oddByte = 0;

  retune(centerHz: number): void {
    const socket = this.socket;
    if (!socket || socket.destroyed) throw new Error('Receiver disconnected during retune');
    const command = Buffer.alloc(5);
    command[0] = 1;
    command.writeUInt32BE(centerHz, 1);
    socket.write(command);
    // The remainder of the current callback belongs to the old tuning.
    // Drain any buffered data, restore pair alignment and wait for settling.
    this.discard =
      socket.readableLength +
      ((this.oddByte + socket.readableLength) % 2) +
      2 * Math.ceil(this.options.sampleRate * 0.05);
  }

  constructor(private readonly options: RtlTcpOptions) {
    super();
  }

  isConnected(): boolean {
    return this.connected;
  }

  async start(): Promise<void> {
    if (this.socket) throw new Error('Receiver already in use');
    const {
      host = RTL_TCP_CONFIG.host,
      port = RTL_TCP_CONFIG.port,
      centerHz,
      sampleRate,
      gain = 'auto',
    } = this.options;
    const socket = net.createConnection({ host, port });
    this.socket = socket;
    return new Promise<void>((resolve, reject) => {
      let header = Buffer.alloc(0);
      let usable = 0;
      // Discard initial samples while settings take effect. rtl_tcp has no tuning readback.
      this.discard = 2 * Math.ceil(sampleRate * 0.05);
      const timer = setTimeout(
        () => socket.destroy(new Error('Timed out waiting for rtl_tcp samples')),
        5000,
      );
      socket.setTimeout(5000, () => socket.destroy(new Error('rtl_tcp stream stalled')));
      socket.on('data', (data) => {
        if (this.socket !== socket) return;
        let chunk: Buffer = data;
        if (header.length < 12) {
          const n = Math.min(12 - header.length, chunk.length);
          header = Buffer.concat([header, chunk.subarray(0, n)]);
          if (header.length < 12) return;
          if (!header.subarray(0, 4).equals(Buffer.from('RTL0'))) {
            socket.destroy(new Error('Invalid rtl_tcp header'));
            return;
          }
          const commands = [
            [2, sampleRate],
            [1, centerHz],
            [3, gain === 'auto' ? 0 : 1],
          ];
          if (gain !== 'auto') commands.push([4, Math.round(gain * 10)]);
          const packet = Buffer.alloc(commands.length * 5);
          commands.forEach(([cmd, value], i) => {
            packet[i * 5] = cmd;
            packet.writeUInt32BE(value, i * 5 + 1);
          });
          socket.write(packet);
          // Bytes already in this packet predate our commands. Retain I/Q alignment.
          this.oddByte = (chunk.length - n) % 2;
          this.discard += this.oddByte;
          return;
        }
        this.oddByte = (this.oddByte + chunk.length) % 2;
        const skip = Math.min(this.discard, chunk.length);
        this.discard -= skip;
        chunk = chunk.subarray(skip);
        if (!chunk.length) return;
        this.emit('iq', chunk);
        usable += chunk.length;
        if (!this.connected && usable >= 2048) {
          clearTimeout(timer);
          this.connected = true;
          this.emit('connect');
          resolve();
        }
      });
      socket.on('error', (err) => {
        if (this.socket === socket && this.connected) this.emit('error', err);
        reject(err);
      });
      socket.once('close', () => {
        clearTimeout(timer);
        reject(new Error('Receiver closed before a complete header and samples'));
        if (this.socket === socket) {
          this.connected = false;
          this.socket = null;
          this.emit('disconnect');
        }
      });
    });
  }

  stop(): void {
    this.socket?.destroy();
    this.socket = null;
    this.connected = false;
  }
}
