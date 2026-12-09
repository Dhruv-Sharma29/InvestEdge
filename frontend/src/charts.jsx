// Hand-rolled SVG charts. Small on purpose: three chart forms don't justify a chart library.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { dateShort, monthLabel } from './format.js'

// Validated categorical order on the white sheet (dataviz validator, light mode, adjacent pairs).
// Slot 1 is the ink-blue accent. Slots are assigned in this order, never cycled.
export const SLOTS = ['#2747a8', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647']
export const GRAPHITE = '#8a94a6' // neutral comparison line: benchmark, contributions, outer percentiles
// What each recurring measure is drawn in, so the same measure looks the same on every view.
export const C = { value: SLOTS[0], cost: GRAPHITE, drawdown: '#b3261e', weight: SLOTS[0], risk: SLOTS[1], cash: '#b4bdcb' }

// White text on dark fills, ink on light ones (relative luminance of a #rrggbb color).
const onFill = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.25 ? '#1b2a4a' : '#fff'
}

function useWidth() {
  const ref = useRef(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    setWidth(ref.current.getBoundingClientRect().width) // measure now; don't wait for the first observer callback
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

function niceTicks(lo, hi, count = 4) {
  if (lo === hi) { lo -= 1; hi += 1 }
  const raw = (hi - lo) / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)
  const ticks = []
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(+v.toFixed(10))
  if (ticks.at(-1) < hi) ticks.push(ticks.at(-1) + step)
  return ticks
}

/**
 * Line / area chart with a snapping crosshair. Arrow keys move the crosshair when focused.
 * series: [{ key, label, color, area?, width?, dash? }]. The x axis is data[].date unless xKey and xFormat say otherwise.
 * gap: shade between the first two series. end: { value, sub } labels the first series' last point.
 */
export function LineChart({ data, series, height = 260, yFormat, tipFormat = yFormat, zeroBased = false, label, xKey = 'date', xFormat, gap, end }) {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState(null)
  useEffect(() => setHover(null), [data])

  const pad = { t: 12, r: end ? 128 : 12, b: 28, l: 64 }
  const w = Math.max(width - pad.l - pad.r, 10)
  const h = height - pad.t - pad.b
  const n = data.length
  const vals = data.flatMap((d) => series.map((s) => d[s.key])).filter(Number.isFinite)
  let lo = Math.min(...vals)
  let hi = Math.max(...vals)
  if (zeroBased) { lo = Math.min(lo, 0); hi = Math.max(hi, 0) }
  const ticks = niceTicks(lo, hi)
  lo = ticks[0]
  hi = ticks.at(-1)
  const x = (i) => pad.l + (n < 2 ? w / 2 : (i / (n - 1)) * w)
  const y = (v) => pad.t + h - ((v - lo) / (hi - lo)) * h
  const base = y(zeroBased ? 0 : lo)

  const span = !xFormat && n > 1 ? (Date.parse(data[n - 1].date) - Date.parse(data[0].date)) / 86_400_000 : 0
  const xFmt = xFormat ?? (span > 120 ? monthLabel : dateShort)
  const xTicks = n > 1 ? [...new Set([0, 1, 2, 3, 4].map((k) => Math.round((k / 4) * (n - 1))))] : [0]

  const pick = (clientX) => {
    const box = ref.current.getBoundingClientRect()
    const i = Math.round(((clientX - box.left - pad.l) / w) * (n - 1))
    setHover(Math.max(0, Math.min(n - 1, i)))
  }
  const onKey = (e) => {
    const step = e.shiftKey ? 10 : 1
    if (e.key === 'ArrowLeft') setHover((i) => Math.max(0, (i ?? n - 1) - step))
    else if (e.key === 'ArrowRight') setHover((i) => Math.min(n - 1, (i ?? n - 1) + step))
    else if (e.key === 'Escape') setHover(null)
    else return
    e.preventDefault()
  }

  const d = hover != null ? data[hover] : null
  const tipLeft = hover != null && x(hover) > pad.l + w / 2

  return (
    <div className="chart" ref={ref} style={{ height }}>
      {width > 0 && n > 0 && (
        <svg
          width={width} height={height} role="img" aria-label={label} tabIndex={0}
          onPointerMove={(e) => pick(e.clientX)} onPointerLeave={() => setHover(null)}
          onKeyDown={onKey} onFocus={() => setHover(n - 1)} onBlur={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid" x1={pad.l} x2={pad.l + w} y1={y(t)} y2={y(t)} />
              <text className="tick" x={pad.l - 10} y={y(t)} dy="0.32em" textAnchor="end">{yFormat(t)}</text>
            </g>
          ))}
          {xTicks.map((i) => (
            <text key={i} className="tick" x={x(i)} y={height - 8}
              textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>{xFmt(data[i][xKey])}</text>
          ))}
          {gap && series.length > 1 && (
            <path fill={series[0].color} opacity={0.1} d={
              data.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[series[0].key]).toFixed(1)}`).join('') +
              data.map((p, i) => `L${x(i).toFixed(1)},${y(p[series[1].key]).toFixed(1)}`).reverse().join('') + 'Z'} />
          )}
          {series.map((s) => {
            const line = data.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[s.key]).toFixed(1)}`).join('')
            return (
              <g key={s.key}>
                {s.area && <path d={`${line}L${x(n - 1)},${base}L${x(0)},${base}Z`} fill={s.color} opacity={0.12} />}
                <path d={line} fill="none" stroke={s.color} strokeWidth={s.width ?? 2} strokeLinejoin="round" strokeLinecap="round"
                  strokeDasharray={s.dash ? '4 4' : undefined} />
              </g>
            )
          })}
          {end && hover == null && (
            <g>
              <circle cx={x(n - 1)} cy={y(data[n - 1][series[0].key])} r={4} fill={series[0].color} className="ring" />
              <text className="end-value" x={x(n - 1) + 12} y={y(data[n - 1][series[0].key])} dy="0.32em">{end.value}</text>
              {end.sub && <text className="end-sub" x={x(n - 1) + 12} y={y(data[n - 1][series[0].key]) + 20} dy="0.32em">{end.sub}</text>}
            </g>
          )}
          {d && (
            <g>
              <line className="crosshair" x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + h} />
              {series.map((s) => (
                <circle key={s.key} cx={x(hover)} cy={y(d[s.key])} r={4} fill={s.color} className="ring" />
              ))}
            </g>
          )}
        </svg>
      )}
      {d && (
        <div className="tip" style={{ top: pad.t, ...(tipLeft ? { right: width - x(hover) + 12 } : { left: x(hover) + 12 }) }}>
          <div className="tip-date">{xFormat ? xFormat(d[xKey]) : dateShort(d.date)}</div>
          {series.map((s) => (
            <div key={s.key} className="tip-row">
              <span className={`key-line${s.dash ? ' key-dash' : ''}`} style={{ background: s.color }} />
              <strong>{tipFormat(d[s.key])}</strong>
              <span className="muted">{s.label}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** A line through `line` points plus labeled markers, on two value axes. Points: { x, y }. */
export function Scatter({ line, marks, height = 260, xFormat, yFormat, xLabel, yLabel, label }) {
  const [ref, width] = useWidth()
  const pad = { t: 12, r: 16, b: 44, l: 64 }
  const w = Math.max(width - pad.l - pad.r, 10)
  const h = height - pad.t - pad.b
  const all = [...line, ...marks]
  const xt = niceTicks(Math.min(...all.map((p) => p.x)), Math.max(...all.map((p) => p.x)))
  const yt = niceTicks(Math.min(...all.map((p) => p.y)), Math.max(...all.map((p) => p.y)))
  const x = (v) => pad.l + ((v - xt[0]) / (xt.at(-1) - xt[0])) * w
  const y = (v) => pad.t + h - ((v - yt[0]) / (yt.at(-1) - yt[0])) * h
  return (
    <div className="chart" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={label}>
          {yt.map((t) => (
            <g key={t}>
              <line className="grid" x1={pad.l} x2={pad.l + w} y1={y(t)} y2={y(t)} />
              <text className="tick" x={pad.l - 10} y={y(t)} dy="0.32em" textAnchor="end">{yFormat(t)}</text>
            </g>
          ))}
          {xt.map((t) => <text key={t} className="tick" x={x(t)} y={pad.t + h + 16} textAnchor="middle">{xFormat(t)}</text>)}
          <text className="tick" x={pad.l + w / 2} y={height - 4} textAnchor="middle">{xLabel}</text>
          <text className="tick" transform={`translate(12 ${pad.t + h / 2}) rotate(-90)`} textAnchor="middle">{yLabel}</text>
          <path d={line.map((p, i) => `${i ? 'L' : 'M'}${x(p.x).toFixed(1)},${y(p.y).toFixed(1)}`).join('')}
            fill="none" stroke={GRAPHITE} strokeWidth={2} strokeLinejoin="round" />
          {marks.map((m) => (
            <circle key={m.label} cx={x(m.x)} cy={y(m.y)} r={5} fill={m.color} className="ring">
              <title>{`${m.label}: ${yFormat(m.y)} at ${xFormat(m.x)}`}</title>
            </circle>
          ))}
        </svg>
      )}
    </div>
  )
}

export function Sparkline({ values, width = 96, height = 28 }) {
  if (values.length < 2) return null
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  const pt = (v, i) => [
    2 + (i / (values.length - 1)) * (width - 6),
    2 + (height - 4) - ((v - lo) / (hi - lo || 1)) * (height - 4),
  ]
  const pts = values.map(pt)
  const [ex, ey] = pts.at(-1)
  return (
    <svg width={width} height={height} aria-hidden="true" className="spark">
      <polyline points={pts.map((p) => p.join(',')).join(' ')} fill="none" strokeWidth={1.5} strokeLinejoin="round" />
      <circle cx={ex} cy={ey} r={2.5} />
    </svg>
  )
}

/** One whole split into parts: tall segmented bar, 2px gaps, labels only where they fit. */
export function SegmentedBar({ parts, format }) {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState(null)
  const total = parts.reduce((a, p) => a + p.value, 0) || 1
  const usable = Math.max(width - 2 * (parts.length - 1), 0)
  return (
    <div className="segbar" ref={ref} onPointerLeave={() => setHover(null)}>
      {parts.map((p, i) => {
        const pw = (p.value / total) * usable
        const text = format(p.value / total)
        return (
          <div
            key={p.label} className="seg" tabIndex={0}
            style={{ width: pw, background: p.color, color: onFill(p.color) }}
            aria-label={`${p.label}: ${text}`}
            onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
          >
            {pw > text.length * 7 + 16 && <span>{text}</span>}
          </div>
        )
      })}
      {hover != null && (
        <div className="tip tip-above" style={{ left: Math.min(width - 160, Math.max(0,
          parts.slice(0, hover).reduce((a, p) => a + (p.value / total) * usable + 2, 0))) }}>
          <div className="tip-row">
            <span className="key-line" style={{ background: parts[hover].color }} />
            <strong>{format(parts[hover].value / total)}</strong>
            <span className="muted">{parts[hover].label}</span>
          </div>
        </div>
      )}
    </div>
  )
}

/** Rows of paired horizontal bars sharing one scale (e.g. weight vs share of risk). */
export function PairedBars({ rows, keys, format }) {
  const max = Math.max(...rows.flatMap((r) => keys.map((k) => r[k.key])), 0.0001)
  return (
    <div className="pairs">
      {rows.map((r) => (
        <div className="pair-row" key={r.label}>
          <div className="pair-label">{r.label}</div>
          <div className="pair-bars">
            {keys.map((k) => (
              <div className="pair-line" key={k.key} title={`${k.label}: ${format(r[k.key])}`}>
                <div className="bar" style={{ width: `calc((100% - 64px) * ${Math.max(r[k.key], 0) / max})`, background: k.color }} />
                <span className="bar-value">{format(r[k.key])}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

export function Legend({ items, kind = 'line' }) {
  return (
    <div className="legend">
      {items.map((it) => (
        <span key={it.label}>
          <span className={(it.kind ?? kind) === 'line' ? `key-line${it.dash ? ' key-dash' : ''}` : 'key-rect'} style={{ background: it.color, height: it.width }} />
          {it.label}
        </span>
      ))}
    </div>
  )
}
