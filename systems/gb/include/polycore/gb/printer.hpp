#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <vector>

#include "polycore/gb/serial.hpp"
#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Game Boy Printer (link port accessory), round 27.
//
// Wire protocol (Pan Docs / Nintendo GB Programming Manual):
//   $88 $33 cmd comp len_lo len_hi data... sum_lo sum_hi, then two $00
//   bytes. The printer answers $00 to every packet byte, $81 to the first
//   dummy byte and the status byte to the second dummy byte.
//
// Real commands: $01 Initialize, $04 Data (also Data-End when len = 0),
// $02 Print (4 data bytes), $0F Status, $08 Break. For compatibility with
// the round-27 brief, command $02 with a payload length other than 4 is
// accepted as a Data alias; command $04 with len = 0 both ends the data
// stream and answers the current status.
//
// The 30 fps output model advances the print head at exactly 30 Hz
// (accumulated from the 4.194304 MHz base clock) and prints one 16-dot band
// (640 bytes of 2bpp tile data) per 30 Hz tick. A complete 160x144 image is
// nine bands / 5760 bytes. This is the requested host-facing print cadence,
// not a measured mechanical speed of the real printer (~1.1 bands/s).
class Printer : public SerialDevice {
public:
    static constexpr int kWidth = 160;
    static constexpr int kHeight = 144;
    static constexpr int kBandHeight = 16;
    static constexpr int kBandBytes = 640;   // 160*16 pixels * 2bpp / 8
    static constexpr int kImageBytes = 5760; // 9 bands, 2bpp tile layout
    static constexpr int kMaxPayload = 640;  // per packet (compressed or not)
    static constexpr int kBufferMax = 8192;  // printer RAM (160x200 max)
    static constexpr int kTicksPerSecond = 30;
    static constexpr int kBaseClockHz = 4194304;

    Printer();

    void reset();

    // Link-port device connection (host wiring, not part of a save-state).
    void set_connected(bool connected) { connected_ = connected; }
    bool connected() const { return connected_; }

    // Serial device interface: response bits are generated before the host
    // clocks the byte, the sent byte is parsed after the 8th bit.
    bool device_connected() const override { return connected_; }
    uint8_t start_byte(uint8_t outgoing) override { return serial_start_byte(outgoing); }
    void end_byte(uint8_t sent) override { serial_end_byte(sent); }
    void abort_byte() override { serial_abort_byte(); }
    uint8_t serial_start_byte(uint8_t outgoing);
    void serial_end_byte(uint8_t sent);
    void serial_abort_byte();

    // Advances the 30 Hz print cadence by the given number of base clocks.
    void tick(int base_cycles);

    // Host-side printer faults (status bits 7 low battery, 6 other error,
    // 5 paper jam). Defaults are clear.
    void set_battery_low(bool low) { low_battery_ = low; }
    void set_paper_jam(bool jam) { paper_jam_ = jam; }
    void set_other_error(bool error) { other_error_ = error; }
    bool battery_low() const { return low_battery_; }
    bool paper_jam() const { return paper_jam_; }
    bool other_error() const { return other_error_; }

    // Status byte: bit0 checksum error, bit1 printing, bit2 image full,
    // bit3 unprocessed data, bit4 packet error, bit5 paper jam, bit6 other
    // error, bit7 low battery.
    uint8_t status() const;
    bool printing() const { return printing_; }
    bool has_unprocessed_data() const { return !job_data_.empty(); }
    int pending_bands() const { return pending_bands_; }
    uint32_t packets_received() const { return packets_received_; }
    uint32_t packet_errors() const { return packet_errors_; }
    uint32_t checksum_errors() const { return checksum_errors_; }
    uint8_t last_command() const { return last_command_; }
    uint32_t last_payload_length() const { return last_payload_length_; }
    uint8_t last_print_params(int index) const {
        return (index >= 0 && index < 4) ? print_params_[index] : 0;
    }

    // Image event (like the rumble event): one event per queued print job.
    // The getters expose the complete 160x144 image in Game Boy 2bpp tile
    // order (20x18 tiles, 16 bytes per tile; bit 1 of the colour is in the
    // second byte of each row). Unused bands stay 0x00.
    int width() const { return kWidth; }
    int height() const { return kHeight; }
    int image_size() const { return kImageBytes; }
    uint8_t image_byte(int index) const;
    // 2-bit colour (0..3) of pixel (x, y), or -1 when out of range.
    int pixel(int x, int y) const;
    uint32_t image_event_count() const { return image_events_; }
    void set_image_callback(std::function<void(const uint8_t*, size_t)> callback) {
        image_callback_ = std::move(callback);
    }
    void set_image_event_count(uint32_t count) { image_events_ = count; }
    const std::vector<uint8_t>& image() const { return image_; }

    // Save-state extension (round 27 GB27 payload).
    void serialize(StateIO& s);
    void reset_extension_state();

private:
    enum class ParseState : uint8_t {
        Magic0 = 0,
        Magic1,
        Command,
        Compression,
        LengthLo,
        LengthHi,
        Data,
        ChecksumLo,
        ChecksumHi,
        Ack,
        Status
    };

    bool connected_ = false;
    ParseState state_ = ParseState::Magic0;
    uint8_t command_ = 0;
    bool compressed_ = false;
    bool packet_error_ = false;
    uint32_t length_ = 0;
    uint16_t checksum_ = 0;
    uint16_t received_checksum_ = 0;
    std::vector<uint8_t> payload_;
    uint8_t last_command_ = 0;
    uint32_t last_payload_length_ = 0;
    uint8_t print_params_[4] = {};

    uint8_t status_bits_ = 0;  // bits 0..4 (runtime status)
    bool low_battery_ = false;
    bool paper_jam_ = false;
    bool other_error_ = false;

    std::vector<uint8_t> job_data_;
    std::vector<uint8_t> image_;
    bool printing_ = false;
    int pending_bands_ = 0;
    uint64_t print_accum_ = 0;  // base clocks * 30 (exact 30 Hz accumulator)
    uint32_t image_events_ = 0;
    uint32_t packets_received_ = 0;
    uint32_t packet_errors_ = 0;
    uint32_t checksum_errors_ = 0;
    std::function<void(const uint8_t*, size_t)> image_callback_;

    void process_byte(uint8_t value);
    void finalize_packet();
    void execute_command();
    void add_data_payload();
    bool decode_payload(const std::vector<uint8_t>& in, bool compressed);
    void start_print_job();
    void on_print_tick();
    void clear_job();
    void emit_image_event();
};

}  // namespace polycore::gb
