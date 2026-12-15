<script setup lang="ts">
import { withBase } from 'vitepress';

const cards = [
  {
    title: 'Mental Model & Core Loop',
    desc: 'Two-repo boundary, human-only approval gate, and the 5 bundled demos.',
    href: '/handbook/getting-started/mental-model',
  },
  {
    title: 'Setup & Daily Workflows',
    desc: 'Ports, Welcome Launcher boot, attaching games, and MCP vs. clipboard loops.',
    href: '/handbook/getting-started/setup-and-workflows',
  },
  {
    title: 'Core Workspaces & Custom Tabs',
    desc: 'Deep dive into Captures, World & Scene, Assets, Tuning, and .mise-maker/tabs.',
    href: '/handbook/workspaces/core-workspaces',
  },
  {
    title: 'Bundled MCP & Anti-Drift',
    desc: 'All 16 JSON-RPC tools, inline PNG crops, and single-source capability checks.',
    href: '/handbook/architecture/mcp-and-anti-drift',
  },
];
</script>

<template>
  <div class="hub-start-wrap">
    <h2 class="hub-start-heading">Where to Start</h2>
    <div class="hub-start-grid">
      <a v-for="card in cards" :key="card.href" :href="withBase(card.href)" class="hub-start-card">
        <div class="hub-start-title">{{ card.title }}</div>
        <div class="hub-start-desc">{{ card.desc }}</div>
      </a>
    </div>
  </div>
</template>

<style scoped>
.hub-start-wrap {
  margin: 24px 0 32px;
}

.hub-start-heading {
  margin: 0 0 12px !important;
  padding: 0 !important;
  border: none !important;
  font-size: 18px !important;
  font-weight: 700 !important;
  letter-spacing: -0.015em;
  color: var(--text-primary);
}

.hub-start-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.hub-start-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px;
  border-radius: 10px;
  background: var(--booth-elevated);
  box-shadow: var(--shadow-card);
  text-decoration: none !important;
  transition: background-color 120ms var(--ease-out), transform 110ms var(--ease-out);
}

.hub-start-card:hover {
  background: var(--booth-hover);
}

.hub-start-card:active {
  transform: scale(0.985);
}

.hub-start-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.hub-start-desc {
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-secondary);
}

@media (max-width: 640px) {
  .hub-start-grid {
    grid-template-columns: 1fr;
  }
}
</style>
