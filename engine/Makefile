CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -pedantic
SRC := src/ledger.cpp src/risk.cpp src/report.cpp
HDR := src/engine.hpp

build/investedge-engine: $(SRC) src/main.cpp $(HDR)
	@mkdir -p build
	$(CXX) $(CXXFLAGS) $(SRC) src/main.cpp -o $@

build/test_engine: $(SRC) tests/test_engine.cpp $(HDR)
	@mkdir -p build
	$(CXX) $(CXXFLAGS) -Isrc $(SRC) tests/test_engine.cpp -o $@

test: build/test_engine
	./build/test_engine

clean:
	rm -rf build

.PHONY: test clean
