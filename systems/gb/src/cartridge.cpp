#include "polycore/gb/cartridge.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <ctime>

namespace polycore::gb {

// ---------------------------------------------------------------------------
// Rtc (MBC3)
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
    // Pan Docs / MAME / ares / BizHawk: writes update the live clock only.
    // The register file seen by read_register() is a latched shadow that
    // changes only on a new 0x6000 bit-0 0->1 latch edge; writes must not
    // immediately refresh it.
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

void Rtc::serialize(StateIO& s, bool live) {
    // Capture elapsed host time into seconds_ before saving: a running RTC
    // that was never latched/read must not lose the time since its last sync.
    // Cartridges without an MBC3 RTC leave this clock idle so host wall time
    // can never leak into their save-state comparison.
    if (!s.reading() && live) sync();
    s.value(seconds_);
    s.value(halt_);
    s.value(carry_);
    s.array(latched_);
    if (s.reading() && s.ok()) {
        // Resume counting from the saved time at load time: host time that
        // passed between saving and loading is not counted, time after the
        // load is (the usual save-state "continue running" semantics).
        base_host_ = host_now();
    }
}

// ---------------------------------------------------------------------------
// Cartridge helpers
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
        case Mapper::MBC30: return 256;    // 4 MiB (8-bit ROM bank)
        case Mapper::MBC5: return 512;     // 8 MiB
        case Mapper::MBC7: return 128;     // 2 MiB (7-bit ROM bank)
        case Mapper::MBC6: return 64;      // 1 MiB (7-bit 8 KiB banks)
        case Mapper::HuC1: return 128;     // 2 MiB
        case Mapper::HuC3: return 128;     // 2 MiB
        case Mapper::MMM01: return 64;     // 1 MiB
        case Mapper::TAMA5: return 32;     // 512 KiB (5-bit bank)
        case Mapper::Camera: return 64;    // 1 MiB (6-bit bank)
        default: return 0;
    }
}

size_t mapper_max_ram_bytes(Mapper mapper) {
    switch (mapper) {
        case Mapper::RomOnly: return 8192;
        case Mapper::MBC1: return 32768;
        case Mapper::MBC2: return 512;
        case Mapper::MBC3: return 32768;
        case Mapper::MBC30: return 65536;  // 8 addressable RAM banks
        case Mapper::MBC5: return 131072;
        case Mapper::MBC7: return 0;  // A000-AFFF is the register window, no cart RAM
        case Mapper::MBC6: return 32768;  // 4 x 8 KiB (two 4 KiB windows)
        case Mapper::HuC1: return 32768;
        case Mapper::HuC3: return 32768;
        case Mapper::MMM01: return 32768;
        case Mapper::TAMA5: return 0;  // 32-byte internal memory, not cart RAM
        case Mapper::Camera: return 131072;
        default: return 0;
    }
}

const char* mapper_name(Mapper mapper) {
    switch (mapper) {
        case Mapper::RomOnly: return "ROM-only";
        case Mapper::MBC1: return "MBC1";
        case Mapper::MBC2: return "MBC2";
        case Mapper::MBC3: return "MBC3";
        case Mapper::MBC30: return "MBC30";
        case Mapper::MBC5: return "MBC5";
        case Mapper::MBC7: return "MBC7";
        case Mapper::MBC6: return "MBC6";
        case Mapper::HuC1: return "HuC1";
        case Mapper::HuC3: return "HuC3";
        case Mapper::MMM01: return "MMM01";
        case Mapper::TAMA5: return "TAMA5";
        case Mapper::Camera: return "Game Boy Camera";
        default: return "unsupported";
    }
}

// Civil-date helpers (UTC) used by the TAMA5 TC8521AM calendar registers.
int64_t floor_div(int64_t a, int64_t b) {
    return a >= 0 ? a / b : -((-a + b - 1) / b);
}

int64_t days_from_civil(int y, unsigned m, unsigned d) {
    y -= m <= 2;
    const int64_t era = floor_div(y, 400);
    const unsigned yoe = static_cast<unsigned>(y - era * 400);
    const unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + static_cast<int64_t>(doe) - 719468;
}

struct Calendar {
    int year = 2000;
    unsigned month = 1;
    unsigned day = 1;
    unsigned hour = 0;
    unsigned minute = 0;
    unsigned second = 0;
    unsigned weekday = 0;  // 0 = Sunday
};

Calendar calendar_from_seconds(int64_t secs) {
    Calendar c;
    const int64_t days = floor_div(secs, 86400);
    const int64_t rem = secs - days * 86400;
    c.hour = static_cast<unsigned>(rem / 3600);
    c.minute = static_cast<unsigned>((rem % 3600) / 60);
    c.second = static_cast<unsigned>(rem % 60);
    c.weekday = static_cast<unsigned>(((days + 4) % 7 + 7) % 7);
    int64_t z = days + 719468;
    const int64_t era = floor_div(z, 146097);
    const unsigned doe = static_cast<unsigned>(z - era * 146097);
    const unsigned yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    int y = static_cast<int>(yoe) + static_cast<int>(era * 400);
    const unsigned doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    const unsigned mp = (5 * doy + 2) / 153;
    c.day = doy - (153 * mp + 2) / 5 + 1;
    const unsigned m = mp + (mp < 10 ? 3 : -9);
    c.month = m;
    y += (m <= 2);
    c.year = y;
    return c;
}

}  // namespace

Cartridge::Cartridge() {
    reset_runtime();
}

void Cartridge::reset_runtime() {
    ram_enable_ = false;
    bank1_ = 1;
    bank2_ = 0;
    banking_mode_ = 0;
    rom_bank_ = 1;
    ram_bank_ = 0;
    mbc5_rumble_ = false;
    rtc_latch_prev_ = 0xFF;
    if (!ram_.empty()) std::fill(ram_.begin(), ram_.end(), 0);

    mbc7_enable1_ = false;
    mbc7_enable2_ = false;
    mbc7_latched_ = false;
    mbc7_rumble_ = false;
    mbc7_x_ = 0x8000;
    mbc7_y_ = 0x8000;
    accel_x_ = 0x81D0;
    accel_y_ = 0x81D0;
    mbc7_eeprom_ = 0;
    for (uint16_t& w : mbc7_ee_words_) w = 0xFFFF;
    mbc7_ee_ewen_ = false;
    mbc7_ee_state_ = 0;
    mbc7_ee_shift_ = 0;
    mbc7_ee_bits_ = 0;
    mbc7_ee_addr_ = 0;
    mbc7_ee_do_ = 0;
    mbc7_ee_do_bit_ = false;
    mbc7_ee_cs_ = false;
    mbc7_ee_clk_ = false;
    mbc7_ee_busy_ = 0;
    mbc7_ee_pending_op_ = 0;
    mbc7_ee_pending_addr_ = 0;
    mbc7_ee_pending_word_ = 0;

    mbc6_ram_a_ = 0;
    mbc6_ram_b_ = 0;
    mbc6_flash_enable_ = false;
    mbc6_flash_write_enable_ = false;
    mbc6_bank_a_ = 0;
    mbc6_bank_b_ = 0;
    mbc6_flash_a_ = false;
    mbc6_flash_b_ = false;
    mbc6_flash_mode_ = kMbc6ModeArray;
    mbc6_flash_state_ = 0;
    mbc6_sector0_protected_ = false;
    mbc6_prog_page_ = 0;
    mbc6_prog_count_ = 0;
    std::memset(mbc6_prog_buf_, 0, sizeof(mbc6_prog_buf_));
    std::memset(mbc6_prog_mask_, 0, sizeof(mbc6_prog_mask_));
    std::memset(mbc6_hidden_, 0xFF, sizeof(mbc6_hidden_));
    mbc6_busy_ = 0;
    mbc6_pending_op_ = 0;
    mbc6_pending_offset_ = 0;
    mbc6_timeout_ = false;
    mbc6_toggle_ = 0;

    huc1_ir_mode_ = false;
    huc1_ir_led_ = false;
    huc1_ir_light_ = false;

    huc3_mode_ = 0;
    huc3_cmd_ = 0;
    huc3_arg_ = 0;
    huc3_result_ = 0;
    huc3_index_ = 0;
    std::memset(huc3_regs_, 0, sizeof(huc3_regs_));
    huc3_rtc_seconds_ = 0;
    huc3_rtc_base_host_ = host_now();
    huc3_ir_led_ = false;
    huc3_ir_light_ = false;
    huc3_ir_warmup_ = 0;
    huc3_ir_run_ = 0;
    huc3_ir_faded_ = false;

    mmm01_mapped_ = false;
    mmm01_ram_mask_ = 0;
    mmm01_bank_low_ = 0;
    mmm01_bank_mid_ = 0;
    mmm01_ram_low_ = 0;
    mmm01_ram_high_ = 0;
    mmm01_bank_high_ = 0;
    mmm01_we_disable_ = 0;
    mmm01_mode_ = 0;
    mmm01_mask_ = 0;
    mmm01_mux_ = 0;

    tama5_reg_ = 0;
    tama5_data_in_low_ = 0;
    tama5_data_in_high_ = 0;
    tama5_cmd_high_ = 0;
    tama5_out_low_ = 0;
    tama5_out_high_ = 0;
    tama5_bank_low_ = 1;
    tama5_bank_high_ = 0;
    std::memset(tama5_mem_, 0, sizeof(tama5_mem_));
    std::memset(tama5_rtc_pages_, 0, sizeof(tama5_rtc_pages_));
    tama5_rtc_regsel_ = 0;
    tama5_rtc_value_ = 0;
    tama5_timer_enabled_ = true;
    tama5_alarm_enabled_ = false;
    tama5_rtc_base_host_ = host_now();
    tama5_rtc_seconds_ = tama5_rtc_base_host_;
    tama5_rejections_ = 0;
    tama5_last_rejected_ = 0;

    std::memset(cam_regs_, 0, sizeof(cam_regs_));
    std::memset(cam_latched_, 0, sizeof(cam_latched_));
    cam_busy_ = false;
    cam_paused_ = false;
    cam_remaining_ = 0;
    cam_total_ = 0;
    cam_rejections_ = 0;
    cam_last_rejected_ = 0;
    cam_frame_ = 0;

    rtc_.reset();
    reset_round22_state();
}

void Cartridge::reset_round27_state() {
    mbc6_busy_ = 0;
    mbc6_pending_op_ = 0;
    mbc6_pending_offset_ = 0;
    mbc6_timeout_ = false;
    mbc6_toggle_ = 0;
    mbc7_ee_busy_ = 0;
    mbc7_ee_pending_op_ = 0;
    mbc7_ee_pending_addr_ = 0;
    mbc7_ee_pending_word_ = 0;
    huc3_ir_warmup_ = 0;
    huc3_ir_run_ = 0;
    huc3_ir_faded_ = false;
}

void Cartridge::reset_round50_state() {
    mbc6_toggle_ = 0;
    cam_frame_ = 0;
}

void Cartridge::reset_round22_state() {
    std::memset(cam_sensor_, 0, sizeof(cam_sensor_));
    cam_shift_bits_ = 0;
    cam_shift_clock_ = 0;
    tilt_model_active_ = false;
    tilt_neutral_x_ = kTiltNeutral;
    tilt_neutral_y_ = kTiltNeutral;
    tilt_target_x_ = 0;
    tilt_target_y_ = 0;
    tilt_pos_q_x_ = 0;
    tilt_pos_q_y_ = 0;
    tilt_rate_q_ = kTiltDefaultRateQ16;
    tilt_events_ = 0;
    huc3_ir_events_ = 0;
}

uint32_t Cartridge::host_now() const {
    if (time_source_) return time_source_();
    return static_cast<uint32_t>(std::time(nullptr));
}

void Cartridge::set_time_source(std::function<uint32_t()> source) {
    if (loaded_) {
        sync_huc3_rtc();
        sync_tama5_rtc();
    }
    time_source_ = source;
    rtc_.set_time_source(source);
    if (loaded_) {
        huc3_rtc_base_host_ = host_now();
        tama5_rtc_base_host_ = host_now();
    }
}

void Cartridge::unload() {
    const bool motor_was_on = rumble_active();
    loaded_ = false;
    mbc1_multicart_ = Mbc1Multicart::None;
    mapper_ = Mapper::RomOnly;
    header_ = CartridgeHeader();
    header_offset_ = 0;
    rom_.clear();
    ram_.clear();
    mbc6_flash_.clear();
    rom_banks_ = 0;
    ram_banks_ = 0;
    reset_runtime();
    if (motor_was_on) {
        // Dropping a cartridge stops its motor: report the real output change
        // so a host motor cannot stay stuck on across ROM loads.
        ++rumble_events_;
        if (rumble_callback_) rumble_callback_(false);
    }
}

void Cartridge::parse_header() {
    header_ = CartridgeHeader();
    const uint8_t* h = rom_.data() + header_offset_;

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
        case 0x0B:
        case 0x0C:
        case 0x0D:
            mapper_ = Mapper::MMM01;
            header_.has_ram = (header_.cart_type >= 0x0C);
            header_.has_battery = (header_.cart_type == 0x0D);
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
        case 0x20:  // MBC6 + RAM + battery (+ 1 MiB flash)
            mapper_ = Mapper::MBC6;
            header_.has_ram = true;
            header_.has_battery = true;
            break;
        case 0x22:  // MBC7 + accelerometer + rumble + EEPROM + battery
            mapper_ = Mapper::MBC7;
            header_.has_rumble = true;
            header_.has_ram = true;  // internal 256-byte EEPROM, not cart RAM
            header_.has_battery = true;
            break;
        case 0xFC:  // Pocket Camera controller (MBC3-like banking + camera)
            mapper_ = Mapper::Camera;
            header_.has_ram = true;
            header_.has_battery = true;
            break;
        case 0xFD:  // Bandai TAMA5
            mapper_ = Mapper::TAMA5;
            header_.has_rtc = true;
            header_.has_battery = true;
            break;
        case 0xFE:  // HuC3
            mapper_ = Mapper::HuC3;
            header_.has_ram = true;
            header_.has_battery = true;
            header_.has_rtc = true;
            break;
        case 0xFF:  // HuC1 + RAM + battery (+ IR)
            mapper_ = Mapper::HuC1;
            header_.has_ram = true;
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

    // MMM01 images carry their header in the trailing 32 KiB menu block.
    header_offset_ = 0;
    if (rom_.size() >= 0x8000) {
        const size_t footer = rom_.size() - 0x8000;
        const uint8_t ftype = rom_[footer + 0x147];
        uint8_t sum = 0;
        for (uint16_t a = 0x0134; a <= 0x014C; ++a) {
            sum = static_cast<uint8_t>(sum - rom_[footer + a] - 1);
        }
        if ((ftype == 0x0B || ftype == 0x0C || ftype == 0x0D) &&
            sum == rom_[footer + 0x14D]) {
            header_offset_ = footer;
        }
    }
    parse_header();

    // MBC30 detection: MBC30 is an MBC3-compatible mapper with an 8-bit ROM
    // bank register (256 banks / 4 MiB) and 8 RAM banks (64 KiB). The header
    // has no separate MBC30 type, so the rule uses the two MBC30-only
    // capabilities (SameBoy Core/mbc.c: MBC3 + (rom_size > 0x200000 ||
    // mbc_ram_size > 0x8000); Pan Docs/gbdev: MBC3 RAM max 32 KiB, MBC30
    // RAM 64 KiB e.g. Japanese Pokemon Crystal with RAM code 0x05):
    //   - valid MBC3+RAM type 0x10/0x12/0x13, AND
    //   - complete image (actual size >= declared size, so a short dump with
    //     a bogus 4 MiB header stays MBC3 and fails size validation), AND
    //   - declared ROM > 2 MiB (MBC3 addressing stops at 2 MiB) OR RAM size
    //     code 0x05 = 64 KiB (MBC3 supports at most 32 KiB).
    // Remaining uncertainty (cannot be resolved from a header): flash carts /
    // homebrew with an MBC3 type and >2 MiB ROM or 64 KiB RAM are classified
    // as MBC30 even if the board is a plain MBC3; an MBC30 board wired with
    // <=2 MiB ROM and <=32 KiB RAM is indistinguishable and stays MBC3. RAM
    // code 0x04 (128 KiB) is not a valid MBC3/MBC30 size and is rejected.
    if (mapper_ == Mapper::MBC3 && header_.has_ram &&
        (header_.cart_type == 0x10 || header_.cart_type == 0x12 ||
         header_.cart_type == 0x13)) {
        const size_t declared_bytes = header_rom_size(header_.rom_size_code);
        const size_t actual_bytes = rom_.size();
        const bool complete = declared_bytes != 0 && actual_bytes >= declared_bytes;
        const bool big_rom = complete && declared_bytes > 2u * 1024u * 1024u;
        const bool ram64 = complete && header_.ram_size_code == 0x05;
        if (big_rom || ram64) mapper_ = Mapper::MBC30;
    }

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

    // MBC1 multicart detection (BGB/SameBoy heuristic): 1 MiB MBC1 image.
    // Variant 1 (MBC1M): four 256 KiB slots; slots 0 and 1 must carry valid
    // headers and the same 48-byte logo/signature (0x104-0x133); slots 2 and
    // 3 either repeat that header or have an erased 0xFF header block.
    // Variant 2: two 512 KiB games with valid headers/logo at banks 0 and
    // 0x20 (offsets 0 and 0x80000). Mirrored overdumps are rejected.
    mbc1_multicart_ = Mbc1Multicart::None;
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
        bool mirrored = std::memcmp(base + 0x150, base + slot_bytes + 0x150,
                                    slot_bytes - 0x150) == 0;
        if (slot0_1_ok && slot2_ok && slot3_ok && !mirrored) {
            mbc1_multicart_ = Mbc1Multicart::Four256K;
        } else if (has_logo_data && header_valid(0) && header_valid(0x80000) &&
                   same_logo(0x80000) && !mirrored &&
                   std::memcmp(base, base + 0x80000, 0x80000) != 0) {
            // Two distinct 512 KiB games with headers at banks 0 and 0x20;
            // plain 2x/4x overdumps are rejected above.
            mbc1_multicart_ = Mbc1Multicart::Two512K;
        }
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
        case 0x06: declared_ram = 16 * 1024; break;  // non-standard 16 KiB header
        default: {
            char buf[64];
            std::snprintf(buf, sizeof(buf), "invalid RAM size code 0x%02X", header_.ram_size_code);
            return fail(buf);
        }
    }
    size_t ram_bytes = 0;
    if (mapper_ == Mapper::MBC2) {
        ram_bytes = 512;
    } else if (mapper_ == Mapper::MBC6) {
        ram_bytes = kMbc6RamSize;  // fixed 32 KiB (4 x 8 KiB)
    } else if (mapper_ == Mapper::MBC7 || mapper_ == Mapper::TAMA5) {
        ram_bytes = 0;  // internal register window / internal 32-byte memory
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
                          mapper_ == Mapper::MBC1 && mbc1_multicart_ != Mbc1Multicart::None
                              ? "MBC1 multicart"
                                                                     : mapper_name(mapper_),
                          max_ram / 1024u);
            return fail(buf);
        }
    }
    ram_.assign(ram_bytes, 0x00);
    ram_banks_ = (ram_bytes + 0x1FFFu) / 0x2000u;
    if (ram_banks_ == 0 && ram_bytes > 0) ram_banks_ = 1;

    reset_runtime();
    if (mapper_ == Mapper::MBC6) mbc6_flash_.assign(kMbc6FlashSize, 0xFF);
    // RAM-only carts (ROM+RAM) have no enable register.
    if (mapper_ == Mapper::RomOnly && !ram_.empty()) ram_enable_ = true;

    loaded_ = true;
    return true;
}

// ---------------------------------------------------------------------------
// Banking
// ---------------------------------------------------------------------------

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
                bank = mbc1_multicart_ == Mbc1Multicart::Four256K
                           ? uint16_t(uint16_t(bank2_) << 4)
                           : uint16_t(uint16_t(bank2_) << 5);
            }
            return mask_rom_bank(bank);
        }
        case Mapper::HuC1:
            // HuC1 keeps the lower 16 KiB window fixed on ROM bank 0.
            return 0;
        case Mapper::MMM01: {
            if (!mmm01_mapped_) {
                return mask_rom_bank(uint16_t(rom_banks_ >= 2 ? rom_banks_ - 2 : 0));
            }
            const uint16_t base = uint16_t((uint16_t(mmm01_bank_high_) << 7) |
                                           (uint16_t(mmm01_bank_mid_) << 5));
            const uint16_t prot = uint16_t((uint16_t(mmm01_mask_ & 0x0F) << 1) & 0x1F);
            return mask_rom_bank(uint16_t(base | (uint16_t(mmm01_bank_low_) & prot)));
        }
        case Mapper::RomOnly:
        case Mapper::MBC3:
        case Mapper::MBC30:
        case Mapper::MBC5:
        case Mapper::HuC3:
        case Mapper::TAMA5:
        case Mapper::Camera:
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
            const bool four = mbc1_multicart_ == Mbc1Multicart::Four256K;
            // MBC1M ignores BANK1 bit 4 (only four banks per 256 KiB slot).
            const uint16_t low = four ? uint16_t(bank1_ & 0x0F)
                                      : uint16_t(bank1_ & 0x1F);
            uint16_t b = four ? uint16_t((uint16_t(bank2_) << 4) | low)
                              : uint16_t((uint16_t(bank2_) << 5) | low);
            // Bank 0 is never mapped in the high window: if the effective
            // low bank bits are 0 the translated bank is incremented. This
            // applies in mode 0 and mode 1 and for all wiring variants
            // (bank 0 of games $10/$20/$30 maps to $11/$21/$31 on MBC1M;
            // bank 0 of the 512 KiB halves maps to $01/$21 on standard MBC1).
            if (low == 0) b = uint16_t(b + 1);
            bank = b;
            break;
        }
        case Mapper::HuC1:
            // 6-bit ROM bank register, bank 0 is selectable.
            bank = uint16_t(bank1_ & 0x3F);
            break;
        case Mapper::MBC2: {
            uint16_t b = bank1_ & 0x0F;
            if (b == 0) b = 1;
            bank = b;
            break;
        }
        case Mapper::MBC3:
            bank = (bank1_ & 0x7F) == 0 ? uint16_t(1) : uint16_t(bank1_ & 0x7F);
            break;
        case Mapper::MBC30:
            bank = bank1_ == 0 ? uint16_t(1) : uint16_t(bank1_);
            break;
        case Mapper::MBC5:
            bank = rom_bank_ & 0x1FF;
            break;
        case Mapper::MBC7:
            bank = rom_bank_ & 0x7F;
            break;
        case Mapper::MBC6:
            bank = mbc6_bank_a_ & 0x7F;
            break;
        case Mapper::HuC3:
            bank = bank1_ & 0x7F;  // bank 0 is selectable
            break;
        case Mapper::MMM01: {
            if (!mmm01_mapped_) {
                bank = uint16_t(rom_banks_ > 0 ? rom_banks_ - 1 : 0);
                break;
            }
            const uint16_t base = uint16_t((uint16_t(mmm01_bank_high_) << 7) |
                                           (uint16_t(mmm01_bank_mid_) << 5));
            const uint16_t low = mmm01_bank_low_ & 0x1F;
            const uint16_t prot = uint16_t((uint16_t(mmm01_mask_ & 0x0F) << 1) & 0x1F);
            uint16_t b = uint16_t(base | low);
            if ((low & ~prot) == 0) b = uint16_t(base | (low | 0x01));
            bank = b;
            break;
        }
        case Mapper::TAMA5:
            bank = uint16_t(((tama5_bank_high_ & 0x01) << 4) | (tama5_bank_low_ & 0x0F));
            break;
        case Mapper::Camera:
            bank = rom_bank_ & 0x3F;  // bank 0 selectable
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
        case Mapper::HuC1:
            return uint8_t(bank2_ & 0x03);
        case Mapper::MBC3:
        case Mapper::HuC3:
            return uint8_t(ram_bank_ & 0x03);
        case Mapper::MBC30:
            return uint8_t(ram_bank_ & 0x07);
        case Mapper::MBC5:
            // On rumble carts bit 3 drives the motor, not the RAM chip.
            return header_.has_rumble ? uint8_t(ram_bank_ & 0x07) : uint8_t(ram_bank_ & 0x0F);
        case Mapper::MMM01: {
            // Masked low bits keep their stored value; mode 0 blocks the
            // unmasked low bits (they read as 0) while RAM high/mask stay.
            const uint8_t low = mmm01_mode_ == 0
                                    ? uint8_t(mmm01_ram_low_ & mmm01_ram_mask_ & 0x03)
                                    : uint8_t(mmm01_ram_low_ & 0x03);
            return uint8_t(((mmm01_ram_high_ & 0x03) << 2) | low);
        }
        case Mapper::Camera:
            return uint8_t(ram_bank_ & 0x0F);
        case Mapper::MBC6:
            return uint8_t(mbc6_ram_a_ & 0x07);
        case Mapper::RomOnly:
        default:
            return 0;
    }
}

// ---------------------------------------------------------------------------
// ROM / RAM access
// ---------------------------------------------------------------------------

uint8_t Cartridge::read(uint16_t addr) const {
    if (!loaded_) return 0xFF;
    const uint16_t a = uint16_t(addr & 0x7FFF);
    if (mapper_ == Mapper::MBC6) {
        if (a < 0x4000) return a < rom_.size() ? rom_[a] : 0xFF;
        return mbc6_read_window(a, a >= 0x6000);
    }
    const uint16_t bank = (a & 0x4000) ? map_high_bank() : map_low_bank();
    const size_t index = (static_cast<size_t>(bank) << 14) | (a & 0x3FFF);
    return index < rom_.size() ? rom_[index] : 0xFF;
}

uint8_t Cartridge::read_ram_byte(uint8_t bank, uint16_t offset) const {
    if (ram_.empty()) return 0xFF;
    const size_t b = ram_banks_ > 0 ? (bank & (ram_banks_ - 1)) : 0;
    const size_t index = (b * 0x2000u + (offset & 0x1FFFu)) & (ram_.size() - 1);
    return ram_[index];
}

void Cartridge::write_ram_byte(uint8_t bank, uint16_t offset, uint8_t value) {
    if (ram_.empty()) return;
    const size_t b = ram_banks_ > 0 ? (bank & (ram_banks_ - 1)) : 0;
    const size_t index = (b * 0x2000u + (offset & 0x1FFFu)) & (ram_.size() - 1);
    ram_[index] = value;
}

uint8_t Cartridge::read_ram(uint16_t addr) const {
    if (!loaded_) return 0xFF;
    const uint16_t offset = uint16_t(addr & 0x1FFF);

    switch (mapper_) {
        case Mapper::MBC6: {
            if (!ram_enable_ || ram_.empty()) return 0xFF;
            const size_t page = (offset < 0x1000) ? (mbc6_ram_a_ & 0x07) : (mbc6_ram_b_ & 0x07);
            const size_t index = ((page << 12) | (offset & 0x0FFF)) & (ram_.size() - 1);
            return ram_[index];
        }
        case Mapper::MBC7: {
            // Both enable gates must be open to reach the register window.
            if (!(mbc7_enable1_ && mbc7_enable2_)) return 0xFF;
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
                case 0x8: {
                    uint8_t v = uint8_t(0x3C | (mbc7_eeprom_ & 0xC2));
                    const bool do_bit = (mbc7_ee_busy_ == 0) &&
                                        ((mbc7_ee_state_ == 4) ? mbc7_ee_do_bit_ : true);
                    if (do_bit) v |= 0x01;
                    return v;
                }
                default:
                    return 0xFF;
            }
        }
        case Mapper::HuC1: {
            if (huc1_ir_mode_) return uint8_t(0xC0 | (huc1_ir_light_ ? 1 : 0));
            // HuC1 has no RAM-enable gate: all values except 0x0E select RAM.
            return read_ram_byte(ram_bank_selected(), offset);
        }
        case Mapper::HuC3: {
            switch (huc3_mode_ & 0x0F) {
                case 0x0:
                case 0xA:
                    return read_ram_byte(uint8_t(ram_bank_ & 0x03), offset);
                case 0xC:
                    return uint8_t(0x80 | ((huc3_cmd_ & 0x07) << 4) | (huc3_result_ & 0x0F));
                case 0xD:
                    return 0xF1;  // semaphore: bit 0 = ready
                case 0xE:
                    // Bits 2-6 are shared with the mode-C command/result
                    // register (command bits 4-6 and result bits 2-3); bit 7
                    // is open-bus high, bit 1 reads 0, bit 0 is IR light.
                    return uint8_t(0x80 | ((huc3_cmd_ & 0x07) << 4) |
                                  (huc3_result_ & 0x0C) |
                                  (huc3_ir_sensed_light() ? 1 : 0));
                default:
                    return 0xFF;
            }
        }
        case Mapper::MMM01: {
            if (!ram_enable_) return 0xFF;
            return read_ram_byte(ram_bank_selected(), offset);
        }
        case Mapper::TAMA5: {
            if (offset & 1) return uint8_t(0xF0 | (tama5_reg_ & 0x0F));
            // Data port mirrors A000/A100/... (only A15, A14 and A0 decoded).
            switch (tama5_reg_ & 0x0F) {
                case 0x0A:
                    return 0xF1;  // status: low bits 01 = ready
                case 0x0C:
                    return uint8_t(0xF0 | (tama5_out_low_ & 0x0F));
                case 0x0D:
                    return uint8_t(0xF0 | (tama5_out_high_ & 0x0F));
                default:
                    return 0xF0;
            }
        }
        case Mapper::Camera: {
            if (ram_bank_ & 0x10) {
                const uint8_t reg = uint8_t(addr & 0x7F);  // mirrors every 0x80
                if (reg == 0x00) {
                    return uint8_t((cam_regs_[0] & 0x06) | (cam_busy_ ? 0x01 : 0x00));
                }
                if (reg <= 0x35) return 0x00;  // write-only registers
                return 0x00;
            }
            if (cam_busy_) return 0x00;  // SRAM reads return 0 while capturing
            return read_ram_byte(uint8_t(ram_bank_ & 0x0F), offset);
        }
        case Mapper::RomOnly:
            if (!ram_enable_) return 0xFF;
            return read_ram_byte(0, offset);
        case Mapper::MBC1:
            if (!ram_enable_) return 0xFF;
            return read_ram_byte(banking_mode_ ? uint8_t(bank2_ & 0x03) : 0, offset);
        case Mapper::MBC2:
            if (!ram_enable_ || ram_.size() < 512) return 0xFF;
            return uint8_t(0xF0 | (ram_[offset & 0x1FF] & 0x0F));
        case Mapper::MBC3:
        case Mapper::MBC30:
            if (!ram_enable_) return 0xFF;
            if (ram_bank_ < 0x08) return read_ram_byte(uint8_t(ram_bank_), offset);
            if (header_.has_rtc && ram_bank_ >= 0x08 && ram_bank_ <= 0x0C) {
                return rtc_.read_register(uint8_t(ram_bank_ - 0x08));
            }
            return 0xFF;
        case Mapper::MBC5:
            if (!ram_enable_) return 0xFF;
            return read_ram_byte(ram_bank_selected(), offset);
        default:
            return 0xFF;
    }
}

void Cartridge::write_ram(uint16_t addr, uint8_t value) {
    if (!loaded_) return;
    const uint16_t offset = uint16_t(addr & 0x1FFF);

    switch (mapper_) {
        case Mapper::MBC6: {
            if (!ram_enable_ || ram_.empty()) return;
            const size_t page = (offset < 0x1000) ? (mbc6_ram_a_ & 0x07) : (mbc6_ram_b_ & 0x07);
            const size_t index = ((page << 12) | (offset & 0x0FFF)) & (ram_.size() - 1);
            ram_[index] = value;
            return;
        }
        case Mapper::MBC7:
            if (!(mbc7_enable1_ && mbc7_enable2_)) return;
            if (offset >= 0x1000) return;
            switch ((offset >> 4) & 0x0F) {
                case 0x0:  // clear latch (0x55)
                    if (value == 0x55) {
                        mbc7_x_ = 0x8000;
                        mbc7_y_ = 0x8000;
                        mbc7_latched_ = false;
                    }
                    break;
                case 0x1:  // latch accelerometer (0xAA)
                    if (value == 0xAA && !mbc7_latched_) {
                        uint16_t x = accel_x_;
                        uint16_t y = accel_y_;
                        if (accel_callback_) accel_callback_(x, y);
                        const bool changed = (x != mbc7_x_ || y != mbc7_y_);
                        mbc7_x_ = x;
                        mbc7_y_ = y;
                        accel_x_ = x;
                        accel_y_ = y;
                        mbc7_latched_ = true;
                        if (changed) {
                            ++tilt_events_;
                            if (tilt_callback_) tilt_callback_(x, y);
                        }
                    }
                    break;
                case 0x8:  // EEPROM pin register (CS/CLK/DI)
                    mbc7_ee_write_pins(value);
                    break;
                default:
                    break;
            }
            return;
        case Mapper::HuC1:
            if (huc1_ir_mode_) {
                huc1_ir_led_ = (value & 0x01) != 0;
                return;
            }
            write_ram_byte(ram_bank_selected(), offset, value);
            return;
        case Mapper::HuC3:
            switch (huc3_mode_ & 0x0F) {
                case 0xA:
                    write_ram_byte(uint8_t(ram_bank_ & 0x03), offset, value);
                    break;
                case 0xB:
                    huc3_cmd_ = uint8_t((value >> 4) & 0x07);
                    huc3_arg_ = uint8_t(value & 0x0F);
                    break;
                case 0xD:
                    if ((value & 0x01) == 0) execute_huc3_command();
                    break;
                case 0xE:
                    huc3_ir_led_ = (value & 0x01) != 0;
                    break;
                default:
                    break;
            }
            return;
        case Mapper::MMM01:
            if (!ram_enable_) return;
            write_ram_byte(ram_bank_selected(), offset, value);
            return;
        case Mapper::TAMA5: {
            if (offset & 1) {
                tama5_reg_ = uint8_t(value & 0x0F);
                return;
            }
            const uint8_t v = uint8_t(value & 0x0F);
            const uint8_t reg = uint8_t(tama5_reg_ & 0x0F);
            // Register 6 always loads the command/high-address nibble, so it
            // also leaves the transparent RTC mode (0x08).
            if (reg == 0x6) {
                tama5_cmd_high_ = v;
                return;
            }
            if (tama5_cmd_high_ == 0x08) {
                // Transparent TC8521AM RTC access.
                if (reg == 0x4) {
                    tama5_rtc_regsel_ = v;
                } else if (reg == 0x5) {
                    tama5_rtc_value_ = v;
                } else if (reg == 0x7) {
                    const bool read = (v & 0x01) != 0;
                    const int page = (v >> 1) & 0x03;
                    const int idx = tama5_rtc_regsel_ & 0x0F;
                    if (read) {
                        tama5_out_low_ = tama5_rtc_nibble(page, idx);
                        tama5_out_high_ = 0;
                    } else {
                        if (idx <= 12) {
                            if (page == 0) {
                                tama5_write_timer_nibble(idx, tama5_rtc_value_);
                            } else {
                                tama5_rtc_pages_[page - 1][idx] = uint8_t(tama5_rtc_value_ & 0x0F);
                            }
                        }
                    }
                }
                return;
            }
            switch (reg) {
                case 0x0:
                    tama5_bank_low_ = v;
                    break;
                case 0x1:
                    tama5_bank_high_ = uint8_t(v & 0x01);
                    break;
                case 0x4:
                    tama5_data_in_low_ = v;
                    break;
                case 0x5:
                    tama5_data_in_high_ = v;
                    break;
                case 0x7: {
                    const uint8_t mode = uint8_t((tama5_cmd_high_ >> 1) & 0x07);
                    const int mem_addr = ((tama5_cmd_high_ & 0x01) << 4) | v;
                    switch (mode) {
                        case 0:
                            tama5_mem_[mem_addr & 0x1F] =
                                uint8_t((tama5_data_in_low_ & 0x0F) |
                                        ((tama5_data_in_high_ & 0x0F) << 4));
                            break;
                        case 1: {
                            const uint8_t byte = tama5_mem_[mem_addr & 0x1F];
                            tama5_out_low_ = uint8_t(byte & 0x0F);
                            tama5_out_high_ = uint8_t(byte >> 4);
                            break;
                        }
                        case 2: {
                            const uint8_t command = uint8_t((tama5_cmd_high_ << 4) | v);
                            tama5_mcu_command(command);
                            break;
                        }
                        default:
                            tama5_rejections_++;
                            tama5_last_rejected_ =
                                uint8_t((tama5_cmd_high_ << 4) | v);
                            break;
                    }
                    break;
                }
                default:
                    break;
            }
            return;
        }
        case Mapper::Camera: {
            if (ram_bank_ & 0x10) {
                const uint8_t reg = uint8_t(addr & 0x7F);
                if (reg <= 0x35) {
                    if (reg == 0x00) {
                        camera_start_or_pause(value);
                    } else {
                        cam_regs_[reg] = value;
                    }
                } else {
                    cam_rejections_++;
                    cam_last_rejected_ = reg;
                }
                return;
            }
            if (cam_busy_) return;  // writes are ignored while capturing
            if (ram_enable_) write_ram_byte(uint8_t(ram_bank_ & 0x0F), offset, value);
            return;
        }
        case Mapper::RomOnly:
            if (!ram_enable_) return;
            write_ram_byte(0, offset, value);
            break;
        case Mapper::MBC1:
            if (!ram_enable_) return;
            write_ram_byte(banking_mode_ ? uint8_t(bank2_ & 0x03) : 0, offset, value);
            break;
        case Mapper::MBC2:
            if (!ram_enable_) return;
            if (ram_.size() >= 512) ram_[offset & 0x1FF] = uint8_t(value & 0x0F);
            break;
        case Mapper::MBC3:
        case Mapper::MBC30:
            if (!ram_enable_) return;
            if (ram_bank_ < 0x08) {
                write_ram_byte(uint8_t(ram_bank_), offset, value);
            } else if (header_.has_rtc && ram_bank_ >= 0x08 && ram_bank_ <= 0x0C) {
                rtc_.write_register(uint8_t(ram_bank_ - 0x08), value);
            }
            break;
        case Mapper::MBC5:
            if (!ram_enable_) return;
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
        case Mapper::TAMA5:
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
        case Mapper::HuC1:
            if (a < 0x2000) {
                // 0x0E selects the IR register; every other value selects RAM.
                huc1_ir_mode_ = ((value & 0x0F) == 0x0E);
            } else if (a < 0x4000) {
                bank1_ = uint8_t(value & 0x3F);
            } else if (a < 0x6000) {
                bank2_ = uint8_t(value & 0x03);
            }
            // 0x6000-0x7FFF has no effect on HuC1.
            break;
        case Mapper::HuC3:
            if (a < 0x2000) {
                const uint8_t mode = uint8_t(value & 0x0F);
                if (mode == 0x0E && huc3_mode_ != 0x0E) {
                    huc3_ir_warmup_ = kHuc3IrWarmupMCycles;
                    huc3_ir_run_ = 0;
                    huc3_ir_faded_ = false;
                }
                huc3_mode_ = mode;
                ram_enable_ = (huc3_mode_ == 0x0A);
            } else if (a < 0x4000) {
                bank1_ = uint8_t(value & 0x7F);
            } else if (a < 0x6000) {
                ram_bank_ = uint8_t(value & 0x03);
            }
            break;
        case Mapper::MMM01: {
            const uint8_t v = uint8_t(value & 0x7F);
            switch (a & 0xF000) {
                case 0x0000:
                case 0x1000:
                    if (!mmm01_mapped_) {
                        mmm01_ram_mask_ = uint8_t((v >> 4) & 0x03);
                        ram_enable_ = ((v & 0x0F) == 0x0A);
                        if (v & 0x40) mmm01_mapped_ = true;
                    } else {
                        ram_enable_ = ((v & 0x0F) == 0x0A);
                    }
                    break;
                case 0x2000:
                case 0x3000: {
                    // Masked ROM bank low bits are write-locked in both the
                    // boot (unmapped) and mapped states.
                    const uint8_t prot = uint8_t(((mmm01_mask_ & 0x0F) << 1) & 0x1F);
                    const uint8_t writable = uint8_t(~prot & 0x1F);
                    mmm01_bank_low_ = uint8_t((mmm01_bank_low_ & ~writable) |
                                             (v & writable));
                    if (!mmm01_mapped_) mmm01_bank_mid_ = uint8_t((v >> 5) & 0x03);
                    break;
                }
                case 0x4000:
                case 0x5000: {
                    // Writes to masked RAM bank low bits are blocked.
                    const uint8_t writable = uint8_t(~mmm01_ram_mask_ & 0x03);
                    mmm01_ram_low_ = uint8_t((mmm01_ram_low_ & ~writable) | (v & writable));
                    if (!mmm01_mapped_) {
                        mmm01_ram_high_ = uint8_t((v >> 2) & 0x03);
                        mmm01_bank_high_ = uint8_t((v >> 4) & 0x03);
                        mmm01_we_disable_ = uint8_t((v >> 6) & 0x01);
                    }
                    break;
                }
                default:  // 0x6000/0x7000
                    if (!mmm01_we_disable_) mmm01_mode_ = uint8_t(v & 0x01);
                    if (!mmm01_mapped_) {
                        mmm01_mask_ = uint8_t((v >> 2) & 0x0F);
                        mmm01_mux_ = uint8_t((v >> 6) & 0x01);
                    }
                    break;
            }
            break;
        }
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
        case Mapper::MBC30:
            if (a < 0x2000) {
                ram_enable_ = ((value & 0x0F) == 0x0A);
            } else if (a < 0x4000) {
                bank1_ = uint8_t(mapper_ == Mapper::MBC30 ? value : (value & 0x7F));
            } else if (a < 0x6000) {
                ram_bank_ = uint8_t(mapper_ == Mapper::MBC30 ? (value & 0x0F) : value);
            } else {
                // Latch on a 0 -> 1 transition of bit 0 (higher bits ignored).
                if ((rtc_latch_prev_ & 0x01) == 0x00 && (value & 0x01) == 0x01 &&
                    header_.has_rtc) {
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
                // The motor output is kept in its own state field so save-states
                // restore it explicitly instead of deriving it from ram_bank_.
                const bool before = rumble_active();
                ram_bank_ = uint8_t(value & 0x0F);
                mbc5_rumble_ = header_.has_rumble && ((value & 0x08) != 0);
                update_rumble(before);
            }
            // 0x6000-0x7FFF: unused on MBC5
            break;
        case Mapper::MBC6:
            if (a < 0x0400) {
                ram_enable_ = ((value & 0x0F) == 0x0A);
            } else if (a < 0x0800) {
                mbc6_ram_a_ = uint8_t(value & 0x07);
            } else if (a < 0x0C00) {
                mbc6_ram_b_ = uint8_t(value & 0x07);
            } else if (a < 0x1000) {
                mbc6_flash_enable_ = (value & 0x01) != 0;
            } else if (a < 0x1400) {
                mbc6_flash_write_enable_ = (value & 0x01) != 0;
            } else if (a < 0x2800) {
                mbc6_bank_a_ = uint8_t(value & 0x7F);
            } else if (a < 0x3000) {
                mbc6_flash_a_ = (value & 0x08) != 0;
            } else if (a < 0x3800) {
                mbc6_bank_b_ = uint8_t(value & 0x7F);
            } else if (a < 0x4000) {
                mbc6_flash_b_ = (value & 0x08) != 0;
            } else if (a < 0x6000) {
                if (mbc6_flash_a_ && mbc6_flash_enable_) mbc6_write_flash(a, false, value);
            } else {
                if (mbc6_flash_b_ && mbc6_flash_enable_) mbc6_write_flash(a, true, value);
            }
            break;
        case Mapper::MBC7:
            if (a < 0x2000) {
                mbc7_enable1_ = ((value & 0x0F) == 0x0A);
                if (!mbc7_enable1_) mbc7_enable2_ = false;
            } else if (a < 0x4000) {
                rom_bank_ = uint16_t(value & 0x7F);
            } else if (a < 0x6000) {
                const bool before = rumble_active();
                mbc7_rumble_ = (value & 0x08) != 0;
                // Bit 6 enables the register window; bit 3 is the rumble bit.
                mbc7_enable2_ = ((value & 0xF7) == 0x40);
                update_rumble(before);
            }
            break;
        case Mapper::Camera:
            if (a < 0x2000) {
                ram_enable_ = ((value & 0x0F) == 0x0A);
            } else if (a < 0x4000) {
                rom_bank_ = uint16_t(value & 0x3F);
            } else if (a < 0x6000) {
                ram_bank_ = uint8_t(value & 0x1F);  // bit 4 selects camera regs
            }
            break;
        default:
            break;
    }
}

void Cartridge::update_rumble(bool before) {
    const bool after = rumble_active();
    if (after == before) return;
    ++rumble_events_;
    if (rumble_callback_) rumble_callback_(after);
}

// ---------------------------------------------------------------------------
// MBC6: dual ROM/flash windows, 1 MiB flash and 32 KiB RAM
// ---------------------------------------------------------------------------

uint8_t Cartridge::mbc6_read_window(uint16_t addr, bool window_b) const {
    const uint8_t bank = uint8_t((window_b ? mbc6_bank_b_ : mbc6_bank_a_) & 0x7F);
    const uint16_t off = uint16_t(addr & 0x1FFF);
    if (!(window_b ? mbc6_flash_b_ : mbc6_flash_a_)) {
        if (rom_.empty()) return 0xFF;
        const size_t rom8k = rom_.size() / 0x2000u;
        if (rom8k == 0) return 0xFF;
        size_t b = size_t(bank) & 0x7F;
        if ((rom8k & (rom8k - 1)) == 0) b &= rom8k - 1;
        else b %= rom8k;
        const size_t index = b * 0x2000u + off;
        return index < rom_.size() ? rom_[index] : 0xFF;
    }
    if (!mbc6_flash_enable_ || mbc6_flash_.empty()) return 0xFF;
    const size_t flash_offset = (size_t(bank) << 13) | off;
    if (flash_offset >= mbc6_flash_.size()) return 0xFF;
    switch (mbc6_flash_mode_) {
        case kMbc6ModeId:
            return (flash_offset & 1u) ? 0x81 : 0xC2;  // Macronix MX29F008TC ID
        case kMbc6ModeStatus:
        case kMbc6ModeProgram:
        case kMbc6ModeHiddenProgram: {
            // Pan Docs/Dan Docs/iceboy: bit 7 = ready (0 while busy, 1 when
            // done), bit 4 = timeout, bit 1 = sector 0 protected. Round 50
            // adds the toggle bits documented for the Macronix MX29F/29LV
            // family: Q6 toggles on each status read while busy and Q2
            // toggles for erase operations. iceboy reports Q6 as undefined
            // on the NP 29F008ATC and no MX29F008TC datasheet is public, so
            // the toggle bits are model values (see MODEL.md).
            const bool busy = mbc6_busy_ != 0;
            uint8_t status = uint8_t((busy ? 0x00 : 0x80) |
                                     (mbc6_timeout_ ? 0x10 : 0x00) |
                                     (mbc6_sector0_protected_ ? 0x02 : 0x00));
            if (busy) {
                mbc6_toggle_ ^= 1;
                if (mbc6_toggle_) status |= 0x40;  // DQ6 toggle bit
                const bool erase = mbc6_pending_op_ == 2 ||
                                   mbc6_pending_op_ == 3 ||
                                   mbc6_pending_op_ == 5;
                if (erase && mbc6_toggle_) status |= 0x04;  // DQ2 toggle bit
            }
            return status;
        }
        case kMbc6ModeHiddenRead:
            return mbc6_hidden_[flash_offset & (kMbc6HiddenSize - 1)];
        default:
            return mbc6_flash_[flash_offset];
    }
}

void Cartridge::mbc6_flash_erase_sector(uint32_t flash_offset) {
    if (mbc6_flash_.empty()) return;
    const uint32_t sector = (flash_offset / 0x20000u) & 0x07u;  // 128 KiB sectors
    if (sector == 0 && (mbc6_sector0_protected_ || !mbc6_flash_write_enable_)) return;
    const size_t start = size_t(sector) * 0x20000u;
    if (start + 0x20000u > mbc6_flash_.size()) return;
    std::fill(mbc6_flash_.begin() + start, mbc6_flash_.begin() + start + 0x20000u, 0xFF);
}

void Cartridge::mbc6_flash_erase_chip() {
    if (mbc6_flash_.empty()) return;
    for (uint32_t sector = 0; sector < 8; ++sector) {
        if (sector == 0 && (mbc6_sector0_protected_ || !mbc6_flash_write_enable_)) continue;
        const size_t start = size_t(sector) * 0x20000u;
        std::fill(mbc6_flash_.begin() + start, mbc6_flash_.begin() + start + 0x20000u, 0xFF);
    }
}

void Cartridge::mbc6_start_busy(uint8_t op, uint32_t pending_offset, uint32_t cycles) {
    mbc6_pending_op_ = op;
    mbc6_pending_offset_ = pending_offset;
    mbc6_busy_ = cycles;
    mbc6_toggle_ = 0;
}

void Cartridge::mbc6_apply_pending() {
    const uint8_t op = mbc6_pending_op_;
    mbc6_pending_op_ = 0;
    if (op == 1 || op == 4) {
        const bool hidden = op == 4;
        if (hidden) {
            if (mbc6_flash_write_enable_) {
                for (size_t i = 0; i < 128; ++i) {
                    const size_t target = size_t(mbc6_prog_page_ & 0x80u) + i;
                    if (mbc6_prog_mask_[i] && target < kMbc6HiddenSize) {
                        mbc6_hidden_[target] &= mbc6_prog_buf_[i];
                    }
                }
            }
        } else if (mbc6_prog_page_ + 128 <= mbc6_flash_.size()) {
            const uint32_t sector = mbc6_prog_page_ / 0x20000u;
            const bool allowed = sector != 0 ||
                                 (mbc6_flash_write_enable_ && !mbc6_sector0_protected_);
            if (allowed) {
                for (size_t i = 0; i < 128; ++i) {
                    if (mbc6_prog_mask_[i]) {
                        mbc6_flash_[size_t(mbc6_prog_page_) + i] &= mbc6_prog_buf_[i];
                    }
                }
            }
        }
        mbc6_prog_count_ = 0;
        mbc6_prog_page_ = 0xFFFFFFFFu;
        std::memset(mbc6_prog_mask_, 0, sizeof(mbc6_prog_mask_));
    } else if (op == 2) {
        mbc6_flash_erase_sector(mbc6_pending_offset_);
    } else if (op == 3) {
        mbc6_flash_erase_chip();
    } else if (op == 5) {
        if (mbc6_flash_write_enable_) std::memset(mbc6_hidden_, 0xFF, sizeof(mbc6_hidden_));
    }
}

void Cartridge::mbc6_flash_commit_program() {
    const bool hidden = mbc6_flash_mode_ == kMbc6ModeHiddenProgram;
    mbc6_flash_mode_ = kMbc6ModeStatus;
    mbc6_flash_state_ = 0;
    if (hidden) {
        if (mbc6_flash_write_enable_) {
            mbc6_start_busy(4, mbc6_prog_page_, kMbc6HiddenProgramBusyMCycles);
        } else {
            mbc6_prog_count_ = 0;
            std::memset(mbc6_prog_mask_, 0, sizeof(mbc6_prog_mask_));
        }
    } else if (mbc6_prog_page_ + 128 <= mbc6_flash_.size()) {
        const uint32_t sector = mbc6_prog_page_ / 0x20000u;
        const bool allowed = sector != 0 ||
                             (mbc6_flash_write_enable_ && !mbc6_sector0_protected_);
        if (allowed) {
            mbc6_start_busy(1, mbc6_prog_page_, kMbc6PageProgramBusyMCycles);
        } else {
            mbc6_prog_count_ = 0;
            mbc6_prog_page_ = 0xFFFFFFFFu;
            std::memset(mbc6_prog_mask_, 0, sizeof(mbc6_prog_mask_));
        }
    }
}

void Cartridge::mbc6_write_flash(uint16_t addr, bool window_b, uint8_t value) {
    const uint8_t bank = uint8_t((window_b ? mbc6_bank_b_ : mbc6_bank_a_) & 0x7F);
    const uint16_t off = uint16_t(addr & 0x1FFF);
    const uint32_t flash_offset = (uint32_t(bank) << 13) | off;
    if (mbc6_busy_ != 0) {
        // Self-timed program/erase ignores all writes, including 0xF0.
        // A write during busy raises the model timeout status bit.
        mbc6_timeout_ = true;
        return;
    }
    if (value == 0xF0) {
        mbc6_flash_mode_ = kMbc6ModeArray;
        mbc6_flash_state_ = 0;
        mbc6_prog_count_ = 0;
        mbc6_timeout_ = false;
        std::memset(mbc6_prog_mask_, 0, sizeof(mbc6_prog_mask_));
        return;
    }
    if (mbc6_flash_mode_ == kMbc6ModeProgram || mbc6_flash_mode_ == kMbc6ModeHiddenProgram) {
        if (mbc6_prog_count_ >= 128) {
            mbc6_flash_commit_program();
            return;
        }
        const bool hidden = mbc6_flash_mode_ == kMbc6ModeHiddenProgram;
        const uint32_t page = hidden ? (flash_offset & 0x80u) : (flash_offset & ~0x7Fu);
        const uint16_t index = uint16_t(flash_offset & 0x7Fu);
        if (mbc6_prog_count_ == 0) {
            mbc6_prog_page_ = page;
            std::memset(mbc6_prog_mask_, 0, sizeof(mbc6_prog_mask_));
        }
        if (page == mbc6_prog_page_) {
            mbc6_prog_buf_[index] = value;
            if (!mbc6_prog_mask_[index]) {
                mbc6_prog_mask_[index] = true;
                ++mbc6_prog_count_;
            }
        }
        return;
    }
    if (mbc6_flash_mode_ == kMbc6ModeId || mbc6_flash_mode_ == kMbc6ModeStatus ||
        mbc6_flash_mode_ == kMbc6ModeHiddenRead) {
        return;  // wait for the 0xF0 exit command
    }
    // Pan Docs MBC6 flash unlock addresses are bank-qualified flash offsets:
    // $5555 = bank 2 at $5555/$7555 and $2AAA = bank 1 at $4AAA/$6AAA.
    const bool at_5555 = flash_offset == 0x5555u;
    const bool at_2aaa = flash_offset == 0x2AAAu;
    switch (mbc6_flash_state_) {
        case 0:
            if (at_5555 && value == 0xAA) mbc6_flash_state_ = 1;
            break;
        case 1:
            if (at_2aaa && value == 0x55) mbc6_flash_state_ = 2;
            else if (at_5555 && value == 0xAA) mbc6_flash_state_ = 1;
            else mbc6_flash_state_ = 0;
            break;
        case 2:
            mbc6_flash_state_ = 0;
            if (!at_5555) break;
            if (value == 0x90) {
                mbc6_flash_mode_ = kMbc6ModeId;
            } else if (value == 0xA0) {
                mbc6_flash_mode_ = kMbc6ModeProgram;
                mbc6_prog_count_ = 0;
                mbc6_prog_page_ = 0xFFFFFFFFu;
                std::memset(mbc6_prog_mask_, 0, sizeof(mbc6_prog_mask_));
            } else if (value == 0x80) {
                mbc6_flash_state_ = 3;
            } else if (value == 0x60) {
                mbc6_flash_state_ = 5;
            }
            break;
        case 3:
            mbc6_flash_state_ = (at_5555 && value == 0xAA) ? 4 : 0;
            break;
        case 4:
            mbc6_flash_state_ = (at_2aaa && value == 0x55) ? 6 : 0;
            break;
        case 6: {
            mbc6_flash_state_ = 0;
            if (value == 0x30) {
                const uint32_t sector = (flash_offset / 0x20000u) & 0x07u;
                if (sector == 0 &&
                    (mbc6_sector0_protected_ || !mbc6_flash_write_enable_)) {
                    mbc6_flash_mode_ = kMbc6ModeStatus;
                    break;
                }
                mbc6_flash_mode_ = kMbc6ModeStatus;
                mbc6_start_busy(2, sector * 0x20000u, kMbc6SectorEraseBusyMCycles);
            } else if (value == 0x10) {
                mbc6_flash_mode_ = kMbc6ModeStatus;
                mbc6_start_busy(3, 0, kMbc6ChipEraseBusyMCycles);
            }
            break;
        }
        case 5:
            mbc6_flash_state_ = (at_5555 && value == 0xAA) ? 7 : 0;
            break;
        case 7:
            mbc6_flash_state_ = (at_2aaa && value == 0x55) ? 8 : 0;
            break;
        case 8:
            mbc6_flash_state_ = 0;
            if (!at_5555) break;
            if (value == 0x04) {
                if (mbc6_flash_write_enable_) {
                    mbc6_flash_mode_ = kMbc6ModeStatus;
                    mbc6_start_busy(5, 0, kMbc6HiddenEraseBusyMCycles);
                } else {
                    mbc6_flash_mode_ = kMbc6ModeStatus;
                }
            } else if (value == 0x77) {
                mbc6_flash_mode_ = kMbc6ModeHiddenRead;
            } else if (value == 0xE0) {
                if (mbc6_flash_write_enable_) {
                    mbc6_flash_mode_ = kMbc6ModeHiddenProgram;
                    mbc6_prog_count_ = 0;
                    mbc6_prog_page_ = 0xFFFFFFFFu;
                    std::memset(mbc6_prog_mask_, 0, sizeof(mbc6_prog_mask_));
                } else {
                    mbc6_flash_mode_ = kMbc6ModeStatus;
                }
            } else if (value == 0x40) {
                if (mbc6_flash_write_enable_) mbc6_sector0_protected_ = false;
                mbc6_flash_mode_ = kMbc6ModeStatus;
            } else if (value == 0x20) {
                if (mbc6_flash_write_enable_) mbc6_sector0_protected_ = true;
                mbc6_flash_mode_ = kMbc6ModeStatus;
            }
            break;
        default:
            mbc6_flash_state_ = 0;
            break;
    }
}

// ---------------------------------------------------------------------------
// MBC7: accelerometer latch and 93C56 EEPROM
// ---------------------------------------------------------------------------

uint8_t Cartridge::eeprom_byte(size_t index) const {
    if (index >= kMbc7EepromSize) return 0xFF;
    const uint16_t word = mbc7_ee_words_[index / 2];
    return (index & 1) ? uint8_t(word >> 8) : uint8_t(word & 0xFF);
}

std::vector<uint8_t> Cartridge::eeprom_bytes() const {
    std::vector<uint8_t> out(kMbc7EepromSize, 0xFF);
    for (size_t i = 0; i < 128; ++i) {
        out[i * 2] = uint8_t(mbc7_ee_words_[i] & 0xFF);
        out[i * 2 + 1] = uint8_t(mbc7_ee_words_[i] >> 8);
    }
    return out;
}

void Cartridge::mbc7_ee_reset_interface() {
    mbc7_ee_state_ = 0;
    mbc7_ee_shift_ = 0;
    mbc7_ee_bits_ = 0;
    mbc7_ee_do_bit_ = false;
}

void Cartridge::mbc7_ee_reset() {
    for (uint16_t& w : mbc7_ee_words_) w = 0xFFFF;
    mbc7_ee_ewen_ = false;
    mbc7_ee_addr_ = 0;
    mbc7_ee_cs_ = false;
    mbc7_ee_clk_ = false;
    mbc7_ee_reset_interface();
}

void Cartridge::mbc7_ee_write_pins(uint8_t value) {
    const bool new_cs = (value & 0x80) != 0;
    const bool new_clk = (value & 0x40) != 0;
    const bool di = (value & 0x02) != 0;
    const bool clk_rise = !mbc7_ee_clk_ && new_clk;
    const bool cs_fall = mbc7_ee_cs_ && !new_cs;
    mbc7_eeprom_ = uint8_t(value & 0xC2);
    mbc7_ee_cs_ = new_cs;
    mbc7_ee_clk_ = new_clk;
    if (cs_fall) {
        mbc7_ee_reset_interface();
        return;
    }
    if (new_cs && clk_rise) mbc7_ee_clock(di);
}

void Cartridge::mbc7_ee_start_busy(uint8_t op, uint8_t addr, uint16_t word,
                                   uint32_t cycles) {
    mbc7_ee_pending_op_ = op;
    mbc7_ee_pending_addr_ = addr;
    mbc7_ee_pending_word_ = word;
    mbc7_ee_busy_ = cycles;
}

void Cartridge::mbc7_ee_apply_pending() {
    const uint8_t op = mbc7_ee_pending_op_;
    mbc7_ee_pending_op_ = 0;
    if (op == 1) {
        mbc7_ee_words_[mbc7_ee_pending_addr_ & 0x7F] = mbc7_ee_pending_word_;
    } else if (op == 2) {
        mbc7_ee_words_[mbc7_ee_pending_addr_ & 0x7F] = 0xFFFF;
    } else if (op == 3) {
        for (uint16_t& w : mbc7_ee_words_) w = 0xFFFF;
    } else if (op == 4) {
        for (uint16_t& w : mbc7_ee_words_) w = mbc7_ee_pending_word_;
    }
}

void Cartridge::mbc7_ee_clock(bool di) {
    if (mbc7_ee_busy_ != 0) return;  // interface ignores clocks while busy
    switch (mbc7_ee_state_) {
        case 0:  // idle: wait for a start bit (1); leading zeros are ignored
            if (di) {
                mbc7_ee_state_ = 1;
                mbc7_ee_shift_ = 1;
                mbc7_ee_bits_ = 1;
            }
            break;
        case 1:  // command: 1 start + 2 opcode + 1 dummy + 7 address = 11 bits
            mbc7_ee_shift_ = ((mbc7_ee_shift_ << 1) | (di ? 1u : 0u)) & 0x7FF;
            ++mbc7_ee_bits_;
            if (mbc7_ee_bits_ >= 11) {
                mbc7_ee_command(mbc7_ee_shift_);
            }
            break;
        case 2:  // write 16 data bits (MSB first)
        case 3:  // write all 16 data bits
            mbc7_ee_shift_ = ((mbc7_ee_shift_ << 1) | (di ? 1u : 0u)) & 0xFFFF;
            ++mbc7_ee_bits_;
            if (mbc7_ee_bits_ >= 16) {
                const uint16_t word = uint16_t(mbc7_ee_shift_);
                const bool write_all = mbc7_ee_state_ == 3;
                if (mbc7_ee_ewen_) {
                    if (!write_all) {
                        mbc7_ee_start_busy(1, mbc7_ee_addr_, word,
                                           kMbc7EeWriteBusyMCycles);
                    } else {
                        mbc7_ee_start_busy(4, 0, word, kMbc7EeWralBusyMCycles);
                    }
                }
                mbc7_ee_state_ = 0;
                mbc7_ee_bits_ = 0;
                mbc7_ee_shift_ = 0;
            }
            break;
        case 4: {  // READ: shift out D15..D0, then auto-increment address
            mbc7_ee_do_bit_ = (mbc7_ee_shift_ & 0x8000) != 0;
            mbc7_ee_shift_ = (mbc7_ee_shift_ << 1) & 0xFFFF;
            if (mbc7_ee_bits_ > 0) --mbc7_ee_bits_;
            if (mbc7_ee_bits_ == 0) {
                // Sequential read: prepare the next word for the next clocks.
                ++mbc7_ee_addr_;
                mbc7_ee_shift_ = mbc7_ee_words_[mbc7_ee_addr_ & 0x7F];
                mbc7_ee_bits_ = 16;
            }
            break;
        }
        default:
            break;
    }
}

void Cartridge::mbc7_ee_command(uint64_t bits) {
    // bits: [10] start, [9:8] opcode, [7] dummy / sub-opcode, [6:0] address
    const unsigned opcode = unsigned((bits >> 8) & 0x03);
    if (opcode == 2) {  // READ
        mbc7_ee_addr_ = uint8_t(bits & 0x7F);
        mbc7_ee_shift_ = mbc7_ee_words_[mbc7_ee_addr_ & 0x7F];
        mbc7_ee_bits_ = 16;
        mbc7_ee_do_bit_ = false;  // dummy zero after the command
        mbc7_ee_state_ = 4;
    } else if (opcode == 1) {  // WRITE
        mbc7_ee_addr_ = uint8_t(bits & 0x7F);
        mbc7_ee_shift_ = 0;
        mbc7_ee_bits_ = 0;
        mbc7_ee_state_ = 2;
    } else if (opcode == 3) {  // ERASE
        if (mbc7_ee_ewen_) {
            mbc7_ee_start_busy(2, uint8_t(bits & 0x7F), 0,
                               kMbc7EeEraseBusyMCycles);
        }
        mbc7_ee_state_ = 0;
        mbc7_ee_do_bit_ = false;
    } else {  // opcode 0: EWEN/EWDS/ERAL/WRAL
        const unsigned sub = unsigned((bits >> 6) & 0x03);
        if (sub == 3) {  // EWEN: 0011xxxxxx
            mbc7_ee_ewen_ = true;
            mbc7_ee_state_ = 0;
        } else if (sub == 0) {  // EWDS: 0000xxxxxx
            mbc7_ee_ewen_ = false;
            mbc7_ee_state_ = 0;
        } else if (sub == 2) {  // ERAL: 0010xxxxxx
            if (mbc7_ee_ewen_) {
                mbc7_ee_start_busy(3, 0, 0, kMbc7EeEralBusyMCycles);
            }
            mbc7_ee_state_ = 0;
        } else {  // WRAL: 0001xxxxxx + 16 data bits
            mbc7_ee_shift_ = 0;
            mbc7_ee_bits_ = 0;
            mbc7_ee_state_ = 3;
        }
    }
}

// ---------------------------------------------------------------------------
// HuC3 RTC/command engine
// ---------------------------------------------------------------------------

void Cartridge::sync_huc3_rtc() {
    const uint32_t now = host_now();
    if (now > huc3_rtc_base_host_) {
        const uint64_t total = uint64_t(huc3_rtc_seconds_) + (now - huc3_rtc_base_host_);
        huc3_rtc_seconds_ = uint32_t(total % (4096ull * 86400ull));
        huc3_rtc_base_host_ = now;
    }
}

uint32_t Cartridge::huc3_rtc_minutes() {
    sync_huc3_rtc();
    return (huc3_rtc_seconds_ / 60u) % 1440u;
}

uint32_t Cartridge::huc3_rtc_days() {
    sync_huc3_rtc();
    return (huc3_rtc_seconds_ / 86400u) % 4096u;
}

void Cartridge::execute_huc3_command() {
    const uint8_t cmd = huc3_cmd_ & 0x07;
    const uint8_t arg = huc3_arg_ & 0x0F;
    switch (cmd) {
        case 0:  // read register without increment (undocumented, inferred)
            huc3_result_ = uint8_t(huc3_regs_[huc3_index_] & 0x0F);
            break;
        case 1:  // read register, increment index
            huc3_result_ = uint8_t(huc3_regs_[huc3_index_] & 0x0F);
            huc3_index_ = uint8_t(huc3_index_ + 1);
            break;
        case 2:  // write register without increment (undocumented, inferred)
            huc3_regs_[huc3_index_] = uint8_t(arg & 0x0F);
            huc3_result_ = 0;
            break;
        case 3:  // write register, increment index
            huc3_regs_[huc3_index_] = uint8_t(arg & 0x0F);
            huc3_index_ = uint8_t(huc3_index_ + 1);
            huc3_result_ = 0;
            break;
        case 4:  // set index low nibble
            huc3_index_ = uint8_t((huc3_index_ & 0xF0) | arg);
            huc3_result_ = 0;
            break;
        case 5:  // set index high nibble
            huc3_index_ = uint8_t((huc3_index_ & 0x0F) | (arg << 4));
            huc3_result_ = 0;
            break;
        case 6:
            switch (arg) {
                case 0: {  // latch current time into registers 0x00-0x05
                    sync_huc3_rtc();
                    const uint32_t minutes = (huc3_rtc_seconds_ / 60u) % 1440u;
                    const uint32_t days = (huc3_rtc_seconds_ / 86400u) % 4096u;
                    huc3_regs_[0] = uint8_t(minutes & 0x0F);
                    huc3_regs_[1] = uint8_t((minutes >> 4) & 0x0F);
                    huc3_regs_[2] = uint8_t((minutes >> 8) & 0x0F);
                    huc3_regs_[3] = uint8_t(days & 0x0F);
                    huc3_regs_[4] = uint8_t((days >> 4) & 0x0F);
                    huc3_regs_[5] = uint8_t((days >> 8) & 0x0F);
                    huc3_result_ = 0;
                    break;
                }
                case 1: {  // set time from registers 0x00-0x05
                    uint32_t minutes = uint32_t(huc3_regs_[0] & 0x0F) |
                                       (uint32_t(huc3_regs_[1] & 0x0F) << 4) |
                                       (uint32_t(huc3_regs_[2] & 0x0F) << 8);
                    uint32_t days = uint32_t(huc3_regs_[3] & 0x0F) |
                                    (uint32_t(huc3_regs_[4] & 0x0F) << 4) |
                                    (uint32_t(huc3_regs_[5] & 0x0F) << 8);
                    minutes %= 1440u;
                    days &= 0x0FFFu;
                    huc3_rtc_seconds_ = days * 86400u + minutes * 60u;
                    huc3_rtc_base_host_ = host_now();
                    huc3_result_ = 0;
                    break;
                }
                case 2:  // status/handshake
                    huc3_result_ = 1;
                    break;
                default:
                    huc3_result_ = 0;
                    break;
            }
            break;
        default:  // command 7 is unobserved
            huc3_result_ = 0;
            break;
    }
}

// ---------------------------------------------------------------------------
// TAMA5 RTC / port engine
// ---------------------------------------------------------------------------

namespace {

void timer_nibbles_from_seconds(int64_t secs, uint8_t out[13]) {
    const Calendar c = calendar_from_seconds(secs);
    out[0] = uint8_t(c.second % 10);
    out[1] = uint8_t((c.second / 10) & 0x07);
    out[2] = uint8_t(c.minute % 10);
    out[3] = uint8_t((c.minute / 10) & 0x07);
    out[4] = uint8_t(c.hour % 10);
    out[5] = uint8_t((c.hour / 10) & 0x03);
    out[6] = uint8_t(c.weekday & 0x07);
    out[7] = uint8_t(c.day % 10);
    out[8] = uint8_t((c.day / 10) & 0x03);
    out[9] = uint8_t(c.month % 10);
    out[10] = uint8_t((c.month / 10) & 0x01);
    const int year = ((c.year % 100) + 100) % 100;
    out[11] = uint8_t(year % 10);
    out[12] = uint8_t((year / 10) & 0x0F);
}

}  // namespace

void Cartridge::sync_tama5_rtc() {
    const uint32_t now = host_now();
    if (!tama5_timer_enabled_) {
        // Timer stopped (MCU command 0x40): host time does not advance the RTC.
        tama5_rtc_base_host_ = now;
        return;
    }
    if (now > tama5_rtc_base_host_) {
        tama5_rtc_seconds_ += now - tama5_rtc_base_host_;
        tama5_rtc_base_host_ = now;
    }
}

uint8_t Cartridge::tama5_rtc_nibble(int page, int reg) const {
    if (reg < 0 || reg > 12) return 0;
    if (page == 0) {
        const uint32_t now = host_now();
        const int64_t secs = int64_t(tama5_rtc_seconds_) +
                             ((tama5_timer_enabled_ && now > tama5_rtc_base_host_)
                                  ? int64_t(now - tama5_rtc_base_host_)
                                  : 0);
        uint8_t nibbles[13];
        timer_nibbles_from_seconds(secs, nibbles);
        return nibbles[reg];
    }
    if (page >= 1 && page <= 3) return uint8_t(tama5_rtc_pages_[page - 1][reg] & 0x0F);
    return 0;
}

uint8_t Cartridge::tama5_read_timer_nibble(int index) {
    return tama5_rtc_nibble(0, index);
}

void Cartridge::tama5_write_timer_nibble(int index, uint8_t value) {
    if (index < 0 || index > 12) return;
    sync_tama5_rtc();
    uint8_t nibbles[13];
    timer_nibbles_from_seconds(int64_t(tama5_rtc_seconds_), nibbles);
    nibbles[index] = uint8_t(value & 0x0F);
    unsigned sec = unsigned(nibbles[0]) + unsigned(nibbles[1] & 7) * 10;
    unsigned min = unsigned(nibbles[2]) + unsigned(nibbles[3] & 7) * 10;
    unsigned hour = unsigned(nibbles[4]) + unsigned(nibbles[5] & 3) * 10;
    unsigned day = unsigned(nibbles[7]) + unsigned(nibbles[8] & 3) * 10;
    unsigned month = unsigned(nibbles[9]) + unsigned(nibbles[10] & 1) * 10;
    int year = 2000 + int(nibbles[11]) + int(nibbles[12]) * 10;
    if (sec > 59) sec = 59;
    if (min > 59) min = 59;
    if (hour > 23) hour = 23;
    if (day < 1) day = 1;
    if (day > 31) day = 31;
    if (month < 1) month = 1;
    if (month > 12) month = 12;
    const int64_t secs = days_from_civil(year, month, day) * 86400 +
                         int64_t(hour * 3600 + min * 60 + sec);
    tama5_rtc_seconds_ = uint32_t(secs);
    tama5_rtc_base_host_ = host_now();
}

void Cartridge::tama5_mcu_command(uint8_t command) {
    switch (command) {
        case 0x40:  // stop timer: freeze the calendar at the current host time
            sync_tama5_rtc();
            tama5_timer_enabled_ = false;
            tama5_rtc_base_host_ = host_now();
            break;
        case 0x41:  // start timer: resume counting from now (stopped time not added)
            tama5_timer_enabled_ = true;
            tama5_rtc_base_host_ = host_now();
            break;
        case 0x44: {  // atomically set minutes (tens in data high, ones in low)
            const unsigned bcd = unsigned(tama5_data_in_high_ & 0x0F) * 10u +
                                 unsigned(tama5_data_in_low_ & 0x0F);
            sync_tama5_rtc();
            const Calendar c = calendar_from_seconds(int64_t(tama5_rtc_seconds_));
            const unsigned hour = c.hour, min = bcd > 59 ? 59 : bcd;
            const int64_t doy = days_from_civil(c.year, c.month, c.day);
            tama5_rtc_seconds_ = uint32_t(doy * 86400 + int64_t(hour * 3600 + min * 60 + c.second));
            tama5_rtc_base_host_ = host_now();
            break;
        }
        case 0x45: {  // atomically set hours
            const unsigned bcd = unsigned(tama5_data_in_high_ & 0x0F) * 10u +
                                 unsigned(tama5_data_in_low_ & 0x0F);
            sync_tama5_rtc();
            const Calendar c = calendar_from_seconds(int64_t(tama5_rtc_seconds_));
            const unsigned hour = bcd > 23 ? 23 : bcd;
            const int64_t doy = days_from_civil(c.year, c.month, c.day);
            tama5_rtc_seconds_ = uint32_t(doy * 86400 + int64_t(hour * 3600 + c.minute * 60 + c.second));
            tama5_rtc_base_host_ = host_now();
            break;
        }
        case 0x46: {  // get minutes as BCD
            sync_tama5_rtc();
            const Calendar c = calendar_from_seconds(int64_t(tama5_rtc_seconds_));
            tama5_out_low_ = uint8_t(c.minute % 10);
            tama5_out_high_ = uint8_t((c.minute / 10) & 0x0F);
            break;
        }
        case 0x47: {  // get hours as BCD
            sync_tama5_rtc();
            const Calendar c = calendar_from_seconds(int64_t(tama5_rtc_seconds_));
            tama5_out_low_ = uint8_t(c.hour % 10);
            tama5_out_high_ = uint8_t((c.hour / 10) & 0x0F);
            break;
        }
        case 0x50:
            tama5_alarm_enabled_ = false;
            break;
        case 0x51:
            tama5_alarm_enabled_ = true;
            break;
        default:
            tama5_rejections_++;
            tama5_last_rejected_ = command;
            break;
    }
}

// ---------------------------------------------------------------------------
// Game Boy Camera
// ---------------------------------------------------------------------------

void Cartridge::set_accelerometer_values(uint16_t x, uint16_t y) {
    // Legacy direct-value path: bypasses the tilt model.
    tilt_model_active_ = false;
    accel_x_ = x;
    accel_y_ = y;
}

void Cartridge::set_tilt_target(int x_delta, int y_delta) {
    auto clamp = [](int v) {
        if (v < -0x7FFF) return -0x7FFF;
        if (v > 0x7FFF) return 0x7FFF;
        return v;
    };
    tilt_target_x_ = clamp(x_delta);
    tilt_target_y_ = clamp(y_delta);
    tilt_model_active_ = true;
}

void Cartridge::set_tilt_acceleration_mg(int32_t x_mg, int32_t y_mg) {
    // Pan Docs MBC7: neutral 0x81D0, roughly 0x70 counts per 1 g. Convert
    // milli-g with symmetric rounding and keep the saturation in set_tilt_target.
    auto to_counts = [](int32_t mg) {
        const int64_t scaled = int64_t(mg) * kTiltCountsPerG;
        const int64_t rounded = scaled >= 0 ? (scaled + 500) / 1000
                                            : -((-scaled + 500) / 1000);
        return int(rounded);
    };
    set_tilt_target(to_counts(x_mg), to_counts(y_mg));
}

void Cartridge::set_tilt_neutral(uint16_t x, uint16_t y) {
    tilt_neutral_x_ = x;
    tilt_neutral_y_ = y;
    tilt_target_x_ = 0;
    tilt_target_y_ = 0;
    tilt_pos_q_x_ = 0;
    tilt_pos_q_y_ = 0;
    accel_x_ = x;
    accel_y_ = y;
    tilt_model_active_ = true;
}

void Cartridge::calibrate_tilt() {
    tilt_neutral_x_ = accel_x_;
    tilt_neutral_y_ = accel_y_;
    tilt_target_x_ = 0;
    tilt_target_y_ = 0;
    tilt_pos_q_x_ = 0;
    tilt_pos_q_y_ = 0;
    tilt_model_active_ = true;
}

void Cartridge::tick_tilt() {
    if (!tilt_model_active_) return;
    auto step = [this](int32_t& pos, int32_t target_raw) {
        const int64_t target = int64_t(target_raw) * 65536;
        if (pos == target) return false;
        const int64_t delta = target - pos;
        const int64_t rate = int64_t(tilt_rate_q_ > 0 ? tilt_rate_q_ : 1);
        if (delta > 0) pos = int32_t(pos + (delta < rate ? delta : rate));
        else pos = int32_t(pos - ((-delta < rate) ? -delta : rate));
        return true;
    };
    const bool mx = step(tilt_pos_q_x_, tilt_target_x_);
    const bool my = step(tilt_pos_q_y_, tilt_target_y_);
    if (!mx && !my) return;
    auto axis = [](uint16_t neutral, int32_t offset_q) {
        const int64_t v = int64_t(neutral) + offset_q / 65536;
        if (v < 0) return uint16_t(0);
        if (v > 0xFFFF) return uint16_t(0xFFFF);
        return uint16_t(v);
    };
    accel_x_ = axis(tilt_neutral_x_, tilt_pos_q_x_);
    accel_y_ = axis(tilt_neutral_y_, tilt_pos_q_y_);
}

void Cartridge::camera_latch_sensor() {
    // M64282FP register order on the serial link:
    //   0=A005 (zero point), 1=A001 (N/VH/G), 2=A002, 3=A003 (exposure),
    //   4=P, 5=M (from A000 bits 2-1), 6=X (always 0x01), 7=A004 (E/I/V).
    const uint8_t pm = uint8_t((cam_regs_[0] >> 1) & 0x03);
    uint8_t p = 0x01;
    uint8_t m = 0x00;
    if (pm == 0) {
        p = 0x00;
        m = 0x01;
    } else if (pm == 1) {
        p = 0x01;
        m = 0x00;
    } else {
        p = 0x01;
        m = 0x02;
    }
    cam_sensor_[0] = cam_regs_[5];
    cam_sensor_[1] = cam_regs_[1];
    cam_sensor_[2] = cam_regs_[2];
    cam_sensor_[3] = cam_regs_[3];
    cam_sensor_[4] = p;
    cam_sensor_[5] = m;
    cam_sensor_[6] = 0x01;
    cam_sensor_[7] = cam_regs_[4];
}

int Cartridge::camera_sensor_serial_bit(int bit_index) const {
    if (bit_index < 0 || bit_index >= kCameraSensorShiftBits) return 0;
    const int reg = bit_index / kCameraSensorBitsPerReg;
    const int bit = bit_index % kCameraSensorBitsPerReg;
    return (cam_sensor_[reg] >> bit) & 1;
}

bool Cartridge::camera_matrix_configured() const {
    for (size_t i = 6; i < sizeof(cam_latched_); ++i) {
        if (cam_latched_[i] != 0) return true;
    }
    return false;
}

void Cartridge::camera_start_or_pause(uint8_t value) {
    const uint8_t v = uint8_t(value & 0x07);
    cam_regs_[0] = v;
    if (v & 0x01) {
        if (!cam_busy_) {
            if (!cam_paused_) {
                std::memcpy(cam_latched_, cam_regs_, sizeof(cam_latched_));
                const uint32_t n_bit = (cam_regs_[1] & 0x80) ? 0u : 512u;
                const uint32_t exposure =
                    (uint32_t(cam_regs_[2]) << 8) | uint32_t(cam_regs_[3]);
                cam_total_ = 32446u + n_bit + 16u * exposure;
                cam_remaining_ = cam_total_;
                camera_latch_sensor();
                cam_shift_bits_ = 0;
                cam_shift_clock_ = 0;
            }
            cam_busy_ = true;
        }
    } else if (cam_busy_) {
        // Pause: SRAM is readable again; parameters stay latched for resume.
        cam_busy_ = false;
        cam_paused_ = true;
    }
}

void Cartridge::camera_render_pixel(const uint8_t* samples, size_t x, size_t y,
                                    bool raw_mode, uint8_t& out_color) const {
    uint8_t sample = samples[y * kCameraWidth + x];
    if (!raw_mode && !camera_matrix_configured()) {
        // Legacy mock contract: pixel levels 0..3 map straight to 2bpp.
        out_color = uint8_t(sample / 85u);
        return;
    }
    if (cam_latched_[4] & 0x08) sample = uint8_t(255 - sample);  // invert bit
    // Pan Docs M64282FP grid: cell 4*(y%4)+(x%4), three thresholds low/high/inter.
    const size_t base = 6 + size_t(camera_matrix_cell(int(x), int(y))) * 3;
    const uint8_t r0 = cam_latched_[base];
    const uint8_t r1 = cam_latched_[base + 1];
    const uint8_t r2 = cam_latched_[base + 2];
    uint8_t color = 3;
    if (sample < r0) color = 0;
    else if (sample < r1) color = 1;
    else if (sample < r2) color = 2;
    out_color = uint8_t(3 - color);
}

namespace {

// M64282FP datasheet sensitivity curves (page 20, gain 20 dB, Vref 1.5 V):
// 16 us, 128 us, 1 ms, 10 ms and 100 ms series, log-log interpolated, with
// the plateaus of the datasheet graph (16/128 us inferred: 2200 mV).
constexpr double kCamCurveT[5] = {16e-6, 128e-6, 1e-3, 10e-3, 100e-3};
constexpr double kCamCurveSat[5] = {2200.0, 2200.0, 2273.0, 2096.0, 2119.0};
constexpr int kCamCurveN[5] = {5, 9, 7, 6, 3};
constexpr double kCamCurveL[5][9] = {
    {150.1, 301.9, 745.4, 4313.0, 5465.0, 0, 0, 0, 0},
    {36.39, 77.63, 143.6, 296.4, 738.0, 1437.0, 2919.0, 4303.0, 5518.0},
    {8.303, 16.54, 36.19, 77.19, 142.9, 294.8, 740.2, 0, 0},
    {1.368, 2.454, 4.423, 8.373, 16.5, 36.54, 0, 0, 0},
    {1.371, 2.433, 4.365, 0, 0, 0, 0, 0, 0},
};
constexpr double kCamCurveV[5][9] = {
    {1.887, 4.014, 11.23, 81.72, 122.6, 0, 0, 0, 0},
    {4.486, 11.63, 20.94, 46.41, 130.2, 264.8, 708.5, 1254.0, 1664.0},
    {2.806, 5.359, 15.86, 51.12, 135.8, 412.7, 1707.0, 0, 0},
    {7.546, 15.14, 32.44, 81.53, 209.4, 617.3, 0, 0, 0},
    {138.1, 324.4, 774.9, 0, 0, 0, 0, 0, 0},
};

// Light response in mV at 20 dB for illuminance L (lux) and exposure t (s).
double cam_series_mv(int series, double lux) {
    const double* xs = kCamCurveL[series];
    const double* ys = kCamCurveV[series];
    const int n = kCamCurveN[series];
    if (lux <= 0.0) return 0.0;
    double v = 0.0;
    if (lux <= xs[0]) {
        v = ys[0] * (lux / xs[0]);
    } else {
        int i = 0;
        while (i < n - 2 && lux > xs[i + 1]) ++i;
        const double slope = std::log(ys[i + 1] / ys[i]) / std::log(xs[i + 1] / xs[i]);
        v = ys[i] * std::pow(lux / xs[i], slope);
    }
    return v > kCamCurveSat[series] ? kCamCurveSat[series] : v;
}

double cam_signal_mv(double lux, double seconds) {
    if (lux <= 0.0 || seconds <= 0.0) return 0.0;
    const double e = lux * seconds;
    if (seconds <= kCamCurveT[0]) return cam_series_mv(0, e / kCamCurveT[0]);
    if (seconds >= kCamCurveT[4]) return cam_series_mv(4, e / kCamCurveT[4]);
    int j = 0;
    while (j < 3 && seconds > kCamCurveT[j + 1]) ++j;
    const double f = std::log(seconds / kCamCurveT[j]) /
                     std::log(kCamCurveT[j + 1] / kCamCurveT[j]);
    const double a = cam_series_mv(j, e / kCamCurveT[j]);
    const double b = cam_series_mv(j + 1, e / kCamCurveT[j + 1]);
    if (a <= 0.0 || b <= 0.0) return (1.0 - f) * a + f * b;
    return std::exp((1.0 - f) * std::log(a) + f * std::log(b));
}

// Deterministic xorshift32 uniform stream (noise is inferred, see README).
double cam_gauss(uint32_t& rng) {
    double sum = 0.0;
    for (int i = 0; i < 4; ++i) {
        rng ^= rng << 13;
        rng ^= rng >> 17;
        rng ^= rng << 5;
        sum += double(rng & 0xFFFFu) / 65536.0;
    }
    return (sum - 2.0) * 1.7320508;  // approx. unit variance (sum of 4 uniforms)
}

}  // namespace

double Cartridge::camera_light_signal_mv(double lux, double exposure_seconds) {
    return cam_signal_mv(lux, exposure_seconds);
}

bool Cartridge::camera_build_dither_matrix(const uint8_t anchors[4], int mode,
                                           uint8_t out[48]) {
    if (!anchors || !out || mode < 0 || mode > 2) return false;
    // MAC-GBD dither matrix: threshold k of a cell at level r is
    // anchor[k] + floor(r * (anchor[k+1] - anchor[k]) / 16).
    // mode 1 = 4x4 Bayer ramp, mode 2 = 2x2 level blocks, mode 0 = flat.
    static const uint8_t kBayer[16] = {0, 12, 3, 15, 8, 4, 11, 7, 2, 14, 1, 13, 10, 6, 9, 5};
    static const uint8_t kBlocks[16] = {0, 0, 12, 12, 0, 0, 12, 12, 8, 8, 4, 4, 8, 8, 4, 4};
    for (int cell = 0; cell < 16; ++cell) {
        const int r = mode == 1 ? kBayer[cell] : (mode == 2 ? kBlocks[cell] : 0);
        for (int k = 0; k < 3; ++k) {
            const int diff = int(anchors[k + 1]) - int(anchors[k]);
            int v = int(anchors[k]) + ((r * diff) >> 4);
            if (v < 0) v = 0;
            if (v > 255) v = 255;
            out[cell * 3 + k] = uint8_t(v);
        }
    }
    return true;
}

float Cartridge::camera_last_voltage(int x, int y) const {
    if (x < 0 || x >= int(kCameraWidth) || y < 0 || y >= int(kCameraHeight)) return 0.0f;
    const size_t i = size_t(y) * kCameraWidth + size_t(x);
    return i < cam_last_volts_.size() ? cam_last_volts_[i] : 0.0f;
}

void Cartridge::render_camera_scene(const float* scene) {
    const uint8_t ctrl = cam_latched_[0];
    const uint8_t r1 = cam_latched_[1];
    const uint8_t r7 = cam_latched_[4];
    const uint8_t r0 = cam_latched_[5];
    const int vh = (r1 >> 5) & 3;
    const int gi = r1 & 0x1F;
    const int er = r7 >> 4;
    int inv = (r7 >> 3) & 1;
    const int z = r0 >> 6;
    const int o = r0 & 0x3F;
    // Inferred (AntonioND): P/M = 00/01 with N = 0 produces the negative image.
    if (!(r1 & 0x80) && ((ctrl >> 1) & 3) == 0) inv ^= 1;
    const uint32_t c = (uint32_t(cam_latched_[2]) << 8) | uint32_t(cam_latched_[3]);
    // 16 PHI clocks per step at 1,048,576 Hz (measured 15.26 us, datasheet
    // 16 us; the model uses the nominal 16 us).
    const double t = double(c) * 16.0 / 1048576.0;
    static const double kGainDb[16] = {14.0, 15.5, 17.0, 18.5, 20.0, 21.5, 23.0, 24.5,
                                       26.0, 29.0, 32.0, 35.0, 38.0, 41.0, 45.5, 51.5};
    static const double kAlpha[8] = {0.5, 0.75, 1.0, 1.25, 2.0, 3.0, 4.0, 5.0};
    const double gain = std::pow(10.0, (kGainDb[gi & 15] + ((gi & 16) ? 6.0 : 0.0)) / 20.0);
    const double alpha = kAlpha[er & 7];
    const double vref = 0.5 * double(r7 & 7);
    const double offset = ((o & 0x20) ? 1.0 : -1.0) * 0.032 * double(o & 0x1F);
    // Dark level below Vref per gain (fit on camera 1, assumption for others).
    const double w = vh == 0 ? 0.0093 : (vh == 3 ? 0.015 + 0.004 * alpha
                                                 : 0.012 + 0.004 * alpha);
    const size_t count = kCameraWidth * kCameraHeight;
    std::vector<double> s(count, 0.0);
    for (int y = 0; y < int(kCameraHeight); ++y) {
        for (int x = 0; x < int(kCameraWidth); ++x) {
        const size_t i = size_t(y) * kCameraWidth + size_t(x);
        const double lux = scene ? double(scene[i]) : 0.0;
        // Curve is at 20 dB: /10 input-referred; kd = 0.011 V/s (fit).
        const double dx = (double(x) - (double(kCameraWidth) - 1.0) * 0.5) /
                          ((double(kCameraWidth) - 1.0) * 0.5);
        const double dy = (double(y) - (double(kCameraHeight) - 1.0) * 0.5) /
                          ((double(kCameraHeight) - 1.0) * 0.5);
        const double r2 = (dx * dx + dy * dy) * 0.5;
        const double vignette = 1.0 - kCameraVignetteStrength * r2;
        s[i] = (t > 0.0 ? cam_signal_mv(lux, t) * 0.0001 * vignette : 0.0) +
               kCameraDarkCurrentVoltsPerSec * t;
        }
    }
    cam_last_volts_.assign(count, 0.0f);
    const bool matrix = camera_matrix_configured();
    // Deterministic per-frame noise seed from the latched register set,
    // exposure total and camera frame index. Two runs with the same frame
    // index produce identical noise; successive captures differ.
    uint32_t seed = 2166136261u;
    for (size_t i = 0; i < sizeof(cam_latched_); ++i) {
        seed = (seed ^ cam_latched_[i]) * 16777619u;
    }
    seed ^= cam_total_ * 2654435761u;
    seed ^= cam_frame_ * 2246822519u;
    if (seed == 0) seed = 0xA5A5A5A5u;
    uint32_t rng = seed;
    const double noise_sigma = std::sqrt(
        kCameraNoiseRmsVolts * kCameraNoiseRmsVolts +
        kCameraDarkNoiseRmsVoltsPerRootSec * kCameraDarkNoiseRmsVoltsPerRootSec *
            std::max(t, 0.0));
    if (kCameraOffset + kCameraBytes <= ram_.size()) {
        std::fill_n(ram_.begin() + kCameraOffset, kCameraBytes, uint8_t(0));
    }
    for (int y = 0; y < int(kCameraHeight); ++y) {
        for (int x = 0; x < int(kCameraWidth); ++x) {
            const size_t i = size_t(y) * kCameraWidth + size_t(x);
            const double p = s[i];
            double q = p;
            if (vh) {
                const double west = s[size_t(y) * kCameraWidth + size_t(x > 0 ? x - 1 : x)];
                const double east = s[size_t(y) * kCameraWidth + size_t(x < int(kCameraWidth) - 1 ? x + 1 : x)];
                const double north = s[size_t(y > 0 ? y - 1 : y) * kCameraWidth + size_t(x)];
                const double south = s[size_t(y < int(kCameraHeight) - 1 ? y + 1 : y) * kCameraWidth + size_t(x)];
                const double k = vh == 1 ? 2.0 * p - west - east
                               : vh == 2 ? 2.0 * p - north - south
                                         : 4.0 * p - north - south - east - west;
                q = (er & 8) ? alpha * k : p + alpha * k;
            }
            double v = vref + offset + (inv ? -gain * q : gain * q) - 0.028 - gain * w +
                       (z == 0 ? -0.25 * gain : 0.0) + noise_sigma * cam_gauss(rng);
            if (v < 0.0) v = 0.0;
            if (v > 4.0) v = 4.0;
            cam_last_volts_[i] = float(v);
            const size_t base = 6 + size_t(camera_matrix_cell(x, y)) * 3;
            const double th0 = (matrix ? cam_latched_[base] : 0x80) * (kCameraThresholdScaleVolts / 255.0);
            const double th1 = (matrix ? cam_latched_[base + 1] : 0x80) * (kCameraThresholdScaleVolts / 255.0);
            const double th2 = (matrix ? cam_latched_[base + 2] : 0x80) * (kCameraThresholdScaleVolts / 255.0);
            const uint8_t val = uint8_t(v < th0 ? 3 : (v < th1 ? 2 : (v < th2 ? 1 : 0)));
            const size_t ty = size_t(y / 8), tx = size_t(x / 8);
            const size_t tile = kCameraOffset + (ty * 16 + tx) * 16 + size_t(y % 8) * 2;
            if (tile + 1 >= ram_.size()) continue;
            const uint8_t bit = uint8_t(0x80u >> (x % 8));
            if (val & 1) ram_[tile] = uint8_t(ram_[tile] | bit);
            if (val & 2) ram_[tile + 1] = uint8_t(ram_[tile + 1] | bit);
        }
    }
    ++cam_frame_;
}

void Cartridge::render_camera_image() {
    if (camera_scene_callback_) {
        std::vector<float> scene(kCameraWidth * kCameraHeight, 0.0f);
        camera_scene_callback_(scene.data());
        render_camera_scene(scene.data());
        return;
    }
    std::vector<uint8_t> samples(kCameraWidth * kCameraHeight, 0);
    bool raw_mode = false;
    if (camera_raw_callback_) {
        camera_raw_callback_(samples.data());
        raw_mode = true;
    } else {
        std::vector<uint8_t> levels(kCameraWidth * kCameraHeight, 0);
        if (camera_image_callback_) {
            camera_image_callback_(levels.data());
        } else {
            // Deterministic default mock image (no real sensor).
            for (size_t y = 0; y < kCameraHeight; ++y) {
                for (size_t x = 0; x < kCameraWidth; ++x) {
                    levels[y * kCameraWidth + x] = uint8_t(((x / 16) + (y / 16)) & 3);
                }
            }
        }
        // Spread the four mock levels over the 8-bit sensor range.
        for (size_t i = 0; i < samples.size(); ++i) {
            samples[i] = uint8_t((levels[i] & 0x03) * 85u);
        }
    }
    for (size_t ty = 0; ty < 14; ++ty) {
        for (size_t tx = 0; tx < 16; ++tx) {
            const size_t base = kCameraOffset + (ty * 16 + tx) * 16;
            if (base + 16 > ram_.size()) continue;
            for (size_t row = 0; row < 8; ++row) {
                uint8_t low = 0;
                uint8_t high = 0;
                for (size_t col = 0; col < 8; ++col) {
                    const size_t sx = tx * 8 + col;
                    const size_t sy = ty * 8 + row;
                    uint8_t px = 0;
                    camera_render_pixel(samples.data(), sx, sy, raw_mode, px);
                    const uint8_t bit = uint8_t(0x80u >> col);
                    if (px & 0x01) low = uint8_t(low | bit);
                    if (px & 0x02) high = uint8_t(high | bit);
                }
                ram_[base + row * 2] = low;
                ram_[base + row * 2 + 1] = high;
            }
        }
    }
}

void Cartridge::tick() {
    if (!loaded_) return;
    if (mbc6_busy_ != 0) {
        --mbc6_busy_;
        if (mbc6_busy_ == 0) mbc6_apply_pending();
    }
    if (mbc7_ee_busy_ != 0) {
        --mbc7_ee_busy_;
        if (mbc7_ee_busy_ == 0) mbc7_ee_apply_pending();
    }
    if (mapper_ == Mapper::Camera) {
        if (!cam_busy_) return;
        // Parameter shift-out to the sensor: 8 registers x 11 bits, two
        // M-cycles per sensor clock (176 M-cycles total).
        if (cam_shift_bits_ < kCameraSensorShiftBits) {
            if (++cam_shift_clock_ >= 2) {
                cam_shift_clock_ = 0;
                ++cam_shift_bits_;
            }
        }
        if (cam_remaining_ > 0) --cam_remaining_;
        if (cam_remaining_ == 0) {
            render_camera_image();
            cam_busy_ = false;
            cam_paused_ = false;
        }
        return;
    }
    if (mapper_ == Mapper::MBC7) {
        tick_tilt();
        return;
    }
    if (mapper_ == Mapper::HuC3) {
        // HuC3 IR link: the coupled peer's LED drives the receiver input.
        if (huc3_ir_peer_) {
            const bool light = huc3_ir_peer_->huc3_ir_led_;
            if (light != huc3_ir_light_) {
                huc3_ir_light_ = light;
                ++huc3_ir_events_;
            }
        }
        // Receiver timing in the same per-M-cycle core tick as the RTC
        // command engine: warm-up after mode E entry, then fade under
        // continuous light (SameBoy-derived conventions).
        if (huc3_mode_ == 0x0E) {
            if (huc3_ir_warmup_ > 0) {
                --huc3_ir_warmup_;
            } else if (huc3_ir_light_) {
                if (!huc3_ir_faded_ && ++huc3_ir_run_ >= kHuc3IrDecayMCycles) {
                    huc3_ir_faded_ = true;
                }
            } else {
                huc3_ir_run_ = 0;
                huc3_ir_faded_ = false;
            }
        } else {
            huc3_ir_run_ = 0;
            huc3_ir_faded_ = false;
        }
        return;
    }
}

// ---------------------------------------------------------------------------
// Battery save files
// ---------------------------------------------------------------------------

size_t Cartridge::save_ram_size() const {
    if (!loaded_) return 0;
    if (mapper_ == Mapper::MBC7) return kMbc7EepromSize;
    if (mapper_ == Mapper::TAMA5) return kTama5MemorySize;
    if (mapper_ == Mapper::MBC6) {
        return ram_.size() + kMbc6FlashSize + kMbc6HiddenSize + 1;
    }
    const bool trailer = header_.has_rtc && mapper_ != Mapper::TAMA5;
    return ram_.size() + (trailer ? kRtcTrailerSize : 0);
}

std::vector<uint8_t> Cartridge::export_save_ram() {
    if (mapper_ == Mapper::MBC7) return eeprom_bytes();
    if (mapper_ == Mapper::TAMA5) {
        return std::vector<uint8_t>(tama5_mem_, tama5_mem_ + kTama5MemorySize);
    }
    if (mapper_ == Mapper::MBC6) {
        std::vector<uint8_t> out;
        out.reserve(ram_.size() + kMbc6FlashSize + kMbc6HiddenSize + 1);
        out.insert(out.end(), ram_.begin(), ram_.end());
        out.insert(out.end(), mbc6_flash_.begin(), mbc6_flash_.end());
        out.insert(out.end(), mbc6_hidden_, mbc6_hidden_ + kMbc6HiddenSize);
        out.push_back(mbc6_sector0_protected_ ? 1 : 0);
        return out;
    }
    std::vector<uint8_t> out = ram_;
    if (!header_.has_rtc) return out;
    uint32_t seconds = 0;
    uint32_t saved_host = 0;
    uint8_t flags = 0;
    if (mapper_ == Mapper::HuC3) {
        sync_huc3_rtc();
        seconds = huc3_rtc_seconds_;
        saved_host = huc3_rtc_base_host_;
    } else {
        rtc_.persist_export(seconds, flags, saved_host);
    }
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
    if (mapper_ == Mapper::MBC7) {
        for (size_t i = 0; i < 128; ++i) {
            mbc7_ee_words_[i] = uint16_t(uint16_t(data[i * 2]) |
                                         (uint16_t(data[i * 2 + 1]) << 8));
        }
        mbc7_ee_reset_interface();
        return true;
    }
    if (mapper_ == Mapper::TAMA5) {
        std::memcpy(tama5_mem_, data.data(), kTama5MemorySize);
        return true;
    }
    if (mapper_ == Mapper::MBC6) {
        const size_t need = ram_.size() + kMbc6FlashSize + kMbc6HiddenSize + 1;
        if (data.size() != need) return false;
        size_t pos = 0;
        std::memcpy(ram_.data(), data.data() + pos, ram_.size());
        pos += ram_.size();
        mbc6_flash_.assign(data.begin() + long(pos), data.begin() + long(pos + kMbc6FlashSize));
        pos += kMbc6FlashSize;
        std::memcpy(mbc6_hidden_, data.data() + pos, kMbc6HiddenSize);
        pos += kMbc6HiddenSize;
        mbc6_sector0_protected_ = (data[pos] & 1) != 0;
        mbc6_flash_mode_ = kMbc6ModeArray;
        mbc6_flash_state_ = 0;
        mbc6_prog_count_ = 0;
        std::memset(mbc6_prog_mask_, 0, sizeof(mbc6_prog_mask_));
        return true;
    }
    uint32_t seconds = 0;
    uint32_t saved_host = 0;
    uint8_t flags = 0;
    const bool trailer = header_.has_rtc && mapper_ != Mapper::TAMA5;
    if (trailer) {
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
    if (trailer) {
        if (mapper_ == Mapper::HuC3) {
            const uint32_t now = host_now();
            uint64_t total = uint64_t(seconds) % (4096ull * 86400ull);
            if (now > saved_host) total += uint64_t(now - saved_host);
            huc3_rtc_seconds_ = uint32_t(total % (4096ull * 86400ull));
            huc3_rtc_base_host_ = now;
        } else {
            rtc_.persist_import(seconds, flags, saved_host);
        }
    }
    return true;
}

// ---------------------------------------------------------------------------
// Save-state serialization
// ---------------------------------------------------------------------------

void Cartridge::serialize(StateIO& s, bool legacy_mbc5_rumble) {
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

    rtc_.serialize(s, mapper_ == Mapper::MBC3 || mapper_ == Mapper::MBC30);

    // Round 9: MBC7 accelerometer, rumble and 93C56 EEPROM.
    s.boolean(mbc7_latched_);
    s.boolean(mbc7_rumble_);
    s.value(accel_x_);
    s.value(accel_y_);
    s.boolean(mbc7_ee_ewen_);
    s.value(mbc7_ee_state_);
    s.value(mbc7_ee_shift_);
    s.value(mbc7_ee_bits_);
    s.value(mbc7_ee_addr_);
    s.array(mbc7_ee_words_);
    s.boolean(mbc7_ee_do_bit_);
    s.boolean(mbc7_ee_cs_);
    s.boolean(mbc7_ee_clk_);

    // HuC1 IR stub.
    s.boolean(huc1_ir_mode_);
    s.boolean(huc1_ir_led_);
    s.boolean(huc1_ir_light_);

    // HuC3 command state and RTC with host offset.
    s.value(huc3_mode_);
    s.value(huc3_cmd_);
    s.value(huc3_arg_);
    s.value(huc3_result_);
    s.value(huc3_index_);
    s.array(huc3_regs_);
    uint32_t huc3_sec = huc3_rtc_seconds_;
    uint32_t huc3_base = huc3_rtc_base_host_;
    if (!s.reading() && mapper_ == Mapper::HuC3) {
        sync_huc3_rtc();
        huc3_sec = huc3_rtc_seconds_;
        huc3_base = huc3_rtc_base_host_;
    }
    s.value(huc3_sec);
    s.value(huc3_base);
    if (s.reading() && s.ok()) {
        if (mapper_ == Mapper::HuC3) {
            const uint32_t now = host_now();
            uint64_t total = uint64_t(huc3_sec) % (4096ull * 86400ull);
            if (now > huc3_base) total += uint64_t(now - huc3_base);
            huc3_rtc_seconds_ = uint32_t(total % (4096ull * 86400ull));
            huc3_rtc_base_host_ = now;
        } else {
            huc3_rtc_seconds_ = huc3_sec;
            huc3_rtc_base_host_ = huc3_base;
        }
    }
    s.boolean(huc3_ir_led_);
    s.boolean(huc3_ir_light_);

    // MMM01.
    s.boolean(mmm01_mapped_);
    s.value(mmm01_ram_mask_);
    s.value(mmm01_bank_low_);
    s.value(mmm01_bank_mid_);
    s.value(mmm01_ram_low_);
    s.value(mmm01_ram_high_);
    s.value(mmm01_bank_high_);
    s.value(mmm01_we_disable_);
    s.value(mmm01_mode_);
    s.value(mmm01_mask_);
    s.value(mmm01_mux_);

    // TAMA5.
    s.value(tama5_reg_);
    s.value(tama5_data_in_low_);
    s.value(tama5_data_in_high_);
    s.value(tama5_cmd_high_);
    s.value(tama5_out_low_);
    s.value(tama5_out_high_);
    s.value(tama5_bank_low_);
    s.value(tama5_bank_high_);
    s.array(tama5_mem_);
    s.raw(tama5_rtc_pages_, sizeof(tama5_rtc_pages_));
    s.value(tama5_rtc_regsel_);
    s.value(tama5_rtc_value_);
    s.boolean(tama5_timer_enabled_);
    s.boolean(tama5_alarm_enabled_);
    uint32_t tama5_sec = tama5_rtc_seconds_;
    uint32_t tama5_base = tama5_rtc_base_host_;
    if (!s.reading() && mapper_ == Mapper::TAMA5) {
        sync_tama5_rtc();
        tama5_sec = tama5_rtc_seconds_;
        tama5_base = tama5_rtc_base_host_;
    }
    s.value(tama5_sec);
    s.value(tama5_base);
    if (s.reading() && s.ok()) {
        if (mapper_ == Mapper::TAMA5) {
            const uint32_t now = host_now();
            uint64_t total = uint64_t(tama5_sec);
            if (tama5_timer_enabled_ && now > tama5_base) total += uint64_t(now - tama5_base);
            tama5_rtc_seconds_ = uint32_t(total);
            tama5_rtc_base_host_ = now;
        } else {
            tama5_rtc_seconds_ = tama5_sec;
            tama5_rtc_base_host_ = tama5_base;
        }
    }
    s.value(tama5_rejections_);
    s.value(tama5_last_rejected_);

    // Game Boy Camera.
    s.array(cam_regs_);
    s.array(cam_latched_);
    s.boolean(cam_busy_);
    s.boolean(cam_paused_);
    s.value(cam_remaining_);
    s.value(cam_total_);
    s.value(cam_rejections_);
    s.value(cam_last_rejected_);

    // Round 10: MBC6 window registers, flash state machine and flash data.
    // Written only for MBC6 carts so old non-MBC6 v5 save-states stay valid.
    if (mapper_ == Mapper::MBC6) {
        s.value(mbc6_ram_a_);
        s.value(mbc6_ram_b_);
        s.boolean(mbc6_flash_enable_);
        s.boolean(mbc6_flash_write_enable_);
        s.value(mbc6_bank_a_);
        s.value(mbc6_bank_b_);
        s.boolean(mbc6_flash_a_);
        s.boolean(mbc6_flash_b_);
        s.value(mbc6_flash_mode_);
        s.value(mbc6_flash_state_);
        s.boolean(mbc6_sector0_protected_);
        s.value(mbc6_prog_page_);
        s.value(mbc6_prog_count_);
        s.array(mbc6_prog_buf_);
        s.array(mbc6_prog_mask_);
        s.raw(mbc6_hidden_, sizeof(mbc6_hidden_));
        if (s.reading()) {
            std::vector<uint8_t> tmp;
            s.vector(tmp);
            if (!s.ok()) return;
            if (tmp.size() != kMbc6FlashSize) {
                s.fail();
                return;
            }
            mbc6_flash_ = std::move(tmp);
        } else {
            s.vector(mbc6_flash_);
        }
    }

    // Round 15: explicit MBC5 rumble motor state, appended only for MBC5
    // rumble carts. Old v5 states (before this field) are loaded through the
    // legacy_mbc5_rumble fallback, which derives the motor from ram_bank_
    // bit 3 just like the previous core did.
    if (mapper_ == Mapper::MBC5 && header_.has_rumble) {
        if (legacy_mbc5_rumble) {
            if (s.reading()) mbc5_rumble_ = (ram_bank_ & 0x08) != 0;
        } else {
            s.boolean(mbc5_rumble_);
        }
    }
}

void Cartridge::serialize_round22(StateIO& s) {
    // Camera sensor shift interface.
    s.array(cam_sensor_);
    s.value(cam_shift_bits_);
    s.value(cam_shift_clock_);
    // Tilt model and event counter.
    s.boolean(tilt_model_active_);
    s.value(tilt_neutral_x_);
    s.value(tilt_neutral_y_);
    s.value(tilt_target_x_);
    s.value(tilt_target_y_);
    s.value(tilt_pos_q_x_);
    s.value(tilt_pos_q_y_);
    s.value(tilt_rate_q_);
    s.value(tilt_events_);
    // HuC3 IR event counter (light level itself is in the v5 cart block).
    s.value(huc3_ir_events_);
}

void Cartridge::serialize_round50(StateIO& s) {
    // Round 50: MBC6 status toggle phase and the camera per-frame noise seed.
    s.value(mbc6_toggle_);
    s.value(cam_frame_);
}

void Cartridge::serialize_round27(StateIO& s) {
    // MBC6 self-timed flash operation state.
    s.value(mbc6_busy_);
    s.value(mbc6_pending_op_);
    s.value(mbc6_pending_offset_);
    s.boolean(mbc6_timeout_);
    // MBC7 93LC56 busy phase.
    s.value(mbc7_ee_busy_);
    s.value(mbc7_ee_pending_op_);
    s.value(mbc7_ee_pending_addr_);
    s.value(mbc7_ee_pending_word_);
    // HuC3 IR receiver timing.
    s.value(huc3_ir_warmup_);
    s.value(huc3_ir_run_);
    s.boolean(huc3_ir_faded_);
    if (s.reading() && s.ok()) {
        if (mbc6_pending_op_ > 5 || mbc7_ee_pending_op_ > 4) s.fail();
    }
}

void Cartridge::deserialize_legacy(StateIO& s, int layout) {
    // Common mapper registers present in every layout since version 1.
    s.boolean(ram_enable_);
    s.value(bank1_);
    s.value(bank2_);
    s.value(banking_mode_);
    s.value(rom_bank_);
    s.value(ram_bank_);
    mbc5_rumble_ = header_.has_rumble && mapper_ == Mapper::MBC5 &&
                   ((ram_bank_ & 0x08) != 0);
    s.value(rtc_latch_prev_);
    if (layout == 4) {
        s.boolean(mbc7_enable1_);
        s.boolean(mbc7_enable2_);
        s.value(mbc7_x_);
        s.value(mbc7_y_);
        s.value(mbc7_eeprom_);
    } else {
        mbc7_enable1_ = false;
        mbc7_enable2_ = false;
        mbc7_x_ = 0x8000;
        mbc7_y_ = 0x8000;
        mbc7_eeprom_ = 0;
    }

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

    // Round 9 state did not exist in layouts 1-4: reset to the defaults.
    mbc7_latched_ = false;
    mbc7_rumble_ = false;
    accel_x_ = 0x81D0;
    accel_y_ = 0x81D0;
    for (uint16_t& w : mbc7_ee_words_) w = 0xFFFF;
    mbc7_ee_ewen_ = false;
    mbc7_ee_addr_ = 0;
    mbc7_ee_reset_interface();
    mbc7_ee_cs_ = (mbc7_eeprom_ & 0x80) != 0;
    mbc7_ee_clk_ = (mbc7_eeprom_ & 0x40) != 0;

    huc1_ir_mode_ = false;
    huc1_ir_led_ = false;
    huc1_ir_light_ = false;

    huc3_mode_ = 0;
    huc3_cmd_ = 0;
    huc3_arg_ = 0;
    huc3_result_ = 0;
    huc3_index_ = 0;
    std::memset(huc3_regs_, 0, sizeof(huc3_regs_));
    huc3_rtc_seconds_ = 0;
    huc3_rtc_base_host_ = host_now();
    huc3_ir_led_ = false;
    huc3_ir_light_ = false;

    mmm01_mapped_ = false;
    mmm01_ram_mask_ = 0;
    mmm01_bank_low_ = 0;
    mmm01_bank_mid_ = 0;
    mmm01_ram_low_ = 0;
    mmm01_ram_high_ = 0;
    mmm01_bank_high_ = 0;
    mmm01_we_disable_ = 0;
    mmm01_mode_ = 0;
    mmm01_mask_ = 0;
    mmm01_mux_ = 0;

    tama5_reg_ = 0;
    tama5_data_in_low_ = 0;
    tama5_data_in_high_ = 0;
    tama5_cmd_high_ = 0;
    tama5_out_low_ = 0;
    tama5_out_high_ = 0;
    tama5_bank_low_ = 1;
    tama5_bank_high_ = 0;
    std::memset(tama5_mem_, 0, sizeof(tama5_mem_));
    std::memset(tama5_rtc_pages_, 0, sizeof(tama5_rtc_pages_));
    tama5_rtc_regsel_ = 0;
    tama5_rtc_value_ = 0;
    tama5_timer_enabled_ = true;
    tama5_alarm_enabled_ = false;
    tama5_rtc_base_host_ = host_now();
    tama5_rtc_seconds_ = tama5_rtc_base_host_;
    tama5_rejections_ = 0;
    tama5_last_rejected_ = 0;

    std::memset(cam_regs_, 0, sizeof(cam_regs_));
    std::memset(cam_latched_, 0, sizeof(cam_latched_));
    cam_busy_ = false;
    cam_paused_ = false;
    cam_remaining_ = 0;
    cam_total_ = 0;
    cam_rejections_ = 0;
    cam_last_rejected_ = 0;

    mbc6_ram_a_ = 0;
    mbc6_ram_b_ = 0;
    mbc6_flash_enable_ = false;
    mbc6_flash_write_enable_ = false;
    mbc6_bank_a_ = 0;
    mbc6_bank_b_ = 0;
    mbc6_flash_a_ = false;
    mbc6_flash_b_ = false;
    mbc6_flash_mode_ = kMbc6ModeArray;
    mbc6_flash_state_ = 0;
    mbc6_sector0_protected_ = false;
    mbc6_prog_page_ = 0;
    mbc6_prog_count_ = 0;
    std::memset(mbc6_prog_buf_, 0, sizeof(mbc6_prog_buf_));
    std::memset(mbc6_prog_mask_, 0, sizeof(mbc6_prog_mask_));
    std::memset(mbc6_hidden_, 0xFF, sizeof(mbc6_hidden_));
    if (mapper_ == Mapper::MBC6 && mbc6_flash_.empty()) {
        mbc6_flash_.assign(kMbc6FlashSize, 0xFF);
    }
    reset_round22_state();
    reset_round27_state();
    reset_round50_state();
}

}  // namespace polycore::gb
