// Jira Cloud REST client with the resilience Atlassian asks for:
//  - 429 / 503: wait at least Retry-After, exponential backoff 2s→4s→8s→16s with 0.7–1.3 jitter, max 4 retries
//  - hourly quota exhausted (RateLimit-Reason jira-quota-*): stop and report when it resets
//  - timeouts on every call, safe retries only for idempotent requests
//  - search/jql pagination guarded against repeated tokens (a known Jira bug)

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;

export type JiraAuth =
  | { kind: 'basic'; email: string; apiToken: string }
  | { kind: 'bearer'; getToken: () => Promise<string>; onUnauthorized?: () => Promise<void> };

export class JiraError extends Error {
  constructor(message: string, public status: number, public body?: unknown) {
    super(message);
  }
}
export class JiraRateLimitError extends JiraError {
  constructor(public resetAt: string | null, public reason: string | null) {
    super(`Jira rate limit reached${reason ? ` (${reason})` : ''}`, 429);
  }
}

export interface JiraClientOptions {
  baseUrl: string; // https://site.atlassian.net  or  https://api.atlassian.com/ex/jira/{cloudId}
  auth: JiraAuth;
  fetch?: FetchLike;
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class JiraClient {
  calls = 0;
  private fetchImpl: FetchLike;
  constructor(private opts: JiraClientOptions) {
    this.fetchImpl = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  }

  private async headers(): Promise<Record<string, string>> {
    const h: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'Flowmetric/1.0' };
    if (this.opts.auth.kind === 'basic') {
      h.Authorization = 'Basic ' + Buffer.from(`${this.opts.auth.email}:${this.opts.auth.apiToken}`).toString('base64');
    } else {
      h.Authorization = `Bearer ${await this.opts.auth.getToken()}`;
    }
    return h;
  }

  async request<T = any>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, opts: { idempotent?: boolean } = {}): Promise<T> {
    const idempotent = opts.idempotent ?? (method === 'GET' || method === 'PUT' || method === 'DELETE');
    const maxRetries = this.opts.maxRetries ?? 4;
    const base = this.opts.baseDelayMs ?? 2000;
    const sleep = this.opts.sleep ?? defaultSleep;
    let refreshedAuth = false;

    for (let attempt = 0; ; attempt++) {
      this.calls++;
      let res: Response;
      try {
        res = await this.fetchImpl(this.opts.baseUrl + path, {
          method,
          headers: await this.headers(),
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
        });
      } catch (err) {
        // Network error or timeout: retry idempotent calls with backoff
        if (idempotent && attempt < maxRetries) {
          await sleep(base * 2 ** attempt * jitter());
          continue;
        }
        throw new JiraError(`Could not reach Jira: ${(err as Error).message}`, 0);
      }

      if (res.ok) {
        if (res.status === 204) return undefined as T;
        return (await res.json()) as T;
      }

      // Expired OAuth token: refresh once, then retry
      if (res.status === 401 && this.opts.auth.kind === 'bearer' && this.opts.auth.onUnauthorized && !refreshedAuth) {
        refreshedAuth = true;
        await this.opts.auth.onUnauthorized();
        continue;
      }

      const reason = res.headers.get('RateLimit-Reason') ?? res.headers.get('X-RateLimit-Reason');
      if (res.status === 429 && reason && reason.startsWith('jira-quota')) {
        // Hourly quota used up: retrying now only makes it worse
        throw new JiraRateLimitError(res.headers.get('X-RateLimit-Reset'), reason);
      }

      const retryAfter = Number(res.headers.get('Retry-After'));
      const retryable = res.status === 429 || res.status === 503 || (res.status >= 500 && idempotent);
      if (retryable && attempt < maxRetries) {
        const backoff = base * 2 ** attempt * jitter();
        await sleep(Math.max(Number.isFinite(retryAfter) ? retryAfter * 1000 : 0, backoff));
        continue;
      }
      if (res.status === 429) throw new JiraRateLimitError(res.headers.get('X-RateLimit-Reset'), reason);

      let errBody: any = null;
      try {
        errBody = await res.json();
      } catch {
        /* not JSON */
      }
      const msg = errBody?.errorMessages?.join('; ') || errBody?.message || res.statusText || 'Jira request failed';
      throw new JiraError(`Jira ${res.status}: ${msg}`, res.status, errBody);
    }
  }

  // ---- Endpoints ----

  myself() {
    return this.request<{ accountId: string; displayName: string; emailAddress?: string }>('GET', '/rest/api/3/myself');
  }

  fields() {
    return this.request<{ id: string; name: string; custom: boolean; schema?: { custom?: string } }[]>('GET', '/rest/api/3/field');
  }

  statuses() {
    return this.request<{ name: string; statusCategory?: { key: string } }[]>('GET', '/rest/api/3/status');
  }

  async projects(): Promise<{ id: string; key: string; name: string }[]> {
    const out: any[] = [];
    for (let startAt = 0, guard = 0; guard < 200; guard++) {
      const page = await this.request<any>('GET', `/rest/api/3/project/search?startAt=${startAt}&maxResults=50&orderBy=key`);
      out.push(...(page.values ?? []));
      if (page.isLast || !page.values?.length) break;
      startAt += page.values.length;
    }
    return out;
  }

  async boards(projectKey: string): Promise<{ id: number; name: string; type: string }[]> {
    const out: any[] = [];
    for (let startAt = 0, guard = 0; guard < 50; guard++) {
      const page = await this.request<any>('GET', `/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(projectKey)}&startAt=${startAt}&maxResults=50`);
      out.push(...(page.values ?? []));
      if (page.isLast || !page.values?.length) break;
      startAt += page.values.length;
    }
    return out;
  }

  /** Which field the board estimates in (the authoritative story points field for that board). */
  async boardEstimationField(boardId: number): Promise<string | null> {
    const c = await this.request<any>('GET', `/rest/agile/1.0/board/${boardId}/configuration`);
    return c?.estimation?.type === 'field' ? c.estimation.field?.fieldId ?? null : null;
  }

  async sprints(boardId: number): Promise<any[]> {
    const out: any[] = [];
    for (let startAt = 0, guard = 0; guard < 100; guard++) {
      const page = await this.request<any>('GET', `/rest/agile/1.0/board/${boardId}/sprint?startAt=${startAt}&maxResults=50`);
      out.push(...(page.values ?? []));
      if (page.isLast || !page.values?.length) break;
      startAt += page.values.length;
    }
    return out;
  }

  /** Enhanced JQL search (the old /rest/api/3/search was removed). Yields pages of issues. */
  async *searchIssues(jql: string, fields: string[], opts: { pageSize?: number; maxPages?: number } = {}): AsyncGenerator<any[]> {
    const seenTokens = new Set<string>();
    let nextPageToken: string | null = null;
    for (let page = 0; page < (opts.maxPages ?? 2000); page++) {
      const res: any = await this.request('POST', '/rest/api/3/search/jql', { jql, fields, expand: 'changelog', maxResults: opts.pageSize ?? 100, ...(nextPageToken ? { nextPageToken } : {}) }, { idempotent: true });
      const issues = res.issues ?? [];
      if (issues.length) yield issues;
      const token: string | undefined = res.nextPageToken;
      // Stop if: last page, no issues, no token, or Jira hands back a token we've already used
      if (res.isLast === true || !issues.length || !token || seenTokens.has(token)) break;
      seenTokens.add(token);
      nextPageToken = token;
    }
  }

  /** Full changelog when the search response only included part of it. */
  async changelog(issueIdOrKey: string): Promise<any[]> {
    const out: any[] = [];
    for (let startAt = 0, guard = 0; guard < 100; guard++) {
      const page = await this.request<any>('GET', `/rest/api/3/issue/${encodeURIComponent(issueIdOrKey)}/changelog?startAt=${startAt}&maxResults=100`);
      out.push(...(page.values ?? []));
      if (page.isLast || !page.values?.length || out.length >= (page.total ?? Infinity)) break;
      startAt += page.values.length;
    }
    return out;
  }

  registerWebhooks(url: string, jqlFilter: string) {
    return this.request<{ webhookRegistrationResult: { createdWebhookId?: number; errors?: string[] }[] }>('POST', '/rest/api/3/webhook', {
      url,
      webhooks: [{ events: ['jira:issue_created', 'jira:issue_updated', 'jira:issue_deleted'], jqlFilter }],
    });
  }

  refreshWebhooks(ids: number[]) {
    return this.request<{ expirationDate: string }>('PUT', '/rest/api/3/webhook/refresh', { webhookIds: ids });
  }

  deleteWebhooks(ids: number[]) {
    return this.request('DELETE', '/rest/api/3/webhook', { webhookIds: ids });
  }
}

function jitter() {
  return 0.7 + Math.random() * 0.6;
}
