import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';

const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i;
const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i;
const LOOPBACK_URL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function assertSafeObjectKey(key: unknown, label = 'key'): string {
  const clean = typeof key === 'string' ? key.trim() : '';
  if (!clean || clean.includes('\0') || FORBIDDEN_OBJECT_KEYS.has(clean)) {
    throw Object.assign(new Error(`Invalid ${label}`), { statusCode: 400 });
  }
  return clean;
}

export const ALLOWED_LIVE_RPC_PREFIXES = ['mise/', 'bevy/query', 'bevy/get', 'bevy/list'] as const;

export function isAllowedLiveRpcMethod(method: string): boolean {
  const clean = String(method || '').trim();
  return ALLOWED_LIVE_RPC_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

function isValidOptionalPort(rawPort: string | undefined): boolean {
  if (!rawPort) return true;
  const num = Number(rawPort);
  return Number.isInteger(num) && num >= 1 && num <= 65535;
}

export function isAllowedLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const match = LOOPBACK_HOST_RE.exec(hostHeader.trim());
  if (!match) return false;
  return isValidOptionalPort(match[2]);
}

export function isAllowedLoopbackOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  const match = LOOPBACK_ORIGIN_RE.exec(originHeader.trim());
  if (!match) return false;
  return isValidOptionalPort(match[2]);
}

export function validateLoopbackRequest(
  req: http.IncomingMessage
): { ok: true } | { ok: false; statusCode: number; error: string } {
  const host = typeof req.headers.host === 'string' ? req.headers.host : undefined;
  if (!isAllowedLoopbackHost(host)) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Disallowed Host header (loopback hosts only)',
    };
  }

  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (typeof origin !== 'string' || !isAllowedLoopbackOrigin(origin)) {
      return {
        ok: false,
        statusCode: 403,
        error: 'Disallowed Origin header (loopback origins only)',
      };
    }
    return { ok: true };
  }

  const secFetchSite =
    typeof req.headers['sec-fetch-site'] === 'string'
      ? req.headers['sec-fetch-site'].trim().toLowerCase()
      : '';
  const method = (req.method || 'GET').toUpperCase();
  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
  } catch {
    return {
      ok: false,
      statusCode: 400,
      error: 'Invalid request URL',
    };
  }
  const isSensitiveGet = pathname === '/mcp' || pathname.startsWith('/api/');
  if (secFetchSite === 'cross-site' && (!SAFE_HTTP_METHODS.has(method) || isSensitiveGet)) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Cross-site request blocked',
    };
  }

  return { ok: true };
}

export function applyBaselineSecurityHeaders(res: http.ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
}

export function applyLocalhostCors(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts?: {
    methods?: string;
    headers?: string;
    exposeHeaders?: string;
  }
): void {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && isAllowedLoopbackOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', opts?.methods ?? 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      opts?.headers ?? 'Content-Type, X-Mise-Filename, X-Mise-Session, X-Mise-Meta, X-Mise-Project'
    );
    if (opts?.exposeHeaders) {
      res.setHeader('Access-Control-Expose-Headers', opts.exposeHeaders);
    }
  }
}

export function isJsonContentType(contentTypeHeader: string | string[] | undefined): boolean {
  const raw = Array.isArray(contentTypeHeader) ? contentTypeHeader[0] : contentTypeHeader;
  if (!raw || typeof raw !== 'string') return false;
  const media = raw.split(';')[0].trim().toLowerCase();
  return media === 'application/json' || (media.startsWith('application/') && media.endsWith('+json'));
}

export function assertJsonContentTypeIfBody(req: http.IncomingMessage, bodyByteLength: number): void {
  if (bodyByteLength <= 0) return;
  if (!isJsonContentType(req.headers['content-type'])) {
    throw Object.assign(new Error('Expected Content-Type: application/json'), {
      statusCode: 415,
    });
  }
}

export function validateLoopbackHttpUrl(rawUrl: string, fieldName = 'URL'): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw Object.assign(new Error(`Missing ${fieldName}`), { statusCode: 400 });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw Object.assign(new Error(`Invalid ${fieldName}: must be a valid loopback HTTP URL`), {
      statusCode: 400,
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Object.assign(new Error(`Invalid ${fieldName}: only http:// and https:// are allowed`), {
      statusCode: 400,
    });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error(`Invalid ${fieldName}: credentials in URL are not allowed`), {
      statusCode: 400,
    });
  }
  if (!LOOPBACK_URL_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    throw Object.assign(
      new Error(`Invalid ${fieldName}: only loopback hosts (127.0.0.1, localhost, [::1]) are allowed`),
      { statusCode: 400 }
    );
  }
  return trimmed;
}

export function sanitizePathSlug(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64);
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) {
    return fallback;
  }
  return cleaned;
}

export interface ResolveContainedPathOptions {
  label: string;
  mustExist?: boolean;
  allowRoot?: boolean;
  rejectSymlinkLeaf?: boolean;
  statusCode?: number;
}

function normalizeForContainment(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

export function isPathWithinRoot(
  candidate: string,
  resolvedRoot: string,
  allowRoot: boolean
): boolean {
  const normCandidate = normalizeForContainment(candidate);
  const normRoot = normalizeForContainment(resolvedRoot);
  if (normCandidate === normRoot) return allowRoot;
  const rootPrefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normCandidate.startsWith(rootPrefix);
}

/**
 * Resolves `rootDir` canonically even when `rootDir` itself does not yet exist on disk
 * (by canonicalizing its nearest existing ancestor and re-appending remaining segments).
 */
function canonicalizeRootDir(rootDir: string): string {
  const resolved = path.resolve(rootDir);
  if (fs.existsSync(resolved)) {
    return fs.realpathSync(resolved);
  }
  const suffixParts: string[] = [];
  let cur = resolved;
  while (true) {
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink() || fs.existsSync(cur)) {
        const realCur = fs.realpathSync(cur);
        return path.join(realCur, ...suffixParts.reverse());
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) return resolved;
    suffixParts.push(path.basename(cur));
    cur = parent;
  }
}

export function resolveContainedPath(
  rootDir: string,
  targetPath: string,
  opts: ResolveContainedPathOptions
): string {
  const raw = String(targetPath || '');
  if (!raw || raw.includes('\0')) {
    throw Object.assign(new Error(`Invalid ${opts.label}`), { statusCode: 400 });
  }
  const allowRoot = Boolean(opts.allowRoot);
  const denyStatus = opts.statusCode ?? 403;
  const resolvedRoot = canonicalizeRootDir(rootDir);
  const candidate = path.resolve(resolvedRoot, raw);

  if (!isPathWithinRoot(candidate, resolvedRoot, allowRoot)) {
    throw Object.assign(new Error(`Path traversal denied for ${opts.label}`), {
      statusCode: denyStatus,
    });
  }

  let leafStat: fs.Stats | null = null;
  try {
    leafStat = fs.lstatSync(candidate);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }

  if (leafStat) {
    if (opts.rejectSymlinkLeaf && leafStat.isSymbolicLink()) {
      throw Object.assign(new Error(`Symlink denied for ${opts.label}`), {
        statusCode: denyStatus,
      });
    }
    let realCandidate: string;
    try {
      realCandidate = fs.realpathSync(candidate);
    } catch {
      throw Object.assign(new Error(`Symlink escape denied for ${opts.label}`), {
        statusCode: denyStatus,
      });
    }
    if (!isPathWithinRoot(realCandidate, resolvedRoot, allowRoot)) {
      throw Object.assign(new Error(`Symlink escape denied for ${opts.label}`), {
        statusCode: denyStatus,
      });
    }
    return realCandidate;
  }

  if (opts.mustExist) {
    throw Object.assign(new Error(`${opts.label} not found`), { statusCode: 404 });
  }

  // Walk upward to the nearest existing ancestor (stopping at `resolvedRoot`) using lstatSync
  // so broken symlinks pointing outside `resolvedRoot` cannot slip past `existsSync`.
  let ancestor = path.dirname(candidate);
  while (isPathWithinRoot(ancestor, resolvedRoot, true)) {
    let ancStat: fs.Stats | null = null;
    try {
      ancStat = fs.lstatSync(ancestor);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
    }
    if (ancStat) {
      let realAncestor: string;
      try {
        realAncestor = fs.realpathSync(ancestor);
      } catch {
        throw Object.assign(new Error(`Symlink escape denied for ${opts.label}`), {
          statusCode: denyStatus,
        });
      }
      if (!isPathWithinRoot(realAncestor, resolvedRoot, true)) {
        throw Object.assign(new Error(`Symlink escape denied for ${opts.label}`), {
          statusCode: denyStatus,
        });
      }
      break;
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }

  return candidate;
}
