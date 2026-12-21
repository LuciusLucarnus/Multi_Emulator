#pragma once

#include <cstdio>
#include <sstream>
#include <string>
#include <type_traits>
#include <vector>

namespace gbtest {

struct TestCase {
    const char* name;
    void (*fn)();
};

inline std::vector<TestCase>& registry() {
    static std::vector<TestCase> tests;
    return tests;
}

inline int& checks() {
    static int c = 0;
    return c;
}

inline int& failures() {
    static int f = 0;
    return f;
}

struct Registrar {
    Registrar(const char* name, void (*fn)()) { registry().push_back({name, fn}); }
};

inline void report_failure(const char* file, int line, const std::string& msg) {
    ++failures();
    std::printf("  FAIL %s:%d: %s\n", file, line, msg.c_str());
}

template <typename T>
inline void show_value(std::ostream& os, const T& v) {
    if constexpr (std::is_integral_v<T> || std::is_enum_v<T>) {
        os << static_cast<long long>(v);
    } else {
        os << v;
    }
}

template <typename A, typename B>
inline void check_eq(const A& actual, const B& expected, const char* expr_a, const char* expr_b,
                     const char* file, int line) {
    ++checks();
    if (!(actual == expected)) {
        std::ostringstream os;
        os << expr_a << " == " << expr_b << " (got ";
        show_value(os, actual);
        os << ", expected ";
        show_value(os, expected);
        os << ")";
        report_failure(file, line, os.str());
    }
}

}  // namespace gbtest

#define GB_TEST(name)                                              \
    static void test_##name();                                     \
    static ::gbtest::Registrar gbtest_reg_##name(#name, test_##name); \
    static void test_##name()

#define CHECK(cond)                                                          \
    do {                                                                     \
        ++::gbtest::checks();                                                \
        if (!(cond)) ::gbtest::report_failure(__FILE__, __LINE__, #cond);    \
    } while (0)

#define CHECK_EQ(actual, expected) \
    ::gbtest::check_eq((actual), (expected), #actual, #expected, __FILE__, __LINE__)

#define CHECK_MSG(cond, msg)                                                          \
    do {                                                                              \
        ++::gbtest::checks();                                                         \
        if (!(cond))                                                                  \
            ::gbtest::report_failure(__FILE__, __LINE__, std::string(#cond) + ": " + (msg)); \
    } while (0)
