#include "polycore/gb/cartridge.hpp"

#include <algorithm>
#include <cstdio>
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

Cartridge::Cartridge() = default;

void Cartridge::unload() {
    loaded_ = false;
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
        default:
            mapper_ = Mapper::Unsupported;
            break;
    }
}

bool Cartridge::load(std::vector<uint8_t> rom, std::string* error) {
    unload();
    if (rom.size() < 0x150) {
        if (error) *error = "ROM is too small to contain a cartridge header";
        return false;
    }
    rom_ = std::move(rom);
    parse_header();

    if (mapper_ == Mapper::Unsupported) {
        if (error) {
            char buf[64];
            std::snprintf(buf, sizeof(buf), "unsupported cartridge type 0x%02X", header_.cart_type);
            *error = buf;
        }
        rom_.clear();
        return false;
    }

    // ROM size: header size code (32 KiB << code) or the real file size,
    // rounded up to a power-of-two number of 16 KiB banks.
    size_t target = rom_.size();
    if (header_.rom_size_code <= 8) {
        const size_t header_size = size_t(32768) << header_.rom_size_code;
        target = std::max(target, header_size);
    }
    size_t banks = 2;
    while (banks * 0x4000u < target) banks <<= 1;
    rom_banks_ = banks;
    rom_.resize(rom_banks_ * 0x4000u, 0xFF);

    // External RAM size.
    size_t ram_bytes = 0;
    switch (header_.ram_size_code) {
        case 0x01: ram_bytes = 2 * 1024; break;
        case 0x02: ram_bytes = 8 * 1024; break;
        case 0x03: ram_bytes = 32 * 1024; break;
        case 0x04: ram_bytes = 128 * 1024; break;
        case 0x05: ram_bytes = 64 * 1024; break;
        default: ram_bytes = 0; break;
    }
    if (mapper_ == Mapper::MBC2) ram_bytes = 512;
    if (header_.has_ram && ram_bytes == 0) ram_bytes = 8 * 1024;
    if (!header_.has_ram) ram_bytes = 0;
    ram_.assign(ram_bytes, 0x00);
    ram_banks_ = ram_bytes / 8192;
    if (ram_banks_ == 0 && ram_bytes > 0) ram_banks_ = 1;

    ram_enable_ = false;
    bank1_ = 1;
    bank2_ = 0;
    banking_mode_ = 0;
    rom_bank_ = 1;
    ram_bank_ = 0;
    rtc_latch_prev_ = 0xFF;
    rtc_.reset();
    // RAM-only carts (ROM+RAM) have no enable register.
    if (mapper_ == Mapper::RomOnly && !ram_.empty()) ram_enable_ = true;

    loaded_ = true;
    return true;
}

uint16_t Cartridge::map_low_bank() const {
    switch (mapper_) {
        case Mapper::MBC1: {
            const uint16_t bank = banking_mode_ ? uint16_t(uint16_t(bank2_) << 5) : uint16_t(0);
            return uint16_t(bank & (rom_banks_ - 1));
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
            uint16_t b = uint16_t((uint16_t(bank2_) << 5) | (bank1_ & 0x1F));
            if ((b & 0x1F) == 0) b |= 0x01;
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
        default:
            bank = 1;
            break;
    }
    return uint16_t(bank & (rom_banks_ - 1));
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
            return uint8_t(ram_bank_ & 0x0F);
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
    if (!loaded_ || !ram_enable_) return 0xFF;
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
            return read_ram_byte(uint8_t(ram_bank_ & 0x0F), offset);
        default:
            return 0xFF;
    }
}

void Cartridge::write_ram(uint16_t addr, uint8_t value) {
    if (!loaded_ || !ram_enable_) return;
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
            write_ram_byte(uint8_t(ram_bank_ & 0x0F), offset, value);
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
                ram_bank_ = uint8_t(value & 0x0F);
            }
            // 0x6000-0x7FFF: unused on MBC5
            break;
        default:
            break;
    }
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
