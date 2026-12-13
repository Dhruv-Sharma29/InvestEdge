// InvestEdge analytics engine.
// Reads securities, trades, cash events and daily closes as CSV sections on stdin,
// writes one JSON report on stdout. No third-party dependencies.
#pragma once
#include <cstdint>
#include <deque>
#include <iosfwd>
#include <map>
#include <string>
#include <vector>

namespace ie {

struct Security { std::string symbol, name, sector; };
struct Trade    { std::string date, symbol; bool buy; double qty, price, fee = 0; };
struct Lot      { double qty, price; };                       // price includes the buy fee
struct Realized { std::string date, symbol; double qty, proceeds, cost; }; // proceeds net of the sell fee

// Cash that is not a trade. DEPOSIT and WITHDRAWAL are external flows; DIVIDEND and FEE are
// income and cost inside the portfolio, so they count toward returns.
struct CashEvent { std::string date, type, symbol; double amount; };

// A stock split: ratio = new shares per old share (2 = 2-for-1, 0.1 = 1-for-10). Closes are
// split-adjusted, so trades dated before the split are restated (qty * ratio, price / ratio)
// before the replay; cost and proceeds do not change.
struct Split { std::string date, symbol; double ratio; };

// FIFO lot ledger: every sell consumes the oldest open lots first,
// so realized P&L and remaining cost basis are both exact.
class Ledger {
public:
    double apply(const Trade& t);              // returns realized P&L (0 for buys); throws on oversell
    double qty(const std::string& sym) const;
    double cost(const std::string& sym) const; // cost basis of open lots
    const std::map<std::string, std::deque<Lot>>& lots() const { return lots_; }
    const std::vector<Realized>& realized() const { return realized_; }
private:
    std::map<std::string, std::deque<Lot>> lots_;
    std::vector<Realized> realized_;
};

// Risk statistics over a series of daily simple returns.
struct RiskStats {
    double annVol = 0;      // stdev * sqrt(252)
    double sharpe = 0;      // annualized, risk-free rate = 0
    double maxDrawdown = 0; // most negative peak-to-trough, e.g. -0.18
    double var95 = 0;       // 1-day historical VaR as a positive loss fraction
    double es95 = 0;        // Expected Shortfall: mean of returns at or below the VaR return, as a positive loss
    double sortino = 0;     // mean / downside deviation * sqrt(252); target 0, downside dev = sqrt(sum(min(r,0)^2) / n)
    double totalReturn = 0; // compounded
};
RiskStats riskStats(const std::vector<double>& returns);
std::vector<double> drawdownSeries(const std::vector<double>& returns);
std::vector<double> rollingVol(const std::vector<double>& returns, size_t window);
double covariance(const std::vector<double>& a, const std::vector<double>& b);

// Portfolio vs benchmark over aligned daily returns (risk-free rate = 0).
struct BenchmarkStats {
    double beta = 0;        // cov(p, b) / var(b)
    double alpha = 0;       // annualized: (mean(p) - beta * mean(b)) * 252
    double correlation = 0;
    double trackingError = 0; // sample stdev of (p - b) * sqrt(252)
    double infoRatio = 0;     // mean(p - b) * 252 / trackingError
};
BenchmarkStats benchmarkStats(const std::vector<double>& port, const std::vector<double>& bench);

// Days since 1970-01-01 for an ISO YYYY-MM-DD date.
long daysFromCivil(const std::string& iso);
// Money-weighted return over the whole span days.front()..days.back() (an IRR measured per span,
// not per year). flows[i] is the net amount paid into the portfolio on days[i]; endValue is its
// value on the last day. NaN when no rate balances them. Annualize with (1+g)^(365/span) - 1.
double moneyWeightedReturn(const std::vector<long>& days, const std::vector<double>& flows, double endValue);

// Input/output contract. Minor: fields only added. Major: a field removed, renamed or changing
// meaning; callers check the major. tests/fixtures/output_shape.txt pins the output's structure.
inline constexpr const char* CONTRACT_VERSION = "1.2";
inline constexpr const char* ENGINE_VERSION = "1.3.0";

// Portfolio lab, run only when the input has a #lab or #shocks section.
struct LabParams { bool on = false; double maxWeight = 0.4; int paths = 2000, horizon = 252; std::uint64_t seed = 1; };
struct Shock { std::string scope, target; double move; }; // scope: market (times beta), sector or symbol

struct Input {
    std::vector<Security> securities;
    std::vector<Trade> trades;                     // sorted by date
    std::vector<CashEvent> cash;                   // sorted by date
    std::vector<Split> splits;                     // sorted by date
    std::vector<std::string> dates;                // sorted, unique
    std::map<std::string, std::vector<double>> closes; // symbol -> close per date (gaps forward-filled)
    std::string benchmark;                         // optional; must have closes
    LabParams lab;
    std::vector<Shock> shocks;                     // one hypothetical scenario each
};
Input parseInput(std::istream& in);
void writeReport(const Input& in, std::ostream& out);

using Matrix = std::vector<std::vector<double>>;
struct SplitMix64 { std::uint64_t state; std::uint64_t next(); };
struct LabPoint { double lambda, ret, vol; std::vector<double> w; };
struct Band { int day; double p5, p25, p50, p75, p95; };
struct MonteCarlo { std::vector<Band> bands; double probLoss = 0; };
std::vector<double> projectCappedSimplex(const std::vector<double>& v, double cap);
std::vector<double> meanVariance(const Matrix& cov, const std::vector<double>& mu, double lambda, double cap,
                                 std::vector<double> start);
LabPoint labPoint(const Matrix& cov, const std::vector<double>& mu, double lambda, std::vector<double> w);
std::vector<LabPoint> efficientFrontier(const Matrix& cov, const std::vector<double>& mu, double cap, size_t points);
MonteCarlo monteCarlo(const std::vector<double>& daily, double start, int paths, int horizon, std::uint64_t seed);

} // namespace ie
