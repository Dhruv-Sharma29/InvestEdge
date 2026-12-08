// Portfolio lab: long-only mean-variance optimization and a bootstrap Monte Carlo.
#include "engine.hpp"
#include <algorithm>
#include <cmath>
#include <numeric>

namespace ie {

std::uint64_t SplitMix64::next() {
    std::uint64_t z = (state += 0x9E3779B97F4A7C15ULL);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
    return z ^ (z >> 31);
}

// Closest point to v with 0 <= w <= cap and sum(w) = 1: w = clamp(v - tau, 0, cap), where the
// sum falls as tau rises, so tau is found by bisection. Needs cap * size >= 1.
std::vector<double> projectCappedSimplex(const std::vector<double>& v, double cap) {
    double lo = *std::min_element(v.begin(), v.end()) - cap, hi = *std::max_element(v.begin(), v.end());
    auto filled = [&](double t) {
        double s = 0;
        for (double x : v) s += std::clamp(x - t, 0.0, cap);
        return s;
    };
    for (int k = 0; k < 200; ++k) {
        double mid = (lo + hi) / 2;
        (filled(mid) > 1 ? lo : hi) = mid;
    }
    std::vector<double> w;
    for (double x : v) w.push_back(std::clamp(x - (lo + hi) / 2, 0.0, cap));
    return w;
}

// Minimizes w'Sw - lambda * mu'w over the capped simplex: accelerated projected gradient with
// step 1/L (L bounds the gradient's Lipschitz constant 2 * max eigenvalue by the largest row sum),
// restarting the momentum whenever it points uphill.
std::vector<double> meanVariance(const Matrix& S, const std::vector<double>& mu, double lambda, double cap,
                                 std::vector<double> w) {
    const size_t n = mu.size();
    double L = 0;
    for (auto& row : S) {
        double s = 0;
        for (double x : row) s += std::fabs(x);
        L = std::max(L, 2 * s);
    }
    if (L <= 0) L = 1;
    std::vector<double> y = w, v(n);
    double t = 1;
    for (int it = 0; it < 200000; ++it) {
        for (size_t i = 0; i < n; ++i) {
            double g = -lambda * mu[i];
            for (size_t k = 0; k < n; ++k) g += 2 * S[i][k] * y[k];
            v[i] = y[i] - g / L;
        }
        auto x = projectCappedSimplex(v, cap);
        double step = 0, uphill = 0;
        for (size_t i = 0; i < n; ++i) {
            step = std::max(step, std::fabs(x[i] - w[i]));
            uphill += (y[i] - x[i]) * (x[i] - w[i]);
        }
        double t2 = (1 + std::sqrt(1 + 4 * t * t)) / 2;
        if (uphill > 0) { t = 1; y = x; }
        else {
            for (size_t i = 0; i < n; ++i) y[i] = x[i] + (t - 1) / t2 * (x[i] - w[i]);
            t = t2;
        }
        w = std::move(x);
        if (step < 1e-14) break;
    }
    return w;
}

LabPoint labPoint(const Matrix& S, const std::vector<double>& mu, double lambda, std::vector<double> w) {
    double ret = 0, var = 0;
    for (size_t i = 0; i < w.size(); ++i) {
        ret += w[i] * mu[i];
        for (size_t k = 0; k < w.size(); ++k) var += w[i] * S[i][k] * w[k];
    }
    return {lambda, ret, std::sqrt(std::max(var, 0.0)), std::move(w)};
}

// From the minimum-variance portfolio (lambda = 0) to the highest return the cap allows, at evenly
// spaced returns. The return of the optimum rises with lambda, so each point bisects lambda.
std::vector<LabPoint> efficientFrontier(const Matrix& S, const std::vector<double>& mu, double cap, size_t points) {
    const size_t n = mu.size();
    auto solve = [&](double lambda, const std::vector<double>& from) {
        return labPoint(S, mu, lambda, meanVariance(S, mu, lambda, cap, from));
    };
    LabPoint lo = solve(0, std::vector<double>(n, 1.0 / n));

    std::vector<size_t> order(n);
    std::iota(order.begin(), order.end(), 0);
    std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return mu[a] > mu[b]; });
    double rmax = 0, left = 1;
    for (size_t i : order) { double x = std::min(cap, left); rmax += x * mu[i]; left -= x; }

    LabPoint hi = lo;
    for (double lambda = 1e-3; hi.ret < rmax - 1e-9 * (1 + std::fabs(rmax)) && lambda < 1e12; lambda *= 2)
        hi = solve(lambda, hi.w);
    if (hi.ret - lo.ret < 1e-12) return {lo};

    std::vector<LabPoint> out{lo};
    for (size_t k = 1; k + 1 < points; ++k) {
        double target = lo.ret + (hi.ret - lo.ret) * k / (points - 1);
        double a = out.back().lambda, b = hi.lambda;
        LabPoint p = out.back();
        for (int it = 0; it < 60 && std::fabs(p.ret - target) > 1e-9 * (hi.ret - lo.ret); ++it) {
            p = solve((a + b) / 2, p.w);
            (p.ret < target ? a : b) = p.lambda;
        }
        out.push_back(p);
    }
    out.push_back(hi);
    return out;
}

// Each path draws whole days, with replacement, from the past daily returns. Draws run day by day
// across all paths (path order within a day), index = next() % size.
MonteCarlo monteCarlo(const std::vector<double>& daily, double start, int paths, int horizon, std::uint64_t seed) {
    SplitMix64 rng{seed};
    std::vector<double> v(paths, start), sorted;
    MonteCarlo mc;
    auto record = [&](int day) {
        sorted = v;
        std::sort(sorted.begin(), sorted.end());
        auto q = [&](double p) { return sorted[static_cast<size_t>(p * (paths - 1))]; };
        mc.bands.push_back({day, q(0.05), q(0.25), q(0.5), q(0.75), q(0.95)});
    };
    record(0);
    for (int d = 1; d <= horizon; ++d) {
        for (double& x : v) x *= 1 + daily[rng.next() % daily.size()];
        if (d % 5 == 0 || d == horizon) record(d);
    }
    mc.probLoss = static_cast<double>(std::count_if(v.begin(), v.end(), [&](double x) { return x < start; })) / paths;
    return mc;
}

} // namespace ie
