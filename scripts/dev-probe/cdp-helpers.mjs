import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "../../dist/index.js";
import { isSubPath } from "./paths.mjs";

const SKIP_FILE_NAMES = new Set([
  "SingletonLock",
  "SingletonCookie",
  "SingletonSocket",
  "Lockfile",
  "LOCK",
  "parent.lock",
]);

const SKIP_DIR_NAMES = new Set([
  "Cache",
  "Code Cache",
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "Crashpad",
  "Service Worker",
  "BrowserMetrics",
]);

export function cloneBrowserProfile(srcDir, destDir, options = {}) {
  const resolvedDest = path.resolve(destDir);
  const resolvedSrc = srcDir ? path.resolve(srcDir) : "";
  const realDataDir = path.resolve(getDataDir());

  if (isSubPath(realDataDir, resolvedDest)) {
    throw new Error(
      `Refusing to clone profile into production data dir "${realDataDir}". Use tmp/dev-probe/ instead.`,
    );
  }
  if (resolvedSrc && resolvedSrc === resolvedDest) {
    throw new Error("Source and destination profile directories must be distinct.");
  }

  if (options.clean !== false && fs.existsSync(resolvedDest)) {
    fs.rmSync(resolvedDest, { recursive: true, force: true });
  }
  fs.mkdirSync(resolvedDest, { recursive: true });

  if (!resolvedSrc || !fs.existsSync(resolvedSrc)) {
    return {
      cloned: false,
      createdEmpty: true,
      sourceDir: resolvedSrc || null,
      destDir: resolvedDest,
      copiedFiles: 0,
      skippedEntries: 0,
    };
  }

  let copiedFiles = 0;
  let skippedEntries = 0;

  const copyWalk = (curSrc, curDest) => {
    let entries;
    try {
      entries = fs.readdirSync(curSrc, { withFileTypes: true });
    } catch {
      skippedEntries += 1;
      return;
    }

    for (const entry of entries) {
      const name = entry.name;
      if (SKIP_FILE_NAMES.has(name) || name.endsWith(".lock")) {
        skippedEntries += 1;
        continue;
      }
      const sPath = path.join(curSrc, name);
      const dPath = path.join(curDest, name);

      if (entry.isDirectory()) {
        if (SKIP_DIR_NAMES.has(name)) {
          skippedEntries += 1;
          continue;
        }
        fs.mkdirSync(dPath, { recursive: true });
        copyWalk(sPath, dPath);
      } else if (entry.isFile()) {
        try {
          fs.copyFileSync(sPath, dPath);
          copiedFiles += 1;
        } catch {
          skippedEntries += 1;
        }
      }
    }
  };

  copyWalk(resolvedSrc, resolvedDest);

  return {
    cloned: true,
    createdEmpty: false,
    sourceDir: resolvedSrc,
    destDir: resolvedDest,
    copiedFiles,
    skippedEntries,
  };
}

export function shouldCaptureResponseBody(url, mimeType = "") {
  if (typeof url !== "string") return false;
  if (
    url.includes("StreamGenerate") ||
    url.includes("/_/BardChatUi/data/batchexecute") ||
    url.includes("processSession") ||
    url.includes("push.clients6.google.com/upload") ||
    /^https:\/\/gemini\.google\.com(\/u\/\d+)?\/app(\?|$|#)/i.test(url)
  ) {
    return true;
  }
  if (url.includes("/_/js/")) {
    return true;
  }
  if (
    (url.includes("/gg-dl/") ||
      url.includes("/rd-gg-dl/") ||
      url.includes("/rd-gg/")) &&
    mimeType.includes("text")
  ) {
    return true;
  }
  return false;
}

function controlKey(item) {
  if (item.testId) return `tid:${item.testId}`;
  if (item.ariaLabel) return `aria:${item.role || item.tag}:${item.ariaLabel}`;
  return `txt:${item.role || item.tag}:${(item.text || "").slice(0, 80)}`;
}

function normalizeControlList(list) {
  return Array.isArray(list) ? list : [];
}

export function diffUiTrees(prevTree, nextTree) {
  const categories = [
    "modeSelectors",
    "thinkingControls",
    "toolItems",
    "inputControls",
  ];

  const byCategory = {};
  let totalAdded = 0;
  let totalRemoved = 0;
  let totalChanged = 0;

  for (const cat of categories) {
    const prevList = normalizeControlList(prevTree?.[cat]);
    const nextList = normalizeControlList(nextTree?.[cat]);

    const prevMap = new Map();
    for (const item of prevList) {
      prevMap.set(controlKey(item), item);
    }
    const nextMap = new Map();
    for (const item of nextList) {
      nextMap.set(controlKey(item), item);
    }

    const added = [];
    const removed = [];
    const changed = [];
    let unchangedCount = 0;

    for (const [k, nextItem] of nextMap) {
      const prevItem = prevMap.get(k);
      if (!prevItem) {
        added.push(nextItem);
      } else {
        const diffs = {};
        if ((prevItem.text || "") !== (nextItem.text || "")) {
          diffs.text = { from: prevItem.text || "", to: nextItem.text || "" };
        }
        if ((prevItem.ariaLabel || "") !== (nextItem.ariaLabel || "")) {
          diffs.ariaLabel = {
            from: prevItem.ariaLabel || "",
            to: nextItem.ariaLabel || "",
          };
        }
        if (Boolean(prevItem.disabled) !== Boolean(nextItem.disabled)) {
          diffs.disabled = {
            from: Boolean(prevItem.disabled),
            to: Boolean(nextItem.disabled),
          };
        }
        if (Boolean(prevItem.selected) !== Boolean(nextItem.selected)) {
          diffs.selected = {
            from: Boolean(prevItem.selected),
            to: Boolean(nextItem.selected),
          };
        }
        if (Object.keys(diffs).length > 0) {
          changed.push({ key: k, item: nextItem, diffs });
        } else {
          unchangedCount += 1;
        }
      }
    }

    for (const [k, prevItem] of prevMap) {
      if (!nextMap.has(k)) {
        removed.push(prevItem);
      }
    }

    totalAdded += added.length;
    totalRemoved += removed.length;
    totalChanged += changed.length;

    byCategory[cat] = {
      added,
      removed,
      changed,
      unchangedCount,
    };
  }

  return {
    summary: {
      totalAdded,
      totalRemoved,
      totalChanged,
      hasChanges: totalAdded > 0 || totalRemoved > 0 || totalChanged > 0,
    },
    categories: byCategory,
  };
}

export function buildDomInspectExpression() {
  return `(() => {
    const isVisible = (el) => {
      if (!el || !(el instanceof Element)) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const serialize = (el) => {
      const rect = el.getBoundingClientRect();
      const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140);
      return {
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || undefined,
        testId: el.getAttribute('data-test-id') || el.getAttribute('data-testid') || undefined,
        ariaLabel: el.getAttribute('aria-label') || undefined,
        placeholder: el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || undefined,
        text: text || undefined,
        disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
        selected: el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-pressed') === 'true',
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
      };
    };

    const dedupe = (items) => {
      const seen = new Set();
      const out = [];
      for (const item of items) {
        const key = [item.tag, item.role || '', item.testId || '', item.ariaLabel || '', item.text || ''].join('|');
        if (!seen.has(key)) {
          seen.add(key);
          out.push(item);
        }
      }
      return out;
    };

    const interactive = Array.from(document.querySelectorAll(
      'button, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [role="switch"], [data-test-id], rich-textarea, [contenteditable="true"], textarea, input'
    )).filter(isVisible);

    const modeSelectors = [];
    const thinkingControls = [];
    const toolItems = [];
    const inputControls = [];

    for (const el of interactive) {
      const info = serialize(el);
      const blob = [info.testId || '', info.ariaLabel || '', info.text || '', el.className || ''].join(' ').toLowerCase();

      if (
        info.tag === 'rich-textarea' ||
        info.tag === 'textarea' ||
        info.tag === 'input' ||
        el.getAttribute('contenteditable') === 'true' ||
        /send|submit|stop|mic|microphone|upload|attach|gửi|dừng|tệp/.test(blob)
      ) {
        inputControls.push(info);
      }

      if (
        /thinking|reasoning|deep think|extended|standard|suy luận|tư duy/.test(blob)
      ) {
        thinkingControls.push(info);
      }

      if (
        /mode|model|bard-mode|pro\\b|fast\\b|flash|ultra|auto\\b|nhanh|tự động/.test(blob) ||
        el.closest('bard-mode-switcher, [data-test-id*="mode"], [data-test-id*="model"]')
      ) {
        modeSelectors.push(info);
      }

      if (
        info.role === 'menuitem' ||
        info.role === 'menuitemcheckbox' ||
        /tool|toolbox|deep research|canvas|image|video|music|learning|create|imagen|veo|công cụ|tạo ảnh|nghiên cứu/.test(blob) ||
        el.closest('[data-test-id*="tool"], toolbox-drawer, [role="menu"]')
      ) {
        toolItems.push(info);
      }
    }

    return {
      capturedAt: new Date().toISOString(),
      url: location.href,
      title: document.title,
      readyState: document.readyState,
      modeSelectors: dedupe(modeSelectors),
      thinkingControls: dedupe(thinkingControls),
      toolItems: dedupe(toolItems),
      inputControls: dedupe(inputControls),
    };
  })()`;
}
