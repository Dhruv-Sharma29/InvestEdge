#include "engine.hpp"
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <istream>
#include <limits>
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
            need(5);
            if (c[2] != "BUY" && c[2] != "SELL") throw lineError(n, "side must be BUY or SELL");
            Trade t{c[0], c[1], c[2] == "BUY", toNum(c[3], n), toNum(c[4], n)};
            if (t.qty <= 0 || t.price <= 0) throw lineError(n, "qty and price must be positive");
            in.trades.push_back(t);
        } else if (section == "prices") {
            need(3);
            double v = toNum(c[2], n);
            if (v <= 0) throw lineError(n, "close must be positive");
            raw[c[1]][c[0]] = v;
            dateSet.insert(c[0]);
        } else if (section == "benchmark") {
            need(1);
            in.benchmark = c[0];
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
    if (!in.benchmark.empty() && !in.closes.count(in.benchmark))
        throw std::runtime_error("no closes for benchmark " + in.benchmark);
    std::stable_sort(in.trades.begin(), in.trades.end(),
                     [](const Trade& a, const Trade& b) { return a.date < b.date; });
    return in;
}

void writeReport(const Input& in, std::ostream& os) {
    const auto& D = in.dates;
    const size_t n = D.size(), last = n - 1;
    auto px = [&](const std::string& s, size_t i) { return in.closes.at(s)[i]; };
    std::map<std::string, const Security*> sec;
    for (auto& s : in.securities) sec[s.symbol] = &s;

    // ---- Replay trades day by day ----
    // Portfolio return on day i uses the holdings at the close of day i-1, so buying or
    // selling never shows up as a gain or loss (cash flows are excluded).
    Ledger L;
    size_t ti = 0;
    std::vector<double> portRet;
    std::vector<size_t> retIdx;
    struct Point { std::string date; double value, cost; };
    std::vector<Point> series;
    struct Act { const Trade* t; double realized; };
    std::vector<Act> activity;
    auto apply = [&](const Trade& t) { activity.push_back({&t, L.apply(t)}); };

    for (size_t i = 0; i < n; ++i) {
        if (i > 0) {
            double base = 0, gain = 0;
            for (auto& [sym, lots] : L.lots()) {
                double q = L.qty(sym);
                base += q * px(sym, i - 1);
                gain += q * (px(sym, i) - px(sym, i - 1));
            }
            if (base > 0) { portRet.push_back(gain / base); retIdx.push_back(i); }
        }
        while (ti < in.trades.size() && in.trades[ti].date <= D[i]) apply(in.trades[ti++]);
        double value = 0, cost = 0;
        for (auto& [sym, lots] : L.lots()) { value += L.qty(sym) * px(sym, i); cost += L.cost(sym); }
        if (value > 0 || !series.empty()) series.push_back({D[i], value, cost});
    }
    while (ti < in.trades.size()) apply(in.trades[ti++]); // dated after the last close

    // ---- Holdings ----
    struct H { std::string sym; double qty, cost, price, prev, value; };
    std::vector<H> hs;
    double total = 0, totalCost = 0, dayChange = 0, realizedTotal = 0;
    for (auto& [sym, lots] : L.lots()) {
        double q = L.qty(sym);
        if (q <= 1e-9) continue;
        H h{sym, q, L.cost(sym), px(sym, last), px(sym, last - 1), q * px(sym, last)};
        total += h.value;
        totalCost += h.cost;
        dayChange += q * (h.price - h.prev);
        hs.push_back(h);
    }
    std::sort(hs.begin(), hs.end(), [](const H& a, const H& b) { return a.value > b.value; });

    std::map<std::string, double> realizedBy;
    for (auto& r : L.realized()) { realizedBy[r.symbol] += r.proceeds - r.cost; realizedTotal += r.proceeds - r.cost; }

    RiskStats port = riskStats(portRet);
    double portVar = covariance(portRet, portRet);

    std::map<std::string, double> sectors;
    for (auto& h : hs) sectors[sec.at(h.sym)->sector] += h.value;
    std::vector<std::pair<std::string, double>> sectorList(sectors.begin(), sectors.end());
    std::sort(sectorList.begin(), sectorList.end(), [](auto& a, auto& b) { return a.second > b.second; });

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
    j.obj().kv("asOf", D[last]);

    j.key("totals").obj()
        .kv("value", total).kv("cost", totalCost)
        .kv("unrealized", total - totalCost)
        .kv("unrealizedPct", totalCost > 0 ? total / totalCost - 1 : 0)
        .kv("realized", realizedTotal)
        .kv("dayChange", dayChange)
        .kv("dayChangePct", total - dayChange > 0 ? dayChange / (total - dayChange) : 0)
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
            .kv("weight", weight).kv("realized", realizedBy[h.sym])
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
    for (auto& p : series) j.obj().kv("date", p.date).kv("value", p.value).kv("cost", p.cost).end('}');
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

    j.key("activity").arr();
    for (auto it = activity.rbegin(); it != activity.rend(); ++it) {
        const Trade& t = *it->t;
        j.obj().kv("date", t.date).kv("symbol", t.symbol).kv("side", t.buy ? "BUY" : "SELL")
            .kv("qty", t.qty).kv("price", t.price).kv("amount", t.qty * t.price);
        if (t.buy) j.key("realized").num(NaN); else j.kv("realized", it->realized);
        j.end('}');
    }
    j.end(']');

    j.end('}');
    os << '\n';
}

} // namespace ie
