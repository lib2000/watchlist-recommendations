#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export function extractInlineScript(html) {
  const matches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  if (!matches.length) throw new Error('No inline <script> block found in index.html.');
  return matches[matches.length - 1][1];
}

export function lintSafeRendering(html) {
  const errors = [];
  const script = extractInlineScript(html);

  const inlineHandlers = script.match(/onclick="[^"]*\$\{[^"]*?"/g) || [];
  for (const hit of inlineHandlers) {
    errors.push(
      `[xss] Dynamic value interpolated into inline ${hit.slice(0, 80)}. Use data-* attributes with a delegated click listener instead.`
    );
  }

  const stripQuote = script.match(/\.replace\(\/'\/g,\s*''\)/g) || [];
  if (stripQuote.length) {
    errors.push(
      `[workaround] Found ${stripQuote.length} ".replace(/'/g,'')" key-stripping workaround(s). Use data-k attributes and direct KM[d.k] lookup instead.`
    );
  }

  if (/\.repeat\(\s*5\s*-\s*\(\s*r\.star\s*\|\|\s*0\s*\)\s*\)/.test(script)) {
    errors.push(
      '[crash] Unclamped r.star passed to String.prototype.repeat(). Clamp ratings with clampStar() before calling .repeat().'
    );
  }

  if (/function\s+esc\s*\(|const\s+esc\s*=/.test(script)) {
    if (!/&#39;|&apos;|\\x27/.test(script)) {
      errors.push(
        '[xss] esc() does not escape single quotes (\'). Add "\'": "&#39;" to esc() so attribute values cannot break out.'
      );
    }
  } else {
    errors.push('[xss] Missing esc() HTML-escaping helper.');
  }

  return errors;
}

function makeElement(tag, id = '') {
  const listeners = new Map();
  return {
    tagName: tag.toUpperCase(),
    id,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    style: {},
    value: '',
    placeholder: '',
    innerHTML: '',
    textContent: '',
    children: [],
    dataset: {},
    onclick: null,
    oninput: null,
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatchClick(target) {
      for (const fn of listeners.get('click') || []) fn({ target });
    },
    reset() {},
    focus() {},
    scrollIntoView() {},
  };
}

export function runSafeRenderingSandbox(html, { initialStorage = {} } = {}) {
  const script = extractInlineScript(html);
  const byId = new Map();
  for (const m of html.matchAll(/<([a-zA-Z0-9]+)\b[^>]*\bid="([^"]+)"/g)) {
    byId.set(m[2], makeElement(m[1], m[2]));
  }

  const storage = new Map(Object.entries(initialStorage));
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };

  const document = {
    createElement: (tag) => makeElement(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: () => [],
  };

  const timers = [];
  const ctx = {
    document,
    localStorage,
    location: { origin: 'https://example.test', pathname: '/' },
    crypto: { randomUUID: () => '11111111-2222-3333-4444-555555555555' },
    alert: () => {},
    confirm: () => true,
    setTimeout: (fn) => timers.push(fn),
    URL,
    Blob: class Blob {},
    console,
  };
  ctx.window = ctx;
  for (const [id, el] of byId.entries()) ctx[id] = el;

  vm.runInNewContext(script, ctx);
  for (const fn of timers) fn();

  return { ctx, byId, localStorage };
}

export function checkSafeRendering(html) {
  const errors = lintSafeRendering(html);

  const hostileItems = JSON.stringify([
    { id: "');alert(1)//", title: '<img src=x onerror="alert(1)">', year: 2024, kind: '영화', genre: '드라마', star: 99 },
    { id: 'neg-star', title: 'Negative Rating', year: 2023, kind: 'TV', genre: 'SF', star: -5 },
    { id: 'bad-star', title: 'NaN Rating', year: 2022, kind: 'TV', genre: '코미디', star: 'five' },
  ]);

  try {
    const { byId } = runSafeRenderingSandbox(html, {
      initialStorage: { watchlist_my_recs_v1: hostileItems },
    });
    const myHtml = byId.get('myList')?.innerHTML || '';
    if (/\bonclick="/i.test(myHtml)) {
      errors.push('[runtime] Rendered myList cards contain inline onclick attributes instead of delegated data-* handlers.');
    }
    if (/<img\s+src=x/i.test(myHtml)) {
      errors.push('[runtime] Unescaped HTML tag leaked into myList rendering.');
    }
    if (myHtml.includes("');alert(1)//")) {
      errors.push('[runtime] Raw single-quote payload from r.id appeared unescaped in myList HTML.');
    }
    const listHtml = byId.get('list')?.innerHTML || '';
    if (/\bonclick="/i.test(listHtml)) {
      errors.push('[runtime] Rendered catalog cards contain inline onclick attributes instead of delegated data-* handlers.');
    }
  } catch (err) {
    errors.push(`[runtime] Rendering hostile/out-of-range recommendations crashed: ${err.name}: ${err.message}`);
  }

  return errors;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const fileArg = process.argv[2] || path.join(process.cwd(), 'index.html');
  const html = fs.readFileSync(fileArg, 'utf8');
  const errors = checkSafeRendering(html);
  if (errors.length) {
    console.error(`Safe rendering check failed with ${errors.length} error(s):`);
    for (const err of errors) console.error(' - ' + err);
    process.exit(1);
  }
  console.log('Safe rendering check passed.');
}
