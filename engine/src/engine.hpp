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
    double totalReturn = 0; // compounded
};
RiskStats riskStats(const std::vector<double>& returns);
std::vector<double> drawdownSeries(const std::vector<double>& returns);
std::vector<double> rollingVol(const std::vector<double>& returns, size_t window);
double covariance(const std::vector<double>& a, const std::vector<double>& b);

struct Input {
    std::vector<Security> securities;
    std::vector<Trade> trades;                     // sorted by date
    std::vector<std::string> dates;                // sorted, unique
    std::map<std::string, std::vector<double>> closes; // symbol -> close per date (gaps forward-filled)
};
Input parseInput(std::istream& in);
void writeReport(const Input& in, std::ostream& out);

} // namespace ie
