const RELEASES_URL = 'https://github.com/Akshith17323/ProctorDesk/releases'

const SCREENS = [
  {
    file: 'screens/sign-in.png',
    title: 'Candidate sign in',
    caption: 'Start with your full name and student ID. No secret handshake required.',
  },
  {
    file: 'screens/exam-briefing.png',
    title: 'Exam briefing',
    caption: 'Syllabus, start time, question count, duration, and total marks. The only surprise should be the questions.',
  },
  {
    file: 'screens/question.png',
    title: 'Question screen',
    caption: 'One question at a time with a live countdown, flagging, clearing a choice, and a warning counter.',
  },
]

function DownloadButton({ platform, detail }) {
  return (
    <a className="download-btn" href={RELEASES_URL}>
      <span className="download-platform">{platform}</span>
      <span className="download-detail">{detail}</span>
    </a>
  )
}

export default function Site() {
  return (
    <div className="page">
      <header className="site-header">
        <a className="brand" href="#top">
          <img src="./favicon.svg" alt="" width="26" height="26" />
          <span>ProctorDesk</span>
        </a>
        <nav className="site-nav">
          <a href="#screens">Screenshots</a>
          <a href="#about">About</a>
          <a href="#download">Download</a>
        </nav>
      </header>

      <main id="top">
        <section className="hero">
          <p className="eyebrow">Desktop exam client</p>
          <h1>Exam day. Your browser gets a hall pass.</h1>
          <p className="hero-copy">
            ProctorDesk is a desktop application that runs a timed assessment in full screen while
            it captures your webcam and screen, and saves every answer as you go.
          </p>

          <div className="download-row">
            <DownloadButton platform="macOS" detail="DMG installer" />
            <DownloadButton platform="Windows" detail="NSIS installer" />
          </div>

          <p className="release-note">
            Builds are published on <a href={RELEASES_URL}>GitHub Releases</a>. Nothing has been
            uploaded there yet, so the buttons open that page.
          </p>
        </section>

        <section id="screens" className="section">
          <h2>Screenshots</h2>
          <div className="screen-list">
            {SCREENS.map((screen) => (
              <figure className="screen" key={screen.file}>
                <img src={screen.file} alt={screen.title} loading="lazy" />
                <figcaption>
                  <span className="screen-title">{screen.title}</span>
                  <span className="screen-caption">{screen.caption}</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>

        <section id="about" className="section">
          <h2>What the application does</h2>

          <div className="about-grid">
            <div className="about-item">
              <h3>Before the exam</h3>
              <p>
                The client checks the candidate&apos;s environment before the assessment starts.
                Camera and microphone, screen sharing, a folder for audit captures and full-screen
                mode all have to be ready first.
              </p>
            </div>

            <div className="about-item">
              <h3>During the exam</h3>
              <p>
                A webcam image and a screenshot of the desktop are stored every five seconds. Exiting
                full screen, losing window focus, or dropping the camera or screen share raises an
                on-screen warning, and the warning count is shown for the rest of the session.
              </p>
            </div>

            <div className="about-item">
              <h3>Answers</h3>
              <p>
                Every choice is sent to the exam server as soon as it is made, so a question can be
                changed or cleared. If the client is closed and reopened, the session and its saved
                answers are restored.
              </p>
            </div>

            <div className="about-item">
              <h3>Grading</h3>
              <p>
                Answer keys live on the administrator&apos;s server, not in the desktop build.
                Submission is graded there, and the client reports how many questions were attempted,
                correct and incorrect.
              </p>
            </div>
          </div>
        </section>

        <section id="download" className="section">
          <h2>Download</h2>
          <div className="download-row">
            <DownloadButton platform="Download for macOS" detail="DMG installer" />
            <DownloadButton platform="Download for Windows" detail="NSIS installer" />
          </div>

          <ul className="download-facts">
            <li>
              Requires a macOS or Windows desktop with a webcam, a microphone and a screen. Camera and
              screen recording permissions must be granted on first launch.
            </li>
            <li>
              The installed application is named <strong>Athena</strong>; that is the same client shown
              in the screenshots above.
            </li>
            <li>
              The client only works against an exam server. Your exam administrator provides the server
              address and access token; without them the application refuses to start an exam.
            </li>
            <li>
              Builds are not code-signed yet. macOS may block the app when it is first opened — allow it
              under System Settings → Privacy &amp; Security.
            </li>
            <li>
              Questions and grading stay on the administrator&apos;s server, so updates to an exam do not
              require a new download.
            </li>
          </ul>
        </section>
      </main>

      <footer className="site-footer">
        <span>ProctorDesk</span>
        <a href="https://github.com/Akshith17323/ProctorDesk">GitHub repository</a>
      </footer>
    </div>
  )
}
