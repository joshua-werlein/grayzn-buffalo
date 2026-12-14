// Compare whole, literal R2 keys. Never decode, resolve or strip path segments.
// Only these application namespaces are readable. Custody objects under
// approach-c-eval/ are outside both public and staff access.
const MENU = /^menu\/\d+\/[0-9a-f-]{36}(@600)?\.webp$/;
const WELCOME = /^welcome\/[0-9a-f-]{36}(@600)?\.webp$/;
const FACEBOOK = /^facebook\/(?:\d{4}-\d{2}-\d{2}\/)?[A-Za-z0-9_-]+\.(?:jpg|png|webp|gif|bin)$/;
const IMPORT = /^special-imports\/(?:\d{4}-\d{2}-\d{2}\/)?[A-Za-z0-9_-]+\.(?:jpg|png|webp|gif|bin)$/;

function siteKey(key: unknown): key is string {
  return typeof key === 'string' && key.length <= 1024 && !key.startsWith('approach-c-eval/');
}

export function isPublicPhotoKey(key: unknown): key is string {
  return siteKey(key) && (MENU.test(key) || WELCOME.test(key) || FACEBOOK.test(key));
}

export function isImportPhotoKey(key: unknown): key is string {
  return siteKey(key) && IMPORT.test(key);
}

export function facebookPhotoUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/img/')) return '';
  const key = value.slice('/img/'.length);
  return siteKey(key) && FACEBOOK.test(key) ? value : '';
}

type PhotoOwner = number | 'welcome';

// D1 holds full-sized keys. A menu item may only retire its own pair.
export function isUploadKey(key: unknown, owner: PhotoOwner): key is string {
  if (!siteKey(key) || key.endsWith('@600.webp')) return false;
  return owner === 'welcome'
    ? WELCOME.test(key)
    : MENU.test(key) && key.startsWith('menu/' + owner + '/');
}

export const thumbKey = (key: string) => key.replace(/\.webp$/, '@600.webp');

export async function dropUpload(env: any, key: unknown, owner: PhotoOwner) {
  if (!isUploadKey(key, owner) || !env.PHOTOS) return;
  // The row is already updated. Failed object cleanup must not undo a save.
  await Promise.allSettled([env.PHOTOS.delete(key), env.PHOTOS.delete(thumbKey(key))]);
}
