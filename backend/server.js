const express = require("express");
const { createHmac, randomUUID, timingSafeEqual } = require("crypto");
const fs = require("fs");
const path = require("path");
const { verifyPassword } = require("./passwords");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "127.0.0.1";
const API_TOKEN = process.env.API_TOKEN;
const EXAM_DURATION_MS = 30 * 60 * 1000;
const CHECK_IN_GRACE_MS = 10_000;
const CANDIDATE_TOKEN_TTL_MS = 60 * 60 * 1000;
// Valid scrypt hash used to keep unknown-user logins on the same code path.
const DUMMY_PASSWORD_HASH = `scrypt$${"0".repeat(32)}$${"0".repeat(128)}`;

if (typeof API_TOKEN !== "string" || API_TOKEN.length < 32) {
  throw new Error("API_TOKEN must be configured with at least 32 characters");
}

const expectedToken = Buffer.from(API_TOKEN);
const candidateTokenSecret = process.env.AUTH_SECRET || API_TOKEN;

function authenticateRequest(req, res, next) {
  const authorization = req.get("authorization") || "";
  const [scheme, token] = authorization.split(" ");
  const suppliedToken = Buffer.from(token || "");
  const isValid = scheme === "Bearer"
    && suppliedToken.length === expectedToken.length
    && timingSafeEqual(suppliedToken, expectedToken);

  if (!isValid) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  next();
}

app.use(authenticateRequest);
app.use(express.json({ limit: "32kb" }));

const questionsPath = path.join(__dirname, "data", "questions.json");
const answerKeyPath = process.env.ANSWER_KEY_PATH || path.join(__dirname, "grading", "answer-key.json");
const sessionsPath = process.env.SESSIONS_PATH || path.join(__dirname, "data", "sessions.json");
const usersPath = process.env.USERS_PATH || path.join(__dirname, "data", "users.json");

let cachedUsers = null;
let cachedQuestions = null;

function readUsers() {
  if (cachedUsers) return cachedUsers;
  if (!fs.existsSync(usersPath)) {
    cachedUsers = [];
    return cachedUsers;
  }
  const raw = fs.readFileSync(usersPath, "utf-8").trim();
  cachedUsers = raw ? JSON.parse(raw) : [];
  return cachedUsers;
}

function signCandidateToken(user, now) {
  const payload = Buffer.from(JSON.stringify({
    sub: user.userId,
    name: user.name,
    exp: now + CANDIDATE_TOKEN_TTL_MS,
  })).toString("base64url");
  const signature = createHmac("sha256", candidateTokenSecret)
    .update(payload)
    .digest("base64url");
  return `${payload}.${signature}`;
}

function verifyCandidateToken(token, now = Date.now()) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;

  const [payloadPart, signaturePart] = parts;
  const expected = createHmac("sha256", candidateTokenSecret).update(payloadPart).digest();
  const supplied = Buffer.from(signaturePart, "base64url");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf-8"));
  } catch {
    return null;
  }

  if (typeof payload?.sub !== "string" || typeof payload?.exp !== "number" || payload.exp <= now) {
    return null;
  }

  return payload;
}

function readQuestions() {
  if (cachedQuestions) return cachedQuestions;
  const questions = JSON.parse(fs.readFileSync(questionsPath, "utf-8"));
  const answerKey = JSON.parse(fs.readFileSync(answerKeyPath, "utf-8"));

  cachedQuestions = questions.map((question) => ({
    ...question,
    correctAnswer: answerKey[String(question.id)],
  }));
  return cachedQuestions;
}

function readSessions() {
  if (!fs.existsSync(sessionsPath)) return [];
  const raw = fs.readFileSync(sessionsPath, "utf-8").trim();
  return raw ? JSON.parse(raw) : [];
}

function saveSessions(sessions) {
  // Write to a temp file and rename so a crash mid-write never leaves a truncated session file.
  const tempPath = `${sessionsPath}.${process.pid}.tmp`;

  try {
    const fd = fs.openSync(tempPath, "w");

    try {
      fs.writeFileSync(fd, JSON.stringify(sessions, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    fs.renameSync(tempPath, sessionsPath);
  } catch (error) {
    fs.rmSync(tempPath, { force: true, recursive: true });
    throw error;
  }
}

function makeSessionId(sessions) {
  const existingIds = new Set(sessions.map((session) => session.sessionId));
  let sessionId;

  do {
    sessionId = `session-${randomUUID()}`;
  } while (existingIds.has(sessionId));

  return sessionId;
}

function questionForStudent(question) {
  return {
    id: question.id,
    question: question.question,
    options: question.options,
  };
}

function sessionForStudent(session) {
  const studentSession = {
    sessionId: session.sessionId,
    userId: session.userId,
    name: session.name,
    startedAt: session.startedAt,
    submittedAt: session.submittedAt,
    status: session.status,
    remainingMs: session.remainingMs,
    attempted: session.attempted,
    answers: session.answers.map((answer) => ({
      questionId: answer.questionId,
      selectedAnswer: answer.selectedAnswer,
      answeredAt: answer.answeredAt,
    })),
  };

  if (session.status === "submitted") {
    studentSession.correct = session.correct;
    studentSession.wrong = session.wrong;
  }

  return studentSession;
}

function refreshSessionStats(session) {
  session.attempted = session.answers.length;
  session.correct = session.answers.filter((answer) => answer.isCorrect).length;
  session.wrong = session.attempted - session.correct;
}

function timeSinceCheckIn(session, now) {
  return session.lastCheckInAt === null ? Infinity : Math.max(0, now - session.lastCheckInAt);
}

function submitSession(session, now) {
  session.status = "submitted";
  session.submittedAt = new Date(now).toISOString();
}

function checkpointTimer(session, now) {
  if (session.remainingMs === undefined || session.status !== "in-progress") return;

  const elapsed = timeSinceCheckIn(session, now);
  // shortcut: short outages count as connected time; revisit if exams need stricter outage accounting.
  if (elapsed <= CHECK_IN_GRACE_MS) {
    session.remainingMs = Math.max(0, session.remainingMs - elapsed);
  }
  session.lastCheckInAt = now;
  if (session.remainingMs === 0) submitSession(session, now);
}

function requireRecentCheckIn(session, now, res) {
  if (session.remainingMs === undefined || timeSinceCheckIn(session, now) <= CHECK_IN_GRACE_MS) return true;
  res.status(409).json({ message: "Exam timer is paused. Reconnect before making changes." });
  return false;
}

function parseQuestionId(value) {
  return Number.isInteger(value) ? value : null;
}

function validateSelectedAnswer(selectedAnswer, question) {
  return Number.isInteger(selectedAnswer)
    && selectedAnswer >= 0
    && selectedAnswer < question.options.length;
}

app.get("/", (req, res) => {
  res.json({ message: "Exam backend is running" });
});

// Verify candidate credentials and issue a short-lived candidate token
app.post("/auth/login", async (req, res) => {
  const { userId, password } = req.body || {};

  if (typeof userId !== "string" || !userId.trim()
    || typeof password !== "string" || !password || password.length > 256) {
    return res.status(400).json({ message: "userId and password are required" });
  }

  const user = readUsers().find((item) => item.userId === userId.trim());
  const passwordMatches = await verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);

  if (!user || !passwordMatches) {
    return res.status(401).json({ message: "Invalid student ID or password" });
  }

  const now = Date.now();
  res.json({
    message: "Signed in",
    token: signCandidateToken(user, now),
    userId: user.userId,
    name: user.name,
    expiresAt: new Date(now + CANDIDATE_TOKEN_TTL_MS).toISOString(),
  });
});

function requireCandidateAuth(req, res, next) {
  const candidateToken = req.get("x-candidate-token") || req.body?.candidateToken;
  const payload = verifyCandidateToken(candidateToken);
  if (!payload) {
    return res.status(401).json({ message: "Candidate sign-in is required" });
  }

  const user = readUsers().find((item) => item.userId === payload.sub);
  if (!user) {
    return res.status(401).json({ message: "Candidate sign-in is required" });
  }

  req.candidate = user;
  next();
}

function findOwnedSession(sessions, sessionId, userId, res) {
  const session = sessions.find((item) => item.sessionId === sessionId);
  if (!session) {
    res.status(404).json({ message: "Session not found" });
    return null;
  }
  if (session.userId !== userId) {
    res.status(403).json({ message: "Forbidden" });
    return null;
  }
  return session;
}

app.use("/exam", requireCandidateAuth);

// Start a new exam session, or resume an existing in-progress attempt
app.post("/exam/start", (req, res) => {
  const user = req.candidate;
  const sessions = readSessions();
  const existing = sessions.find((item) => item.userId === user.userId);

  if (existing) {
    if (existing.status === "in-progress") {
      return res.json({
        message: "Exam session resumed",
        resumed: true,
        sessionId: existing.sessionId,
        startedAt: existing.startedAt,
        remainingMs: existing.remainingMs,
        answers: existing.answers.map((answer) => ({
          questionId: answer.questionId,
          selectedAnswer: answer.selectedAnswer,
          answeredAt: answer.answeredAt,
        })),
      });
    }
    return res.status(409).json({
      message: "An exam session already exists for this student. Contact your proctor for help.",
    });
  }

  const session = {
    sessionId: makeSessionId(sessions),
    userId: user.userId,
    name: user.name,
    startedAt: new Date().toISOString(),
    submittedAt: null,
    status: "in-progress",
    remainingMs: EXAM_DURATION_MS,
    lastCheckInAt: null,
    attempted: 0,
    correct: 0,
    wrong: 0,
    answers: [],
  };

  sessions.push(session);
  saveSessions(sessions);

  res.status(201).json({
    message: "Exam session started",
    sessionId: session.sessionId,
    startedAt: session.startedAt,
    remainingMs: session.remainingMs,
  });
});

// Get one question
app.get("/exam/mcq/:id", (req, res) => {
  const questions = readQuestions();
  const id = Number(req.params.id);

  const question = questions.find((item) => item.id === id);

  if (!question) {
    return res.status(404).json({ message: "Question not found" });
  }

  res.json(questionForStudent(question));
});

// Get all questions without correct answers
app.get("/exam/mcq", (req, res) => {
  const questions = readQuestions();
  res.json(questions.map(questionForStudent));
});

function resolveActiveAnswerTarget(req, res, requireSelectedAnswer = false) {
  const { sessionId, questionId, selectedAnswer } = req.body || {};

  if (typeof sessionId !== "string" || !sessionId || questionId === undefined
    || (requireSelectedAnswer && selectedAnswer === undefined)) {
    res.status(400).json({
      message: requireSelectedAnswer
        ? "sessionId, questionId and selectedAnswer are required"
        : "sessionId and questionId are required",
    });
    return null;
  }

  const parsedQuestionId = parseQuestionId(questionId);
  if (parsedQuestionId === null) {
    res.status(400).json({ message: "questionId must be an integer" });
    return null;
  }

  const question = readQuestions().find((item) => item.id === parsedQuestionId);
  if (!question) {
    res.status(404).json({ message: "Question not found" });
    return null;
  }

  const sessions = readSessions();
  const session = findOwnedSession(sessions, sessionId, req.candidate.userId, res);
  if (!session) return null;

  if (session.status !== "in-progress") {
    res.status(400).json({ message: "Exam is already submitted" });
    return null;
  }

  if (requireSelectedAnswer && !validateSelectedAnswer(selectedAnswer, question)) {
    res.status(400).json({
      message: `selectedAnswer must be an integer between 0 and ${question.options.length - 1}`,
    });
    return null;
  }

  const now = Date.now();
  if (!requireRecentCheckIn(session, now, res)) return null;
  checkpointTimer(session, now);
  if (session.status === "submitted") {
    saveSessions(sessions);
    res.status(409).json({ message: "Time expired. The exam was submitted." });
    return null;
  }

  return { sessions, session, question, parsedQuestionId, selectedAnswer };
}

// Save or update one answer
app.post("/exam/answer", (req, res) => {
  const target = resolveActiveAnswerTarget(req, res, true);
  if (!target) return;

  const { sessions, session, question, parsedQuestionId, selectedAnswer } = target;
  const isCorrect = selectedAnswer === question.correctAnswer;
  const answeredAt = new Date().toISOString();
  const existingAnswer = session.answers.find(
    (answer) => answer.questionId === parsedQuestionId
  );

  if (existingAnswer) {
    existingAnswer.selectedAnswer = selectedAnswer;
    existingAnswer.isCorrect = isCorrect;
    existingAnswer.answeredAt = answeredAt;
  } else {
    session.answers.push({
      questionId: question.id,
      selectedAnswer,
      isCorrect,
      answeredAt,
    });
  }

  refreshSessionStats(session);
  saveSessions(sessions);

  res.json({
    message: existingAnswer ? "Answer updated" : "Answer saved",
    attempted: session.attempted,
  });
});

// Clear one answer
app.post("/exam/answer/clear", (req, res) => {
  const target = resolveActiveAnswerTarget(req, res, false);
  if (!target) return;

  const { sessions, session, parsedQuestionId } = target;
  const answerIndex = session.answers.findIndex(
    (answer) => answer.questionId === parsedQuestionId
  );

  if (answerIndex !== -1) {
    session.answers.splice(answerIndex, 1);
  }

  refreshSessionStats(session);
  saveSessions(sessions);

  res.json({
    message: answerIndex === -1 ? "Answer was already clear" : "Answer cleared",
    attempted: session.attempted,
  });
});

// Get current session progress
app.get("/exam/session/:sessionId", (req, res) => {
  const sessions = readSessions();
  const session = findOwnedSession(sessions, req.params.sessionId, req.candidate.userId, res);
  if (!session) return;

  res.json(sessionForStudent(session));
});

// Checkpoint a connected exam, or resume the last checkpoint after a gap.
app.post("/exam/heartbeat", (req, res) => {
  const { sessionId } = req.body || {};
  if (typeof sessionId !== "string" || !sessionId) {
    return res.status(400).json({ message: "sessionId is required" });
  }

  const sessions = readSessions();
  const session = findOwnedSession(sessions, sessionId, req.candidate.userId, res);
  if (!session) return;

  if (session.status === "in-progress" && session.remainingMs !== undefined) {
    checkpointTimer(session, Date.now());
    saveSessions(sessions);
  }

  res.json(sessionForStudent(session));
});

// Submit the whole exam
app.post("/exam/submit", (req, res) => {
  const { sessionId } = req.body || {};

  if (typeof sessionId !== "string" || !sessionId) {
    return res.status(400).json({ message: "sessionId is required" });
  }

  const sessions = readSessions();
  const session = findOwnedSession(sessions, sessionId, req.candidate.userId, res);
  if (!session) return;

  // Retries return the saved result without changing the original submission time.
  if (session.status !== "submitted") {
    const now = Date.now();
    if (!requireRecentCheckIn(session, now, res)) return;
    checkpointTimer(session, now);
    if (session.status !== "submitted") submitSession(session, now);
    saveSessions(sessions);
  }

  res.json({
    message: "Exam submitted successfully",
    result: {
      attempted: session.attempted,
      correct: session.correct,
      wrong: session.wrong,
      remainingMs: session.remainingMs,
    },
  });
});

module.exports = { app, readSessions, saveSessions };

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`Exam backend running at http://${HOST}:${PORT}`);
  });
}
