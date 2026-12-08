"""Independent reference implementation of the engine's numbers, in plain Python.

Shares no code with the C++ engine. Re-derives the portfolio, cash ledger included, from the same input
and fails if any metric differs by more than 1e-9 (relative).

Usage: python3 reference_check.py <engine-input.csv> <engine-output.json>
The fixture tests/fixtures/sample_input.csv is the demo book with simulated prices
frozen at 2026-12-07 (backend/src/market.ts demoCloses), so the check is reproducible.
"""
import json
import math
import statistics as st
import sys
from datetime import date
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

    trades = [(d, sym, side, float(q), float(p), float(rest[0]) if rest else 0.0)
              for d, sym, side, q, p, *rest in s["trades"]]
    cash = [(d, kind, sym, float(a)) for d, kind, sym, a in s["cash"]]
    # One event list in date order; trades keep their order (the engine's sort is stable too).
    events = sorted([("T", t) for t in trades] + [("C", c) for c in cash], key=lambda e: e[1][0])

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

    # Replay. Value includes cash; a day ending overdrawn is topped up by an implied deposit.
    qty, lots = defaultdict(float), defaultdict(deque)
    state = {"cash": 0.0, "realized": 0.0, "dividends": 0.0, "fees": 0.0, "auto": 0.0, "out": 0.0}

    def apply(event):
        """Returns the external flow (deposits minus withdrawals) of one event."""
        kind, e = event
        if kind == "T":
            _, sym, side, q, p, fee = e
            state["fees"] += fee
            if side == "BUY":
                qty[sym] += q
                lots[sym].append([q, (q * p + fee) / q])
                state["cash"] -= q * p + fee
                return 0.0
            qty[sym] -= q
            left, cost = q, 0.0
            while left > 1e-9:
                take = min(left, lots[sym][0][0])
                cost += take * lots[sym][0][1]
                lots[sym][0][0] -= take
                left -= take
                if lots[sym][0][0] <= 1e-9:
                    lots[sym].popleft()
            state["realized"] += q * p - fee - cost
            state["cash"] += q * p - fee
            return 0.0
        _, what, _, amount = e
        if what == "DEPOSIT":
            state["cash"] += amount
            return amount
        if what == "WITHDRAWAL":  # taken from cash after the day's overdraft is funded
            state["out"] += amount
            return -amount
        if what == "DIVIDEND":
            state["cash"] += amount
            state["dividends"] += amount
        else:
            state["cash"] -= amount
            state["fees"] += amount
        return 0.0

    def overdraft():
        short = max(0.0, -state["cash"])
        state["cash"], state["auto"] = state["cash"] + short, state["auto"] + short
        state["cash"] -= state["out"]
        assert state["cash"] > -1e-6, "withdrawal exceeds cash"
        state["cash"], state["out"] = max(state["cash"], 0.0), 0.0
        return short

    def holdings(i):
        return sum(q * closes[k][i] for k, q in qty.items())

    # Daily return chains the market move on yesterday's holdings with today's events on the new base.
    rets, ret_idx, flows, ei, prev, day_change = [], [], [0.0] * len(dates), 0, 0.0, 0.0
    for i, d in enumerate(dates):
        pre = holdings(i) + state["cash"]
        f = 0.0
        while ei < len(events) and events[ei][1][0] <= d:
            f += apply(events[ei])
            ei += 1
        f += overdraft()
        flows[i] = f
        v = holdings(i) + state["cash"]
        if i and prev > 1e-6:
            r2 = v / (pre + f) - 1 if pre + f > 1e-6 else 0.0
            rets.append((pre / prev) * (1 + r2) - 1)
            ret_idx.append(i)
            day_change = v - f - prev
        prev = v
    tail = sum(apply(e) for e in events[ei:])
    flows[-1] += tail + overdraft()

    last = len(dates) - 1
    value = sum(q * closes[k][last] for k, q in qty.items()) + state["cash"]

    # Money-weighted return: rate per span that grows every flow to the final value, by bisection
    # on a different bracket than the engine's; then annualized because the span exceeds a year.
    day = [date.fromisoformat(d).toordinal() for d in dates]
    pts = [(day[i], f) for i, f in enumerate(flows) if f != 0 or i == last]
    span = pts[-1][0] - pts[0][0]

    def fv_gap(g):
        return sum(f * (1 + g) ** ((pts[-1][0] - t) / span) for t, f in pts) - value

    lo, hi = -0.99, 50.0
    for _ in range(300):
        mid = (lo + hi) / 2
        if (fv_gap(mid) < 0) == (fv_gap(lo) < 0):
            lo = mid
        else:
            hi = mid
    assert span >= 365
    mwr = (1 + (lo + hi) / 2) ** (365 / span) - 1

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
        "totals.realized": state["realized"],
        "totals.cash": state["cash"],
        "totals.dividends": state["dividends"],
        "totals.fees": state["fees"],
        "totals.autoFunded": state["auto"],
        "totals.netContributions": sum(flows),
        "totals.dayChange": day_change,
        "totals.mwr": mwr,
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
