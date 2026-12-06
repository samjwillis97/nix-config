/**
 * @jest-environment node
 */
import http from 'node:http';
import {AddressInfo} from 'node:net';
import {BridgeApi, FetchLike, isApiError} from '../src/api';
import type {AgentRequest, Review} from '../src/types';

interface RecordedRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface FakeBridge {
  url: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

function json(
  response: http.ServerResponse,
  status: number,
  body: unknown,
): void {
  response.writeHead(status, {'Content-Type': 'application/json'});
  response.end(JSON.stringify(body));
}

async function withBridge(
  handler: (request: RecordedRequest, response: http.ServerResponse) => void,
  run: (bridge: FakeBridge) => Promise<void>,
): Promise<void> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const recorded: RecordedRequest = {
        method: request.method ?? '',
        path: request.url ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(recorded);
      handler(recorded, response);
    });
  });
  await new Promise<void>(resolve =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  const address = server.address() as AddressInfo;
  const bridge: FakeBridge = {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve())),
      ),
  };
  try {
    await run(bridge);
  } finally {
    await bridge.close();
  }
}

const nodeFetch: FetchLike = (url, init) =>
  new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const request = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: init?.method ?? 'GET',
        headers: init?.headers,
      },
      response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(Buffer.from(chunk)));
        response.on('end', () => {
          const status = response.statusCode ?? 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            text: async () => Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    request.on('error', reject);
    if (init?.body) {
      request.write(init.body);
    }
    request.end();
  });

const review: Review = {
  id: 'rev_1',
  title: 'Agent draft',
  file_path: '/INBOX/Agent/draft.epub',
  file_id: '42',
  version: 3,
  origin: 'agent',
  notes: '',
  status: 'pending',
  created_at: '2026-12-06T12:00:00Z',
  updated_at: '2026-12-06T12:00:00Z',
};

const agentRequest: AgentRequest = {
  id: 'req_1',
  device_path: '/storage/emulated/0/Note/DAILY.note',
  opc_path: '/NOTE/Note/DAILY.note',
  file_id: '42',
  scope: 'page',
  page: 7,
  instruction: 'Tidy up the page',
  status: 'open',
  created_at: '2026-12-06T12:00:00Z',
  updated_at: '2026-12-06T12:00:00Z',
};

function api(baseUrl: string, timeoutMs = 5000): BridgeApi {
  return new BridgeApi({
    baseUrl,
    token: 'device-token',
    fetchImpl: nodeFetch,
    timeoutMs,
  });
}

describe('BridgeApi', () => {
  it('lists reviews with the device bearer token', async () => {
    await withBridge(
      (request, response) => {
        expect(request.method).toBe('GET');
        expect(request.path).toBe('/api/v1/reviews');
        expect(request.headers.authorization).toBe('Bearer device-token');
        json(response, 200, {reviews: [review]});
      },
      async bridge => {
        const reviews = await api(bridge.url).listReviews();
        expect(reviews).toHaveLength(1);
        expect(reviews[0].title).toBe('Agent draft');
      },
    );
  });

  it('sends a decision and its optional note', async () => {
    await withBridge(
      (request, response) => {
        expect(request.method).toBe('POST');
        expect(request.path).toBe('/api/v1/reviews/rev_1/decision');
        expect(JSON.parse(request.body)).toEqual({
          decision: 'changes_requested',
          note: 'Please expand section 2',
        });
        json(response, 200, {
          review: {
            ...review,
            status: 'changes_requested',
            decision_note: 'Please expand section 2',
          },
        });
      },
      async bridge => {
        const decided = await api(bridge.url).decideReview(
          'rev_1',
          'changes_requested',
          'Please expand section 2',
        );
        expect(decided.status).toBe('changes_requested');
      },
    );
  });

  it('creates a 1-based page request', async () => {
    await withBridge(
      (request, response) => {
        expect(request.method).toBe('POST');
        expect(request.path).toBe('/api/v1/requests');
        expect(JSON.parse(request.body)).toEqual({
          device_path: '/storage/emulated/0/Note/DAILY.note',
          scope: 'page',
          page: 7,
          instruction: 'Tidy up the page',
        });
        json(response, 201, {request: agentRequest});
      },
      async bridge => {
        const created = await api(bridge.url).createRequest({
          devicePath: '/storage/emulated/0/Note/DAILY.note',
          scope: 'page',
          page: 7,
          instruction: 'Tidy up the page',
        });
        expect(created.id).toBe('req_1');
      },
    );
  });

  it('omits page for a whole-notebook request', async () => {
    await withBridge(
      (request, response) => {
        const body = JSON.parse(request.body) as Record<string, unknown>;
        expect(body.scope).toBe('notebook');
        expect(Object.prototype.hasOwnProperty.call(body, 'page')).toBe(false);
        json(response, 201, {
          request: {...agentRequest, scope: 'notebook', page: 0},
        });
      },
      async bridge => {
        await api(bridge.url).createRequest({
          devicePath: '/storage/emulated/0/Note/DAILY.note',
          scope: 'notebook',
        });
      },
    );
  });

  it('lists requests', async () => {
    await withBridge(
      (request, response) => {
        expect(request.path).toBe('/api/v1/requests');
        json(response, 200, {requests: [agentRequest]});
      },
      async bridge => {
        const requests = await api(bridge.url).listRequests();
        expect(requests[0].status).toBe('open');
      },
    );
  });

  it('maps 401 to an unauthorized error that the UI can send to settings', async () => {
    await withBridge(
      (_request, response) => {
        json(response, 401, {error: 'missing or invalid bearer token'});
      },
      async bridge => {
        await expect(api(bridge.url).listReviews()).rejects.toMatchObject({
          kind: 'unauthorized',
          status: 401,
        });
      },
    );
  });

  it('keeps the bridge validation message for other HTTP errors', async () => {
    await withBridge(
      (_request, response) => {
        json(response, 400, {error: 'page must be at least 1 for page scope'});
      },
      async bridge => {
        try {
          await api(bridge.url).createRequest({
            devicePath: '/storage/emulated/0/Note/DAILY.note',
            scope: 'page',
            page: 1,
          });
          throw new Error('expected the request to fail');
        } catch (error) {
          expect(isApiError(error)).toBe(true);
          if (isApiError(error)) {
            expect(error.kind).toBe('http');
            expect(error.status).toBe(400);
            expect(error.message).toBe(
              'page must be at least 1 for page scope',
            );
          }
        }
      },
    );
  });

  it('reports an unreachable bridge', async () => {
    await expect(
      api('http://127.0.0.1:1', 200).listReviews(),
    ).rejects.toMatchObject({kind: 'unreachable'});
  });

  it('rejects a non-JSON response', async () => {
    await withBridge(
      (_request, response) => {
        response.writeHead(200, {'Content-Type': 'text/plain'});
        response.end('not json');
      },
      async bridge => {
        await expect(api(bridge.url).listReviews()).rejects.toMatchObject({
          kind: 'invalid-response',
        });
      },
    );
  });

  it('keeps an ingress HTTP status when the error body is not JSON', async () => {
    await withBridge(
      (_request, response) => {
        response.writeHead(502, {'Content-Type': 'text/html'});
        response.end('<html>bad gateway</html>');
      },
      async bridge => {
        await expect(api(bridge.url).listReviews()).rejects.toMatchObject({
          kind: 'http',
          status: 502,
          message: 'The bridge returned HTTP 502.',
        });
      },
    );
  });

  it('times out a slow bridge', async () => {
    await withBridge(
      (_request, response) => {
        setTimeout(() => json(response, 200, {reviews: []}), 200);
      },
      async bridge => {
        await expect(api(bridge.url, 25).listReviews()).rejects.toMatchObject({
          kind: 'timeout',
        });
      },
    );
  });
});
