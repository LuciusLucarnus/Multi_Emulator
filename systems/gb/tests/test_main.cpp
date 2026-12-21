#include <cstdio>
#include <cstring>
#include <exception>
#include <string>

#include "test_framework.hpp"

int main(int argc, char** argv) {
    const char* filter = argc > 1 ? argv[1] : nullptr;
    int ran = 0;
    int failed_tests = 0;
    for (const auto& test : gbtest::registry()) {
        if (filter && std::strstr(test.name, filter) == nullptr) continue;
        ++ran;
        const int failures_before = gbtest::failures();
        try {
            test.fn();
        } catch (const std::exception& e) {
            gbtest::report_failure(__FILE__, __LINE__,
                                   std::string("unexpected exception: ") + e.what());
        } catch (...) {
            gbtest::report_failure(__FILE__, __LINE__, "unexpected unknown exception");
        }
        const bool ok = gbtest::failures() == failures_before;
        if (!ok) ++failed_tests;
        std::printf("[%s] %s\n", ok ? "PASS" : "FAIL", test.name);
    }
    std::printf("\n%d tests, %d checks, %d failures\n", ran, gbtest::checks(), gbtest::failures());
    return gbtest::failures() == 0 ? 0 : 1;
}
