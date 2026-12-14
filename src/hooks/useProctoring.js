import { useCallback, useEffect, useRef, useState } from 'react';
import { captureCameraFrame, createSnapshotCaptureRunner } from '../snapshots';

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

export function useProctoring({ sessionId, quizStarted, showPermissionsModal, showNotice }) {
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [screenShared, setScreenShared] = useState(false);
  const [folderSelected, setFolderSelected] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [timer, setTimer] = useState('');
  const [violationCount, setViolationCount] = useState(0);
  const violationCountRef = useRef(0);
  const [snapshotErrors, setSnapshotErrors] = useState({});

  const [runSnapshotCapture] = useState(() => createSnapshotCaptureRunner());

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const screenStreamRef = useRef(null);
  const sessionIdRef = useRef(sessionId);
  const quizStartedRef = useRef(quizStarted);

  useEffect(() => {
    sessionIdRef.current = sessionId;
    quizStartedRef.current = quizStarted;
  }, [sessionId, quizStarted]);

  useEffect(() => {
    return () => {
      stopMediaStream(streamRef.current);
      stopMediaStream(screenStreamRef.current);
    };
  }, []);

  useEffect(() => {
    if (videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [quizStarted, showPermissionsModal]);

  const recordViolation = useCallback((reason) => {
    const next = violationCountRef.current + 1;
    violationCountRef.current = next;
    setViolationCount(next);
    showNotice(`${reason} (Warning #${next})`, 'warning');
  }, [showNotice]);

  // Anti-cheat: prevent right click
  useEffect(() => {
    const handleContextMenu = (e) => e.preventDefault();
    window.addEventListener('contextmenu', handleContextMenu);
    return () => window.removeEventListener('contextmenu', handleContextMenu);
  }, []);

  // Automatically check if application is already full screen
  useEffect(() => {
    // The Electron IPC event and the DOM event can both report one fullscreen exit.
    // Count only the first time we learn we are no longer full screen.
    let wasFullScreen = null;
    let cancelled = false;

    function reportFullscreenState(isFs) {
      if (cancelled) return;
      setFullScreen(isFs);
      const exited = !isFs && wasFullScreen !== false;
      wasFullScreen = isFs;
      if (exited && quizStartedRef.current) {
        recordViolation('Fullscreen mode exited');
      }
    }

    async function checkFullscreenStatus() {
      if (window.athena?.isFullScreen) {
        try {
          const isFs = await window.athena.isFullScreen();
          if (isFs) reportFullscreenState(true);
        } catch (err) {
          console.error('Error checking fullscreen:', err);
        }
      } else if (document.fullscreenElement || window.innerHeight >= screen.availHeight) {
        reportFullscreenState(true);
      }
    }
    checkFullscreenStatus();

    const removeElectronFsListener = window.athena?.registerListenerForFullscreenChange?.((isFs) => {
      reportFullscreenState(isFs);
    });

    const handleDomFsChange = () => {
      if (document.fullscreenElement) {
        reportFullscreenState(true);
      } else if (window.athena?.isFullScreen) {
        window.athena.isFullScreen()
          .then(reportFullscreenState)
          .catch(err => console.error('Error checking fullscreen:', err));
      } else {
        reportFullscreenState(false);
      }
    };

    document.addEventListener('fullscreenchange', handleDomFsChange);
    return () => {
      cancelled = true;
      if (removeElectronFsListener) removeElectronFsListener();
      document.removeEventListener('fullscreenchange', handleDomFsChange);
    };
  }, [recordViolation]);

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

    const removeWindowBlurListener = window.athena?.registerListenerForWindowBlur?.(() => {
      if (quizStarted) {
        recordViolation('Window focus lost');
      }
    }) || (() => {});

    return () => {
      removeTimerTickListener();
      removeCameraSnapListener();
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

  const stopMedia = useCallback(() => {
    quizStartedRef.current = false;
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    stopMediaStream(screenStreamRef.current);
    screenStreamRef.current = null;
    setCameraEnabled(false);
    setScreenShared(false);
  }, []);

  const resetAll = useCallback(() => {
    sessionIdRef.current = null;
    stopMedia();
    violationCountRef.current = 0;
    setViolationCount(0);
    setTimer('');
    setSnapshotErrors({});
  }, [stopMedia]);

  return {
    videoRef,
    cameraEnabled,
    screenShared,
    folderSelected,
    fullScreen,
    timer,
    violationCount,
    snapshotErrors,
    clearSnapshotErrors: () => setSnapshotErrors({}),
    getCameraAccess,
    getScreenAccess,
    handleSelectFolder,
    enableFullScreen,
    hasValidDisplaySetup,
    stopMedia,
    resetAll,
  };
}
