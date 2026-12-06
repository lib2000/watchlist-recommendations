import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkLookupSource } from '../scripts/check-lookup.mjs';
import {
  UrlGuardError,
  isAllowedOttHost,
  isBlockedHost,
  isJustWatchHost,
  isWikipediaHost,
  safeDecodeURIComponent,
  safeFetchOtt,
  validateOttUrl,
  verifyBearerUser,
  wikipediaLang,
} from '../supabase/functions/lookup/url-guard.ts';

const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const LOOKUP_SRC = fs.readFileSync(path.join(REPO_ROOT, 'supabase/functions/lookup/index.ts'), 'utf8');

test('lookup/index.ts passes all static security lint checks', () => {
  assert.deepEqual(checkLookupSource(LOOKUP_SRC), []);
});

test('host checks reject suffix-spoofed Wikipedia and JustWatch domains', () => {
  assert.equal(isWikipediaHost('en.wikipedia.org'), true);
  assert.equal(isWikipediaHost('ko.wikipedia.org'), true);
  assert.equal(isWikipediaHost('zh-yue.wikipedia.org'), true);
  assert.equal(wikipediaLang('ko.wikipedia.org'), 'ko');

  assert.equal(isWikipediaHost('evilwikipedia.org'), false);
  assert.equal(isWikipediaHost('not-wikipedia.org'), false);
  assert.equal(isWikipediaHost('en.evil.wikipedia.org'), false);
  assert.equal(wikipediaLang('evilwikipedia.org'), null);

  assert.equal(isJustWatchHost('justwatch.com'), true);
  assert.equal(isJustWatchHost('www.justwatch.com'), true);
  assert.equal(isJustWatchHost('eviljustwatch.com'), false);
  assert.equal(isJustWatchHost('fake-justwatch.com'), false);
});

test('validateOttUrl blocks private/loopback/link-local/metadata IPs and non-allowlisted hosts', () => {
  const hostile = [
    'http://169.254.169.254/latest/meta-data/',
    'http://localhost/admin',
    'http://localhost:8080/secret',
    'http://127.0.0.1/secret',
    'http://[::1]/secret',
    'http://10.0.0.1/internal',
    'http://10.255.255.1/',
    'http://172.16.0.1/',
    'http://192.168.1.1/',
    'http://0.0.0.0/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'https://evilwikipedia.org/wiki/Test',
    'https://evil.example/netflix.com/title/123',
    'https://user:pass@www.netflix.com/title/123',
    'https://www.netflix.com:8443/title/123',
    'file:///etc/passwd',
    'ftp://www.netflix.com/title/123',
  ];

  for (const url of hostile) {
    assert.throws(() => validateOttUrl(url), UrlGuardError, `Expected ${url} to be rejected`);
  }

  assert.equal(isBlockedHost('169.254.169.254'), true);
  assert.equal(isBlockedHost('10.1.2.3'), true);
  assert.equal(isBlockedHost('localhost'), true);
  assert.equal(isBlockedHost('[::1]'), true);
  assert.equal(isAllowedOttHost('www.netflix.com'), true);
  assert.equal(isAllowedOttHost('tv.apple.com'), true);
  assert.equal(isAllowedOttHost('app.primevideo.com'), true);
  assert.equal(isAllowedOttHost('www.tving.com'), true);
  assert.equal(isAllowedOttHost('evilnetflix.com'), false);
});

test('safeFetchOtt uses redirect: manual and blocks redirects to private or unlisted hosts', async () => {
  const redirectTargets = [
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1/internal',
    'http://10.0.0.5/admin',
    'https://evil.example/steal',
  ];

  for (const target of redirectTargets) {
    const called = [];
    const mockFetch = async (url, init) => {
      called.push({ url, redirect: init?.redirect });
      return new Response(null, { status: 302, headers: { location: target } });
    };

    await assert.rejects(
      () => safeFetchOtt('https://www.netflix.com/title/70143836', { fetchImpl: mockFetch }),
      UrlGuardError,
    );
    assert.equal(called.length, 1, `Must never fetch redirected private/unlisted target ${target}`);
    assert.equal(called[0].redirect, 'manual');
  }
});

test('safeFetchOtt follows relative redirects within allowlisted OTT hosts and stops loops', async () => {
  const seen = [];
  const res = await safeFetchOtt('https://www.netflix.com/title/70143836', {
    fetchImpl: async (url) => {
      seen.push(url);
      if (seen.length === 1) {
        return new Response(null, { status: 301, headers: { location: '/kr/title/70143836' } });
      }
      return new Response('<title>Breaking Bad | Netflix</title>', { status: 200 });
    },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(seen, [
    'https://www.netflix.com/title/70143836',
    'https://www.netflix.com/kr/title/70143836',
  ]);

  await assert.rejects(
    () =>
      safeFetchOtt('https://www.netflix.com/title/1', {
        fetchImpl: async () => new Response(null, { status: 302, headers: { location: '/title/1' } }),
        maxRedirects: 2,
      }),
    UrlGuardError,
  );
});

test('safeDecodeURIComponent guards malformed % sequences without throwing', () => {
  assert.equal(safeDecodeURIComponent('%E0%A4%A'), null);
  assert.equal(safeDecodeURIComponent('%ZZ'), null);
  assert.equal(safeDecodeURIComponent('/kr/%EC%98%81%ED%99%94'), '/kr/영화');
});

test('verifyBearerUser skips /auth/v1/user fetch when Authorization is not Bearer', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    return new Response('{}', { status: 200 });
  };

  assert.equal(await verifyBearerUser('', 'https://sb.test', 'anon', mockFetch), false);
  assert.equal(await verifyBearerUser('Basic abc123', 'https://sb.test', 'anon', mockFetch), false);
  assert.equal(await verifyBearerUser('Bearer   ', 'https://sb.test', 'anon', mockFetch), false);
  assert.equal(calls, 0);

  assert.equal(await verifyBearerUser('Bearer valid-jwt', 'https://sb.test', 'anon', mockFetch), true);
  assert.equal(calls, 1);
});

test('end-to-end Deno.serve handler returns 401 without calling /auth/v1/user and 400 on SSRF / malformed %', async () => {
  let handler = null;
  const origDeno = globalThis.Deno;
  const origFetch = globalThis.fetch;
  const fetchedUrls = [];

  globalThis.Deno = {
    serve: (fn) => {
      handler = fn;
    },
    env: {
      get: (k) => (k === 'SUPABASE_URL' ? 'https://sb.test' : k === 'SUPABASE_ANON_KEY' ? 'anon-key' : undefined),
    },
  };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    fetchedUrls.push({ url: u, redirect: init?.redirect });
    if (u === 'https://sb.test/auth/v1/user') {
      return new Response(JSON.stringify({ id: 'u1' }), { status: 200 });
    }
    if (u === 'https://www.netflix.com/title/redirect-ssrf') {
      return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
    }
    throw new Error(`Unexpected outbound fetch to ${u}`);
  };

  try {
    await import('../supabase/functions/lookup/index.ts');
    assert.ok(handler, 'Expected Deno.serve handler to be registered');

    const post = (body, auth) =>
      handler(
        new Request('https://fn.test/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
          body: JSON.stringify(body),
        }),
      );

    // 1. Missing / non-Bearer Authorization skips /auth/v1/user completely
    const unauth = await post({ q: 'Dune' }, 'Basic nope');
    assert.equal(unauth.status, 401);
    assert.equal(fetchedUrls.length, 0);

    // 2. Hostile inputs return 400 and never fetch internal/spoofed URLs
    for (const q of [
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost:3000/secret',
      'http://10.0.0.1/admin',
      'https://evilwikipedia.org/wiki/Breaking_Bad',
      'https://en.wikipedia.org/wiki/%E0%A4%A',
      'https://www.justwatch.com/kr/%ZZ',
      'https://www.netflix.com/title/redirect-ssrf',
    ]) {
      fetchedUrls.length = 0;
      const res = await post({ q }, 'Bearer good-token');
      assert.equal(res.status, 400, `Expected 400 for ${q}, got ${res.status}`);
      const nonAuthFetches = fetchedUrls.filter((f) => f.url !== 'https://sb.test/auth/v1/user');
      for (const f of nonAuthFetches) {
        assert.equal(f.url, 'https://www.netflix.com/title/redirect-ssrf');
        assert.equal(f.redirect, 'manual');
      }
    }
  } finally {
    globalThis.Deno = origDeno;
    globalThis.fetch = origFetch;
  }
});
