/**
 * Game-agnostic browser capture & popup runtime served by Mise Maker sidecar at
 * `GET /api/bridge/browser.js`.
 *
 * Works across any web game (Three.js, Phaser, React/DOM+Canvas, Pixi, Babylon, custom)
 * with zero third-party dependencies:
 * - Captures the freshly rendered WebGL/2D `<canvas>` composited with all visible HTML/CSS
 *   DOM HUD overlays by default (`includeUi: true`), while automatically excluding Mise Maker's
 *   own popup overlay (`[data-mise-overlay="true"]`).
 * - Displays an isolated Shadow DOM "Capture saved" popup with mini preview thumbnail after
 *   each screenshot, without interfering with game CSS or input.
 */

export function buildBrowserBridgeScript(): string {
  return `// Mise Maker Game-Agnostic Browser Capture & Popup Runtime
// Served live by Mise Maker sidecar at /api/bridge/browser.js

const OVERLAY_ROOT_ID = '__mise_capture_overlay_root__';
const fontDataUrlCache = new Map();

function cssSelectorForEl(el) {
  if (!el || !el.tagName) return '';
  if (el.id) return '#' + el.id;
  const dataUi = el.getAttribute('data-ui') || el.getAttribute('data-testid') || el.getAttribute('role');
  const tag = String(el.tagName).toLowerCase();
  if (dataUi) {
    const attr = el.hasAttribute('data-ui') ? 'data-ui' : el.hasAttribute('data-testid') ? 'data-testid' : 'role';
    return tag + '[' + attr + '="' + String(dataUi).slice(0, 40) + '"]';
  }
  const cls = typeof el.className === 'string'
    ? el.className.trim().split(/\\s+/).filter((c) => c && c.length < 32).slice(0, 2)
    : [];
  if (cls.length > 0) return tag + '.' + cls.join('.');
  return tag;
}

/**
 * Collects visible DOM/UI HUD element boxes (normalized 0..1) so crop annotations
 * can tell coding agents the exact DOM element(s) intersecting a bug report.
 */
function collectVisibleUiElements(primaryCanvas, vw, vh) {
  if (typeof document === 'undefined' || !document.body || vw <= 0 || vh <= 0) return [];
  const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META', 'TEMPLATE', 'CANVAS', 'HTML', 'BODY', 'BR', 'HR']);
  const hits = [];
  const all = document.body.querySelectorAll('*');
  for (let i = 0; i < all.length && hits.length < 40; i++) {
    const el = all[i];
    if (!(el instanceof Element)) continue;
    const tag = String(el.tagName || '').toUpperCase();
    if (skipTags.has(tag)) continue;
    if (el.getAttribute('data-mise-overlay') === 'true' || el.closest('[data-mise-overlay="true"]')) continue;
    if (primaryCanvas && el.contains(primaryCanvas)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) continue;
    if (r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) continue;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') <= 0.05) continue;
    const hasSemanticAttr = Boolean(el.id || el.hasAttribute('data-ui') || el.hasAttribute('data-testid') || el.hasAttribute('role'));
    const hasBg = st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)' && st.backgroundColor !== 'transparent';
    const hasDirectText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0);
    if (!hasSemanticAttr && !hasDirectText && !hasBg) continue;
    const areaFrac = (r.width * r.height) / (vw * vh);
    if (areaFrac > 0.78 && !hasSemanticAttr) continue;
    const c01 = (v) => Math.max(0, Math.min(1, Math.round(v * 10000) / 10000));
    const textSample = (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 64);
    hits.push({
      selector: cssSelectorForEl(el),
      tag: tag.toLowerCase(),
      rect: {
        x: c01(r.left / vw),
        y: c01(r.top / vh),
        w: c01(Math.min(vw, r.right) / vw - Math.max(0, r.left) / vw),
        h: c01(Math.min(vh, r.bottom) / vh - Math.max(0, r.top) / vh),
      },
      ...(textSample ? { text: textSample } : {}),
      ...(st.zIndex && st.zIndex !== 'auto' ? { zIndex: String(st.zIndex) } : {}),
      ...(st.fontSize ? { fontSize: String(st.fontSize) } : {}),
    });
  }
  return hits;
}

async function inlineCssFonts(cssText) {
  if (!cssText || !cssText.includes('@font-face')) return cssText;
  const urlRe = /url\\((['"]?)([^'")]+\\.(?:woff2|woff|ttf|otf)(?:\\?[^'")]*)?)\\1\\)/gi;
  const urls = new Set();
  let m;
  while ((m = urlRe.exec(cssText)) !== null) {
    const raw = m[2].trim();
    if (!raw.startsWith('data:') && !raw.startsWith('blob:')) urls.add(raw);
  }
  if (urls.size === 0) return cssText;
  await Promise.all(
    Array.from(urls).slice(0, 8).map(async (u) => {
      if (fontDataUrlCache.has(u)) return;
      try {
        const resolved = new URL(u, window.location.href);
        if (resolved.origin !== window.location.origin) {
          fontDataUrlCache.set(u, null);
          return;
        }
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ctrl ? window.setTimeout(() => ctrl.abort(), 500) : null;
        const resp = await fetch(resolved.href, ctrl ? { signal: ctrl.signal } : undefined);
        if (timer !== null) window.clearTimeout(timer);
        if (!resp.ok) {
          fontDataUrlCache.set(u, null);
          return;
        }
        const blob = await resp.blob();
        const dataUrl = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
        fontDataUrlCache.set(u, dataUrl);
      } catch {
        fontDataUrlCache.set(u, null);
      }
    })
  );
  return cssText.replace(urlRe, (full, _q, rawUrl) => {
    const cached = fontDataUrlCache.get(String(rawUrl).trim());
    return cached ? 'url("' + cached + '")' : full;
  });
}

function collectCssCustomProperties(el) {
  try {
    const st = window.getComputedStyle(el);
    const parts = [];
    for (let i = 0; i < st.length; i++) {
      const prop = st[i];
      if (prop && prop.startsWith('--')) {
        const val = st.getPropertyValue(prop);
        if (val) parts.push(prop + ':' + val.trim());
      }
    }
    return parts.join(';');
  } catch {
    return '';
  }
}

function escapeAttr(val) {
  return String(val || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function stripInvalidXmlChars(val) {
  return String(val || '').replace(/[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\uFFFE\\uFFFF]/g, '');
}

function loadDataUrlImage(dataUrl) {
  if (!dataUrl) return Promise.resolve(null);
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = dataUrl;
  });
}

function resolveDefaultCanvas(explicitCanvas) {
  if (explicitCanvas && typeof explicitCanvas.toDataURL === 'function') return explicitCanvas;
  const canvases = Array.from(document.querySelectorAll('canvas'));
  if (canvases.length === 0) return null;
  let best = canvases[0];
  let bestArea = 0;
  for (const c of canvases) {
    const r = c.getBoundingClientRect();
    const area = Math.max(0, r.width) * Math.max(0, r.height);
    if (area >= bestArea) {
      bestArea = area;
      best = c;
    }
  }
  return best;
}

function collectDocumentCss() {
  const chunks = [];
  try {
    for (const sheet of Array.from(document.styleSheets || [])) {
      try {
        const rules = sheet.cssRules;
        if (!rules) continue;
        for (const rule of Array.from(rules)) {
          chunks.push(rule.cssText);
        }
      } catch {
        // Cross-origin stylesheet — skip cleanly
      }
    }
  } catch {
    // ignore stylesheet errors
  }
  if (chunks.length === 0) {
    for (const styleEl of Array.from(document.querySelectorAll('style'))) {
      if (styleEl.textContent) chunks.push(styleEl.textContent);
    }
  }
  return chunks.join('\\n');
}

function hasVisibleDomUi(primaryCanvas) {
  if (!document.body) return false;
  const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META', 'TEMPLATE']);
  const walk = (node) => {
    for (const child of Array.from(node.children || [])) {
      if (!(child instanceof Element)) continue;
      const tag = String(child.tagName || '').toUpperCase();
      if (skipTags.has(tag)) continue;
      if (child.getAttribute('data-mise-overlay') === 'true') continue;
      if (child === primaryCanvas) continue;
      const st = window.getComputedStyle(child);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') <= 0) {
        continue;
      }
      if (tag === 'CANVAS') {
        const rect = child.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return true;
        continue;
      }
      if (primaryCanvas && child.contains(primaryCanvas)) {
        if (walk(child)) return true;
        continue;
      }
      const rect = child.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
    return false;
  };
  return walk(document.body);
}

function inlineImageToDataUrl(img) {
  try {
    if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
    if (img.src && img.src.startsWith('data:')) return img.src;
    const tmp = document.createElement('canvas');
    tmp.width = img.naturalWidth;
    tmp.height = img.naturalHeight;
    const tctx = tmp.getContext('2d');
    if (!tctx) return null;
    tctx.drawImage(img, 0, 0);
    return tmp.toDataURL('image/png');
  } catch {
    return null;
  }
}

function renderSvgImage(svgMarkup, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('DOM UI overlay render timed out'));
    }, timeoutMs);
    img.onload = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(new Error('DOM UI overlay image failed to load'));
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgMarkup);
  });
}

/**
 * Captures the game viewport as a PNG data URL.
 * When includeUi !== false (default true), composites the freshly rendered WebGL/2D canvas
 * with all visible HTML/CSS DOM HUD overlays while excluding Mise Maker's own popup overlay.
 */
export async function captureViewportPng(opts = {}) {
  const includeUi = opts.includeUi !== false;
  const maxDpr = typeof opts.maxDpr === 'number' && opts.maxDpr > 0 ? opts.maxDpr : 2;
  const canvas = resolveDefaultCanvas(opts.canvas);

  if (typeof opts.renderFrame === 'function') {
    opts.renderFrame();
  }

  let baseCanvasPng = '';
  if (typeof opts.captureBasePng === 'function') {
    baseCanvasPng = await opts.captureBasePng();
  } else if (canvas) {
    baseCanvasPng = canvas.toDataURL('image/png');
  }

  if (!includeUi) {
    return { pngBase64: baseCanvasPng, includedUi: false, fallback: false };
  }

  if (typeof document === 'undefined' || !document.body) {
    return { pngBase64: baseCanvasPng, includedUi: false, fallback: false };
  }

  const vw = Math.max(1, Math.round(window.innerWidth || canvas?.clientWidth || canvas?.width || 1280));
  const vh = Math.max(1, Math.round(window.innerHeight || canvas?.clientHeight || canvas?.height || 720));
  const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, maxDpr));

  const composite = document.createElement('canvas');
  composite.width = Math.round(vw * dpr);
  composite.height = Math.round(vh * dpr);
  const ctx = composite.getContext('2d');
  if (!ctx) {
    return { pngBase64: baseCanvasPng, includedUi: false, fallback: true };
  }
  ctx.scale(dpr, dpr);

  // Fill page background
  const bodyBg = window.getComputedStyle(document.body).backgroundColor;
  const htmlBg = window.getComputedStyle(document.documentElement).backgroundColor;
  const bg =
    bodyBg && bodyBg !== 'rgba(0, 0, 0, 0)' && bodyBg !== 'transparent'
      ? bodyBg
      : htmlBg && htmlBg !== 'rgba(0, 0, 0, 0)' && htmlBg !== 'transparent'
        ? htmlBg
        : '#000000';
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, vw, vh);

  // Paint primary game canvas (prefer explicit captureBasePng when provided so WebGL
  // canvases with preserveDrawingBuffer:false never paint a cleared/blank buffer)
  if (canvas) {
    const rect = canvas.getBoundingClientRect();
    const dx = rect.width > 0 ? rect.left : 0;
    const dy = rect.height > 0 ? rect.top : 0;
    const dw = rect.width > 0 ? rect.width : vw;
    const dh = rect.height > 0 ? rect.height : vh;
    let painted = false;
    if (typeof opts.captureBasePng === 'function' && baseCanvasPng) {
      const baseImg = await loadDataUrlImage(baseCanvasPng);
      if (baseImg) {
        ctx.drawImage(baseImg, dx, dy, dw, dh);
        painted = true;
      }
    }
    if (!painted) {
      try {
        ctx.drawImage(canvas, dx, dy, dw, dh);
        painted = true;
      } catch {
        if (baseCanvasPng) {
          const baseImg = await loadDataUrlImage(baseCanvasPng);
          if (baseImg) {
            ctx.drawImage(baseImg, dx, dy, dw, dh);
            painted = true;
          }
        }
      }
    }
  } else if (baseCanvasPng) {
    const baseImg = await loadDataUrlImage(baseCanvasPng);
    if (baseImg) ctx.drawImage(baseImg, 0, 0, vw, vh);
  }

  // Fast path if there are no DOM UI overlays above the canvas
  if (!hasVisibleDomUi(canvas)) {
    try {
      return { pngBase64: composite.toDataURL('image/png'), includedUi: true, fallback: false };
    } catch {
      return { pngBase64: baseCanvasPng, includedUi: false, fallback: true };
    }
  }

  try {
    const liveCanvases = Array.from(document.body.querySelectorAll('canvas'));
    const liveVideos = Array.from(document.body.querySelectorAll('video'));
    const liveImgs = Array.from(document.body.querySelectorAll('img'));
    const liveInputs = Array.from(document.body.querySelectorAll('input, textarea, select'));
    const liveAllEls = Array.from(document.body.querySelectorAll('*'));

    const bodyClone = document.body.cloneNode(true);
    const cloneAllEls = Array.from(bodyClone.querySelectorAll('*'));

    // Graceful backdrop-filter fallback so frosted HUD cards don't render invisible over WebGL
    for (let i = 0; i < Math.min(liveAllEls.length, cloneAllEls.length); i++) {
      const liveEl = liveAllEls[i];
      const cloneEl = cloneAllEls[i];
      if (!(liveEl instanceof HTMLElement) || !(cloneEl instanceof HTMLElement)) continue;
      const st = window.getComputedStyle(liveEl);
      const bf = st.backdropFilter || st.webkitBackdropFilter || '';
      if (bf && bf !== 'none') {
        const bgCol = st.backgroundColor || '';
        if (!bgCol || bgCol === 'transparent' || bgCol === 'rgba(0, 0, 0, 0)') {
          cloneEl.style.setProperty('background-color', 'rgba(20, 19, 18, 0.72)', 'important');
        }
      }
    }

    // Sync live form values into clone before stripping nodes
    const cloneInputs = Array.from(bodyClone.querySelectorAll('input, textarea, select'));
    for (let i = 0; i < Math.min(liveInputs.length, cloneInputs.length); i++) {
      const src = liveInputs[i];
      const dst = cloneInputs[i];
      if (src instanceof HTMLInputElement && dst instanceof HTMLInputElement) {
        if (src.type === 'password') {
          dst.removeAttribute('value');
        } else if (src.type === 'checkbox' || src.type === 'radio') {
          if (src.checked) dst.setAttribute('checked', 'checked');
          else dst.removeAttribute('checked');
        } else {
          dst.setAttribute('value', src.value);
        }
      } else if (src instanceof HTMLTextAreaElement && dst instanceof HTMLTextAreaElement) {
        dst.textContent = src.value;
      } else if (src instanceof HTMLSelectElement && dst instanceof HTMLSelectElement) {
        const optsList = Array.from(dst.options);
        for (let oi = 0; oi < optsList.length; oi++) {
          if (oi === src.selectedIndex) optsList[oi].setAttribute('selected', 'selected');
          else optsList[oi].removeAttribute('selected');
        }
      }
    }

    // Inline visible same-origin <img> tags BEFORE replacing secondary <canvas>/<video> nodes
    // so liveImgs[i] and cloneImgs[i] indices stay strictly aligned.
    const cloneImgs = Array.from(bodyClone.querySelectorAll('img'));
    for (let i = 0; i < Math.min(liveImgs.length, cloneImgs.length); i++) {
      const dataUrl = inlineImageToDataUrl(liveImgs[i]);
      if (dataUrl) {
        cloneImgs[i].setAttribute('src', dataUrl);
      } else {
        const rawSrc = cloneImgs[i].getAttribute('src') || '';
        if (rawSrc && !rawSrc.startsWith('data:')) {
          cloneImgs[i].removeAttribute('src');
          cloneImgs[i].style.setProperty('visibility', 'hidden', 'important');
        }
      }
    }

    // Hide primary canvas in clone (already painted underneath), force its ancestor containers
    // (such as #app / #root / #game) transparent so their page background never paints over
    // the game canvas, and snapshot any secondary canvases.
    const cloneCanvases = Array.from(bodyClone.querySelectorAll('canvas'));
    for (let i = 0; i < Math.min(liveCanvases.length, cloneCanvases.length); i++) {
      const liveC = liveCanvases[i];
      const cloneC = cloneCanvases[i];
      if (liveC === canvas) {
        cloneC.style.setProperty('visibility', 'hidden', 'important');
        cloneC.style.setProperty('opacity', '0', 'important');
        cloneC.style.setProperty('background', 'transparent', 'important');
        let anc = cloneC.parentElement;
        while (anc && anc !== bodyClone) {
          anc.style.setProperty('background', 'transparent', 'important');
          anc.style.setProperty('background-color', 'transparent', 'important');
          anc.style.setProperty('background-image', 'none', 'important');
          anc.style.setProperty('box-shadow', 'none', 'important');
          anc = anc.parentElement;
        }
        continue;
      }
      try {
        const subUrl = liveC.toDataURL('image/png');
        const imgRep = document.createElement('img');
        imgRep.src = subUrl;
        imgRep.className = cloneC.className;
        imgRep.setAttribute('style', cloneC.getAttribute('style') || '');
        const r = liveC.getBoundingClientRect();
        if (r.width > 0) imgRep.style.width = r.width + 'px';
        if (r.height > 0) imgRep.style.height = r.height + 'px';
        cloneC.replaceWith(imgRep);
      } catch {
        cloneC.style.setProperty('visibility', 'hidden', 'important');
      }
    }

    // Snapshot any visible <video> elements into data-URL <img> elements or hide cleanly
    const cloneVideos = Array.from(bodyClone.querySelectorAll('video'));
    for (let i = 0; i < Math.min(liveVideos.length, cloneVideos.length); i++) {
      const liveV = liveVideos[i];
      const cloneV = cloneVideos[i];
      try {
        if (liveV.videoWidth > 0 && liveV.videoHeight > 0) {
          const vCanvas = document.createElement('canvas');
          vCanvas.width = liveV.videoWidth;
          vCanvas.height = liveV.videoHeight;
          const vCtx = vCanvas.getContext('2d');
          if (vCtx) {
            vCtx.drawImage(liveV, 0, 0);
            const imgRep = document.createElement('img');
            imgRep.src = vCanvas.toDataURL('image/png');
            imgRep.className = cloneV.className;
            imgRep.setAttribute('style', cloneV.getAttribute('style') || '');
            const r = liveV.getBoundingClientRect();
            if (r.width > 0) imgRep.style.width = r.width + 'px';
            if (r.height > 0) imgRep.style.height = r.height + 'px';
            cloneV.replaceWith(imgRep);
            continue;
          }
        }
      } catch {
        // cross-origin video — hide cleanly
      }
      cloneV.style.setProperty('visibility', 'hidden', 'important');
    }

    // Strip scripts, embeds, and Mise Maker's own overlay popup
    for (const el of Array.from(
      bodyClone.querySelectorAll('script, noscript, template, iframe, object, embed, audio, [data-mise-overlay="true"]')
    )) {
      el.remove();
    }
    if (bodyClone instanceof HTMLElement) {
      bodyClone.style.setProperty('background', 'transparent', 'important');
      bodyClone.style.setProperty('background-color', 'transparent', 'important');
      bodyClone.style.setProperty('margin', '0', 'important');
      bodyClone.style.setProperty('width', vw + 'px', 'important');
      bodyClone.style.setProperty('height', vh + 'px', 'important');
      bodyClone.style.setProperty('overflow', 'hidden', 'important');
    }

    const rawCssText = collectDocumentCss();
    const inlinedCssText = await inlineCssFonts(rawCssText);
    const cssText = stripInvalidXmlChars(inlinedCssText).replace(/]]>/g, ']]]]><![CDATA[>');
    const rootVars = collectCssCustomProperties(document.documentElement);
    const bodyVars = collectCssCustomProperties(document.body);
    const htmlEl = document.documentElement;
    const htmlClass = escapeAttr(htmlEl.className || '');
    const htmlStyle = escapeAttr([rootVars, htmlEl.getAttribute('style') || ''].filter(Boolean).join(';'));
    const bodyClass = escapeAttr(document.body.className || '');
    const bodyStyle = escapeAttr([bodyVars, document.body.getAttribute('style') || ''].filter(Boolean).join(';'));
    const serializedBody = stripInvalidXmlChars(new XMLSerializer().serializeToString(bodyClone));

    const svgMarkup = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + vw + '" height="' + vh + '" viewBox="0 0 ' + vw + ' ' + vh + '">',
      '<foreignObject x="0" y="0" width="100%" height="100%">',
      '<html xmlns="http://www.w3.org/1999/xhtml" class="' + htmlClass + '" style="' + htmlStyle + ';background:transparent !important;">',
      '<head><meta charset="utf-8" /><style><![CDATA[',
      cssText,
      '\\nhtml, body { background: transparent !important; background-color: transparent !important; width: ' + vw + 'px; height: ' + vh + 'px; overflow: hidden; }',
      ']]></style></head>',
      serializedBody.startsWith('<body')
        ? serializedBody
        : '<body class="' + bodyClass + '" style="' + bodyStyle + ';background:transparent !important;">' + serializedBody + '</body>',
      '</html>',
      '</foreignObject>',
      '</svg>',
    ].join('');

    const overlayImg = await renderSvgImage(svgMarkup, 1500);
    ctx.drawImage(overlayImg, 0, 0, vw, vh);
    const mergedPng = composite.toDataURL('image/png');
    return { pngBase64: mergedPng, includedUi: true, fallback: false };
  } catch (err) {
    // Graceful fail-safe: return canvas-only PNG so captures never fail
    try {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[MiseBridge] UI overlay capture fell back to canvas-only:', err);
      }
    } catch {
      // ignore console errors
    }
    try {
      return { pngBase64: baseCanvasPng || composite.toDataURL('image/png'), includedUi: false, fallback: true };
    } catch {
      return { pngBase64: baseCanvasPng, includedUi: false, fallback: true };
    }
  }
}

let hideToastTimer = null;
let flashTimer = null;

function ensureOverlayShadow() {
  let host = document.getElementById(OVERLAY_ROOT_ID);
  if (host && host.shadowRoot) return host.shadowRoot;
  if (host) host.remove();
  host = document.createElement('div');
  host.id = OVERLAY_ROOT_ID;
  host.setAttribute('data-mise-overlay', 'true');
  host.style.cssText =
    'position:fixed;inset:0;pointer-events:none;z-index:2147483647;margin:0;padding:0;border:0;background:transparent;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = \`
    <style>
      :host { all: initial; }
      .flash {
        position: fixed;
        inset: 0;
        pointer-events: none;
        border: 2px solid rgba(244, 196, 48, 0.75);
        box-shadow: inset 0 0 28px rgba(244, 196, 48, 0.22);
        opacity: 0;
        transition: opacity 150ms ease-out;
      }
      .flash.show { opacity: 1; }
      .toast {
        position: fixed;
        right: 16px;
        bottom: 16px;
        display: flex;
        align-items: center;
        gap: 10px;
        max-width: 340px;
        padding: 9px 12px;
        border-radius: 10px;
        background: rgba(24, 23, 21, 0.94);
        border: 1px solid rgba(244, 239, 230, 0.14);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
        color: #f4efe6;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-size: 12px;
        line-height: 1.35;
        opacity: 0;
        transform: translateY(8px) scale(0.98);
        transition: opacity 160ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
        pointer-events: none;
      }
      .toast.show {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
      .toast.err {
        border-color: rgba(232, 93, 86, 0.48);
      }
      .thumb {
        width: 56px;
        height: 36px;
        border-radius: 5px;
        object-fit: cover;
        background: #0d0c0b;
        border: 1px solid rgba(244, 239, 230, 0.14);
        flex-shrink: 0;
        display: none;
      }
      .thumb.visible { display: block; }
      .body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
      .head { display: flex; align-items: center; gap: 6px; font-weight: 600; color: #f4efe6; }
      .dot { width: 7px; height: 7px; border-radius: 50%; background: #3cc47c; flex-shrink: 0; }
      .toast.err .dot { background: #e85d56; }
      .tag {
        font-size: 10px;
        font-weight: 500;
        padding: 1px 5px;
        border-radius: 999px;
        background: rgba(244, 239, 230, 0.08);
        color: #b7b0a5;
        margin-left: auto;
        white-space: nowrap;
      }
      .sub {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10.5px;
        color: #a9a296;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    </style>
    <div class="flash" part="flash"></div>
    <div class="toast" part="toast" role="status" aria-live="polite">
      <img class="thumb" alt="" />
      <div class="body">
        <div class="head">
          <span class="dot"></span>
          <span class="title">Capture saved</span>
          <span class="tag">Mise Maker</span>
        </div>
        <div class="sub"></div>
      </div>
    </div>
  \`;
  (document.body || document.documentElement).appendChild(host);
  return shadow;
}

/**
 * Displays a self-contained, game-agnostic "Capture saved" popup in the running game window.
 * Tagged with data-mise-overlay="true" so rapid captures never include the popup itself.
 */
export function showCapturePopup(opts = {}) {
  if (typeof document === 'undefined') return;
  const ok = opts.ok !== false;
  const shadow = ensureOverlayShadow();
  const toast = shadow.querySelector('.toast');
  const flash = shadow.querySelector('.flash');
  const thumb = shadow.querySelector('.thumb');
  const titleEl = shadow.querySelector('.title');
  const tagEl = shadow.querySelector('.tag');
  const subEl = shadow.querySelector('.sub');
  if (!toast || !titleEl || !subEl || !tagEl) return;

  toast.classList.toggle('err', !ok);
  titleEl.textContent = ok
    ? opts.paused
      ? 'Paused & captured'
      : 'Capture saved'
    : 'Capture failed';

  if (ok && opts.includeUi === false) {
    tagEl.textContent = 'Canvas only';
  } else {
    tagEl.textContent = 'Mise Maker';
  }

  const fileLabel = opts.rel ? String(opts.rel).split('/').pop() : '';
  subEl.textContent = ok
    ? fileLabel || 'Saved to Captures'
    : String(opts.error || 'Mise Maker sidecar offline');

  if (thumb) {
    if (ok && opts.previewDataUrl && String(opts.previewDataUrl).startsWith('data:image/')) {
      thumb.src = opts.previewDataUrl;
      thumb.classList.add('visible');
    } else {
      thumb.removeAttribute('src');
      thumb.classList.remove('visible');
    }
  }

  if (flash && ok) {
    if (flashTimer !== null) window.clearTimeout(flashTimer);
    flash.classList.add('show');
    flashTimer = window.setTimeout(() => {
      flash.classList.remove('show');
      flashTimer = null;
    }, 130);
  }

  if (hideToastTimer !== null) window.clearTimeout(hideToastTimer);
  toast.classList.add('show');
  const durationMs = typeof opts.durationMs === 'number' ? opts.durationMs : ok ? 2600 : 3400;
  hideToastTimer = window.setTimeout(() => {
    toast.classList.remove('show');
    if (thumb) {
      thumb.removeAttribute('src');
      thumb.classList.remove('visible');
    }
    hideToastTimer = null;
  }, durationMs);
}

export async function fetchCaptureConfig(apiUrl = 'http://127.0.0.1:4174') {
  const clean = String(apiUrl || 'http://127.0.0.1:4174').replace(/\\/+$/, '');
  try {
    const r = await fetch(clean + '/api/config/capture');
    if (r.ok) {
      const data = await r.json();
      const cap = data && typeof data === 'object' ? data.capture || data : {};
      return {
        silentHotkey: typeof cap.silentHotkey === 'string' && cap.silentHotkey ? cap.silentHotkey : 'Backslash',
        pauseHotkey: typeof cap.pauseHotkey === 'string' && cap.pauseHotkey ? cap.pauseHotkey : 'F10',
        autoFocusNew: typeof cap.autoFocusNew === 'boolean' ? cap.autoFocusNew : true,
        includeUi: typeof cap.includeUi === 'boolean' ? cap.includeUi : true,
      };
    }
  } catch {
    // sidecar offline — return defaults
  }
  return { silentHotkey: 'Backslash', pauseHotkey: 'F10', autoFocusNew: true, includeUi: true };
}

export async function captureAndUpload(opts = {}) {
  const apiUrl = String(opts.apiUrl || 'http://127.0.0.1:4174').replace(/\\/+$/, '');
  const paused = Boolean(opts.paused);
  const includeUi = opts.includeUi !== false;
  const showPopup = opts.showPopup !== false;
  try {
    const shot = await captureViewportPng({
      canvas: opts.canvas,
      renderFrame: opts.renderFrame,
      captureBasePng: opts.captureBasePng,
      includeUi,
      maxDpr: opts.maxDpr,
    });
    if (!shot.pngBase64) {
      if (showPopup) showCapturePopup({ ok: false, error: 'Empty frame buffer' });
      return { ok: false, error: 'Empty frame buffer' };
    }
    const canvas = resolveDefaultCanvas(opts.canvas);
    const vw = Math.max(1, Math.round(window.innerWidth || canvas?.clientWidth || canvas?.width || 1280));
    const vh = Math.max(1, Math.round(window.innerHeight || canvas?.clientHeight || canvas?.height || 720));
    const uiElements = includeUi ? collectVisibleUiElements(canvas, vw, vh) : [];
    const baseMeta = typeof opts.getMeta === 'function' ? opts.getMeta() || {} : {};
    const prevExtra =
      baseMeta && typeof baseMeta.extra === 'object' && baseMeta.extra && !Array.isArray(baseMeta.extra)
        ? baseMeta.extra
        : {};
    const meta = {
      captured_at: new Date().toISOString(),
      source: opts.source || 'hotkey',
      paused_on_capture: paused,
      viewport: {
        width: vw,
        height: vh,
      },
      ...baseMeta,
      ...(uiElements.length > 0 && !baseMeta.ui_elements ? { ui_elements: uiElements } : {}),
      extra: {
        ...prevExtra,
        include_ui: shot.includedUi,
        ...(shot.fallback ? { ui_capture_fallback: true } : {}),
      },
    };
    const resp = await fetch(apiUrl + '/api/captures/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pngBase64: shot.pngBase64,
        namePrefix: opts.namePrefix || opts.project || 'playtest',
        ...(opts.project ? { project: opts.project } : {}),
        meta,
      }),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => 'HTTP ' + resp.status);
      if (showPopup) showCapturePopup({ ok: false, error: errText || 'Upload failed' });
      opts.onToast?.('Capture failed (' + resp.status + ')');
      return { ok: false, error: errText || 'Upload failed' };
    }
    const data = await resp.json().catch(() => ({}));
    if (showPopup) {
      showCapturePopup({
        ok: true,
        rel: data.rel,
        paused,
        previewDataUrl: shot.pngBase64,
        includeUi: shot.includedUi,
      });
    }
    opts.onToast?.('Captured ' + (data.rel || 'frame') + ' -> Mise Maker');
    return { ok: true, rel: data.rel, meta: data.meta, includedUi: shot.includedUi };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Mise Maker sidecar offline';
    if (showPopup) showCapturePopup({ ok: false, error: msg });
    opts.onToast?.('Mise Maker offline');
    return { ok: false, error: msg };
  }
}

const api = {
  captureViewportPng,
  showCapturePopup,
  fetchCaptureConfig,
  captureAndUpload,
};

if (typeof window !== 'undefined') {
  window.__miseMakerBridge = api;
}

export default api;
`;
}
