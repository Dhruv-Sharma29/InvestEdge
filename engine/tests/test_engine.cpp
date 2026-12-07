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

int main() {
    fifoMatchesOldestLotsFirst();
    oversellThrows();
    drawdownAndRollingVol();
    cashFlowsAreNotReturns();
    badInputIsRejected();
    std::cout << "engine tests passed\n";
}
