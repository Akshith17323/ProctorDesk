import { useState, useEffect, useRef, useCallback } from 'react';
import { apiFetch } from '../../api';
import './Quiz.css';

const QUESTION_LOAD_TIMEOUT_MS = 15000;
const CHECK_IN_INTERVAL_MS = 5000;
const CHECK_IN_TIMEOUT_MS = 4000;

function formatTime(totalSeconds) {
  if (totalSeconds === null || totalSeconds === undefined || totalSeconds === '') return '00:00';
  const sec = typeof totalSeconds === 'number' ? totalSeconds : parseInt(totalSeconds, 10);
  if (isNaN(sec)) return '00:00';
  const mins = Math.floor(sec / 60);
  const remainingSecs = sec % 60;
  return `${String(mins).padStart(2, '0')}:${String(remainingSecs).padStart(2, '0')}`;
}

// Untimed exams get their elapsed count from the Electron main process. Keeping
// that per-second tick in this component stops the question UI re-rendering.
function ExamTimerBadge({ isTimed, remainingSeconds }) {
  const [elapsed, setElapsed] = useState('');
  useEffect(() => {
    if (isTimed) return undefined;
    return window.athena?.registerListenerForTimerTickFromMain?.(setElapsed);
  }, [isTimed]);

  return (
    <div className="quiz-timer-badge" title={isTimed ? 'Exam time remaining' : 'Proctoring active'}>
      <span className="live-dot" aria-hidden="true" />
      <span>{formatTime(isTimed ? remainingSeconds : elapsed)}</span>
    </div>
  );
}

export default function Quiz({ sessionId, initialRemainingMs, violationCount = 0, restoredAnswers, onNotify, onFinish }) {
  const isTimed = Number.isFinite(initialRemainingMs);
  const [questions, setQuestions] = useState([]);
  const [questionLoadState, setQuestionLoadState] = useState({ status: 'loading', message: '' });
  const [questionLoadAttempt, setQuestionLoadAttempt] = useState(0);
  const [answers, setAnswers] = useState(restoredAnswers || {});
  const [reviewed, setReviewed] = useState({});
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingQuestionIds, setPendingQuestionIds] = useState(() => new Set());
  const [showPalette, setShowPalette] = useState(false);
  const [showConfirmSubmit, setShowConfirmSubmit] = useState(false);
  const [clockConnected, setClockConnected] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState(() => isTimed ? Math.ceil(initialRemainingMs / 1000) : null);
  const pendingQuestionIdsRef = useRef(new Set());
  const isSubmittingRef = useRef(false);
  const clockRef = useRef(null);
  const answerRevisionRef = useRef(0);

  const pauseClock = useCallback(() => {
    const checkpoint = clockRef.current;
    clockRef.current = null;
    answerRevisionRef.current += 1;
    if (checkpoint) setRemainingSeconds(Math.ceil(checkpoint.remainingMs / 1000));
    setClockConnected(false);
    setShowConfirmSubmit(false);
  }, []);

  const notify = (message, tone = 'error') => {
    if (onNotify) {
      onNotify(message, tone);
    }
  };

  useEffect(() => {
    const abortController = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      abortController.abort();
      setQuestionLoadState({
        status: 'error',
        message: 'Loading questions timed out. Check your connection and try again, or contact your proctor.'
      });
    }, QUESTION_LOAD_TIMEOUT_MS);

    async function loadQuestions() {
      try {
        const res = await apiFetch('/exam/mcq', {
          signal: abortController.signal,
          timeoutMs: QUESTION_LOAD_TIMEOUT_MS
        });
        if (!res.ok) throw new Error(`Question request failed with status ${res.status}`);

        const data = await res.json();
        if (!Array.isArray(data) || data.some(question => (
          !question
          || !Number.isInteger(question.id)
          || typeof question.question !== 'string'
          || !Array.isArray(question.options)
          || question.options.length === 0
          || question.options.some(option => typeof option !== 'string')
        ))) {
          throw new Error('Invalid question response');
        }

        if (abortController.signal.aborted) return;
        if (data.length === 0) {
          setQuestionLoadState({
            status: 'error',
            message: 'No questions are available for this assessment. Try again or contact your proctor.'
          });
          return;
        }

        setQuestions(data);
        setQuestionLoadState({ status: 'ready', message: '' });
      } catch (err) {
        if (abortController.signal.aborted || timedOut) return;
        console.error('Failed to fetch questions:', err);
        setQuestionLoadState({
          status: 'error',
          message: 'Check your connection and try again. If the problem continues, contact your proctor.'
        });
      } finally {
        clearTimeout(timeoutId);
      }
    }

    loadQuestions();
    return () => {
      abortController.abort();
      clearTimeout(timeoutId);
    };
  }, [questionLoadAttempt]);

  useEffect(() => {
    if (!isTimed || questionLoadState.status !== 'ready') return;

    const controller = new AbortController();
    let nextCheckIn;

    async function checkIn() {
      const answerRevision = answerRevisionRef.current;
      let delay = CHECK_IN_INTERVAL_MS;
      try {
        const res = await apiFetch('/exam/heartbeat', {
          method: 'POST',
          body: JSON.stringify({ sessionId }),
          signal: controller.signal,
          timeoutMs: CHECK_IN_TIMEOUT_MS,
        });
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok) throw new Error(`Check-in failed with status ${res.status}`);
        if (data?.status === 'submitted') {
          onFinish(data);
          return;
        }
        if (data?.status !== 'in-progress' || !Number.isFinite(data.remainingMs) || data.remainingMs <= 0 || !Array.isArray(data.answers)) {
          throw new Error('Invalid timer checkpoint');
        }

        // An older check-in can predate the outcome of an in-flight answer save.
        const canRestore = pendingQuestionIdsRef.current.size === 0 && answerRevision === answerRevisionRef.current;
        if (clockRef.current || canRestore) {
          if (!clockRef.current) {
            setAnswers(Object.fromEntries(data.answers.map(answer => [answer.questionId, answer.selectedAnswer])));
          }
          clockRef.current = { remainingMs: data.remainingMs, endsAt: performance.now() + data.remainingMs };
          setRemainingSeconds(Math.ceil(data.remainingMs / 1000));
          setClockConnected(true);
        }
        delay = Math.min(delay, data.remainingMs);
      } catch {
        if (controller.signal.aborted) return;
        pauseClock();
      }
      nextCheckIn = setTimeout(checkIn, delay);
    }

    const displayTick = setInterval(() => {
      if (clockRef.current) {
        setRemainingSeconds(Math.max(0, Math.ceil((clockRef.current.endsAt - performance.now()) / 1000)));
      }
    }, 250);
    checkIn();
    return () => {
      controller.abort();
      clearInterval(displayTick);
      clearTimeout(nextCheckIn);
    };
  }, [isTimed, questionLoadState.status, sessionId, onFinish, pauseClock]);

  const clockLocked = isTimed && (!clockConnected || remainingSeconds === 0);

  function retryQuestions() {
    setQuestionLoadState({ status: 'loading', message: '' });
    setQuestionLoadAttempt(attempt => attempt + 1);
  }

  function markQuestionPending(questionId, isPending) {
    answerRevisionRef.current += 1;
    if (isPending) {
      pendingQuestionIdsRef.current.add(questionId);
    } else {
      pendingQuestionIdsRef.current.delete(questionId);
    }
    setPendingQuestionIds(new Set(pendingQuestionIdsRef.current));
  }

  function restoreAnswer(questionId, previousAnswer) {
    setAnswers(prev => {
      const nextAnswers = { ...prev };
      if (previousAnswer === undefined) {
        delete nextAnswers[questionId];
      } else {
        nextAnswers[questionId] = previousAnswer;
      }
      return nextAnswers;
    });
  }

  async function responseData(response) {
    try {
      return await response.json();
    } catch {
      return { message: `Request failed with status ${response.status}` };
    }
  }

  async function handleAnswerSelect(questionId, selectedAnswerIndex) {
    if (clockLocked || isSubmittingRef.current || pendingQuestionIdsRef.current.has(questionId)) return;

    const previousAnswer = answers[questionId];
    markQuestionPending(questionId, true);
    setAnswers(prev => ({ ...prev, [questionId]: selectedAnswerIndex }));

    try {
      const res = await apiFetch('/exam/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        timeoutMs: isTimed ? CHECK_IN_TIMEOUT_MS : undefined,
        body: JSON.stringify({
          sessionId,
          questionId,
          selectedAnswer: selectedAnswerIndex
        })
      });
      const data = await responseData(res);
      if (!res.ok) {
        if (isTimed) pauseClock();
        notify(data.message || 'Could not save the answer');
        restoreAnswer(questionId, previousAnswer);
      }
    } catch (err) {
      if (isTimed) pauseClock();
      console.error('Network error submitting answer:', err);
      notify('Could not save the answer. Check the backend connection and try again.');
      restoreAnswer(questionId, previousAnswer);
    } finally {
      markQuestionPending(questionId, false);
    }
  }

  async function handleClearSelection(questionId) {
    if (clockLocked || isSubmittingRef.current || pendingQuestionIdsRef.current.has(questionId)) return;

    const previousAnswer = answers[questionId];
    if (previousAnswer === undefined) return;

    markQuestionPending(questionId, true);
    restoreAnswer(questionId, undefined);

    try {
      const res = await apiFetch('/exam/answer/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        timeoutMs: isTimed ? CHECK_IN_TIMEOUT_MS : undefined,
        body: JSON.stringify({ sessionId, questionId })
      });
      const data = await responseData(res);
      if (!res.ok) {
        if (isTimed) pauseClock();
        notify(data.message || 'Could not clear the answer');
        restoreAnswer(questionId, previousAnswer);
      }
    } catch (err) {
      if (isTimed) pauseClock();
      console.error('Network error clearing answer:', err);
      notify('Could not clear the answer. Check the backend connection and try again.');
      restoreAnswer(questionId, previousAnswer);
    } finally {
      markQuestionPending(questionId, false);
    }
  }

  function toggleMarkForReview(questionId) {
    setReviewed(prev => ({
      ...prev,
      [questionId]: !prev[questionId]
    }));
  }

  async function submitExamOnBackend() {
    if (clockLocked || isSubmittingRef.current) return;
    if (pendingQuestionIdsRef.current.size > 0) {
      notify('Wait for the current answer to finish saving.', 'warning');
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      const res = await apiFetch('/exam/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        timeoutMs: isTimed ? CHECK_IN_TIMEOUT_MS : undefined,
        body: JSON.stringify({ sessionId })
      });
      const data = await responseData(res);
      if (res.ok) {
        onFinish(data.result);
      } else {
        if (isTimed) pauseClock();
        notify(`Failed to submit exam: ${data.message}`);
        isSubmittingRef.current = false;
        setIsSubmitting(false);
      }
    } catch (err) {
      if (isTimed) pauseClock();
      console.error('Failed to submit exam:', err);
      notify('Could not submit the exam. Check the backend connection and try again.');
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  }

  if (questionLoadState.status !== 'ready') {
    const isLoading = questionLoadState.status === 'loading';

    return (
      <main className="quiz-load-state" aria-busy={isLoading}>
        <div className="quiz-load-card">
          {isLoading ? (
            <p className="quiz-load-message" role="status">Loading assessment questions</p>
          ) : (
            <>
              <div role="alert">
                <h2 className="quiz-load-title">Unable to load questions</h2>
                <p className="quiz-load-message">{questionLoadState.message}</p>
              </div>
              <button type="button" className="btn btn-primary quiz-retry-btn" onClick={retryQuestions}>
                Retry
              </button>
            </>
          )}
        </div>
      </main>
    );
  }

  const currentQuestion = questions[currentIndex];
  const selectedOptIndex = answers[currentQuestion.id];
  const isMarkedForReview = !!reviewed[currentQuestion.id];
  const currentQuestionPending = pendingQuestionIds.has(currentQuestion.id);
  const hasPendingAnswers = pendingQuestionIds.size > 0;

  const totalAnswered = Object.keys(answers).length;
  const totalReviewed = Object.values(reviewed).filter(Boolean).length;
  const totalQuestions = questions.length;

  return (
    <div className="quiz-page">
      <header className="quiz-header">
        <div className="quiz-title">
          Gated Architectures, LSTM, GRU
        </div>

        <div className="quiz-header-right">
          {violationCount > 0 && (
            <div className="quiz-warning-badge">
              Warnings: {violationCount}
            </div>
          )}

          <ExamTimerBadge isTimed={isTimed} remainingSeconds={remainingSeconds} />

          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setShowConfirmSubmit(true)}
            disabled={clockLocked || isSubmitting || hasPendingAnswers}
          >
            {hasPendingAnswers ? 'Saving' : 'Finish exam'}
          </button>
        </div>
      </header>

      <main className="quiz-body">
        {clockLocked && (
          <p className="quiz-load-message quiz-clock-status" role="status">
            {clockConnected ? 'Time is up. Confirming submission…' : 'Waiting for the exam server. Answers are locked until it reconnects.'}
          </p>
        )}
        <div className="question-subbar">
          <div className="question-counter">
            Question {currentIndex + 1} of {totalQuestions}
          </div>

          <div className="question-actions">
            <button
              type="button"
              className={`btn-review ${isMarkedForReview ? 'active' : ''}`}
              onClick={() => toggleMarkForReview(currentQuestion.id)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill={isMarkedForReview ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
                <line x1="4" y1="22" x2="4" y2="15" />
              </svg>
              <span>{isMarkedForReview ? 'Flagged' : 'Flag for review'}</span>
            </button>

            <button
              type="button"
              className="btn-clear"
              disabled={clockLocked || selectedOptIndex === undefined || currentQuestionPending || isSubmitting}
              onClick={() => handleClearSelection(currentQuestion.id)}
            >
              {currentQuestionPending ? 'Saving' : 'Clear choice'}
            </button>

            <button
              type="button"
              className="btn-feedback"
              title="Report issue"
              aria-label="Report issue"
              onClick={() => notify('Feedback logged for this question.', 'warning')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </button>
          </div>
        </div>

        <section className="question-panel">
          <h2 className="question-title">{currentQuestion.question}</h2>

          <div className="options-stack" role="radiogroup" aria-label="Answer choices">
            {currentQuestion.options.map((optionText, optIdx) => {
              const isSelected = selectedOptIndex === optIdx;
              const letter = String.fromCharCode(65 + optIdx);

              return (
                <button
                  key={optIdx}
                  type="button"
                  className={`option-card ${isSelected ? 'selected' : ''}`}
                  disabled={clockLocked || currentQuestionPending || isSubmitting}
                  onClick={() => handleAnswerSelect(currentQuestion.id, optIdx)}
                  role="radio"
                  aria-checked={isSelected}
                >
                  <span className="option-letter">{letter}</span>
                  <span className="option-text">{optionText}</span>
                </button>
              );
            })}
          </div>
        </section>
      </main>

      {showPalette && (
        <div className="palette-popover">
          <div className="palette-header">
            <span className="palette-title">Question navigator</span>
            <button type="button" className="modal-close-btn" aria-label="Close navigator" onClick={() => setShowPalette(false)}>×</button>
          </div>
          <div className="palette-legend">
            <span className="palette-legend-item">
              <span className="palette-legend-dot answered" /> Answered
            </span>
            <span className="palette-legend-item">
              <span className="palette-legend-dot reviewed" /> Flagged
            </span>
            <span className="palette-legend-item">
              <span className="palette-legend-dot unvisited" /> Unvisited
            </span>
          </div>
          <div className="palette-grid">
            {questions.map((q, idx) => {
              const isAnswered = answers[q.id] !== undefined;
              const isRev = !!reviewed[q.id];
              const isCurr = idx === currentIndex;

              let itemClass = 'palette-item';
              if (isAnswered) itemClass += ' answered';
              if (isRev) itemClass += ' reviewed';
              if (isCurr) itemClass += ' current';

              return (
                <button
                  key={q.id}
                  type="button"
                  className={itemClass}
                  onClick={() => {
                    setCurrentIndex(idx);
                    setShowPalette(false);
                  }}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <footer className="quiz-bottom-bar">
        <button
          type="button"
          className="btn btn-outline btn-sm"
          disabled={currentIndex === 0}
          onClick={() => setCurrentIndex(c => Math.max(0, c - 1))}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="15 18 9 12 15 6" />
          </svg>
          <span>Previous</span>
        </button>

        <button
          type="button"
          className="btn-grid-palette"
          title="Toggle question navigator"
          aria-label="Toggle question navigator"
          onClick={() => setShowPalette(p => !p)}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="7" height="7" />
            <rect x="14" y="3" width="7" height="7" />
            <rect x="14" y="14" width="7" height="7" />
            <rect x="3" y="14" width="7" height="7" />
          </svg>
        </button>

        {currentIndex < totalQuestions - 1 ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => setCurrentIndex(c => Math.min(totalQuestions - 1, c + 1))}
          >
            <span>Next</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-accent btn-sm"
            onClick={() => setShowConfirmSubmit(true)}
            disabled={clockLocked || isSubmitting || hasPendingAnswers}
          >
            <span>{hasPendingAnswers ? 'Saving' : 'Finish exam'}</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          </button>
        )}
      </footer>

      {showConfirmSubmit && !clockLocked && (
        <div className="modal-overlay">
          <div className="modal-box modal-box-sm">
            <h3 className="confirm-modal-title">Submit examination</h3>
            <p className="confirm-modal-desc">
              Once submitted, your answers cannot be modified.
            </p>

            <div className="confirm-stat-grid">
              <div className="confirm-stat-card">
                <div className="confirm-stat-val">{totalAnswered}</div>
                <div className="confirm-stat-label">Answered</div>
              </div>
              <div className="confirm-stat-card">
                <div className="confirm-stat-val">{totalReviewed}</div>
                <div className="confirm-stat-label">Flagged</div>
              </div>
              <div className="confirm-stat-card">
                <div className="confirm-stat-val">{totalQuestions - totalAnswered}</div>
                <div className="confirm-stat-label">Remaining</div>
              </div>
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setShowConfirmSubmit(false)}
                disabled={isSubmitting}
              >
                Continue test
              </button>
              <button
                type="button"
                className="btn btn-accent btn-sm"
                onClick={submitExamOnBackend}
                disabled={isSubmitting || hasPendingAnswers}
              >
                {isSubmitting ? 'Submitting' : hasPendingAnswers ? 'Saving' : 'Submit exam'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
