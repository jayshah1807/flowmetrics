// Reads JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN from ./jira.env (or the file in $JIRA_ENV). Never commit that file.
import fs from 'node:fs';
const env = Object.fromEntries(fs.readFileSync(process.env.JIRA_ENV ?? new URL('./jira.env', import.meta.url), 'utf8').split('\n').filter(l => l.includes('=') && !l.trim().startsWith('#')).map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^['"]|['"]$/g, '')]; }));
export const SITE = 'https://' + env.JIRA_SITE.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
export const EMAIL = env.JIRA_EMAIL; export const TOKEN = env.JIRA_API_TOKEN;
const AUTH = 'Basic ' + Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64');
export async function j(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(SITE + path, { method, headers: { Authorization: AUTH, Accept: 'application/json', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 429 && attempt < 5) { await new Promise(s => setTimeout(s, (Number(r.headers.get('retry-after')) || 2 ** attempt) * 1000)); continue; }
    const text = await r.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
    if (!r.ok) throw new Error(`${method} ${path} → ${r.status}: ${typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data).slice(0, 500)}`);
    return data;
  }
}
