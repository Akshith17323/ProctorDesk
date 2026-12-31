import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-clock-'));
const token = 'a'.repeat(32);
const password = 'test-password';
process.env.API_TOKEN = token;
process.env.SESSIONS_PATH = path.join(sessionsDir, 'sessions.json');
process.env.USERS_PATH = path.join(sessionsDir, 'users.json');
const { hashPassword } = require('../backend/passwords.js');
const passwordHash = hashPassword(password);
const users = Array.from({ length: 10 }, (_, index) => ({
    userId: `test-candidate-${index + 1}`,
    name: `Test Candidate ${index + 1}`,
    passwordHash,
}));
fs.writeFileSync(process.env.USERS_PATH, JSON.stringify(users));
const { app, readSessions, saveSessions } = require('../backend/server.js');

let server;

before(async () => {
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
});

after(async () => {
    try {
        if (server?.listening) {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    } finally {
        fs.rmSync(sessionsDir, { recursive: true, force: true });
    }
});

async function request(route, body, status = 200, candidateToken) {
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (candidateToken) headers['X-Candidate-Token'] = candidateToken;
    const res = await fetch(`http://127.0.0.1:${server.address().port}/exam/${route}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
}

let nextCandidate = 0;

async function startExam() {
    const userId = `test-candidate-${++nextCandidate}`;
    const loginRes = await fetch(`http://127.0.0.1:${server.address().port}/auth/login`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, password }),
    });
    const loginData = await loginRes.json();
    assert.equal(loginRes.status, 200, JSON.stringify(loginData));
    const started = await request('start', { candidateToken: loginData.token }, 201);
    return { ...started, candidateToken: loginData.token };
}

test('a gap pauses the timer and reconnecting restores the saved time and answer', async (t) => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const { sessionId, remainingMs, candidateToken } = await startExam();
    assert.equal(remainingMs, 30 * 60 * 1000);

    now += 15_000; // The questions can take time to load before the first check-in.
    await request('answer', { sessionId, questionId: 1, selectedAnswer: 0 }, 409, candidateToken);
    assert.equal((await request('heartbeat', { sessionId }, 200, candidateToken)).remainingMs, remainingMs);
    now += 4_000;
    await request('answer', { sessionId, questionId: 1, selectedAnswer: 0 }, 200, candidateToken);

    now += 60_000;
    await request('answer/clear', { sessionId, questionId: 1 }, 409, candidateToken);
    await request('submit', { sessionId }, 409, candidateToken);
    const restored = await request(`session/${sessionId}`, undefined, 200, candidateToken);
    assert.equal(restored.remainingMs, remainingMs - 4_000);
    assert.equal(restored.answers[0].selectedAnswer, 0);
    assert.equal(restored.correct, undefined);
    assert.equal(restored.answers[0].isCorrect, undefined);

    assert.deepEqual(await request('heartbeat', { sessionId }, 200, candidateToken), restored);
    now += 5_000;
    assert.equal((await request('heartbeat', { sessionId }, 200, candidateToken)).remainingMs, remainingMs - 9_000);

    now += 1_000;
    const { result } = await request('submit', { sessionId }, 200, candidateToken);
    assert.equal(result.remainingMs, remainingMs - 10_000);
});

for (const finalRequest of ['heartbeat', 'answer']) {
    test(`${finalRequest} at zero submits the saved answers exactly once`, async (t) => {
        let now = Date.now();
        t.mock.method(Date, 'now', () => now);
        const { sessionId, candidateToken } = await startExam();
        await request('heartbeat', { sessionId }, 200, candidateToken);
        await request('answer', { sessionId, questionId: 1, selectedAnswer: 0 }, 200, candidateToken);

        const sessions = readSessions();
        sessions.find(session => session.sessionId === sessionId).remainingMs = 1_000;
        saveSessions(sessions);

        now += 1_000;
        if (finalRequest === 'answer') {
            await request('answer', { sessionId, questionId: 1, selectedAnswer: 1 }, 409, candidateToken);
        }
        const result = await request('heartbeat', { sessionId }, 200, candidateToken);
        assert.equal(result.status, 'submitted');
        assert.equal(result.remainingMs, 0);
        assert.equal(result.submittedAt, new Date(now).toISOString());
        assert.equal(result.attempted, 1);
        assert.equal(result.correct + result.wrong, 1);
        assert.equal(result.answers[0].selectedAnswer, 0);
        await request('answer/clear', { sessionId, questionId: 1 }, 400, candidateToken);

        now += 60_000;
        const repeat = await request('submit', { sessionId }, 200, candidateToken);
        assert.equal(repeat.result.remainingMs, 0);
        assert.deepEqual(await request(`session/${sessionId}`, undefined, 200, candidateToken), result);
    });
}

test('existing untimed sessions still accept answers and manual submission', async () => {
    const { sessionId, candidateToken } = await startExam();
    const sessions = readSessions();
    const legacy = sessions.find(session => session.sessionId === sessionId);
    delete legacy.remainingMs;
    delete legacy.lastCheckInAt;
    saveSessions(sessions);

    await request('answer', { sessionId, questionId: 1, selectedAnswer: 0 }, 200, candidateToken);
    const { result } = await request('submit', { sessionId }, 200, candidateToken);
    assert.equal(result.remainingMs, undefined);
    assert.equal(result.attempted, 1);
});
