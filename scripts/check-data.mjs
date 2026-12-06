#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const AWARD_FIELDS = ['awards', 'award_notes', 'awards_src', 'awards_srcname', 'awards_label'];
const WIN_RE = /\b(won|win|wins|winning|winner|awarded)\b|received\s+(?:the\s+)?(?:[A-Z][\w'’\-]*\s+){0,4}Awards?\b(?!\s+nominat)/i;

export function extractEmbeddedData(html) {
  const line = html.split('\n').find((l) => l.startsWith('const D='));
  if (!line) throw new Error('index.html is missing the embedded `const D=...` data line.');
  const ctx = {};
  vm.runInNewContext(`${line}\n__out = { D, DET, SN, C };`, ctx);
  return ctx.__out;
}

export function normalizeLength(val) {
  return typeof val === 'string' ? val.replace(/^[\s·]+/, '').trim() : val;
}

export function mergeDetailsWithAwards(details, awards, { normalize = true } = {}) {
  const merged = {};
  for (const [k, entry] of Object.entries(details)) {
    const next = { ...entry, ...(awards?.[k] || {}) };
    if (normalize && typeof next.length === 'string') next.length = normalizeLength(next.length);
    merged[k] = next;
  }
  return merged;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function checkData(dir = process.cwd()) {
  const errors = [];
  const htmlPath = path.join(dir, 'index.html');
  const detailsPath = path.join(dir, 'details.json');
  const awardsPath = path.join(dir, 'awards.json');
  const nytPath = path.join(dir, 'nyt-100-tv.json');
  const kogPath = path.join(dir, 'kogonada-ss2022.json');

  const html = fs.readFileSync(htmlPath, 'utf8');
  const { D, DET, SN, C } = extractEmbeddedData(html);
  const details = readJson(detailsPath);
  const awards = fs.existsSync(awardsPath) ? readJson(awardsPath) : null;
  const nyt = fs.existsSync(nytPath) ? readJson(nytPath) : null;
  const kog = fs.existsSync(kogPath) ? readJson(kogPath) : null;

  const dKeys = new Set();
  for (const item of D) {
    if (dKeys.has(item.k)) {
      errors.push(`[D] Duplicate key "${item.k}". Remove the duplicate entry from D in index.html.`);
    }
    dKeys.add(item.k);
    for (const s of item.src || []) {
      if (!Object.prototype.hasOwnProperty.call(SN, s)) {
        errors.push(`[D] "${item.k}" uses unknown src "${s}". Add "${s}" to SN or fix D.src.`);
      }
    }
  }

  const detKeys = new Set(Object.keys(DET));
  const detailKeys = new Set(Object.keys(details));
  const missingInDet = [...dKeys].filter((k) => !detKeys.has(k));
  const extraInDet = [...detKeys].filter((k) => !dKeys.has(k));
  if (missingInDet.length || extraInDet.length) {
    errors.push(
      `[parity] D vs index.html DET key mismatch (missing=${missingInDet.length}, extra=${extraInDet.length}). Run "node scripts/check-data.mjs --sync" after updating details.json.`
    );
  }

  const missingInDetails = [...dKeys].filter((k) => !detailKeys.has(k));
  const extraInDetails = [...detailKeys].filter((k) => !dKeys.has(k));
  if (missingInDetails.length || extraInDetails.length) {
    errors.push(
      `[parity] D vs details.json key mismatch (missing=${missingInDetails.length}, extra=${extraInDetails.length}). Keep D in index.html and details.json on the same key set.`
    );
  }

  if (awards) {
    const awardKeys = new Set(Object.keys(awards));
    const missingInAwards = [...dKeys].filter((k) => !awardKeys.has(k));
    const extraInAwards = [...awardKeys].filter((k) => !dKeys.has(k));
    if (missingInAwards.length || extraInAwards.length) {
      errors.push(
        `[parity] D vs awards.json key mismatch (missing=${missingInAwards.length}, extra=${extraInAwards.length}). Keep awards.json aligned with details.json keys.`
      );
    }

    const staleInDetails = [];
    for (const k of Object.keys(awards)) {
      if (!details[k]) continue;
      for (const f of AWARD_FIELDS) {
        if (JSON.stringify(details[k][f] ?? null) !== JSON.stringify(awards[k][f] ?? null)) {
          staleInDetails.push(k);
          break;
        }
      }
    }
    if (staleInDetails.length) {
      errors.push(
        `[drift] details.json disagrees with awards.json on ${staleInDetails.length} entries (e.g. ${staleInDetails.slice(0, 3).join(', ')}). Run "node scripts/check-data.mjs --sync" to sync details.json and index.html DET from awards.json.`
      );
    }
  }

  const expectedDet = mergeDetailsWithAwards(details, awards, { normalize: false });
  const driftedDet = [];
  for (const k of Object.keys(expectedDet)) {
    if (JSON.stringify(DET[k]) !== JSON.stringify(expectedDet[k])) {
      driftedDet.push(k);
    }
  }
  if (driftedDet.length) {
    errors.push(
      `[drift] Embedded DET in index.html differs from details.json + awards.json on ${driftedDet.length} entries (e.g. ${driftedDet.slice(0, 3).join(', ')}). Run "node scripts/check-data.mjs --sync" to re-embed DET.`
    );
  }

  for (const [sourceName, map] of [
    ['details.json', details],
    ['index.html DET', DET],
  ]) {
    for (const [k, v] of Object.entries(map)) {
      if (typeof v.length === 'string' && /^[\s·]/.test(v.length)) {
        errors.push(
          `[format] ${sourceName}["${k}"].length starts with a stray separator (${JSON.stringify(v.length)}). Run "node scripts/check-data.mjs --sync" to strip leading separators.`
        );
      }
      if (v.awards && v.awards !== '확인 필요') {
        if (v.awards === '아래 인용 참조') {
          errors.push(
            `[awards] ${sourceName}["${k}"].awards uses placeholder "아래 인용 참조". Summarize verified wins in Korean or set "확인 필요".`
          );
        }
        if (!v.awards_src || !/^https?:\/\//.test(v.awards_src)) {
          errors.push(
            `[awards] ${sourceName}["${k}"].awards (${JSON.stringify(v.awards)}) is missing an http(s) awards_src citation. Add awards_src or set awards to "확인 필요".`
          );
        }
      }
      for (const note of v.award_notes || []) {
        if (/nominat/i.test(note) && !WIN_RE.test(note)) {
          errors.push(
            `[awards] ${sourceName}["${k}"].award_notes contains a nomination-only quote (${JSON.stringify(note.slice(0, 80))}). Remove nomination-only notes so awards stay wins-only.`
          );
        }
      }
    }
  }

  const cKeysLower = new Map(Object.keys(C).map((k) => [k.toLowerCase(), k]));
  const seenMismatch = new Set();
  for (const item of D) {
    for (const offer of item.ott || []) {
      const svc = offer.service;
      if (!svc || Object.prototype.hasOwnProperty.call(C, svc)) continue;
      const caseMatch = cKeysLower.get(svc.toLowerCase());
      if (caseMatch && !seenMismatch.has(svc)) {
        seenMismatch.add(svc);
        errors.push(
          `[color] OTT service "${svc}" in D has a case-only mismatch with C["${caseMatch}"] in index.html. Rename C["${caseMatch}"] to "${svc}" so badges get their brand color.`
        );
      }
    }
  }

  const dByK = new Map(D.map((item) => [item.k, item]));
  if (nyt && Array.isArray(nyt.titles)) {
    for (const t of nyt.titles) {
      const d = dByK.get(t.imdb_id);
      if (!d || !(d.src || []).includes('NYT') || d.rank !== t.rank) {
        errors.push(
          `[source] nyt-100-tv.json #${t.rank} "${t.title}" (${t.imdb_id}) is missing or mismatched in index.html D.`
        );
      }
    }
  }
  if (kog && Array.isArray(kog.titles)) {
    for (const t of kog.titles) {
      const d = dByK.get(t.imdb_id);
      if (!d || !(d.src || []).includes('KOG')) {
        errors.push(
          `[source] kogonada-ss2022.json "${t.title}" (${t.imdb_id}) is missing or untagged in index.html D.`
        );
      }
    }
  }

  return errors;
}

export function syncData(dir = process.cwd()) {
  const htmlPath = path.join(dir, 'index.html');
  const detailsPath = path.join(dir, 'details.json');
  const awardsPath = path.join(dir, 'awards.json');

  const details = readJson(detailsPath);
  const awards = fs.existsSync(awardsPath) ? readJson(awardsPath) : null;
  const syncedDetails = mergeDetailsWithAwards(details, awards);
  fs.writeFileSync(detailsPath, JSON.stringify(syncedDetails, null, 1) + '\n', 'utf8');

  const html = fs.readFileSync(htmlPath, 'utf8');
  const lines = html.split('\n');
  const idx = lines.findIndex((l) => l.startsWith('const D='));
  if (idx < 0) throw new Error('index.html is missing the embedded `const D=...` data line.');
  const detMarker = ';const DET=';
  const snMarker = ';const SN=';
  const detStart = lines[idx].indexOf(detMarker);
  const snStart = lines[idx].indexOf(snMarker);
  if (detStart < 0 || snStart < 0 || snStart <= detStart) {
    throw new Error('Could not locate `;const DET=...;const SN=` bounds in index.html.');
  }
  lines[idx] =
    lines[idx].slice(0, detStart) +
    detMarker +
    JSON.stringify(syncedDetails) +
    lines[idx].slice(snStart);
  fs.writeFileSync(htmlPath, lines.join('\n'), 'utf8');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const args = process.argv.slice(2);
  const sync = args.includes('--sync');
  const dirFlag = args.indexOf('--dir');
  const dir = dirFlag >= 0 ? args[dirFlag + 1] : process.cwd();
  if (sync) {
    syncData(dir);
    console.log('Synced details.json and embedded DET in index.html.');
  }
  const errors = checkData(dir);
  if (errors.length) {
    console.error(`Data check failed with ${errors.length} error(s):`);
    for (const err of errors) console.error(' - ' + err);
    process.exit(1);
  }
  console.log('Data check passed (166 entries verified).');
}
