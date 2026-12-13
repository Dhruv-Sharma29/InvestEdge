// Assert-based checks for the engine. Run with: make test
#include "engine.hpp"
#include <cassert>
#include <cmath>
#include <cstdlib>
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

static void contractIsVersioned() {
    std::string book = std::string("#contract\nversion\n1.0\n") + "#securities\nh\nAAA,A,T\n#trades\nh\n2025-01-01,AAA,BUY,1,1\n"
        "#prices\nh\n2025-01-01,AAA,1\n2025-01-02,AAA,1\n";
    std::string out = run(book);
    assert(out.rfind(std::string("{\"contract\":\"") + CONTRACT_VERSION + "\",\"engineVersion\":", 0) == 0);
    bool threw = false;
    try { run("#contract\nversion\n2.0\n" + book.substr(book.find("#securities"))); } catch (const std::runtime_error&) { threw = true; }
    assert(threw); // a future major version is refused, not misread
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

// Buy fee goes into cost basis; sell fee comes out of proceeds.
static void feesAdjustBasisAndProceeds() {
    Ledger L;
    L.apply({"2025-01-01", "AAA", true, 10, 100, 10});
    assert(near(L.cost("AAA"), 1010));
    double pnl = L.apply({"2025-01-02", "AAA", false, 10, 120, 5});
    assert(near(pnl, 1200 - 5 - 1010)); // 185
}

static const char* BOOK = "#securities\nsymbol,name,sector\nAAA,Alpha,Tech\n"
                          "#trades\ndate,symbol,side,qty,price\n2025-01-01,AAA,BUY,10,50\n"
                          "#prices\ndate,symbol,close\n2025-01-01,AAA,50\n2025-01-02,AAA,50\n2025-01-03,AAA,50\n";
static bool has(const std::string& out, const std::string& kv) { return out.find(kv) != std::string::npos; }
// First numeric value after "key": in the JSON.
static double num(const std::string& out, const std::string& key) {
    size_t at = out.find("\"" + key + "\":");
    assert(at != std::string::npos);
    return std::strtod(out.c_str() + at + key.size() + 3, nullptr);
}

// Flat prices: a dividend is a +1% day, a fee a -1% day, a deposit is not a return at all.
static void cashEventsAndReturns() {
    std::string div = run(std::string(BOOK) + "#cash\ndate,type,symbol,amount\n2025-01-02,DIVIDEND,AAA,5\n");
    assert(has(div, "\"totalReturn\":0.01,"));
    assert(has(div, "\"cash\":5,") && has(div, "\"dividends\":5,"));

    std::string fee = run(std::string(BOOK) + "#cash\ndate,type,symbol,amount\n2025-01-02,FEE,,5\n");
    // The fee is auto-funded, so day 2 measures 500 against a 505 base.
    assert(std::fabs(num(fee, "totalReturn") - (500.0 / 505 - 1)) < 1e-9);
    assert(has(fee, "\"autoFunded\":505,")); // 500 for the buy, 5 for the fee: no cash was recorded

    std::string dep = run(std::string(BOOK) + "#cash\ndate,type,symbol,amount\n2025-01-01,DEPOSIT,,1000\n2025-01-02,DEPOSIT,,500\n");
    assert(has(dep, "\"totalReturn\":0,"));
    assert(has(dep, "\"cash\":1000,") && has(dep, "\"netContributions\":1500,") && has(dep, "\"autoFunded\":0,"));
}

// A deposit is measured on the day's new base, not the old one: $100 then a $10,000 buy
// closing 2% lower is a -1.98% day, not -200%.
static void bigDepositIsNotAGain() {
    std::string out = run("#securities\nh\nAAA,A,T\n#trades\nh\n2025-01-02,AAA,BUY,100,100\n"
        "#prices\nh\n2025-01-01,AAA,100\n2025-01-02,AAA,98\n2025-01-03,AAA,98\n"
        "#cash\nh\n2025-01-01,DEPOSIT,,100\n2025-01-02,DEPOSIT,,10000\n");
    assert(std::fabs(num(out, "totalReturn") - (9900.0 / 10100 - 1)) < 1e-9);
}

// Withdrawals come out of cash and are never auto-funded.
static void withdrawalsUseCash() {
    std::string ok = run(std::string(BOOK) + "#cash\nh\n2025-01-01,DEPOSIT,,1500\n2025-01-02,WITHDRAWAL,,800\n");
    assert(has(ok, "\"cash\":200,") && has(ok, "\"netContributions\":700,") && has(ok, "\"autoFunded\":0,"));
    assert(num(ok, "totalReturn") == 0);

    bool threw = false;
    try { run(std::string(BOOK) + "#cash\nh\n2025-01-01,DEPOSIT,,500\n2025-01-02,WITHDRAWAL,,100\n"); }
    catch (const std::runtime_error&) { threw = true; }
    assert(threw);
}

// Shares bought on the last day did not live through yesterday's close, so they add no day change.
static void dayChangeIgnoresTodaysBuys() {
    std::string out = run("#securities\nh\nAAA,A,T\n#trades\nh\n2025-01-01,AAA,BUY,10,50\n2025-01-03,AAA,BUY,10,60\n"
        "#prices\nh\n2025-01-01,AAA,50\n2025-01-02,AAA,50\n2025-01-03,AAA,60\n");
    assert(near(num(out, "dayChange"), 100) && near(num(out, "dayChangePct"), 0.2));
}

// Sell proceeds stay in the portfolio, so selling at the close is not a loss.
static void proceedsStayAsCash() {
    std::string out = run("#securities\nsymbol,name,sector\nAAA,Alpha,Tech\n"
        "#trades\ndate,symbol,side,qty,price\n2025-01-01,AAA,BUY,10,50\n2025-01-02,AAA,SELL,10,60\n"
        "#prices\ndate,symbol,close\n2025-01-01,AAA,50\n2025-01-02,AAA,60\n2025-01-03,AAA,70\n");
    assert(has(out, "\"value\":600,") && has(out, "\"cash\":600,") && has(out, "\"totalReturn\":0.2,"));
    // 500 in, worth 600 two days later: not annualized, so the MWR is the plain 20%.
    assert(has(out, "\"mwr\":0.2,\"mwrAnnualized\":false"));
}

static void moneyWeightedReturn() {
    assert(daysFromCivil("1970-01-01") == 0);
    assert(daysFromCivil("2000-03-01") == 11017); // 10957 days to 2000-01-01, then 31 + 29
    assert(std::fabs(moneyWeightedReturn({0, 365}, {100, 0}, 110) - 0.10) < 1e-12);
    // 100 in at day 0 and 100 more at day 365, worth 231 at day 730: 100*1.1^2 + 100*1.1 = 231.
    // 10% a year is 21% over the two-year span.
    assert(std::fabs(moneyWeightedReturn({0, 365, 730}, {100, 100, 0}, 231) - 0.21) < 1e-12);
    assert(std::isnan(moneyWeightedReturn({0}, {100}, 100))); // no time elapsed
    // Near-total loss sits below the old -99.99% floor.
    assert(std::fabs(moneyWeightedReturn({0, 365}, {10000, 0}, 0.5) - (0.5 / 10000 - 1)) < 1e-9);
    // A big deposit the day before the end that gained ~1.4% overnight: far above the old 10000% cap.
    double g = moneyWeightedReturn({0, 364, 365}, {100, 100000, 0}, 120000);
    assert(g > 100 && std::fabs(100 * (1 + g) + 100000 * std::pow(1 + g, 1.0 / 365) - 120000) < 1e-6);
}

// Lab building blocks against hand-worked answers.
static void labMath() {
    auto w = projectCappedSimplex({0.5, 0.2, -1}, 0.6); // tau = -0.2
    assert(near(w[0], 0.6) && near(w[1], 0.4) && w[2] == 0);
    // Uncorrelated assets: minimum variance weights are 1/var shares (0.2, 0.8) until a cap binds.
    Matrix S{{0.04, 0}, {0, 0.01}};
    std::vector<double> mu{0.1, 0.05};
    assert(std::fabs(meanVariance(S, mu, 0, 1, {0.5, 0.5})[0] - 0.2) < 1e-10);
    assert(std::fabs(meanVariance(S, mu, 0, 0.7, {0.5, 0.5})[0] - 0.3) < 1e-10);
    // lambda = 1: equal gradients 0.08 w0 - 0.1 = 0.02 (1 - w0) - 0.05 give w0 = 0.7.
    assert(std::fabs(meanVariance(S, mu, 1, 1, {0.5, 0.5})[0] - 0.7) < 1e-10);
    auto f = efficientFrontier(S, mu, 1, 5);
    assert(f.size() == 5 && near(f.front().ret, 0.06) && near(f.back().ret, 0.1)); // 0.2/0.8 mix up to all-in on the first
    SplitMix64 rng{0};
    assert(rng.next() == 0xE220A8397B1DCDAFULL); // published first output for seed 0
    // Resampling a constant 1% day gives every path 1.01^h.
    MonteCarlo mc = monteCarlo({0.01, 0.01}, 100, 50, 10, 7);
    assert(mc.bands.size() == 3 && mc.bands[2].day == 10 && near(mc.bands[2].p5, 100 * std::pow(1.01, 10)));
    assert(mc.probLoss == 0);
}

// The lab is opt-in, says why when it can't run, and moves each holding by beta in a market shock.
static void labReport() {
    assert(!has(run(BOOK), "\"lab\""));
    assert(has(run(std::string(BOOK) + "#lab\nname,value\nseed,3\n"), "\"lab\":{\"reason\":\"The lab needs at least two holdings.\"}"));
    bool threw = false;
    try { run(std::string(BOOK) + "#lab\nname,value\npaths,0\n"); } catch (const std::runtime_error&) { threw = true; }
    assert(threw);

    std::string book = "#securities\nh\nAAA,A,Tech\nBBB,B,Energy\n#trades\nh\n2025-01-01,AAA,BUY,10,100\n2025-01-01,BBB,BUY,10,100\n#prices\nh\n";
    for (int d = 1; d <= 30; ++d) {
        std::string date = "2025-01-" + std::string(d < 10 ? "0" : "") + std::to_string(d);
        book += date + ",AAA," + std::to_string(100 + d % 3) + "\n" + date + ",BBB," + std::to_string(100 + d % 5) + "\n";
    }
    assert(has(run(book + "#lab\nh\nmaxWeight,0.4\n"), "at least 50%"));
    std::string out = run(book + "#lab\nh\nmaxWeight,0.5\n#shocks\nh\nmarket,,-0.2\nsector,Energy,-0.5\n");
    auto after = [&](const std::string& s) { return out.substr(out.find(s)); };
    assert(near(num(after("\"scope\":\"market\""), "return"), -0.2)); // no benchmark: beta 1, fully invested
    double bbb = 10.0 * (100 + 30 % 5) / (10.0 * (100 + 30 % 3) + 10.0 * (100 + 30 % 5));
    assert(near(num(after("\"scope\":\"sector\""), "return"), -0.5 * bbb));
}

// 2-for-1 on day 2 with adjusted closes: no fake -50% day, P&L as if the split never happened.
static void splitsRestateEarlierTrades() {
    std::string book = "#securities\nh\nAAA,A,T\n#trades\nh\n2025-01-01,AAA,BUY,10,100\n2025-01-03,AAA,SELL,15,60\n"
                       "#splits\ndate,symbol,ratio\n2025-01-02,AAA,2\n"
                       "#prices\nh\n2025-01-01,AAA,50\n2025-01-02,AAA,50\n2025-01-03,AAA,60\n";
    std::string out = run(book);
    assert(near(num(out, "realized"), 15 * 60 - 15 * 50)); // 150
    assert(has(out, "\"sector\":\"T\",\"qty\":5,\"avgCost\":50,"));
    assert(has(out, "\"side\":\"SPLIT\",\"qty\":2,"));
    assert(has(out, "\"side\":\"BUY\",\"qty\":10,\"price\":100,")); // activity shows the trade as entered
    std::string rev = run("#securities\nh\nAAA,A,T\n#trades\nh\n2025-01-01,AAA,BUY,100,1\n"
                          "#splits\nh\n2025-01-03,AAA,0.1\n"
                          "#prices\nh\n2025-01-01,AAA,10\n2025-01-02,AAA,10\n2025-01-03,AAA,10\n");
    assert(has(rev, "\"sector\":\"T\",\"qty\":10,\"avgCost\":10,"));
    bool threw = false;
    try { run("#securities\nh\nAAA,A,T\n#trades\nh\n2025-01-01,AAA,BUY,10,100\n2025-01-03,AAA,SELL,21,50\n"
              "#splits\nh\n2025-01-02,AAA,2\n#prices\nh\n2025-01-01,AAA,50\n2025-01-03,AAA,50\n"); }
    catch (const std::runtime_error&) { threw = true; }
    assert(threw);
    threw = false;
    try { run(std::string(BOOK) + "#splits\nh\n2025-01-02,ZZZ,2\n"); } catch (const std::runtime_error&) { threw = true; }
    assert(threw);
}

int main() {
    splitsRestateEarlierTrades();
    labMath();
    labReport();
    feesAdjustBasisAndProceeds();
    cashEventsAndReturns();
    proceedsStayAsCash();
    bigDepositIsNotAGain();
    withdrawalsUseCash();
    dayChangeIgnoresTodaysBuys();
    moneyWeightedReturn();
    benchmarkBetaAlpha();
    tailAndDownsideRisk();
    trackingErrorAndInfoRatio();
    fifoMatchesOldestLotsFirst();
    oversellThrows();
    drawdownAndRollingVol();
    cashFlowsAreNotReturns();
    badInputIsRejected();
    contractIsVersioned();
    std::cout << "engine tests passed\n";
}
