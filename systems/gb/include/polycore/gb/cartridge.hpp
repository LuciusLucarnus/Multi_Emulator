#pragma once

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

#include "polycore/gb/state.hpp"

namespace polycore::gb {

enum class Mapper { RomOnly, MBC1, MBC2, MBC3, MBC5, MBC7, Unsupported };

struct CartridgeHeader {
    std::string title;
    uint8_t cgb_flag = 0;      // raw byte at 0x0143
    bool cgb_support = false;  // 0x80 (CGB enhanced) or 0xC0 (CGB only)
    bool cgb_only = false;     // 0xC0
    uint8_t cart_type = 0;     // 0x0147
    uint8_t rom_size_code = 0; // 0x0148
    uint8_t ram_size_code = 0; // 0x0149
    uint8_t version = 0;       // 0x014C
    uint8_t header_checksum = 0;
    bool checksum_ok = false;
    bool has_ram = false;
    bool has_battery = false;
    bool has_rtc = false;
    bool has_rumble = false;
};

// MBC3 real-time clock. Counts wall-clock seconds (injectable time source for
// tests), supports the halt bit, the 9-bit day counter and the day carry flag.
class Rtc {
public:
    static constexpr uint32_t kSecondsPerDay = 86400;
    static constexpr uint32_t kDays = 512;
    static constexpr uint32_t kCycleSeconds = kSecondsPerDay * kDays;

    Rtc();

    void reset();
    // Replaces the host clock (must return unix-like seconds). Empty = system clock.
    void set_time_source(std::function<uint32_t()> source);
    uint32_t host_now() const;

    void latch();                               // copy live time into the latched registers
    uint8_t read_register(uint8_t index) const; // 0..4 = S, M, H, DL, DH
    void write_register(uint8_t index, uint8_t value);

    uint32_t live_seconds(); // synced live RTC seconds since RTC epoch (for tests/debug)
    bool halted() const { return halt_ != 0; }
    bool carry() const { return carry_ != 0; }

    // Save-file persistence: export the current time and host timestamp, and
    // restore it later while adding the host time that passed in between.
    void persist_export(uint32_t& seconds, uint8_t& flags, uint32_t& saved_host);
    void persist_import(uint32_t seconds, uint8_t flags, uint32_t saved_host);

    void serialize(StateIO& s);

private:
    std::function<uint32_t()> source_;
    uint32_t base_host_ = 0;
    uint32_t seconds_ = 0;
    uint8_t halt_ = 0;
    uint8_t carry_ = 0;
    uint8_t latched_[5] = {0, 0, 0, 0, 0};

    void sync();
    void encode_latched();
};

// Cartridge: header parsing, MBC1 / MBC2 / MBC3 (+RTC) / MBC5 banking,
// ROM-only carts, external RAM and RTC registers.
class Cartridge {
public:
    static constexpr size_t kRtcTrailerSize = 16;  // "RTC1" trailer in .sav files

    Cartridge();

    // Loads a ROM image. On failure returns false and (optionally) sets `error`.
    bool load(std::vector<uint8_t> rom, std::string* error = nullptr);
    void unload();
    bool loaded() const { return loaded_; }

    const CartridgeHeader& header() const { return header_; }
    Mapper mapper() const { return mapper_; }
    bool supports_cgb() const { return header_.cgb_support; }
    bool cgb_only() const { return header_.cgb_only; }
    bool has_battery() const { return header_.has_battery; }
    bool has_rtc() const { return header_.has_rtc; }
    bool has_ram() const { return !ram_.empty(); }
    // Detected 1 MiB MBC1 multicart wiring (bank1 bit 4 ignored, bank2 bits 4-5).
    bool mbc1_multicart() const { return mbc1_multicart_; }
    // MBC5 rumble motor state (RAM bank register bit 3 on rumble carts).
    // MBC7 boards name a rumble motor in the cartridge type, but no control
    // register is documented; the MBC7 skeleton never drives the motor.
    bool rumble_active() const {
        return header_.has_rumble && mapper_ == Mapper::MBC5 && (ram_bank_ & 0x08) != 0;
    }
    // Called whenever the rumble output changes (MBC5 rumble carts).
    void set_rumble_callback(std::function<void(bool)> callback) {
        rumble_callback_ = std::move(callback);
    }

    uint8_t read(uint16_t addr) const;                  // 0x0000-0x7FFF
    uint8_t read_ram(uint16_t addr) const;              // 0xA000-0xBFFF
    void write_control(uint16_t addr, uint8_t value);   // 0x0000-0x7FFF
    void write_ram(uint16_t addr, uint8_t value);       // 0xA000-0xBFFF

    size_t rom_banks() const { return rom_banks_; }
    size_t ram_banks() const { return ram_banks_; }
    uint16_t rom_bank_low() const;   // bank mapped at 0x0000-0x3FFF
    uint16_t rom_bank_high() const;  // bank mapped at 0x4000-0x7FFF
    uint8_t ram_bank_selected() const;
    bool ram_enabled() const { return ram_enable_; }

    std::vector<uint8_t>& ram() { return ram_; }
    const std::vector<uint8_t>& ram() const { return ram_; }
    const std::vector<uint8_t>& rom() const { return rom_; }
    Rtc& rtc() { return rtc_; }
    const Rtc& rtc() const { return rtc_; }

    // Battery save file (.sav): cartridge RAM plus a 16-byte RTC trailer for
    // MBC3 RTC cartridges ("RTC1", version 1, flags, seconds, host time).
    size_t save_ram_size() const;
    std::vector<uint8_t> export_save_ram();
    bool import_save_ram(const std::vector<uint8_t>& data);

    void serialize(StateIO& s);

private:
    bool loaded_ = false;
    bool mbc1_multicart_ = false;
    Mapper mapper_ = Mapper::RomOnly;
    CartridgeHeader header_;
    std::vector<uint8_t> rom_;
    std::vector<uint8_t> ram_;
    size_t rom_banks_ = 0;
    size_t ram_banks_ = 0;
    Rtc rtc_;

    // Mapper registers
    bool ram_enable_ = false;
    uint8_t bank1_ = 1;       // MBC1 low 5 bits, MBC3 7 bits
    uint8_t bank2_ = 0;       // MBC1 upper 2 bits
    uint8_t banking_mode_ = 0; // MBC1 mode select
    uint16_t rom_bank_ = 1;   // MBC5 9-bit ROM bank
    uint8_t ram_bank_ = 0;    // MBC3 RAM/RTC select, MBC5 RAM bank
    uint8_t rtc_latch_prev_ = 0xFF;
    std::function<void(bool)> rumble_callback_;

    // MBC7 skeleton: two enable gates and the register window at A000-AFFF.
    // No accelerometer input: latch returns a fixed neutral value.
    bool mbc7_enable1_ = false;  // 0x0000-0x1FFF write 0x0A
    bool mbc7_enable2_ = false;  // 0x4000-0x5FFF write 0x40
    uint16_t mbc7_x_ = 0x8000;
    uint16_t mbc7_y_ = 0x8000;
    uint8_t mbc7_eeprom_ = 0;    // CS/CLK/DI pin register (0xA080)

    void update_rumble(bool before);

    void parse_header();
    uint16_t map_low_bank() const;
    uint16_t map_high_bank() const;
    uint16_t mask_rom_bank(uint16_t bank) const;
    uint8_t read_ram_byte(uint8_t bank, uint16_t offset) const;
    void write_ram_byte(uint8_t bank, uint16_t offset, uint8_t value);
};

}  // namespace polycore::gb
