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

# Cross-check the engine against an independent Python implementation on a frozen fixture.
check: build/investedge-engine
	./build/investedge-engine < tests/fixtures/sample_input.csv > build/sample_output.json
	python3 tests/reference_check.py tests/fixtures/sample_input.csv build/sample_output.json
	python3 tests/shape_check.py build/sample_output.json tests/fixtures/output_shape.txt

clean:
	rm -rf build

.PHONY: test check clean
