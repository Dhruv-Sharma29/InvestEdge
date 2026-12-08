#include "engine.hpp"
#include <algorithm>
#include <cmath>
#include <numeric>

namespace ie {

static double mean(const std::vector<double>& v) {
    return v.empty() ? 0 : std::accumulate(v.begin(), v.end(), 0.0) / v.size();
}

double covariance(const std::vector<double>& a, const std::vector<double>& b) {
    size_t n = std::min(a.size(), b.size());
    if (n < 2) return 0;
    double ma = mean(a), mb = mean(b), s = 0;
    for (size_t i = 0; i < n; ++i) s += (a[i] - ma) * (b[i] - mb);
    return s / (n - 1);
}

std::vector<double> drawdownSeries(const std::vector<double>& r) {
    std::vector<double> dd;
    double index = 1, peak = 1;
    for (double x : r) {
        index *= 1 + x;
        peak = std::max(peak, index);
        dd.push_back(index / peak - 1);
    }
    return dd;
}

// Sliding-window Welford update: O(1) per step, and unlike a running sum of squares
// it does not lose precision when the variance is tiny relative to the mean.
std::vector<double> rollingVol(const std::vector<double>& r, size_t w) {
    std::vector<double> out;
    if (w < 2) return out;
    double m = 0, m2 = 0;
    for (size_t i = 0; i < r.size(); ++i) {
        double x = r[i];
        if (i < w) {                       // fill the window
            double d = x - m;
            m += d / (i + 1);
            m2 += d * (x - m);
        } else {                           // slide: x enters, y leaves
            double y = r[i - w], nm = m + (x - y) / w;
            m2 += (x - y) * (x - nm + y - m);
            m = nm;
        }
        if (i + 1 >= w) out.push_back(std::sqrt(std::max(m2 / (w - 1), 0.0)) * std::sqrt(252.0));
    }
    return out;
}

BenchmarkStats benchmarkStats(const std::vector<double>& p, const std::vector<double>& b) {
    BenchmarkStats s;
    double vb = covariance(b, b), vp = covariance(p, p), c = covariance(p, b);
    if (vb <= 0) return s;
    s.beta = c / vb;
    s.alpha = (mean(p) - s.beta * mean(b)) * 252;
    s.correlation = vp > 0 ? c / std::sqrt(vp * vb) : 0;

    std::vector<double> active;
    for (size_t i = 0; i < std::min(p.size(), b.size()); ++i) active.push_back(p[i] - b[i]);
    s.trackingError = std::sqrt(covariance(active, active)) * std::sqrt(252.0);
    s.infoRatio = s.trackingError > 0 ? mean(active) * 252 / s.trackingError : 0;
    return s;
}

RiskStats riskStats(const std::vector<double>& r) {
    RiskStats s;
    if (r.size() < 2) return s;
    double sd = std::sqrt(covariance(r, r));
    s.annVol = sd * std::sqrt(252.0);
    s.sharpe = sd > 0 ? mean(r) / sd * std::sqrt(252.0) : 0;

    auto dd = drawdownSeries(r);
    s.maxDrawdown = *std::min_element(dd.begin(), dd.end());

    std::vector<double> sorted = r;
    std::sort(sorted.begin(), sorted.end());
    size_t k = static_cast<size_t>(0.05 * (sorted.size() - 1));
    s.var95 = std::max(0.0, -sorted[k]);
    s.es95 = std::max(0.0, -std::accumulate(sorted.begin(), sorted.begin() + k + 1, 0.0) / (k + 1));

    double down = 0;
    for (double x : r) if (x < 0) down += x * x;
    double dd2 = std::sqrt(down / r.size());
    s.sortino = dd2 > 0 ? mean(r) / dd2 * std::sqrt(252.0) : 0;

    double idx = 1;
    for (double x : r) idx *= 1 + x;
    s.totalReturn = idx - 1;
    return s;
}

// Howard Hinnant's days_from_civil.
long daysFromCivil(const std::string& iso) {
    long y = std::stol(iso.substr(0, 4));
    unsigned m = std::stoul(iso.substr(5, 2)), d = std::stoul(iso.substr(8, 2));
    y -= m <= 2;
    long era = (y >= 0 ? y : y - 399) / 400;
    unsigned yoe = static_cast<unsigned>(y - era * 400);
    unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + static_cast<long>(doe) - 719468;
}

// Future-value form: every flow grown to the last day at rate g per span must equal endValue.
// With money only flowing in, f(g) rises with g, so there is one root. The bracket starts at
// (-1, 1] and the top is widened tenfold until the sign changes, so a big late deposit that
// gained a lot still solves. Solving per span rather than per year keeps short histories from
// overflowing. ponytail: with withdrawals there can be two roots; this returns the one in the
// first bracket found, and NaN if no sign change exists up to 1e12.
double moneyWeightedReturn(const std::vector<long>& days, const std::vector<double>& flows, double endValue) {
    if (days.empty()) return std::nan("");
    long T = days.back();
    double span = static_cast<double>(T - days.front());
    if (span < 1) return std::nan("");
    auto f = [&](double g) {
        double s = -endValue;
        for (size_t i = 0; i < flows.size(); ++i) s += flows[i] * std::pow(1 + g, (T - days[i]) / span);
        return s;
    };
    double lo = -1 + 1e-12, hi = 1, flo = f(lo), fhi = f(hi);
    if (flo == 0) return lo;
    while (flo * fhi > 0 && hi < 1e12) { hi *= 10; fhi = f(hi); }
    if (fhi == 0) return hi;
    if (flo * fhi > 0) return std::nan("");
    for (int k = 0; k < 300; ++k) {
        double mid = (lo + hi) / 2, fm = f(mid);
        if ((fm < 0) == (flo < 0)) { lo = mid; flo = fm; } else hi = mid;
    }
    return (lo + hi) / 2;
}

} // namespace ie
