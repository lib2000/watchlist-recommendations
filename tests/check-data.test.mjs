import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkData, syncData } from '../scripts/check-data.mjs';

const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const DATA_FILES = ['index.html', 'details.json', 'awards.json', 'nyt-100-tv.json', 'kogonada-ss2022.json'];

function copyFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlist-data-test-'));
  for (const f of DATA_FILES) {
    fs.copyFileSync(path.join(REPO_ROOT, f), path.join(tmp, f));
  }
  return tmp;
}

test('repository data passes all integrity and sync checks', () => {
  assert.deepEqual(checkData(REPO_ROOT), []);
});

test('catches details.json drifting from awards.json and syncData repairs it', () => {
  const tmp = copyFixture();
  try {
    const detailsPath = path.join(tmp, 'details.json');
    const details = JSON.parse(fs.readFileSync(detailsPath, 'utf8'));
    details.tt26545992.awards = '확인 필요';
    fs.writeFileSync(detailsPath, JSON.stringify(details, null, 1) + '\n');

    const errs = checkData(tmp);
    assert.ok(errs.some((e) => e.includes('[drift]') && e.includes('--sync')));

    syncData(tmp);
    assert.deepEqual(checkData(tmp), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('catches unsourced awards and nomination-only award_notes', () => {
  const tmp = copyFixture();
  try {
    const detailsPath = path.join(tmp, 'details.json');
    const awardsPath = path.join(tmp, 'awards.json');
    const details = JSON.parse(fs.readFileSync(detailsPath, 'utf8'));
    const awards = JSON.parse(fs.readFileSync(awardsPath, 'utf8'));

    details.tt26545992.awards = '에미상 1회';
    details.tt26545992.awards_src = null;
    awards.tt26545992.awards = '에미상 1회';
    awards.tt26545992.awards_src = null;

    details.tt5875444.award_notes = ['The series received nine Primetime Emmy Award nominations.'];
    awards.tt5875444.award_notes = ['The series received nine Primetime Emmy Award nominations.'];

    fs.writeFileSync(detailsPath, JSON.stringify(details, null, 1) + '\n');
    fs.writeFileSync(awardsPath, JSON.stringify(awards, null, 1) + '\n');
    syncData(tmp);

    const errs = checkData(tmp);
    assert.ok(errs.some((e) => e.includes('[awards]') && e.includes('awards_src')));
    assert.ok(errs.some((e) => e.includes('[awards]') && e.includes('nomination-only')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('catches leading separator in length and case-mismatched OTT color key', () => {
  const tmp = copyFixture();
  try {
    const detailsPath = path.join(tmp, 'details.json');
    const details = JSON.parse(fs.readFileSync(detailsPath, 'utf8'));
    details.tt0053198.length = ' · 99분';
    fs.writeFileSync(detailsPath, JSON.stringify(details, null, 1) + '\n');

    const htmlPath = path.join(tmp, 'index.html');
    fs.writeFileSync(htmlPath, fs.readFileSync(htmlPath, 'utf8').replace("wavve:'#1a4fd6'", "Wavve:'#1a4fd6'"));

    const errs = checkData(tmp);
    assert.ok(errs.some((e) => e.includes('[format]') && e.includes('tt0053198')));
    assert.ok(errs.some((e) => e.includes('[color]') && e.includes('Wavve')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
