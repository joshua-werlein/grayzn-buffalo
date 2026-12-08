import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';

// CSP remains Report-Only: Cloudflare JavaScript Detections injects changing
// executable inline scripts at the edge. Do not add script-src unsafe-inline.
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "img-src 'self' data:",
  "font-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' https://challenges.cloudflare.com https://static.cloudflareinsights.com",
  "worker-src 'self'",
  "connect-src 'self' https://cloudflareinsights.com https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com https://www.google.com",
  "form-action 'self'",
].join('; ');

export const onRequest = defineMiddleware(async (context, next) => {
  // Astro 7 admits form submissions without Origin; preserve the previous denial.
  if (env && context.locals) (context.locals as any).cfEnv ??= env;
  const request = context.request;
  const formTypes = ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];
  const type = request?.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const missingOrigin = request && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)
    && !request.headers.has('origin') && (!type || formTypes.includes(type));
  // Astro always injects the runtime /_image endpoint for server output and the
  // Cloudflare adapter's `compile` mode cannot opt out. The site renders no
  // astro:assets images, so refuse the route before it can fetch or proxy.
  const imageEndpoint = /^\/_image\/?$/.test(context.url.pathname);
  const response = missingOrigin
    ? new Response('Cross-site form submissions are forbidden', { status: 403 })
    : imageEndpoint
      ? new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } })
      : await next();
  const headers = new Headers(response.headers);
  const pathname = context.url.pathname;
  const isProductionHost = ['grayznbuffalo.com', 'www.grayznbuffalo.com'].includes(context.url.hostname);

  // Site-wide security headers.
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set(
    'Permissions-Policy',
    'geolocation=(), camera=(), microphone=(), payment=(), usb=()',
  );
  headers.set('X-Frame-Options', 'DENY');
  headers.set(
    'Strict-Transport-Security',
    'max-age=15552000; includeSubDomains',
  );
  headers.set('Content-Security-Policy-Report-Only', CSP_REPORT_ONLY);

  // Prevent admin pages from being cached or indexed.
  if (pathname === '/admin' || pathname.startsWith('/admin/') ||
      pathname === '/api/menu-photo' || pathname === '/api/welcome-photo') {
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }

  // Pages re-evaluate the Automatic delivery deadline on every request. A layout
  // cannot set this itself: streamed HTML commits headers before it renders.
  if (headers.get('Content-Type')?.startsWith('text/html') && !headers.has('Cache-Control')) {
    headers.set('Cache-Control', 'no-store');
  }

  // Prevent Astro API endpoints from being indexed.
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }

  // Preview, staging, and temporary deployment URLs must never compete with the
  // canonical production domain in search results.
  if (!isProductionHost) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }

  if (pathname === '/menu.json') {
    headers.set('Cache-Control', 'public, max-age=300, s-maxage=300');
  }

  if (pathname === '/menu') {
    headers.append('Link', '</menu.json>; rel="alternate"; type="application/json"');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});
