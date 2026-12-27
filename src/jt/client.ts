// Thin client for the JustTawk API. Every call carries the signed-in person's
// own token, so JustTawk applies that person's permissions to it.
export class JtError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly body?: unknown,
  ) {
    super(message);
  }
}

type Scalar = string | number | boolean | undefined | null;
type Query = Record<string, Scalar | Scalar[]>;

const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 60_000;
export const USER_AGENT = "justtawk-mcp/0.1";

export class JtClient {
  constructor(
    private readonly base: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get<T = any>(path: string, query?: Query) {
    return this.request<T>("GET", path, undefined, query);
  }
  post<T = any>(path: string, body?: unknown) {
    return this.request<T>("POST", path, body ?? {});
  }
  patch<T = any>(path: string, body: unknown) {
    return this.request<T>("PATCH", path, body);
  }
  put<T = any>(path: string, body: unknown) {
    return this.request<T>("PUT", path, body);
  }
  delete<T = any>(path: string) {
    return this.request<T>("DELETE", path);
  }

  /** Sends one file as multipart/form-data in the field "files". */
  upload<T = any>(path: string, fileName: string, bytes: Uint8Array) {
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(bytes)]), fileName);
    return this.request<T>("POST", path, form);
  }

  async request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query || {})) {
      // Several values = the key repeated (JustTawk reads it as a list)
      for (const one of Array.isArray(v) ? v : [v]) {
        if (one !== undefined && one !== null && one !== "") url.searchParams.append(k, String(one));
      }
    }
    const form = body instanceof FormData; // fetch sets its own Content-Type for these
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/json",
          "User-Agent": USER_AGENT,
          ...(body !== undefined && !form ? { "Content-Type": "application/json" } : {}),
        },
        body: form ? body : body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(form ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS),
        redirect: "error",
      });
    } catch (e) {
      const timedOut = (e as Error)?.name === "TimeoutError";
      throw new JtError(504, timedOut ? "JustTawk did not answer in time. Try again." : "Could not reach JustTawk.");
    }
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) throw new JtError(res.status, messageFor(res.status, data), data?.code || data?.error?.code, data);
    return data as T;
  }
}

const messageFor = (status: number, data: any): string => {
  const server = String(data?.message || data?.error?.message || data?.error || "").slice(0, 500);
  switch (status) {
    case 401:
      return "Your JustTawk sign-in has expired or was revoked. Reconnect the JustTawk connector to sign in again.";
    case 403:
      return `JustTawk refused this: you don't have permission${server ? ` (${server})` : ""}.`;
    case 404:
      return server || "Not found in JustTawk, or you don't have access to it.";
    case 409:
      return server || "Someone else changed this at the same time. Fetch it again and retry.";
    case 429:
      return "Too many requests to JustTawk. Wait a minute and try again.";
    default:
      return server || `JustTawk returned an error (${status}).`;
  }
};
