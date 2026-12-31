import { useCallback, useEffect, useRef, useState } from 'react';
import Quiz from './components/Quiz/Quiz';
import PermissionsModal from './components/PermissionsModal';
import ResultsView from './components/ResultsView';
import { useProctoring } from './hooks/useProctoring';
import { apiFetch } from './api';
import './App.css';

function App() {
  const [studentName, setStudentName] = useState(() => localStorage.getItem('athena_studentName') || '');
  const [studentId, setStudentId] = useState(() => localStorage.getItem('athena_studentId') || '');
  const [candidateToken, setCandidateToken] = useState(() => localStorage.getItem('athena_candidateToken') || '');
  const [password, setPassword] = useState('');
  const [isLoggedIn, setIsLoggedIn] = useState(() => !!localStorage.getItem('athena_candidateToken'));
  const [isSigningIn, setIsSigningIn] = useState(false);

  const [sessionId, setSessionId] = useState(null);
  const [initialRemainingMs, setInitialRemainingMs] = useState();
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [restoreStatus, setRestoreStatus] = useState(() => localStorage.getItem('athena_sessionId') ? 'loading' : 'idle');
  const [isStartingExam, setIsStartingExam] = useState(false);
  const candidateGenerationRef = useRef(0);
  const sessionStartedAtRef = useRef(null);
  const isStartingExamRef = useRef(false);
  const isSigningInRef = useRef(false);
  const noticeTimerRef = useRef(null);
  const [notice, setNotice] = useState(null);

  const [quizStarted, setQuizStarted] = useState(false);
  const [restoredAnswers, setRestoredAnswers] = useState({});
  const [examResults, setExamResults] = useState(null);

  const [showPermissionsModal, setShowPermissionsModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);

  const showNotice = useCallback((message, tone = 'error') => {
    setNotice({ message, tone });
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 6000);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const {
    videoRef,
    cameraEnabled,
    screenShared,
    folderSelected,
    fullScreen,
    violationCount,
    snapshotErrors,
    clearSnapshotErrors,
    getCameraAccess,
    getScreenAccess,
    handleSelectFolder,
    enableFullScreen,
    hasValidDisplaySetup,
    stopMedia,
    resetAll,
  } = useProctoring({
    sessionId,
    quizStarted,
    showPermissionsModal,
    showNotice,
  });

  // Restore session on load
  useEffect(() => {
    const storedSessionId = localStorage.getItem('athena_sessionId');
    if (!storedSessionId) return;

    const candidateGeneration = candidateGenerationRef.current;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && candidateGenerationRef.current === candidateGeneration;

    async function restoreSession() {
      try {
        const res = await apiFetch(`/exam/session/${storedSessionId}`, { signal: controller.signal, timeoutMs: 5000 });
        const data = await res.json();
        if (!isCurrent()) return;

        if (res.status === 401) {
          localStorage.removeItem('athena_candidateToken');
          setCandidateToken('');
          setIsLoggedIn(false);
          setRestoreStatus('idle');
          return;
        }
        if (res.status === 404 && data?.message === 'Session not found') {
          localStorage.removeItem('athena_sessionId');
          setRestoreStatus('idle');
          return;
        }
        if (!res.ok) throw new Error(`Restore failed with status ${res.status}`);

        if (data.status === 'in-progress' && Array.isArray(data.answers)) {
          setRestoredAnswers(Object.fromEntries(data.answers.map(answer => [answer.questionId, answer.selectedAnswer])));
          sessionStartedAtRef.current = data.startedAt || null;
          setInitialRemainingMs(data.remainingMs);
          setSessionId(storedSessionId);
        } else if (data.status === 'submitted') {
          setExamResults(data);
        } else {
          throw new Error('Invalid session response');
        }

        if (data.name && data.userId) {
          setStudentName(data.name);
          setStudentId(data.userId);
          setIsLoggedIn(true);
          localStorage.setItem('athena_studentName', data.name);
          localStorage.setItem('athena_studentId', data.userId);
        }
        setRestoreStatus('idle');
      } catch (error) {
        if (!isCurrent()) return;
        console.error('Failed to restore session:', error);
        setRestoreStatus('error');
      }
    }

    restoreSession();
    return () => controller.abort();
  }, [restoreAttempt]);

  const isPermissionsReady = cameraEnabled
    && screenShared
    && folderSelected
    && fullScreen
    && studentName.trim()
    && studentId.trim();

  async function signInCandidate() {
    if (!studentId.trim() || !password) {
      showNotice('Enter your student ID and password.', 'warning');
      return;
    }

    if (isSigningInRef.current) return;
    isSigningInRef.current = true;
    setIsSigningIn(true);

    try {
      const response = await apiFetch('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: studentId.trim(),
          password,
        }),
      });
      const data = await response.json();

      if (response.ok) {
        localStorage.setItem('athena_studentName', data.name);
        localStorage.setItem('athena_studentId', data.userId);
        localStorage.setItem('athena_candidateToken', data.token);
        setStudentName(data.name);
        setStudentId(data.userId);
        setCandidateToken(data.token);
        setPassword('');
        setIsLoggedIn(true);
      } else {
        showNotice(`Sign in failed: ${data.message}`);
      }
    } catch (error) {
      console.error('Sign in failed:', error);
      showNotice('Exam service unavailable. Check your connection or contact your proctor.');
    } finally {
      isSigningInRef.current = false;
      setIsSigningIn(false);
    }
  }

  async function startExamOnBackend() {
    if (!candidateToken) {
      showNotice('Sign in before starting the exam.', 'warning');
      return;
    }

    if (isStartingExamRef.current) return;
    const candidateGeneration = candidateGenerationRef.current;
    isStartingExamRef.current = true;
    setIsStartingExam(true);

    try {
      if (!await hasValidDisplaySetup() || candidateGenerationRef.current !== candidateGeneration) return;

      const response = await apiFetch('/exam/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateToken
        })
      });
      const data = await response.json();
      if (candidateGenerationRef.current !== candidateGeneration) return;

      if (response.ok) {
        if (Array.isArray(data.answers)) {
          setRestoredAnswers(Object.fromEntries(data.answers.map(answer => [answer.questionId, answer.selectedAnswer])));
        } else {
          setRestoredAnswers({});
        }
        setSessionId(data.sessionId);
        setInitialRemainingMs(data.remainingMs);
        const startedAt = data.startedAt || new Date().toISOString();
        sessionStartedAtRef.current = startedAt;
        clearSnapshotErrors();
        setQuizStarted(true);
        setShowPermissionsModal(false);
        localStorage.setItem('athena_sessionId', data.sessionId);
        await window.athena?.startTimerOnMain?.(startedAt);
      } else if (response.status === 401) {
        localStorage.removeItem('athena_candidateToken');
        setCandidateToken('');
        setShowPermissionsModal(false);
        setIsLoggedIn(false);
        showNotice(`Sign in required: ${data.message}`);
      } else {
        showNotice(`Failed to start exam: ${data.message}`);
      }
    } catch (error) {
      if (candidateGenerationRef.current !== candidateGeneration) return;
      console.error('Network error:', error);
      showNotice(`Exam service unavailable: ${error.message}. Check your connection or contact your proctor.`);
    } finally {
      if (candidateGenerationRef.current === candidateGeneration) {
        isStartingExamRef.current = false;
        setIsStartingExam(false);
      }
    }
  }

  async function resumeExamSession() {
    if (!isPermissionsReady) {
      setShowPermissionsModal(true);
      return;
    }

    const candidateGeneration = candidateGenerationRef.current;
    if (!await hasValidDisplaySetup() || candidateGenerationRef.current !== candidateGeneration) return;

    clearSnapshotErrors();
    setQuizStarted(true);
    setShowPermissionsModal(false);
    await window.athena?.startTimerOnMain?.(sessionStartedAtRef.current);
  }

  function handleStartTestClick() {
    if (!isPermissionsReady) {
      setShowPermissionsModal(true);
      return;
    }

    if (sessionId) {
      resumeExamSession();
      return;
    }

    startExamOnBackend();
  }

  async function handleSwitchUser(event) {
    event.stopPropagation();
    candidateGenerationRef.current += 1;
    sessionStartedAtRef.current = null;
    isStartingExamRef.current = false;
    isSigningInRef.current = false;
    resetAll();
    localStorage.removeItem('athena_studentName');
    localStorage.removeItem('athena_studentId');
    localStorage.removeItem('athena_candidateToken');
    localStorage.removeItem('athena_sessionId');
    setStudentName('');
    setStudentId('');
    setCandidateToken('');
    setPassword('');
    setIsLoggedIn(false);
    setIsSigningIn(false);
    setSessionId(null);
    setRestoreStatus('idle');
    setRestoredAnswers({});
    setExamResults(null);
    setQuizStarted(false);
    setIsStartingExam(false);
    setShowPermissionsModal(false);
    setShowRulesModal(false);
    setShowProfileMenu(false);
    try {
      await window.athena?.stopTimerOnMain?.();
    } catch (error) {
      console.error('Failed to stop exam timer:', error);
    }
  }

  const finishExam = useCallback((results) => {
    stopMedia();
    window.athena?.stopTimerOnMain?.().catch(error => console.error('Failed to stop exam timer:', error));
    setExamResults(results);
    setQuizStarted(false);
  }, [stopMedia]);

  const initials = studentName
    .split(' ')
    .filter(Boolean)
    .map(p => p[0])
    .join('')
    .toUpperCase()
    .slice(0, 2) || 'CA';

  const noticeBanner = notice && (
    <div className={`notice-banner ${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
      <span className="notice-banner-text">{notice.message}</span>
      <button type="button" className="notice-close-btn" aria-label="Dismiss notice" onClick={() => setNotice(null)}>×</button>
    </div>
  );

  const navbar = (
    <header className="navbar">
      <div className="navbar-left">
        <span className="brand-wordmark">Athena</span>
        <div className="cohort-badge">
          <span>Cohort NST&apos;24 CS+AI</span>
        </div>
      </div>

      <div className="navbar-right">
        {isLoggedIn ? (
          <>
            <button
              type="button"
              className="profile-pill"
              aria-expanded={showProfileMenu}
              onClick={() => setShowProfileMenu(p => !p)}
            >
              <span className="profile-name">{studentName}</span>
              <div className="avatar-circle">{initials}</div>
              <svg className="chevron-down" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>

            {showProfileMenu && (
              <div className="profile-dropdown">
                <div className="profile-dropdown-header">
                  <div className="name">{studentName}</div>
                  <div className="id">{studentId}</div>
                </div>
                <button
                  type="button"
                  className="profile-dropdown-item"
                  onClick={() => {
                    setShowProfileMenu(false);
                    setShowRulesModal(true);
                  }}
                >
                  Exam rules
                </button>
                <button type="button" className="profile-dropdown-item" onClick={handleSwitchUser}>
                  Switch user
                </button>
                <button type="button" className="profile-dropdown-item danger" onClick={() => window.athena?.exitExam?.(true)}>
                  Exit exam
                </button>
              </div>
            )}
          </>
        ) : (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => window.athena?.exitExam?.(true)}
          >
            Exit
          </button>
        )}
      </div>
    </header>
  );

  if (examResults) {
    return (
      <div className="app-wrapper">
        {noticeBanner}
        {navbar}
        <ResultsView
          studentName={studentName}
          studentId={studentId}
          examResults={examResults}
          violationCount={violationCount}
          onExit={() => window.athena?.exitExam?.(false)}
        />
      </div>
    );
  }

  if (quizStarted) {
    return (
      <div className="quiz-shell">
        {noticeBanner}
        {Object.keys(snapshotErrors).length > 0 && (
          <div className="snapshot-warning" role="status">
            <strong>Proctoring snapshots need attention</strong>
            {Object.entries(snapshotErrors).map(([kind, message]) => (
              <div key={kind}>{kind === 'screen' ? 'Desktop' : 'Webcam'}: {message}</div>
            ))}
          </div>
        )}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          className="webcam-pip"
        />
        <Quiz
          key={sessionId}
          sessionId={sessionId}
          initialRemainingMs={initialRemainingMs}
          violationCount={violationCount}
          restoredAnswers={restoredAnswers}
          onNotify={showNotice}
          onFinish={finishExam}
        />
      </div>
    );
  }

  return (
    <div className="app-wrapper">
      {noticeBanner}
      {navbar}

      <main className="main-container">
        {restoreStatus !== 'idle' ? (
          <div className="login-container">
            <h2 className="login-title">Restore examination</h2>
            {restoreStatus === 'loading' ? (
              <p className="login-subtitle" role="status">Looking up your saved attempt…</p>
            ) : (
              <>
                <p className="login-subtitle" role="alert">Could not restore your attempt. Check your connection and retry. Your saved attempt ID was kept.</p>
                <button type="button" className="btn btn-primary btn-lg" onClick={() => {
                  setRestoreStatus('loading');
                  setRestoreAttempt(attempt => attempt + 1);
                }}>
                  Retry restore
                </button>
              </>
            )}
          </div>
        ) : !isLoggedIn ? (
          <div className="login-container">
            <h2 className="login-title">Candidate sign in</h2>
            <p className="login-subtitle">Enter your student ID and password to access the examination portal.</p>

            <div className="login-field">
              <label className="login-label" htmlFor="login-id">Student ID</label>
              <input
                id="login-id"
                type="text"
                className="login-input"
                placeholder="NST-2024-AI"
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
              />
            </div>

            <div className="login-field">
              <label className="login-label" htmlFor="login-password">Password</label>
              <input
                id="login-password"
                type="password"
                className="login-input"
                placeholder="Enter your password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="btn btn-primary btn-lg login-btn"
              disabled={!studentId.trim() || !password || isSigningIn}
              onClick={signInCandidate}
            >
              {isSigningIn ? 'Signing in…' : 'Sign in and continue'}
            </button>
          </div>
        ) : (
          <>
            <button type="button" className="back-link" onClick={() => window.athena?.exitExam?.(true)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 18 9 12 15 6" />
              </svg>
              <span>Back</span>
            </button>

            <div className="test-card">
              <div className="card-header-banner">
                <div className="card-header-info">
                  <div className="exam-badge-row">
                    <span className="exam-status-pill">Scheduled</span>
                    <span className="exam-code">DL-REC-401</span>
                  </div>
                  <h1 className="exam-title">Gated Architectures, LSTM, GRU</h1>
                  <p className="exam-subtitle">Deep Learning · Revision Assessment</p>
                </div>
              </div>

              <div className="card-content">
                <div className="meta-section-label">Syllabus</div>
                <div className="syllabus-text">
                  Gated Recurrent Units (GRU), Long Short-Term Memory (LSTM), vanishing gradients, gate mechanisms, and sequence modeling.
                </div>

                <div className="meta-info-grid">
                  <div className="meta-item">
                    <div className="meta-icon-box">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                        <line x1="16" y1="2" x2="16" y2="6" />
                        <line x1="8" y1="2" x2="8" y2="6" />
                        <line x1="3" y1="10" x2="21" y2="10" />
                      </svg>
                    </div>
                    <div>
                      <div className="meta-info-title">Scheduled time</div>
                      <div className="meta-info-value">Oct 29, 2026 · 3:35 PM</div>
                    </div>
                  </div>

                  <div className="meta-item">
                    <div className="meta-icon-box">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                        <line x1="16" y1="13" x2="8" y2="13" />
                        <line x1="16" y1="17" x2="8" y2="17" />
                      </svg>
                    </div>
                    <div>
                      <div className="meta-info-title">Total questions</div>
                      <div className="meta-info-value">4 questions</div>
                    </div>
                  </div>

                  <div className="meta-item">
                    <div className="meta-icon-box">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <polyline points="12 6 12 12 16 14" />
                      </svg>
                    </div>
                    <div>
                      <div className="meta-info-title">Duration</div>
                      <div className="meta-info-value">30 minutes</div>
                    </div>
                  </div>

                  <div className="meta-item">
                    <div className="meta-icon-box">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                    </div>
                    <div>
                      <div className="meta-info-title">Total marks</div>
                      <div className="meta-info-value">22 points</div>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  className="btn btn-accent btn-lg start-test-btn"
                  disabled={isStartingExam}
                  onClick={handleStartTestClick}
                >
                  {isStartingExam ? 'Starting session' : sessionId ? 'Resume examination' : 'Start examination'}
                </button>
              </div>
            </div>
          </>
        )}
      </main>

      {showPermissionsModal && (
        <PermissionsModal
          studentName={studentName}
          studentId={studentId}
          cameraEnabled={cameraEnabled}
          onGetCameraAccess={getCameraAccess}
          videoRef={videoRef}
          screenShared={screenShared}
          onGetScreenAccess={getScreenAccess}
          folderSelected={folderSelected}
          onSelectFolder={handleSelectFolder}
          fullScreen={fullScreen}
          onEnableFullScreen={enableFullScreen}
          isPermissionsReady={isPermissionsReady}
          isStartingExam={isStartingExam}
          isResuming={Boolean(sessionId)}
          onClose={() => setShowPermissionsModal(false)}
          onConfirm={sessionId ? resumeExamSession : startExamOnBackend}
        />
      )}

      {showRulesModal && (
        <div className="modal-overlay">
          <div className="modal-box">
            <div className="modal-header">
              <div>
                <h3>Examination rules and integrity policy</h3>
                <p>Review the protocol before taking this assessment.</p>
              </div>
              <button type="button" className="modal-close-btn" aria-label="Close modal" onClick={() => setShowRulesModal(false)}>×</button>
            </div>
            <div className="rules-list">
              <p>1. <strong>Full-screen confinement:</strong> Exiting full-screen generates an integrity warning.</p>
              <p>2. <strong>Continuous proctoring:</strong> Webcam and desktop screenshots are captured periodically.</p>
              <p>3. <strong>Restricted peripherals:</strong> Dual monitors, virtual displays, and screen-sharing tools are prohibited.</p>
              <p>4. <strong>Session restoration:</strong> Answers are stored automatically after each selection.</p>
              <p>5. <strong>Final submission:</strong> Once submitted, test responses cannot be modified.</p>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowRulesModal(false)}>
                Acknowledge
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
