import { randomUUID } from 'crypto';

export const DEFAULT_API_TIMEOUT_MS = 30000;
export const MAX_API_TIMEOUT_MS = 120000;
export const MIN_API_TIMEOUT_MS = 100;

export class ApiTransportManager {
    constructor({ getApiBaseUrl, getApiToken, fetchImpl = globalThis.fetch } = {}) {
        this.getApiBaseUrl = typeof getApiBaseUrl === 'function' ? getApiBaseUrl : () => getApiBaseUrl;
        this.getApiToken = typeof getApiToken === 'function' ? getApiToken : () => getApiToken;
        this.fetch = fetchImpl;
        this.activeRequests = new Map();
    }

    get activeCount() {
        return this.activeRequests.size;
    }

    cancel(requestId) {
        if (typeof requestId !== 'string' || !requestId) {
            return false;
        }
        const controller = this.activeRequests.get(requestId);
        if (controller) {
            controller.abort(new DOMException('Request cancelled', 'AbortError'));
            this.activeRequests.delete(requestId);
            return true;
        }
        return false;
    }

    cancelAll() {
        for (const controller of this.activeRequests.values()) {
            try {
                controller.abort(new DOMException('All requests cancelled', 'AbortError'));
            } catch {
                // ignore
            }
        }
        this.activeRequests.clear();
    }

    async request(requestPayload) {
        const token = this.getApiToken();
        if (!token) {
            throw new Error('API request rejected: authentication is unavailable');
        }

        const apiPath = requestPayload?.path;
        const requestedMethod = requestPayload?.method || 'GET';
        const requestBody = requestPayload?.body;

        if (typeof requestedMethod !== 'string') {
            throw new Error('API request rejected: invalid method');
        }

        const method = requestedMethod.toUpperCase();
        if (method !== 'GET' && method !== 'POST') {
            throw new Error('API request rejected: invalid method');
        }

        if (typeof apiPath !== 'string' || !/^\/(?:exam(?:\/|$)|auth\/login$)/.test(apiPath)) {
            throw new Error('API request rejected: invalid path');
        }

        if (requestBody !== undefined && typeof requestBody !== 'string') {
            throw new Error('API request rejected: invalid body');
        }

        const requestId = typeof requestPayload?.requestId === 'string' && requestPayload.requestId.trim()
            ? requestPayload.requestId.trim()
            : randomUUID();

        let timeoutMs = DEFAULT_API_TIMEOUT_MS;
        if (typeof requestPayload?.timeoutMs === 'number' && Number.isFinite(requestPayload.timeoutMs) && requestPayload.timeoutMs > 0) {
            timeoutMs = Math.min(Math.max(Math.floor(requestPayload.timeoutMs), MIN_API_TIMEOUT_MS), MAX_API_TIMEOUT_MS);
        }

        const controller = new AbortController();
        this.activeRequests.set(requestId, controller);

        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const combinedSignal = AbortSignal.any([controller.signal, timeoutSignal]);

        const headers = {
            Authorization: `Bearer ${token}`
        };

        if (typeof requestPayload?.candidateToken === 'string' && requestPayload.candidateToken) {
            headers['X-Candidate-Token'] = requestPayload.candidateToken;
        }

        if (requestBody !== undefined) {
            headers['Content-Type'] = 'application/json';
        }

        const baseUrl = this.getApiBaseUrl();
        let onSignalAbort = null;
        const abortPromise = new Promise((_, reject) => {
            onSignalAbort = () => {
                if (timeoutSignal.aborted) {
                    reject(new Error(`API request timed out after ${timeoutMs}ms`));
                } else {
                    reject(new Error('API request aborted'));
                }
            };
            combinedSignal.addEventListener('abort', onSignalAbort, { once: true });
        });

        try {
            const fetchPromise = (async () => {
                const response = await this.fetch(`${baseUrl}${apiPath}`, {
                    method,
                    headers,
                    body: method === 'GET' ? undefined : requestBody,
                    signal: combinedSignal
                });

                const responseText = await response.text();
                let data;
                try {
                    data = responseText ? JSON.parse(responseText) : null;
                } catch {
                    data = { message: responseText || `Request failed with status ${response.status}` };
                }

                return {
                    ok: response.ok,
                    status: response.status,
                    data
                };
            })();

            return await Promise.race([fetchPromise, abortPromise]);
        } catch (err) {
            if (combinedSignal.aborted) {
                if (timeoutSignal.aborted) {
                    throw new Error(`API request timed out after ${timeoutMs}ms`, { cause: err });
                }
                throw new Error('API request aborted', { cause: err });
            }
            throw err;
        } finally {
            if (onSignalAbort) {
                combinedSignal.removeEventListener('abort', onSignalAbort);
            }
            this.activeRequests.delete(requestId);
        }
    }
}
