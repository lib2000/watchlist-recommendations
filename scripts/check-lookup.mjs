#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

export function checkLookupSource(src) {
  const errors = [];

  if (/\/wikipedia\\\.org\$\//.test(src) || /\/justwatch\\\.com\$\//.test(src)) {
    errors.push(
      '[ssrf] Unanchored host regex (/wikipedia\\.org$/ or /justwatch\\.com$/) matches suffix-spoofed domains like evilwikipedia.org. Use isWikipediaHost() / isJustWatchHost() from ./url-guard.ts.'
    );
  }

  if (/redirect\s*:\s*["']follow["']/.test(src)) {
    errors.push(
      '[ssrf] Found redirect: "follow" on outbound fetch. Use safeFetchOtt() with redirect: "manual" and per-hop URL validation instead.'
    );
  }

  if (/(?<![A-Za-z0-9_$])decodeURIComponent\s*\(/.test(src)) {
    errors.push(
      '[input] Raw decodeURIComponent() throws URIError on malformed % sequences. Use safeDecodeURIComponent() from ./url-guard.ts and return HTTP 400.'
    );
  }

  if (/fetch\([^\n]*\/auth\/v1\/user/.test(src)) {
    errors.push(
      '[auth] Inline /auth/v1/user fetch runs before validating the Bearer prefix. Use verifyBearerUser() from ./url-guard.ts so non-Bearer requests skip the network call.'
    );
  }

  if (/\/\/\s*logged-in users only\b/i.test(src)) {
    errors.push(
      '[comment] Redundant comment "// logged-in users only" restates code. Delete it.'
    );
  }

  if (!/validateOttUrl|safeFetchOtt/.test(src)) {
    errors.push(
      '[ssrf] Missing OTT URL allowlist validation. Use validateOttUrl() and safeFetchOtt() from ./url-guard.ts in fromOtt()/pageTitles().'
    );
  }

  return errors;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const fileArg = process.argv[2] || path.join(process.cwd(), 'supabase/functions/lookup/index.ts');
  const src = fs.readFileSync(fileArg, 'utf8');
  const errors = checkLookupSource(src);
  if (errors.length) {
    console.error(`Lookup security check failed with ${errors.length} error(s):`);
    for (const err of errors) console.error(' - ' + err);
    process.exit(1);
  }
  console.log('Lookup security check passed.');
}
