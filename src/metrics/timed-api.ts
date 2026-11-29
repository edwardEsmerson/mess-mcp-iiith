// Decorates a MessApi so every portal request is timed. Wrap the client itself (inside RevokeOnUnauthorized)
// so the identity recheck after a 401 is timed too. Only the method and the endpoint path are reported,
// never parameters or bodies: the paths are fixed strings in tools.ts, so they make bounded labels.

import type { MessApi, Params } from "../api/client.js";
import type { PortalSpan } from "./model.js";

export class TimedMessApi implements MessApi {
  constructor(
    private readonly inner: MessApi,
    private readonly onRequest: (span: PortalSpan, error?: unknown) => void,
  ) {}

  get<T>(endpoint: string, params?: Params): Promise<T> {
    return this.time("GET", endpoint, () => this.inner.get<T>(endpoint, params));
  }

  post<T>(endpoint: string, body?: unknown): Promise<T> {
    return this.time("POST", endpoint, () => this.inner.post<T>(endpoint, body));
  }

  put<T>(endpoint: string, body?: unknown): Promise<T> {
    return this.time("PUT", endpoint, () => this.inner.put<T>(endpoint, body));
  }

  delete<T>(endpoint: string, params?: Params): Promise<T> {
    return this.time("DELETE", endpoint, () => this.inner.delete<T>(endpoint, params));
  }

  private async time<T>(method: string, endpoint: string, call: () => Promise<T>): Promise<T> {
    const start = performance.now();
    try {
      const result = await call();
      this.onRequest({ request: `${method} ${endpoint}`, start, ms: performance.now() - start });
      return result;
    } catch (error) {
      this.onRequest({ request: `${method} ${endpoint}`, start, ms: performance.now() - start }, error);
      throw error;
    }
  }
}
