export default function PermissionsModal({
  studentName,
  onStudentNameChange,
  studentId,
  onStudentIdChange,
  cameraEnabled,
  onGetCameraAccess,
  videoRef,
  screenShared,
  onGetScreenAccess,
  folderSelected,
  onSelectFolder,
  fullScreen,
  onEnableFullScreen,
  isPermissionsReady,
  isStartingExam,
  isResuming,
  onClose,
  onConfirm,
}) {
  return (
    <div className="modal-overlay">
      <div className="modal-box">
        <div className="modal-header">
          <div>
            <h3>Required permissions</h3>
            <p>The proctoring system verifies your environment before starting.</p>
          </div>
          <button type="button" className="modal-close-btn" aria-label="Close modal" onClick={onClose}>×</button>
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
              onChange={e => onStudentNameChange(e.target.value)}
            />
            <input
              type="text"
              placeholder="Student ID"
              className="text-input"
              value={studentId}
              onChange={e => onStudentIdChange(e.target.value)}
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
          <button type="button" className="btn btn-outline btn-sm" disabled={cameraEnabled} onClick={onGetCameraAccess}>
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
          <button type="button" className="btn btn-outline btn-sm" disabled={screenShared} onClick={onGetScreenAccess}>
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
          <button type="button" className="btn btn-outline btn-sm" disabled={folderSelected} onClick={onSelectFolder}>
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
          <button type="button" className="btn btn-outline btn-sm" disabled={fullScreen} onClick={onEnableFullScreen}>
            {fullScreen ? 'Full-screen active' : 'Enter full-screen'}
          </button>
        </div>

        <div className="modal-actions">
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-accent btn-sm"
            disabled={!isPermissionsReady || isStartingExam}
            onClick={onConfirm}
          >
            {isStartingExam ? 'Launching' : isResuming ? 'Resume examination' : 'Start examination'}
          </button>
        </div>
      </div>
    </div>
  );
}
