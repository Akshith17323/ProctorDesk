export default function ResultsView({
  studentName,
  studentId,
  examResults,
  violationCount,
  onStartNew,
  onExit,
}) {
  return (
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
          <button type="button" className="btn btn-primary" onClick={onStartNew}>
            Start new exam
          </button>
          <button type="button" className="btn btn-outline" onClick={onExit}>
            Exit app
          </button>
        </div>
      </div>
    </main>
  );
}
