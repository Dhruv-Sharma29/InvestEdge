// InvestEdge analytics engine.
// Reads securities, trades and daily closes as CSV sections on stdin,
// writes one JSON report on stdout. No third-party dependencies.
#pragma once
#include <deque>
#include <iosfwd>
#include <map>
#include <string>
#include <vector>

namespace ie {

struct Security { std::string symbol, name, sector; };
struct Trade    { std::string date, symbol; bool buy; double qty, price; };
struct Lot      { double qty, price; };
struct Realized { std::string date, symbol; double qty, proceeds, cost; };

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

struct Input {
    std::vector<Security> securities;
    std::vector<Trade> trades;                     // sorted by date
    std::vector<std::string> dates;                // sorted, unique
    std::map<std::string, std::vector<double>> closes; // symbol -> close per date (gaps forward-filled)
    std::string benchmark;                         // optional; must have closes
};
Input parseInput(std::istream& in);
void writeReport(const Input& in, std::ostream& out);

} // namespace ie
