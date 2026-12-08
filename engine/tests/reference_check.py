"""Independent reference implementation of the engine's numbers, in plain Python.

Shares no code with the C++ engine. Re-derives the portfolio from the same input
and fails if any metric differs by more than 1e-9 (relative).

Usage: python3 reference_check.py <engine-input.csv> <engine-output.json>
The fixture tests/fixtures/sample_input.csv is the demo book with simulated prices
frozen at 2026-12-07 (backend/market.js demoCloses), so the check is reproducible.
"""
import json
import math
import statistics as st
import sys
from collections import defaultdict, deque


def parse(path):
    sections, current, header = defaultdict(list), None, False
    for line in open(path, encoding="utf-8"):
        line = line.rstrip("\r\n")
        if not line:
            continue
        if line.startswith("#"):
            current, header = line[1:], True
            continue
        if header:
            header = False
            continue
        sections[current].append(line.split(","))
    return sections


def main(inp, out):
    s = parse(inp)
    report = json.load(open(out, encoding="utf-8"))

    trades = sorted(
        ((d, sym, side, float(q), float(p)) for d, sym, side, q, p in s["trades"]),
        key=lambda t: t[0],  # sorted() is stable, same as the engine
    )
    raw = defaultdict(dict)
    for d, sym, c in s["prices"]:
        raw[sym][d] = float(c)
    dates = sorted({d for d, _, _ in s["prices"]})

    closes = {}
    for sym, by in raw.items():
        col, last = [], None
        for d in dates:
            last = by.get(d, last)
            col.append(last)
        first = next(x for x in col if x is not None)
        closes[sym] = [first if x is None else x for x in col]

    # Replay: quantities, FIFO lots, cash-flow-free daily returns.
    qty, lots, realized = defaultdict(float), defaultdict(deque), 0.0
    rets, ret_idx, ti = [], [], 0
    for i, d in enumerate(dates):
        if i:
            base = sum(q * closes[k][i - 1] for k, q in qty.items())
            gain = sum(q * (closes[k][i] - closes[k][i - 1]) for k, q in qty.items())
            if base > 0:
                rets.append(gain / base)
                ret_idx.append(i)
        while ti < len(trades) and trades[ti][0] <= d:
            _, sym, side, q, p = trades[ti]
            ti += 1
            if side == "BUY":
                qty[sym] += q
                lots[sym].append([q, p])
            else:
                qty[sym] -= q
                left, cost = q, 0.0
                while left > 1e-9:
                    take = min(left, lots[sym][0][0])
                    cost += take * lots[sym][0][1]
                    lots[sym][0][0] -= take
                    left -= take
                    if lots[sym][0][0] <= 1e-9:
                        lots[sym].popleft()
                realized += q * p - cost

    last = len(dates) - 1
    value = sum(q * closes[k][last] for k, q in qty.items())

    n = len(rets)
    sd = st.stdev(rets)
    srt = sorted(rets)
    k = int(0.05 * (n - 1))
    index, peak, mdd = 1.0, 1.0, 0.0
    for r in rets:
        index *= 1 + r
        peak = max(peak, index)
        mdd = min(mdd, index / peak - 1)
    downside = math.sqrt(sum(r * r for r in rets if r < 0) / n)

    bsym = s["benchmark"][0][0]
    bench = [closes[bsym][i] / closes[bsym][i - 1] - 1 for i in ret_idx]
    cov = st.covariance(rets, bench)
    beta = cov / st.variance(bench)
    active = [p - b for p, b in zip(rets, bench)]
    te = st.stdev(active) * math.sqrt(252)

    expected = {
        "totals.value": value,
        "totals.realized": realized,
        "risk.annVol": sd * math.sqrt(252),
        "risk.sharpe": st.mean(rets) / sd * math.sqrt(252),
        "risk.maxDrawdown": mdd,
        "risk.var95": -srt[k],
        "risk.es95": -st.mean(srt[: k + 1]),
        "risk.sortino": st.mean(rets) / downside * math.sqrt(252),
        "risk.totalReturn": index - 1,
        "benchmark.beta": beta,
        "benchmark.alpha": (st.mean(rets) - beta * st.mean(bench)) * 252,
        "benchmark.correlation": st.correlation(rets, bench),
        "benchmark.trackingError": te,
        "benchmark.infoRatio": st.mean(active) * 252 / te,
    }

    failures = 0
    for key, want in expected.items():
        group, name = key.split(".")
        got = report[group][name]
        ok = math.isclose(got, want, rel_tol=1e-9, abs_tol=1e-12)
        failures += not ok
        print(f"{'ok  ' if ok else 'FAIL'} {key:<26} engine={got:<22.12g} reference={want:.12g}")
    print(f"{len(expected) - failures}/{len(expected)} metrics match")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2]))
