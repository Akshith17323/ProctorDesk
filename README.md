# ProctorDesk

ProctorDesk is an Electron and React exam-proctoring client inspired by
**Newton Athena**. Grading is performed by the API in
`backend/`; production desktop packages never contain that service or its answer
key.

Existing Athena application, configuration, and storage identifiers are retained
for compatibility.

## Credits

The exam backend in `backend/` began as the **Newton School** class-provided
`exam-backend` starter: a small Express API reading `data/questions.json` and
`data/sessions.json`, with `POST /exam/start`, `GET /exam/mcq`,
`GET /exam/mcq/:id`, `POST /exam/answer`, `GET /exam/session/:sessionId`, and
`POST /exam/submit`.

On top of that starter, this project adds:

- Answer key moved out of `questions.json` into `grading/answer-key.json` (or
  `ANSWER_KEY_PATH`); correctness is withheld while an attempt is in progress.
- Shared API token authentication (`API_TOKEN`) on every API route, and a
  restricted Electron IPC bridge so the token never reaches renderer JavaScript.
- Candidate sign-in: `POST /auth/login` with salted `scrypt` password hashes
  (`passwords.js`), signed 60-minute candidate tokens (`AUTH_SECRET`), roster
  seeding (`seed-users.js`), and one session per student (`409` on retake).
- `POST /exam/answer/clear`, UUID-based session IDs, and crash-safe atomic
  session writes.
- Server-held 30-minute exam clock: `POST /exam/heartbeat`, pause on lost
  contact, restoration of saved time and answers, and one-time auto-submit at
  zero.
- The Electron and React desktop client, bounded snapshot store, hardened
  production packaging, tests, release workflow, and download site.

## Local development

To launch from a clean checkout:

```bash
npm install
npm start
```

`npm start` builds the UI before launching Electron. If the Vite dev server is
unavailable, Electron loads the complete build from `dist/`. A failed build stops
startup.

For live UI updates, start Vite first:

```bash
npm run dev
```

Then launch Electron in another terminal:

```bash
npm start
```

When Electron is not packaged and no remote API is configured, it starts the
development backend on `127.0.0.1:3000` with a random per-launch API token.

## Production deployment

Deploy `backend/` on infrastructure controlled by the exam administrator. Keep
the production answer key and candidate accounts on that server, and point
`ANSWER_KEY_PATH` and `USERS_PATH` at them. Generate the users file from a class
roster with `node backend/seed-users.js roster.json /run/secrets/athena-users.json`
(see the [backend guide](backend/README.md#setup)). Put the service behind HTTPS
and configure a token of at least 32 characters:

```bash
API_TOKEN="replace-with-a-long-random-token" \
AUTH_SECRET="replace-with-a-separate-long-random-secret" \
ANSWER_KEY_PATH="/run/secrets/athena-answer-key.json" \
USERS_PATH="/run/secrets/athena-users.json" \
npm --prefix backend start
```

Build the desktop application with `npm run build`. At launch, provision the
remote endpoint and matching API credential in the application environment:

```bash
ATHENA_API_BASE_URL="https://exam-api.example.edu" \
ATHENA_API_TOKEN="replace-with-a-long-random-token" \
./Athena
```

Packaged builds intentionally fail closed when these settings are absent, when
the endpoint is local, or when it does not use HTTPS. The API credential controls
API access; each candidate signs in separately with their student ID and password
to receive a short-lived candidate token before starting an exam.

## Releases

Releases are built manually from GitHub Actions: open **Actions → Release macOS app → Run workflow** and enter a version such as `V1.0.0`. The workflow runs the tests, builds an Apple Silicon DMG named `Athena-V1.0.0-<short-sha>.dmg`, uploads it to the workflow run, and creates a GitHub Release tagged with that version. A successful release triggers the **Deploy website** workflow, which publishes the download site to GitHub Pages; that workflow can also be run manually. The release workflow fails if the tag already exists. Builds are unsigned; on first launch, right-click `Athena.app` and choose Open.

## Candidate sign in and retakes

Candidates sign in with a student ID and password verified by the exam server
against salted `scrypt` hashes in the users file (`USERS_PATH`; the committed
development file has demo accounts documented in the
[backend guide](backend/README.md#setup)). Login returns a signed 60-minute
candidate token, and `POST /exam/start` refuses requests without a valid token.
The server derives the student's ID and name from the token and roster rather
than trusting typed values.

A student who already has a session — in progress or submitted — is refused a
new one with `409`, so scored retakes are not possible. The results screen no
longer offers a "Start new exam" action.

The Electron Builder file list is an allowlist containing only the Electron
entry point, preload and snapshot modules, the compiled UI, and package metadata.
`backend/`, grading files, candidate accounts, and session records are not copied
into desktop artifacts.

## Exam countdown and recovery

New attempts have 30 minutes of connected exam time. The desktop locks answer
editing when it loses contact with the exam server and restores the server's saved
time and answers on reconnect. Brief gaps may count toward the time limit. At zero,
the server submits the exam and the desktop leaves the results visible.

Deploy the updated server and client together for new timed attempts. See the
[backend API guide](backend/README.md#check-in-during-a-timed-attempt) for the checks
that govern pausing and submission.

## Proctoring snapshot storage

Snapshots are bounded JPEGs (at most 1280 × 720, 75% quality and 2 MiB per image).
Each active exam requests camera and desktop captures every five seconds; each
source has its own in-flight guard, and slow operations are skipped rather than
queued without limit. Filesystem work is asynchronous. A stalled operation keeps
its slot occupied even after a 15-second timeout so retries cannot accumulate.
Capture failures and delays appear as a non-blocking warning during the exam.

The selected folder contains an app-owned `athena-snapshots/` directory with
`<sessionId>/camera/` and `<sessionId>/screen/` subdirectories. The fallback is
`athena-snapshots/` in Electron's user-data directory, not the application install.
The rolling retention policy keeps at most 512 MiB and 5,000 images across all
sessions in that store, deleting the oldest images first; images older than seven
days and abandoned partial writes are also removed on capture. Writes stop if
they would leave less than 256 MiB of free space. These limits are defined in
`app/snapshot-policy.js`.

Cleanup requires an Athena ownership marker and only removes Athena-named image
files and empty session directories. Unrelated files, symbolic links, and legacy
`user-camera-snap` / `user-screen-snap` folders are not automatically deleted.
Archive required evidence outside the managed store before its rolling limits
are reached. Run snapshot regression tests with `npm test`.
