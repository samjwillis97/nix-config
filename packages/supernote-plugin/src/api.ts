import type {
  AgentRequest,
  NewRequest,
  PluginConfig,
  Review,
  ReviewDecision,
} from './types';

export type ApiErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'unreachable'
  | 'timeout'
  | 'http'
  | 'invalid-response';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;

  constructor(kind: ApiErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

interface FetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init?: FetchInit,
) => Promise<FetchResponse>;

const globalFetch = ((url: string, init?: FetchInit) =>
  fetch(url, init)) as FetchLike;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function errorMessage(value: unknown, fallback: string): string {
  if (isRecord(value) && typeof value.error === 'string' && value.error) {
    return value.error;
  }
  return fallback;
}

export interface BridgeApiOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

/**
 * Small, testable client for the bridge device-token API. It deliberately
 * sends the bearer token only to the configured base URL and never logs a
 * request or response body.
 */
export class BridgeApi {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: BridgeApiOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? globalFetch;
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  async listReviews(status?: string): Promise<Review[]> {
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    const data = await this.request<unknown>('GET', `/api/v1/reviews${query}`);
    if (!isRecord(data) || !Array.isArray(data.reviews)) {
      throw new ApiError(
        'invalid-response',
        'The bridge returned an unexpected reviews response.',
      );
    }
    return data.reviews as Review[];
  }

  async decideReview(
    id: string,
    decision: ReviewDecision,
    note: string,
  ): Promise<Review> {
    const data = await this.request<unknown>(
      'POST',
      `/api/v1/reviews/${encodeURIComponent(id)}/decision`,
      {decision, note: note.trim()},
    );
    if (!isRecord(data) || !isRecord(data.review)) {
      throw new ApiError(
        'invalid-response',
        'The bridge returned an unexpected review response.',
      );
    }
    return data.review as unknown as Review;
  }

  async listRequests(status?: string): Promise<AgentRequest[]> {
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    const data = await this.request<unknown>('GET', `/api/v1/requests${query}`);
    if (!isRecord(data) || !Array.isArray(data.requests)) {
      throw new ApiError(
        'invalid-response',
        'The bridge returned an unexpected requests response.',
      );
    }
    return data.requests as AgentRequest[];
  }

  async createRequest(request: NewRequest): Promise<AgentRequest> {
    if (
      request.scope === 'page' &&
      (!request.page || !Number.isInteger(request.page) || request.page < 1)
    ) {
      throw new ApiError('http', 'A page request needs a 1-based page number.');
    }
    const body: Record<string, unknown> = {
      device_path: request.devicePath,
      scope: request.scope,
      instruction: request.instruction ?? '',
    };
    if (request.scope === 'page') {
      body.page = request.page;
    }
    const data = await this.request<unknown>('POST', '/api/v1/requests', body);
    if (!isRecord(data) || !isRecord(data.request)) {
      throw new ApiError(
        'invalid-response',
        'The bridge returned an unexpected request response.',
      );
    }
    return data.request as unknown as AgentRequest;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${this.token}`,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: FetchResponse;
    try {
      response = await this.withTimeout(
        this.fetchImpl(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
    } catch (error) {
      if (isApiError(error)) {
        throw error;
      }
      throw new ApiError(
        'unreachable',
        'Could not reach the bridge. Check the API URL, Wi-Fi and that the bridge is running.',
      );
    }

    let raw: string;
    try {
      raw = await response.text();
    } catch {
      throw new ApiError(
        'invalid-response',
        'The bridge response could not be read.',
      );
    }
    let parsed: unknown = null;
    let parseFailed = false;
    if (raw.trim() !== '') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parseFailed = true;
      }
    }

    if (response.status === 401) {
      throw new ApiError(
        'unauthorized',
        'The device token was rejected. Open Settings and check the token.',
        401,
      );
    }
    if (response.status === 403) {
      throw new ApiError(
        'forbidden',
        'This token is not allowed to use this endpoint. Use the device token, not an agent token.',
        403,
      );
    }
    if (!response.ok) {
      throw new ApiError(
        'http',
        errorMessage(parsed, `The bridge returned HTTP ${response.status}.`),
        response.status,
      );
    }
    if (parseFailed) {
      throw new ApiError(
        'invalid-response',
        'The bridge returned a response that was not JSON.',
      );
    }
    return parsed as T;
  }

  private async withTimeout<T>(promise: Promise<T>): Promise<T> {
    // If the timeout wins, the original fetch may still settle later. Attach a
    // no-op handler so a late rejection does not become unhandled.
    promise.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(
          new ApiError(
            'timeout',
            'The bridge did not respond in time. Check that it is reachable.',
          ),
        );
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}

/** A convenience for screens that already loaded PluginConfig. */
export function apiForConfig(config: PluginConfig): BridgeApi {
  return new BridgeApi({baseUrl: config.baseUrl, token: config.token});
}
