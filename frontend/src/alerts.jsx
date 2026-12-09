// Alerts: rules on prices and portfolio risk. Checked when added, on "Check now" and hourly by the server;
// a rule is logged once when its condition starts to hold, and again only after it has cleared.
import { useEffect, useId, useState } from 'react'
import * as f from './format.js'
import { api, Card, Field } from './ui.jsx'

const KINDS = [
  ['price_below', 'A price falls below'],
  ['price_above', 'A price rises above'],
  ['drawdown', 'The portfolio falls from its peak by more than'],
  ['volatility', 'Short-term volatility rises above'],
  ['concentration', 'One holding is more than'],
  ['behind_benchmark', 'The portfolio trails the benchmark by more than'],
]
const isPrice = (k) => k === 'price_below' || k === 'price_above'
const pts = (x) => `${(x * 100).toFixed(1)} pts`

function describe(r, p) {
  switch (r.kind) {
    case 'price_below': return `${r.symbol} below ${f.money(r.threshold)}`
    case 'price_above': return `${r.symbol} above ${f.money(r.threshold)}`
    case 'drawdown': return `Down more than ${f.pct(r.threshold, 1)} from its peak`
    case 'volatility': return `${p.risk.window}-day volatility above ${f.pct(r.threshold, 1)}`
    case 'concentration': return `A holding above ${f.pct(r.threshold, 1)} of the portfolio`
    case 'behind_benchmark': return `More than ${pts(r.threshold)} behind ${p.benchmarkLabel}`
    default: return r.kind
  }
}
const current = (r) => r.lastValue == null ? '—'
  : isPrice(r.kind) ? f.money(r.lastValue) : r.kind === 'behind_benchmark' ? pts(r.lastValue) : f.pct(r.lastValue, 1)

function Status({ r }) {
  if (r.firing) return <span className="pill firing">Firing</span>
  if (!r.lastCheckedAt) return <span className="pill idle">Not checked yet</span>
  if (r.lastValue == null) return <span className="pill idle">Can't measure</span>
  return <span className="pill ok">OK</span>
}

export function Alerts({ pid, p }) {
  const base = `/api/v1/portfolios/${pid}/alerts`
  const id = useId()
  const [data, setData] = useState(null)
  const [form, setForm] = useState({ kind: 'price_below', symbol: p.holdings[0]?.symbol ?? '', threshold: '' })
  const [err, setErr] = useState(null)
  const [msg, setMsg] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { api('GET', base).then(setData, setErr) }, [base])

  const act = async (fn) => {
    setBusy(true)
    setErr(null)
    setMsg(null)
    try { await fn() } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  const add = (e) => {
    e.preventDefault()
    act(async () => {
      const t = Number(form.threshold)
      const r = await api('POST', base, isPrice(form.kind)
        ? { kind: form.kind, symbol: form.symbol, threshold: t }
        : { kind: form.kind, threshold: t / 100 })
      setData(r)
      setForm({ ...form, threshold: '' })
      setMsg(r.rule.firing ? 'Alert added. It already holds, so it was logged under History.' : 'Alert added.')
    })
  }
  const check = () => act(async () => {
    const r = await api('POST', `${base}/check`)
    setData(r)
    setMsg(r.fired ? `${r.fired} alert${r.fired === 1 ? '' : 's'} started firing.` : 'Checked. Nothing new.')
  })
  const remove = (r) => act(async () => {
    await api('DELETE', `${base}/${r.id}`)
    setData(await api('GET', base))
  })

  const d = err?.details ?? {}
  const thresholdError = d.threshold && (isPrice(form.kind) ? 'Enter a price above 0'
    : form.kind === 'drawdown' || form.kind === 'concentration' ? 'Enter a percentage above 0 and below 100' : 'Enter a number above 0')
  const unit = isPrice(form.kind) ? `Price (${p.baseCurrency})` : form.kind === 'behind_benchmark' ? 'Points' : 'Percent'
  const checked = data?.rules.map((r) => r.lastCheckedAt).filter(Boolean).sort().at(-1)

  return (
    <>
      <Card title="Alerts" aside={data?.rules.length > 0 && (
        <button className="btn" disabled={busy} onClick={check}>{busy ? 'Checking…' : 'Check now'}</button>
      )}>
        <p className="muted small note">
          Checked when you add one, when you press Check now, and every hour on daily closing prices. An alert is logged
          when its condition starts to hold, and again only after it has cleared. Alerts show here; nothing is emailed.
        </p>
        <form className="form tx-form" onSubmit={add} noValidate>
          <div className="form-grid">
            <Field id={`${id}-kind`} label="Alert when" error={d.kind}>
              <select id={`${id}-kind`} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                {KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </Field>
            {isPrice(form.kind) && (
              <Field id={`${id}-sym`} label="Holding" error={d.symbol}>
                <select id={`${id}-sym`} value={form.symbol} onChange={(e) => setForm({ ...form, symbol: e.target.value })}>
                  {p.holdings.map((h) => <option key={h.symbol} value={h.symbol}>{h.symbol} (now {f.money(h.price)})</option>)}
                </select>
              </Field>
            )}
            <Field id={`${id}-t`} label={unit} error={thresholdError}>
              <input id={`${id}-t`} type="number" inputMode="decimal" min="0" step="any" value={form.threshold}
                aria-invalid={!!thresholdError} onChange={(e) => setForm({ ...form, threshold: e.target.value })} />
            </Field>
          </div>
          <div><button className="btn primary" disabled={busy || !form.threshold}>Add alert</button></div>
        </form>
        {msg && <p className="ok-msg" role="status">{msg}</p>}
        {err && !Object.keys(d).length && <div className="banner" role="alert">{err.message}</div>}

        {!data ? <p className="muted">Loading alerts…</p> : data.rules.length === 0 ? (
          <div className="empty">
            <h3>No alerts yet</h3>
            <p className="muted">Add one above, for example a price you'd want to know about or a drawdown you'd want to act on.</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Alert</th><th className="r">Now</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {data.rules.map((r) => (
                  <tr key={r.id}>
                    <td>{describe(r, p)}</td>
                    <td className="r num">{current(r)}</td>
                    <td><Status r={r} /></td>
                    <td className="r">
                      <button className="btn small-btn danger" disabled={busy} onClick={() => remove(r)}
                        aria-label={`Delete alert: ${describe(r, p)}`}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {checked && <p className="muted small note">Last checked {new Date(checked).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.</p>}
          </div>
        )}
      </Card>

      {data?.events.length > 0 && (
        <Card title="History">
          <ul className="news">
            {data.events.map((e) => (
              <li key={e.id}>
                <span>{e.message}</span>
                <span className="muted small">
                  Logged {new Date(e.firedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                  {e.asOf && `, on prices as of ${f.date(e.asOf)}`}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  )
}
