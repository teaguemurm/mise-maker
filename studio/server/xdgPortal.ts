import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Thrown when the XDG Desktop Portal (`org.freedesktop.portal.FileChooser`)
 * cannot be reached or is unavailable on this session bus.
 */
export class PortalUnavailableError extends Error {
  readonly code = 'PORTAL_UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'PortalUnavailableError';
  }
}

export interface DbusSocketAddress {
  path: string;
  abstract?: boolean;
}

export interface XdgPortalPickOptions {
  prompt: string;
  directory: boolean;
  multiple?: boolean;
  defaultPath?: string | null;
  extensions?: string[];
  busAddress?: string;
  uid?: number;
  connectTimeoutMs?: number;
  responseTimeoutMs?: number;
}

export interface XdgPortalPickResult {
  ok: true;
  path: string | null;
  paths: string[];
  cancelled: boolean;
}

function unescapeDbusValue(raw: string): string {
  return raw.replace(/%([0-9A-Fa-f]{2})/g, (_match, hex: string) =>
    String.fromCharCode(parseInt(hex, 16))
  );
}

/**
 * Parses `DBUS_SESSION_BUS_ADDRESS` into ordered Unix socket addresses,
 * falling back to `${XDG_RUNTIME_DIR}/bus` or `/run/user/${uid}/bus`.
 */
export function parseDbusSessionAddresses(
  env: NodeJS.ProcessEnv = process.env,
  uid?: number
): DbusSocketAddress[] {
  const raw = (env.DBUS_SESSION_BUS_ADDRESS || '').trim();
  const addresses: DbusSocketAddress[] = [];

  if (raw) {
    for (const entry of raw.split(';')) {
      const trimmed = entry.trim();
      if (!trimmed.startsWith('unix:')) continue;
      const params = trimmed.slice('unix:'.length).split(',');
      let socketPath: string | null = null;
      let isAbstract = false;
      for (const param of params) {
        const eq = param.indexOf('=');
        if (eq <= 0) continue;
        const key = param.slice(0, eq).trim();
        const val = unescapeDbusValue(param.slice(eq + 1).trim());
        if (key === 'path' && val) {
          socketPath = val;
          isAbstract = false;
        } else if (key === 'abstract' && val) {
          socketPath = val;
          isAbstract = true;
        }
      }
      if (socketPath) {
        addresses.push(isAbstract ? { path: socketPath, abstract: true } : { path: socketPath });
      }
    }
    if (addresses.length > 0) return addresses;
  }

  const runtimeDir = (env.XDG_RUNTIME_DIR || '').trim();
  if (runtimeDir) {
    addresses.push({ path: path.join(runtimeDir, 'bus') });
    return addresses;
  }

  const effectiveUid = uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
  if (typeof effectiveUid === 'number' && Number.isFinite(effectiveUid) && effectiveUid >= 0) {
    addresses.push({ path: `/run/user/${effectiveUid}/bus` });
  }

  return addresses;
}

// =============================================================================
// Minimal Binary D-Bus Wire Protocol Encoder & Recursive Decoder
// =============================================================================

const MSG_TYPE_METHOD_CALL = 1;
const MSG_TYPE_METHOD_RETURN = 2;
const MSG_TYPE_ERROR = 3;
const MSG_TYPE_SIGNAL = 4;

const HDR_PATH = 1;
const HDR_INTERFACE = 2;
const HDR_MEMBER = 3;
const HDR_ERROR_NAME = 4;
const HDR_REPLY_SERIAL = 5;
const HDR_DESTINATION = 6;
const HDR_SENDER = 7;
const HDR_SIGNATURE = 8;

type DbusVariant = { sig: string; value: unknown };

function alignmentForType(sig: string): number {
  const ch = sig[0];
  switch (ch) {
    case 'y':
    case 'g':
    case 'v':
      return 1;
    case 'n':
    case 'q':
      return 2;
    case 'b':
    case 'i':
    case 'u':
    case 'h':
    case 's':
    case 'o':
    case 'a':
      return 4;
    case 'x':
    case 't':
    case 'd':
    case '(':
    case '{':
      return 8;
    default:
      throw new Error(`Unsupported D-Bus type character: ${ch}`);
  }
}

/**
 * Splits a D-Bus signature string into its top-level complete type tokens.
 */
function splitCompleteTypes(sig: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < sig.length) {
    const start = i;
    const ch = sig[i];
    if (ch === 'a') {
      i++;
      if (i >= sig.length) throw new Error(`Truncated array signature: ${sig}`);
      const sub = readOneCompleteType(sig, i);
      i += sub.length;
    } else if (ch === '(' || ch === '{') {
      const close = ch === '(' ? ')' : '}';
      let depth = 1;
      i++;
      while (i < sig.length && depth > 0) {
        if (sig[i] === ch) depth++;
        else if (sig[i] === close) depth--;
        i++;
      }
      if (depth !== 0) throw new Error(`Unclosed container signature: ${sig}`);
    } else {
      i++;
    }
    out.push(sig.slice(start, i));
  }
  return out;
}

function readOneCompleteType(sig: string, offset: number): string {
  const ch = sig[offset];
  if (ch === 'a') {
    return 'a' + readOneCompleteType(sig, offset + 1);
  }
  if (ch === '(' || ch === '{') {
    const close = ch === '(' ? ')' : '}';
    let depth = 1;
    let i = offset + 1;
    while (i < sig.length && depth > 0) {
      if (sig[i] === ch) depth++;
      else if (sig[i] === close) depth--;
      i++;
    }
    if (depth !== 0) throw new Error(`Unclosed container signature at ${offset}: ${sig}`);
    return sig.slice(offset, i);
  }
  return ch;
}

class DbusWriter {
  private chunks: Buffer[] = [];
  private offset = 0;

  get position(): number {
    return this.offset;
  }

  align(boundary: number): void {
    const rem = this.offset % boundary;
    if (rem !== 0) {
      const pad = boundary - rem;
      this.chunks.push(Buffer.alloc(pad));
      this.offset += pad;
    }
  }

  writeRaw(buf: Buffer): void {
    this.chunks.push(buf);
    this.offset += buf.length;
  }

  writeByte(v: number): void {
    const b = Buffer.allocUnsafe(1);
    b.writeUInt8(v & 0xff, 0);
    this.writeRaw(b);
  }

  writeUint32(v: number): void {
    this.align(4);
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.writeRaw(b);
  }

  writeInt32(v: number): void {
    this.align(4);
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(v | 0, 0);
    this.writeRaw(b);
  }

  writeString(s: string): void {
    const strBuf = Buffer.from(s, 'utf8');
    this.writeUint32(strBuf.length);
    this.writeRaw(strBuf);
    this.writeByte(0);
  }

  writeSignature(sig: string): void {
    const sigBuf = Buffer.from(sig, 'ascii');
    if (sigBuf.length > 255) throw new Error(`D-Bus signature too long: ${sig}`);
    this.writeByte(sigBuf.length);
    this.writeRaw(sigBuf);
    this.writeByte(0);
  }

  writeValue(sig: string, value: unknown): void {
    const ch = sig[0];
    switch (ch) {
      case 'y':
        this.writeByte(Number(value));
        return;
      case 'b':
        this.writeUint32(value ? 1 : 0);
        return;
      case 'n': {
        this.align(2);
        const b = Buffer.allocUnsafe(2);
        b.writeInt16LE(Number(value), 0);
        this.writeRaw(b);
        return;
      }
      case 'q': {
        this.align(2);
        const b = Buffer.allocUnsafe(2);
        b.writeUInt16LE(Number(value), 0);
        this.writeRaw(b);
        return;
      }
      case 'i':
        this.writeInt32(Number(value));
        return;
      case 'u':
      case 'h':
        this.writeUint32(Number(value));
        return;
      case 'x': {
        this.align(8);
        const b = Buffer.allocUnsafe(8);
        b.writeBigInt64LE(BigInt(value as bigint | number), 0);
        this.writeRaw(b);
        return;
      }
      case 't': {
        this.align(8);
        const b = Buffer.allocUnsafe(8);
        b.writeBigUInt64LE(BigInt(value as bigint | number), 0);
        this.writeRaw(b);
        return;
      }
      case 'd': {
        this.align(8);
        const b = Buffer.allocUnsafe(8);
        b.writeDoubleLE(Number(value), 0);
        this.writeRaw(b);
        return;
      }
      case 's':
      case 'o':
        this.writeString(String(value));
        return;
      case 'g':
        this.writeSignature(String(value));
        return;
      case 'v': {
        const variant = value as DbusVariant;
        this.writeSignature(variant.sig);
        this.writeValue(variant.sig, variant.value);
        return;
      }
      case 'a': {
        const elemSig = sig.slice(1);
        const elemAlign = alignmentForType(elemSig);
        this.align(4);
        const lenBuf = Buffer.allocUnsafe(4);
        lenBuf.writeUInt32LE(0, 0);
        this.writeRaw(lenBuf);
        // Per D-Bus spec, always align to element boundary even for empty arrays,
        // and the byte length excludes padding before the first element.
        this.align(elemAlign);
        const start = this.offset;

        if (elemSig === 'y' && Buffer.isBuffer(value)) {
          this.writeRaw(value);
        } else if (elemSig.startsWith('{') && !Array.isArray(value) && value && typeof value === 'object') {
          const innerTypes = splitCompleteTypes(elemSig.slice(1, -1));
          const keySig = innerTypes[0];
          const valSig = innerTypes[1];
          for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            this.align(8);
            this.writeValue(keySig, k);
            this.writeValue(valSig, v);
          }
        } else {
          const arr = value as unknown[];
          for (const item of arr) {
            this.writeValue(elemSig, item);
          }
        }

        const byteLen = this.offset - start;
        lenBuf.writeUInt32LE(byteLen >>> 0, 0);
        return;
      }
      case '(':
      case '{': {
        this.align(8);
        const innerTypes = splitCompleteTypes(sig.slice(1, -1));
        const tuple = value as unknown[];
        for (let i = 0; i < innerTypes.length; i++) {
          this.writeValue(innerTypes[i], tuple[i]);
        }
        return;
      }
      default:
        throw new Error(`Unsupported D-Bus write type: ${sig}`);
    }
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks, this.offset);
  }
}

class DbusReader {
  private buf: Buffer;
  private offset: number;
  private readonly le: boolean;

  constructor(buf: Buffer, le: boolean, startOffset = 0) {
    this.buf = buf;
    this.le = le;
    this.offset = startOffset;
  }

  get position(): number {
    return this.offset;
  }

  align(boundary: number): void {
    const rem = this.offset % boundary;
    if (rem !== 0) {
      this.offset += boundary - rem;
    }
  }

  readByte(): number {
    const v = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return v;
  }

  readUint16(): number {
    this.align(2);
    const v = this.le ? this.buf.readUInt16LE(this.offset) : this.buf.readUInt16BE(this.offset);
    this.offset += 2;
    return v;
  }

  readInt16(): number {
    this.align(2);
    const v = this.le ? this.buf.readInt16LE(this.offset) : this.buf.readInt16BE(this.offset);
    this.offset += 2;
    return v;
  }

  readUint32(): number {
    this.align(4);
    const v = this.le ? this.buf.readUInt32LE(this.offset) : this.buf.readUInt32BE(this.offset);
    this.offset += 4;
    return v;
  }

  readInt32(): number {
    this.align(4);
    const v = this.le ? this.buf.readInt32LE(this.offset) : this.buf.readInt32BE(this.offset);
    this.offset += 4;
    return v;
  }

  readUint64(): bigint {
    this.align(8);
    const v = this.le ? this.buf.readBigUInt64LE(this.offset) : this.buf.readBigUInt64BE(this.offset);
    this.offset += 8;
    return v;
  }

  readInt64(): bigint {
    this.align(8);
    const v = this.le ? this.buf.readBigInt64LE(this.offset) : this.buf.readBigInt64BE(this.offset);
    this.offset += 8;
    return v;
  }

  readDouble(): number {
    this.align(8);
    const v = this.le ? this.buf.readDoubleLE(this.offset) : this.buf.readDoubleBE(this.offset);
    this.offset += 8;
    return v;
  }

  readString(): string {
    const len = this.readUint32();
    const s = this.buf.toString('utf8', this.offset, this.offset + len);
    this.offset += len + 1; // skip NUL terminator
    return s;
  }

  readSignature(): string {
    const len = this.readByte();
    const s = this.buf.toString('ascii', this.offset, this.offset + len);
    this.offset += len + 1; // skip NUL terminator
    return s;
  }

  readValue(sig: string): unknown {
    const ch = sig[0];
    switch (ch) {
      case 'y':
        return this.readByte();
      case 'b':
        return this.readUint32() !== 0;
      case 'n':
        return this.readInt16();
      case 'q':
        return this.readUint16();
      case 'i':
        return this.readInt32();
      case 'u':
      case 'h':
        return this.readUint32();
      case 'x':
        return this.readInt64();
      case 't':
        return this.readUint64();
      case 'd':
        return this.readDouble();
      case 's':
      case 'o':
        return this.readString();
      case 'g':
        return this.readSignature();
      case 'v': {
        const innerSig = this.readSignature();
        return this.readValue(innerSig);
      }
      case 'a': {
        const elemSig = sig.slice(1);
        const elemAlign = alignmentForType(elemSig);
        const byteLen = this.readUint32();
        this.align(elemAlign);
        const end = this.offset + byteLen;
        if (elemSig === 'y') {
          const out = Buffer.from(this.buf.subarray(this.offset, end));
          this.offset = end;
          return out;
        }
        if (elemSig.startsWith('{')) {
          const innerTypes = splitCompleteTypes(elemSig.slice(1, -1));
          const keySig = innerTypes[0];
          const valSig = innerTypes[1];
          const dict: Record<string, unknown> = Object.create(null);
          while (this.offset < end) {
            this.align(8);
            const k = this.readValue(keySig);
            const v = this.readValue(valSig);
            dict[String(k)] = v;
          }
          this.offset = end;
          return dict;
        }
        const items: unknown[] = [];
        while (this.offset < end) {
          items.push(this.readValue(elemSig));
        }
        this.offset = end;
        return items;
      }
      case '(':
      case '{': {
        this.align(8);
        const innerTypes = splitCompleteTypes(sig.slice(1, -1));
        return innerTypes.map((t) => this.readValue(t));
      }
      default:
        throw new Error(`Unsupported D-Bus read type: ${sig}`);
    }
  }

  readTypes(sig: string): unknown[] {
    if (!sig) return [];
    return splitCompleteTypes(sig).map((t) => this.readValue(t));
  }
}

interface DbusMessage {
  type: number;
  flags: number;
  serial: number;
  path?: string;
  iface?: string;
  member?: string;
  errorName?: string;
  replySerial?: number;
  destination?: string;
  sender?: string;
  signature: string;
  body: unknown[];
}

function encodeMethodCall(opts: {
  serial: number;
  destination: string;
  path: string;
  iface: string;
  member: string;
  signature?: string;
  args?: unknown[];
}): Buffer {
  const sig = opts.signature || '';
  const bodyWriter = new DbusWriter();
  if (sig && opts.args) {
    const types = splitCompleteTypes(sig);
    for (let i = 0; i < types.length; i++) {
      bodyWriter.writeValue(types[i], opts.args[i]);
    }
  }
  const bodyBuf = bodyWriter.toBuffer();

  const fields: Array<[number, DbusVariant]> = [
    [HDR_PATH, { sig: 'o', value: opts.path }],
    [HDR_INTERFACE, { sig: 's', value: opts.iface }],
    [HDR_MEMBER, { sig: 's', value: opts.member }],
    [HDR_DESTINATION, { sig: 's', value: opts.destination }],
  ];
  if (sig) {
    fields.push([HDR_SIGNATURE, { sig: 'g', value: sig }]);
  }

  const writer = new DbusWriter();
  writer.writeByte(0x6c); // 'l' little-endian
  writer.writeByte(MSG_TYPE_METHOD_CALL);
  writer.writeByte(0); // flags
  writer.writeByte(1); // protocol version
  writer.writeUint32(bodyBuf.length);
  writer.writeUint32(opts.serial);
  writer.writeValue('a(yv)', fields);
  // Per D-Bus spec, pad entire header (fixed 16 bytes + header fields) to 8-byte boundary.
  writer.align(8);
  writer.writeRaw(bodyBuf);
  return writer.toBuffer();
}

function tryDecodeOneMessage(buf: Buffer): { message: DbusMessage; rest: Buffer } | null {
  if (buf.length < 16) return null;
  const endianByte = buf.readUInt8(0);
  const le = endianByte === 0x6c; // 'l'
  if (!le && endianByte !== 0x42) {
    throw new Error(`Invalid D-Bus message endian byte: 0x${endianByte.toString(16)}`);
  }

  const type = buf.readUInt8(1);
  const flags = buf.readUInt8(2);
  const bodyLen = le ? buf.readUInt32LE(4) : buf.readUInt32BE(4);
  const serial = le ? buf.readUInt32LE(8) : buf.readUInt32BE(8);
  const fieldsLen = le ? buf.readUInt32LE(12) : buf.readUInt32BE(12);

  const headerEndUnpadded = 16 + fieldsLen;
  const headerEnd = (headerEndUnpadded + 7) & ~7;
  const totalLen = headerEnd + bodyLen;

  if (buf.length < totalLen) return null;

  const headerReader = new DbusReader(buf, le, 12);
  const rawFields = headerReader.readValue('a(yv)') as Array<[number, unknown]>;

  const msg: DbusMessage = {
    type,
    flags,
    serial,
    signature: '',
    body: [],
  };

  for (const [code, val] of rawFields) {
    switch (code) {
      case HDR_PATH:
        msg.path = String(val);
        break;
      case HDR_INTERFACE:
        msg.iface = String(val);
        break;
      case HDR_MEMBER:
        msg.member = String(val);
        break;
      case HDR_ERROR_NAME:
        msg.errorName = String(val);
        break;
      case HDR_REPLY_SERIAL:
        msg.replySerial = Number(val);
        break;
      case HDR_DESTINATION:
        msg.destination = String(val);
        break;
      case HDR_SENDER:
        msg.sender = String(val);
        break;
      case HDR_SIGNATURE:
        msg.signature = String(val);
        break;
      default:
        break;
    }
  }

  if (msg.signature && bodyLen > 0) {
    const bodyReader = new DbusReader(buf, le, headerEnd);
    msg.body = bodyReader.readTypes(msg.signature);
  }

  return { message: msg, rest: buf.subarray(totalLen) };
}

class DbusConnection {
  private readonly socket: net.Socket;
  private buffer: Buffer = Buffer.alloc(0);
  private nextSerial = 1;
  private readonly pendingReplies = new Map<
    number,
    { resolve: (msg: DbusMessage) => void; reject: (err: Error) => void }
  >();
  private readonly bufferedSignals: DbusMessage[] = [];
  private readonly signalWaiters: Array<{
    predicate: (msg: DbusMessage) => boolean;
    resolve: (msg: DbusMessage) => void;
    reject: (err: Error) => void;
  }> = [];
  private closedError: Error | null = null;

  constructor(socket: net.Socket) {
    this.socket = socket;
  }

  attachMessageLoop(): void {
    this.socket.on('data', (chunk: Buffer) => this.onData(chunk));
    this.socket.on('error', (err) => this.failAll(new PortalUnavailableError(`D-Bus socket error: ${err.message}`)));
    this.socket.on('close', () => {
      this.failAll(new PortalUnavailableError('D-Bus connection closed before portal response.'));
    });
  }

  feedInitialBuffer(initial: Buffer): void {
    if (initial.length > 0) {
      this.onData(initial);
    }
  }

  private onData(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    try {
      while (true) {
        const decoded = tryDecodeOneMessage(this.buffer);
        if (!decoded) break;
        this.buffer = decoded.rest;
        this.dispatchMessage(decoded.message);
      }
    } catch (err) {
      this.failAll(
        new PortalUnavailableError(
          `Failed to decode D-Bus message: ${err instanceof Error ? err.message : String(err)}`
        )
      );
    }
  }

  private dispatchMessage(msg: DbusMessage): void {
    if ((msg.type === MSG_TYPE_METHOD_RETURN || msg.type === MSG_TYPE_ERROR) && typeof msg.replySerial === 'number') {
      const pending = this.pendingReplies.get(msg.replySerial);
      if (pending) {
        this.pendingReplies.delete(msg.replySerial);
        if (msg.type === MSG_TYPE_ERROR) {
          const detail = msg.body.length > 0 ? String(msg.body[0]) : msg.errorName || 'D-Bus error';
          pending.reject(
            new PortalUnavailableError(`${msg.errorName || 'DBusError'}: ${detail}`)
          );
        } else {
          pending.resolve(msg);
        }
      }
      return;
    }

    if (msg.type === MSG_TYPE_SIGNAL) {
      const idx = this.signalWaiters.findIndex((w) => w.predicate(msg));
      if (idx >= 0) {
        const [waiter] = this.signalWaiters.splice(idx, 1);
        waiter.resolve(msg);
      } else {
        // Buffer unmatched signals so a Response arriving before OpenFile's METHOD_RETURN isn't lost.
        this.bufferedSignals.push(msg);
        if (this.bufferedSignals.length > 32) this.bufferedSignals.shift();
      }
    }
  }

  private failAll(err: Error): void {
    if (this.closedError) return;
    this.closedError = err;
    for (const pending of this.pendingReplies.values()) {
      pending.reject(err);
    }
    this.pendingReplies.clear();
    for (const waiter of this.signalWaiters) {
      waiter.reject(err);
    }
    this.signalWaiters.length = 0;
  }

  call(
    opts: {
      destination: string;
      path: string;
      iface: string;
      member: string;
      signature?: string;
      args?: unknown[];
    },
    timeoutMs: number
  ): Promise<DbusMessage> {
    if (this.closedError) return Promise.reject(this.closedError);
    const serial = this.nextSerial++;
    const frame = encodeMethodCall({ serial, ...opts });
    return new Promise<DbusMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingReplies.delete(serial)) {
          reject(new PortalUnavailableError(`D-Bus call ${opts.iface}.${opts.member} timed out.`));
        }
      }, timeoutMs);

      this.pendingReplies.set(serial, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      this.socket.write(frame, (err) => {
        if (err) {
          clearTimeout(timer);
          if (this.pendingReplies.delete(serial)) {
            reject(new PortalUnavailableError(`D-Bus write failed: ${err.message}`));
          }
        }
      });
    });
  }

  waitForSignal(predicate: (msg: DbusMessage) => boolean, timeoutMs: number): Promise<DbusMessage> {
    const existingIdx = this.bufferedSignals.findIndex(predicate);
    if (existingIdx >= 0) {
      const [found] = this.bufferedSignals.splice(existingIdx, 1);
      return Promise.resolve(found);
    }
    if (this.closedError) return Promise.reject(this.closedError);

    return new Promise<DbusMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.signalWaiters.indexOf(waiter);
        if (i >= 0) this.signalWaiters.splice(i, 1);
        reject(new Error('Timed out waiting for XDG Desktop Portal file chooser response.'));
      }, timeoutMs);

      const waiter = {
        predicate,
        resolve: (msg: DbusMessage) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.signalWaiters.push(waiter);
    });
  }

  close(): void {
    try {
      this.socket.removeAllListeners();
      this.socket.on('error', () => {});
      this.socket.destroy();
    } catch {
      // ignore close errors
    }
  }
}

function connectUnixSocket(addr: DbusSocketAddress, timeoutMs: number): Promise<net.Socket> {
  return new Promise<net.Socket>((resolve, reject) => {
    const targetPath = addr.abstract ? `\0${addr.path}` : addr.path;
    const socket = net.createConnection(targetPath);
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new PortalUnavailableError(`Timed out connecting to D-Bus socket: ${addr.path}`));
    }, timeoutMs);

    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(socket);
    });

    socket.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(new PortalUnavailableError(`Could not connect to D-Bus socket ${addr.path}: ${err.message}`));
    });
  });
}

function authenticateExternal(socket: net.Socket, uid: number, timeoutMs: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    let acc: Buffer = Buffer.alloc(0);
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new PortalUnavailableError('D-Bus SASL EXTERNAL authentication timed out.'));
    }, timeoutMs);

    const onError = (err: Error) => {
      fail(new PortalUnavailableError(`D-Bus auth socket error: ${err.message}`));
    };

    const onClose = () => {
      fail(new PortalUnavailableError('D-Bus socket closed during authentication.'));
    };

    const onData = (chunk: Buffer) => {
      acc = acc.length === 0 ? chunk : Buffer.concat([acc, chunk]);
      const crlf = acc.indexOf('\r\n');
      if (crlf < 0) return;

      const line = acc.toString('utf8', 0, crlf);
      const rest = acc.subarray(crlf + 2);

      if (!line.startsWith('OK ')) {
        fail(new PortalUnavailableError(`D-Bus SASL EXTERNAL auth rejected: ${line}`));
        return;
      }

      settled = true;
      cleanup();
      // Do NOT negotiate unix fds; proceed straight to BEGIN.
      socket.write('BEGIN\r\n', (err) => {
        if (err) {
          reject(new PortalUnavailableError(`Failed to send D-Bus BEGIN: ${err.message}`));
          return;
        }
        resolve(rest);
      });
    };

    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);

    const hexUid = Buffer.from(String(uid), 'ascii').toString('hex');
    socket.write(`\0AUTH EXTERNAL ${hexUid}\r\n`, (err) => {
      if (err) {
        fail(new PortalUnavailableError(`Failed to send D-Bus AUTH EXTERNAL: ${err.message}`));
      }
    });
  });
}

function buildPortalFilters(extensions: string[]): Array<[string, Array<[number, string]>]> {
  const patterns: Array<[number, string]> = [];
  const seen = new Set<string>();
  for (const raw of extensions) {
    const ext = raw.replace(/^\./, '').trim().toLowerCase();
    if (!ext || !/^[a-z0-9]+$/.test(ext)) continue;
    for (const variant of [`*.${ext}`, `*.${ext.toUpperCase()}`]) {
      if (!seen.has(variant)) {
        seen.add(variant);
        patterns.push([0, variant]);
      }
    }
  }
  if (patterns.length === 0) return [];
  const label = `Matching files (${extensions.map((e) => `*.${e.replace(/^\./, '').toLowerCase()}`).join(', ')})`;
  return [
    [label, patterns],
    ['All files', [[0, '*']]],
  ];
}

function parseFileUris(rawUris: unknown): string[] {
  if (!Array.isArray(rawUris)) return [];
  const out: string[] = [];
  for (const entry of rawUris) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    try {
      if (entry.startsWith('file://')) {
        out.push(path.resolve(fileURLToPath(entry)));
      } else if (path.isAbsolute(entry)) {
        out.push(path.resolve(entry));
      }
    } catch {
      // ignore malformed URI entry
    }
  }
  return out;
}

/**
 * Opens a native file or folder chooser dialog via the XDG Desktop Portal
 * (`org.freedesktop.portal.FileChooser.OpenFile`) directly over session D-Bus.
 */
export async function pickViaXdgPortal(opts: XdgPortalPickOptions): Promise<XdgPortalPickResult> {
  const connectTimeoutMs = opts.connectTimeoutMs ?? 5_000;
  const responseTimeoutMs = opts.responseTimeoutMs ?? 600_000;
  const uid = opts.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 0);
  const env = opts.busAddress ? { ...process.env, DBUS_SESSION_BUS_ADDRESS: opts.busAddress } : process.env;
  const addresses = parseDbusSessionAddresses(env, uid);

  if (addresses.length === 0) {
    throw new PortalUnavailableError('No D-Bus session bus address found.');
  }

  let socket: net.Socket | null = null;
  let lastError: Error | null = null;
  for (const addr of addresses) {
    try {
      socket = await connectUnixSocket(addr, connectTimeoutMs);
      break;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (!socket) {
    throw new PortalUnavailableError(lastError?.message || 'Could not connect to D-Bus session bus.');
  }

  let conn: DbusConnection | null = null;
  try {
    const leftover = await authenticateExternal(socket, uid, connectTimeoutMs);
    conn = new DbusConnection(socket);
    conn.attachMessageLoop();
    conn.feedInitialBuffer(leftover);

    // 1. Register on the session bus and learn our unique sender name
    const helloReply = await conn.call(
      {
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        iface: 'org.freedesktop.DBus',
        member: 'Hello',
      },
      connectTimeoutMs
    );
    const uniqueName = String(helloReply.body[0] || '');
    if (!uniqueName) {
      throw new PortalUnavailableError('D-Bus Hello returned empty unique name.');
    }

    // 2. Subscribe to Request.Response BEFORE calling OpenFile to prevent any race condition
    const matchRule =
      "type='signal',sender='org.freedesktop.portal.Desktop',interface='org.freedesktop.portal.Request',member='Response'";
    await conn.call(
      {
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        iface: 'org.freedesktop.DBus',
        member: 'AddMatch',
        signature: 's',
        args: [matchRule],
      },
      connectTimeoutMs
    );

    // 3. Prepare handle token & OpenFile options
    const handleToken = `mise_maker_${crypto.randomBytes(6).toString('hex')}`;
    const senderSlug = uniqueName.replace(/^:/, '').replace(/\./g, '_');
    const predictedHandle = `/org/freedesktop/portal/desktop/request/${senderSlug}/${handleToken}`;

    const portalOptions: Record<string, DbusVariant> = {
      handle_token: { sig: 's', value: handleToken },
      directory: { sig: 'b', value: Boolean(opts.directory) },
      modal: { sig: 'b', value: true },
    };

    if (!opts.directory && opts.multiple) {
      portalOptions.multiple = { sig: 'b', value: true };
    }

    if (opts.defaultPath && opts.defaultPath.trim()) {
      const folderBuf = Buffer.concat([Buffer.from(opts.defaultPath, 'utf8'), Buffer.from([0])]);
      portalOptions.current_folder = { sig: 'ay', value: folderBuf };
    }

    if (!opts.directory && opts.extensions && opts.extensions.length > 0) {
      const filters = buildPortalFilters(opts.extensions);
      if (filters.length > 0) {
        portalOptions.filters = { sig: 'a(sa(us))', value: filters };
      }
    }

    // 4. Invoke OpenFile
    const openSentAt = Date.now();
    const openReply = await conn.call(
      {
        destination: 'org.freedesktop.portal.Desktop',
        path: '/org/freedesktop/portal/desktop',
        iface: 'org.freedesktop.portal.FileChooser',
        member: 'OpenFile',
        signature: 'ssa{sv}',
        args: ['', opts.prompt, portalOptions],
      },
      connectTimeoutMs
    );

    const actualHandle = String(openReply.body[0] || predictedHandle);

    // 5. Wait for matching Request.Response signal
    const responseSignal = await conn.waitForSignal(
      (msg) =>
        msg.iface === 'org.freedesktop.portal.Request' &&
        msg.member === 'Response' &&
        (msg.path === actualHandle || msg.path === predictedHandle),
      responseTimeoutMs
    );

    const responseCode = Number(responseSignal.body[0]);
    const results = (responseSignal.body[1] || {}) as Record<string, unknown>;

    if (responseCode === 0) {
      const paths = parseFileUris(results.uris);
      if (paths.length === 0) {
        return { ok: true, path: null, paths: [], cancelled: true };
      }
      return { ok: true, path: paths[0], paths, cancelled: false };
    }

    if (responseCode === 1) {
      return { ok: true, path: null, paths: [], cancelled: true };
    }

    // Response code 2 ("other" / failed) immediately after OpenFile indicates a missing/broken portal backend.
    if (Date.now() - openSentAt < 500) {
      throw new PortalUnavailableError(
        `XDG Desktop Portal FileChooser returned error code ${responseCode}.`
      );
    }

    return { ok: true, path: null, paths: [], cancelled: true };
  } finally {
    if (conn) {
      conn.close();
    } else {
      try {
        socket.removeAllListeners();
        socket.on('error', () => {});
        socket.destroy();
      } catch {
        // ignore
      }
    }
  }
}
