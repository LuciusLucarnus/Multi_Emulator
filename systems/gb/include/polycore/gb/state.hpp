#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <type_traits>
#include <utility>
#include <vector>

namespace polycore::gb {

// Tiny binary (de)serializer used for save-states.
// Stores trivially copyable little-endian values; all supported hosts
// (x86-64, ARM64) are little-endian.
class StateIO {
public:
    StateIO() = default;

    explicit StateIO(std::vector<uint8_t> input)
        : reading_(true), data_(std::move(input)) {}

    static StateIO reader(std::vector<uint8_t> input) {
        return StateIO(std::move(input));
    }

    bool reading() const { return reading_; }
    bool writing() const { return !reading_; }
    bool ok() const { return ok_; }
    void fail() { ok_ = false; }

    const std::vector<uint8_t>& data() const { return data_; }
    std::vector<uint8_t> take() { return std::move(data_); }
    size_t size() const { return data_.size(); }
    size_t position() const { return pos_; }
    size_t remaining() const {
        return reading_ && pos_ <= data_.size() ? data_.size() - pos_ : 0;
    }

    template <typename T>
    void value(T& v) {
        static_assert(std::is_trivially_copyable<T>::value,
                      "StateIO::value needs a trivially copyable type");
        static_assert(!std::is_pointer<T>::value,
                      "StateIO::value must not be used with pointers");
        raw(&v, sizeof(T));
    }

    void boolean(bool& v) {
        uint8_t b = v ? 1 : 0;
        value(b);
        if (reading()) v = (b != 0);
    }

    template <typename T, size_t N>
    void array(T (&a)[N]) {
        static_assert(std::is_trivially_copyable<T>::value,
                      "StateIO::array needs trivially copyable elements");
        raw(a, sizeof(a));
    }

    void vector(std::vector<uint8_t>& v) {
        uint32_t n = static_cast<uint32_t>(v.size());
        value(n);
        if (!ok_) return;
        if (reading()) {
            if (n > (64u << 20)) {
                ok_ = false;
                return;
            }
            v.resize(n);
            if (n > 0) raw(v.data(), n);
        } else if (n > 0) {
            raw(v.data(), n);
        }
    }

    void raw(void* p, size_t n) {
        if (n == 0 || !ok_) return;
        if (!reading_) {
            const size_t old = data_.size();
            data_.resize(old + n);
            std::memcpy(data_.data() + old, p, n);
        } else {
            if (n > data_.size() - pos_) {
                ok_ = false;
                return;
            }
            std::memcpy(p, data_.data() + pos_, n);
            pos_ += n;
        }
    }

private:
    bool reading_ = false;
    bool ok_ = true;
    std::vector<uint8_t> data_;
    size_t pos_ = 0;
};

}  // namespace polycore::gb
