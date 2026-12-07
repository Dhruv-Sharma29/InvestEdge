const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const compact = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 })
const num = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 })

export const money = (v) => usd.format(v)
export const money0 = (v) => usd0.format(v)
export const moneyCompact = (v) => compact.format(v)
export const qty = (v) => num.format(v)

export const signedMoney = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + usd.format(Math.abs(v))
export const pct = (v, digits = 2) => `${(v * 100).toFixed(digits)}%`
export const signedPct = (v, digits = 2) => (v > 0 ? '+' : v < 0 ? '−' : '') + pct(Math.abs(v), digits)

export const tone = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat')

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const dayShort = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const month = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })
export const date = (iso) => day.format(new Date(iso))
export const dateShort = (iso) => dayShort.format(new Date(iso))
export const monthLabel = (iso) => month.format(new Date(iso))
