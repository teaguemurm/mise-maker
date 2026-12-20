import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';
import { prepareDocs } from '../scripts/prepare-docs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_DOCS_DIR = path.resolve(__dirname, '../../docs');
const SITE_PAGES_DIR = path.resolve(__dirname, '../pages');

// Default to GitHub Pages project subpath; override with SITE_BASE=/ for custom domains
const base = process.env.SITE_BASE || '/mise-maker/';

function watchRepoDocsPlugin() {
  return {
    name: 'mise-maker-watch-repo-docs',
    configureServer(server) {
      server.watcher.add([REPO_DOCS_DIR, SITE_PAGES_DIR]);
      let debounceTimer: ReturnType<typeof setTimeout> | null = null;
      const refresh = (file: string) => {
        if (!file) return;
        const norm = path.resolve(file);
        if (norm.startsWith(REPO_DOCS_DIR) || norm.startsWith(SITE_PAGES_DIR)) {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            debounceTimer = null;
            prepareDocs();
          }, 150);
        }
      };
      server.watcher.on('change', refresh);
      server.watcher.on('add', refresh);
      server.watcher.on('unlink', refresh);
    },
  };
}

export default withMermaid(
  defineConfig({
    lang: 'en-US',
    title: 'Mise Maker',
    description:
      'A harness-agnostic, AI-extensible local game studio companion where coding agents propose, fix, and build custom tools over MCP — while only you approve what ships.',
    base,
    srcDir: './.generated-docs',
    cleanUrls: true,
    appearance: 'dark',
    lastUpdated: false,
    head: [
      ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}favicon.svg` }],
      ['meta', { name: 'theme-color', content: '#141312' }],
    ],

    themeConfig: {
      siteTitle: false,
      search: {
        provider: 'local',
        options: {
          detailedView: true,
        },
      },
      nav: [
        { text: 'Handbook', link: '/handbook/', activeMatch: '^/handbook/(getting-started/|index|$)' },
        { text: 'Tutorials', link: '/handbook/tutorials/', activeMatch: '^/handbook/tutorials/' },
        { text: 'Workspaces', link: '/handbook/workspaces/', activeMatch: '^/handbook/workspaces/' },
        { text: 'Architecture', link: '/handbook/architecture/system-overview', activeMatch: '^/handbook/architecture/' },
        { text: 'Engines', link: '/handbook/integrations/engines', activeMatch: '^/handbook/integrations/' },
        { text: 'MCP Reference', link: '/handbook/reference/mcp-reference', activeMatch: '^/handbook/reference/' },
      ],
      sidebar: {
        '/handbook/': [
          {
            text: 'Getting Started',
            items: [
              { text: 'Documentation Hub', link: '/handbook/' },
              { text: 'Mental Model & Core Loop', link: '/handbook/getting-started/mental-model' },
              { text: 'Setup & Daily Workflows', link: '/handbook/getting-started/setup-and-workflows' },
            ],
          },
          {
            text: 'Practical Tutorials',
            items: [
              { text: 'Tutorials Overview', link: '/handbook/tutorials/' },
              { text: '1. First Closed-Loop Fix', link: '/handbook/tutorials/01-first-closed-loop-fix' },
              { text: '2. Live 3D Scene & Pins', link: '/handbook/tutorials/02-live-3d-scene-and-pins' },
              { text: '3. Asset Triage & Overrides', link: '/handbook/tutorials/03-asset-triage-options-and-overrides' },
              { text: '4. Build a Custom Tab', link: '/handbook/tutorials/04-custom-tabs-with-agent-discovery' },
              { text: '5. Attach Existing Game', link: '/handbook/tutorials/05-attach-existing-game' },
            ],
          },
          {
            text: 'Workspaces',
            items: [
              { text: 'Workspaces Overview', link: '/handbook/workspaces/' },
              { text: 'Core Workspaces', link: '/handbook/workspaces/core-workspaces' },
              { text: 'Review Queue', link: '/handbook/workspaces/review-queue' },
              { text: 'Optional Starter Labs', link: '/handbook/workspaces/starter-labs' },
              { text: 'Per-Game Custom Tabs', link: '/handbook/workspaces/custom-tabs' },
            ],
          },
          {
            text: 'Under the Hood',
            items: [
              { text: 'System Overview', link: '/handbook/architecture/system-overview' },
              { text: 'Real-Time Sync & Live Bridge', link: '/handbook/architecture/realtime-and-live-bridge' },
              { text: 'Data Formats & Parity', link: '/handbook/architecture/data-and-parity' },
              { text: 'Review & Capture Engine', link: '/handbook/architecture/review-and-capture-engine' },
              { text: 'Custom Tabs Runtime', link: '/handbook/architecture/custom-tabs-runtime' },
              { text: 'Bundled MCP & Anti-Drift', link: '/handbook/architecture/mcp-and-anti-drift' },
              { text: 'Security & Trust Boundaries', link: '/handbook/architecture/security-and-boundaries' },
            ],
          },
          {
            text: 'Integrations',
            items: [
              { text: 'Game Engines & Stacks', link: '/handbook/integrations/engines' },
              { text: 'Coding Agents & Harnesses', link: '/handbook/integrations/agents' },
            ],
          },
          {
            text: 'Reference',
            items: [
              { text: 'Capabilities Registry', link: '/handbook/reference/capabilities' },
              { text: 'MCP Server Reference', link: '/handbook/reference/mcp-reference' },
              { text: 'Sidecar HTTP & SSE API', link: '/handbook/reference/api-routes' },
              { text: 'Config & File Contracts', link: '/handbook/reference/config-and-files' },
            ],
          },
        ],
      },
      outline: {
        level: [2, 3],
        label: 'On this page',
      },
      socialLinks: [{ icon: 'github', link: 'https://github.com/teaguemurm/mise-maker' }],
      editLink: {
        pattern: ({ filePath }) => {
          // Map .generated-docs/handbook/... back to real docs/... on GitHub
          const rel = filePath.replace(/^handbook\//, '');
          if (rel === 'index.md') {
            return 'https://github.com/teaguemurm/mise-maker/edit/main/docs/README.md';
          }
          if (rel.endsWith('/index.md')) {
            return `https://github.com/teaguemurm/mise-maker/edit/main/docs/${rel.slice(0, -'index.md'.length)}README.md`;
          }
          return `https://github.com/teaguemurm/mise-maker/edit/main/docs/${rel}`;
        },
        text: 'Edit this page on GitHub',
      },
      footer: {
        message:
          'Licensed under Apache-2.0. Your games stay yours. · <a href="https://docs.google.com/forms/d/e/1FAIpQLSdyEfu8ojGqiY-7Et391Xa8sRSsOhKgO9kxAJIdfEbLzSm9ng/viewform?usp=pp_url&amp;entry.2044351039=Website+%C2%B7+Footer" target="_blank" rel="noopener noreferrer">Send Feedback</a>',
        copyright: 'Mise Maker — Local Game Studio Companion',
      },
    },

    mermaid: {
      flowchart: {
        useMaxWidth: true,
        htmlLabels: true,
        curve: 'basis',
        nodeSpacing: 32,
        rankSpacing: 42,
        padding: 14,
      },
      sequence: {
        useMaxWidth: true,
        actorMargin: 32,
        boxMargin: 8,
        messageMargin: 30,
        bottomMarginAdj: 12,
        mirrorActors: true,
      },
      themeVariables: {
        fontFamily: 'IBM Plex Sans, -apple-system, BlinkMacSystemFont, sans-serif',
        fontSize: '13px',
      },
    },

    vite: {
      plugins: [watchRepoDocsPlugin()],
      optimizeDeps: {
        include: ['mermaid'],
      },
    },
  })
);
