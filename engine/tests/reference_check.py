"""Independent reference implementation of the engine's numbers, in plain Python.

Shares no code with the C++ engine. Re-derives the portfolio, cash ledger included, from the same input
and fails if any metric differs by more than 1e-9 (relative).

Usage: python3 reference_check.py <engine-input.csv> <engine-output.json>
The fixture tests/fixtures/sample_input.csv is an earlier version of the demo book, with simulated
prices frozen at 2026-12-07 (backend/src/market.ts demoCloses) so the check is reproducible. Its
trades fill away from the close, which exercises the fill-vs-close part of the daily return.
It also splits JPM 2-for-1 on 2026-03-02, with JPM's closes halved (split-adjusted) and the later JPM
buy entered in post-split shares, so every number matches the same book without the split.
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
    # Closes are split-adjusted, so a trade dated before a split is restated in post-split shares.
    for sd, ssym, ratio in s["splits"]:
        trades = [(d, sym, side, q * float(ratio), p / float(ratio), fee) if sym == ssym and d < sd
                  else (d, sym, side, q, p, fee) for d, sym, side, q, p, fee in trades]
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

    if "lab" in report:
        held = {k: q * closes[k][last] for k, q in qty.items() if q > 1e-9}
        sector = {sym: sec for sym, _, sec in s["securities"]}
        expected.update(lab_expected(s, report["lab"], closes, dates, held, sector, value, bsym))

    # Lab entries are many, so only their failures are printed. A bool is a property that held or not.
    failures = 0
    for key, want in expected.items():
        if isinstance(want, bool):
            ok, line = want, key
        else:
            got = report
            for part in key.split("."):
                got = got[int(part)] if isinstance(got, list) else got[part]
            ok = math.isclose(got, want, rel_tol=1e-9, abs_tol=1e-12)
            line = f"{key:<26} engine={got:<22.12g} reference={want:.12g}"
        failures += not ok
        if not ok or not key.startswith("lab."):
            print(f"{'ok  ' if ok else 'FAIL'} {line}")
    lab = sum(k.startswith("lab.") for k in expected)
    if lab:
        print(f"lab: {lab} values and optimality conditions checked (failures listed above)")
    print(f"{len(expected) - failures}/{len(expected)} metrics match")
    return 1 if failures else 0


def splitmix64(seed):
    state = seed
    while True:
        state = (state + 0x9E3779B97F4A7C15) & (2**64 - 1)
        z = state
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & (2**64 - 1)
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & (2**64 - 1)
        yield z ^ (z >> 31)


def lab_expected(s, lab, closes, dates, held, sector, total, bsym):
    """Lab numbers recomputed, plus optimality (KKT) conditions for every optimized portfolio.

    The engine's optimizer is iterative; instead of re-running one, each portfolio it returns is
    checked to be optimal for its lambda: minimize w'Sw - lambda*mu'w, sum(w) = 1, 0 <= w <= cap.
    At the optimum the gradient g = 2Sw - lambda*mu is equal (nu) on every weight strictly inside
    the bounds, at least nu on weights at 0 and at most nu on weights at the cap.
    """
    params = {k: float(v) for k, v in s["lab"]}
    cap = params.get("maxWeight", 0.4)
    paths, horizon, seed = int(params.get("paths", 2000)), int(params.get("horizon", 252)), int(params.get("seed", 1))
    syms = [a["symbol"] for a in lab["assets"]]
    assert sorted(syms) == sorted(held), "lab assets are not the current holdings"
    n, W = len(dates), min(252, len(dates) - 1)
    rets = {k: [closes[k][i] / closes[k][i - 1] - 1 for i in range(n - W, n)] for k in syms + [bsym]}
    mu = [st.mean(rets[k]) * 252 for k in syms]
    S = [[st.covariance(rets[a], rets[b]) * 252 for b in syms] for a in syms]
    invested = sum(held.values())
    out = {"lab.days": W}
    for i, k in enumerate(syms):
        out[f"lab.assets.{i}.meanReturn"] = mu[i]
        out[f"lab.assets.{i}.vol"] = math.sqrt(S[i][i])
        out[f"lab.assets.{i}.beta"] = st.covariance(rets[k], rets[bsym]) / st.variance(rets[bsym])
        out[f"lab.assets.{i}.weight"] = held[k] / invested
        for j in range(len(syms)):
            out[f"lab.correlation.{i}.{j}"] = st.correlation(rets[k], rets[syms[j]]) if i != j else 1.0

    m = len(syms)
    cur = [held[k] / invested for k in syms]
    out["lab.current.return"] = sum(w * r for w, r in zip(cur, mu))
    out["lab.current.vol"] = math.sqrt(sum(cur[i] * S[i][j] * cur[j] for i in range(m) for j in range(m)))

    def optimal(p):
        w, lam = p["weights"], p["lambda"]
        if abs(sum(w) - 1) > 1e-9 or any(x < 0 or x > cap + 1e-12 for x in w):
            return False
        g = [2 * sum(S[i][j] * w[j] for j in range(m)) - lam * mu[i] for i in range(m)]
        free = [g[i] for i in range(m) if 1e-9 < w[i] < cap - 1e-9]
        floor = max([g[i] for i in range(m) if w[i] >= cap - 1e-9], default=-math.inf)
        ceil = min([g[i] for i in range(m) if w[i] <= 1e-9], default=math.inf)
        if free:
            nu, tol = st.mean(free), 1e-7
            return max(free) - min(free) < tol and floor <= nu + tol and ceil >= nu - tol
        return floor <= ceil + 1e-7

    front = lab["frontier"]
    for i, p in enumerate(front):
        out[f"lab.frontier.{i}.optimal"] = optimal(p)
        out[f"lab.frontier.{i}.return"] = sum(w * r for w, r in zip(p["weights"], mu))
    out["lab.frontier.0.lambda"] = 0.0
    order, left, rmax = sorted(range(m), key=lambda i: -mu[i]), 1.0, 0.0
    for i in order:
        x = min(cap, left)
        rmax, left = rmax + x * mu[i], left - x
    out[f"lab.frontier.{len(front) - 1}.return"] = rmax  # highest return the cap allows
    rising = all(a["return"] < b["return"] and a["vol"] <= b["vol"] + 1e-12 for a, b in zip(front, front[1:]))
    out["lab.frontier.rising"] = rising
    best = max(front, key=lambda p: p["sharpe"])
    out["lab.maxSharpe.return"], out["lab.maxSharpe.vol"] = best["return"], best["vol"]
    out["lab.minVariance.return"] = front[0]["return"]

    # Monte Carlo replayed draw for draw: whole days resampled from the current mix's past returns.
    weight = {k: v / total for k, v in held.items()}
    daily = [sum(weight[k] * rets[k][t] for k in syms) for t in range(W)]
    rng, v = splitmix64(seed), [total] * paths
    bands = []

    def record(day):
        srt = sorted(v)
        bands.append((day, [srt[int(p * (paths - 1))] for p in (0.05, 0.25, 0.5, 0.75, 0.95)]))

    record(0)
    for d in range(1, horizon + 1):
        v = [x * (1 + daily[next(rng) % W]) for x in v]
        if d % 5 == 0 or d == horizon:
            record(d)
    for i, (day, qs) in enumerate(bands):
        out[f"lab.monteCarlo.bands.{i}.day"] = day
        for name, q in zip(("p5", "p25", "p50", "p75", "p95"), qs):
            out[f"lab.monteCarlo.bands.{i}.{name}"] = q
    out["lab.monteCarlo.probLoss"] = sum(x < total for x in v) / paths

    history = [sum(weight[k] * (closes[k][i] / closes[k][i - 1] - 1) for k in syms) for i in range(1, n)]
    for i, k in enumerate((1, 5, 21)):
        worst = min(math.prod(1 + r for r in history[e - k:e]) - 1 for e in range(k, len(history) + 1))
        out[f"lab.stress.historical.{i}.return"] = worst
        out[f"lab.stress.historical.{i}.pnl"] = worst * total
    beta = {k: st.covariance(rets[k], rets[bsym]) / st.variance(rets[bsym]) for k in syms}
    for i, (scope, target, move) in enumerate(s["shocks"]):
        move = float(move)
        hit = {k: beta[k] * move if scope == "market" else move if (sector[k] if scope == "sector" else k) == target else 0.0
               for k in syms}
        r = sum(weight[k] * max(hit[k], -1.0) for k in syms)
        out[f"lab.stress.scenarios.{i}.return"] = r
        out[f"lab.stress.scenarios.{i}.pnl"] = r * total
    return out


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2]))
