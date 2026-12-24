// Screenshot harness only. Renders the real App/Quiz components against sample
// data so the download page can show the actual interface without an exam server.
const QUESTIONS = [
  {
    id: 1,
    question: 'Which gate in an LSTM cell controls how much of the previous cell state is carried forward?',
    options: ['Input gate', 'Forget gate', 'Output gate', 'Reset gate'],
  },
  {
    id: 2,
    question: 'How does a GRU differ from an LSTM in its architecture?',
    options: [
      'It has a separate cell state and three gates',
      'It merges the cell and hidden state and uses two gates',
      'It replaces gates with attention layers',
      'It removes the hidden state entirely',
    ],
  },
  {
    id: 3,
    question: 'What problem do gated recurrent units primarily address?',
    options: [
      'Overfitting on small datasets',
      'The vanishing gradient over long sequences',
      'Slow tokenisation of input text',
      'Missing padding in variable-length batches',
    ],
  },
]

export function installStubBridge(screen) {
  if (screen !== 'quiz') return
  window.athena = {
    async apiRequest({ path }) {
      if (path === '/exam/mcq') {
        return { ok: true, status: 200, data: QUESTIONS }
      }
      if (path === '/exam/heartbeat') {
        return {
          ok: true,
          status: 200,
          data: {
            status: 'in-progress',
            remainingMs: 754000,
            answers: [{ questionId: 1, selectedAnswer: 1 }],
          },
        }
      }
      return { ok: true, status: 200, data: null }
    },
  }
}
