import { useCallback, useEffect, useRef, useState } from 'react';
import Quiz from './components/Quiz/Quiz';
import { apiFetch } from './api';
import { captureCameraFrame, createSnapshotCaptureRunner } from './snapshots';
import './App.css';

function stopMediaStream(stream) {
  if (!stream) return;
  try {
    stream.getTracks().forEach(track => {
      try {
        track.stop();
      } catch {
        // Ignore errors during track cleanup
      }
    });
  } catch {
    // Ignore errors during stream cleanup
  }
}

function App() {
  const [studentName, setStudentName] = useState(() => localStorage.getItem('athena_studentName') || '');
  const [studentId, setStudentId] = useState(() => localStorage.getItem('athena_studentId') || '');
  const [isLoggedIn, setIsLoggedIn] = useState(() => !!localStorage.getItem('athena_studentName'));
  const [violationCount, setViolationCount] = useState(0);

  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [screenShared, setScreenShared] = useState(false);
  const [folderSelected, setFolderSelected] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);

  const [timer, setTimer] = useState('');
  const [sessionId, setSessionId] = useState(null);
  const [initialRemainingMs, setInitialRemainingMs] = useState();
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [restoreStatus, setRestoreStatus] = useState(() => localStorage.getItem('athena_sessionId') ? 'loading' : 'idle');
  const [isStartingExam, setIsStartingExam] = useState(false);
  const candidateGenerationRef = useRef(0);
  const sessionIdRef = useRef(null);
  const sessionStartedAtRef = useRef(null);
  const isStartingExamRef = useRef(false);
  const quizStartedRef = useRef(false);
  const noticeTimerRef = useRef(null);
  const [runSnapshotCapture] = useState(() => createSnapshotCaptureRunner());
  const [snapshotErrors, setSnapshotErrors] = useState({});
  const [notice, setNotice] = useState(null);

  const [quizStarted, setQuizStarted] = useState(false);
  const [restoredAnswers, setRestoredAnswers] = useState({});
  const [examResults, setExamResults] = useState(null);

  const [showPermissionsModal, setShowPermissionsModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const screenStreamRef = useRef(null);

  const showNotice = useCallback((message, tone = 'error') => {
    setNotice({ message, tone });
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 6000);
  }, []);

  const recordViolation = useCallback((reason) => {
    setViolationCount((c) => {
      const next = c + 1;
      showNotice(`${reason} (Warning #${next})`, 'warning');
      return next;
    });
  }, [showNotice]);

  useEffect(() => {
    sessionIdRef.current = sessionId;
    quizStartedRef.current = quizStarted;
  }, [sessionId, quizStarted]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      stopMediaStream(streamRef.current);
      stopMediaStream(screenStreamRef.current);
    };
  }, []);

  useEffect(() => {
    if (videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [quizStarted, showPermissionsModal]);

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

  // Anti-cheat: prevent right click
  useEffect(() => {
    const handleContextMenu = (e) => e.preventDefault();
    window.addEventListener('contextmenu', handleContextMenu);
    return () => window.removeEventListener('contextmenu', handleContextMenu);
  }, []);

  // Automatically check if application is already full screen
  useEffect(() => {
    async function checkFullscreenStatus() {
      if (window.athena?.isFullScreen) {
        try {
          const isFs = await window.athena.isFullScreen();
          if (isFs) setFullScreen(true);
        } catch (err) {
          console.error('Error checking fullscreen:', err);
        }
      } else if (document.fullscreenElement || window.innerHeight >= screen.availHeight) {
        setFullScreen(true);
      }
    }
    checkFullscreenStatus();

    const removeElectronFsListener = window.athena?.registerListenerForFullscreenChange?.((isFs) => {
      setFullScreen(isFs);
      if (!isFs && quizStarted) {
        recordViolation('Fullscreen mode exited');
      }
    });

    const handleDomFsChange = () => {
      if (!document.fullscreenElement) {
        if (window.athena?.isFullScreen) {
          window.athena.isFullScreen().then(isFs => {
            setFullScreen(isFs);
            if (!isFs && quizStarted) {
              setViolationCount(c => c + 1);
            }
          });
        } else {
          setFullScreen(false);
        }
      } else {
        setFullScreen(true);
      }
    };

    document.addEventListener('fullscreenchange', handleDomFsChange);
    return () => {
      if (removeElectronFsListener) removeElectronFsListener();
      document.removeEventListener('fullscreenchange', handleDomFsChange);
    };
  }, [quizStarted, recordViolation]);

  const saveVideoScreenShots = useCallback(async () => {
    const activeSessionId = sessionIdRef.current;
    const isActive = () => quizStartedRef.current && sessionIdRef.current === activeSessionId;
    if (!activeSessionId || !isActive()) return;

    const onSlowCapture = (kind) => () => {
      if (isActive()) {
        setSnapshotErrors(previous => ({ ...previous, [kind]: 'Capture is delayed. Check the capture folder or contact your proctor.' }));
      }
    };

    const screenCapture = runSnapshotCapture('screen', () => (
      window.athena?.captureScreen?.(activeSessionId)
    ), onSlowCapture('screen'));
    const cameraCapture = runSnapshotCapture('camera', async () => {
      const arrayBuffer = await captureCameraFrame(videoRef.current);
      if (!arrayBuffer || !isActive()) return null;
      return await window.athena?.storeCameraSnapImageOnDisk?.(arrayBuffer, activeSessionId);
    }, onSlowCapture('camera'));

    const [screenResult, cameraResult] = await Promise.allSettled([
      screenCapture,
      cameraCapture,
    ]);

    if (!isActive()) return;
    for (const [kind, result] of [['screen', screenResult], ['camera', cameraResult]]) {
      if (result.status === 'rejected') {
        console.error(`Failed to capture ${kind} image:`, result.reason);
        setSnapshotErrors(previous => ({ ...previous, [kind]: result.reason?.message || 'Capture failed. Contact your proctor.' }));
      } else if (result.value) {
        setSnapshotErrors(previous => {
          const next = { ...previous };
          delete next[kind];
          return next;
        });
      }
    }
  }, [runSnapshotCapture]);

  // Main IPC listeners
  useEffect(() => {
    const removeTimerTickListener = window.athena?.registerListenerForTimerTickFromMain?.((value) => {
      if (quizStartedRef.current) setTimer(value);
    }) || (() => {});
    const removeCameraSnapListener = window.athena?.registerListenerForCameraSnapFromMain?.(saveVideoScreenShots) || (() => {});
    const removeKeyboardListener = window.athena?.registerListenerForKeyboardInputFromMain?.((input) => {
      console.log('Keyboard input intercepted from main:', input);
    }) || (() => {});

    const removeWindowBlurListener = window.athena?.registerListenerForWindowBlur?.(() => {
      if (quizStarted) {
        recordViolation('Window focus lost');
      }
    }) || (() => {});

    return () => {
      removeTimerTickListener();
      removeCameraSnapListener();
      removeKeyboardListener();
      removeWindowBlurListener();
    };
  }, [quizStarted, saveVideoScreenShots, recordViolation]);

  async function getCameraAccess() {
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true });
      }
      stopMediaStream(streamRef.current);
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
      setCameraEnabled(true);

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          setCameraEnabled(false);
          if (quizStartedRef.current) {
            recordViolation('Camera disconnected');
          }
        };
      }
    } catch (error) {
      console.error('Camera access failed:', error);
      showNotice('Unable to access camera or microphone. Verify hardware permissions and connections.');
    }
  }

  async function getScreenAccess() {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      stopMediaStream(screenStreamRef.current);
      screenStreamRef.current = stream;
      setScreenShared(true);

      const screenTrack = stream.getVideoTracks()[0];
      if (screenTrack) {
        screenTrack.onended = () => {
          setScreenShared(false);
          screenStreamRef.current = null;
          if (quizStartedRef.current) {
            recordViolation('Screen share stopped');
          }
        };
      }
    } catch (error) {
      console.error('Screen share access failed:', error);
      showNotice('Unable to access screen share. Select your screen to continue.');
    }
  }

  async function handleSelectFolder() {
    try {
      const path = await window.athena?.selectFolder?.();
      if (path) setFolderSelected(true);
    } catch (error) {
      console.error(error);
    }
  }

  async function enableFullScreen() {
    try {
      if (window.athena?.isFullScreen) {
        const isFs = await window.athena.isFullScreen();
        if (isFs) {
          setFullScreen(true);
          return;
        }
      }
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
      setFullScreen(true);
    } catch (error) {
      console.error(error);
      setFullScreen(true);
    }
  }

  async function hasValidDisplaySetup() {
    if (!window.athena?.checkMultipleDisplays) return true;

    const hasMultiple = await window.athena.checkMultipleDisplays();
    if (hasMultiple) {
      showNotice('Multiple displays detected. Disconnect external monitors before starting.', 'warning');
      return false;
    }

    return true;
  }

  async function startExamOnBackend() {
    if (!studentName.trim() || !studentId.trim()) {
      showNotice('Enter both your full name and student ID.', 'warning');
      return;
    }

    if (isStartingExamRef.current) return;
    const candidateGeneration = candidateGenerationRef.current;
    isStartingExamRef.current = true;
    setIsStartingExam(true);

    try {
      if (!await hasValidDisplaySetup() || candidateGenerationRef.current !== candidateGeneration) return;

      localStorage.setItem('athena_studentName', studentName.trim());
      localStorage.setItem('athena_studentId', studentId.trim());

      const response = await apiFetch('/exam/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: studentId.trim(),
          name: studentName.trim()
        })
      });
      const data = await response.json();
      if (candidateGenerationRef.current !== candidateGeneration) return;

      if (response.ok) {
        setSessionId(data.sessionId);
        setInitialRemainingMs(data.remainingMs);
        const startedAt = data.startedAt || new Date().toISOString();
        sessionStartedAtRef.current = startedAt;
        setSnapshotErrors({});
        setQuizStarted(true);
        setShowPermissionsModal(false);
        localStorage.setItem('athena_sessionId', data.sessionId);
        await window.athena?.startTimerOnMain?.(startedAt);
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

  const isPermissionsReady = cameraEnabled && screenShared && folderSelected && fullScreen && studentName.trim() && studentId.trim();

  async function resumeExamSession() {
    if (!isPermissionsReady) {
      setShowPermissionsModal(true);
      return;
    }

    const candidateGeneration = candidateGenerationRef.current;
    if (!await hasValidDisplaySetup() || candidateGenerationRef.current !== candidateGeneration) return;

    setSnapshotErrors({});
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
    sessionIdRef.current = null;
    sessionStartedAtRef.current = null;
    quizStartedRef.current = false;
    isStartingExamRef.current = false;
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
    setCameraEnabled(false);
    setScreenShared(false);
    localStorage.removeItem('athena_studentName');
    localStorage.removeItem('athena_studentId');
    localStorage.removeItem('athena_sessionId');
    setStudentName('');
    setStudentId('');
    setIsLoggedIn(false);
    setSessionId(null);
    setRestoreStatus('idle');
    setRestoredAnswers({});
    setExamResults(null);
    setQuizStarted(false);
    setViolationCount(0);
    setTimer('');
    setSnapshotErrors({});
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
    quizStartedRef.current = false;
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
    setCameraEnabled(false);
    setScreenShared(false);
    window.athena?.stopTimerOnMain?.().catch(error => console.error('Failed to stop exam timer:', error));
    setExamResults(results);
    setQuizStarted(false);
  }, []);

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
          <span>Cohort NST'24 CS+AI</span>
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

        <main className="main-container">
          <div className="results-card">
            <h2 className="results-title">Assessment summary</h2>
            <p className="results-candidate">
              Candidate: <strong>{studentName}</strong> ({studentId})
            </p>
            {examResults.remainingMs === 0 && (
              <p className="results-warning-note" role="status">Time expired. Your exam was submitted automatically.</p>
            )}

            <div className="results-grid">
              <div className="result-stat-box">
                <div className="stat-label">Attempted</div>
                <div className="stat-val">{examResults.attempted}</div>
              </div>
              <div className="result-stat-box stat-correct">
                <div className="stat-label">Correct</div>
                <div className="stat-val">{examResults.correct}</div>
              </div>
              <div className="result-stat-box stat-wrong">
                <div className="stat-label">Incorrect</div>
                <div className="stat-val">{examResults.wrong}</div>
              </div>
            </div>

            {violationCount > 0 && (
              <div className="results-warning-note">
                Proctoring warnings recorded: <strong>{violationCount}</strong>
              </div>
            )}

            <div className="results-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setExamResults(null);
                  setSessionId(null);
                  sessionStartedAtRef.current = null;
                  setRestoredAnswers({});
                  localStorage.removeItem('athena_sessionId');
                }}
              >
                Start new exam
              </button>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => window.athena?.exitExam?.(false)}
              >
                Exit app
              </button>
            </div>
          </div>
        </main>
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
          studentName={studentName}
          studentId={studentId}
          timer={timer}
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
            <p className="login-subtitle">Enter your name and student ID to access the examination portal.</p>

            <div className="login-field">
              <label className="login-label" htmlFor="login-name">Full name</label>
              <input
                id="login-name"
                type="text"
                className="login-input"
                placeholder="Akshith Kumar"
                value={studentName}
                onChange={(e) => setStudentName(e.target.value)}
              />
            </div>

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

            <button
              type="button"
              className="btn btn-primary btn-lg login-btn"
              disabled={!studentName.trim() || !studentId.trim()}
              onClick={() => {
                if (studentName.trim() && studentId.trim()) {
                  localStorage.setItem('athena_studentName', studentName.trim());
                  localStorage.setItem('athena_studentId', studentId.trim());
                  setIsLoggedIn(true);
                }
              }}
            >
              Sign in and continue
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
        <div className="modal-overlay">
          <div className="modal-box">
            <div className="modal-header">
              <div>
                <h3>Required permissions</h3>
                <p>The proctoring system verifies your environment before starting.</p>
              </div>
              <button type="button" className="modal-close-btn" aria-label="Close modal" onClick={() => setShowPermissionsModal(false)}>×</button>
            </div>

            <div className="permission-step">
              <div className="permission-step-header">
                <span className="permission-step-title">Candidate details</span>
                <span className={`permission-step-status ${studentName.trim() && studentId.trim() ? 'status-granted' : 'status-pending'}`}>
                  {studentName.trim() && studentId.trim() ? 'Ready' : 'Required'}
                </span>
              </div>
              <p className="permission-step-desc">Enter your official identification information.</p>
              <div className="input-row">
                <input
                  type="text"
                  placeholder="Full name"
                  className="text-input"
                  value={studentName}
                  onChange={e => setStudentName(e.target.value)}
                />
                <input
                  type="text"
                  placeholder="Student ID"
                  className="text-input"
                  value={studentId}
                  onChange={e => setStudentId(e.target.value)}
                />
              </div>
            </div>

            <div className="permission-step">
              <div className="permission-step-header">
                <span className="permission-step-title">1. Camera and audio</span>
                <span className={`permission-step-status ${cameraEnabled ? 'status-granted' : 'status-pending'}`}>
                  {cameraEnabled ? 'Connected' : 'Pending'}
                </span>
              </div>
              <p className="permission-step-desc">
                Continuous camera and microphone verification is required for proctoring.
              </p>
              <button type="button" className="btn btn-outline btn-sm" disabled={cameraEnabled} onClick={getCameraAccess}>
                {cameraEnabled ? 'Hardware active' : 'Connect camera and mic'}
              </button>
              {cameraEnabled && (
                <video ref={videoRef} autoPlay playsInline className="video-thumb" />
              )}
            </div>

            <div className="permission-step">
              <div className="permission-step-header">
                <span className="permission-step-title">2. Display screen capture</span>
                <span className={`permission-step-status ${screenShared ? 'status-granted' : 'status-pending'}`}>
                  {screenShared ? 'Connected' : 'Pending'}
                </span>
              </div>
              <p className="permission-step-desc">
                Screen sharing enables periodic audit captures during the exam.
              </p>
              <button type="button" className="btn btn-outline btn-sm" disabled={screenShared} onClick={getScreenAccess}>
                {screenShared ? 'Display stream active' : 'Enable screen share'}
              </button>
            </div>

            <div className="permission-step">
              <div className="permission-step-header">
                <span className="permission-step-title">3. Local snapshot storage</span>
                <span className={`permission-step-status ${folderSelected ? 'status-granted' : 'status-pending'}`}>
                  {folderSelected ? 'Configured' : 'Pending'}
                </span>
              </div>
              <p className="permission-step-desc">
                Select a local directory where audit frames will be retained.
              </p>
              <button type="button" className="btn btn-outline btn-sm" disabled={folderSelected} onClick={handleSelectFolder}>
                {folderSelected ? 'Storage configured' : 'Select directory'}
              </button>
            </div>

            <div className="permission-step">
              <div className="permission-step-header">
                <span className="permission-step-title">4. Full-screen lock</span>
                <span className={`permission-step-status ${fullScreen ? 'status-granted' : 'status-pending'}`}>
                  {fullScreen ? 'Active' : 'Pending'}
                </span>
              </div>
              <p className="permission-step-desc">
                The assessment must run in full-screen mode to prevent background activity.
              </p>
              <button type="button" className="btn btn-outline btn-sm" disabled={fullScreen} onClick={enableFullScreen}>
                {fullScreen ? 'Full-screen active' : 'Enter full-screen'}
              </button>
            </div>

            <div className="modal-actions">
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setShowPermissionsModal(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-accent btn-sm"
                disabled={!isPermissionsReady || isStartingExam}
                onClick={sessionId ? resumeExamSession : startExamOnBackend}
              >
                {isStartingExam ? 'Launching' : sessionId ? 'Resume examination' : 'Start examination'}
              </button>
            </div>
          </div>
        </div>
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
