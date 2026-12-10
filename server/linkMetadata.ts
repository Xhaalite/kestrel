import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

export class LinkFetchError extends Error {}

const blocked = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const)
  blocked.addSubnet(address, prefix, 'ipv6');
const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');
let pendingLookups = 0;

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return globalIpv6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
  return false;
}

export function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

async function resolvePublicAddress(
  url: URL,
  signal: AbortSignal,
): Promise<{ address: string; family: number }> {
  if (signal.aborted) throw new LinkFetchError('Link preview timed out.');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (
    hostname.toLowerCase() === 'localhost' ||
    hostname.toLowerCase().endsWith('.localhost') ||
    hostname.toLowerCase().endsWith('.local')
  ) {
    throw new LinkFetchError('Local URLs are not allowed.');
  }
  const family = isIP(hostname);
  let addresses: { address: string; family: number }[];
  if (family) {
    addresses = [{ address: hostname, family }];
  } else {
    if (pendingLookups >= 8) throw new LinkFetchError('Too many pending DNS lookups.');
    try {
      addresses = await new Promise((resolve, reject) => {
        const abort = () => reject(new LinkFetchError('Link preview timed out.'));
        signal.addEventListener('abort', abort, { once: true });
        // The preview can time out while the OS resolver is still working.
        pendingLookups++;
        lookup(hostname, { all: true, verbatim: true })
          .finally(() => {
            pendingLookups--;
            signal.removeEventListener('abort', abort);
          })
          .then(
            (results) => {
              resolve(results);
            },
            (error: unknown) => {
              reject(error);
            },
          );
      });
    } catch (error) {
      if (error instanceof LinkFetchError) throw error;
      throw new LinkFetchError('Unable to resolve URL.');
    }
  }
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new LinkFetchError('URL must resolve to a public address.');
  }
  return addresses[0];
}

async function fetchPage(
  url: URL,
  signal: AbortSignal,
): Promise<{ status: number; location?: string; html: string }> {
  const destination = await resolvePublicAddress(url, signal);
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.get(
      url,
      {
        signal,
        agent: false,
        family: destination.family,
        lookup: (_hostname, _options, callback) =>
          callback(null, destination.address, destination.family),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (compatible; Kestrel/1.0; +https://github.com/xhaalite/kestrel)',
        },
      },
      (response) => {
        const status = response.statusCode || 0;
        if (status >= 300 && status < 400) {
          response.destroy();
          resolve({ status, location: response.headers.location, html: '' });
          return;
        }
        if (
          status < 200 ||
          status >= 300 ||
          !response.headers['content-type']?.toLowerCase().includes('text/html')
        ) {
          response.destroy();
          reject(new LinkFetchError('URL must point to an accessible HTML page.'));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1024 * 1024) {
            response.destroy(new LinkFetchError('HTML page is too large.'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('aborted', () =>
          reject(new LinkFetchError('Link preview response was interrupted.')),
        );
        response.on('end', () => resolve({ status, html: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    request.on('error', () => reject(new LinkFetchError('Unable to fetch link preview.')));
  });
}

export async function fetchLinkPage(initialUrl: URL): Promise<{ url: URL; html: string }> {
  const signal = AbortSignal.timeout(5000);
  let url = initialUrl;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetchPage(url, signal);
    if (response.status < 300 || response.status >= 400) return { url, html: response.html };
    if (!response.location || redirects === 3)
      throw new LinkFetchError('Too many or invalid redirects.');
    let destination: URL;
    try {
      destination = new URL(response.location, url);
    } catch {
      throw new LinkFetchError('Invalid redirect URL.');
    }
    const next = parseHttpUrl(destination.href);
    if (!next) throw new LinkFetchError('Invalid redirect URL.');
    url = next;
  }
  throw new LinkFetchError('Too many redirects.');
}
