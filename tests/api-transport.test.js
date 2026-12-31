import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiTransportManager } from '../app/api-transport.js';
import { apiFetch } from '../src/api.js';

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

test('ApiTransportManager enforces token and path validation', async () => {
    const managerNoToken = new ApiTransportManager({
        getApiBaseUrl: () => 'http://127.0.0.1:3000',
        getApiToken: () => null
    });
    await assert.rejects(
        () => managerNoToken.request({ path: '/exam/mcq' }),
        /authentication is unavailable/
    );

    const manager = new ApiTransportManager({
        getApiBaseUrl: () => 'http://127.0.0.1:3000',
        getApiToken: () => 'valid-token'
    });

    await assert.rejects(
        () => manager.request({ path: '/unauthorized/path' }),
        /invalid path/
    );

    await assert.rejects(
        () => manager.request({ path: '/exam/mcq', method: 'DELETE' }),
        /invalid method/
    );

    let observedHeaders = null;
    const loginManager = new ApiTransportManager({
        getApiBaseUrl: () => 'http://127.0.0.1:3000',
        getApiToken: () => 'valid-token',
        fetchImpl: async (_url, options) => {
            observedHeaders = options.headers;
            return new Response(JSON.stringify({ message: 'Signed in' }), { status: 200 });
        }
    });
    const loginResponse = await loginManager.request({
        path: '/auth/login',
        method: 'POST',
        candidateToken: 'cand-token',
        body: JSON.stringify({ userId: 'student-1', password: 'secret' })
    });
    assert.equal(loginResponse.ok, true);
    assert.equal(observedHeaders['X-Candidate-Token'], 'cand-token');
});

test('ApiTransportManager times out stalled requests and cleans up active requests map', async () => {
    let observedSignal = null;
    const stall = deferred();

    const manager = new ApiTransportManager({
        getApiBaseUrl: () => 'http://127.0.0.1:3000',
        getApiToken: () => 'valid-token',
        fetchImpl: async (url, options) => {
            observedSignal = options.signal;
            return stall.promise;
        }
    });

    const requestPromise = manager.request({
        requestId: 'req-timeout-test',
        path: '/exam/mcq',
        timeoutMs: 150
    });

    assert.equal(manager.activeCount, 1);
    await assert.rejects(
        () => requestPromise,
        /API request timed out after 150ms/
    );

    assert.equal(observedSignal.aborted, true);
    assert.equal(manager.activeCount, 0);
});

test('ApiTransportManager cancels active in-flight request by requestId', async () => {
    let observedSignal = null;

    const manager = new ApiTransportManager({
        getApiBaseUrl: () => 'http://127.0.0.1:3000',
        getApiToken: () => 'valid-token',
        fetchImpl: async (url, options) => {
            observedSignal = options.signal;
            return new Promise(() => {});
        }
    });

    const reqPromise = manager.request({
        requestId: 'req-cancel-123',
        path: '/exam/mcq'
    });

    assert.equal(manager.activeCount, 1);
    const cancelResult = manager.cancel('req-cancel-123');
    assert.equal(cancelResult, true);

    await assert.rejects(
        () => reqPromise,
        /API request aborted/
    );

    assert.equal(manager.activeCount, 0);
    assert.equal(observedSignal.aborted, true);
});

test('ApiTransportManager cancelAll aborts all pending requests', async () => {
    const manager = new ApiTransportManager({
        getApiBaseUrl: () => 'http://127.0.0.1:3000',
        getApiToken: () => 'valid-token',
        fetchImpl: async () => new Promise(() => {})
    });

    const p1 = manager.request({ requestId: 'req-1', path: '/exam/mcq' });
    const p2 = manager.request({ requestId: 'req-2', path: '/exam/answer', method: 'POST', body: '{}' });

    assert.equal(manager.activeCount, 2);
    manager.cancelAll();
    assert.equal(manager.activeCount, 0);

    await assert.rejects(() => p1, /API request aborted/);
    await assert.rejects(() => p2, /API request aborted/);
});

test('apiFetch bridge attaches requestId, handles caller cancellation, and cleans up listeners', async () => {
    const cancelledRequestIds = [];
    const receivedRequests = [];
    const pendingApiRequests = new Map();

    const originalAthena = globalThis.window?.athena;
    globalThis.window = {
        athena: {
            apiRequest: (payload) => {
                receivedRequests.push(payload);
                const reqDeferred = deferred();
                pendingApiRequests.set(payload.requestId, reqDeferred);
                return reqDeferred.promise;
            },
            apiCancel: (requestId) => {
                cancelledRequestIds.push(requestId);
                const reqDeferred = pendingApiRequests.get(requestId);
                if (reqDeferred) {
                    reqDeferred.reject(new Error('API request aborted'));
                }
            }
        }
    };

    try {
        const controller = new AbortController();
        const fetchPromise = apiFetch('/exam/mcq', {
            signal: controller.signal,
            timeoutMs: 5000
        });

        assert.equal(receivedRequests.length, 1);
        const { requestId } = receivedRequests[0];
        assert.ok(requestId);

        controller.abort();

        await assert.rejects(
            () => fetchPromise,
            (err) => err.name === 'AbortError'
        );

        assert.deepEqual(cancelledRequestIds, [requestId]);

        // Pre-aborted signal throws synchronously before IPC
        const preAborted = new AbortController();
        preAborted.abort();
        await assert.rejects(
            () => apiFetch('/exam/mcq', { signal: preAborted.signal }),
            (err) => err.name === 'AbortError'
        );
        assert.equal(receivedRequests.length, 1);
    } finally {
        if (originalAthena) {
            globalThis.window.athena = originalAthena;
        } else {
            delete globalThis.window;
        }
    }
});
