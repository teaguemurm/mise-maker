<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vitepress';
import { buildSiteFeedbackUrl, buildSiteGitHubIssueUrl } from '../../feedback';

const route = useRoute();
const feedbackUrl = computed(() => buildSiteFeedbackUrl(route.path));
const githubIssueUrl = computed(() => buildSiteGitHubIssueUrl(route.path));
</script>

<template>
  <div class="mise-feedback-bar" role="region" aria-label="Documentation feedback">
    <div class="mise-feedback-copy">
      <strong>Spotted a bug or confusing step?</strong>
      <span class="mise-feedback-note">No login required for quick feedback.</span>
    </div>
    <div class="mise-feedback-actions">
      <a
        :href="feedbackUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="mise-fb-btn mise-fb-btn-primary"
      >
        Send Feedback ↗
      </a>
      <a
        :href="githubIssueUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="mise-fb-btn mise-fb-btn-secondary"
      >
        GitHub Issue ↗
      </a>
    </div>
  </div>
</template>

<style scoped>
.mise-feedback-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
  margin-top: 28px;
  padding: 12px 16px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--booth-panel);
}

.mise-feedback-copy {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 8px;
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-primary);
}

.mise-feedback-note {
  font-size: 12.5px;
  color: var(--text-tertiary);
}

.mise-feedback-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.mise-fb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 6px 12px;
  border-radius: 6px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.2;
  text-decoration: none !important;
  white-space: nowrap;
  transition: background-color 120ms var(--ease-out), border-color 120ms var(--ease-out), transform 110ms var(--ease-out);
}

.mise-fb-btn:active {
  transform: scale(0.97);
}

.mise-fb-btn-primary {
  background: var(--accent);
  border: 1px solid var(--accent);
  color: var(--accent-ink) !important;
}

.mise-fb-btn-primary:hover {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.mise-fb-btn-secondary {
  background: var(--booth-elevated);
  border: 1px solid var(--border-strong);
  color: var(--text-primary) !important;
}

.mise-fb-btn-secondary:hover {
  background: var(--booth-hover);
}
</style>
