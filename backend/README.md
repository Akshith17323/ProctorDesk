# Exam Backend

A very small Express backend for the Electron exam application.

It uses JSON files instead of a database so students can understand the complete flow before introducing MongoDB, PostgreSQL, or another database.

## Folder Structure

```text
exam-backend/
├── data/
│   ├── questions.json
│   ├── users.json
│   └── sessions.json
├── grading/
│   └── answer-key.json
├── passwords.js
├── package.json
├── seed-users.js
├── server.js
└── README.md
```

## Setup

```bash
npm install
API_TOKEN="replace-with-at-least-32-random-characters" npm start
```

In local development, the Electron application generates a cryptographically random API token for every launch and supplies it to the backend automatically. A remotely deployed backend and its desktop clients must be provisioned with matching `API_TOKEN` and `ATHENA_API_TOKEN` values.

Candidate accounts are loaded from `USERS_PATH`, which defaults to the committed development file `data/users.json`. It contains two demo accounts for local testing, both with password `athena-demo`:

```text
NST-2024-AI   Akshith Kumar
NST-2024-02   Demo Candidate
```

For production, create your own hashed users file from a roster and point `USERS_PATH` at it. The roster is JSON with `userId`, `name` and a plaintext `password` of at least 8 characters. The script stores only salted `scrypt` hashes:

```bash
node seed-users.js roster.json /run/secrets/athena-users.json
# or: npm run seed-users -- roster.json /run/secrets/athena-users.json
```

`ANSWER_KEY_PATH` can point to a grading key stored outside the checkout, such as a mounted production secret. If it is omitted, the development key at `grading/answer-key.json` is used.

Candidate tokens are signed with `AUTH_SECRET` when configured, otherwise with `API_TOKEN`. Set `AUTH_SECRET` to a separate secret of at least 32 characters in production.

Every API request requires the token:

```http
Authorization: Bearer replace-with-at-least-32-random-characters
```

Requests with a missing or incorrect token return `401 Unauthorized`. The packaged renderer sends requests through a restricted Electron IPC bridge, so the token is not exposed to renderer JavaScript.

Server runs at:

```text
http://localhost:3000
```

## API Flow

```text
Candidate signs in
        ↓
POST /auth/login
        ↓
Candidate token is issued (valid for 60 minutes)
        ↓
POST /exam/start
        ↓
Session is created (one per student)
        ↓
GET /exam/mcq/1
        ↓
Question is returned
        ↓
POST /exam/answer
        ↓
Attempt/correct/wrong are updated
        ↓
POST /exam/answer/clear (optional)
        ↓
An existing selection is removed
        ↓
POST /exam/submit
        ↓
Session is marked submitted
```

## Candidate Sign In

```http
POST /auth/login
Content-Type: application/json
```

```json
{
  "userId": "student-101",
  "password": "your-password"
}
```

Example response:

```json
{
  "message": "Signed in",
  "token": "eyJzdWIiOiJzdHVkZW50LTEwMSIsIm5hbWUiOiJBZGl0eWEiLCJleHAiOjE3OTcwMDAwMDAwMDB9.signature",
  "userId": "student-101",
  "name": "Aditya",
  "expiresAt": "2026-12-20T09:00:00.000Z"
}
```

Passwords are checked against salted `scrypt` hashes in the users file. Unknown student IDs and wrong passwords return the same `401` message. The signed token proves the candidate's identity to `/exam/start`; it contains the roster's `userId` and `name`, which the server trusts instead of any identity fields sent by the client.

## 1. Start Exam

### Request

```http
POST /exam/start
Content-Type: application/json
```

```json
{
  "candidateToken": "eyJzdWIiOiJzdHVkZW50LTEwMSIsIm5hbWUiOiJBZGl0eWEiLCJleHAiOjE3OTcwMDAwMDAwMDB9.signature"
}
```

A missing, tampered or expired token returns `401`. If that student already has a session (in progress or submitted), the server returns `409` and does not create another attempt. Each student can have only one session, so scored retakes are refused.

### Response

```json
{
  "message": "Exam session started",
  "sessionId": "session-550e8400-e29b-41d4-a716-446655440000",
  "startedAt": "2026-12-11T08:00:00.000Z",
  "remainingMs": 1800000
}
```

Save this `sessionId` in the frontend. It is UUID-based and identifies this particular exam attempt.

## 2. Get One Question

```http
GET /exam/mcq/1
```

Example response:

```json
{
  "id": 1,
  "question": "Which Electron process is responsible for creating BrowserWindow?",
  "options": [
    "Renderer Process",
    "Main Process",
    "React Process",
    "Preload Process"
  ]
}
```

The correct answer is deliberately not sent to the frontend.

## 3. Get All Questions

```http
GET /exam/mcq
```

## 4. Submit One Answer

```http
POST /exam/answer
Content-Type: application/json
```

```json
{
  "sessionId": "session-550e8400-e29b-41d4-a716-446655440000",
  "questionId": 1,
  "selectedAnswer": 1
}
```

`selectedAnswer` is the option index:

```text
0 = first option
1 = second option
2 = third option
3 = fourth option
```

Example response:

```json
{
  "message": "Answer saved",
  "attempted": 1
}
```

Submitting another option for the same `sessionId` and `questionId` updates the existing answer. It does not create a second attempt. The `attempted`, `correct`, and `wrong` totals are recalculated after every change.

Correctness and live score totals are deliberately withheld while the exam is in progress. This prevents answer changes from being used to probe for the correct option.

## 5. Clear One Answer

```http
POST /exam/answer/clear
Content-Type: application/json
```

```json
{
  "sessionId": "session-550e8400-e29b-41d4-a716-446655440000",
  "questionId": 1
}
```

Example response:

```json
{
  "message": "Answer cleared",
  "attempted": 0
}
```

The route is idempotent. Clearing an unanswered question returns success without changing the totals.

## 6. Check Session

```http
GET /exam/session/session-550e8400-e29b-41d4-a716-446655440000
```

This returns the current exam progress and selected answers. While a session is in progress, it omits per-answer correctness and the `correct`/`wrong` totals. Final totals become available after submission.

### Check in during a timed attempt

The desktop starts the clock once questions are ready and sends `POST /exam/heartbeat`
with `{ "sessionId": "..." }` about every five seconds and at zero. The response
is the same session view as the restore route, including the last saved `remainingMs`.
Reads of the restore route don't change the timer.

New attempts get 30 minutes. The server uses its own clock to count time between
contacts. If more than ten seconds pass without a checkpoint, the next check-in
resumes from the last saved time rather than charging the gap. Shorter gaps can
still count. Timer checkpoints and answer changes use the same atomic session save.

A timed attempt needs a recent check-in before answers can be changed or the exam
submitted manually (`409` otherwise). When connected time reaches zero, the server
saves the submission and rejects any further edits. Existing untimed attempts
don't need check-ins. Use a timer-aware desktop client with this backend for new
attempts.

## 7. Submit Exam

```http
POST /exam/submit
Content-Type: application/json
```

```json
{
  "sessionId": "session-550e8400-e29b-41d4-a716-446655440000"
}
```

Example response:

```json
{
  "message": "Exam submitted successfully",
  "result": {
    "attempted": 3,
    "correct": 2,
    "wrong": 1
  }
}
```

Submission is idempotent. The first successful request marks the session as submitted and records `submittedAt`. Repeating the request returns `200` with the same saved result without rewriting the session or its original submission time, including after a backend restart.

The original submission time is available through `GET /exam/session/:sessionId`. Submitted sessions no longer accept answer updates or clears. A timed result includes `remainingMs`; zero means time expired.

## Important Teaching Point

The frontend never receives `correctAnswer` when fetching a question.

The public `questions.json` file contains no correct answers. The backend loads the separate grading key through `ANSWER_KEY_PATH` and checks submitted answers itself.

Packaged desktop builds contain neither this backend nor its grading key. Production grading must run on a separately controlled remote host; encryption or obfuscation inside `app.asar` would not provide a security boundary.

That gives students the basic client/server idea:

```text
Frontend             Backend
   │                    │
   │ GET question       │
   ├───────────────────→│
   │                    │ read questions.json
   │ question           │
   │←───────────────────┤
   │                    │
   │ POST answer        │
   ├───────────────────→│
   │                    │ checks correct answer
   │ result             │ updates sessions.json
   │←───────────────────┤
```

## Why JSON Files For Now?

The JSON files are acting as our database.

```text
questions.json            = public question database
grading/answer-key.json   = server-side development grading data
sessions.json             = exam session database
```

Later these can be replaced with a real database without changing the basic API idea.
