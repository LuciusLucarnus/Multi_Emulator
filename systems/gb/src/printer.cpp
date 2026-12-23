#include "polycore/gb/printer.hpp"

#include <algorithm>
#include <cstring>

namespace polycore::gb {

Printer::Printer() { reset(); }

void Printer::reset() {
    reset_extension_state();
}

void Printer::reset_extension_state() {
    state_ = ParseState::Magic0;
    command_ = 0;
    compressed_ = false;
    packet_error_ = false;
    length_ = 0;
    checksum_ = 0;
    received_checksum_ = 0;
    payload_.clear();
    last_command_ = 0;
    last_payload_length_ = 0;
    std::memset(print_params_, 0, sizeof(print_params_));
    status_bits_ = 0;
    low_battery_ = false;
    paper_jam_ = false;
    other_error_ = false;
    job_data_.clear();
    image_.assign(kImageBytes, 0);
    printing_ = false;
    pending_bands_ = 0;
    print_accum_ = 0;
    image_events_ = 0;
    packets_received_ = 0;
    packet_errors_ = 0;
    checksum_errors_ = 0;
}

uint8_t Printer::status() const {
    uint8_t v = status_bits_ & 0x1F;
    if (paper_jam_) v |= 0x20;
    if (other_error_) v |= 0x40;
    if (low_battery_) v |= 0x80;
    return v;
}

uint8_t Printer::serial_start_byte(uint8_t outgoing) {
    (void)outgoing;
    if (!connected_) return 0xFF;
    if (state_ == ParseState::Ack) return 0x81;
    if (state_ == ParseState::Status) return status();
    return 0x00;
}

void Printer::serial_end_byte(uint8_t sent) {
    if (!connected_) return;
    process_byte(sent);
}

void Printer::serial_abort_byte() {
    // A truncated serial byte is not part of the packet stream. The parser
    // stays at the same byte boundary and waits for the next complete byte.
}

void Printer::process_byte(uint8_t value) {
    switch (state_) {
        case ParseState::Magic0:
            if (value == 0x88) state_ = ParseState::Magic1;
            break;
        case ParseState::Magic1:
            if (value == 0x33) {
                state_ = ParseState::Command;
                checksum_ = 0;
                received_checksum_ = 0;
                payload_.clear();
                payload_.reserve(kMaxPayload);
                packet_error_ = false;
                compressed_ = false;
                length_ = 0;
                command_ = 0;
            } else if (value != 0x88) {
                state_ = ParseState::Magic0;
            }
            break;
        case ParseState::Command:
            command_ = value;
            last_command_ = value;
            checksum_ = uint16_t(checksum_ + value);
            state_ = ParseState::Compression;
            break;
        case ParseState::Compression:
            if (value > 1) packet_error_ = true;
            compressed_ = value != 0;
            checksum_ = uint16_t(checksum_ + value);
            state_ = ParseState::LengthLo;
            break;
        case ParseState::LengthLo:
            length_ = uint32_t(value);
            checksum_ = uint16_t(checksum_ + value);
            state_ = ParseState::LengthHi;
            break;
        case ParseState::LengthHi:
            length_ |= uint32_t(value) << 8;
            checksum_ = uint16_t(checksum_ + value);
            last_payload_length_ = length_;
            payload_.clear();
            if (length_ > uint32_t(kMaxPayload)) {
                packet_error_ = true;
                // Consume the announced bytes without storing them.
                state_ = ParseState::Data;
            } else {
                state_ = length_ > 0 ? ParseState::Data : ParseState::ChecksumLo;
            }
            break;
        case ParseState::Data:
            checksum_ = uint16_t(checksum_ + value);
            if (length_ <= uint32_t(kMaxPayload)) {
                payload_.push_back(value);
                if (payload_.size() >= length_) state_ = ParseState::ChecksumLo;
            } else {
                if (payload_.size() < length_) payload_.push_back(0);
                if (payload_.size() >= length_) {
                    payload_.clear();
                    state_ = ParseState::ChecksumLo;
                }
            }
            break;
        case ParseState::ChecksumLo:
            received_checksum_ = value;
            state_ = ParseState::ChecksumHi;
            break;
        case ParseState::ChecksumHi:
            received_checksum_ |= uint16_t(value) << 8;
            ++packets_received_;
            state_ = ParseState::Ack;
            finalize_packet();
            break;
        case ParseState::Ack:
            // Host sends the first dummy $00; our response was $81.
            state_ = ParseState::Status;
            break;
        case ParseState::Status:
            // Host sends the second dummy $00; our response was the status.
            state_ = ParseState::Magic0;
            break;
    }
}

void Printer::finalize_packet() {
    if (received_checksum_ != checksum_) {
        status_bits_ = uint8_t(status_bits_ | 0x01);
        ++checksum_errors_;
        ++packet_errors_;
        return;
    }
    // A valid packet clears the sticky checksum/packet error flags.
    status_bits_ = uint8_t(status_bits_ & ~(0x01 | 0x10));
    if (packet_error_) {
        status_bits_ = uint8_t(status_bits_ | 0x10);
        ++packet_errors_;
    }
    execute_command();
}

void Printer::clear_job() {
    job_data_.clear();
    printing_ = false;
    pending_bands_ = 0;
    status_bits_ = uint8_t(status_bits_ & ~(0x02 | 0x04 | 0x08 | 0x10));
}

void Printer::execute_command() {
    switch (command_) {
        case 0x01:  // Initialize: clears the printer image buffer.
            clear_job();
            image_.assign(kImageBytes, 0);
            status_bits_ = 0;
            break;
        case 0x04:  // Data, or Data-End when the payload is empty.
            if (payload_.empty()) {
                start_print_job();
            } else {
                add_data_payload();
            }
            break;
        case 0x02:  // Print (4 bytes), or Data alias for other lengths.
            if (payload_.size() == 4) {
                for (int i = 0; i < 4; ++i) print_params_[i] = payload_[size_t(i)];
                start_print_job();
            } else if (!payload_.empty()) {
                add_data_payload();
            }
            break;
        case 0x0F:  // Status inquiry.
            if (!payload_.empty()) {
                status_bits_ = uint8_t(status_bits_ | 0x10);
                ++packet_errors_;
            }
            break;
        case 0x08:  // Break: cancels the current job and buffer.
            clear_job();
            break;
        default:
            status_bits_ = uint8_t(status_bits_ | 0x10);
            ++packet_errors_;
            break;
    }
}

bool Printer::decode_payload(const std::vector<uint8_t>& in, bool compressed) {
    if (!compressed) {
        for (uint8_t b : in) {
            if (job_data_.size() >= size_t(kBufferMax)) {
                status_bits_ = uint8_t(status_bits_ | 0x10);
                return false;
            }
            job_data_.push_back(b);
        }
        return true;
    }
    size_t i = 0;
    while (i < in.size()) {
        const uint8_t ctrl = in[i++];
        if (ctrl < 0x80) {
            const size_t count = size_t(ctrl) + 1;
            if (i + count > in.size()) {
                status_bits_ = uint8_t(status_bits_ | 0x10);
                return false;
            }
            for (size_t k = 0; k < count; ++k) {
                if (job_data_.size() >= size_t(kBufferMax)) {
                    status_bits_ = uint8_t(status_bits_ | 0x04);
                    return false;
                }
                job_data_.push_back(in[i + k]);
            }
            i += count;
        } else {
            const size_t count = size_t(ctrl & 0x7F) + 2;
            if (i >= in.size()) {
                status_bits_ = uint8_t(status_bits_ | 0x10);
                return false;
            }
            const uint8_t value = in[i++];
            for (size_t k = 0; k < count; ++k) {
                if (job_data_.size() >= size_t(kBufferMax)) {
                    status_bits_ = uint8_t(status_bits_ | 0x04);
                    return false;
                }
                job_data_.push_back(value);
            }
        }
    }
    return true;
}

void Printer::add_data_payload() {
    if (printing_) {
        // The printer accepts new data only after the previous job is done.
        status_bits_ = uint8_t(status_bits_ | 0x10);
        ++packet_errors_;
        return;
    }
    if (packet_error_) return;
    if (!decode_payload(payload_, compressed_)) {
        ++packet_errors_;
        return;
    }
    if (!job_data_.empty()) status_bits_ = uint8_t(status_bits_ | 0x08);
    if (job_data_.size() >= size_t(kImageBytes)) {
        status_bits_ = uint8_t(status_bits_ | 0x04);
    }
}

void Printer::start_print_job() {
    if (job_data_.empty()) return;
    print_accum_ = 0;
    image_.assign(kImageBytes, 0);
    const size_t copy = std::min(job_data_.size(), size_t(kImageBytes));
    if (copy > 0) std::memcpy(image_.data(), job_data_.data(), copy);
    const int total_bands = int((copy + size_t(kBandBytes) - 1) / size_t(kBandBytes));
    pending_bands_ = std::min(total_bands, kImageBytes / kBandBytes);
    if (pending_bands_ <= 0) return;
    printing_ = true;
    status_bits_ = uint8_t(status_bits_ | 0x02 | 0x08);
    if (job_data_.size() >= size_t(kImageBytes)) status_bits_ = uint8_t(status_bits_ | 0x04);
    emit_image_event();
}

void Printer::emit_image_event() {
    ++image_events_;
    if (image_callback_) image_callback_(image_.data(), image_.size());
}

void Printer::tick(int base_cycles) {
    if (base_cycles <= 0 || !printing_) return;
    // Exact 30 Hz accumulator: units are base clocks * 30, so the threshold
    // is 4,194,304 and fractional 1/30 periods accumulate without rounding.
    print_accum_ += uint64_t(base_cycles) * uint64_t(kTicksPerSecond);
    const uint64_t threshold = uint64_t(kBaseClockHz);
    while (print_accum_ >= threshold) {
        print_accum_ -= threshold;
        on_print_tick();
    }
}

void Printer::on_print_tick() {
    if (!printing_ || pending_bands_ <= 0) return;
    --pending_bands_;
    if (pending_bands_ == 0) {
        printing_ = false;
        job_data_.clear();
        status_bits_ = uint8_t(status_bits_ & ~(0x02 | 0x04 | 0x08 | 0x10));
    }
}

uint8_t Printer::image_byte(int index) const {
    if (index < 0 || index >= int(image_.size())) return 0;
    return image_[size_t(index)];
}

int Printer::pixel(int x, int y) const {
    if (x < 0 || x >= kWidth || y < 0 || y >= kHeight) return -1;
    if (image_.size() < size_t(kImageBytes)) return 0;
    const size_t tile = size_t((y / 8) * 20 + (x / 8));
    const size_t base = tile * 16 + size_t(y % 8) * 2;
    const uint8_t bit = uint8_t(0x80u >> (x % 8));
    const uint8_t lo = image_[base];
    const uint8_t hi = image_[base + 1];
    return ((lo & bit) ? 1 : 0) | ((hi & bit) ? 2 : 0);
}

void Printer::serialize(StateIO& s) {
    uint8_t st = uint8_t(state_);
    s.value(st);
    if (s.reading()) {
        if (!s.ok() || st > uint8_t(ParseState::Status)) {
            s.fail();
            return;
        }
        state_ = ParseState(st);
    }
    s.value(command_);
    s.boolean(compressed_);
    s.boolean(packet_error_);
    s.value(length_);
    s.value(checksum_);
    s.value(received_checksum_);
    s.vector(payload_);
    s.value(last_command_);
    s.value(last_payload_length_);
    s.array(print_params_);
    s.value(status_bits_);
    s.boolean(low_battery_);
    s.boolean(paper_jam_);
    s.boolean(other_error_);
    s.vector(job_data_);
    s.vector(image_);
    s.boolean(printing_);
    s.value(pending_bands_);
    s.value(print_accum_);
    s.value(image_events_);
    s.value(packets_received_);
    s.value(packet_errors_);
    s.value(checksum_errors_);
    if (s.reading() && s.ok()) {
        if (image_.size() != size_t(kImageBytes) || pending_bands_ < 0 ||
            pending_bands_ > kImageBytes / kBandBytes || job_data_.size() > size_t(kBufferMax)) {
            s.fail();
        }
    }
}

}  // namespace polycore::gb
