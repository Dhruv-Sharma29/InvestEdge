#include "engine.hpp"
#include <iostream>

int main() {
    std::ios::sync_with_stdio(false);
    try {
        ie::writeReport(ie::parseInput(std::cin), std::cout);
    } catch (const std::exception& e) {
        std::cerr << "engine: " << e.what() << '\n';
        return 1;
    }
    return 0;
}
