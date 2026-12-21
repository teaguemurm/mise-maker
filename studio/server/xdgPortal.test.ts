import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  parseDbusSessionAddresses,
  pickViaXdgPortal,
  PortalUnavailableError,
} from './xdgPortal.ts';

// Minimal D-Bus server-side encoder/decoder helpers for protocol round-trip tests.
function alignBuf(chunks: Buffer[], offset: { v: number }, boundary: number): void {
  const rem = offset.v % boundary;
  if (rem !== 0) {
    const pad = boundary - rem;
    chunks.push(Buffer.alloc(pad));
    offset.v += pad;
  }
}

function createServerWriter(le: boolean) {
  const chunks: Buffer[] = [];
  const offset = { v: 0 };

  const raw = (b: Buffer) => {
    chunks.push(b);
    offset.v += b.length;
  };
  const byte = (v: number) => {
    const b = Buffer.allocUnsafe(1);
    b.writeUInt8(v & 0xff, 0);
    raw(b);
  };
  const u32 = (v: number) => {
    alignBuf(chunks, offset, 4);
    const b = Buffer.allocUnsafe(4);
    if (le) b.writeUInt32LE(v >>> 0, 0);
    else b.writeUInt32BE(v >>> 0, 0);
    raw(b);
  };
  const str = (s: string) => {
    const sb = Buffer.from(s, 'utf8');
    u32(sb.length);
    raw(sb);
    byte(0);
  };
  const sig = (s: string) => {
    const sb = Buffer.from(s, 'ascii');
    byte(sb.length);
    raw(sb);
    byte(0);
  };
  const align = (boundary: number) => alignBuf(chunks, offset, boundary);

  return {
    raw,
    byte,
    u32,
    str,
    sig,
    align,
    pos: () => offset.v,
    build: () => Buffer.concat(chunks, offset.v),
  };
}

function buildDbusMessage(opts: {
  le?: boolean;
  type: number;
  serial: number;
  fields: Array<{ code: number; sig: string; write: (w: ReturnType<typeof createServerWriter>) => void }>;
  bodySig?: string;
  writeBody?: (w: ReturnType<typeof createServerWriter>) => void;
}): Buffer {
  const le = opts.le ?? true;
  const bw = createServerWriter(le);
  if (opts.writeBody) opts.writeBody(bw);
  const bodyBuf = bw.build();

  const w = createServerWriter(le);
  w.byte(le ? 0x6c : 0x42); // 'l' or 'B'
  w.byte(opts.type);
  w.byte(0);
  w.byte(1);
  w.u32(bodyBuf.length);
  w.u32(opts.serial);

  const allFields = [...opts.fields];
  if (opts.bodySig) {
    allFields.push({
      code: 8,
      sig: 'g',
      write: (fw) => fw.sig(opts.bodySig!),
    });
  }

  // Write a(yv) fields array
  const fw = createServerWriter(le);
  for (const f of allFields) {
    fw.align(8);
    fw.byte(f.code);
    fw.sig(f.sig);
    f.write(fw);
  }
  const fieldsBuf = fw.build();
  w.u32(fieldsBuf.length);
  w.align(8);
  w.raw(fieldsBuf);
  w.align(8);
  w.raw(bodyBuf);
  return w.build();
}

function readClientFrame(buf: Buffer): {
  serial: number;
  member: string;
  signature: string;
  body: Buffer;
  rest: Buffer;
} | null {
  if (buf.length < 16) return null;
  const bodyLen = buf.readUInt32LE(4);
  const serial = buf.readUInt32LE(8);
  const fieldsLen = buf.readUInt32LE(12);
  const headerEnd = (16 + fieldsLen + 7) & ~7;
  const totalLen = headerEnd + bodyLen;
  if (buf.length < totalLen) return null;

  // Extract header fields (all client messages are LE)
  let off = 16;
  const fieldsEnd = 16 + fieldsLen;
  let member = '';
  let signature = '';
  while (off < fieldsEnd) {
    off = (off + 7) & ~7;
    if (off >= fieldsEnd) break;
    const code = buf.readUInt8(off++);
    const sigLen = buf.readUInt8(off++);
    const vsig = buf.toString('ascii', off, off + sigLen);
    off += sigLen + 1;
    if (vsig === 's' || vsig === 'o') {
      off = (off + 3) & ~3;
      const len = buf.readUInt32LE(off);
      off += 4;
      const s = buf.toString('utf8', off, off + len);
      off += len + 1;
      if (code === 3) member = s;
    } else if (vsig === 'g') {
      const len = buf.readUInt8(off++);
      const g = buf.toString('ascii', off, off + len);
      off += len + 1;
      if (code === 8) signature = g;
    } else if (vsig === 'u') {
      off = (off + 3) & ~3;
      off += 4;
    }
  }

  return {
    serial,
    member,
    signature,
    body: Buffer.from(buf.subarray(headerEnd, totalLen)),
    rest: buf.subarray(totalLen),
  };
}

function parseOpenFileArgs(body: Buffer): {
  parentWindow: string;
  title: string;
  options: Record<string, unknown>;
} {
  let off = 0;
  const align = (b: number) => {
    const rem = off % b;
    if (rem !== 0) off += b - rem;
  };
  const readStr = () => {
    align(4);
    const len = body.readUInt32LE(off);
    off += 4;
    const s = body.toString('utf8', off, off + len);
    off += len + 1;
    return s;
  };
  const readSig = () => {
    const len = body.readUInt8(off++);
    const s = body.toString('ascii', off, off + len);
    off += len + 1;
    return s;
  };

  const parentWindow = readStr();
  const title = readStr();

  align(4);
  const dictLen = body.readUInt32LE(off);
  off += 4;
  align(8);
  const dictEnd = off + dictLen;
  const options: Record<string, unknown> = {};

  while (off < dictEnd) {
    align(8);
    const key = readStr();
    const vsig = readSig();
    if (vsig === 's') {
      options[key] = readStr();
    } else if (vsig === 'b') {
      align(4);
      options[key] = body.readUInt32LE(off) !== 0;
      off += 4;
    } else if (vsig === 'ay') {
      align(4);
      const len = body.readUInt32LE(off);
      off += 4;
      options[key] = Buffer.from(body.subarray(off, off + len));
      off += len;
    } else if (vsig === 'a(sa(us))') {
      align(4);
      const outerLen = body.readUInt32LE(off);
      off += 4;
      align(8);
      const outerEnd = off + outerLen;
      const filters: Array<[string, Array<[number, string]>]> = [];
      while (off < outerEnd) {
        align(8);
        const label = readStr();
        align(4);
        const innerLen = body.readUInt32LE(off);
        off += 4;
        align(8);
        const innerEnd = off + innerLen;
        const pats: Array<[number, string]> = [];
        while (off < innerEnd) {
          align(8);
          const ptype = body.readUInt32LE(off);
          off += 4;
          const pstr = readStr();
          pats.push([ptype, pstr]);
        }
        filters.push([label, pats]);
      }
      options[key] = filters;
    } else {
      throw new Error(`Unexpected OpenFile option signature in test parser: ${vsig}`);
    }
  }

  return { parentWindow, title, options };
}

async function startMockPortalServer(
  onOpenFile: (
    args: { parentWindow: string; title: string; options: Record<string, unknown> },
    send: (buf: Buffer) => void,
    requestHandle: string,
    openSerial: number
  ) => void
): Promise<{ busAddress: string; close: () => Promise<void> }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-dbus-test-'));
  const sockPath = path.join(dir, 'bus');

  const server = net.createServer((socket) => {
    let authed = false;
    let buf: Buffer = Buffer.alloc(0);
    let nextSerial = 100;

    socket.on('data', (chunk: Buffer) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);

      if (!authed) {
        const crlf = buf.indexOf('\r\n');
        if (crlf < 0) return;
        const line = buf.toString('utf8', 0, crlf);
        buf = buf.subarray(crlf + 2);
        if (line.includes('AUTH EXTERNAL')) {
          socket.write('OK 0123456789abcdef0123456789abcdef\r\n');
          return;
        }
        if (line === 'BEGIN') {
          authed = true;
          // Fall through in case a D-Bus message arrived in the same chunk
        }
      }

      while (authed) {
        const frame = readClientFrame(buf);
        if (!frame) break;
        buf = frame.rest;

        if (frame.member === 'Hello') {
          socket.write(
            buildDbusMessage({
              type: 2,
              serial: nextSerial++,
              fields: [{ code: 5, sig: 'u', write: (w) => w.u32(frame.serial) }],
              bodySig: 's',
              writeBody: (w) => w.str(':1.42'),
            })
          );
        } else if (frame.member === 'AddMatch') {
          socket.write(
            buildDbusMessage({
              type: 2,
              serial: nextSerial++,
              fields: [{ code: 5, sig: 'u', write: (w) => w.u32(frame.serial) }],
            })
          );
        } else if (frame.member === 'OpenFile') {
          const parsed = parseOpenFileArgs(frame.body);
          const token = String(parsed.options.handle_token || 'tok');
          const handle = `/org/freedesktop/portal/desktop/request/1_42/${token}`;
          onOpenFile(parsed, (b) => socket.write(b), handle, frame.serial);
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(sockPath, resolve));
  return {
    busAddress: `unix:path=${sockPath}`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function encodeResponseSignal(opts: {
  le?: boolean;
  handle: string;
  code: number;
  uris?: string[];
  extraKeys?: boolean;
}): Buffer {
  const le = opts.le ?? true;
  return buildDbusMessage({
    le,
    type: 4, // SIGNAL
    serial: 500,
    fields: [
      { code: 1, sig: 'o', write: (w) => w.str(opts.handle) },
      { code: 2, sig: 's', write: (w) => w.str('org.freedesktop.portal.Request') },
      { code: 3, sig: 's', write: (w) => w.str('Response') },
      { code: 7, sig: 's', write: (w) => w.str('org.freedesktop.portal.Desktop') },
    ],
    bodySig: 'ua{sv}',
    writeBody: (w) => {
      w.u32(opts.code);
      const dw = createServerWriter(le);
      if (opts.uris) {
        dw.align(8);
        dw.str('uris');
        dw.sig('as');
        const aw = createServerWriter(le);
        for (const u of opts.uris) aw.str(u);
        const ab = aw.build();
        dw.u32(ab.length);
        dw.raw(ab);
      }
      if (opts.extraKeys) {
        // writable: boolean
        dw.align(8);
        dw.str('writable');
        dw.sig('b');
        dw.u32(1);
        // current_filter: (sa(us))
        dw.align(8);
        dw.str('current_filter');
        dw.sig('(sa(us))');
        dw.align(8);
        dw.str('Matching files (*.zip)');
        const pw = createServerWriter(le);
        pw.align(8);
        pw.u32(0);
        pw.str('*.zip');
        const pb = pw.build();
        dw.u32(pb.length);
        dw.align(8);
        dw.raw(pb);
      }
      const db = dw.build();
      w.u32(db.length);
      w.align(8);
      w.raw(db);
    },
  });
}

describe('xdgPortal', () => {
  it('parses DBUS_SESSION_BUS_ADDRESS entries and falls back to XDG_RUNTIME_DIR', () => {
    const parsed = parseDbusSessionAddresses({
      DBUS_SESSION_BUS_ADDRESS: 'tcp:host=127.0.0.1;unix:path=/tmp/my%20bus;unix:abstract=/tmp/abs-bus',
    });
    assert.deepEqual(parsed, [
      { path: '/tmp/my bus' },
      { path: '/tmp/abs-bus', abstract: true },
    ]);

    const fallback = parseDbusSessionAddresses({ XDG_RUNTIME_DIR: '/run/user/1000' }, 1000);
    assert.deepEqual(fallback, [{ path: '/run/user/1000/bus' }]);

    const uidFallback = parseDbusSessionAddresses({}, 1001);
    assert.deepEqual(uidFallback, [{ path: '/run/user/1001/bus' }]);
  });

  it('picks a directory with NUL-terminated current_folder and decodes percent-encoded file:// URIs', async () => {
    let seenArgs: { title: string; options: Record<string, unknown> } | null = null;
    const mock = await startMockPortalServer((args, send, handle, openSerial) => {
      seenArgs = args;
      // METHOD_RETURN with request handle
      send(
        buildDbusMessage({
          type: 2,
          serial: 200,
          fields: [{ code: 5, sig: 'u', write: (w) => w.u32(openSerial) }],
          bodySig: 'o',
          writeBody: (w) => w.str(handle),
        })
      );
      // Response signal with percent-encoded space
      send(
        encodeResponseSignal({
          handle,
          code: 0,
          uris: ['file:///home/user/My%20Games/cinder-hop'],
        })
      );
    });

    try {
      const res = await pickViaXdgPortal({
        prompt: 'Select Game Folder',
        directory: true,
        defaultPath: '/home/user/Projects',
        busAddress: mock.busAddress,
      });

      assert.deepEqual(res, {
        ok: true,
        path: '/home/user/My Games/cinder-hop',
        paths: ['/home/user/My Games/cinder-hop'],
        cancelled: false,
      });
      assert.equal(seenArgs!.title, 'Select Game Folder');
      assert.equal(seenArgs!.options.directory, true);
      assert.equal(seenArgs!.options.modal, true);
      assert.equal(seenArgs!.options.multiple, undefined);
      assert.deepEqual(
        seenArgs!.options.current_folder,
        Buffer.concat([Buffer.from('/home/user/Projects', 'utf8'), Buffer.from([0])])
      );
    } finally {
      await mock.close();
    }
  });

  it('picks multiple files with filters and decodes extra variant keys and big-endian responses', async () => {
    let seenFilters: unknown = null;
    const mock = await startMockPortalServer((args, send, handle, openSerial) => {
      seenFilters = args.options.filters;
      assert.equal(args.options.multiple, true);
      assert.equal(args.options.directory, false);

      send(
        buildDbusMessage({
          le: false, // Big-endian reply!
          type: 2,
          serial: 201,
          fields: [{ code: 5, sig: 'u', write: (w) => w.u32(openSerial) }],
          bodySig: 'o',
          writeBody: (w) => w.str(handle),
        })
      );
      send(
        encodeResponseSignal({
          le: false, // Big-endian signal!
          handle,
          code: 0,
          uris: ['file:///tmp/pack-a.zip', 'file:///tmp/pack%20b.zip'],
          extraKeys: true,
        })
      );
    });

    try {
      const res = await pickViaXdgPortal({
        prompt: 'Select Asset Packs',
        directory: false,
        multiple: true,
        extensions: ['zip'],
        busAddress: mock.busAddress,
      });

      assert.deepEqual(res, {
        ok: true,
        path: '/tmp/pack-a.zip',
        paths: ['/tmp/pack-a.zip', '/tmp/pack b.zip'],
        cancelled: false,
      });
      assert.deepEqual(seenFilters, [
        ['Matching files (*.zip)', [[0, '*.zip'], [0, '*.ZIP']]],
        ['All files', [[0, '*']]],
      ]);
    } finally {
      await mock.close();
    }
  });

  it('handles user cancellation (response === 1) cleanly', async () => {
    const mock = await startMockPortalServer((_args, send, handle, openSerial) => {
      send(
        buildDbusMessage({
          type: 2,
          serial: 202,
          fields: [{ code: 5, sig: 'u', write: (w) => w.u32(openSerial) }],
          bodySig: 'o',
          writeBody: (w) => w.str(handle),
        })
      );
      send(encodeResponseSignal({ handle, code: 1 }));
    });

    try {
      const res = await pickViaXdgPortal({
        prompt: 'Select Folder',
        directory: true,
        busAddress: mock.busAddress,
      });
      assert.deepEqual(res, { ok: true, path: null, paths: [], cancelled: true });
    } finally {
      await mock.close();
    }
  });

  it('throws PortalUnavailableError on D-Bus ServiceUnknown error or missing socket', async () => {
    const mock = await startMockPortalServer((_args, send, _handle, openSerial) => {
      send(
        buildDbusMessage({
          type: 3, // ERROR
          serial: 203,
          fields: [
            { code: 4, sig: 's', write: (w) => w.str('org.freedesktop.DBus.Error.ServiceUnknown') },
            { code: 5, sig: 'u', write: (w) => w.u32(openSerial) },
          ],
          bodySig: 's',
          writeBody: (w) => w.str('The name org.freedesktop.portal.Desktop was not provided'),
        })
      );
    });

    try {
      await assert.rejects(
        () =>
          pickViaXdgPortal({
            prompt: 'Select Folder',
            directory: true,
            busAddress: mock.busAddress,
          }),
        (err: unknown) => err instanceof PortalUnavailableError && /ServiceUnknown/.test(err.message)
      );
    } finally {
      await mock.close();
    }

    await assert.rejects(
      () =>
        pickViaXdgPortal({
          prompt: 'Select Folder',
          directory: true,
          busAddress: 'unix:path=/tmp/definitely-does-not-exist-mise-dbus.sock',
          connectTimeoutMs: 500,
        }),
      (err: unknown) => err instanceof PortalUnavailableError
    );
  });
});
