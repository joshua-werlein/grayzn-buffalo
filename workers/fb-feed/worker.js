import {sectionRequest,captureReading} from './section-request.js';
import {appendReading,structured,PIN} from './section-ledger.js';
import {selectFormat,resolveSections,nextReading,context,strategyOf} from './section-reader.js';
import {buildExtractionRequest, buildWeeklyLunchExtractionRequest, buildMexicanNightExtractionRequest,buildReliableExtractionRequest} from './extraction.js';
import {IMAGE_VERIFICATION_CONFLICT,analyzeDailyEvidence,normalizeEvidenceOffer,factKey,serviceFromEvidence,normalizeWeeklyRange,weeklyEntryEvidence,sameMealFacts,sameMenuItemFacts,hasUnresolvedUncertainty,withoutAbsentPriceNotes} from './evidence.js';
import {isFullDayClosure} from '../../src/lib/special-closure.js';
import {hoursEnabled,hoursReplayEnabled,replayHoursPost,runHoursPipeline} from './temporary-hours.js';
import {HOURS_EXTRACT_DETAIL} from './temporary-hours-store.js';
import { classifyCaption, parserVersionFor, confidentMexicanNightCaption } from './classify.js';
import { reconcileToday, pruneImportHistory, reconcileWeeklyLunch, reconcileMexicanNight } from './guarded-auto.js';
import {reconcileWingWednesday,recordWingScan} from './wing-wednesday.js';
import {ensureAutomaticWeek} from './auto-week.js';
import {AI_RETRY_DELAY_SECONDS,MAX_IMPORT_ATTEMPTS,OWNS_ATTEMPT_SQL,isTransientFailure,claimImportAttempt,attemptEvent,saveAttemptImage,finishImportAttempt,retireImportAttempts} from './recovery.js';
import {validateEvidence, validateWeeklyLunch, validateMexicanNight, singleDayLunchEvidence, singleDayLunchEvidenceV2, validateCurrentDay, hasWeeklyLunchEvidence, WEEKLY_LUNCH_SHAPE_ERROR, MEXICAN_NIGHT_SHAPE_ERROR, WEEKDAY_ENCODING_MISMATCH} from './reconcile.js';
import {WEBHOOK_PATH, handleFacebookWebhook} from './webhook.js';
import {expireDelivery,reconcileDelivery,completeDeliveryReading,recoveredDeliveryReading,deliveryReadingsAgree} from './delivery.js';
import {observeDeliveryOutcome,observeDailyOutcome} from './alert-outcomes.js';
import {beginAlertScan,finishAlertScan,dispatchVerifiedAlerts} from './alert-runtime.js';
import {reconcileEvents} from './event-store.js';
import {retailPromotionCue} from './events.js';
import {GRAPH_API_VERSION} from './graph.js';
import {deliveryWindow} from '../../src/lib/delivery.js';

const TIME_ZONE = 'America/Chicago';
const FEED_KEY = 'fb:feed';
const MAX_POSTS = 4;
// Retain retired media beyond the four-day public stale limit, plus a buffer
// for KV propagation and the endpoint's 60-second edge/browser cache.
const IMAGE_RETENTION_MS = (4 * 24 * 60 * 60 + 5 * 60) * 1000;

const RESPONSE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
};

const datePartsFormatter = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const displayDateFormatter = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, month: 'short', day: 'numeric' });
const hourFormatter = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, hour: 'numeric', hour12: false });

function chicagoDateParts(value = new Date()) {
  return Object.fromEntries(datePartsFormatter.formatToParts(value).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}
function chicagoDate(value = new Date()) {
  const { year, month, day } = chicagoDateParts(value);
  return `${year}-${month}-${day}`;
}
function chicagoCalendarOffset(value, offset) {
  const { year, month, day } = chicagoDateParts(value);
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) + offset)).toISOString().slice(0, 10);
}
function postedLabel(createdTime, now = new Date()) {
  const postDate = chicagoDate(new Date(createdTime));
  if (postDate === chicagoDate(now)) return 'Posted today';
  if (postDate === chicagoCalendarOffset(now, -1)) return 'Posted yesterday';
  return `Posted ${displayDateFormatter.format(new Date(createdTime))}`;
}
function cleanMessage(value) {
  if (typeof value !== 'string') return '';
  // Graph API messages are normally clean, but never surface a trailing UI affordance
  // if Meta includes one in a future response shape.
  return value.replace(/(?:\r?\n)?(?:See more|See less)\s*$/i, '').trim();
}
// Outbound fetches are bounded: a stalled Graph or image CDN response must not
// hold a cron or queue invocation open. A timeout surfaces as a transient
// failure ("TimeoutError"), never as a complete scan or a usable image.
const GRAPH_TIMEOUT_MS = 15000;
const IMAGE_TIMEOUT_MS = 20000;
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** The body, or null when it is (or declares itself) larger than max. */
export async function readCappedBody(response, max) {
  const declared = response.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > max) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}
const IMAGE_FORMATS = {
  'image/jpeg': { extension: 'jpg', contentType: 'image/jpeg' },
  'image/png': { extension: 'png', contentType: 'image/png' },
  'image/webp': { extension: 'webp', contentType: 'image/webp' },
  'image/gif': { extension: 'gif', contentType: 'image/gif' },
};

export function imageFormat(contentType) {
  const normalized = typeof contentType === 'string' ? contentType.split(';', 1)[0].trim().toLowerCase() : '';
  return IMAGE_FORMATS[normalized] ?? {
    extension: 'bin',
    contentType: normalized.startsWith('image/') ? normalized : 'application/octet-stream',
  };
}

function normalizedImageUrl(value) {
  try {
    const url = new URL(value);
    // Facebook CDN query strings can be transient. The path is the more
    // stable fallback identity when Graph does not provide updated_time.
    return `${url.origin}${url.pathname}`;
  } catch {
    return String(value ?? '');
  }
}

export function imageSourceVersion(post) {
  if (typeof post.updated_time === 'string' && post.updated_time) return `updated:${post.updated_time}`;
  return `image:${normalizedImageUrl(post.full_picture)}`;
}

export function shouldRefreshImage(post, previousPost) {
  if (!post.full_picture) return false;
  if (!imageKeyFromPost(previousPost ?? {})) return true;
  return previousPost?.imageSourceVersion !== imageSourceVersion(post);
}

async function versionToken(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).slice(0, 10).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function imageKey(postId, token, extension) {
  return `facebook/${postId.replace(/[^A-Za-z0-9_-]/g, '_')}-${token}.${extension}`;
}
// A shared R2 binding can access other namespaces. Check the returned key
// at every boundary, including legacy KV reads and paginated cleanup.
const feedKey = key => typeof key === 'string' &&
  /^facebook\/(?:\d{4}-\d{2}-\d{2}\/)?[A-Za-z0-9_-]+\.(?:jpg|png|webp|gif|bin)$/.test(key);
const importKey = key => typeof key === 'string' &&
  /^special-imports\/(?:\d{4}-\d{2}-\d{2}\/)?[A-Za-z0-9_-]+\.(?:jpg|png|webp|gif|bin)$/.test(key);
function imageKeyFromPost(post) {
  if (feedKey(post.imageKey)) return post.imageKey;
  if (typeof post.imageUrl === 'string' && post.imageUrl.startsWith('/img/') && feedKey(post.imageUrl.slice(5))) return post.imageUrl.slice(5);
  return null;
}
function emptyFeed() {
  return { updatedAt: new Date().toISOString(), posts: [] };
}
async function saveImage(post, env, previousPost) {
  if (!post.full_picture) return { imageKey: null, imageUrl: null };
  const sourceVersion = imageSourceVersion(post);
  if (!shouldRefreshImage(post, previousPost)) {
    const key = imageKeyFromPost(previousPost);
    return { imageKey: key, imageUrl: `/img/${key}`, imageSourceVersion: sourceVersion };
  }
  try {
    const response = await fetch(post.full_picture, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Facebook image returned ${response.status}`);
    const format = imageFormat(response.headers.get('content-type'));
    // A declared length streams straight to R2; otherwise buffer, capped.
    const declared = response.headers.get('content-length');
    const known = declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) <= IMAGE_MAX_BYTES;
    const body = known ? response.body : await readCappedBody(response, IMAGE_MAX_BYTES);
    if (!body) throw new Error('Facebook image is too large');
    const key = imageKey(post.id, await versionToken(sourceVersion), format.extension);
    await env.PHOTOS.put(key, body, { httpMetadata: { contentType: format.contentType } });
    return { imageKey: key, imageUrl: `/img/${key}`, imageSourceVersion: sourceVersion };
  } catch (error) {
    const previousKey = imageKeyFromPost(previousPost ?? {});
    console.error('Unable to store Facebook post image', { postId: post.id, error: String(error) });
    return previousKey
      ? { imageKey: previousKey, imageUrl: `/img/${previousKey}`, imageSourceVersion: previousPost?.imageSourceVersion }
      : { imageKey: null, imageUrl: null, imageSourceVersion: sourceVersion };
  }
}

function safePostId(postId) {
  return String(postId).replace(/[^A-Za-z0-9_-]/g, '_');
}

function belongsToLivePost(key, livePostIds) {
  return Array.from(livePostIds).some((postId) => {
    const base = `facebook/${safePostId(postId)}`;
    return key === base || key.startsWith(`${base}-`) || key.startsWith(`${base}.`);
  });
}

async function pruneFeedImages(env, protectedPosts, now) {
  const livePostIds = new Set(protectedPosts.map((post) => post.id));
  const protectedKeys = new Set(protectedPosts.map(imageKeyFromPost).filter(Boolean));
  // Extensionless legacy objects participate in retention only, never serving.
  for (const post of protectedPosts) {
    if (typeof post.imageKey === 'string') protectedKeys.add(post.imageKey);
    if (typeof post.imageUrl === 'string' && post.imageUrl.startsWith('/img/')) protectedKeys.add(post.imageUrl.slice(5));
  }
  let cursor;
  do {
    const page = await env.PHOTOS.list({ prefix: 'facebook/', cursor });
    // Keep every version for posts still in the feed. This preserves local
    // cache compatibility when a post image refreshes to a new versioned key.
    const staleKeys = page.objects.filter((object) =>
      typeof object.key === 'string' && (feedKey(object.key) || /^facebook\/[A-Za-z0-9_-]+$/.test(object.key)) &&
      !protectedKeys.has(object.key) && !belongsToLivePost(object.key, livePostIds) &&
      // Also protect recent uploads that are not yet visible in a KV reader.
      new Date(object.uploaded).getTime() <= now - IMAGE_RETENTION_MS,
    ).map((object) => object.key);
    await Promise.all(staleKeys.map((key) => env.PHOTOS.delete(key)));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
async function getCurrentFeed(env) {
  return (await env.FB_KV.get(FEED_KEY, 'json')) ?? emptyFeed();
}
function publicFeed(feed, now = new Date()) {
  const updatedAt = Date.parse(feed.updatedAt);
  const isStale =
    !Number.isFinite(updatedAt) ||
    now.getTime() - updatedAt > 4 * 24 * 60 * 60 * 1000;

  if (isStale) {
    return {
      updatedAt: feed.updatedAt,
      posts: [],
    };
  }

  return {
    updatedAt: feed.updatedAt,
    posts: (feed.posts ?? []).map(({id, message, createdTime, permalinkUrl, imageUrl}) => ({
      id, message, createdTime, permalinkUrl,
      imageUrl: imageKeyFromPost({imageUrl}) ? imageUrl : null,
      postedLabel: postedLabel(createdTime, now),
    })),
  };
}

async function refreshFeed(env) {
  const previous = await getCurrentFeed(env);
  const previousById = new Map((previous.posts ?? []).map((post) => [post.id, post]));
  const url = new URL(`https://graph.facebook.com/${GRAPH_API_VERSION}/${env.FB_PAGE_ID}/posts`);
  url.search = new URLSearchParams({ fields: 'id,message,created_time,updated_time,permalink_url,full_picture', limit: String(MAX_POSTS) }).toString();
  let response;
  try {
    response = await fetch(url, { headers: { Authorization: `Bearer ${env.FB_SYSTEM_TOKEN}` }, signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS) });
  } catch (error) {
    console.error('Facebook Graph API request failed', String(error));
    return;
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);

    console.error('Facebook Graph API returned an error', {
      status: response.status,
      code: body?.error?.code,
      subcode: body?.error?.error_subcode,
      message: body?.error?.message,
    });

    return;
  }
  let result;
  try {
    result = await response.json();
    if (!Array.isArray(result?.data)) throw new Error('Invalid Facebook feed shape');
  } catch {
    console.error('Facebook Graph API returned an invalid feed');
    return;
  }
  const latestPosts = (result.data ?? [])
    .map((post) => ({ ...post, message: cleanMessage(post.message) }))
    .filter((post) => post.id && post.created_time && post.permalink_url && (post.message || post.full_picture))
    .sort((a, b) => Date.parse(b.created_time) - Date.parse(a.created_time))
    .slice(0, MAX_POSTS);
  const posts = await Promise.all(latestPosts.map(async (post) => ({
    id: post.id,
    message: post.message,
    createdTime: post.created_time,
    permalinkUrl: post.permalink_url,
    ...(await saveImage(post, env, previousById.get(post.id))),
  })));
  const now = Date.now();
  const liveIds = new Set(posts.map((post) => post.id));
  const liveKeys = new Set(posts.map(imageKeyFromPost).filter(Boolean));
  const retainedPosts = (previous.retainedPosts ?? []).filter((post) =>
    post.retainUntil > now && !liveKeys.has(post.imageKey),
  );
  for (const post of previous.posts ?? []) {
    const key = imageKeyFromPost(post);
    // An old exact key may use a legacy dated path even when its post remains
    // live. Preserve it too when the image changes or disappears from Graph.
    if (!liveIds.has(post.id) || (key && !liveKeys.has(key))) {
      retainedPosts.push({ id: post.id, imageKey: key, retainUntil: now + IMAGE_RETENTION_MS });
    }
  }
  // Commit the feed and retention information together. If publication fails,
  // leave every old image intact; a later cron can try publication again.
  try {
    await env.FB_KV.put(FEED_KEY, JSON.stringify({ updatedAt: new Date(now).toISOString(), posts, retainedPosts }));
  } catch {
    console.error('Unable to publish Facebook feed');
    return;
  }
  try {
    // Scan on every successful refresh, even if posts are unchanged. Failed
    // deletes remain eligible on the next refresh without another post change.
    await pruneFeedImages(env, [...posts, ...retainedPosts], now);
  } catch {
    console.error('Unable to prune stale Facebook feed images; will retry after the next successful refresh');
  }
}

// ── Specials import pipeline ──────────────────────────────────────────────────


const IMPORT_HOUR_START = 7;   // 7 AM Chicago, inclusive
const IMPORT_HOUR_END = 20;    // 8 PM Chicago, exclusive
const IMPORT_IMAGE_RETENTION_DAYS = 30;
const SPECIALS_AI_MODEL_DEFAULT = '@cf/google/gemma-4-26b-a4b-it';

function chicagoHour(now) {
  const parts = hourFormatter.formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  return h === 24 ? 0 : h; // some Intl impls return 24 for midnight
}

function isWithinProcessingHours(now) {
  const h = chicagoHour(now);
  return h >= IMPORT_HOUR_START && h < IMPORT_HOUR_END;
}

async function hexDigest(text, byteCount) {
  const encoded = new TextEncoder().encode(String(text ?? ''));
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .slice(0, byteCount)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function importSourceId(postId, captionDigest, imageSrcVer, parserVersion, modelId) {
  return hexDigest(`${postId}:${captionDigest}:${imageSrcVer}:${parserVersion}:${modelId}`, 16);
}

// Resolve each local midnight independently: DST days can be 23 or 25 hours.
export function chicagoDayWindow(now) {
  const formatter = new Intl.DateTimeFormat('en-US', {timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const midnight = iso => {
    const target = Date.parse(`${iso}T00:00:00Z`);
    let guess = target;
    for (let i=0;i<3;i++) {
      const p = Object.fromEntries(formatter.formatToParts(new Date(guess)).map(x=>[x.type,x.value]));
      const observed = Date.UTC(Number(p.year),Number(p.month)-1,Number(p.day),Number(p.hour),Number(p.minute),Number(p.second));
      guess += target-observed;
    }
    return guess/1000;
  };
  const today = chicagoDate(now);
  return {today,weekday:new Date(`${today}T12:00:00Z`).getUTCDay(),since:midnight(today),until:midnight(chicagoCalendarOffset(now,1))};
}

// Returns null for ANY failed or incomplete retrieval (HTTP error, malformed
// body, broken/looping pagination, page limit, exception). Only a complete scan
// returns an array, which may legitimately be empty.
async function fetchScanPosts(env, now, window, {maxPages=10,pageSize=100}={}) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_API_VERSION}/${env.FB_PAGE_ID}/posts`);
  url.search = new URLSearchParams({
    fields: 'id,message,created_time,updated_time,permalink_url,full_picture',
    since: String(window.since), until: String(window.until), limit: String(pageSize),
  }).toString();
  const posts = new Map(), cursors = new Set();
  try {
    // Every caller supplies its own complete window and page bound.
    for (let page=0;page<maxPages;page++) {
      const response = await fetch(url, { headers: { Authorization: `Bearer ${env.FB_SYSTEM_TOKEN}` }, signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS) });
      if (!response.ok) return null;
      const result = await response.json();
      if (!Array.isArray(result?.data)) return null;
      for (const post of result.data) {
        const created = Date.parse(post?.created_time);
        if (typeof post?.id !== 'string' || !post.id || !Number.isFinite(created)) return null;
        if (created >= window.since*1000 && created < window.until*1000 && created <= now.getTime()) posts.set(post.id,post);
      }
      if (!result.paging?.next) return [...posts.values()].sort((a,b)=>Date.parse(a.updated_time || a.created_time)-Date.parse(b.updated_time || b.created_time));
      const after = result.paging?.cursors?.after;
      if (typeof after !== 'string' || !after || cursors.has(after)) return null;
      cursors.add(after);
      url.searchParams.set('after',after);
    }
  } catch { /* Failed or incomplete retrieval must not publish a partial scan. */ }
  return null;
}

async function readImportImage(env, post, {strict=false}={}) {
  if (!post.full_picture) return { imageR2Key: null, imageHash: null };
  try {
    const response = await fetch(post.full_picture, {signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS), ...(strict?{redirect:'manual'}:{})});
    if (!response.ok) return {imageR2Key:null,imageHash:null,
      transient:isTransientFailure({status:response.status}),reason:`Image HTTP ${response.status}`};
    const format = imageFormat(response.headers.get('content-type'));
    // Stop reading past the limit instead of buffering an oversized image first.
    const data = await readCappedBody(response, IMAGE_MAX_BYTES);
    if (!data) return {imageR2Key:null,imageHash:null,reason:'invalid or oversized image'};
    const bytes = data.buffer;
    const starts = signature => signature.every((byte,i)=>data[i]===byte);
    const valid = format.contentType === 'image/jpeg' ? starts([255,216,255]) :
      format.contentType === 'image/png' ? starts([137,80,78,71,13,10,26,10]) :
      format.contentType === 'image/gif' ? /^GIF8[79]a/.test(new TextDecoder().decode(data.slice(0,6))) :
      format.contentType === 'image/webp' ? starts([82,73,70,70]) && new TextDecoder().decode(data.slice(8,12)) === 'WEBP' : false;
    if (!valid || bytes.byteLength > 10*1024*1024) return {imageR2Key:null,imageHash:null,reason:'invalid or oversized image'};
    const imgDigest = await crypto.subtle.digest('SHA-256', bytes);
    const imageHash = Array.from(new Uint8Array(imgDigest))
      .slice(0, 8)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return {bytes,format,imageHash};
  } catch (error) {
    return {imageR2Key:null,imageHash:null,transient:isTransientFailure(error),reason:safeAiError(error,env)};
  }
}

async function storeImportImage(env, post, imageSrcVer, attemptToken) {
  const image=await readImportImage(env,post);
  if(!image.imageHash) return image;
  try {
    // Attempt-specific keys fence delayed R2 writes as well as D1 pointers.
    const key=`special-imports/${safePostId(post.id)}-${await versionToken(imageSrcVer)}-${attemptToken}.${image.format.extension}`;
    await env.PHOTOS.put(key,image.bytes,{httpMetadata:{contentType:image.format.contentType}});
    return {imageR2Key:key,imageHash:image.imageHash};
  } catch(error) {
    return {imageR2Key:null,imageHash:null,transient:isTransientFailure(error),reason:safeAiError(error,env)};
  }
}

async function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, bytes.length)));
  }
  return btoa(binary);
}

// Each extract event reserves one actual provider invocation, including failures/retries.
// A crash between reservation and invocation conservatively consumes that reservation.
const AI_COUNT_SQL = `(SELECT count(*) FROM special_import_events WHERE event_type='extract' AND detail<>'${HOURS_EXTRACT_DETAIL}'
  AND julianday(occurred_at)>=julianday(?1) AND julianday(occurred_at)<julianday(?2))
  + (SELECT count(*) FROM special_imports i WHERE julianday(i.processed_at)>=julianday(?1)
    AND julianday(i.processed_at)<julianday(?2)
    AND NOT EXISTS(SELECT 1 FROM special_import_events e WHERE e.import_id=i.id AND e.event_type='extract'))`;

async function runAiExtraction(env, imageR2Key, caption, modelId, budget) {
  if (!importKey(imageR2Key)) return {extractedJson:null,imageMissing:true};
  const r2Object = await env.PHOTOS.get(imageR2Key);
  if (!r2Object) return {extractedJson:null,imageMissing:true};
  const image = `data:${r2Object.httpMetadata?.contentType ?? 'image/jpeg'};base64,${await arrayBufferToBase64(await r2Object.arrayBuffer())}`;
  let outcome = {extractedJson:null};
  let lastValidationReason = null;
  const reliable=env.SPECIALS_EVIDENCE_VERSION==='2';
  const section=structured(budget.record);
  const originals=[];
  let pass='initial';
  const startedAt=Date.now();
  const stopSectionPass=now=>section && originals.length>0 &&
    (!isWithinProcessingHours(now) || chicagoDate(now)!==budget.window.today ||
     (pass==='delivery' && !deliveryWindow(now).open));
  const finishSections=()=>({structured:resolveSections(budget.record,originals,startedAt),processedAt:new Date(startedAt).toISOString()});
  if(section){
    if(!reliable || !budget.record.classification_reason.startsWith(PIN+'|') ||
      env.SPECIALS_STRUCTURED_FORMAT!==PIN)return {aiError:'Section writer disabled',transient:false};
    // Do not call the model without a durable, compatible evidence store.
    await env.DB.prepare('SELECT part FROM special_evidence_parts WHERE import_id=?1 LIMIT 1').bind(budget.importId).all();
  }
  const strategy=['single','always'].includes(env.SPECIALS_VERIFICATION_STRATEGY)?env.SPECIALS_VERIFICATION_STRATEGY:'conditional';
  let priorValidation=null,priorRaw='',priorOutcome=null;
  let deliveryRecovery=false;
  // Tracks whether a Tuesday empty-offers result has armed the Mexican Night targeted retry.
  let needsMexicanNightRetry = false;
  // Contract 2: a caption that alone identifies Mexican Night starts with the
  // Mexican-only request (the generic first reading degenerated on Nov 10) and keeps
  // that shape for its one reread. If that reading finds no printed Mexican Night
  // heading, the reread falls back to the generic request. Validation is unchanged.
  const captionShape=reliable && confidentMexicanNightCaption(caption) ? 'mexican-night' : undefined;
  const repairShape=()=>captionShape && mexicanHeadingAbsent(priorRaw) ? undefined : priorValidation?.repairShape ?? captionShape;
  for (let attempt=0;attempt<2;attempt++) {
    const now = new Date(Date.now());
    if(stopSectionPass(now)) return finishSections();
    if(deliveryRecovery && !deliveryWindow(now).open) return {...priorOutcome,deliveryConflict:true};
    if (!isWithinProcessingHours(now) || chicagoDate(now)!==budget.window.today) return outcome;
    const reservation = await env.DB.prepare(`INSERT INTO special_import_events(import_id,event_type,detail,occurred_at)
      SELECT ?3,'extract',?4,?5 WHERE (${AI_COUNT_SQL})<?6
      AND EXISTS(SELECT 1 FROM special_imports i WHERE i.id=?3 AND i.attempt_token=?7
        AND i.processing_status='processing' AND i.review_status='pending' AND julianday(i.lease_expires_at)>julianday(?5)
        AND NOT EXISTS(SELECT 1 FROM special_imports newer WHERE newer.fb_post_id=i.fb_post_id
          AND newer.parser_version=i.parser_version AND newer.rowid>i.rowid))
      ${reliable ? "AND (SELECT count(*) FROM special_import_events WHERE import_id=?3 AND event_type='extract')<3" : ''}`).bind(
      new Date(budget.window.since*1000).toISOString(),new Date(budget.window.until*1000).toISOString(),
      budget.importId,modelId,now.toISOString(),budget.dailyLimit,budget.record.attempt_token).run();
    if(section && reservation.meta?.changes!==1)return originals.length?finishSections():{budgetExceeded:true};
    if (reservation.meta?.changes!==1) return deliveryRecovery ? {...priorOutcome,deliveryConflict:true} : attempt ? (reliable && strategy==='always'?{...outcome,verificationConflict:true}:outcome) : {extractedJson:null,budgetExceeded:true};
    if (attempt) {
      // Select the most informative retry description and the focused schema.
      const retryDetail = section ? (pass==='delivery'?'Independent section delivery check':'Independent section reread') : deliveryRecovery ? 'Daily-schema delivery reread after single-day shape recovery' : lastValidationReason === WEEKLY_LUNCH_SHAPE_ERROR
        ? 'Weekly-lunch-specific retry: forcing weekly-lunch shape and schema'
        : (needsMexicanNightRetry || lastValidationReason === MEXICAN_NIGHT_SHAPE_ERROR || (reliable && repairShape()==='mexican-night'))
          ? 'Mexican Night targeted retry: determining from image whether poster is Mexican Night'
          : lastValidationReason === WEEKDAY_ENCODING_MISMATCH
            ? `Weekday encoding mismatch retry: ${WEEKDAY_ENCODING_MISMATCH}`
            : 'One retry with identical extraction instructions and schema';
      await attemptEvent(env,budget.record,'retry',retryDetail);
    }
    const request = section ? sectionRequest(image,budget.window.today,caption,pass)
      : reliable ? buildReliableExtractionRequest(caption,image,{reason:attempt?lastValidationReason:'',previous:priorRaw,verify:attempt>0,
        shape:deliveryRecovery?'daily-delivery':attempt?repairShape():captionShape,first:!attempt && !!captionShape})
      : lastValidationReason === WEEKLY_LUNCH_SHAPE_ERROR
      ? buildWeeklyLunchExtractionRequest(caption,image)
      : (needsMexicanNightRetry || lastValidationReason === MEXICAN_NIGHT_SHAPE_ERROR)
        ? buildMexicanNightExtractionRequest(caption,image)
        : buildExtractionRequest(caption,image);
    // A reservation may outlive a review change or lease while waiting on D1.
    // Keep it charged conservatively, but do not invoke AI without ownership.
    const callNow=new Date(Date.now());
    if(stopSectionPass(callNow)) return finishSections();
    if(deliveryRecovery && !deliveryWindow(callNow).open) return {...priorOutcome,deliveryConflict:true};
    if (!isWithinProcessingHours(callNow) || chicagoDate(callNow)!==budget.window.today ||
      !await env.DB.prepare(`SELECT 1 WHERE ${OWNS_ATTEMPT_SQL}`)
        .bind(budget.importId,budget.record.attempt_token,callNow.toISOString()).first()) return {cancelled:true};
    if(section){
      // Check again after the ownership read. A charged reservation never
      // grants permission to read a closed delivery window.
      const dispatch=new Date(Date.now());
      if(!(dispatch.getTime()<Date.parse(budget.record.lease_expires_at)))return {cancelled:true};
      if(stopSectionPass(dispatch))return finishSections();
      if(!isWithinProcessingHours(dispatch) || chicagoDate(dispatch)!==budget.window.today)return {cancelled:true};
      let result;
      try {
        result=await env.AI.run(modelId,request);
      } catch(error) {
        if(!originals.length)return {aiError:safeAiError(error,env),transient:isTransientFailure(error,{workersAi:true}),processedAt:now.toISOString()};
        await attemptEvent(env,budget.record,'error','Structured reread unavailable: '+pass);
        return finishSections();
      }
      const reading=captureReading(result,pass,Date.now()-dispatch.getTime());
      // A storage error can mean a successful write with a lost response.
      // Leave the entire attempt unsealed. Recovery owns a new token and the
      // original reservation stays charged. Never seal a shorter transcript.
      try { await appendReading(env,budget.record,attempt,reading); }
      catch { throw Error('Could not confirm structured reading storage: '+pass); }
      originals.push(reading);
      if(attempt || !reading.complete)return finishSections();
      pass=nextReading(context(budget.record,reading.raw,startedAt),reading.raw,strategyOf(budget.record));
      if(!pass)return finishSections();
      continue;
    }
    const previousOutcome = outcome;
    try {
      const started=Date.now();
      const result = await env.AI.run(modelId,request);
      const raw = result?.choices?.[0]?.message?.content ?? result?.response;
      outcome = {extractedJson:typeof raw==='string' ? raw : JSON.stringify(raw ?? null),processedAt:now.toISOString()};
      if(reliable) await attemptEvent(env,budget.record,'validate',JSON.stringify({phase:'evidence-v2-response',
        attempt,latency_ms:Date.now()-started,usage:result?.usage??null,raw:outcome.extractedJson.slice(0,64000)}));
    } catch(error) {
      const aiError = safeAiError(error,env);
      if(deliveryRecovery) return {...priorOutcome,deliveryConflict:true};
      const transient = isTransientFailure(error, {workersAi:true});
      // A failed repair/verification call never discards the first reading. It
      // keeps its own per-offer issues; "always" requires a completed second read.
      if (reliable && attempt && priorOutcome) return strategy==='always' ? {...priorOutcome,verificationConflict:true} : priorOutcome;
      // A temporary failure during schema repair must not turn the original
      // malformed response or schema rejection into a new import attempt.
      if (attempt && transient) return previousOutcome;
      outcome = {extractedJson:null,aiError,transient,processedAt:now.toISOString()};
      if (!/json[ _]mode|json[ _]schema/i.test(aiError)) return outcome;
      continue;
    }
    if(deliveryRecovery) {
      let recovered=null;
      try { recovered=recoveredDeliveryReading(JSON.parse(outcome.extractedJson),{day:budget.window.today,weekday:budget.window.weekday}); } catch { /* Inconclusive reread stays hidden. */ }
      // Missing schema coverage is not a conflicting reading. Any actual first
      // delivery object, however incomplete, retains the conservative veto.
      const conflict=!recovered || JSON.parse(priorRaw).delivery!==undefined;
      await attemptEvent(env,budget.record,'validate',conflict?'Delivery reread inconclusive; food retained':'Delivery reread retained separately; food unchanged');
      return {...priorOutcome,deliveryRecovery:recovered,deliveryConflict:conflict};
    }
    const validation = validateExtraction(outcome.extractedJson,reliable,budget.window);
    if(reliable && attempt===0 && validation.validationResult==='ok' && !validation.needsRepair && deliveryWindow(now).open) {
      try {
        const original=JSON.parse(outcome.extractedJson);
        deliveryRecovery=!!singleDayLunchEvidenceV2(original) && !completeDeliveryReading(original.delivery);
      } catch { /* Ordinary validation owns invalid shapes. */ }
      if(deliveryRecovery) {
        priorValidation=validation;priorRaw=outcome.extractedJson;priorOutcome=outcome;
        continue;
      }
    }
    // Delivery disagreement must fail closed without changing specials validation.
    if (attempt && priorRaw) {
      try {
        const before=JSON.parse(priorRaw),after=JSON.parse(outcome.extractedJson);
        if (!deliveryReadingsAgree(before,after)) {
          outcome={...outcome,deliveryConflict:true};
          if (priorOutcome) priorOutcome={...priorOutcome,deliveryConflict:true};
        }
      } catch { /* Ordinary validation handles malformed JSON. */ }
    }
    lastValidationReason = validation.validationReason;
    if(reliable) {
      // Verification is not a vote. Conflicting otherwise valid readings hold
      // publication. A repair may not silently drop offers to appear complete.
      if(attempt && priorValidation?.candidateJson && validation.candidateJson) {
        const before=JSON.parse(priorValidation.candidateJson),after=JSON.parse(validation.candidateJson);
        const fingerprint=p=>p.offers ? JSON.stringify([p.day_of_week,p.offers.map(o=>[factKey(o.content??''),serviceFromEvidence(`${o.service_time??''} ${o.service_evidence??''}`)]).sort()]) : JSON.stringify(p);
        if((before.offers && after.offers && after.offers.length<before.offers.length)
          || (!priorValidation.needsRepair && fingerprint(before)!==fingerprint(after)))
          return {...outcome,verificationConflict:true};
      }
      // A repair that reads worse never replaces a usable first reading.
      if(attempt) return validation.validationResult!=='ok' && priorValidation?.validationResult==='ok' ? priorOutcome : outcome;
      // Shape repairs (weekly / Mexican Night read as daily) run under every strategy.
      if(!validation.repairShape && (strategy==='single' || (strategy!=='always' && !validation.needsRepair && validation.validationResult==='ok'))) return outcome;
      priorValidation=validation;priorRaw=outcome.extractedJson;priorOutcome=outcome;
      continue;
    }
    // Tuesday empty-offers: generic validation passed but offers are empty → retry once
    // with the targeted Mexican Night extraction to check whether the image is Mexican Night.
    // Only fires on attempt 0; never infers Mexican Night from Tuesday or time alone.
    if (attempt === 0 && budget.window.weekday === 2 && validation.validationReason === 'poster evidence') {
      try {
        const parsedOffers = JSON.parse(outcome.extractedJson)?.offers;
        if (Array.isArray(parsedOffers) && parsedOffers.length === 0) needsMexicanNightRetry = true;
      } catch { /* ignore; leave needsMexicanNightRetry false */ }
    }
    // Tuesday misread: a weekly-lunch response that fails weekly-lunch validation
    // gets the same targeted check. A real Mexican Night heading is still required.
    if (attempt === 0 && budget.window.weekday === 2 && validation.validationResult === 'rejected') {
      try {
        if (JSON.parse(outcome.extractedJson.replace(/^```(?:json)?\n?|\n?```$/gm, '').trim())?.type === 'weekly-lunch') needsMexicanNightRetry = true;
      } catch { /* ignore; leave needsMexicanNightRetry false */ }
    }
    // Retry unusable response shapes or inconsistent weekday encoding once; never coerce a day.
    if (!needsMexicanNightRetry && !['response is not valid JSON','no AI response',WEEKLY_LUNCH_SHAPE_ERROR,MEXICAN_NIGHT_SHAPE_ERROR,WEEKDAY_ENCODING_MISMATCH].includes(validation.validationReason)) return outcome;
  }
  return outcome;
}

// A complete Mexican Night-shaped reading that found no printed Mexican Night
// heading. A truncated or unparseable reading is not evidence of absence.
function mexicanHeadingAbsent(raw) {
  try {
    const parsed=JSON.parse(String(raw).replace(/^```(?:json)?\n?|\n?```$/gm,'').trim());
    return parsed?.type==='mexican-night' && !/\bmexican\s+night\b/i.test(String(parsed.poster_evidence ?? ''));
  } catch {return false;}
}

// Keep actionable provider errors without persisting credentials or echoed images.
function safeAiError(error, env) {
  let message = String(error);
  for (const [key, value] of Object.entries(env)) {
    if (/token|secret|password|api.?key/i.test(key) && typeof value === 'string' && value) {
      message = message.split(value).join('[redacted]');
    }
  }
  return message
    .replace(/Bearer\s+[^\s"',;]+/gi, 'Bearer [redacted]')
    .replace(/((?:access_token|api_key|token|secret|password)["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi, '$1[redacted]')
    .replace(/data:image\/[^;\s]+;base64,[a-z0-9+/=]+/gi, '[image redacted]')
    .slice(0, 1000);
}

const VALID_SERVICES = new Set(['lunch', 'nightly', 'all-day', 'custom']);
// A printed poster-wide note that every special includes a drink.
const WEEKLY_FOOTER_DRINK=/\ball\s+(?:(?:lunch|weekly)\s+)?specials\s+(?:come\s+with|include|includes|served\s+with)\s+(?:a\s+)?(?:fountain\s+|soft\s+)?drink\b/i;
const TRAILING_DRINK=/\s*,?\s*(?:and|&|\+|plus|with)\s+a\s+(?:fountain\s+|soft\s+)?drink\s*\.?\s*$/i;

export function validateExtraction(extractedJson,reliable=false,window={}) {
  if (!extractedJson) {
    return { candidateJson: null, validationResult: 'rejected', validationReason: 'no AI response' };
  }
  let parsed;
  try {
    parsed = JSON.parse(extractedJson.replace(/^```(?:json)?\n?|\n?```$/gm, '').trim());
  } catch {
    return { candidateJson: null, validationResult: 'rejected', validationReason: 'response is not valid JSON' };
  }
  if(reliable) {
    try { parsed=singleDayLunchEvidenceV2(parsed)??parsed; }
    catch(error) {return {candidateJson:null,validationResult:'rejected',validationReason:error.message,needsRepair:true};}
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.type === 'weekly-lunch') {
    try {
      const unresolved=[];
      if(reliable) {
        if(!Array.isArray(parsed.entries)) throw Error('Missing weekly evidence entries');
        parsed=normalizeWeeklyRange(parsed);
        const days=parsed.entries.map(e=>e.day_of_week);
        if(days.some(d=>!Number.isInteger(d)||d<1||d>5)||new Set(days).size!==days.length) throw Error('Invalid or duplicate weekly weekday evidence');
        const footerDrink=WEEKLY_FOOTER_DRINK.test(String(parsed.poster_evidence??''));
        parsed={...parsed,entries:parsed.entries.flatMap(e=>{
          try {
            if(typeof e.evidence!=='string'||!e.evidence.trim()||hasUnresolvedUncertainty(withoutAbsentPriceNotes(e))) throw Error('Missing or uncertain weekly meal evidence');
            // December 7: the poster-wide footer ("ALL SPECIALS COME WITH A
            // DRINK") is not part of a row. Remove only a trailing drink the row's
            // own evidence does not print; the row must still match exactly.
            if(footerDrink && typeof e.content==='string' && !/\bdrinks?\b/i.test(e.evidence)) e={...e,content:e.content.replace(TRAILING_DRINK,'')};
            // The row's own weekday label is layout, not meal content.
            const evidence=weeklyEntryEvidence(e.evidence,e.day_of_week);
            const offer=normalizeEvidenceOffer({...e,evidence,service_time:''});
            if(!sameMealFacts(offer.content,evidence) || isFullDayClosure(offer.content)!==isFullDayClosure(evidence))
              throw Error('Weekly meal facts differ from original evidence');
            return [{day_of_week:e.day_of_week,content:offer.content}];
          } catch(error) {unresolved.push({day:e.day_of_week,reason:error.message});return [];}
        })};
        // Report the per-row reasons, not the generic entry-count shape error.
        if(!parsed.entries.length && unresolved.length) throw Error(`No verified weekly meals: ${JSON.stringify(unresolved)}`);
      }
      const daily=singleDayLunchEvidence(parsed);
      if(reliable && daily) throw Error('Single-day poster requires daily offers with individual service evidence');
      const candidate=daily??validateWeeklyLunch(parsed);
      if(unresolved.length) candidate.unresolved_days=unresolved;
      return {candidateJson:JSON.stringify(candidate),validationResult:'ok',needsRepair:unresolved.length>0,
        validationReason:unresolved.length?`Unresolved weekly meals: ${JSON.stringify(unresolved)}`:daily ? 'single-day lunch evidence' : 'weekly lunch evidence'};
    }
    catch (error) { return {candidateJson:null,validationResult:'rejected',validationReason:error.message}; }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.type === 'mexican-night') {
    try {
      if(reliable) {
        if(!Array.isArray(parsed.groups)) throw Error('Missing Mexican Night evidence groups');
        // Any unverified item holds the whole menu. The reason names the actual
        // cause and item so staff need not re-derive it from the raw reading.
        for(const group of parsed.groups) for(const item of group.items??[]) {
          const title=JSON.stringify(String(item?.title ?? '').slice(0,80));
          // Compare original facts before moving printed size labels for display.
          if(typeof item.evidence!=='string'||!item.evidence.trim()) throw Error(`Missing Mexican Night item evidence: ${title}`);
          if(item.uncertainties?.length) throw Error(`Uncertain Mexican Night item: ${title}`);
          if(!sameMenuItemFacts(item.title,item.description,item.evidence)) throw Error(`Mexican Night item facts differ from original evidence: ${title}`);
        }
      }
      return {candidateJson:JSON.stringify(validateMexicanNight(parsed)),validationResult:'ok',validationReason:'mexican night evidence'};
    }
    catch (error) { return {candidateJson:null,validationResult:'rejected',validationReason:error.message,
      needsRepair:true,repairShape:'mexican-night'}; }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'offers' in parsed) {
    if(reliable || parsed.evidence_version===2) {
      try {
        const retail=!!retailPromotionCue(parsed);
        const candidate=analyzeDailyEvidence(parsed,{allowUnpriced:!retail,allowRetail:retail});
        // Wrong response shape: a weekly or Mexican Night poster read as daily
        // offers gets ONE targeted single-shape reread, as the legacy contract does.
        const heading=`${candidate.day_evidence} ${candidate.poster_evidence}`;
        if(hasWeeklyLunchEvidence(heading)) return {candidateJson:null,validationResult:'rejected',validationReason:WEEKLY_LUNCH_SHAPE_ERROR,needsRepair:true,repairShape:'weekly-lunch'};
        if(/\bmexican\s+night\b/i.test(heading)) return {candidateJson:null,validationResult:'rejected',validationReason:MEXICAN_NIGHT_SHAPE_ERROR,needsRepair:true,repairShape:'mexican-night'};
        // Standalone retail dates are validated by the event planner.
        if (!retail) validateCurrentDay(candidate,window.weekday??candidate.day_of_week,window.today);
        // Tuesday has no daily Nightly slot; night offers or an empty reading
        // may be a Mexican Night menu. The reread requires the printed heading.
        const tuesdayNight=!retail && window.weekday===2 && (!candidate.offers.length || serviceFromEvidence(heading)==='nightly'
          || candidate.offers.some(o=>serviceFromEvidence(`${o?.service_time??''} ${o?.service_evidence??''}`)==='nightly'));
        // A missing service label is not an extraction fault: rereading cannot
        // print a label the poster lacks (and a reread copied a heading onto
        // unrelated offers). Only factual issues justify a repair call.
        const actionable=candidate.issues.filter(i=>i.reason!=='Service not established by evidence');
        return {candidateJson:JSON.stringify(candidate),validationResult:'ok',needsRepair:actionable.length>0||tuesdayNight,
          ...(tuesdayNight?{repairShape:'mexican-night'}:{}),
          validationReason:tuesdayNight?'Tuesday night offers: reread for an explicit Mexican Night menu'
            :actionable.length?actionable.map(i=>`offer ${i.index+1}: ${i.reason}`).join('; '):retail?'retail promotion evidence':'poster evidence v2'};
      } catch(error) {return {candidateJson:null,validationResult:'rejected',validationReason:error.message,needsRepair:true};}
    }
    try { return {candidateJson:JSON.stringify(validateEvidence(parsed)),validationResult:'ok',validationReason:'poster evidence'}; }
    catch (error) { return {candidateJson:null,validationResult:'rejected',validationReason:error.message}; }
  }
  if(reliable) return {candidateJson:null,validationResult:'rejected',validationReason:'Unsupported evidence contract',needsRepair:true};
  // Historical group-shaped responses remain reviewable, never auto-published.
  if (!Array.isArray(parsed) || parsed.length > 84) {
    return { candidateJson: null, validationResult: 'rejected', validationReason: 'expected a JSON array' };
  }
  const groups = [];
  const groupKeys = new Set();
  for (const g of parsed) {
    if (!g || typeof g.label !== 'string') {
      return { candidateJson: null, validationResult: 'rejected', validationReason: 'group missing string label' };
    }
    if (!Number.isInteger(g.day_of_week) || g.day_of_week < -1 || g.day_of_week > 6) {
      return { candidateJson: null, validationResult: 'rejected', validationReason: 'invalid day_of_week' };
    }
    if (!VALID_SERVICES.has(g.service)) {
      return { candidateJson: null, validationResult: 'rejected', validationReason: `invalid service: ${g.service}` };
    }
    if (!Array.isArray(g.items)) {
      return { candidateJson: null, validationResult: 'rejected', validationReason: 'group missing items array' };
    }
    const groupKey = `${g.day_of_week}:${g.service}`;
    if (g.service !== 'custom' && groupKeys.has(groupKey)) return {candidateJson:null,validationResult:'rejected',validationReason:'duplicate day/service group'};
    groupKeys.add(groupKey);
    const items = [];
    for (const item of g.items) {
      if (!item || typeof item.content !== 'string' || (item.price != null && typeof item.price !== 'string')) {
        return { candidateJson: null, validationResult: 'rejected', validationReason: 'item missing string content' };
      }
      const content = [item.content, item.price ?? ''].filter(Boolean).join(' ');
      if (!item.content.trim() || content.length > 150) {
        return { candidateJson: null, validationResult: 'rejected', validationReason: 'item content exceeds 150 characters' };
      }
      items.push({ content });
    }
    groups.push({ label: g.label.slice(0, 80), day_of_week: g.day_of_week, service: g.service, items });
  }
  const offerKey = text => text.replace(/\s+/g, ' ').trim().toLowerCase();
  for (const g of groups) {
    if ([1,5].includes(g.day_of_week) && ['lunch','nightly'].includes(g.service)) {
      g.items = g.items.filter(item => !groups.some(other => other.day_of_week === g.day_of_week && other.service === 'all-day' && other.items.some(allDay => offerKey(allDay.content) === offerKey(item.content))));
    }
    const capacity = g.service === 'lunch' ? 1 : g.service === 'all-day' ? 2 : g.service === 'nightly' ? ([0,6].includes(g.day_of_week) ? 0 : [1,5].includes(g.day_of_week) ? 2 : 1) : g.day_of_week === -1 ? 4 : 1;
    if (g.items.length > capacity) return { candidateJson: null, validationResult: 'rejected', validationReason: 'too many items for service; review All Day grouping' };
  }
  return {
    candidateJson: JSON.stringify(groups),
    validationResult: 'ok',
    validationReason: `${groups.length} group(s)`,
  };
}

async function pruneImportImages(env) {
  const cutoff = Date.now() - IMPORT_IMAGE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let cursor;
  do {
    const page = await env.PHOTOS.list({ prefix: 'special-imports/', cursor });
    await Promise.all(
      page.objects
        .filter((obj) => typeof obj.key === 'string' &&
          (importKey(obj.key) || /^special-imports\/[A-Za-z0-9_-]+$/.test(obj.key)) &&
          new Date(obj.uploaded).getTime() < cutoff)
        .map((obj) => env.PHOTOS.delete(obj.key)),
    );
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

const AI_RETRY_TRIGGER = 'facebook-ai-retry';

async function recoverTransientAiFailure(env, record, day, reason, processedAt) {
  const attempt = record.retry_count;
  console.warn('Workers AI transient failure detected',{attempt});
  const pending = attempt < MAX_IMPORT_ATTEMPTS;
  const nextAttemptAt = pending ? new Date(Date.now()+AI_RETRY_DELAY_SECONDS*1000).toISOString() : null;
  const saved = await finishImportAttempt(env,record,{
    status:pending ? 'pending' : 'failed',failureKind:pending ? 'transient_ai' : 'exhausted',
    reason,lastError:reason,processedAt,nextAttemptAt,
  });
  if (!saved) return;
  if (!pending) {
    console.warn('Workers AI retry exhausted',{attempt});
    return;
  }
  // Commit the fenced outcome before sending. If delivery fails, the same
  // pending row is already eligible for the next regular cron after the delay.
  try {
    await env.IMPORT_TRIGGER.send({type:AI_RETRY_TRIGGER,day,importId:record.id,attemptToken:record.attempt_token},
      {delaySeconds:AI_RETRY_DELAY_SECONDS});
    console.log('Workers AI delayed retry scheduled',{attempt:attempt+1,nextAttemptAt});
  } catch {
    console.warn('Workers AI delayed retry scheduling failed; cron fallback retained',{attempt:attempt+1,nextAttemptAt});
  }
}

async function hasDueAiRetry(env, messages, now) {
  if (!env.DB || !isWithinProcessingHours(now)) return false;
  const day = chicagoDate(now);
  for (const {body} of messages) {
    if (body?.type!==AI_RETRY_TRIGGER || body.day!==day ||
        typeof body.importId!=='string' || typeof body.attemptToken!=='string') continue;
    // This is a wake-up check only. The complete Graph scan and atomic claim
    // still enforce source freshness, eligibility and ownership.
    const row = await env.DB.prepare(`SELECT next_attempt_at FROM special_imports
      WHERE id=?1 AND attempt_token=?2 AND review_status='pending'
        AND processing_status='pending' AND failure_kind='transient_ai'`)
      .bind(body.importId,body.attemptToken).first();
    if (row?.next_attempt_at && Date.parse(row.next_attempt_at)<=now.getTime()) return true;
  }
  return false;
}

async function processImportAttempt(env, record, raw, {window,modelId,dailyLimit}) {
  const retry = async (reason,kind,extra={}) => finishImportAttempt(env,record,{
    ...extra,status:record.retry_count<MAX_IMPORT_ATTEMPTS ? 'pending' : 'failed',
    failureKind:record.retry_count<MAX_IMPORT_ATTEMPTS ? kind : 'exhausted',reason,lastError:reason,
  });
  const recoveringAi = record.failure_kind==='transient_ai';
  if (recoveringAi) console.log('Workers AI retry started',{attempt:record.retry_count});
  try {
    if (!record.image_r2_key) {
      const image = await storeImportImage(env,raw,record.image_source_version,record.attempt_token);
      if (!image.imageR2Key) {
        // Fixed stage marker permits technical coverage without trusting a
        // caption or exposing a provider's error text in the notification.
        const reason=image.reason && image.reason!=='invalid or oversized image' ? `Image acquisition failed: ${image.reason}` : image.reason;
        if (image.transient) return await retry(reason,'transient_image');
        return await finishImportAttempt(env,record,{status:'skipped',failureKind:'permanent',reason:reason ?? 'no image'});
      }
      if (!await saveAttemptImage(env,record,image)) return;
      record.image_r2_key=image.imageR2Key;
      record.image_hash=image.imageHash;
    }
    const result = await runAiExtraction(env,record.image_r2_key,record.caption,modelId,
      {importId:record.id,record,window,dailyLimit});
    if (result.cancelled) return; // Lease/cutoff guards or next cron handle unfinished work.
    if (result.imageMissing) return await retry('Image acquisition failed: Stored image unavailable','transient_image',{clearImage:true});
    if (result.budgetExceeded) return await finishImportAttempt(env,record,{
      status:'skipped',failureKind:'budget',reason:'daily AI limit reached',
    });
    if (result.aiError) {
      const reason=`Workers AI extraction failed: ${result.aiError}`;
      if (result.transient) return await recoverTransientAiFailure(env,record,window.today,reason,result.processedAt);
      console.error('Import pipeline: Workers AI extraction failed',{attempt:record.retry_count});
      return await finishImportAttempt(env,record,{
        status:'failed',failureKind:'permanent',reason,lastError:reason,
        validationResult:'rejected',processedAt:result.processedAt,
      });
    }
    const validation=result.structured??(result.verificationConflict
      ? {candidateJson:null,validationResult:'rejected',validationReason:IMAGE_VERIFICATION_CONFLICT}
      : validateExtraction(result.extractedJson,env.SPECIALS_EVIDENCE_VERSION==='2',window));
    // Preserve raw AI output for audit; a separate candidate flag fences delivery.
    if (result.deliveryConflict && validation.candidateJson) {
      validation.candidateJson=JSON.stringify({...JSON.parse(validation.candidateJson),delivery_blocked:true});
    }
    if (result.deliveryRecovery && validation.candidateJson) {
      validation.candidateJson=JSON.stringify({...JSON.parse(validation.candidateJson),delivery_recovery:result.deliveryRecovery});
    }
    const saved = await finishImportAttempt(env,record,{
      status:validation.validationResult==='ok' ? 'staged' : 'failed',
      failureKind:validation.validationResult==='ok' ? null : 'permanent',
      reason:validation.validationReason,validationResult:validation.validationResult,
      candidateJson:validation.candidateJson,extractedJson:result.structured?.extractedJson??result.extractedJson,
      receipt:result.structured?.receipt,processedAt:result.processedAt,
    });
    if (saved && recoveringAi && validation.validationResult==='ok') {
      console.log('Workers AI retry succeeded',{attempt:record.retry_count});
    }
  } catch (error) {
    // Infrastructure failure only: validation produces explicit permanent outcomes.
    // If D1 is unavailable too, keep the lease; cron can reclaim it after expiry.
    const reason=safeAiError(error,env);
    console.error('Import pipeline: attempt storage error',{attempt:record.retry_count});
    try { await retry(reason,'transient_storage'); } catch { /* Durable lease remains. */ }
  }
}

export async function runImportPipeline(env,alertOptions={}) {
  // Expiration runs even outside processing hours or when imports are disabled.
  // Keep delivery storage failures independent of existing specials processing.
  if (env.DB) {
    try { await expireDelivery(env); }
    catch (err) { console.error('Delivery expiration error',String(err)); }
  }
  const mode = env.SPECIALS_IMPORT_MODE ?? 'OFF';
  if (!['DRY_RUN','GUARDED_AUTO'].includes(mode) || !env.DB) return;
  const now = new Date(Date.now());
  const window = chicagoDayWindow(now);
  const modelId = env.SPECIALS_AI_MODEL ?? SPECIALS_AI_MODEL_DEFAULT;
  const dailyLimit = Number(env.SPECIALS_AI_DAILY_LIMIT ?? 50);
  // Retire work without inference, including after closing or on the following day.
  const parserVersion=parserVersionFor(env);
  await retireImportAttempts(env,{window,modelId,parserVersion,closed:chicagoHour(now)>=IMPORT_HOUR_END});
  // Sunday provisioning retains its separate evening lifecycle.
  if (mode === 'GUARDED_AUTO' && window.weekday===0 && chicagoHour(now)>=19) {
    await ensureAutomaticWeek(env,{...window,hour:chicagoHour(now)});
  }
  if (!isWithinProcessingHours(now)) {
    // A verified late-day incident may finish its grace period after import close.
    // Dispatch still requires a fresh, same-day proof and current business state.
    if (chicagoHour(now)>=IMPORT_HOUR_END) await dispatchVerifiedAlerts(env,alertOptions);
    return;
  }
  if (mode === 'GUARDED_AUTO' && !(window.weekday===0 && chicagoHour(now)>=19)) await ensureAutomaticWeek(env,{...window,hour:chicagoHour(now)});
  const sourceIds=[], work=[];
  const alertScan=await beginAlertScan(env,window.today,now.getTime());
  const rawPosts = await fetchScanPosts(env, now, window);
  // An unavailable scan is never an empty Page: no reconciliation, no deletion
  // inference and no alert evaluation. The started alert scan stays incomplete,
  // which the alert health check reports.
  if (!rawPosts) {
    console.warn('Facebook scan unavailable; reconciliation skipped',{date:window.today});
    try { await pruneImportImages(env); } catch { console.error('Import pipeline: unable to prune old import images'); }
    return;
  }
  // Register the COMPLETE scan before processing, so recovery never publishes a
  // single new poster while another known current source is still pending.
  let wingScanToken;
  if(mode==='GUARDED_AUTO' && window.weekday<=3) {
    try { wingScanToken=await recordWingScan(env,now.getTime()); }
    catch { console.error('Wing Wednesday scan fence unavailable'); }
  }
  for (const raw of rawPosts) {
    const caption = cleanMessage(raw.message ?? '');
    const classification = classifyCaption(caption);
    if (classification.kind === 'ignored' && !raw.full_picture) continue;
    const captionDigest = await hexDigest(caption, 8);
    const legacyVersion=imageSourceVersion(raw);
    // Keep matching old import identities. New rows also notice a change of
    // image URL with the same update time; URL signatures are not evidence.
    const imgSrcVer=JSON.stringify([legacyVersion,normalizedImageUrl(raw.full_picture)]);
    const postKey=`${env.FB_PAGE_ID}:${raw.id}`;
    let importId=await importSourceId(postKey,captionDigest,legacyVersion,parserVersion,modelId);
    const latest=await env.DB.prepare(`SELECT id,caption_hash,image_hash,image_source_version,fb_updated_time,fb_created_time
      FROM special_imports WHERE fb_post_id=?1 AND parser_version=?2 AND model_id=?3 ORDER BY rowid DESC LIMIT 1`)
      .bind(raw.id,parserVersion,modelId).first();
    // Verify the Page component of the deterministic ID before reusing a row.
    // Imports created before URL hints still use the original ID format.
    const latestVersion=latest?.image_source_version;
    const latestLegacy=latestVersion?.startsWith('[') ? JSON.parse(latestVersion)[0] : latestVersion;
    const samePage=latest && (latest.id===await importSourceId(postKey,latest.caption_hash,latestLegacy,parserVersion,modelId)
      || (latestVersion!==latestLegacy && latest.id===await importSourceId(postKey,latest.caption_hash,latestVersion,parserVersion,modelId)));
    if(samePage) {
      const observed=Date.parse(raw.updated_time ?? raw.created_time);
      const stored=Date.parse(latest.fb_updated_time ?? latest.fb_created_time);
      // An older Graph response must not become the latest revision by insertion order.
      if(observed<stored) return;
      const sameCaption=latest.caption_hash===captionDigest;
      const sameVersion=sameCaption && (latest.image_source_version===imgSrcVer
        || (latest.image_source_version===legacyVersion && (raw.full_picture || !latest.image_hash)));
      let reuse=sameVersion;
      if(!sameVersion && sameCaption && latest.image_hash && raw.full_picture) {
        const image=await readImportImage(env,raw);
        // A failed comparison cannot verify either revision. Leave the scan
        // incomplete and retry discovery on the next complete pass.
        if(!image.imageHash) {
          console.warn('Facebook image revision unavailable; reconciliation skipped',{date:window.today});
          return;
        }
        reuse=image.imageHash===latest.image_hash;
      }
      if(reuse) {
        sourceIds.push(latest.id);
        work.push({importId:latest.id,raw});
        continue;
      }
      if(latest.id===importId) importId=await importSourceId(postKey,captionDigest,imgSrcVer,parserVersion,modelId);
    }
    sourceIds.push(importId);
    await env.DB.prepare(`INSERT OR IGNORE INTO special_imports(
      id,fb_post_id,fb_created_time,fb_updated_time,caption,permalink_url,
      caption_hash,image_source_version,parser_version,model_id,
      target_kind,target_day,target_service,target_collection_id,classification_reason,processing_status,fetched_at)
      SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,'pending',?16
      WHERE (SELECT id FROM special_imports WHERE fb_post_id=?2 AND parser_version=?9 AND model_id=?10 ORDER BY rowid DESC LIMIT 1) IS ?17
        OR EXISTS(SELECT 1 FROM special_imports WHERE id=?1)`).bind(
      importId,raw.id,raw.created_time,raw.updated_time ?? null,caption,raw.permalink_url ?? '',
      captionDigest,imgSrcVer,parserVersion,modelId,classification.kind,classification.day,
      classification.service,classification.collectionId,selectFormat(env,classification.reason),new Date(Date.now()).toISOString(),latest?.id ?? null).run();
    const current=await env.DB.prepare(`SELECT id FROM special_imports WHERE fb_post_id=?1 AND parser_version=?2 AND model_id=?3 ORDER BY rowid DESC LIMIT 1`)
      .bind(raw.id,parserVersion,modelId).first();
    if(current?.id!==importId) return;
    work.push({importId,raw});
  }
  for (const {importId,raw} of work) {
    const processingNow = new Date(Date.now());
    if (!isWithinProcessingHours(processingNow) || chicagoDate(processingNow) !== window.today) break;
    // A fresh matching Graph source supplies current image URLs. No retry of a
    // removed/edited source, incomplete Graph scan, or yesterday's pending row.
    const record=await claimImportAttempt(env,importId,{window,modelId,parserVersion,mode});
    if (record) await processImportAttempt(env,record,raw,{window,modelId,dailyLimit});
  }
  // Reuse durable evidence even when every source claim was already present.
  // A complete today-only Graph scan supplies the current versions for this Page.
  const writeNow=new Date(Date.now());
  if (mode==='GUARDED_AUTO' && isWithinProcessingHours(writeNow) && chicagoDate(writeNow)===window.today) {
    try {
      const deliveryResult=await reconcileDelivery(env,{sourceIds,observedAt:now.toISOString()});
      if(!alertScan) await observeDeliveryOutcome(env,deliveryResult);
    }
    catch (err) { console.error('Delivery reconcile error',String(err)); }
    let dailyResult;
    try { dailyResult=await reconcileToday(env,{sourceIds,today:window.today,weekday:window.weekday}); }
    catch(error) {
      await finishAlertScan(env,alertScan,sourceIds,alertOptions);
      throw error; // Preserve existing queue retry/fatal-error behavior.
    }
    if(!alertScan) await observeDailyOutcome(env,dailyResult,{day:window.today,observedAt:now.toISOString()});
    // A successful cron is not proof that all specials published. Emit only
    // counts/status, never poster contents, identifiers or provider responses.
    if(dailyResult.blocked?.length || dailyResult.rejectedSources?.length
      || ['Current sources awaiting recovery','No extracted evidence','No unique current saved week','Concurrent change; nothing written'].includes(dailyResult.reason)) {
      console.warn('Specials import requires attention',{
        date:window.today,sourceCount:sourceIds.length,written:dailyResult.written,
        blockedCount:dailyResult.blocked?.length??0,rejectedCount:dailyResult.rejectedSources?.length??0,
        status:dailyResult.blocked?.length || dailyResult.rejectedSources?.length ? 'review_required' : dailyResult.reason,
      });
    }
    // Special events use their own table and revisions; failures stay isolated.
    try { await reconcileEvents(env,{sourceIds,today:window.today}); }
    catch(err) { console.error('Special events reconcile error',String(err)); }
    try { await reconcileWeeklyLunch(env,window.today,{sourceIds}); }
    catch(err) { console.error('Weekly lunch reconcile error',String(err)); }
    try { await reconcileMexicanNight(env,{sourceIds}); }
    catch(err) { console.error('Mexican Night reconcile error',String(err)); }
    try { await reconcileWingWednesday(env,{sourceIds,today:window.today,scanToken:wingScanToken}); }
    catch(err) { console.error('Wing Wednesday reconcile error',String(err)); }
    await finishAlertScan(env,alertScan,sourceIds,alertOptions);
  }
  try { await pruneImportImages(env); }
  catch { console.error('Import pipeline: unable to prune old import images'); }
  try { await pruneImportHistory(env,now); }
  catch { console.error('Import pipeline: unable to prune old import history'); }
}

export async function requeueFailedImport(env, importId) {
  const record = await env.DB.prepare('SELECT id, processing_status FROM special_imports WHERE id=?1').bind(importId).first();
  if (!record) throw new Error(`Import not found: ${importId}`);
  if (record.processing_status !== 'failed') throw new Error(`Import is not in failed state: ${record.processing_status}`);
  const token=crypto.randomUUID();
  const result = await env.DB.batch([
    env.DB.prepare(`UPDATE special_imports SET processing_status='pending',extracted_json=NULL,candidate_json=NULL,
      validation_result=NULL,validation_reason='',processed_at=NULL,last_error=NULL,failure_kind=NULL,
      retry_count=0,attempt_token=?2,lease_expires_at=NULL,next_attempt_at=NULL
      WHERE id=?1 AND processing_status='failed' AND review_status='pending'`).bind(importId,token),
    env.DB.prepare(`INSERT INTO special_import_events(import_id,event_type,detail)
      SELECT ?1,'requeue','manually requeued for reprocessing' WHERE EXISTS(
        SELECT 1 FROM special_imports WHERE id=?1 AND attempt_token=?2 AND processing_status='pending')`).bind(importId,token),
  ]);
  if (result[0].meta?.changes !== 1) throw new Error('Failed to requeue import');
  return {requeued: true, id: importId};
}

const hoursDependencies={fetchPosts:fetchScanPosts,readImage:readImportImage,encodeImage:arrayBufferToBase64};
export default {
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(refreshFeed(env));
    ctx.waitUntil(runImportPipeline(env).catch((err) => console.error('Import pipeline fatal error', String(err))));
    if (hoursEnabled(env)) ctx.waitUntil(runHoursPipeline(env,hoursDependencies)
      .catch(()=>console.error('Temporary hours scan failed')));
  },
  // Webhooks refresh the feed as before. A due AI retry wakes up the same
  // complete-day import once per batch, with no need for a separate feed refresh.
  // A pipeline error is rethrown so Queues retries the batch, then dead-letters it.
  async queue(batch, env) {
    const webhook = batch.messages.some(({body}) => body?.type==='facebook-feed-change');
    const hoursRetry=batch.messages.some(({body})=>body?.type==='temporary-hours-recheck');
    const replayId=env.TEMPORARY_HOURS_REPROCESS_POST_ID;
    const replay=hoursReplayEnabled(env) && replayId && batch.messages.some(({body})=>body?.type==='temporary-hours-reprocess' && body.postId===replayId);
    const runMealQueue=async()=>{
      if (webhook) {
        console.log('Facebook webhook trigger batch', {messages: batch.messages.length});
        const [, imports] = await Promise.allSettled([refreshFeed(env), runImportPipeline(env)]);
        if (imports.status==='rejected') throw imports.reason;
      } else if (await hasDueAiRetry(env,batch.messages,new Date(Date.now()))) {
        await runImportPipeline(env);
      }
    };
    try {
      const scanHours=hoursEnabled(env) && (webhook || hoursRetry);
      if (scanHours || replay) {
        const changes=batch.messages.flatMap(({body})=>body?.type==='facebook-feed-change' && Array.isArray(body.hoursChanges)?body.hoursChanges:[]);
        // Hours failures must not prevent the existing complete-day scan.
        const work=[runMealQueue()];
        if (scanHours) work.push(runHoursPipeline(env,hoursDependencies,{changes,rechecksOnly:!webhook}));
        if (replay) work.push(replayHoursPost(env,hoursDependencies,replayId));
        const [mealResult,...hoursResults]=await Promise.allSettled(work);
        if (mealResult.status==='rejected') throw mealResult.reason;
        if (hoursResults.some(result=>result.status==='rejected')) throw new Error('Temporary hours queue processing failed');
        return;
      }
      await runMealQueue();
    } catch (error) {
      console.error('Import pipeline fatal error (queue trigger)',{webhook});
      throw error;
    }
  },
 async fetch(request, env, ctx) {
  if (new URL(request.url).pathname === WEBHOOK_PATH) return handleFacebookWebhook(request, env);
  if (request.method !== 'GET') {
    return new Response('Method not allowed', {
      status: 405,
      headers: {
        ...RESPONSE_SECURITY_HEADERS,
        Allow: 'GET',
      },
    });
  }

  // The Chicago date in the cache key refreshes relative date labels at local midnight.
  const url = new URL(request.url);
  const cacheKey = new Request(
    `${url.origin}${url.pathname}?date=${chicagoDate()}`,
  );

  const cache = caches.default;
  const cached = await cache.match(cacheKey);

  if (cached) return cached;

  // This handler only reads FB_KV. Graph API calls and KV writes are limited
  // to refreshFeed(), which is called only by the cron and webhook queue handlers.
  const response = Response.json(
    publicFeed(await getCurrentFeed(env)),
    {
      headers: {
        ...RESPONSE_SECURITY_HEADERS,
        'Cache-Control': 'public, max-age=60',
      },
    },
  );

  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
},
};
