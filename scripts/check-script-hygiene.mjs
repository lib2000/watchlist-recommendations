#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export function extractInlineScript(html) {
  const matches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  if (!matches.length) throw new Error('No inline <script> block found in index.html.');
  return matches[matches.length - 1][1];
}

export function lintScript(html) {
  const errors = [];
  const script = extractInlineScript(html);

  if (/querySelectorAll\(['"]\.chip['"]\)/.test(script)) {
    errors.push(
      '[dom] Unscoped document.querySelectorAll(\'.chip\') clobbers tab chips (#tabAll/#tabMine/#tabLater). Scope it to document.querySelectorAll(\'#genres .chip\').'
    );
  }

  const dupLk = script.match(/\([a-zA-Z_$][\w$]*(\[[^\]]+\])?\.lk\s*\|\|\s*['"]rec['"]\)/g) || [];
  if (dupLk.length > 0) {
    errors.push(
      `[dup] Found ${dupLk.length} inline "(r.lk||'rec')" fallback(s). Use the shared lkOf(r) helper instead.`
    );
  }

  if (/setTimeout\(\s*renderAuth\s*,\s*0\s*\)/.test(script)) {
    errors.push(
      '[init] Found setTimeout(renderAuth, 0) workaround. Declare shared helpers (esc, LBL, LS, LS2, lkOf) at the top of <script> and call renderAuth() directly.'
    );
  }

  for (const sym of ['LS', 'LS2', 'esc', 'LBL', 'lkOf']) {
    const declRe = new RegExp(`(?:const|let|var|function)\\s+(?:[^;\\n]*,\\s*)?${sym}\\b`);
    const declMatch = declRe.exec(script);
    if (!declMatch) {
      errors.push(`[init] Missing top-level declaration for "${sym}". Declare "${sym}" at the top of <script> before runtime code.`);
      continue;
    }
    const useRe = new RegExp(`\\b${sym}\\b`);
    const before = script.slice(0, declMatch.index);
    if (useRe.test(before)) {
      errors.push(
        `[tdz] "${sym}" is referenced before its declaration. Move "${sym}" to the top of <script> to prevent Temporal Dead Zone ReferenceErrors.`
      );
    }
  }

  if (/try\s*\{[^}]*localStorage\.getItem\(/.test(script)) {
    errors.push(
      '[catch] localStorage.getItem() is wrapped inside try/catch, which silently swallows ReferenceErrors (like TDZ bugs). Read localStorage.getItem() outside try and wrap only JSON.parse().'
    );
  }

  return errors;
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) {
          set.delete(c);
          return false;
        }
        set.add(c);
        return true;
      }
      if (force) set.add(c);
      else set.delete(c);
      return !!force;
    },
    toArray: () => [...set],
  };
}

function makeElement(tag, id = '', classes = []) {
  const el = {
    tagName: tag.toUpperCase(),
    id,
    classList: makeClassList(classes),
    style: {},
    value: '',
    placeholder: '',
    innerHTML: '',
    textContent: '',
    children: [],
    parent: null,
    onclick: null,
    oninput: null,
    set className(v) {
      el.classList = makeClassList(String(v).split(/\s+/).filter(Boolean));
    },
    get className() {
      return el.classList.toArray().join(' ');
    },
    appendChild(child) {
      child.parent = el;
      el.children.push(child);
      return child;
    },
    reset() {},
    focus() {},
    scrollIntoView() {},
    addEventListener() {},
  };
  return el;
}

export function runIndexInSandbox(html, { initialStorage = {} } = {}) {
  const script = extractInlineScript(html);
  const byId = new Map();
  const allElements = [];

  for (const m of html.matchAll(/<([a-zA-Z0-9]+)\b([^>]*)>/g)) {
    const [, tag, attrs] = m;
    const id = attrs.match(/\bid="([^"]+)"/)?.[1] || '';
    const cls = (attrs.match(/\bclass="([^"]+)"/)?.[1] || '').split(/\s+/).filter(Boolean);
    if (id || cls.includes('chip')) {
      const el = makeElement(tag, id, cls);
      if (id) byId.set(id, el);
      allElements.push(el);
    }
  }

  const storage = new Map(Object.entries(initialStorage));
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };

  const document = {
    createElement(tag) {
      const el = makeElement(tag);
      allElements.push(el);
      return el;
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelectorAll(sel) {
      if (sel === '.chip') return allElements.filter((e) => e.classList.contains('chip'));
      if (sel === '#genres .chip') {
        const g = byId.get('genres');
        return g ? g.children.filter((e) => e.classList.contains('chip')) : [];
      }
      return [];
    },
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
    Blob: class Blob {
      constructor(parts) {
        this.parts = parts;
      }
    },
    console,
  };
  ctx.window = ctx;
  for (const [id, el] of byId.entries()) ctx[id] = el;

  vm.runInNewContext(script, ctx);
  for (const fn of timers) fn();

  return { ctx, byId, document, localStorage };
}

export function checkScriptHygiene(html) {
  const errors = lintScript(html);

  const preloaded = JSON.stringify([
    { id: 'r1', title: 'Test Film A', year: 2020, kind: '영화', genre: '드라마', star: 5 },
    { id: 'r2', title: 'Test Show B', year: 2021, kind: 'TV', genre: 'SF', star: 4 },
  ]);
  const { ctx, byId } = runIndexInSandbox(html, {
    initialStorage: { watchlist_my_recs_v1: preloaded },
  });

  const statsHtml = byId.get('stats')?.innerHTML || '';
  const recBar = statsHtml.match(/title="내 추천작"[\s\S]*?<\/i>(\d+)/);
  if (!recBar || Number(recBar[1]) !== 2) {
    errors.push(
      `[runtime] Initial stats "내 추천작" bar rendered ${recBar ? recBar[1] : 'nothing'} instead of 2 for pre-existing localStorage items (TDZ or init-order bug).`
    );
  }

  const genresEl = byId.get('genres');
  const tabAll = byId.get('tabAll');
  if (genresEl && genresEl.children.length > 1 && tabAll) {
    genresEl.children[1].onclick();
    if (!tabAll.classList.contains('on')) {
      errors.push(
        '[runtime] Clicking a genre chip stripped class "on" from #tabAll. Scope genre chip toggling to "#genres .chip".'
      );
    }
  }

  if (typeof ctx.setMY === 'function' && typeof ctx.MY === 'function') {
    const next = ctx.MY();
    next.push({ id: 'r3', lk: 'rec', title: 'Added Film', year: 2024, kind: '영화', genre: '드라마', star: 5 });
    ctx.setMY(next);
    const updatedStats = byId.get('stats')?.innerHTML || '';
    const updatedBar = updatedStats.match(/title="내 추천작"[\s\S]*?<\/i>(\d+)/);
    if (!updatedBar || Number(updatedBar[1]) !== 3) {
      errors.push(
        `[runtime] Stats "내 추천작" bar stayed stale (${updatedBar ? updatedBar[1] : 'nothing'}) after setMY(). Call renderStats() from drawMy().`
      );
    }
  }

  return errors;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const fileArg = process.argv[2] || path.join(process.cwd(), 'index.html');
  const html = fs.readFileSync(fileArg, 'utf8');
  const errors = checkScriptHygiene(html);
  if (errors.length) {
    console.error(`Script hygiene check failed with ${errors.length} error(s):`);
    for (const err of errors) console.error(' - ' + err);
    process.exit(1);
  }
  console.log('Script hygiene check passed.');
}
