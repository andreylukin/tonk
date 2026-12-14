// Owner verification through the existing oauth2-proxy, the same check Caddy's forward_auth makes.
// Tonk has no login of its own. The browser's session cookie is sent to oauth2-proxy's loopback /oauth2/auth.
// Only oauth2-proxy's own answer counts: HTTP 202 plus its X-Auth-Request-Email. Request headers from the
// internet or from local processes (X-Forwarded-Email and similar) are never read.
export function createProxyOwnerVerifier({ endpoint = 'http://127.0.0.1:4180/oauth2/auth', ownerEmail, fetchImpl = fetch, timeoutMs = 2000 } = {}) {
  if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\]):\d{2,5}\/oauth2\/auth$/.test(endpoint) || !/^[^\s@]+@[^\s@]+$/.test(ownerEmail ?? '')) throw new Error('Owner verifier unavailable');
  const owner = ownerEmail.toLowerCase();
  return async cookieHeader => {
    try {
      if (typeof cookieHeader !== 'string' || !cookieHeader || cookieHeader.length > 8192 || /[\r\n]/.test(cookieHeader)) return false;
      const res = await fetchImpl(endpoint, { method: 'GET', headers: { cookie: cookieHeader }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      const email = res.headers.get('x-auth-request-email');
      return res.status === 202 && typeof email === 'string' && email.toLowerCase() === owner;
    } catch { return false; } // proxy down, slow or confused: no owner
  };
}
