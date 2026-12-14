// Signed-in screens: sign in / register, the portfolio list, and a portfolio's transaction ledger.
import { useEffect, useId, useState } from 'react'
import * as f from './format.js'
import { api, Card, Field, TypePill, TYPE_LABEL } from './ui.jsx'

// ---------- auth ----------

export function AuthPage({ mode, onAuthed }) {
  const register = mode === 'register'
  const [form, setForm] = useState({ email: '', password: '' })
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const id = useId()

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    try {
      const { user } = await api('POST', `/api/v1/auth/${register ? 'register' : 'login'}`, form)
      onAuthed(user)
    } catch (e2) {
      setErr(e2)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth">
      <Card title={register ? 'Create an account' : 'Sign in'}>
        <form className="form" onSubmit={submit} noValidate>
          <Field id={`${id}-email`} label="Email" error={err?.details?.email}>
            <input id={`${id}-email`} type="email" autoComplete="email" required value={form.email}
              aria-invalid={!!err?.details?.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field id={`${id}-pw`} label="Password" error={err?.details?.password}
            hint={register ? 'At least 10 characters. A short phrase is easier to remember.' : null}>
            <input id={`${id}-pw`} type="password" autoComplete={register ? 'new-password' : 'current-password'} required
              minLength={register ? 10 : undefined} value={form.password}
              aria-invalid={!!err?.details?.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </Field>
          {err && !Object.keys(err.details ?? {}).length && <p className="field-error" role="alert">{err.message}</p>}
          <button className="btn primary" disabled={busy}>{busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}</button>
          {!register && <p className="muted small"><a className="link" href="#/forgot">Forgot your password?</a></p>}
          <p className="muted small">
            {register ? <>Already have an account? <a className="link" href="#/login">Sign in</a></>
              : <>New here? <a className="link" href="#/register">Create an account</a> or <a className="link" href="#/overview">browse the demo</a></>}
          </p>
        </form>
      </Card>
    </div>
  )
}

// ---------- email links: forgot password, reset, confirm email ----------

// One form posting to one endpoint, for the three pages a link from an email leads to.
function useSubmit(run) {
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null)
  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    try { setDone(await run()) } catch (e2) { setErr(e2) } finally { setBusy(false) }
  }
  return { err, busy, done, submit }
}
const FormError = ({ err }) => err && !Object.keys(err.details ?? {}).length && <p className="field-error" role="alert">{err.message}</p>

export function ForgotPage() {
  const [email, setEmail] = useState('')
  const id = useId()
  const { err, busy, done, submit } = useSubmit(() => api('POST', '/api/v1/auth/password-reset/request', { email }))
  return (
    <div className="auth">
      <Card title="Reset your password">
        {done ? <p className="ok-msg" role="status">{done.message}</p> : (
          <form className="form" onSubmit={submit} noValidate>
            <p className="muted small">We'll email you a link to choose a new password.</p>
            <Field id={`${id}-email`} label="Email" error={err?.details?.email}>
              <input id={`${id}-email`} type="email" autoComplete="email" required value={email}
                aria-invalid={!!err?.details?.email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <FormError err={err} />
            <button className="btn primary" disabled={busy}>{busy ? 'Please wait…' : 'Email me a link'}</button>
          </form>
        )}
        <p className="muted small"><a className="link" href="#/login">Back to sign in</a></p>
      </Card>
    </div>
  )
}

export function ResetPage({ token, onAuthed }) {
  const [password, setPassword] = useState('')
  const id = useId()
  const { err, busy, submit } = useSubmit(async () => {
    const { user } = await api('POST', '/api/v1/auth/password-reset', { token, password })
    onAuthed(user)
  })
  return (
    <div className="auth">
      <Card title="Choose a new password">
        <form className="form" onSubmit={submit} noValidate>
          <Field id={`${id}-pw`} label="New password" error={err?.details?.password}
            hint="At least 10 characters. This signs you out everywhere else.">
            <input id={`${id}-pw`} type="password" autoComplete="new-password" required minLength={10} value={password}
              aria-invalid={!!err?.details?.password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <FormError err={err} />
          <button className="btn primary" disabled={busy}>{busy ? 'Please wait…' : 'Set password and sign in'}</button>
          {err && !err.details?.password && <p className="muted small"><a className="link" href="#/forgot">Ask for a new link</a></p>}
        </form>
      </Card>
    </div>
  )
}

// A button, not an automatic request: mail scanners that open links can't confirm on the user's behalf.
export function VerifyPage({ token, onVerified }) {
  const { err, busy, done, submit } = useSubmit(async () => {
    await api('POST', '/api/v1/auth/verify-email', { token })
    onVerified()
    return true
  })
  return (
    <div className="auth">
      <Card title="Confirm your email">
        {done ? (
          <p className="ok-msg" role="status">Your email is confirmed. <a className="link" href="#/portfolios">Go to your portfolios</a></p>
        ) : (
          <form className="form" onSubmit={submit}>
            <FormError err={err} />
            <button className="btn primary" disabled={busy}>{busy ? 'Please wait…' : 'Confirm my email'}</button>
          </form>
        )}
      </Card>
    </div>
  )
}

export function VerifyBanner({ email }) {
  const [msg, setMsg] = useState(null)
  const send = async () => {
    try { setMsg((await api('POST', '/api/v1/auth/verify-email/send')).message) } catch (e) { setMsg(e.message) }
  }
  return (
    <div className="notice" role="status">
      Confirm your email: open the link we sent to {email}.{' '}
      {msg ?? <button className="link-btn" onClick={send}>Send it again</button>}
    </div>
  )
}

// ---------- portfolio list ----------

// Matches CURRENCIES in backend/src/market.ts.
const CURRENCIES = ['USD', 'INR', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'CHF', 'SGD']

export function PortfoliosPage({ portfolios, reload }) {
  const [name, setName] = useState('')
  const [baseCurrency, setBaseCurrency] = useState('USD')
  const [err, setErr] = useState(null)
  const [editing, setEditing] = useState(null) // { id, name }
  const id = useId()

  const run = async (fn) => {
    setErr(null)
    try { await fn(); await reload() } catch (e) { setErr(e) }
  }
  const create = (e) => {
    e.preventDefault()
    run(async () => { await api('POST', '/api/v1/portfolios', { name, baseCurrency }); setName('') })
  }
  const rename = (e) => {
    e.preventDefault()
    run(async () => { await api('PATCH', `/api/v1/portfolios/${editing.id}`, { name: editing.name }); setEditing(null) })
  }
  const remove = (p) => {
    if (confirm(`Delete "${p.name}" and all its transactions? This cannot be undone.`)) run(() => api('DELETE', `/api/v1/portfolios/${p.id}`))
  }

  return (
    <>
      <Card title="Your portfolios">
        {portfolios.length === 0 && <p className="muted">No portfolios yet. Create one below, then add transactions or import a CSV.</p>}
        {portfolios.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Name</th><th>Currency</th><th>Updated</th><th className="r"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {portfolios.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {editing?.id === p.id ? (
                        <form className="inline-form" onSubmit={rename}>
                          <input aria-label="Portfolio name" value={editing.name} maxLength={100} autoFocus
                            onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                          <button className="btn primary small-btn">Save</button>
                          <button type="button" className="btn small-btn" onClick={() => setEditing(null)}>Cancel</button>
                        </form>
                      ) : <a className="sym link-plain" href={`#/p/${p.id}/overview`}>{p.name}</a>}
                    </td>
                    <td className="muted">{p.baseCurrency}</td>
                    <td className="muted num">{f.date(p.updatedAt)}</td>
                    <td className="r row-actions">
                      <a className="btn small-btn" href={`#/p/${p.id}/transactions`}>Transactions</a>
                      <button className="btn small-btn" onClick={() => setEditing({ id: p.id, name: p.name })}>Rename</button>
                      <button className="btn small-btn danger" onClick={() => remove(p)}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {err && <p className="field-error" role="alert">{err.details?.name ?? err.message}</p>}
      </Card>
      <Card title="New portfolio">
        <form className="inline-form" onSubmit={create}>
          <label htmlFor={`${id}-name`} className="sr-only">Portfolio name</label>
          <input id={`${id}-name`} placeholder="e.g. Retirement" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          <label htmlFor={`${id}-cur`} className="sr-only">Base currency</label>
          <select id={`${id}-cur`} value={baseCurrency} onChange={(e) => setBaseCurrency(e.target.value)}>
            {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
          </select>
          <button className="btn primary" disabled={!name.trim()}>Create</button>
        </form>
        <p className="muted small">
          The base currency is what the portfolio is valued in, and what deposits and withdrawals are recorded in. It can't be
          changed later. Stocks priced in another currency are converted at each day's rate.
        </p>
      </Card>
    </>
  )
}

// Download everything, or delete the account (password again, so an unattended browser can't).
export function AccountCard({ onDeleted, guest }) {
  const [password, setPassword] = useState('')
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const id = useId()

  const remove = async (e) => {
    e.preventDefault()
    if (!confirm('Delete your account, every portfolio, transaction and snapshot? This cannot be undone.')) return
    setBusy(true)
    setErr(null)
    try {
      await api('DELETE', '/api/v1/auth/me', { password })
      onDeleted()
    } catch (e2) {
      setErr(e2)
      setBusy(false)
    }
  }

  return (
    <Card title="Your data">
      <p><a className="btn" href="/api/v1/auth/me/export" download>Download all my data (JSON)</a></p>
      <p className="muted small">Every portfolio with its transactions and saved snapshots, in one file.</p>
      {guest ? (
        <p className="muted small">This is a guest session: signing out deletes it. Create an account to keep a portfolio.</p>
      ) : (
        <form className="form danger-zone" onSubmit={remove} noValidate>
          <Field id={`${id}-pw`} label="Delete account: enter your password" error={err?.details?.password}>
            <input id={`${id}-pw`} type="password" autoComplete="current-password" value={password}
              aria-invalid={!!err?.details?.password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {err && !err.details?.password && <p className="field-error" role="alert">{err.message}</p>}
          <p><button className="btn danger" disabled={busy || !password}>{busy ? 'Deleting…' : 'Delete account'}</button></p>
        </form>
      )}
    </Card>
  )
}

// ---------- transactions ----------

const FIELDS = {
  BUY: ['symbol', 'quantity', 'price', 'fee'],
  SELL: ['symbol', 'quantity', 'price', 'fee'],
  DIVIDEND: ['symbol', 'amount'],
  DEPOSIT: ['amount'],
  WITHDRAWAL: ['amount'],
  FEE: ['amount'],
  SPLIT: ['symbol', 'quantity'],
}
const LABEL = { symbol: 'Symbol', quantity: 'Quantity', price: 'Price per share', fee: 'Broker fee', amount: 'Amount', note: 'Note' }
const today = () => new Date().toISOString().slice(0, 10)
const blank = { type: 'BUY', date: today(), symbol: '', quantity: '', price: '', fee: '', amount: '', note: '' }

const STOCK_TYPES = ['BUY', 'SELL', 'DIVIDEND', 'SPLIT']

function TxForm({ initial, onSave, onCancel, currency, currencies }) {
  const [t, setT] = useState(initial)
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const [hits, setHits] = useState([])
  const id = useId()
  const set = (k) => (e) => setT({ ...t, [k]: k === 'symbol' ? e.target.value.toUpperCase() : e.target.value })

  // Ticker suggestions as you type, from the market data provider (a native datalist, no widget).
  const hasSymbol = STOCK_TYPES.includes(t.type)
  useEffect(() => {
    const q = t.symbol.trim()
    if (!hasSymbol || !q) return setHits([])
    let alive = true
    const timer = setTimeout(() => {
      api('GET', `/api/v1/market/search?q=${encodeURIComponent(q)}`).then((r) => alive && setHits(r.results), () => {})
    }, 250)
    return () => { alive = false; clearTimeout(timer) }
  }, [t.symbol, hasSymbol])
  const picked = hits.find((h) => h.symbol === t.symbol)
  const stockCurrency = picked?.currency ?? currencies?.[t.symbol]
  const hint = (k) => {
    if (k === 'quantity' && t.type === 'SPLIT') return 'New shares per old share: 2 for a 2-for-1 split, 0.1 for 1-for-10'
    if (k === 'symbol') return picked ? `${picked.name} · ${picked.exchange ?? ''} · ${picked.currency}` : null
    if (k === 'price' || k === 'fee' || (k === 'amount' && t.type === 'DIVIDEND')) return stockCurrency ? `In ${stockCurrency}` : "In the stock's trading currency"
    if (k === 'amount') return currency ? `In ${currency}` : null
    return null
  }

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    const body = { type: t.type, date: t.date, note: t.note }
    for (const k of FIELDS[t.type]) body[k] = t[k]
    try { await onSave(body) } catch (e2) { setErr(e2) } finally { setBusy(false) }
  }
  const input = (k, props = {}) => (
    <Field key={k} id={`${id}-${k}`} label={k === 'quantity' && t.type === 'SPLIT' ? 'Ratio' : LABEL[k]} error={err?.details?.[k]} hint={hint(k)}>
      <input id={`${id}-${k}`} value={t[k] ?? ''} onChange={set(k)} aria-invalid={!!err?.details?.[k]} {...props} />
    </Field>
  )

  return (
    <form className="form tx-form" onSubmit={submit} noValidate>
      <div className="form-grid">
        <Field id={`${id}-type`} label="Type" error={err?.details?.type}>
          <select id={`${id}-type`} value={t.type} onChange={set('type')}>
            {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field id={`${id}-date`} label="Date" error={err?.details?.date}>
          <input id={`${id}-date`} type="date" max={today()} value={t.date} onChange={set('date')} aria-invalid={!!err?.details?.date} />
        </Field>
        {FIELDS[t.type].map((k) => input(k, k === 'symbol'
          ? { placeholder: 'AAPL', autoCapitalize: 'characters', spellCheck: false, maxLength: 12, list: `${id}-symbols`, autoComplete: 'off' }
          : { inputMode: 'decimal', placeholder: k === 'fee' ? '0' : '' }))}
      </div>
      <datalist id={`${id}-symbols`}>
        {hits.map((h) => <option key={h.symbol} value={h.symbol}>{`${h.name} · ${h.exchange ?? ''} · ${h.currency}`}</option>)}
      </datalist>
      {input('note', { maxLength: 500, placeholder: 'Optional' })}
      {err && !Object.keys(err.details ?? {}).length && <p className="field-error" role="alert">{err.message}</p>}
      <div className="row-actions">
        <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

function ImportPanel({ pid, onDone, onCancel }) {
  const [csv, setCsv] = useState('')
  const [preview, setPreview] = useState(null)
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const id = useId()
  const url = `/api/v1/portfolios/${pid}/transactions/import`

  const go = async (commit) => {
    setBusy(true)
    setErr(null)
    try {
      const r = await api('POST', url, { csv, commit })
      if (commit) onDone(r.inserted)
      else setPreview(r)
    } catch (e) {
      setErr(e)
    } finally {
      setBusy(false)
    }
  }
  const s = preview?.summary
  const shown = preview?.rows.filter((r) => r.status !== 'ok').slice(0, 200) ?? []

  return (
    <div className="form">
      <p className="muted small">
        Columns: <code>date,type,symbol,quantity,price,fee,amount,note</code>. Only <code>date</code> and <code>type</code> are
        required in the header; leave cells empty when a type doesn't use them. Rows that match an existing transaction are skipped.
      </p>
      <Field id={`${id}-file`} label="CSV file">
        <input id={`${id}-file`} type="file" accept=".csv,text/csv"
          onChange={async (e) => { const file = e.target.files[0]; if (file) { setCsv(await file.text()); setPreview(null) } }} />
      </Field>
      <Field id={`${id}-csv`} label="…or paste it" error={err?.details?.csv}>
        <textarea id={`${id}-csv`} rows={6} spellCheck={false} value={csv} placeholder={'date,type,symbol,quantity,price,fee,amount\n2026-01-05,BUY,AAPL,10,200,1,'}
          onChange={(e) => { setCsv(e.target.value); setPreview(null) }} />
      </Field>
      {err && !err.details?.csv && <p className="field-error" role="alert">{err.message}</p>}
      {s && (
        <div aria-live="polite">
          <p><strong>{s.ok}</strong> to import · <strong>{s.duplicates}</strong> duplicates skipped · <strong className={s.errors ? 'down' : ''}>{s.errors}</strong> with errors</p>
          {shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Line</th><th>Status</th><th>Details</th></tr></thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.line}>
                      <td className="num">{r.line}</td>
                      <td className={r.status === 'error' ? 'down' : 'muted'}>{r.status === 'error' ? 'Error' : 'Duplicate'}</td>
                      <td className="wrap">{r.errors ? Object.entries(r.errors).map(([k, v]) => `${k}: ${v}`).join(' · ') : `${r.transaction.type} ${r.transaction.symbol ?? ''} on ${r.transaction.date}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <div className="row-actions">
        <button className="btn" disabled={busy || !csv.trim()} onClick={() => go(false)}>Preview</button>
        <button className="btn primary" disabled={busy || !s || s.errors > 0 || s.ok === 0} onClick={() => go(true)}>
          {s?.errors ? 'Fix the errors to import' : `Import ${s?.ok ? `${s.ok} transaction${s.ok === 1 ? '' : 's'}` : ''}`}
        </button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}

const dec = (v, fmt) => (v == null ? <span className="muted">—</span> : fmt(Number(v)))

export function TransactionsView({ pid, onChanged, currency }) {
  const [list, setList] = useState(null)
  const [currencies, setCurrencies] = useState({})
  const [mode, setMode] = useState(null) // 'add' | 'import' | { edit: tx }
  const [msg, setMsg] = useState(null)
  const base = `/api/v1/portfolios/${pid}/transactions`

  const load = () => api('GET', base).then((r) => { setList(r.transactions); setCurrencies(r.currencies ?? {}) }, (e) => setMsg({ error: e.message }))
  // Trades and dividends are in the stock's currency; cash movements in the base currency.
  const m = (t) => (v) => f.moneyIn(v, STOCK_TYPES.includes(t.type) ? currencies[t.symbol] : currency)
  useEffect(() => { setList(null); setMode(null); load() }, [pid])

  const changed = async (text) => {
    setMode(null)
    setMsg(text ? { ok: text } : null)
    await load()
    onChanged()
  }
  const remove = async (t) => {
    if (!confirm(`Delete this ${TYPE_LABEL[t.type].toLowerCase()} on ${f.date(t.date)}?`)) return
    try { await api('DELETE', `${base}/${t.id}`); changed('Transaction deleted.') } catch (e) { setMsg({ error: e.message }) }
  }

  return (
    <>
      <Card
        title="Transactions"
        aside={
          <div className="row-actions">
            <button className="btn primary" onClick={() => { setMode('add'); setMsg(null) }}>Add transaction</button>
            <button className="btn" onClick={() => { setMode('import'); setMsg(null) }}>Import CSV</button>
            <a className="btn" href={`${base}/export`} download>Export CSV</a>
          </div>
        }
      >
        {msg?.error && <div className="banner" role="alert">{msg.error}</div>}
        {msg?.ok && <p className="ok-msg" role="status">{msg.ok}</p>}
        {mode === 'add' && <TxForm key="add" initial={blank} currency={currency} currencies={currencies} onCancel={() => setMode(null)}
          onSave={async (body) => { await api('POST', base, body); await changed('Transaction added.') }} />}
        {mode?.edit && <TxForm key={`edit-${mode.edit.id}`} currency={currency} currencies={currencies} initial={{ ...blank, ...Object.fromEntries(Object.entries(mode.edit).map(([k, v]) => [k, v ?? ''])) }}
          onCancel={() => setMode(null)}
          onSave={async (body) => { await api('PUT', `${base}/${mode.edit.id}`, body); await changed('Transaction updated.') }} />}
        {mode === 'import' && <ImportPanel pid={pid} onCancel={() => setMode(null)}
          onDone={(n) => changed(`Imported ${n} transaction${n === 1 ? '' : 's'}.`)} />}

        {!list && !msg?.error && <p className="muted">Loading…</p>}
        {list?.length === 0 && !mode && (
          <div className="empty">
            <h3>No transactions yet</h3>
            <p className="muted">Add a deposit and your first buy, or import a CSV from your broker. Buys without a recorded deposit are treated as funded by one.</p>
          </div>
        )}
        {list?.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Date</th><th>Type</th><th>Symbol</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Fee</th><th className="r">Amount</th><th>Note</th><th className="r"><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {list.map((t) => (
                  <tr key={t.id}>
                    <td className="num">{f.date(t.date)}</td>
                    <td><TypePill type={t.type} /></td>
                    <td className="sym">{t.symbol ?? <span className="muted">—</span>}</td>
                    <td className="r num">{dec(t.quantity, t.type === 'SPLIT' ? f.ratio : f.qty)}</td>
                    <td className="r num">{dec(t.price, m(t))}</td>
                    <td className="r num">{t.fee === '0' ? <span className="muted">—</span> : dec(t.fee, m(t))}</td>
                    <td className="r num">{dec(t.amount ?? (t.price && String(Number(t.quantity) * Number(t.price))), m(t))}</td>
                    <td className="muted ellipsis note-cell" title={t.note ?? ''}>{t.note}</td>
                    <td className="r row-actions">
                      <button className="btn small-btn" onClick={() => { setMode({ edit: t }); setMsg(null) }} aria-label={`Edit ${TYPE_LABEL[t.type]} on ${t.date}`}>Edit</button>
                      <button className="btn small-btn danger" onClick={() => remove(t)} aria-label={`Delete ${TYPE_LABEL[t.type]} on ${t.date}`}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  )
}

// ---------- snapshots ----------

// Saved analytics. Each keeps the exact engine input, so Verify can re-run it and confirm the
// saved numbers still come out the same.
export function SnapshotsView({ pid }) {
  const [list, setList] = useState(null)
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState(null)
  const [checks, setChecks] = useState({}) // id -> verify result
  const [busy, setBusy] = useState(false)
  const id = useId()
  const base = `/api/v1/portfolios/${pid}/snapshots`

  const load = () => api('GET', base).then((r) => setList(r.snapshots), (e) => setMsg({ error: e.message }))
  useEffect(() => { setList(null); setChecks({}); load() }, [pid])

  const act = async (fn, ok) => {
    setBusy(true)
    setMsg(null)
    try {
      await fn()
      if (ok) { setMsg({ ok }); await load() } // save and delete change the list; verify doesn't
    } catch (e) { setMsg({ error: e.message }) } finally { setBusy(false) }
  }
  const save = (e) => {
    e.preventDefault()
    act(async () => { await api('POST', base, { note }); setNote('') }, 'Snapshot saved.')
  }
  const verify = (s) => act(async () => {
    const r = await api('POST', `${base}/${s.id}/verify`)
    setChecks((c) => ({ ...c, [s.id]: r }))
  })
  const remove = (s) => {
    if (confirm(`Delete the snapshot from ${f.date(s.createdAt)}? This cannot be undone.`)) act(() => api('DELETE', `${base}/${s.id}`), 'Snapshot deleted.')
  }

  return (
    <Card title="Snapshots">
      <p className="muted small">
        A snapshot saves today's analytics together with the exact prices and transactions behind them. Verify re-runs
        the engine on that saved input; the numbers must come out identical.
      </p>
      <form className="inline-form" onSubmit={save}>
        <label htmlFor={`${id}-note`} className="sr-only">Note</label>
        <input id={`${id}-note`} placeholder="Note, e.g. Year end" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        <button className="btn primary" disabled={busy}>Save snapshot</button>
      </form>
      {msg?.error && <div className="banner" role="alert">{msg.error}</div>}
      {msg?.ok && <p className="ok-msg" role="status">{msg.ok}</p>}
      {!list && !msg?.error && <p className="muted">Loading…</p>}
      {list?.length === 0 && <p className="muted">No snapshots yet.</p>}
      {list?.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Saved</th><th>Note</th><th>Prices as of</th><th className="r">Value</th><th>Engine</th><th>Check</th><th className="r"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {list.map((s) => {
                const c = checks[s.id]
                return (
                  <tr key={s.id}>
                    <td className="num">{new Date(s.createdAt).toLocaleString()}</td>
                    <td className="ellipsis note-cell" title={s.note ?? ''}>{s.note ?? <span className="muted">—</span>}</td>
                    <td className="num">{f.date(s.asOf)}</td>
                    <td className="r num">{f.moneyIn(s.value, s.baseCurrency)}</td>
                    <td className="muted" title={`Input SHA-256 ${s.inputSha256}`}>{s.engineVersion}</td>
                    <td aria-live="polite">
                      {!c ? <span className="muted">—</span>
                        : c.match ? <span className="up">Matches</span>
                          : <span className="down" title={c.differences.join(', ')}>Differs ({c.differences.length}{c.differences.length === 20 ? '+' : ''} values)</span>}
                    </td>
                    <td className="r row-actions">
                      <button className="btn small-btn" disabled={busy} onClick={() => verify(s)}>Verify</button>
                      <a className="btn small-btn" href={`${base}/${s.id}/input`} download>Input</a>
                      <button className="btn small-btn danger" disabled={busy} onClick={() => remove(s)}>Delete</button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
