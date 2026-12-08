// Ask InvestEdge: questions about the open portfolio, answered from its engine numbers. Every number in an
// answer is checked against those numbers by the API, and the result is shown under the answer.
import { useState } from 'react'
import { api, Card } from './ui.jsx'

const SUGGESTED = [
  'How is my portfolio doing?',
  'Where does most of my risk come from?',
  'How have I done against the S&P 500?',
  'What does the Monte Carlo simulation show?',
]

export function Ask({ url }) {
  const [question, setQuestion] = useState('')
  const [turns, setTurns] = useState([]) // newest first
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const ask = async (q) => {
    const text = q.trim()
    if (!text || busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await api('POST', url, { question: text })
      setTurns((t) => [{ question: text, ...r }, ...t])
      setQuestion('')
    } catch (e) {
      setError(e)
    } finally {
      setBusy(false)
    }
  }

  if (error?.status === 503 && /GEMINI_API_KEY/.test(error.message)) {
    return (
      <Card title="Ask InvestEdge">
        <div className="empty">
          <h3>Ask InvestEdge needs a Gemini API key</h3>
          <p className="muted">
            Create a free key in Google AI Studio, add <code>GEMINI_API_KEY=…</code> to <code>backend/.env</code> and
            restart the server.
          </p>
        </div>
      </Card>
    )
  }

  return (
    <>
      <Card title="Ask InvestEdge">
        <p className="muted small note">
          Answers use only the numbers in your analytics; Ask InvestEdge doesn't calculate, predict or recommend. Your
          question and this portfolio's figures are sent to Google Gemini (free tier), which may use them to
          improve Google's products. Don't ask about anything you wouldn't share.
        </p>
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); ask(question) }}>
          <label htmlFor="ask-q" className="sr-only">Question</label>
          <input id="ask-q" value={question} maxLength={500} placeholder="Ask about this portfolio"
            onChange={(e) => setQuestion(e.target.value)} />
          <button className="btn primary" disabled={busy || !question.trim()}>{busy ? 'Thinking…' : 'Ask'}</button>
        </form>
        <div className="row-actions suggestions">
          {SUGGESTED.map((s) => (
            <button key={s} type="button" className="btn small-btn" disabled={busy} onClick={() => ask(s)}>{s}</button>
          ))}
        </div>
        {error && <div className="banner" role="alert">{error.details?.question ?? error.message}</div>}
      </Card>
      {turns.map((t, i) => (
        <Card key={turns.length - i} title={t.question}>
          <p className="answer">{t.answer}</p>
          {t.check.unverified.length > 0 ? (
            <p className="down small" role="note">
              Check these: {t.check.unverified.join(', ')} {t.check.unverified.length === 1 ? "isn't" : "aren't"} in your
              analytics, so treat {t.check.unverified.length === 1 ? 'it' : 'them'} as unverified.
            </p>
          ) : (
            <p className="muted small">
              {t.check.cited ? `All ${t.check.cited} number${t.check.cited === 1 ? '' : 's'} match your analytics` : 'No numbers cited'}
              {' '}· prices as of {t.asOf} · {t.model}
            </p>
          )}
        </Card>
      ))}
    </>
  )
}
