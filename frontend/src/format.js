// Money is shown in the open portfolio's base currency; App sets it before each render.
let current = 'USD'
export const setCurrency = (c) => { current = c || 'USD' }
const formats = new Map()
const fmt = (currency, opts = {}) => {
  const key = currency + JSON.stringify(opts)
  if (!formats.has(key)) formats.set(key, new Intl.NumberFormat('en-US', { style: 'currency', currency, ...opts }))
  return formats.get(key)
}
const num = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 })

export const money = (v) => fmt(current).format(v)
export const money0 = (v) => fmt(current, { maximumFractionDigits: 0 }).format(v)
export const moneyCompact = (v) => fmt(current, { notation: 'compact', maximumFractionDigits: 1 }).format(v)
/** In a given currency, e.g. a trade price in the stock's own currency. */
export const moneyIn = (v, currency) => fmt(currency || current).format(v)
export const qty = (v) => num.format(v)

export const signedMoney = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + money(Math.abs(v))
export const pct = (v, digits = 2) => `${(v * 100).toFixed(digits)}%`
export const signedPct = (v, digits = 2) => (v > 0 ? '+' : v < 0 ? '−' : '') + pct(Math.abs(v), digits)

export const tone = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat')

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const dayShort = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const month = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })
export const date = (iso) => day.format(new Date(iso))
export const dateShort = (iso) => dayShort.format(new Date(iso))
export const monthLabel = (iso) => month.format(new Date(iso))
// A split ratio (new shares per old share) as people say it: 2 -> "2-for-1", 0.1 -> "1-for-10".
export const ratio = (q) => (q >= 1 ? `${+q.toFixed(4)}-for-1` : `1-for-${+(1 / q).toFixed(4)}`)
