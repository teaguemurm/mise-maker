import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(SITE_ROOT, '..');
const DOCS_SRC = path.join(REPO_ROOT, 'docs');
const PAGES_SRC = path.join(SITE_ROOT, 'pages');
const OUT_DIR = path.join(SITE_ROOT, '.generated-docs');
const PUBLIC_DIR = path.join(OUT_DIR, 'public');

const GITHUB_REPO = 'https://github.com/teaguemurm/mise-maker';
const GITHUB_BRANCH = 'main';

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function copyDirRecursive(src, dst, filterFn = () => true) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, ent.name);
    const dstPath = path.join(dst, ent.name);
    if (!filterFn(srcPath, ent)) continue;
    if (ent.isDirectory()) {
      copyDirRecursive(srcPath, dstPath, filterFn);
    } else if (ent.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

const ALLOWED_HTML_TAGS = new Set([
  'a', 'b', 'br', 'code', 'details', 'div', 'em', 'hr', 'i', 'img', 'kbd',
  'li', 'ol', 'p', 'pre', 'span', 'strong', 'sub', 'summary', 'sup',
  'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
  'handbookquickstart', 'landingpage',
]);

function escapeNonHtmlPlaceholders(segment) {
  return segment.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9_-]*)([^>]*)>/g, (full, slash, tag, rest) => {
    if (ALLOWED_HTML_TAGS.has(tag.toLowerCase())) return full;
    // Escape prose placeholders like <tabId>, <slug>, <game-dir> so Vue SFC doesn't treat them as unclosed HTML tags
    return `&lt;${slash}${tag}${rest}&gt;`;
  });
}

function rewriteMarkdownLinks(markdown, sourceAbsPath) {
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  const rewrittenLines = lines.map((line) => {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        return line;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
        inFence = false;
        return line;
      }
    }
    if (inFence) return line;

    // Single-pass rewrite: match links (including [`code`](url)) BEFORE standalone inline code spans
    const tokenRe = /(!?\[(?:`[^`\n]+`|[^\]\n])*\])\(([^)\s]+)(\s+"[^"]*")?\)|(`[^`\n]+`)/g;
    let out = '';
    let lastIndex = 0;

    for (const match of line.matchAll(tokenRe)) {
      const idx = match.index ?? 0;
      if (idx > lastIndex) {
        out += escapeNonHtmlPlaceholders(line.slice(lastIndex, idx));
      }
      lastIndex = idx + match[0].length;

      // Standalone inline code span -> keep verbatim
      if (match[4]) {
        out += match[4];
        continue;
      }

      const [full, label, rawTarget, titlePart = ''] = match;
      const isImage = label.startsWith('!');
      if (
        rawTarget.startsWith('http://') ||
        rawTarget.startsWith('https://') ||
        rawTarget.startsWith('mailto:') ||
        rawTarget.startsWith('mise-maker://') ||
        rawTarget.startsWith('#') ||
        rawTarget.startsWith('/')
      ) {
        out += full;
        continue;
      }

      const hashIdx = rawTarget.indexOf('#');
      const pathPart = hashIdx >= 0 ? rawTarget.slice(0, hashIdx) : rawTarget;
      const anchorPart = hashIdx >= 0 ? rawTarget.slice(hashIdx) : '';
      if (!pathPart) {
        out += full;
        continue;
      }

      let decodedPath;
      try {
        decodedPath = decodeURIComponent(pathPart);
      } catch {
        out += full;
        continue;
      }
      const resolvedAbs = path.resolve(path.dirname(sourceAbsPath), decodedPath);
      const relFromRepo = toPosix(path.relative(REPO_ROOT, resolvedAbs));

      // 1. Images under docs/images/ -> VitePress public /images/
      if (relFromRepo.startsWith('docs/images/')) {
        const imgRel = relFromRepo.slice('docs/'.length);
        out += `${label}(/${imgRel}${titlePart})`;
        continue;
      }

      // 2. Handbook Markdown pages under docs/ (excluding docs/agent/)
      if (
        !isImage &&
        relFromRepo.startsWith('docs/') &&
        !relFromRepo.startsWith('docs/agent/') &&
        relFromRepo.endsWith('.md')
      ) {
        const sub = relFromRepo.slice('docs/'.length);
        let route;
        if (sub === 'README.md') {
          route = '/handbook/';
        } else if (sub.endsWith('/README.md')) {
          route = `/handbook/${sub.slice(0, -'README.md'.length)}`;
        } else {
          route = `/handbook/${sub.slice(0, -'.md'.length)}`;
        }
        out += `${label}(${route}${anchorPart}${titlePart})`;
        continue;
      }

      // 3. Any other repo path (studio/ source files, docs/agent/*, examples/*, LICENSE, etc.) -> GitHub URL
      const isDir = fs.existsSync(resolvedAbs) && fs.statSync(resolvedAbs).isDirectory();
      const ghMode = isDir ? 'tree' : 'blob';
      out += `${label}(${GITHUB_REPO}/${ghMode}/${GITHUB_BRANCH}/${relFromRepo}${anchorPart}${titlePart})`;
    }

    if (lastIndex < line.length) {
      out += escapeNonHtmlPlaceholders(line.slice(lastIndex));
    }
    return out;
  });

  return rewrittenLines.join('\n');
}

function enhanceHandbookHub(markdown) {
  // Turn the docs/agent/ MCP blockquote into a semantic Blueprint Teal callout
  // and inject the scannable "Where to Start" orientation component while keeping docs/README.md pure GFM.
  const upgraded = markdown.replace(
    /^> \*\*Looking for LLM \/ Coding-Agent contract prompts\?\*\* (.+)$/m,
    '<div class="mise-callout mise-callout-mcp">\n<div class="mise-callout-title">Agent &amp; MCP Contract Docs</div>\n\nLooking for machine-oriented coding-agent specs? $1\n\n</div>'
  );
  return upgraded.replace(
    /^## Documentation Map$/m,
    '<HandbookQuickStart />\n\n## Documentation Map'
  );
}

export function prepareDocs() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });

  // 1. Copy site landing / custom pages (e.g. index.md)
  copyDirRecursive(PAGES_SRC, OUT_DIR);

  // 2. Copy public static assets (real studio screenshots, authentic Sunstone Keep before/after pair, favicon)
  copyDirRecursive(path.join(DOCS_SRC, 'images'), path.join(PUBLIC_DIR, 'images'));
  copyDirRecursive(path.join(SITE_ROOT, 'assets'), path.join(PUBLIC_DIR, 'images'));

  const faviconSrc = path.join(REPO_ROOT, 'studio/public/favicon.svg');
  if (fs.existsSync(faviconSrc)) {
    fs.copyFileSync(faviconSrc, path.join(PUBLIC_DIR, 'favicon.svg'));
  }

  // 3. Walk docs/ (strictly excluding docs/agent/ and docs/images/) -> .generated-docs/handbook/
  const walkAndCopy = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const abs = path.join(dir, ent.name);
      const rel = toPosix(path.relative(DOCS_SRC, abs));
      if (rel === 'agent' || rel.startsWith('agent/') || rel === 'images' || rel.startsWith('images/')) {
        continue;
      }
      if (ent.isDirectory()) {
        walkAndCopy(abs);
      } else if (ent.isFile() && ent.name.endsWith('.md')) {
        const raw = fs.readFileSync(abs, 'utf-8');
        let content = rewriteMarkdownLinks(raw, abs);
        if (rel === 'README.md') {
          content = enhanceHandbookHub(content);
        }

        let targetRel = rel;
        if (rel === 'README.md') {
          targetRel = 'index.md';
        } else if (rel.endsWith('/README.md')) {
          targetRel = `${rel.slice(0, -'README.md'.length)}index.md`;
        }

        const outPath = path.join(OUT_DIR, 'handbook', targetRel);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, content, 'utf-8');
      }
    }
  };

  walkAndCopy(DOCS_SRC);
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(path.resolve(process.argv[1]));
    const b = fs.realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();
if (isMain) {
  prepareDocs();
  console.log('[mise-maker-site] Prepared handbook docs in site/.generated-docs');
}
