export async function apiFetch(path, options = {}) {
  if (!window.athena?.apiRequest) {
    throw new Error('Authenticated Electron API bridge is unavailable');
  }

  const signal = options.signal;
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }

  const requestId = options.requestId || (typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `req_${Date.now()}_${Math.random().toString(36).slice(2)}`);

  let onAbort = null;
  const abortPromise = signal
    ? new Promise((_, reject) => {
        onAbort = () => {
          try {
            window.athena.apiCancel?.(requestId);
          } catch {
            // ignore cancellation transport failures
          }
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      })
    : null;

  try {
    const requestPromise = window.athena.apiRequest({
      requestId,
      path,
      method: options.method || 'GET',
      body: options.body,
      timeoutMs: options.timeoutMs,
    });

    const result = abortPromise
      ? await Promise.race([requestPromise, abortPromise])
      : await requestPromise;

    return {
      ok: result.ok,
      status: result.status,
      json: async () => result.data,
    };
  } catch (err) {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    throw err;
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}
