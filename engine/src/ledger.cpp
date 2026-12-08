#include "engine.hpp"
#include <algorithm>
#include <stdexcept>

namespace ie {

constexpr double EPS = 1e-9;

double Ledger::apply(const Trade& t) {
    auto& q = lots_[t.symbol];
    if (t.buy) {
        q.push_back({t.qty, t.price + t.fee / t.qty});
        return 0;
    }
    if (qty(t.symbol) + EPS < t.qty)
        throw std::runtime_error("sell of " + t.symbol + " on " + t.date + " exceeds open position");

    double need = t.qty, cost = 0;
    while (need > EPS) {
        Lot& lot = q.front();
        double take = std::min(need, lot.qty);
        cost += take * lot.price;
        lot.qty -= take;
        need -= take;
        if (lot.qty <= EPS) q.pop_front();
    }
    double proceeds = t.qty * t.price - t.fee;
    realized_.push_back({t.date, t.symbol, t.qty, proceeds, cost});
    return proceeds - cost;
}

double Ledger::qty(const std::string& sym) const {
    auto it = lots_.find(sym);
    double s = 0;
    if (it != lots_.end()) for (const Lot& l : it->second) s += l.qty;
    return s;
}

double Ledger::cost(const std::string& sym) const {
    auto it = lots_.find(sym);
    double s = 0;
    if (it != lots_.end()) for (const Lot& l : it->second) s += l.qty * l.price;
    return s;
}

} // namespace ie
