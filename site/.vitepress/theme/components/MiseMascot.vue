<script setup lang="ts">
import { computed, useId } from 'vue';

export type MiseMood = 'default' | 'live' | 'approve' | 'inspect' | 'redo' | 'wrap' | 'alarm';

const props = withDefaults(
  defineProps<{
    mood?: MiseMood;
    size?: number;
    title?: string;
  }>(),
  {
    mood: 'default',
    size: 36,
  }
);

const clipId = useId();

const borderStroke = computed(() => {
  switch (props.mood) {
    case 'approve':
      return 'rgba(82, 196, 125, 0.52)';
    case 'wrap':
      return 'rgba(78, 205, 196, 0.45)';
    case 'inspect':
      return 'rgba(244, 196, 48, 0.5)';
    case 'redo':
    case 'alarm':
      return 'rgba(230, 57, 70, 0.58)';
    default:
      return 'rgba(244, 239, 230, 0.16)';
  }
});

const bodyTransform = computed(() => {
  if (props.mood === 'redo') return 'translate(-5, 0) scale(0.94)';
  if (props.mood === 'wrap') return 'translate(-5, 0) scale(0.95)';
  if (props.mood === 'alarm') return 'translate(-2, 1) scale(0.96)';
  return undefined;
});
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 64 64"
    fill="none"
    :data-mise-mood="mood"
    :role="title ? 'img' : undefined"
    :aria-label="title"
    :aria-hidden="title ? undefined : true"
    style="display: block; flex-shrink: 0"
  >
    <title v-if="title">{{ title }}</title>
    <rect x="2" y="2" width="60" height="60" rx="14" fill="#1e1f24" :stroke="borderStroke" stroke-width="1.6" />
    <clipPath :id="clipId">
      <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="13.25" />
    </clipPath>

    <g :clip-path="`url(#${clipId})`">
      <circle v-if="mood === 'live'" cx="53" cy="12" r="4.5" fill="#e63946" />
      <polygon
        v-if="mood === 'approve'"
        points="52,9 54,14 59,13.5 55,17 56.8,22 52.2,19.2 48.5,22.2 49.4,17.4 45.5,14.2 50.4,14"
        fill="#f4c430"
      />
      <g v-if="mood === 'alarm'">
        <polygon points="52,9 56.5,9 55.2,21 53.3,21" fill="#e63946" />
        <circle cx="54.2" cy="25" r="2.2" fill="#e63946" />
      </g>

      <g :transform="bodyTransform">
        <!-- Director Jacket + Signal-Red Turtleneck -->
        <path d="M10 66 L15 48 L24 45 L39 45 L47 50 L50 66 Z" fill="#f4efe6" stroke="#141416" stroke-width="1.8" stroke-linejoin="round" />
        <path d="M24 45 L30.5 59 L38 46 Z" fill="#e63946" stroke="#141416" stroke-width="1.6" stroke-linejoin="round" />
        <path d="M20 47 L27 60 L21.5 58 L17.5 51.5 Z" fill="#f4efe6" stroke="#141416" stroke-width="1.3" stroke-linejoin="round" />
        <path d="M40 47 L34.5 60 L40 58 L43 51.5 Z" fill="#f4efe6" stroke="#141416" stroke-width="1.3" stroke-linejoin="round" />

        <!-- Back Ear -->
        <path d="M36 16 C39 8.5, 49.5 9.5, 48.5 18.5 C48 22.5, 44 25.5, 40 24.5 Z" fill="#ebe4d6" stroke="#141416" stroke-width="1.8" stroke-linejoin="round" />

        <!-- 3/4 Head & Snout -->
        <path
          d="M19 26 C20 18.5, 36 17.5, 42 24.5 C45 27.8, 49.5 30.5, 52.8 33.2 C54.2 34.5, 53.5 37.2, 50.8 38.2 C46.5 39.8, 42 42.2, 37 45.2 C30.5 48.5, 20.5 46.8, 18.5 38.5 C17 33.5, 18 29, 19 26 Z"
          fill="#f4efe6"
          stroke="#141416"
          stroke-width="1.8"
          stroke-linejoin="round"
        />

        <!-- Front Ear -->
        <path d="M22.5 25 C17 12, 5.5 16, 7.8 27.5 C9.2 34.2, 16 37.5, 21.8 34.5 Z" fill="#f4efe6" stroke="#141416" stroke-width="1.8" stroke-linejoin="round" />
        <path d="M18.5 27.5 C15.2 24.5, 12.2 26, 13.8 29.5 C15 31.8, 18 31.8, 19.5 30.2" stroke="#141416" stroke-width="1.6" stroke-linecap="round" fill="none" />

        <!-- Signal-Red Beret -->
        <g :transform="mood === 'alarm' ? 'rotate(-8 31 18)' : undefined">
          <path d="M29.5 12.8 L31 8.5" stroke="#e63946" stroke-width="2.6" stroke-linecap="round" />
          <path d="M18.5 19.8 C20.5 11.5, 36.5 9.5, 44.5 16.2 C46.2 17.8, 45 20.8, 41 21.4 C33.8 22.5, 22.5 23.2, 18.5 19.8 Z" fill="#e63946" stroke="#141416" stroke-width="1.8" stroke-linejoin="round" />
          <path d="M21.8 20.2 C29 19.2, 37 18.8, 43 19.6" stroke="#141416" stroke-width="1.2" fill="none" />
        </g>

        <!-- Mood Faces -->
        <g v-if="mood === 'default' || mood === 'live'">
          <ellipse cx="30.2" cy="30.8" rx="3.3" ry="3.6" fill="#ffffff" stroke="#141416" stroke-width="1.5" />
          <circle cx="31.6" cy="30.2" r="1.65" fill="#141416" />
          <circle cx="32.2" cy="29.4" r="0.6" fill="#ffffff" />
          <ellipse cx="39.8" cy="30.6" rx="2.9" ry="3.2" fill="#ffffff" stroke="#141416" stroke-width="1.5" />
          <circle cx="41.1" cy="30" r="1.5" fill="#141416" />
          <circle cx="41.6" cy="29.3" r="0.55" fill="#ffffff" />
          <path d="M26 25.4 Q29.8 22.8 33.8 25.2" stroke="#141416" stroke-width="1.7" stroke-linecap="round" fill="none" />
          <path d="M36.8 26.4 Q39.8 25.2 42.6 26.2" stroke="#141416" stroke-width="1.5" stroke-linecap="round" fill="none" />
          <path d="M37 39.8 C40 41.2, 44 40.4, 46.5 38.6" stroke="#141416" stroke-width="1.6" stroke-linecap="round" fill="none" />
        </g>

        <g v-else-if="mood === 'approve'">
          <path d="M27.5 31.2 C29.2 28.2, 33.2 28.2, 34.8 31.2" stroke="#141416" stroke-width="2.1" stroke-linecap="round" fill="none" />
          <path d="M37.2 30.8 C38.8 28, 42.2 28, 43.5 30.8" stroke="#141416" stroke-width="2.1" stroke-linecap="round" fill="none" />
          <path d="M36 40 C39.8 42.2, 44.2 41.2, 46.8 38.8" stroke="#141416" stroke-width="1.7" stroke-linecap="round" fill="none" />
        </g>

        <g v-else-if="mood === 'inspect'">
          <ellipse cx="42.5" cy="30.6" rx="2.1" ry="2.5" fill="#141416" />
          <circle cx="43.1" cy="29.8" r="0.75" fill="#ffffff" />
          <path d="M39.8 26.6 Q42.4 25.6 44.6 26.8" stroke="#141416" stroke-width="1.4" stroke-linecap="round" fill="none" />
          <path d="M38.5 40.4 Q41.5 39.8 44.5 40.6" stroke="#141416" stroke-width="1.5" stroke-linecap="round" fill="none" />
        </g>

        <g v-else-if="mood === 'redo'">
          <path d="M26 28.2 L32.5 31 L27 32.5" stroke="#141416" stroke-width="2" stroke-linecap="round" fill="none" />
          <path d="M40.5 27.8 L35.5 30.8 L40.5 32" stroke="#141416" stroke-width="2" stroke-linecap="round" fill="none" />
          <ellipse cx="41.5" cy="39" rx="3.2" ry="3.8" fill="#141416" />
          <ellipse cx="41.5" cy="40.8" rx="1.9" ry="1.5" fill="#e63946" />
        </g>

        <g v-else-if="mood === 'wrap'">
          <path d="M27.5 30.5 C29.2 32.5, 33 32.5, 34.6 30.5" stroke="#141416" stroke-width="2" stroke-linecap="round" fill="none" />
          <path d="M37.2 30.2 C38.8 32.2, 42.2 32.2, 43.5 30.2" stroke="#141416" stroke-width="2" stroke-linecap="round" fill="none" />
          <path d="M37 39.5 C40.5 41.2, 44 40.2, 46 38.6" stroke="#141416" stroke-width="1.6" stroke-linecap="round" fill="none" />
        </g>

        <!-- Signal-Red Cherry Nose -->
        <ellipse cx="52.4" cy="34.6" rx="3" ry="2.3" fill="#e63946" stroke="#141416" stroke-width="1.5" />
      </g>

      <!-- Inspect Loupe -->
      <g v-if="mood === 'inspect'">
        <line x1="25.8" y1="37.5" x2="22" y2="51.5" stroke="#4ecdc4" stroke-width="3.8" stroke-linecap="round" />
        <line x1="25.8" y1="37.5" x2="22" y2="51.5" stroke="#141416" stroke-width="1.2" stroke-linecap="round" />
        <circle cx="30" cy="31" r="7.8" fill="#d9f7f4" stroke="#4ecdc4" stroke-width="2.5" />
        <circle cx="30" cy="31" r="6.3" stroke="#141416" stroke-width="1.3" fill="none" />
        <ellipse cx="30.2" cy="31.1" rx="4.7" ry="5.1" fill="#ffffff" stroke="#141416" stroke-width="1.3" />
        <circle cx="31.2" cy="31.1" r="2.7" fill="#141416" />
        <circle cx="32.1" cy="29.8" r="1.1" fill="#ffffff" />
      </g>

      <!-- Redo Megaphone -->
      <g v-if="mood === 'redo'">
        <rect x="46" y="42" width="4" height="8" rx="1.2" fill="#141416" />
        <polygon points="40,38 57,28 58,48 40,43" fill="#f4c430" stroke="#141416" stroke-width="1.7" stroke-linejoin="round" />
        <ellipse cx="57.5" cy="38" rx="2.1" ry="9.6" fill="#141416" />
      </g>

      <!-- Wrap Espresso -->
      <g v-if="mood === 'wrap'">
        <path d="M44.5 43.5 C40 43.5, 40 50, 45 50" stroke="#f4efe6" stroke-width="2.2" fill="none" />
        <path d="M44.5 41 H58.5 L56.5 53.5 H46.5 Z" fill="#f4efe6" stroke="#141416" stroke-width="1.7" stroke-linejoin="round" />
        <ellipse cx="51.5" cy="41.2" rx="6.8" ry="1.8" fill="#5c3a21" stroke="#141416" stroke-width="1.4" />
        <path d="M49.5 37.5 C49 35.5, 51.2 34.5, 50.6 32.5 M54 37.5 C53.5 35.5, 55.6 34.5, 55 32.5" stroke="#f4c430" stroke-width="1.5" stroke-linecap="round" fill="none" />
      </g>
    </g>
  </svg>
</template>
