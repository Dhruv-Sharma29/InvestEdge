#include "engine.hpp"
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <istream>
#include <limits>
#include <numeric>
#include <ostream>
#include <queue>
#include <set>
#include <sstream>
#include <stdexcept>

namespace ie {
namespace {

const double NaN = std::numeric_limits<double>::quiet_NaN();

std::runtime_error lineError(int line, const std::string& msg) {
    return std::runtime_error("line " + std::to_string(line) + ": " + msg);
}

std::vector<std::string> splitCsv(const std::string& line) {
    std::vector<std::string> out;
    std::string cell;
    std::stringstream ss(line);
    while (std::getline(ss, cell, ',')) out.push_back(cell);
    if (!line.empty() && line.back() == ',') out.push_back("");
    return out;
}

double toNum(const std::string& s, int line) {
    char* end = nullptr;
    double v = std::strtod(s.c_str(), &end);
    if (s.empty() || *end != '\0' || !std::isfinite(v)) throw lineError(line, "bad number '" + s + "'");
    return v;
}

// Minimal streaming JSON writer: tracks commas so call sites stay flat.
class Json {
public:
    explicit Json(std::ostream& o) : o_(o) { o_.precision(10); }
    Json& obj() { pre(); o_ << '{'; fresh_.push_back(true); return *this; }
    Json& arr() { pre(); o_ << '['; fresh_.push_back(true); return *this; }
    Json& end(char c) { o_ << c; fresh_.pop_back(); return *this; }
    Json& key(const std::string& k) { pre(); raw(k); o_ << ':'; afterKey_ = true; return *this; }
    Json& num(double v) { pre(); if (std::isfinite(v)) o_ << v; else o_ << "null"; return *this; }
    Json& str(const std::string& s) { pre(); raw(s); return *this; }
    Json& raw(const char* literal) { pre(); o_ << literal; return *this; }
    Json& kv(const std::string& k, double v) { return key(k).num(v); }
    Json& kv(const std::string& k, const std::string& v) { return key(k).str(v); }
    Json& kv(const std::string& k, const char* v) { return key(k).str(v); }

private:
    void pre() {
        if (afterKey_) { afterKey_ = false; return; }
        if (!fresh_.empty()) { if (!fresh_.back()) o_ << ','; fresh_.back() = false; }
    }
    void raw(const std::string& s) {
        o_ << '"';
        for (unsigned char c : s) {
            if (c == '"' || c == '\\') o_ << '\\' << c;
            else if (c < 0x20) { const char* hex = "0123456789abcdef"; o_ << "\\u00" << hex[c >> 4] << hex[c & 15]; }
            else o_ << c;
        }
        o_ << '"';
    }
    std::ostream& o_;
    std::vector<bool> fresh_;
    bool afterKey_ = false;
};

} // namespace

Input parseInput(std::istream& is) {
    Input in;
    std::string line, section;
    bool header = false;
    int n = 0;
    std::map<std::string, std::map<std::string, double>> raw; // symbol -> date -> close
    std::set<std::string> dateSet;

    while (std::getline(is, line)) {
        ++n;
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (line.empty()) continue;
        if (line[0] == '#') { section = line.substr(1); header = true; continue; }
        if (header) { header = false; continue; }

        auto c = splitCsv(line);
        auto need = [&](size_t k) {
            if (c.size() != k) throw lineError(n, "expected " + std::to_string(k) + " columns in #" + section);
        };
        if (section == "securities") {
            need(3);
            in.securities.push_back({c[0], c[1], c[2]});
        } else if (section == "trades") {
            if (c.size() != 5) need(6); // fee column is optional
            if (c[2] != "BUY" && c[2] != "SELL") throw lineError(n, "side must be BUY or SELL");
            Trade t{c[0], c[1], c[2] == "BUY", toNum(c[3], n), toNum(c[4], n), c.size() == 6 ? toNum(c[5], n) : 0};
            if (t.qty <= 0 || t.price <= 0) throw lineError(n, "qty and price must be positive");
            if (t.fee < 0) throw lineError(n, "fee must not be negative");
            in.trades.push_back(t);
        } else if (section == "cash") {
            need(4);
            static const std::set<std::string> types = {"DEPOSIT", "WITHDRAWAL", "DIVIDEND", "FEE"};
            if (!types.count(c[1])) throw lineError(n, "type must be DEPOSIT, WITHDRAWAL, DIVIDEND or FEE");
            CashEvent e{c[0], c[1], c[2], toNum(c[3], n)};
            if (e.amount <= 0) throw lineError(n, "amount must be positive");
            if (e.type == "DIVIDEND" && e.symbol.empty()) throw lineError(n, "a dividend needs a symbol");
            in.cash.push_back(e);
        } else if (section == "splits") {
            need(3);
            Split k{c[0], c[1], toNum(c[2], n)};
            if (k.ratio <= 0) throw lineError(n, "ratio must be positive");
            in.splits.push_back(k);
        } else if (section == "prices") {
            need(3);
            double v = toNum(c[2], n);
            if (v <= 0) throw lineError(n, "close must be positive");
            raw[c[1]][c[0]] = v;
            dateSet.insert(c[0]);
        } else if (section == "benchmark") {
            need(1);
            in.benchmark = c[0];
        } else if (section == "lab") {
            need(2);
            in.lab.on = true;
            double v = toNum(c[1], n);
            auto whole = [&](double lo, double hi) {
                if (v != std::floor(v) || v < lo || v > hi)
                    throw lineError(n, c[0] + " must be a whole number from " + std::to_string(long(lo)) + " to " + std::to_string(long(hi)));
                return v;
            };
            if (c[0] == "maxWeight") {
                if (v <= 0 || v > 1) throw lineError(n, "maxWeight must be above 0 and at most 1");
                in.lab.maxWeight = v;
            } else if (c[0] == "paths") in.lab.paths = int(whole(1, 100000));
            else if (c[0] == "horizon") in.lab.horizon = int(whole(1, 5000));
            else if (c[0] == "seed") in.lab.seed = std::uint64_t(whole(0, 9007199254740991.0));
            else throw lineError(n, "unknown lab setting " + c[0]);
        } else if (section == "shocks") {
            need(3);
            in.lab.on = true;
            if (c[0] != "market" && c[0] != "sector" && c[0] != "symbol") throw lineError(n, "scope must be market, sector or symbol");
            Shock k{c[0], c[1], toNum(c[2], n)};
            if (k.move <= -1) throw lineError(n, "a move must be above -1 (-100%)");
            in.shocks.push_back(k);
        } else if (section == "contract") { // optional; absent means the current version
            need(1);
            std::string ours = CONTRACT_VERSION;
            if (c[0].substr(0, c[0].find('.')) != ours.substr(0, ours.find('.')))
                throw lineError(n, "input is for contract " + c[0] + "; this engine speaks " + ours);
        } else {
            throw lineError(n, "unknown section #" + section);
        }
    }

    in.dates.assign(dateSet.begin(), dateSet.end());
    if (in.dates.size() < 2) throw std::runtime_error("need closes for at least two dates");

    for (auto& [sym, byDate] : raw) {
        auto& v = in.closes[sym];
        v.assign(in.dates.size(), NaN);
        for (size_t i = 0; i < in.dates.size(); ++i) {
            auto it = byDate.find(in.dates[i]);
            if (it != byDate.end()) v[i] = it->second;
            else if (i) v[i] = v[i - 1]; // holiday / missing bar: carry last close
        }
        // ponytail: leading gaps take the first known close; wrong for a mid-window IPO, fine for a fixed watchlist.
        double first = *std::find_if(v.begin(), v.end(), [](double x) { return !std::isnan(x); });
        for (double& x : v) { if (!std::isnan(x)) break; x = first; }
    }

    std::set<std::string> known;
    for (auto& s : in.securities) known.insert(s.symbol);
    for (auto& t : in.trades) {
        if (!known.count(t.symbol)) throw std::runtime_error("trade for unknown symbol " + t.symbol);
        if (!in.closes.count(t.symbol)) throw std::runtime_error("no closes for " + t.symbol);
    }
    for (auto& e : in.cash)
        if (!e.symbol.empty() && !known.count(e.symbol)) throw std::runtime_error("cash event for unknown symbol " + e.symbol);
    for (auto& k : in.splits)
        if (!known.count(k.symbol)) throw std::runtime_error("split for unknown symbol " + k.symbol);
    if (!in.benchmark.empty() && !in.closes.count(in.benchmark))
        throw std::runtime_error("no closes for benchmark " + in.benchmark);
    std::stable_sort(in.trades.begin(), in.trades.end(),
                     [](const Trade& a, const Trade& b) { return a.date < b.date; });
    std::stable_sort(in.cash.begin(), in.cash.end(),
                     [](const CashEvent& a, const CashEvent& b) { return a.date < b.date; });
    std::stable_sort(in.splits.begin(), in.splits.end(),
                     [](const Split& a, const Split& b) { return a.date < b.date; });
    return in;
}

void writeReport(const Input& in, std::ostream& os) {
    const auto& D = in.dates;
    const size_t n = D.size(), last = n - 1;
    auto px = [&](const std::string& s, size_t i) { return in.closes.at(s)[i]; };
    std::map<std::string, const Security*> sec;
    for (auto& s : in.securities) sec[s.symbol] = &s;

    // ---- Replay trades and cash day by day ----
    // Everything dated on or before a price date happens at that day's close. Proceeds and
    // dividends stay in the portfolio as cash. If a day's buys and fees leave cash negative (a buy
    // with no recorded deposit), the shortfall counts as a deposit, so portfolios without cash
    // records still work. Withdrawals are never auto-funded: one larger than the cash is an error.
    //
    // Each day's return chains two parts, so new money is never measured against the old base:
    //   r1 = Vpre / V(t-1) - 1          market move on what was held, valued at today's close
    //   r2 = V(t) / (Vpre + flow) - 1    today's events (fill vs close, fees, dividends) on the new base
    // V includes cash; flow is net deposits, so contributions never count as gains.
    //
    // Splits: closes are split-adjusted, so a trade dated before a split is restated in post-split
    // shares (qty * ratio, price / ratio) and the ledger never sees the split itself. Activity
    // still shows each trade as entered.
    Ledger L;
    std::vector<Trade> restated = in.trades;
    for (auto& k : in.splits)
        for (auto& t : restated)
            if (t.symbol == k.symbol && t.date < k.date) { t.qty *= k.ratio; t.price /= k.ratio; }
    struct Ev { std::string date; const Trade* t; const CashEvent* c; const Split* s = nullptr; size_t i = 0; };
    std::vector<Ev> events;
    for (size_t i = 0; i < restated.size(); ++i) events.push_back({restated[i].date, &restated[i], nullptr, nullptr, i});
    for (auto& c : in.cash) events.push_back({c.date, nullptr, &c});
    for (auto& k : in.splits) events.push_back({k.date, nullptr, nullptr, &k});
    std::stable_sort(events.begin(), events.end(), [](const Ev& a, const Ev& b) { return a.date < b.date; });

    struct Act { const Ev* e; double realized; };
    std::vector<Act> activity;
    std::map<std::string, double> dividendsBy;
    double cash = 0, contributions = 0, autoFunded = 0, dividends = 0, fees = 0, withdrawn = 0;
    auto apply = [&](const Ev& e, double& flow) {
        double realized = NaN;
        if (e.t) {
            const Trade& t = *e.t;
            realized = L.apply(t);
            cash += t.buy ? -(t.qty * t.price + t.fee) : t.qty * t.price - t.fee;
            fees += t.fee;
        } else if (e.c) {
            const CashEvent& c = *e.c;
            if (c.type == "DEPOSIT") { cash += c.amount; flow += c.amount; }
            else if (c.type == "WITHDRAWAL") { withdrawn += c.amount; flow -= c.amount; } // settled at end of day
            else if (c.type == "DIVIDEND") { cash += c.amount; dividends += c.amount; dividendsBy[c.symbol] += c.amount; }
            else { cash -= c.amount; fees += c.amount; }
        }
        activity.push_back({&e, e.t && e.t->buy ? NaN : realized});
    };
    auto settle = [&](double& flow, const std::string& date) { // end of day
        if (cash < 0) { flow -= cash; autoFunded -= cash; cash = 0; } // buys and fees: auto-fund
        cash -= withdrawn;
        if (cash < -1e-6) {
            std::ostringstream m;
            m.precision(2);
            m << std::fixed << "withdrawal on " << date << " exceeds the cash available (" << cash + withdrawn << ")";
            throw std::runtime_error(m.str());
        }
        if (cash < 0) cash = 0; // rounding dust
        withdrawn = 0;
        contributions += flow;
    };
    auto holdingsAt = [&](size_t i) {
        double v = 0;
        for (auto& [sym, lots] : L.lots()) v += L.qty(sym) * px(sym, i);
        return v;
    };

    size_t ei = 0;
    std::vector<double> portRet, flowByDay(n, 0);
    std::vector<size_t> retIdx;
    struct Point { std::string date; double value, cost, contributions; };
    std::vector<Point> series;
    double prevV = 0, dayChange = 0, dayChangePct = 0;
    for (size_t i = 0; i < n; ++i) {
        double Vpre = holdingsAt(i) + cash;
        double flow = 0;
        while (ei < events.size() && events[ei].date <= D[i]) apply(events[ei++], flow);
        settle(flow, D[i]);
        flowByDay[i] = flow;
        double V = holdingsAt(i) + cash;
        if (i > 0 && prevV > 1e-6) {
            double r1 = Vpre / prevV - 1, base2 = Vpre + flow;
            double r2 = base2 > 1e-6 ? V / base2 - 1 : 0;
            portRet.push_back((1 + r1) * (1 + r2) - 1);
            retIdx.push_back(i);
            if (i == last) { dayChange = V - flow - prevV; dayChangePct = portRet.back(); }
        }
        prevV = V;
        double cost = 0;
        for (auto& [sym, lots] : L.lots()) cost += L.cost(sym);
        if (V > 0 || !series.empty()) series.push_back({D[i], V, cost, contributions});
    }
    { // dated after the last close: changes the totals, not the return history
        double flow = 0;
        while (ei < events.size()) apply(events[ei++], flow);
        settle(flow, events.empty() ? D[last] : events.back().date);
        flowByDay[last] += flow;
    }

    // ---- Holdings ----
    struct H { std::string sym; double qty, cost, price, prev, value; };
    std::vector<H> hs;
    double holdingsValue = 0, totalCost = 0, realizedTotal = 0;
    for (auto& [sym, lots] : L.lots()) {
        double q = L.qty(sym);
        if (q <= 1e-9) continue;
        H h{sym, q, L.cost(sym), px(sym, last), px(sym, last - 1), q * px(sym, last)};
        holdingsValue += h.value;
        totalCost += h.cost;
        hs.push_back(h);
    }
    std::sort(hs.begin(), hs.end(), [](const H& a, const H& b) { return a.value > b.value; });
    const double total = holdingsValue + cash;

    std::vector<long> flowDays;
    std::vector<double> flows;
    for (size_t i = 0; i < n; ++i)
        if (flowByDay[i] != 0 || i == last) { flowDays.push_back(daysFromCivil(D[i])); flows.push_back(flowByDay[i]); }
    // Under a year, report the period return instead of annualizing it (as GIPS requires).
    double mwr = moneyWeightedReturn(flowDays, flows, total);
    long span = flowDays.back() - flowDays.front();
    bool mwrAnnualized = span >= 365;
    if (mwrAnnualized) mwr = std::pow(1 + mwr, 365.0 / span) - 1;

    std::map<std::string, double> realizedBy;
    for (auto& r : L.realized()) { realizedBy[r.symbol] += r.proceeds - r.cost; realizedTotal += r.proceeds - r.cost; }

    RiskStats port = riskStats(portRet);
    double portVar = covariance(portRet, portRet);

    std::map<std::string, double> sectors;
    for (auto& h : hs) sectors[sec.at(h.sym)->sector] += h.value;
    std::vector<std::pair<std::string, double>> sectorList(sectors.begin(), sectors.end());
    std::sort(sectorList.begin(), sectorList.end(), [](auto& a, auto& b) { return a.second > b.second; });
    if (cash > 0.005) sectorList.push_back({"Cash", cash});

    // Top movers by day change: max-heap for gainers, min-heap for losers.
    auto dayPct = [](const H& h) { return h.price / h.prev - 1; };
    auto topK = [&](bool gainers, size_t k) {
        auto cmp = [&](const H* a, const H* b) { return gainers ? dayPct(*a) < dayPct(*b) : dayPct(*a) > dayPct(*b); };
        std::priority_queue<const H*, std::vector<const H*>, decltype(cmp)> pq(cmp);
        for (auto& h : hs) pq.push(&h);
        std::vector<std::string> out;
        while (!pq.empty() && out.size() < k) {
            const H* h = pq.top(); pq.pop();
            if (gainers ? dayPct(*h) > 0 : dayPct(*h) < 0) out.push_back(h->sym);
        }
        return out;
    };

    // ---- Emit ----
    Json j(os);
    j.obj().kv("contract", CONTRACT_VERSION).kv("engineVersion", ENGINE_VERSION).kv("asOf", D[last]);

    j.key("totals").obj()
        .kv("value", total).kv("holdingsValue", holdingsValue).kv("cash", cash).kv("cost", totalCost)
        .kv("unrealized", holdingsValue - totalCost)
        .kv("unrealizedPct", totalCost > 0 ? holdingsValue / totalCost - 1 : 0)
        .kv("realized", realizedTotal)
        .kv("dividends", dividends).kv("fees", fees)
        .kv("netContributions", contributions).kv("autoFunded", autoFunded)
        .kv("mwr", mwr).key("mwrAnnualized").raw(mwrAnnualized ? "true" : "false")
        .kv("dayChange", dayChange)
        .kv("dayChangePct", dayChangePct)
        .kv("positions", static_cast<double>(hs.size()))
        .end('}');

    j.key("holdings").arr();
    for (auto& h : hs) {
        std::vector<double> full, aligned;
        for (size_t i = 1; i < n; ++i) full.push_back(px(h.sym, i) / px(h.sym, i - 1) - 1);
        for (size_t i : retIdx) aligned.push_back(px(h.sym, i) / px(h.sym, i - 1) - 1);
        RiskStats rs = riskStats(full);
        double beta = portVar > 0 ? covariance(aligned, portRet) / portVar : 0;
        double weight = total > 0 ? h.value / total : 0;

        j.obj().kv("symbol", h.sym).kv("name", sec.at(h.sym)->name).kv("sector", sec.at(h.sym)->sector)
            .kv("qty", h.qty).kv("avgCost", h.cost / h.qty).kv("price", h.price).kv("prevClose", h.prev)
            .kv("dayChangePct", dayPct(h)).kv("value", h.value).kv("cost", h.cost)
            .kv("unrealized", h.value - h.cost).kv("unrealizedPct", h.value / h.cost - 1)
            .kv("weight", weight).kv("realized", realizedBy[h.sym]).kv("dividends", dividendsBy[h.sym])
            .kv("annVol", rs.annVol).kv("maxDrawdown", rs.maxDrawdown)
            .kv("beta", beta).kv("riskShare", weight * beta); // shares of portfolio variance; sum ~ 1
        j.key("spark").arr();
        for (size_t i = n > 60 ? n - 60 : 0; i < n; ++i) j.num(px(h.sym, i));
        j.end(']').end('}');
    }
    j.end(']');

    j.key("sectors").arr();
    for (auto& [name, value] : sectorList)
        j.obj().kv("sector", name).kv("value", value).kv("weight", total > 0 ? value / total : 0).end('}');
    j.end(']');

    j.key("movers").obj();
    j.key("gainers").arr(); for (auto& s : topK(true, 3)) j.str(s); j.end(']');
    j.key("losers").arr();  for (auto& s : topK(false, 3)) j.str(s); j.end(']');
    j.end('}');

    j.key("series").arr();
    for (auto& p : series)
        j.obj().kv("date", p.date).kv("value", p.value).kv("cost", p.cost).kv("contributions", p.contributions).end('}');
    j.end(']');

    const size_t W = 20;
    auto rv = rollingVol(portRet, W);
    auto dd = drawdownSeries(portRet);
    j.key("risk").obj()
        .kv("annVol", port.annVol).kv("sharpe", port.sharpe).kv("maxDrawdown", port.maxDrawdown)
        .kv("var95", port.var95).kv("var95Amount", port.var95 * total)
        .kv("es95", port.es95).kv("es95Amount", port.es95 * total)
        .kv("sortino", port.sortino).kv("totalReturn", port.totalReturn)
        .kv("window", static_cast<double>(W));
    j.key("rollingVol").arr();
    for (size_t k = 0; k < rv.size(); ++k) j.obj().kv("date", D[retIdx[k + W - 1]]).kv("v", rv[k]).end('}');
    j.end(']');
    j.key("drawdown").arr();
    for (size_t k = 0; k < dd.size(); ++k) j.obj().kv("date", D[retIdx[k]]).kv("v", dd[k]).end('}');
    j.end(']').end('}');

    // Benchmark: same days as the portfolio's returns, both compounded from 0%.
    if (!in.benchmark.empty()) {
        std::vector<double> bench;
        for (size_t i : retIdx) bench.push_back(px(in.benchmark, i) / px(in.benchmark, i - 1) - 1);
        BenchmarkStats bs = benchmarkStats(portRet, bench);
        RiskStats br = riskStats(bench);
        j.key("benchmark").obj()
            .kv("symbol", in.benchmark).kv("totalReturn", br.totalReturn).kv("annVol", br.annVol)
            .kv("beta", bs.beta).kv("alpha", bs.alpha).kv("correlation", bs.correlation)
            .kv("trackingError", bs.trackingError).kv("infoRatio", bs.infoRatio);
        j.key("performance").arr();
        double ip = 1, ib = 1;
        if (!retIdx.empty()) j.obj().kv("date", D[retIdx[0] - 1]).kv("portfolio", 0.0).kv("benchmark", 0.0).end('}');
        for (size_t k = 0; k < retIdx.size(); ++k) {
            ip *= 1 + portRet[k];
            ib *= 1 + bench[k];
            j.obj().kv("date", D[retIdx[k]]).kv("portfolio", ip - 1).kv("benchmark", ib - 1).end('}');
        }
        j.end(']').end('}');
    }

    // ---- Portfolio lab ----
    // Current holdings over their last year (up to 252 days) of daily returns. Built on past returns:
    // it shows what that history implies, never a forecast.
    if (in.lab.on) {
        j.key("lab").obj();
        const LabParams& P = in.lab;
        const size_t m = hs.size(), W = std::min<size_t>(252, n - 1), first = n - W;
        std::string reason;
        if (m < 2) reason = "The lab needs at least two holdings.";
        else if (W < 20) reason = "The lab needs at least 20 days of prices.";
        else if (P.maxWeight * m < 1 - 1e-12)
            reason = "With " + std::to_string(m) + " holdings the weight cap must be at least " +
                     std::to_string(int(std::ceil(100.0 / m))) + "%.";
        if (!reason.empty()) {
            j.kv("reason", reason).end('}');
        } else {
            auto window = [&](const std::string& s) {
                std::vector<double> r;
                for (size_t i = first; i < n; ++i) r.push_back(px(s, i) / px(s, i - 1) - 1);
                return r;
            };
            std::vector<std::vector<double>> R;
            for (auto& h : hs) R.push_back(window(h.sym));
            std::vector<double> bench = in.benchmark.empty() ? std::vector<double>{} : window(in.benchmark);
            double benchVar = bench.empty() ? 0 : covariance(bench, bench);

            // Annualized: mean * 252, covariance * 252. beta is vs the benchmark, 1 without one.
            Matrix S(m, std::vector<double>(m));
            std::vector<double> mu(m), beta(m, 1.0), invested(m);
            for (size_t a = 0; a < m; ++a) {
                mu[a] = std::accumulate(R[a].begin(), R[a].end(), 0.0) / W * 252;
                for (size_t b = 0; b < m; ++b) S[a][b] = covariance(R[a], R[b]) * 252;
                if (benchVar > 0) beta[a] = covariance(R[a], bench) / benchVar;
                invested[a] = hs[a].value / holdingsValue;
            }
            auto point = [&](const LabPoint& p) {
                j.obj().kv("lambda", p.lambda).kv("return", p.ret).kv("vol", p.vol).kv("sharpe", p.vol > 0 ? p.ret / p.vol : 0);
                j.key("weights").arr();
                for (double w : p.w) j.num(w);
                j.end(']').end('}');
            };

            j.kv("from", D[first - 1]).kv("to", D[last]).kv("days", static_cast<double>(W)).kv("maxWeight", P.maxWeight);
            j.key("assets").arr();
            for (size_t a = 0; a < m; ++a)
                j.obj().kv("symbol", hs[a].sym).kv("sector", sec.at(hs[a].sym)->sector).kv("meanReturn", mu[a])
                    .kv("vol", std::sqrt(S[a][a])).kv("beta", beta[a]).kv("weight", invested[a]).end('}');
            j.end(']');
            j.key("correlation").arr();
            for (size_t a = 0; a < m; ++a) {
                j.arr();
                for (size_t b = 0; b < m; ++b) j.num(S[a][a] > 0 && S[b][b] > 0 ? S[a][b] / std::sqrt(S[a][a] * S[b][b]) : 0);
                j.end(']');
            }
            j.end(']');

            // Frontier and current mix cover the invested part; cash sits outside the optimization.
            auto frontier = efficientFrontier(S, mu, P.maxWeight, 15);
            // ponytail: max Sharpe is the best of the 15 frontier points, not the exact tangency portfolio.
            auto best = std::max_element(frontier.begin(), frontier.end(), [](const LabPoint& a, const LabPoint& b) {
                return (a.vol > 0 ? a.ret / a.vol : 0) < (b.vol > 0 ? b.ret / b.vol : 0);
            });
            j.key("current"); point(labPoint(S, mu, NaN, invested));
            j.key("minVariance"); point(frontier.front());
            j.key("maxSharpe"); point(*best);
            j.key("frontier").arr();
            for (auto& p : frontier) point(p);
            j.end(']');

            // Monte Carlo and stress use the whole portfolio, cash included at 0% (weights held fixed).
            auto mix = [&](size_t i) {
                double r = 0;
                for (auto& h : hs) r += h.value / total * (px(h.sym, i) / px(h.sym, i - 1) - 1);
                return r;
            };
            std::vector<double> daily, history;
            for (size_t i = first; i < n; ++i) daily.push_back(mix(i));
            for (size_t i = 1; i < n; ++i) history.push_back(mix(i));
            MonteCarlo mc = monteCarlo(daily, total, P.paths, P.horizon, P.seed);
            j.key("monteCarlo").obj().kv("paths", P.paths).kv("horizon", P.horizon)
                .kv("seed", static_cast<double>(P.seed)).kv("start", total).kv("probLoss", mc.probLoss);
            j.key("bands").arr();
            for (auto& b : mc.bands)
                j.obj().kv("day", b.day).kv("p5", b.p5).kv("p25", b.p25).kv("p50", b.p50).kv("p75", b.p75).kv("p95", b.p95).end('}');
            j.end(']').end('}');

            j.key("stress").obj();
            j.key("historical").arr(); // worst compounded run of k days in the price history
            for (size_t k : {1, 5, 21}) {
                if (history.size() < k) continue;
                double worst = INFINITY;
                size_t at = 0;
                for (size_t e = k; e <= history.size(); ++e) {
                    double g = 1;
                    for (size_t i = e - k; i < e; ++i) g *= 1 + history[i];
                    if (g - 1 < worst) { worst = g - 1; at = e; }
                }
                j.obj().kv("days", static_cast<double>(k)).kv("from", D[at - k]).kv("to", D[at])
                    .kv("return", worst).kv("pnl", worst * total).end('}');
            }
            j.end(']');
            j.key("scenarios").arr(); // each holding moves by its shock, never below -100%
            for (auto& k : in.shocks) {
                double r = 0;
                for (size_t a = 0; a < m; ++a) {
                    double move = k.scope == "market" ? beta[a] * k.move
                                : (k.scope == "sector" ? sec.at(hs[a].sym)->sector : hs[a].sym) == k.target ? k.move : 0;
                    r += hs[a].value / total * std::max(move, -1.0);
                }
                j.obj().kv("scope", k.scope).kv("target", k.target).kv("move", k.move).kv("return", r).kv("pnl", r * total).end('}');
            }
            j.end(']').end('}');
            j.end('}');
        }
    }

    // Trades carry qty, price and fee (as entered, not split-restated); cash events carry only an
    // amount; a SPLIT carries its ratio in qty. Absent fields are null.
    j.key("activity").arr();
    for (auto it = activity.rbegin(); it != activity.rend(); ++it) {
        const Ev& e = *it->e;
        if (e.s) {
            j.obj().kv("date", e.s->date).kv("symbol", e.s->symbol).kv("side", "SPLIT")
                .kv("qty", e.s->ratio).kv("price", NaN).kv("fee", NaN).kv("amount", NaN).kv("realized", NaN);
        } else if (e.t) {
            const Trade& t = in.trades[e.i];
            j.obj().kv("date", t.date).kv("symbol", t.symbol).kv("side", t.buy ? "BUY" : "SELL")
                .kv("qty", t.qty).kv("price", t.price).kv("fee", t.fee)
                .kv("amount", t.qty * t.price + (t.buy ? t.fee : -t.fee)).kv("realized", it->realized);
        } else {
            const CashEvent& c = *e.c;
            j.obj().kv("date", c.date).kv("symbol", c.symbol).kv("side", c.type)
                .kv("qty", NaN).kv("price", NaN).kv("fee", NaN).kv("amount", c.amount).kv("realized", NaN);
        }
        j.end('}');
    }
    j.end(']');

    j.end('}');
    os << '\n';
}

} // namespace ie
