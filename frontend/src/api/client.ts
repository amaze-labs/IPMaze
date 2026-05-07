export class ApiError extends Error {
  status: number;
  detail?: unknown;

  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

type FetchOpts = Omit<RequestInit, "body"> & {
  json?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
};

export async function apiFetch<T>(path: string, opts: FetchOpts = {}): Promise<T> {
  const url = new URL(path, window.location.origin);
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
  }

  const headers = new Headers(opts.headers);
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(opts.json);
  }

  const res = await fetch(url, {
    ...opts,
    headers,
    body,
    credentials: "include",
  });

  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent("ipmaze:unauthorized"));
    throw new ApiError(401, "Unauthorized");
  }

  if (!res.ok) {
    let detail: unknown;
    try {
      detail = await res.json();
    } catch {
      // ignore parse errors
    }
    const detailMsg =
      typeof (detail as any)?.detail === "string"
        ? (detail as any).detail
        : `Request failed with status ${res.status}`;
    throw new ApiError(res.status, detailMsg, detail);
  }

  if (res.status === 204) return undefined as T;
  return res.json();
}
