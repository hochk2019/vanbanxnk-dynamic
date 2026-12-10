// 301 www.vanbanxnk.com -> vanbanxnk.com (apex), on every request.
//
// Pages `_redirects` CANNOT do this: its source is matched against the
// path only, never the hostname, so the line
//   https://www.vanbanxnk.com/* https://vanbanxnk.com/:splat 301
// deploys without complaint and silently does nothing (verified 02/12/2026).
// This middleware is the documented fix; it lives in the repo and deploys
// with the site. Apex requests just pass through via context.next().

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (url.hostname === 'www.vanbanxnk.com') {
    url.hostname = 'vanbanxnk.com';
    return Response.redirect(url.toString(), 301);
  }
  return context.next();
}
