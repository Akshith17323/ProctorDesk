# Decisions

### 2026-12-11 — Pause the exam timer when contact is lost

- **Options:** Fixed wall-clock deadline, a timer saved on the laptop, or server check-ins. Database transactions versus the existing atomic JSON save.
- **Decision:** New attempts get 30 minutes of connected exam time, resume from the server's last saved time and answers, and auto-submit at zero. Keep JSON, keep the results screen open, and don't retroactively time existing attempts.
- **My reasoning:** “it should resume the timeline” after a network or power failure, and “then we should do the transactions for that” so state is saved together.
- **Revisit if:** We need more precise outage accounting or more than one backend process writing sessions.
