import assert from 'node:assert/strict';
import test from 'node:test';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { adminSessionEnv } from './admin-session-fixture.mjs';
import { builtRoute } from './built-output.mjs';
import { loadTs } from './load-ts.mjs';

const container = await AstroContainer.create();
const manage = (await builtRoute('admin/reviews')).default;
const legacy = (await builtRoute('admin/welcome-photos')).default;
const gallery = (await builtRoute('reviews')).default;
const galleryFragment = (await builtRoute('admin/review-gallery')).default;
const login = (await builtRoute('admin')).default;
const { uploadMessage, uploadResult } = loadTs('src/lib/review-feedback.ts');
const origin = 'https://grayznbuffalo.com';
const cookie = 'gb_session=' + 'a'.repeat(32);
const photoId = '01910000-1234-4010-8012-000000000001';
function envWithPhotos(food = []) {
  const prepare = sql => ({
    bind() { return this; },
    async first() { return null; },
    async all() {
      if (sql.includes('FROM welcome_photos')) return { results: [{ slot: 1, alt: 'Existing description', caption: 'Existing caption', orientation: 'landscape' }] };
      if (sql.includes('FROM items i')) return { results: [{ id: 17, name: 'Test burger', category: 'Burgers' }] };
      if (sql.includes("status = 'approved' AND category = 'food'")) return { results: food };
      return { results: [] };
    },
  });
  return {
    ...adminSessionEnv(),
    DB: { prepare, withSession: () => ({ prepare }) },
    REVIEWS_PREVIEW: 'staff-production',
    REVIEW_PHOTOS: {},
    REVIEW_IMAGES: {},
    TURNSTILE_SITEKEY: 'test-sitekey',
    TURNSTILE_SECRET: 'test-secret',
  };
}
function render(page, path, env, signedIn = true) {
  return container.renderToResponse(page, {
    request: new Request(origin + path, { headers: signedIn ? { cookie } : {} }),
    locals: { runtime: { env } },
  });
}

test('upload result handling covers success, Turnstile, expired forms, edge errors and unexpected responses', async () => {
  for (const [status, body, expected] of [
    [201, { code: 'submitted' }, 'submitted'],
    [403, { code: 'verification' }, 'verification'],
    [403, { code: 'stale-form' }, 'stale-form'],
    [409, { code: 'duplicate' }, 'duplicate'],
    [500, { code: 'submitted' }, 'unavailable'],
    [200, { code: 'submitted' }, 'unavailable'],
    [403, 'Forbidden', 'stale-form'],
    [413, 'edge limit', 'too-large'],
    [404, 'Not found', 'session'],
    [502, '<html>bad gateway</html>', 'unavailable'],
  ]) {
    const response = typeof body === 'string' ? new Response(body, { status }) : Response.json(body, { status });
    assert.equal(await uploadResult(response), expected);
    assert.ok(uploadMessage(expected));
  }
  assert.equal(uploadMessage('toString'), '');
});

test('private gallery serves accessible live regions and native success and error feedback', async () => {
  const env = envWithPhotos();
  assert.equal((await render(gallery, '/reviews', env, false)).status, 404);
  for (const [result, role] of [['submitted', 'status'], ['stale-form', 'alert'], ['verification', 'alert']]) {
    const response = await render(gallery, '/reviews?result=' + result, env);
    const html = await response.text();
    assert.match(html, new RegExp('data-upload-fallback[^>]*role="' + role + '"[^>]*>' + uploadMessage(result)));
    assert.match(html, /data-upload-status[^>]*role="status"/);
    assert.match(html, /data-upload-error[^>]*role="alert"/);
  }
});

test('combined admin preserves navigation, authenticated legacy redirect, existing Welcome data, and the menu workflow', async () => {
  const env = envWithPhotos();
  assert.equal((await render(legacy, '/admin/welcome-photos', env, false)).headers.get('location'), '/admin?next=/admin/welcome-photos');
  assert.equal((await render(legacy, '/admin/welcome-photos', env)).headers.get('location'), '/admin/reviews#welcome-photos');
  const html = await (await render(manage, '/admin/reviews', env)).text();
  assert.ok(html.indexOf('Customer Photo Moderation') < html.indexOf('Featured Menu Photos'));
  assert.ok(html.indexOf('Featured Menu Photos') < html.indexOf('Welcome Photos'));
  assert.match(html, /href="#menu-assignment"[^>]*>Feature a menu photo/);
  assert.match(html, /id="menu-assignment"[^>]*tabindex="-1"/);
  assert.match(html, /No approved Food photos are available/);
  assert.match(html, /href="\/admin\/reviews" aria-current="page"[^>]*>Photos/);
  assert.match(html, /href="\/reviews" target="_blank" rel="noopener noreferrer"[^>]*>Preview Photos &amp; Reviews \(Staff Only\)/);
  assert.match(html, /href="\/menu" target="_blank" rel="noopener noreferrer"[^>]*>View Public Menu/);
  assert.match(html, /aria-controls="admin-destinations"/);
  assert.match(html, /Existing caption/);
  const eligible = envWithPhotos([{ id: photoId, description: 'Approved pretzel' }]);
  const assigned = await (await render(manage, '/admin/reviews?item=17', eligible)).text();
  assert.match(assigned, /name="item_id" value="17"/);
  assert.match(assigned, /Approved pretzel/);
  assert.match(assigned, /value="feature"/);
  delete env.REVIEWS_PREVIEW;
  const welcomeOnly = await (await render(manage, '/admin/reviews', env)).text();
  assert.doesNotMatch(welcomeOnly, /Customer Photo Moderation|Featured Menu Photos/);
  assert.match(welcomeOnly, /Existing caption/);
});

test('featured menu photo picker reads bounded keyset pages and keeps the current association selectable', async () => {
  const id = n => `01910000-1234-4010-8012-${String(n).padStart(12, '0')}`;
  const stamp = n => `2026-12-01 10:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  const rows = Array.from({ length: 120 }, (_, i) => ({ id: id(i + 1), description: `Food ${i + 1}`, updated_at: stamp(120 - i) }));
  const current = { id: id(999), description: 'Older featured wings', updated_at: '2025-01-01 00:00:00' };
  const calls = [];
  const prepare = sql => {
    const statement = {
      args: [],
      bind(...args) { statement.args = args; return statement; },
      async first() {
        calls.push({ sql, args: statement.args });
        if (sql.includes('FROM review_menu_photos')) return { photo_id: current.id, revision: id(500) };
        if (sql.includes('WHERE id = ?')) return statement.args[0] === current.id ? current : null;
        return null;
      },
      async all() {
        calls.push({ sql, args: statement.args });
        if (sql.includes('FROM items i')) return { results: [{ id: 17, name: 'Test burger', category: 'Burgers' }] };
        if (!sql.includes("status = 'approved' AND category = 'food'")) return { results: [] };
        const limit = statement.args.at(-1);
        const [date, before] = statement.args.length === 3 ? statement.args : [];
        const page = rows.filter(row => !date || row.updated_at < date || (row.updated_at === date && row.id < before));
        return { results: page.slice(0, limit) };
      },
    };
    return statement;
  };
  const env = { ...envWithPhotos(), DB: { prepare, withSession: () => ({ prepare }) } };
  const foodQueries = () => calls.filter(call => call.sql.includes("status = 'approved' AND category = 'food'") && call.sql.includes('LIMIT'));

  const first = await (await render(manage, '/admin/reviews?item=17', env)).text();
  const [query] = foodQueries();
  assert.match(query.sql, /SELECT id, description, updated_at FROM review_photos/);
  assert.match(query.sql, /ORDER BY updated_at DESC, id DESC LIMIT \?/);
  assert.deepEqual(query.args, [51]);
  assert.equal((first.match(/<option value="01910000-/g) ?? []).length, 51, 'page of 50 plus current association');
  assert.match(first, /Older featured wings/);
  assert.doesNotMatch(first, />Food 51 ·/);
  const next = first.match(/href="([^"]*photos_before=[^"]*)"[^>]*>Older photos/);
  assert.ok(next, 'older page link');
  assert.doesNotMatch(first, /Newest photos/);

  calls.length = 0;
  const second = await (await render(manage, next[1].replaceAll('&amp;', '&'), env)).text();
  assert.deepEqual(foodQueries()[0].args, [rows[49].updated_at, rows[49].id, 51]);
  assert.match(second, />Food 51 ·/);
  assert.doesNotMatch(second, />Food 50 ·/);
  assert.match(second, /Newest photos/);

  for (const bad of ['x~y', `${stamp(1)}~not-an-id`, `${stamp(1)}~${id(1)}~extra`, `2026-12-01T10:00:00Z~${id(1)}`]) {
    calls.length = 0;
    await render(manage, `/admin/reviews?item=17&photos_before=${encodeURIComponent(bad)}`, env);
    assert.deepEqual(foodQueries()[0].args, [51], bad);
  }

  calls.length = 0;
  await render(manage, '/admin/reviews', env);
  assert.deepEqual(foodQueries()[0].args, [1], 'existence check reads one row without a selected item');
});

test('staff gallery fragment has private headers and the mobile control is absent from login', async () => {
  const env = envWithPhotos();
  assert.equal((await render(galleryFragment, '/admin/review-gallery', env, false)).status, 404);
  const signedIn = await render(galleryFragment, '/admin/review-gallery?category=bar', env);
  assert.equal(signedIn.status, 200);
  assert.match(signedIn.headers.get('cache-control'), /no-store/);
  assert.match(await signedIn.text(), /No photos in The Bar yet/);
  const signedOut = await render(login, '/admin', env, false);
  assert.doesNotMatch(await signedOut.text(), /aria-controls="admin-destinations"/);
});
