// SSRF protection. Users give us URLs (Jira site, Slack webhook, custom webhook).
// Without checks, someone could make our server call internal addresses like
// http://169.254.169.254 (cloud metadata) or http://localhost:5432.
import dns from 'node:dns/promises';
import net from 'node:net';
import { badRequest } from './errors.js';

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('::ffff:');
}

/** Jira Cloud sites only: https://<name>.atlassian.net (optionally jira-dev.com for sandboxes). */
export function normalizeJiraSiteUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim().startsWith('http') ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    throw badRequest('That is not a valid URL');
  }
  if (u.protocol !== 'https:') throw badRequest('Jira site must use https');
  if (!/^[a-z0-9][a-z0-9-]{0,62}\.(atlassian\.net|jira-dev\.com)$/i.test(u.hostname)) {
    throw badRequest('Use your Jira Cloud address, like https://your-company.atlassian.net');
  }
  return `https://${u.hostname.toLowerCase()}`;
}

/** Outgoing webhooks (alerts): https only, public addresses only. */
export async function assertSafeOutboundUrl(raw: string, allowHosts?: RegExp): Promise<string> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw badRequest('That is not a valid URL');
  }
  if (u.protocol !== 'https:') throw badRequest('Webhook URLs must use https');
  if (allowHosts && !allowHosts.test(u.hostname)) throw badRequest('That webhook host is not allowed');
  if (net.isIP(u.hostname) && isPrivateIp(u.hostname)) throw badRequest('Private network addresses are not allowed');
  try {
    const addrs = await dns.lookup(u.hostname, { all: true });
    if (addrs.some((a) => isPrivateIp(a.address))) throw badRequest('That host resolves to a private address');
  } catch (err) {
    if ((err as any)?.status) throw err;
    // DNS failure: let the later request fail normally (keeps tests offline-friendly)
  }
  return u.toString();
}

export { isPrivateIp };
