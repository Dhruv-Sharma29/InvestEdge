// Small shared pieces and the API helper.
import * as f from './format.js'

export function Card({ title, aside, children, className = '' }) {
  return (
    <section className={`card ${className}`}>
      {(title || aside) && (
        <div className="card-head">
          <h2>{title}</h2>
          {aside}
        </div>
      )}
      {children}
    </section>
  )
}

export function Tile({ label, value, sub, tone }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className={`tile-value ${tone ?? ''}`}>{value}</div>
      {sub && <div className="tile-sub">{sub}</div>}
    </div>
  )
}

export const Signed = ({ v, fmt = f.signedMoney }) => <span className={`num ${f.tone(v)}`}>{fmt(v)}</span>

export const TYPE_LABEL = { BUY: 'Buy', SELL: 'Sell', DEPOSIT: 'Deposit', WITHDRAWAL: 'Withdrawal', DIVIDEND: 'Dividend', FEE: 'Fee', SPLIT: 'Split' }
export const TypePill = ({ type }) => <span className={`pill ${type.toLowerCase()}`}>{TYPE_LABEL[type] ?? type}</span>

/** JSON fetch. Throws an Error with .status and .details (field errors) on a non-2xx answer. */
export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  const data = text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null
  if (!res.ok) {
    // An expired session anywhere but the auth endpoints signs the app out (App listens).
    if (res.status === 401 && !url.includes('/auth/')) dispatchEvent(new Event('ie:signed-out'))
    const err = new Error(data?.error?.message || res.statusText)
    err.status = res.status
    err.details = data?.error?.details ?? {}
    throw err
  }
  return data
}

export function Field({ label, error, hint, children, id }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? <div className="field-error" id={`${id}-err`}>{error}</div> : hint && <div className="muted small">{hint}</div>}
    </div>
  )
}

export function ActivityTable({ rows }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr><th>Date</th><th>Type</th><th>Symbol</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Amount</th><th className="r">Realized</th></tr>
        </thead>
        <tbody>
          {rows.map((a, i) => (
            <tr key={i}>
              <td className="num">{f.date(a.date)}</td>
              <td><TypePill type={a.side} /></td>
              <td className="sym">{a.symbol || <span className="muted">—</span>}</td>
              <td className="r num">{a.qty == null ? <span className="muted">—</span> : a.side === 'SPLIT' ? f.ratio(a.qty) : f.qty(a.qty)}</td>
              <td className="r num">{a.price == null ? <span className="muted">—</span> : f.money(a.price)}</td>
              <td className="r num">{a.amount == null ? <span className="muted">—</span> : f.money(a.amount)}</td>
              <td className="r">{a.realized == null ? <span className="muted">—</span> : <Signed v={a.realized} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
