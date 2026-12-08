// Assert-based checks for the engine. Run with: make test
#include "engine.hpp"
#include <cassert>
#include <cmath>
#include <iostream>
#include <sstream>
#include <stdexcept>

using namespace ie;

static bool near(double a, double b) { return std::fabs(a - b) < 1e-9; }

static void fifoMatchesOldestLotsFirst() {
    Ledger L;
    L.apply({"2025-01-01", "AAA", true, 10, 100});
    L.apply({"2025-01-02", "AAA", true, 10, 120});
    double pnl = L.apply({"2025-01-03", "AAA", false, 15, 130});
    assert(near(pnl, 15 * 130 - (10 * 100 + 5 * 120))); // 350
    assert(near(L.qty("AAA"), 5));
    assert(near(L.cost("AAA"), 5 * 120));
}

static void oversellThrows() {
    Ledger L;
    L.apply({"2025-01-01", "AAA", true, 5, 100});
    bool threw = false;
    try { L.apply({"2025-01-02", "AAA", false, 6, 100}); } catch (const std::runtime_error&) { threw = true; }
    assert(threw);
}

static void drawdownAndRollingVol() {
    auto dd = drawdownSeries({0.1, -0.5, 0.2});
    assert(near(dd[1], -0.5));
    for (double v : rollingVol({0.01, 0.01, 0.01, 0.01}, 3)) assert(near(v, 0));
    assert(rollingVol({0.01, 0.02}, 3).empty());

    // Sliding update must agree with a from-scratch stdev of each window.
    std::vector<double> r = {0.02, -0.01, 0.03, -0.04, 0.015, 0.0, -0.02, 0.05};
    auto rv = rollingVol(r, 4);
    for (size_t k = 0; k < rv.size(); ++k) {
        std::vector<double> win(r.begin() + k, r.begin() + k + 4);
        assert(std::fabs(rv[k] - riskStats(win).annVol) < 1e-12);
    }
}

static std::string run(const std::string& csv) {
    std::istringstream in(csv);
    std::ostringstream out;
    writeReport(parseInput(in), out);
    return out.str();
}

// Buying more on a flat-price day must not register as a return.
static void cashFlowsAreNotReturns() {
    std::string out = run(
        "#securities\nsymbol,name,sector\nAAA,Alpha,Tech\n"
        "#trades\ndate,symbol,side,qty,price\n2025-01-01,AAA,BUY,10,50\n2025-01-02,AAA,BUY,10,50\n"
        "#prices\ndate,symbol,close\n2025-01-01,AAA,50\n2025-01-02,AAA,50\n2025-01-03,AAA,50\n");
    assert(out.find("\"totalReturn\":0") != std::string::npos);
    assert(out.find("\"value\":1000") != std::string::npos); // 20 shares * 50
}

static void badInputIsRejected() {
    bool threw = false;
    try { run("#securities\nsymbol,name,sector\nAAA,Alpha,Tech\n#trades\nh\n2025-01-01,ZZZ,BUY,1,1\n"
              "#prices\nh\n2025-01-01,AAA,1\n2025-01-02,AAA,1\n"); }
    catch (const std::runtime_error&) { threw = true; }
    assert(threw);
}

// A series that moves exactly 2x the benchmark has beta 2, zero alpha, correlation 1.
static void benchmarkBetaAlpha() {
    std::vector<double> b = {0.01, -0.02, 0.015, 0.003, -0.007}, p;
    for (double x : b) p.push_back(2 * x);
    BenchmarkStats s = benchmarkStats(p, b);
    assert(std::fabs(s.beta - 2) < 1e-12);
    assert(std::fabs(s.alpha) < 1e-12);
    assert(std::fabs(s.correlation - 1) < 1e-12);
    assert(benchmarkStats(p, {0, 0, 0, 0, 0}).beta == 0); // flat benchmark: no division by zero
}

static void tailAndDownsideRisk() {
    // 21 returns: k = floor(0.05 * 20) = 1, so VaR is the 2nd worst and ES averages the worst two.
    std::vector<double> r = {-0.10, -0.05};
    for (int i = 0; i < 19; ++i) r.push_back(0.01);
    RiskStats s = riskStats(r);
    assert(near(s.var95, 0.05));
    assert(near(s.es95, 0.075));

    // mean 0.005; downside deviation sqrt((0.01^2 + 0.02^2) / 4) = sqrt(0.000125)
    RiskStats t = riskStats({0.02, -0.01, 0.03, -0.02});
    assert(std::fabs(t.sortino - 0.005 / std::sqrt(0.000125) * std::sqrt(252.0)) < 1e-12);
    assert(riskStats({0.01, 0.02, 0.03}).sortino == 0); // no losing days: undefined, reported as 0
}

static void trackingErrorAndInfoRatio() {
    std::vector<double> b = {0.01, 0.02, -0.01, 0.0};
    std::vector<double> p = {0.02, 0.01, 0.0, -0.01}; // active: +1%, -1%, +1%, -1%
    BenchmarkStats s = benchmarkStats(p, b);
    assert(std::fabs(s.trackingError - std::sqrt(0.0004 / 3) * std::sqrt(252.0)) < 1e-12);
    assert(std::fabs(s.infoRatio) < 1e-12); // zero mean active return
}

int main() {
    benchmarkBetaAlpha();
    tailAndDownsideRisk();
    trackingErrorAndInfoRatio();
    fifoMatchesOldestLotsFirst();
    oversellThrows();
    drawdownAndRollingVol();
    cashFlowsAreNotReturns();
    badInputIsRejected();
    std::cout << "engine tests passed\n";
}
