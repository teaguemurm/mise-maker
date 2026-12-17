import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { generateAllReferenceDocs } from '../../scripts/generate-docs.mts';
import { BUILTIN_TABS_META } from '../src/shared/capabilities.ts';
import { TOOL_ROOT } from './config.ts';
import { listAgentDocsOnDisk } from './mcpBackend.ts';

/**
 * Technical Documentation Anti-Drift Suite
 *
 * Ensures Mise Maker's technical handbook under docs/ stays permanently
 * synchronized as contributors and coding agents evolve the codebase:
 *   1. Auto-generated reference pages match live source code byte-for-byte.
 *   2. Every internal relative Markdown link and #heading anchor resolves.
 *   3. Every built-in workspace tab and bundled demo is documented.
 *   4. Human handbook docs remain strictly isolated from docs/agent/ MCP serving.
 */

function walkMarkdownFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkMarkdownFiles(full, out);
    } else if (ent.isFile() && ent.name.endsWith('.md')) {
      out.push(full);
    }
  }
  out.sort();
  return out;
}

function stripFencedCodeBlocks(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    const match = line.match(/^\s*(`{3,}|~{3,})/);
    if (match) {
      const marker = match[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
        inFence = false;
        continue;
      }
    }
    if (!inFence) {
      out.push(line);
    }
  }
  return out.join('\n');
}

function githubHeadingSlug(rawHeading: string): string {
  // Mirror GitHub Flavored Markdown (github-slugger) heading anchor generation:
  // unwrap inline code/links/emphasis while keeping literal underscores inside identifiers.
  const cleaned = rawHeading
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
    .replace(/(?<!\w)\*([^*]+)\*(?!\w)/g, '$1')
    .trim()
    .toLowerCase();
  return cleaned
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .replace(/\s+/g, '-');
}

function extractHeadingSlugs(markdown: string): Set<string> {
  const stripped = stripFencedCodeBlocks(markdown);
  const slugs = new Set<string>();
  const counts = new Map<string, number>();

  for (const line of stripped.split('\n')) {
    const m = line.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (!m) continue;
    const base = githubHeadingSlug(m[1]);
    if (!base) continue;
    const seen = counts.get(base) || 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

test('anti-drift: generated technical reference docs match live source code', async () => {
  const generated = await generateAllReferenceDocs();
  assert.ok(generated.length >= 3, 'Expected at least 3 generated reference docs');

  for (const doc of generated) {
    const absPath = path.join(TOOL_ROOT, doc.relPath);
    assert.ok(
      fs.existsSync(absPath),
      `Missing generated reference doc '${doc.relPath}'. Run \`npm run docs:generate\`.`
    );
    const onDisk = fs.readFileSync(absPath, 'utf-8');
    assert.equal(
      onDisk,
      doc.content,
      `Generated reference doc '${doc.relPath}' is out of date! Run \`npm run docs:generate\` and update any affected narrative pages in docs/.`
    );
  }
});

test('anti-drift: all relative Markdown links and #heading anchors resolve across docs/ and root .md files', () => {
  const files = [
    path.join(TOOL_ROOT, 'README.md'),
    path.join(TOOL_ROOT, 'ARCHITECTURE.md'),
    path.join(TOOL_ROOT, 'CONTRIBUTING.md'),
    path.join(TOOL_ROOT, 'ROADMAP.md'),
    path.join(TOOL_ROOT, 'SECURITY.md'),
    ...walkMarkdownFiles(path.join(TOOL_ROOT, 'docs')),
  ];

  const headingCache = new Map<string, Set<string>>();
  const getHeadings = (filePath: string): Set<string> => {
    let cached = headingCache.get(filePath);
    if (!cached) {
      cached = extractHeadingSlugs(fs.readFileSync(filePath, 'utf-8'));
      headingCache.set(filePath, cached);
    }
    return cached;
  };

  const broken: string[] = [];

  for (const filePath of files) {
    const relSource = path.relative(TOOL_ROOT, filePath);
    // Strip fenced code blocks and inline code spans before matching links
    const body = stripFencedCodeBlocks(fs.readFileSync(filePath, 'utf-8')).replace(/`[^`\n]+`/g, '');
    const linkRe = /(?<!!)\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

    for (const match of body.matchAll(linkRe)) {
      const rawTarget = match[1];
      if (
        rawTarget.startsWith('http://') ||
        rawTarget.startsWith('https://') ||
        rawTarget.startsWith('mailto:') ||
        rawTarget.startsWith('mise-maker://')
      ) {
        continue;
      }

      const [targetPathPart, anchorPart] = rawTarget.split('#');
      const resolvedTarget = targetPathPart
        ? path.resolve(path.dirname(filePath), decodeURIComponent(targetPathPart))
        : filePath;

      if (!fs.existsSync(resolvedTarget)) {
        broken.push(`${relSource} -> (${rawTarget}) [missing file: ${path.relative(TOOL_ROOT, resolvedTarget)}]`);
        continue;
      }

      if (anchorPart && resolvedTarget.endsWith('.md')) {
        // Ignore GitHub line-number anchors (e.g. #L123)
        if (/^L\d+(-L\d+)?$/.test(anchorPart)) continue;
        const headings = getHeadings(resolvedTarget);
        const normalizedAnchor = decodeURIComponent(anchorPart).toLowerCase();
        if (!headings.has(normalizedAnchor)) {
          broken.push(
            `${relSource} -> (${rawTarget}) [missing heading anchor '#${anchorPart}' in ${path.relative(TOOL_ROOT, resolvedTarget)}]`
          );
        }
      }
    }
  }

  assert.deepEqual(broken, [], `Found broken internal documentation links:\n${broken.join('\n')}`);
});

test('anti-drift: every built-in workspace tab in BUILTIN_TABS_META is documented in docs/workspaces/', () => {
  const coreDoc = fs.readFileSync(path.join(TOOL_ROOT, 'docs', 'workspaces', 'core-workspaces.md'), 'utf-8');
  const labsDoc = fs.readFileSync(path.join(TOOL_ROOT, 'docs', 'workspaces', 'starter-labs.md'), 'utf-8');

  for (const tab of BUILTIN_TABS_META) {
    const targetDoc = tab.tier === 'core' ? coreDoc : labsDoc;
    const targetName = tab.tier === 'core' ? 'docs/workspaces/core-workspaces.md' : 'docs/workspaces/starter-labs.md';
    assert.ok(
      targetDoc.includes(`\`${tab.id}\``) && targetDoc.includes(tab.label),
      `Built-in ${tab.tier} tab '${tab.id}' (${tab.label}) must be documented in ${targetName}`
    );
  }
});

test('anti-drift: every bundled demo under examples/ is documented in docs/getting-started/mental-model.md', () => {
  const examplesRoot = path.join(TOOL_ROOT, 'examples');
  const mentalModel = fs.readFileSync(
    path.join(TOOL_ROOT, 'docs', 'getting-started', 'mental-model.md'),
    'utf-8'
  );

  const demoDirs = fs
    .readdirSync(examplesRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(examplesRoot, d.name, 'studio.config.json')))
    .map((d) => d.name)
    .sort();

  assert.ok(demoDirs.length > 0, 'Expected bundled demos under examples/');
  for (const demo of demoDirs) {
    assert.ok(
      mentalModel.includes(`\`${demo}\``),
      `Bundled demo 'examples/${demo}' is missing from docs/getting-started/mental-model.md`
    );
  }
});

test('anti-drift: human technical handbook stays isolated from docs/agent/ MCP serving', () => {
  const agentDocs = listAgentDocsOnDisk(TOOL_ROOT);
  assert.ok(agentDocs.length > 0, 'Expected agent docs under docs/agent/');
  for (const file of agentDocs) {
    assert.ok(!file.includes('/'), `Unexpected nested path in listAgentDocsOnDisk: ${file}`);
    assert.ok(
      fs.existsSync(path.join(TOOL_ROOT, 'docs', 'agent', file)),
      `Agent doc '${file}' must reside strictly inside docs/agent/`
    );
  }
  assert.ok(!agentDocs.includes('README.md'), 'docs/README.md must never leak into docs/agent/ MCP resources');
});

test('repo hygiene: tracked text files must not leak personal home-directory paths', () => {
  let tracked: string[] = [];
  try {
    tracked = execFileSync('git', ['ls-files'], { cwd: TOOL_ROOT, encoding: 'utf-8' })
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    return;
  }

  const TEXT_EXTS = new Set([
    '.md', '.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs',
    '.json', '.yml', '.yaml', '.toml', '.ron', '.sh', '.css', '.html', '.rs', '.cs',
  ]);
  const PLACEHOLDER_USERS = new Set(['user', 'username', 'yourname', 'alice', 'bob', 'runner']);
  const HOME_PATH_RE = /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)([A-Za-z0-9_][A-Za-z0-9._-]*)[\\/]/g;
  const leaks: string[] = [];

  for (const rel of tracked) {
    if (rel === 'studio/server/docsSync.test.ts') continue;
    if (rel.endsWith('package-lock.json') || rel.endsWith('Cargo.lock')) continue;
    if (!TEXT_EXTS.has(path.extname(rel).toLowerCase())) continue;

    const abs = path.join(TOOL_ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const lines = fs.readFileSync(abs, 'utf-8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      for (const match of lines[i].matchAll(HOME_PATH_RE)) {
        const user = match[1].toLowerCase();
        if (PLACEHOLDER_USERS.has(user)) continue;
        leaks.push(`${rel}:${i + 1} -> ${match[0]}`);
      }
    }
  }

  assert.deepEqual(leaks, [], `Found personal home-directory paths in tracked files:\n${leaks.join('\n')}`);
});
