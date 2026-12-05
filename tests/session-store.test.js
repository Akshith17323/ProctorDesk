import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-sessions-'));
const sessionsPath = path.join(sessionsDir, 'sessions.json');

process.env.API_TOKEN = 'a'.repeat(32);
process.env.SESSIONS_PATH = sessionsPath;

const { readSessions, saveSessions } = require('../backend/server.js');

after(() => fs.rmSync(sessionsDir, { recursive: true, force: true }));

test('saveSessions writes complete JSON and leaves no temp file', () => {
    const sessions = [{ sessionId: 'session-1', answers: [] }];

    saveSessions(sessions);

    assert.deepEqual(JSON.parse(fs.readFileSync(sessionsPath, 'utf-8')), sessions);
    assert.deepEqual(readSessions(), sessions);
    assert.deepEqual(fs.readdirSync(sessionsDir), ['sessions.json']);
});

test('a failed write leaves the previous session file intact', () => {
    const original = [{ sessionId: 'session-1' }];
    saveSessions(original);

    const realRename = fs.renameSync;
    fs.renameSync = () => {
        throw new Error('simulated crash');
    };

    try {
        assert.throws(() => saveSessions([{ sessionId: 'session-2' }]), /simulated crash/);
    } finally {
        fs.renameSync = realRename;
    }

    assert.deepEqual(readSessions(), original);
    assert.deepEqual(fs.readdirSync(sessionsDir), ['sessions.json']);
});
