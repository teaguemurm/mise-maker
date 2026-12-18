import { h } from 'vue';
import type { Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './style.css';
import MiseWordmark from './components/MiseWordmark.vue';
import MiseMascot from './components/MiseMascot.vue';
import LandingPage from './components/LandingPage.vue';
import HandbookQuickStart from './components/HandbookQuickStart.vue';
import FeedbackBar from './components/FeedbackBar.vue';

export default {
  extends: DefaultTheme,
  Layout() {
    return h(DefaultTheme.Layout, null, {
      'nav-bar-title-before': () => h(MiseWordmark),
      'doc-footer-before': () => h(FeedbackBar),
    });
  },
  enhanceApp({ app }) {
    app.component('MiseWordmark', MiseWordmark);
    app.component('MiseMascot', MiseMascot);
    app.component('LandingPage', LandingPage);
    app.component('HandbookQuickStart', HandbookQuickStart);
    app.component('FeedbackBar', FeedbackBar);
  },
} satisfies Theme;
