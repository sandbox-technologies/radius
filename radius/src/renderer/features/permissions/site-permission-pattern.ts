const DEFAULT_PORTS: Readonly<Record<string, string>> = { 'http:': '80', 'https:': '443' }

/**
 * Content-setting pattern for a persisted permission grant. A grant covers
 * exactly the origin that asked (scheme, host and port), never other schemes,
 * ports or subdomains. URL canonicalizes the host (IPv4 forms, IPv6 brackets,
 * case, IDN).
 *
 * The port is always written out. URL#origin drops default ports, and a
 * Chromium pattern without a port matches every port, so `https://a.test`
 * would also grant `https://a.test:8443`. Origins without a tuple origin
 * (file:, data:, unparsable input) fall back to the input unchanged.
 */
export function sitePatternFromOrigin(origin: string): string {
  try {
    const url = new URL(origin)
    if (url.origin === 'null') return origin
    const port = url.port || DEFAULT_PORTS[url.protocol]
    return port ? `${url.protocol}//${url.hostname}:${port}` : url.origin
  } catch {
    return origin
  }
}
