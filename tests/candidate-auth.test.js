import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-auth-'));
const token = 'b'.repeat(32);
process.env.API_TOKEN = token;
process.env.SESSIONS_PATH = path.join(tempDir, 'sessions.json');
process.env.USERS_PATH = path.join(tempDir, 'users.json');
const { hashPassword } = require('../backend/passwords.js');
const users = [
    { userId: 'student-1', name: 'Alice One', passwordHash: hashPassword('alice-password') },
    { userId: 'student-2', name: 'Bob Two', passwordHash: hashPassword('bob-password') },
];
fs.writeFileSync(process.env.USERS_PATH, JSON.stringify(users));
const { app, readSessions } = require('../backend/server.js');

let server;

before(async () => {
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
});

beforeEach(() => {
    fs.rmSync(process.env.SESSIONS_PATH, { force: true });
});

after(async () => {
    try {
        if (server?.listening) {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

async function api(pathname, body, status = 200, candidateToken) {
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (candidateToken) headers['X-Candidate-Token'] = candidateToken;
    const res = await fetch(`http://127.0.0.1:${server.address().port}${pathname}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
}

const login = (userId, password, status = 200) => api('/auth/login', { userId, password }, status);

test('login verifies passwords and never returns credential material', async () => {
    const wrongPassword = await login('student-1', 'wrong-password', 401);
    const unknownStudent = await login('nobody', 'alice-password', 401);
    assert.equal(wrongPassword.message, unknownStudent.message);
    await api('/auth/login', { userId: 'student-1' }, 400);

    const signedIn = await login('student-1', 'alice-password');
    assert.equal(signedIn.userId, 'student-1');
    assert.equal(signedIn.name, 'Alice One');
    assert.equal(typeof signedIn.token, 'string');
    assert.ok(signedIn.expiresAt);
    const serialized = JSON.stringify(signedIn);
    assert.ok(!serialized.includes('passwordHash'));
    assert.ok(!serialized.includes('scrypt$'));
});

test('exam start requires a valid candidate token and uses the roster identity', async () => {
    await api('/exam/start', {}, 401);
    await api('/exam/start', { candidateToken: 'not-a-token' }, 401);

    const { token: aliceToken } = await login('student-1', 'alice-password');
    const [, signature] = aliceToken.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({
        sub: 'student-2',
        name: 'Bob Two',
        exp: Date.now() + 60_000,
    })).toString('base64url');
    await api('/exam/start', { candidateToken: `${forgedPayload}.${signature}` }, 401);

    const started = await api('/exam/start', {
        candidateToken: aliceToken,
        userId: 'student-2',
        name: 'Mallory',
    }, 201);
    const session = readSessions().find(item => item.sessionId === started.sessionId);
    assert.equal(session.userId, 'student-1');
    assert.equal(session.name, 'Alice One');
});

test('a student gets at most one session, can resume while in-progress, and cannot restart after submission', async () => {
    const { token: aliceToken } = await login('student-1', 'alice-password');
    const started = await api('/exam/start', { candidateToken: aliceToken }, 201);

    const resumed = await api('/exam/start', { candidateToken: aliceToken }, 200);
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.sessionId, started.sessionId);
    assert.equal(readSessions().filter(item => item.userId === 'student-1').length, 1);

    await api('/exam/heartbeat', { sessionId: started.sessionId }, 200, aliceToken);
    await api('/exam/submit', { sessionId: started.sessionId }, 200, aliceToken);
    const duplicate = await api('/exam/start', { candidateToken: aliceToken }, 409);
    assert.match(duplicate.message, /already exists/i);
    assert.equal(readSessions().filter(item => item.userId === 'student-1').length, 1);

    const { token: bobToken } = await login('student-2', 'bob-password');
    await api('/exam/start', { candidateToken: bobToken }, 201);
});

test('exam routes require a valid candidate token and enforce session ownership', async () => {
    const { token: aliceToken } = await login('student-1', 'alice-password');
    const { token: bobToken } = await login('student-2', 'bob-password');
    const started = await api('/exam/start', { candidateToken: aliceToken }, 201);

    await api('/exam/mcq', undefined, 401);
    await api(`/exam/session/${started.sessionId}`, undefined, 401);
    await api('/exam/heartbeat', { sessionId: started.sessionId }, 401);
    await api('/exam/answer', { sessionId: started.sessionId, questionId: 1, selectedAnswer: 0 }, 401);

    await api(`/exam/session/${started.sessionId}`, undefined, 403, bobToken);
    await api('/exam/heartbeat', { sessionId: started.sessionId }, 403, bobToken);
    await api('/exam/answer', { sessionId: started.sessionId, questionId: 1, selectedAnswer: 0 }, 403, bobToken);
    await api('/exam/answer/clear', { sessionId: started.sessionId, questionId: 1 }, 403, bobToken);
    await api('/exam/submit', { sessionId: started.sessionId }, 403, bobToken);

    await api('/exam/mcq', undefined, 200, bobToken);
});

test('expired candidate tokens are rejected', async (t) => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const { token: aliceToken } = await login('student-1', 'alice-password');

    now += 60 * 60 * 1000 + 1;
    await api('/exam/start', { candidateToken: aliceToken }, 401);
});
