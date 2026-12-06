import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkSafeRendering, runSafeRenderingSandbox } from '../scripts/check-safe-rendering.mjs';

const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const INDEX_HTML = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');

test('index.html passes safe-rendering lint and hostile-input runtime checks', () => {
  assert.deepEqual(checkSafeRendering(INDEX_HTML), []);
});

test('clampStar bounds out-of-range and non-numeric ratings without throwing RangeError', () => {
  const { ctx } = runSafeRenderingSandbox(INDEX_HTML);
  assert.equal(ctx.clampStar(99), 5);
  assert.equal(ctx.clampStar(-3), 0);
  assert.equal(ctx.clampStar('4'), 4);
  assert.equal(ctx.clampStar('bad', 0), 0);
  assert.equal(ctx.clampStar(undefined, 5), 5);
});

test('delegated click on myList safely edits, moves, and deletes items with quote-heavy IDs', () => {
  const hostileId = "');alert(1)//";
  const seeded = JSON.stringify([
    { id: hostileId, title: 'Safe & Sound', year: 2025, kind: '영화', genre: '드라마', star: 99 },
  ]);
  const { ctx, byId } = runSafeRenderingSandbox(INDEX_HTML, {
    initialStorage: { watchlist_my_recs_v1: seeded },
  });

  const myList = byId.get('myList');
  assert.match(myList.innerHTML, /★★★★★/);
  assert.doesNotMatch(myList.innerHTML, /onclick=/i);

  const mkTarget = (act, id) => ({
    closest: (sel) => (sel === 'button[data-act]' ? { dataset: { act, id } } : null),
  });

  myList.dispatchClick(mkTarget('mv', hostileId));
  assert.equal(ctx.MY()[0].lk, 'later');

  myList.dispatchClick(mkTarget('dl', hostileId));
  assert.equal(ctx.MY().length, 0);
});

test('delegated click on catalog list opens modal and adds items without stripping apostrophes', () => {
  const { ctx, byId } = runSafeRenderingSandbox(INDEX_HTML);
  const list = byId.get('list');
  const firstKey = ctx.D ? ctx.D[0].k : 'tt26545992';

  list.dispatchClick({
    closest: (sel) => (sel === '.card[data-k]' ? { dataset: { k: firstKey } } : null),
  });
  assert.equal(byId.get('md').style.display, 'flex');
  assert.ok(byId.get('mdc').innerHTML.length > 0);

  list.dispatchClick({
    closest: (sel) => (sel === 'button[data-add]' ? { dataset: { add: firstKey } } : null),
  });
  assert.equal(ctx.MY().length, 1);
  assert.equal(ctx.MY()[0].src_k, firstKey);
});

test('fillLk ignores malformed hint URLs instead of throwing TypeError', () => {
  const { ctx } = runSafeRenderingSandbox(INDEX_HTML);
  assert.doesNotThrow(() => {
    ctx.fillLk({ title: 'Demo', imdb_id: 'tt0000001', imdb_url: 'https://www.imdb.com/title/tt0000001/' }, 'not-a-url');
  });
});
