import { createRoot } from 'react-dom/client'
import App from '../../../../src/App.jsx'
import Quiz from '../../../../src/components/Quiz/Quiz'
import '../../../../src/index.css'
import { installStubBridge } from './stub'

const screen = new URLSearchParams(window.location.search).get('screen') || 'login'

if (screen === 'exam') {
  localStorage.setItem('athena_studentName', 'Akshith Kumar')
  localStorage.setItem('athena_studentId', 'NST-2024-AI')
  localStorage.setItem('athena_candidateToken', 'demo-token')
}

installStubBridge(screen)

createRoot(document.getElementById('root')).render(
  screen === 'quiz'
    ? (
      <Quiz
        sessionId="demo-session"
        initialRemainingMs={754000}
        violationCount={0}
        restoredAnswers={{ 1: 1 }}
        onNotify={() => {}}
        onFinish={() => {}}
      />
    )
    : <App />,
)
