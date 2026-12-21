#include "polycore/gb/cartridge.hpp"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <ctime>

namespace polycore::gb {

// ---------------------------------------------------------------------------
// Rtc
// ---------------------------------------------------------------------------

Rtc::Rtc() {
    reset();
}

void Rtc::reset() {
    // The injected time source (if any) is kept; only the clock value resets.
    base_host_ = host_now();
    seconds_ = 0;
    halt_ = 0;
    carry_ = 0;
    encode_latched();
}

void Rtc::set_time_source(std::function<uint32_t()> source) {
    sync();
    source_ = std::move(source);
    base_host_ = host_now();
}

uint32_t Rtc::host_now() const {
    if (source_) return source_();
    return static_cast<uint32_t>(std::time(nullptr));
}

void Rtc::sync() {
    if (halt_) return;
    const uint32_t now = host_now();
    const int64_t delta = static_cast<int64_t>(now) - static_cast<int64_t>(base_host_);
    if (delta <= 0) {
        base_host_ = now;
        return;
    }
    uint64_t total = static_cast<uint64_t>(seconds_) + static_cast<uint64_t>(delta);
    if (total >= kCycleSeconds) {
        total %= kCycleSeconds;
        carry_ = 1;
    }
    seconds_ = static_cast<uint32_t>(total);
    base_host_ = now;
}

void Rtc::encode_latched() {
    const uint32_t days = seconds_ / kSecondsPerDay;
    uint32_t rem = seconds_ % kSecondsPerDay;
    const uint32_t hours = rem / 3600;
    rem %= 3600;
    const uint32_t minutes = rem / 60;
    const uint32_t secs = rem % 60;
    latched_[0] = static_cast<uint8_t>(secs);
    latched_[1] = static_cast<uint8_t>(minutes);
    latched_[2] = static_cast<uint8_t>(hours);
    latched_[3] = static_cast<uint8_t>(days & 0xFF);
    latched_[4] = static_cast<uint8_t>(((days >> 8) & 0x01) | (halt_ ? 0x40 : 0x00) |
                                       (carry_ ? 0x80 : 0x00));
}

void Rtc::latch() {
    sync();
    encode_latched();
}

uint8_t Rtc::read_register(uint8_t index) const {
    return index < 5 ? latched_[index] : 0xFF;
}

uint32_t Rtc::live_seconds() {
    sync();
    return seconds_;
}

void Rtc::write_register(uint8_t index, uint8_t value) {
    if (index >= 5) return;
    sync();

    uint32_t days = seconds_ / kSecondsPerDay;
    uint32_t rem = seconds_ % kSecondsPerDay;
    uint32_t hours = rem / 3600;
    rem %= 3600;
    uint32_t minutes = rem / 60;
    uint32_t secs = rem % 60;

    switch (index) {
        case 0: secs = value & 0x3F; break;
        case 1: minutes = value & 0x3F; break;
        case 2: hours = value & 0x1F; break;
        case 3: days = (days & 0x100) | value; break;
        case 4:
            days = (days & 0xFF) | ((value & 0x01) << 8);
            halt_ = (value & 0x40) ? 1 : 0;
            carry_ = (value & 0x80) ? 1 : 0;
            break;
        default: break;
    }

    const uint64_t total = ((static_cast<uint64_t>(days) * 24 + hours) * 60 + minutes) * 60 + secs;
    seconds_ = static_cast<uint32_t>(total % kCycleSeconds);
    base_host_ = host_now();
    latch();
}

void Rtc::persist_export(uint32_t& seconds, uint8_t& flags, uint32_t& saved_host) {
    sync();
    seconds = seconds_;
    flags = static_cast<uint8_t>((halt_ ? 1 : 0) | (carry_ ? 2 : 0));
    saved_host = base_host_;
}

void Rtc::persist_import(uint32_t seconds, uint8_t flags, uint32_t saved_host) {
    const uint32_t now = host_now();
    halt_ = (flags & 1) ? 1 : 0;
    carry_ = (flags & 2) ? 1 : 0;
    uint64_t total = static_cast<uint64_t>(seconds) % kCycleSeconds;
    // Account for host time that passed while the save file was on disk;
    // the RTC never jumps backwards.
    if (!halt_ && now > saved_host) {
        total += static_cast<uint64_t>(now - saved_host);
        if (total >= kCycleSeconds) {
            total %= kCycleSeconds;
            carry_ = 1;
        }
    }
    seconds_ = static_cast<uint32_t>(total);
    base_host_ = now;
    encode_latched();
}

void Rtc::serialize(StateIO& s) {
    s.value(seconds_);
    s.value(halt_);
    s.value(carry_);
    s.array(latched_);
    if (s.reading() && s.ok()) {
        // Resume counting from the saved time at load time.
        base_host_ = host_now();
    }
}

// ---------------------------------------------------------------------------
// Cartridge
// ---------------------------------------------------------------------------

namespace {

size_t header_rom_size(uint8_t code) {
    if (code <= 8) return size_t(32768) << code;
    if (code == 0x52) return 72u * 0x4000u;  // 1.125 MiB
    if (code == 0x53) return 80u * 0x4000u;  // 1.25 MiB
    if (code == 0x54) return 96u * 0x4000u;  // 1.5 MiB
    return 0;
}

size_t mapper_max_rom_banks(Mapper mapper) {
    switch (mapper) {
        case Mapper::RomOnly: return 2;    // 32 KiB
        case Mapper::MBC1: return 128;     // 2 MiB
        case Mapper::MBC2: return 16;      // 256 KiB
        case Mapper::MBC3: return 128;     // 2 MiB
        case Mapper::MBC5: return 512;     // 8 MiB
        case Mapper::MBC7: return 128;     // 2 MiB (7-bit ROM bank)
        default: return 0;
    }
}

size_t mapper_max_ram_bytes(Mapper mapper) {
    switch (mapper) {
        case Mapper::RomOnly: return 8192;
        case Mapper::MBC1: return 32768;
        case Mapper::MBC2: return 512;
        case Mapper::MBC3: return 32768;
        case Mapper::MBC5: return 131072;
        case Mapper::MBC7: return 0;  // A000-AFFF is the register window, no cart RAM
        default: return 0;
    }
}

const char* mapper_name(Mapper mapper) {
    switch (mapper) {
        case Mapper::RomOnly: return "ROM-only";
        case Mapper::MBC1: return "MBC1";
        case Mapper::MBC2: return "MBC2";
        case Mapper::MBC3: return "MBC3";
        case Mapper::MBC5: return "MBC5";
        case Mapper::MBC7: return "MBC7";
        default: return "unsupported";
    }
}

}  // namespace

Cartridge::Cartridge() = default;

void Cartridge::unload() {
    loaded_ = false;
    mbc1_multicart_ = false;
    mapper_ = Mapper::RomOnly;
    header_ = CartridgeHeader();
    rom_.clear();
    ram_.clear();
    rom_banks_ = 0;
    ram_banks_ = 0;
    rtc_.reset();
    ram_enable_ = false;
    bank1_ = 1;
    bank2_ = 0;
    banking_mode_ = 0;
    rom_bank_ = 1;
    ram_bank_ = 0;
    rtc_latch_prev_ = 0xFF;
    mbc7_enable1_ = false;
    mbc7_enable2_ = false;
    mbc7_x_ = 0x8000;
    mbc7_y_ = 0x8000;
    mbc7_eeprom_ = 0;
}

void Cartridge::parse_header() {
    header_ = CartridgeHeader();
    const uint8_t* h = rom_.data();

    header_.cgb_flag = h[0x0143];
    header_.cgb_support = (header_.cgb_flag == 0x80 || header_.cgb_flag == 0xC0);
    header_.cgb_only = (header_.cgb_flag == 0xC0);
    header_.cart_type = h[0x0147];
    header_.rom_size_code = h[0x0148];
    header_.ram_size_code = h[0x0149];
    header_.version = h[0x014C];
    header_.header_checksum = h[0x014D];

    // Title: 16 bytes at 0x0134..0x0143, or 15 when the CGB flag occupies 0x0143.
    const size_t title_len = header_.cgb_support ? 15 : 16;
    std::string title;
    for (size_t i = 0; i < title_len; ++i) {
        const char c = static_cast<char>(h[0x0134 + i]);
        if (c == '\0') break;
        title.push_back(c);
    }
    while (!title.empty() && title.back() == ' ') title.pop_back();
    header_.title = title;

    uint8_t sum = 0;
    for (uint16_t a = 0x0134; a <= 0x014C; ++a) {
        sum = static_cast<uint8_t>(sum - h[a] - 1);
    }
    header_.checksum_ok = (sum == header_.header_checksum);

    header_.has_ram = false;
    header_.has_battery = false;
    header_.has_rtc = false;
    header_.has_rumble = false;
    mapper_ = Mapper::Unsupported;

    switch (header_.cart_type) {
        case 0x00:
            mapper_ = Mapper::RomOnly;
            break;
        case 0x08:
        case 0x09:
            mapper_ = Mapper::RomOnly;
            header_.has_ram = true;
            header_.has_battery = (header_.cart_type == 0x09);
            break;
        case 0x01:
        case 0x02:
        case 0x03:
            mapper_ = Mapper::MBC1;
            header_.has_ram = (header_.cart_type >= 0x02);
            header_.has_battery = (header_.cart_type == 0x03);
            break;
        case 0x05:
        case 0x06:
            mapper_ = Mapper::MBC2;
            header_.has_ram = true;  // built-in 512 x 4 bit RAM
            header_.has_battery = (header_.cart_type == 0x06);
            break;
        case 0x0F:
        case 0x10:
        case 0x11:
        case 0x12:
        case 0x13:
            mapper_ = Mapper::MBC3;
            header_.has_rtc = (header_.cart_type == 0x0F || header_.cart_type == 0x10);
            header_.has_ram = (header_.cart_type == 0x10 || header_.cart_type == 0x12 ||
                               header_.cart_type == 0x13);
            header_.has_battery = (header_.cart_type == 0x0F || header_.cart_type == 0x10 ||
                                   header_.cart_type == 0x13);
            break;
        case 0x19:
        case 0x1A:
        case 0x1B:
        case 0x1C:
        case 0x1D:
        case 0x1E:
            mapper_ = Mapper::MBC5;
            header_.has_rumble = (header_.cart_type >= 0x1C);
            header_.has_ram = (header_.cart_type == 0x1A || header_.cart_type == 0x1B ||
                               header_.cart_type == 0x1D || header_.cart_type == 0x1E);
            header_.has_battery = (header_.cart_type == 0x1B || header_.cart_type == 0x1E);
            break;
        case 0x22:  // MBC7 + sensor + rumble + EEPROM + battery (skeleton)
            mapper_ = Mapper::MBC7;
            header_.has_rumble = true;
            header_.has_ram = true;  // internal 256-byte EEPROM, not cart RAM
            header_.has_battery = true;
            break;
        default:
            mapper_ = Mapper::Unsupported;
            break;
    }
}

bool Cartridge::load(std::vector<uint8_t> rom, std::string* error) {
    unload();
    auto fail = [&](const std::string& message) {
        if (error) *error = message;
        unload();
        return false;
    };
    if (rom.size() < 0x150) return fail("ROM is too small to contain a cartridge header");
    rom_ = std::move(rom);
    parse_header();

    if (mapper_ == Mapper::Unsupported) {
        char buf[64];
        std::snprintf(buf, sizeof(buf), "unsupported cartridge type 0x%02X", header_.cart_type);
        return fail(buf);
    }

    // ROM size: validate the header size code and the mapper's addressing
    // limit. The larger of the header size and the real file size is used;
    // short dumps are padded with 0xFF and oversized dumps must still fit.
    const size_t declared_bytes = header_rom_size(header_.rom_size_code);
    if (declared_bytes == 0) {
        char buf[64];
        std::snprintf(buf, sizeof(buf), "invalid ROM size code 0x%02X", header_.rom_size_code);
        return fail(buf);
    }
    const size_t max_banks = mapper_max_rom_banks(mapper_);
    const size_t declared_banks = declared_bytes / 0x4000u;
    if (declared_banks > max_banks) {
        char buf[128];
        std::snprintf(buf, sizeof(buf),
                      "ROM size code 0x%02X declares %zu KiB, exceeds %s maximum of %zu KiB",
                      header_.rom_size_code, declared_bytes / 1024u, mapper_name(mapper_),
                      max_banks * 16u);
        return fail(buf);
    }
    const size_t actual_banks = (rom_.size() + 0x3FFFu) / 0x4000u;
    const size_t banks = std::max(declared_banks, actual_banks);
    if (banks > max_banks) {
        char buf[128];
        std::snprintf(buf, sizeof(buf), "ROM file (%zu KiB) exceeds %s maximum of %zu KiB",
                      rom_.size() / 1024u, mapper_name(mapper_), max_banks * 16u);
        return fail(buf);
    }
    rom_banks_ = banks;
    rom_.resize(rom_banks_ * 0x4000u, 0xFF);

    // MBC1 multicart detection (BGB/SameBoy heuristic): 1 MiB MBC1 image with
    // the header logo repeated in bank 0x10 and either a repeated header or
    // erased 0xFF header area in banks 0x20/0x30.
    // MBC1 multicart detection: 1 MiB MBC1 image with four 256 KiB slots.
    // Slots 0 and 1 (bank 0x10) must carry a valid header checksum and the
    // same 48-byte logo/signature (0x104-0x133); slots 2 and 3 (banks 0x20,
    // 0x30) either repeat that valid header or have an erased 0xFF header
    // block. A plain 1 MiB MBC1 with logo bytes copied into bank 0x10 but no
    // valid header there is not a multicart, and mirrored overdumps (slot 1
    // byte-identical to slot 0 outside the header) are rejected.
    mbc1_multicart_ = false;
    if (mapper_ == Mapper::MBC1 && rom_banks_ == 64) {
        const uint8_t* base = rom_.data();
        bool has_logo_data = false;
        for (size_t i = 0; i < 0x30; ++i) {
            if (base[0x104 + i] != 0x00 && base[0x104 + i] != 0xFF) {
                has_logo_data = true;
                break;
            }
        }
        auto header_valid = [&](size_t slot_base) {
            const uint8_t* h = base + slot_base;
            uint8_t sum = 0;
            for (uint16_t a = 0x134; a <= 0x14C; ++a) {
                sum = static_cast<uint8_t>(sum - h[a] - 1);
            }
            return sum == h[0x14D];
        };
        auto same_logo = [&](size_t slot_base) {
            return std::memcmp(base + 0x104, base + slot_base + 0x104, 0x30) == 0;
        };
        auto erased_header = [&](size_t slot_base) {
            for (size_t i = 0x100; i < 0x150; ++i) {
                if (base[slot_base + i] != 0xFF) return false;
            }
            return true;
        };
        const size_t slot_bytes = 0x40000;
        bool slot0_1_ok = has_logo_data && header_valid(0) && header_valid(slot_bytes) &&
                          same_logo(slot_bytes);
        bool slot2_ok = (header_valid(2 * slot_bytes) && same_logo(2 * slot_bytes)) ||
                        erased_header(2 * slot_bytes);
        bool slot3_ok = (header_valid(3 * slot_bytes) && same_logo(3 * slot_bytes)) ||
                        erased_header(3 * slot_bytes);
        // Overdump / mirror: the 256 KiB slots repeat the same data.
        bool mirrored = std::memcmp(base + 0x150, base + slot_bytes + 0x150,
                                    slot_bytes - 0x150) == 0;
        if (slot0_1_ok && slot2_ok && slot3_ok && !mirrored) mbc1_multicart_ = true;
    }

    // External RAM size: validate RAM size code, apply MBC2's fixed 512-byte
    // RAM, and reject sizes beyond what the mapper can address.
    size_t declared_ram = 0;
    switch (header_.ram_size_code) {
        case 0x00: declared_ram = 0; break;
        case 0x01: declared_ram = 2 * 1024; break;
        case 0x02: declared_ram = 8 * 1024; break;
        case 0x03: declared_ram = 32 * 1024; break;
        case 0x04: declared_ram = 128 * 1024; break;
        case 0x05: declared_ram = 64 * 1024; break;
        default: {
            char buf[64];
            std::snprintf(buf, sizeof(buf), "invalid RAM size code 0x%02X", header_.ram_size_code);
            return fail(buf);
        }
    }
    size_t ram_bytes = 0;
    if (mapper_ == Mapper::MBC2) {
        ram_bytes = 512;
    } else if (mapper_ == Mapper::MBC7) {
        ram_bytes = 0;  // register window at A000-AFFF, no external cart RAM
    } else if (header_.has_ram) {
        ram_bytes = declared_ram ? declared_ram : 8 * 1024;
    }
    if (ram_bytes > 0) {
        size_t max_ram = mapper_max_ram_bytes(mapper_);
        if (mapper_ == Mapper::MBC5 && header_.has_rumble) max_ram = 64 * 1024;
        // MBC1 carts with 1 MiB or more wire the secondary register to the ROM
        // (or use the MBC1M layout), leaving only a fixed 8 KiB RAM bank.
        if (mapper_ == Mapper::MBC1 && rom_banks_ >= 64) max_ram = 8 * 1024;
        if (ram_bytes > max_ram) {
            char buf[128];
            std::snprintf(buf, sizeof(buf), "RAM size %zu KiB exceeds %s maximum of %zu KiB",
                          ram_bytes / 1024u,
                          mapper_ == Mapper::MBC1 && mbc1_multicart_ ? "MBC1 multicart"
                                                                     : mapper_name(mapper_),
                          max_ram / 1024u);
            return fail(buf);
        }
    }
    ram_.assign(ram_bytes, 0x00);
    ram_banks_ = (ram_bytes + 0x1FFFu) / 0x2000u;
    if (ram_banks_ == 0 && ram_bytes > 0) ram_banks_ = 1;

    ram_enable_ = false;
    bank1_ = 1;
    bank2_ = 0;
    banking_mode_ = 0;
    rom_bank_ = 1;
    ram_bank_ = 0;
    rtc_latch_prev_ = 0xFF;
    mbc7_enable1_ = false;
    mbc7_enable2_ = false;
    mbc7_x_ = 0x8000;
    mbc7_y_ = 0x8000;
    mbc7_eeprom_ = 0;
    rtc_.reset();
    // RAM-only carts (ROM+RAM) have no enable register.
    if (mapper_ == Mapper::RomOnly && !ram_.empty()) ram_enable_ = true;

    loaded_ = true;
    return true;
}

uint16_t Cartridge::mask_rom_bank(uint16_t bank) const {
    if (rom_banks_ == 0) return 0;
    if ((rom_banks_ & (rom_banks_ - 1)) == 0) return uint16_t(bank & (rom_banks_ - 1));
    return uint16_t(bank % rom_banks_);
}

uint16_t Cartridge::map_low_bank() const {
    switch (mapper_) {
        case Mapper::MBC1: {
            uint16_t bank = 0;
            if (banking_mode_) {
                bank = mbc1_multicart_ ? uint16_t(uint16_t(bank2_) << 4)
                                       : uint16_t(uint16_t(bank2_) << 5);
            }
            return mask_rom_bank(bank);
        }
        case Mapper::RomOnly:
        case Mapper::MBC3:
        case Mapper::MBC5:
        default:
            return 0;
    }
}

uint16_t Cartridge::map_high_bank() const {
    if (rom_banks_ == 0) return 0;
    uint16_t bank = 1;
    switch (mapper_) {
        case Mapper::RomOnly:
            bank = 1;
            break;
        case Mapper::MBC1: {
            uint16_t b = mbc1_multicart_
                             ? uint16_t((uint16_t(bank2_) << 4) | (bank1_ & 0x0F))
                             : uint16_t((uint16_t(bank2_) << 5) | (bank1_ & 0x1F));
            // 00 -> 01 translation still uses the full 5-bit BANK1 register,
            // even on MBC1 multicarts (where bit 4 is not wired to the ROM).
            if ((bank1_ & 0x1F) == 0) b |= 0x01;
            bank = b;
            break;
        }
        case Mapper::MBC2: {
            uint16_t b = bank1_ & 0x0F;
            if (b == 0) b = 1;
            bank = b;
            break;
        }
        case Mapper::MBC3:
            bank = (bank1_ & 0x7F) == 0 ? uint16_t(1) : uint16_t(bank1_ & 0x7F);
            break;
        case Mapper::MBC5:
            bank = rom_bank_ & 0x1FF;
            break;
        case Mapper::MBC7:
            bank = rom_bank_ & 0x7F;
            break;
        default:
            bank = 1;
            break;
    }
    return mask_rom_bank(bank);
}

uint16_t Cartridge::rom_bank_low() const { return map_low_bank(); }
uint16_t Cartridge::rom_bank_high() const { return map_high_bank(); }

uint8_t Cartridge::ram_bank_selected() const {
    switch (mapper_) {
        case Mapper::MBC1:
            return banking_mode_ ? uint8_t(bank2_ & 0x03) : 0;
        case Mapper::MBC3:
            return ram_bank_;
        case Mapper::MBC5:
            // On rumble carts bit 3 drives the motor, not the RAM chip.
            return header_.has_rumble ? uint8_t(ram_bank_ & 0x07) : uint8_t(ram_bank_ & 0x0F);
        case Mapper::RomOnly:
        default:
            return 0;
    }
}

uint8_t Cartridge::read(uint16_t addr) const {
    if (!loaded_) return 0xFF;
    const uint16_t a = uint16_t(addr & 0x7FFF);
    const uint16_t bank = (a & 0x4000) ? map_high_bank() : map_low_bank();
    const size_t index = (static_cast<size_t>(bank) << 14) | (a & 0x3FFF);
    return index < rom_.size() ? rom_[index] : 0xFF;
}

uint8_t Cartridge::read_ram_byte(uint8_t bank, uint16_t offset) const {
    if (ram_.empty() || !ram_enable_) return 0xFF;
    const size_t b = ram_banks_ > 0 ? (bank & (ram_banks_ - 1)) : 0;
    const size_t index = (b * 0x2000u + (offset & 0x1FFFu)) & (ram_.size() - 1);
    return ram_[index];
}

void Cartridge::write_ram_byte(uint8_t bank, uint16_t offset, uint8_t value) {
    if (ram_.empty() || !ram_enable_) return;
    const size_t b = ram_banks_ > 0 ? (bank & (ram_banks_ - 1)) : 0;
    const size_t index = (b * 0x2000u + (offset & 0x1FFFu)) & (ram_.size() - 1);
    ram_[index] = value;
}

uint8_t Cartridge::read_ram(uint16_t addr) const {
    if (!loaded_) return 0xFF;
    if (mapper_ == Mapper::MBC7) {
        // Both enable gates must be open to reach the register window.
        if (!(mbc7_enable1_ && mbc7_enable2_)) return 0xFF;
        const uint16_t offset = uint16_t(addr & 0x1FFF);
        if (offset >= 0x1000) return 0xFF;  // B000-BFFF is not connected
        switch ((offset >> 4) & 0x0F) {
            case 0x0:
            case 0x1:
                return 0xFF;
            case 0x2:
                return uint8_t(mbc7_x_ & 0xFF);
            case 0x3:
                return uint8_t(mbc7_x_ >> 8);
            case 0x4:
                return uint8_t(mbc7_y_ & 0xFF);
            case 0x5:
                return uint8_t(mbc7_y_ >> 8);
            case 0x6:
                return 0x00;
            case 0x7:
                return 0xFF;
            case 0x8:
                // EEPROM pin register: CS/CLK/DI stored, DO reads 1 (ready).
                return uint8_t((mbc7_eeprom_ & 0xC2) | 0x01);
            default:
                return 0xFF;
        }
    }
    if (!ram_enable_) return 0xFF;
    const uint16_t offset = uint16_t(addr & 0x1FFF);
    switch (mapper_) {
        case Mapper::RomOnly:
            return read_ram_byte(0, offset);
        case Mapper::MBC1:
            return read_ram_byte(banking_mode_ ? uint8_t(bank2_ & 0x03) : 0, offset);
        case Mapper::MBC2:
            if (ram_.size() < 512) return 0xFF;
            return uint8_t(0xF0 | (ram_[offset & 0x1FF] & 0x0F));
        case Mapper::MBC3:
            if (ram_bank_ < 0x08) return read_ram_byte(uint8_t(ram_bank_), offset);
            if (header_.has_rtc && ram_bank_ >= 0x08 && ram_bank_ <= 0x0C) {
                return rtc_.read_register(uint8_t(ram_bank_ - 0x08));
            }
            return 0xFF;
        case Mapper::MBC5:
            return read_ram_byte(ram_bank_selected(), offset);
        default:
            return 0xFF;
    }
}

void Cartridge::write_ram(uint16_t addr, uint8_t value) {
    if (!loaded_) return;
    if (mapper_ == Mapper::MBC7) {
        if (!(mbc7_enable1_ && mbc7_enable2_)) return;
        const uint16_t offset = uint16_t(addr & 0x1FFF);
        if (offset >= 0x1000) return;
        switch ((offset >> 4) & 0x0F) {
            case 0x0:  // clear latch (0x55)
                if (value == 0x55) {
                    mbc7_x_ = 0x8000;
                    mbc7_y_ = 0x8000;
                }
                break;
            case 0x1:  // latch accelerometer (0xAA): fixed neutral, no sensor
                if (value == 0xAA && mbc7_x_ == 0x8000 && mbc7_y_ == 0x8000) {
                    mbc7_x_ = 0x81D0;
                    mbc7_y_ = 0x81D0;
                }
                break;
            case 0x8:  // EEPROM pin register (CS/CLK/DI)
                mbc7_eeprom_ = uint8_t(value & 0xC2);
                break;
            default:
                break;
        }
        return;
    }
    if (!ram_enable_) return;
    const uint16_t offset = uint16_t(addr & 0x1FFF);
    switch (mapper_) {
        case Mapper::RomOnly:
            write_ram_byte(0, offset, value);
            break;
        case Mapper::MBC1:
            write_ram_byte(banking_mode_ ? uint8_t(bank2_ & 0x03) : 0, offset, value);
            break;
        case Mapper::MBC2:
            if (ram_.size() >= 512) ram_[offset & 0x1FF] = uint8_t(value & 0x0F);
            break;
        case Mapper::MBC3:
            if (ram_bank_ < 0x08) {
                write_ram_byte(uint8_t(ram_bank_), offset, value);
            } else if (header_.has_rtc && ram_bank_ >= 0x08 && ram_bank_ <= 0x0C) {
                rtc_.write_register(uint8_t(ram_bank_ - 0x08), value);
            }
            break;
        case Mapper::MBC5:
            write_ram_byte(ram_bank_selected(), offset, value);
            break;
        default:
            break;
    }
}

void Cartridge::write_control(uint16_t addr, uint8_t value) {
    if (!loaded_) return;
    const uint16_t a = uint16_t(addr & 0x7FFF);
    switch (mapper_) {
        case Mapper::RomOnly:
            break;
        case Mapper::MBC1:
            if (a < 0x2000) {
                ram_enable_ = ((value & 0x0F) == 0x0A);
            } else if (a < 0x4000) {
                bank1_ = uint8_t(value & 0x1F);
            } else if (a < 0x6000) {
                bank2_ = uint8_t(value & 0x03);
            } else {
                banking_mode_ = uint8_t(value & 0x01);
            }
            break;
        case Mapper::MBC2:
            // Address line A8 selects between RAM enable and ROM bank.
            if (a < 0x4000) {
                if ((a & 0x0100) == 0) {
                    ram_enable_ = ((value & 0x0F) == 0x0A);
                } else {
                    bank1_ = uint8_t(value & 0x0F);
                }
            }
            break;
        case Mapper::MBC3:
            if (a < 0x2000) {
                ram_enable_ = ((value & 0x0F) == 0x0A);
            } else if (a < 0x4000) {
                bank1_ = uint8_t(value & 0x7F);
            } else if (a < 0x6000) {
                ram_bank_ = value;
            } else {
                if (rtc_latch_prev_ == 0x00 && value == 0x01 && header_.has_rtc) {
                    rtc_.latch();
                }
                rtc_latch_prev_ = value;
            }
            break;
        case Mapper::MBC5:
            if (a < 0x2000) {
                ram_enable_ = ((value & 0x0F) == 0x0A);
            } else if (a < 0x3000) {
                rom_bank_ = uint16_t((rom_bank_ & 0x0100) | value);
            } else if (a < 0x4000) {
                rom_bank_ = uint16_t((rom_bank_ & 0x00FF) | ((value & 0x01) << 8));
            } else if (a < 0x6000) {
                // Bit 3 is the rumble motor on rumble carts; ram_bank_selected()
                // masks it out for those carts (and keeps all 4 bits otherwise).
                const bool before = rumble_active();
                ram_bank_ = uint8_t(value & 0x0F);
                update_rumble(before);
            }
            // 0x6000-0x7FFF: unused on MBC5
            break;
        case Mapper::MBC7:
            if (a < 0x2000) {
                mbc7_enable1_ = ((value & 0x0F) == 0x0A);
            } else if (a < 0x4000) {
                rom_bank_ = uint16_t(value & 0x7F);
            } else if (a < 0x6000) {
                mbc7_enable2_ = (value == 0x40);
            }
            break;
        default:
            break;
    }
}

void Cartridge::update_rumble(bool before) {
    const bool after = rumble_active();
    if (after != before && rumble_callback_) rumble_callback_(after);
}

size_t Cartridge::save_ram_size() const {
    return ram_.size() + (header_.has_rtc ? kRtcTrailerSize : 0);
}

std::vector<uint8_t> Cartridge::export_save_ram() {
    std::vector<uint8_t> out = ram_;
    if (!header_.has_rtc) return out;
    uint32_t seconds = 0;
    uint32_t saved_host = 0;
    uint8_t flags = 0;
    rtc_.persist_export(seconds, flags, saved_host);
    const size_t base = out.size();
    out.resize(base + kRtcTrailerSize, 0);
    out[base + 0] = 'R';
    out[base + 1] = 'T';
    out[base + 2] = 'C';
    out[base + 3] = '1';
    out[base + 4] = 1;  // trailer version
    out[base + 5] = flags;
    for (int i = 0; i < 4; ++i) {
        out[base + 6 + i] = static_cast<uint8_t>((seconds >> (8 * i)) & 0xFF);
        out[base + 10 + i] = static_cast<uint8_t>((saved_host >> (8 * i)) & 0xFF);
    }
    return out;
}

bool Cartridge::import_save_ram(const std::vector<uint8_t>& data) {
    if (!loaded_ || data.size() != save_ram_size()) return false;
    uint32_t seconds = 0;
    uint32_t saved_host = 0;
    uint8_t flags = 0;
    if (header_.has_rtc) {
        const size_t base = ram_.size();
        if (data[base] != 'R' || data[base + 1] != 'T' || data[base + 2] != 'C' ||
            data[base + 3] != '1' || data[base + 4] != 1) {
            return false;
        }
        flags = data[base + 5];
        for (int i = 0; i < 4; ++i) {
            seconds |= static_cast<uint32_t>(data[base + 6 + i]) << (8 * i);
            saved_host |= static_cast<uint32_t>(data[base + 10 + i]) << (8 * i);
        }
    }
    for (size_t i = 0; i < ram_.size(); ++i) ram_[i] = data[i];
    if (header_.has_rtc) rtc_.persist_import(seconds, flags, saved_host);
    return true;
}

void Cartridge::serialize(StateIO& s) {
    s.boolean(ram_enable_);
    s.value(bank1_);
    s.value(bank2_);
    s.value(banking_mode_);
    s.value(rom_bank_);
    s.value(ram_bank_);
    s.value(rtc_latch_prev_);
    s.boolean(mbc7_enable1_);
    s.boolean(mbc7_enable2_);
    s.value(mbc7_x_);
    s.value(mbc7_y_);
    s.value(mbc7_eeprom_);

    if (s.reading()) {
        std::vector<uint8_t> tmp;
        s.vector(tmp);
        if (!s.ok()) return;
        if (tmp.size() != ram_.size()) {
            s.fail();
            return;
        }
        ram_ = std::move(tmp);
    } else {
        s.vector(ram_);
    }

    rtc_.serialize(s);
}

}  // namespace polycore::gb
