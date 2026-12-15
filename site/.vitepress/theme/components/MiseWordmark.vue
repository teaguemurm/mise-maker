<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{
    size?: 'nav' | 'editorial' | 'hero';
    showMaker?: boolean;
  }>(),
  {
    size: 'nav',
    showMaker: true,
  }
);

const svgWidth = computed(() => (props.size === 'hero' ? 96 : props.size === 'editorial' ? 78 : 52));
const svgHeight = computed(() => (props.size === 'hero' ? 40 : props.size === 'editorial' ? 34 : 22));
</script>

<template>
  <span class="mise-wordmark" :data-size="size">
    <svg
      :width="svgWidth"
      :height="svgHeight"
      viewBox="0 0 102 44"
      fill="none"
      aria-label="Mise"
      class="mise-wordmark-svg"
    >
      <g fill="var(--text-primary)">
        <!-- M -->
        <path
          d="M1.5 41.5 L3.2 38.6 C5.4 38.4 6.6 37.2 7.5 33.4 L12.4 13.8 C13 11.4 12.2 10.4 9.8 10.2 L10.6 7.4 L19.8 7.4 L23.4 30.8 L36.6 7.4 L45.6 7.4 L44.8 10.2 C42.4 10.5 41.5 11.6 40.7 14.8 L36 33.8 C35.3 36.8 36 38.2 38.6 38.6 L37.8 41.5 L26.2 41.5 L27 38.6 C29.5 38.3 30.6 37 31.3 33.8 L35.2 18.2 L22.2 41.5 L19.2 41.5 L15.5 18.4 L11.4 34.2 C10.7 37.1 11.6 38.3 14.2 38.6 L13.4 41.5 Z"
        />
        <!-- i (dotless stem crowned by the tilted beret) -->
        <path
          d="M44.2 41.5 C42.2 41.5 41 40.1 41.7 37.2 L45.2 23.4 C45.6 21.7 45 21 43.2 20.8 L43.8 18.5 L52.2 17.6 L47.6 36 C47.2 37.5 47.6 38.2 48.8 38.2 C49.9 38.2 51.1 37.2 52.3 35.4 L54.1 36.8 C51.9 40 48.2 41.5 44.2 41.5 Z"
        />
        <!-- s -->
        <path
          d="M62.4 41.8 C58.6 41.8 55.6 40.7 54.4 39.2 L56.4 33.4 L59 33.8 C59.3 37.1 61.1 39 64 39 C66.6 39 68.5 37.6 68.9 35.6 C69.3 33.8 68 32.6 64.9 31.4 C60.5 29.7 58.1 27.6 58.9 23.9 C59.8 19.6 63.8 17.4 68.8 17.4 C72.1 17.4 74.6 18.4 76 19.7 L74.2 25 L71.7 24.6 C71.5 21.8 69.9 20.2 67.6 20.2 C65.3 20.2 63.8 21.3 63.5 23 C63.2 24.6 64.4 25.7 67.5 26.9 C72.2 28.7 74.6 30.8 73.7 34.8 C72.7 39.3 68.4 41.8 62.4 41.8 Z"
        />
        <!-- e -->
        <path
          fill-rule="evenodd"
          d="M86.2 41.8 C79.8 41.8 76.2 37.7 77.7 30.8 C79.3 23.3 85.4 17.4 92.4 17.4 C97 17.4 99.6 19.8 98.7 23.6 C97.7 28 92.4 30.6 83.2 31.5 C82.4 35.8 84.5 38.2 88.2 38.2 C91.1 38.2 93.4 36.9 95.6 34.5 L97.5 36.3 C94.6 39.9 90.8 41.8 86.2 41.8 Z M91.2 20.2 C87.8 20.2 84.7 23.7 83.7 28.8 C89.9 28.1 93.3 26.1 93.9 23.3 C94.3 21.4 93.2 20.2 91.2 20.2 Z"
        />
      </g>
      <!-- Signal-red tilted beret over i -->
      <path d="M44.2 12.6 C45.8 7.6 55.6 7 59.4 11.4 C55.6 13.8 47.6 14.3 44.2 12.6 Z" fill="var(--status-redo)" />
      <path d="M51.4 8.3 L52.4 5.5" stroke="var(--status-redo)" stroke-width="2" stroke-linecap="round" />
    </svg>
    <span v-if="showMaker" class="mise-wordmark-maker">MAKER</span>
  </span>
</template>

<style scoped>
.mise-wordmark {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}

.mise-wordmark-svg {
  display: block;
  flex-shrink: 0;
  overflow: visible;
}

.mise-wordmark-maker {
  font-family: var(--vp-font-family-base);
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.16em;
  color: var(--accent-text);
  line-height: 1;
  transform: translateY(-1px);
}

.mise-wordmark[data-size='hero'] {
  gap: 10px;
}

.mise-wordmark[data-size='hero'] .mise-wordmark-maker {
  font-size: 20px;
  letter-spacing: 0.19em;
  transform: translateY(-3px);
}
</style>
