import assert from 'node:assert/strict';
import test from 'node:test';
import { adminSessionEnv } from './admin-session-fixture.mjs';
import { loadTs } from './load-ts.mjs';

const { GET: publicPhoto } = loadTs('src/pages/img/[...key].ts');
const { GET: staffPhoto } = loadTs('src/pages/admin/img/[...key].ts');
const { GET: reviewPhoto } = loadTs('src/pages/admin/review-image/[id]/[size].ts');
const { onRequest } = loadTs('src/middleware.ts');
const { getMenu, getWelcomePhotos } = loadTs('src/lib/db.ts');
const { readImportCandidates } = loadTs('src/lib/specials-store.ts');
const { facebookPhotoUrl, thumbKey } = loadTs('src/lib/photo-keys.ts');

const id = '12345678-1234-4234-8234-123456789abc';
const menu = 'menu/1/' + id + '.webp';
const welcome = 'welcome/' + id + '.webp';
const fb = 'facebook/2026-12-13/page_post-123.jpg';
const imported = 'special-imports/page_post-123-' + id + '.jpg';
const privateKey = 'approach-c-eval/example.jpg';
const denied = [
  '', 'approach-c-eval', 'approach-c-eval/', privateKey, '/'+privateKey,
  'approach-c-eval//example.jpg', 'approach-c-eval\\example.jpg',
  '%61pproach-c-eval/example.jpg', 'approach-c-eval%2Fexample.jpg',
  'approach-c-eval%252fexample.jpg', 'APPROACH-C-EVAL/example.jpg',
  'facebook/../'+privateKey, 'menu/%2e%2e/'+privateKey, 'welcome/%2E./'+privateKey,
  'special-imports/../'+privateKey, 'special-imports/%2e%2e%2f'+privateKey,
  'special-imports/%252e%252e%252fapproach-c-eval%252fexample.jpg',
  'special-imports/..\\'+privateKey, 'special-imports/'+privateKey,
  'special-imports/..%5capproach-c-eval%5cexample.jpg', 'facebook/'+privateKey,
  'facebook/', 'special-imports/', 'menu/', 'welcome/', 'special-imports/test.jpg\n',
  'special-imports/test.jpg?'+privateKey, 'special-imports/test.jpg%00', 'other/test.jpg',
];

// Record every operation, even when the route would normally catch an R2 error.
function fixture() {
  const calls = [];
  const bucket = {
    async get(key) {
      calls.push(['get', key]);
      return { body: 'legacy image', httpEtag: '"example"', writeHttpMetadata() {} };
    },
    async list() { calls.push(['list']); },
    async put(key) { calls.push(['put', key]); },
    async delete(key) { calls.push(['delete', key]); },
  };
  const env = { ...adminSessionEnv(), PHOTOS: bucket, REVIEW_PHOTOS: bucket, REVIEWS_PREVIEW: 'local' };
  const context = { locals: { cfEnv: env }, cookies: { get: () => ({ value: 'a'.repeat(32) }) } };
  async function read(route, key, method = 'GET') {
    const url = new URL('http://localhost' + (route === publicPhoto ? '/img/' : '/admin/img/') + key);
    const request = new Request(url, { method });
    return onRequest({ ...context, url, request }, () => route({ ...context, params: { key }, request }));
  }
  return { env, calls, context, read };
}

test('public and signed-in image routes reject private and noncanonical keys before R2', async () => {
  const { calls, read } = fixture();
  for (const key of denied) {
    for (const route of [publicPhoto, staffPhoto]) {
      for (const method of ['GET', 'HEAD']) {
        const response = await read(route, key, method);
        assert.equal(response.status, 404);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.has('etag'), false);
        assert.equal(await response.text(), 'Not found');
      }
    }
  }
  assert.deepEqual(calls, []);
});

test('Astro image proxy and review image previews cannot open evaluation objects', async () => {
  const { calls, context } = fixture();
  for (const key of denied) {
    const url = new URL('http://localhost/_image?href=' + encodeURIComponent('/img/' + key));
    const proxy = await onRequest({ ...context, url, request: new Request(url) }, () => assert.fail('proxy reached'));
    assert.equal(proxy.status, 404);
    assert.equal(proxy.headers.get('cache-control'), 'no-store');
    for (const params of [{ id: key, size: 'medium' }, { id, size: key }]) {
      const response = await reviewPhoto({ ...context, url, params });
      assert.equal(response.status, 404);
      assert.match(response.headers.get('cache-control'), /no-store/);
    }
  }
  assert.deepEqual(calls, []);
});

test('legacy photos retain their public or staff boundary and fetch the original key only', async () => {
  const { read, calls } = fixture();
  const visible = [menu, thumbKey(menu), welcome, thumbKey(welcome), fb, 'facebook/page-id.bin'];
  const staff = [imported, 'special-imports/post-123.png', 'special-imports/2026-12-13/post-123.webp'];
  for (const key of [...visible, ...staff]) {
    const isPublic = visible.includes(key);
    const response = await read(isPublic ? publicPhoto : staffPhoto, key);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'legacy image');
    assert.equal(response.headers.get('cache-control'), isPublic ? 'public, max-age=31536000, immutable' : 'no-store');
    assert.equal((await read(isPublic ? staffPhoto : publicPhoto, key)).status, 404);
  }
  assert.deepEqual(calls, [...visible, ...staff].map(key => ['get', key]));
});

test('the homepage accepts only public Facebook URLs and strips no path components', () => {
  for (const key of [...denied, menu, welcome, imported]) assert.equal(facebookPhotoUrl('/img/' + key), '');
  for (const key of [fb, 'facebook/abc-123.jpg']) assert.equal(facebookPhotoUrl('/img/' + key), '/img/' + key);
});

test('invalid stored pointers never become menu, welcome or import image links', async () => {
  const env = { DB: { prepare(sql) {
    const own = sql.includes('welcome_photos') ? welcome : sql.includes('special_imports') ? imported : menu;
    const results = [privateKey, 'special-imports/../' + privateKey, own].map((key, i) =>
      ({ id: 1, slot: i + 1, photo_key: key, image_r2_key: key }));
    return { all: async () => ({ results }) };
  } } };
  assert.deepEqual((await getMenu(env)).items.map(row => row.photo_key), [null, null, menu]);
  assert.deepEqual((await getWelcomePhotos(env)).map(row => row.photo_key), [null, null, welcome, null]);
  assert.deepEqual((await readImportCandidates(env)).map(row => row.image_r2_key), [null, null, imported]);
});

for (const kind of ['menu', 'welcome']) {
  const { POST } = loadTs('src/pages/api/' + kind + '-photo.ts');
  test(kind + ' cleanup can delete only its original photo and thumbnail', async () => {
    const { env, context, calls } = fixture();
    const own = kind === 'menu' ? menu : welcome;
    for (const key of [privateKey, 'menu/1/../../' + privateKey, fb, imported, menu.replace('/1/', '/2/'),
      kind === 'menu' ? welcome : menu, thumbKey(own), own]) {
      env.DB = { prepare: () => ({ bind() { return this; }, first: async () => ({ photo_key: key }), run: async () => ({}) }) };
      const body = new URLSearchParams({ id: '1', slot: '1', remove: '1', action: 'remove' });
      const request = new Request('http://localhost/api/' + kind + '-photo', { method: 'POST', body });
      const response = await POST({ ...context, request });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).removed, true);
      if (key !== own) assert.deepEqual(calls, []);
    }
    assert.deepEqual(calls, [['delete', own], ['delete', thumbKey(own)]]);
  });
}
