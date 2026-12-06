import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkScriptHygiene, runIndexInSandbox } from '../scripts/check-script-hygiene.mjs';

const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const INDEX_HTML = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');

test('index.html passes script hygiene lint and runtime checks', () => {
  assert.deepEqual(checkScriptHygiene(INDEX_HTML), []);
});

test('clicking genre chips toggles only #genres chips and keeps #tabAll active', () => {
  const { byId } = runIndexInSandbox(INDEX_HTML);
  const tabAll = byId.get('tabAll');
  const genres = byId.get('genres');

  assert.equal(tabAll.classList.contains('on'), true);
  assert.ok(genres.children.length > 2);

  genres.children[1].onclick();
  assert.equal(tabAll.classList.contains('on'), true);
  assert.equal(genres.children[0].classList.contains('on'), false);
  assert.equal(genres.children[1].classList.contains('on'), true);
});

test('lkOf normalizes missing or invalid list_kind values to rec and keeps later', () => {
  const { ctx } = runIndexInSandbox(INDEX_HTML);
  assert.equal(ctx.lkOf({}), 'rec');
  assert.equal(ctx.lkOf({ lk: 'rec' }), 'rec');
  assert.equal(ctx.lkOf({ lk: 'unknown' }), 'rec');
  assert.equal(ctx.lkOf({ lk: 'later' }), 'later');
});

test('moving an item between rec and later refreshes stats bar and tab counters', () => {
  const seeded = JSON.stringify([
    { id: 'r1', title: 'Alpha', year: 2020, kind: '영화', genre: '드라마', star: 5 },
  ]);
  const { ctx, byId } = runIndexInSandbox(INDEX_HTML, {
    initialStorage: { watchlist_my_recs_v1: seeded },
  });

  assert.equal(byId.get('myCnt').textContent, 1);
  assert.equal(byId.get('laterCnt').textContent, 0);
  assert.match(byId.get('stats').innerHTML, /title="내 추천작"[\s\S]*?<\/i>1/);

  ctx.moveMy('r1');
  assert.equal(byId.get('myCnt').textContent, 0);
  assert.equal(byId.get('laterCnt').textContent, 1);
  assert.match(byId.get('stats').innerHTML, /title="내 추천작"[\s\S]*?<\/i>0/);
});

test('catches regressions: unscoped .chip selector and TDZ-swallowing localStorage try/catch', () => {
  const regressed = INDEX_HTML.replace('#genres .chip', '.chip');
  const errs = checkScriptHygiene(regressed);
  assert.ok(errs.some((e) => e.includes('[dom]') && e.includes('#genres .chip')));
  assert.ok(errs.some((e) => e.includes('[runtime]') && e.includes('#tabAll')));
});
