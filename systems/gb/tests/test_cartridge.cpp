#include <algorithm>
#include <cstdio>
#include <string>
#include <vector>

#include "test_framework.hpp"
#include "polycore/gb/cartridge.hpp"

using namespace polycore::gb;

namespace {

std::vector<uint8_t> make_rom(size_t size, uint8_t cart_type, uint8_t cgb_flag, uint8_t rom_code,
                              uint8_t ram_code, const std::string& title = "PCTEST",
                              uint8_t version = 0) {
    std::vector<uint8_t> rom(size, 0xFF);
    if (size >= 0x150) {
        // Entry point: NOP; JP 0x0150
        rom[0x100] = 0x00;
        rom[0x101] = 0xC3;
        rom[0x102] = 0x50;
        rom[0x103] = 0x01;
        for (int i = 0; i < 16; ++i) rom[0x134 + i] = 0;
        for (size_t i = 0; i < title.size() && i < 15; ++i) {
            rom[0x134 + i] = static_cast<uint8_t>(title[i]);
        }
        rom[0x143] = cgb_flag;
        rom[0x147] = cart_type;
        rom[0x148] = rom_code;
        rom[0x149] = ram_code;
        rom[0x14C] = version;
        uint8_t sum = 0;
        for (size_t a = 0x134; a <= 0x14C; ++a) {
            sum = static_cast<uint8_t>(sum - rom[a] - 1);
        }
        rom[0x14D] = sum;
    }
    return rom;
}

// Puts the bank number (low byte at offset 0x1000, high byte at 0x1001) into
// each 16 KiB bank so banking can be verified through 0x5000/0x5001.
void mark_banks(std::vector<uint8_t>& rom, size_t banks) {
    for (size_t b = 0; b < banks; ++b) {
        const size_t off = b * 0x4000 + 0x1000;
        if (off + 1 < rom.size()) {
            rom[off] = static_cast<uint8_t>(b & 0xFF);
            rom[off + 1] = static_cast<uint8_t>(b >> 8);
        }
    }
}

uint16_t read_bank_marker(const Cartridge& cart) {
    return uint16_t(uint16_t(cart.read(0x5000)) | (uint16_t(cart.read(0x5001)) << 8));
}

}  // namespace

// ---------------------------------------------------------------------------
// Header parsing and detection
// ---------------------------------------------------------------------------

GB_TEST(cart_header_and_cgb_detection) {
    Cartridge cart;
    std::string err;

    // ROM-only DMG cart
    CHECK(cart.load(make_rom(32768, 0x00, 0x00, 0x00, 0x00, "DMG GAME", 3), &err));
    CHECK_EQ(cart.header().title, std::string("DMG GAME"));
    CHECK(!cart.header().cgb_support);
    CHECK(!cart.header().cgb_only);
    CHECK(cart.header().checksum_ok);
    CHECK_EQ(int(cart.header().cart_type), 0x00);
    CHECK_EQ(int(cart.header().version), 3);
    CHECK(cart.mapper() == Mapper::RomOnly);
    CHECK(!cart.has_ram());
    CHECK(!cart.has_battery());
    CHECK(!cart.has_rtc());
    CHECK_EQ(cart.rom_banks(), size_t(2));
    CHECK_EQ(cart.rom().size(), size_t(32768));

    // CGB-enhanced (0x80): works on both, title stops before 0x0143
    CHECK(cart.load(make_rom(32768, 0x00, 0x80, 0x00, 0x00, "CGB ENHANCED"), &err));
    CHECK(cart.header().cgb_support);
    CHECK(!cart.header().cgb_only);
    CHECK_EQ(int(cart.header().cgb_flag), 0x80);
    CHECK_EQ(cart.header().title, std::string("CGB ENHANCED"));
    CHECK(cart.header().checksum_ok);

    // CGB-only (0xC0)
    CHECK(cart.load(make_rom(32768, 0x00, 0xC0, 0x00, 0x00, "CGB ONLY"), &err));
    CHECK(cart.header().cgb_support);
    CHECK(cart.header().cgb_only);
    CHECK_EQ(int(cart.header().cgb_flag), 0xC0);

    // Non-standard CGB flag values count as DMG carts
    CHECK(cart.load(make_rom(32768, 0x00, 0x42, 0x00, 0x00, "ODD FLAG"), &err));
    CHECK(!cart.header().cgb_support);
    CHECK(!cart.header().cgb_only);

    // Checksum is verified, not required
    std::vector<uint8_t> rom = make_rom(32768, 0x00, 0x00, 0x00, 0x00, "BADSUM");
    rom[0x14D] ^= 0xFF;
    CHECK(cart.load(rom, &err));
    CHECK(!cart.header().checksum_ok);
}

GB_TEST(cart_type_and_size_mapping) {
    Cartridge cart;
    std::string err;

    struct Case {
        uint8_t type;
        Mapper mapper;
        bool ram;
        bool battery;
        bool rtc;
        bool rumble;
    };
    const Case cases[] = {
        {0x00, Mapper::RomOnly, false, false, false, false},
        {0x08, Mapper::RomOnly, true, false, false, false},
        {0x09, Mapper::RomOnly, true, true, false, false},
        {0x01, Mapper::MBC1, false, false, false, false},
        {0x02, Mapper::MBC1, true, false, false, false},
        {0x03, Mapper::MBC1, true, true, false, false},
        {0x05, Mapper::MBC2, true, false, false, false},
        {0x06, Mapper::MBC2, true, true, false, false},
        {0x0F, Mapper::MBC3, false, true, true, false},
        {0x10, Mapper::MBC3, true, true, true, false},
        {0x11, Mapper::MBC3, false, false, false, false},
        {0x12, Mapper::MBC3, true, false, false, false},
        {0x13, Mapper::MBC3, true, true, false, false},
        {0x19, Mapper::MBC5, false, false, false, false},
        {0x1A, Mapper::MBC5, true, false, false, false},
        {0x1B, Mapper::MBC5, true, true, false, false},
        {0x1C, Mapper::MBC5, false, false, false, true},
        {0x1D, Mapper::MBC5, true, false, false, true},
        {0x1E, Mapper::MBC5, true, true, false, true},
        {0x20, Mapper::MBC6, true, true, false, false},
        {0x22, Mapper::MBC7, false, true, false, true},
        {0x0B, Mapper::MMM01, false, false, false, false},
        {0x0C, Mapper::MMM01, true, false, false, false},
        {0x0D, Mapper::MMM01, true, true, false, false},
        {0xFC, Mapper::Camera, true, true, false, false},
        {0xFD, Mapper::TAMA5, false, true, true, false},
        {0xFE, Mapper::HuC3, true, true, true, false},
        {0xFF, Mapper::HuC1, true, true, false, false},
    };
    for (const auto& c : cases) {
        std::vector<uint8_t> rom = make_rom(32768, c.type, 0x00, 0x00, 0x02, "TYPETEST");
        if (!cart.load(rom, &err)) {
            std::printf("  failed to load type 0x%02X: %s\n", c.type, err.c_str());
        }
        CHECK(cart.loaded());
        CHECK(cart.mapper() == c.mapper);
        CHECK_EQ(cart.has_ram(), c.ram);
        CHECK_EQ(cart.has_battery(), c.battery);
        CHECK_EQ(cart.has_rtc(), c.rtc);
        CHECK_EQ(cart.header().has_rumble, c.rumble);
    }

    // Unsupported cartridge types (unknown types)
    const uint8_t unsupported[] = {0x04, 0x21, 0x30};
    for (uint8_t type : unsupported) {
        CHECK(!cart.load(make_rom(32768, type, 0x00, 0x00, 0x00), &err));
        CHECK(err.find("unsupported") != std::string::npos);
        char hex[8];
        std::snprintf(hex, sizeof(hex), "0x%02X", type);
        CHECK(err.find(hex) != std::string::npos);
        CHECK(!cart.loaded());
        CHECK(cart.rom().empty());
        CHECK(cart.ram().empty());
    }

    // ROMs that are too small for a header are rejected
    err.clear();
    CHECK(!cart.load(std::vector<uint8_t>(0x100, 0x00), &err));
    CHECK(!err.empty());

    // RAM size codes on MBC5 (all valid: none, 2, 8, 32, 128, 64 KiB plus
    // the non-standard 16 KiB code 0x06); code 0 with a RAM-capable type
    // falls back to 8 KiB.
    const size_t expected_ram[] = {8192, 2048, 8192, 32768, 131072, 65536, 16384};
    for (int code = 0; code <= 6; ++code) {
        std::vector<uint8_t> rom = make_rom(32768, 0x1B, 0x00, 0x00, uint8_t(code), "RAMTEST");
        CHECK(cart.load(rom, &err));
        CHECK_EQ(cart.ram().size(), expected_ram[code]);
    }

    // MBC1 supports at most 32 KiB RAM; codes 4/5 are rejected cleanly,
    // while 16 KiB (code 0x06) fits.
    for (int code = 0; code <= 3; ++code) {
        std::vector<uint8_t> rom = make_rom(32768, 0x03, 0x00, 0x00, uint8_t(code), "RAMTEST");
        CHECK(cart.load(rom, &err));
        CHECK_EQ(cart.ram().size(), expected_ram[code]);
    }
    {
        std::vector<uint8_t> rom = make_rom(32768, 0x03, 0x00, 0x00, 0x06, "RAM16K");
        CHECK(cart.load(rom, &err));
        CHECK_EQ(cart.ram().size(), size_t(16384));
    }
    for (int code = 4; code <= 5; ++code) {
        CHECK(!cart.load(make_rom(32768, 0x03, 0x00, 0x00, uint8_t(code), "BIGRAM"), &err));
        CHECK(err.find("RAM size") != std::string::npos);
        CHECK(err.find("MBC1") != std::string::npos);
    }

    // ROM padding: header says 64 KiB (code 1) but the file is only 32 KiB.
    // MBC1 (which can address 64 KiB) pads the image with 0xFF.
    {
        std::vector<uint8_t> rom = make_rom(32768, 0x01, 0x00, 0x01, 0x00, "PADDED");
        CHECK(cart.load(rom, &err));
        CHECK_EQ(cart.rom_banks(), size_t(4));
        CHECK_EQ(cart.rom().size(), size_t(65536));
        CHECK_EQ(int(cart.read(0x7FFF)), 0xFF);
    }

    // A ROM larger than its header size is kept (bank count from real size)
    {
        std::vector<uint8_t> rom = make_rom(65536, 0x01, 0x00, 0x00, 0x00, "BIGGER");
        mark_banks(rom, 4);
        CHECK(cart.load(rom, &err));
        CHECK_EQ(cart.rom_banks(), size_t(4));
        CHECK_EQ(read_bank_marker(cart), uint16_t(1));
    }
}

GB_TEST(cart_header_size_validation) {
    Cartridge cart;
    std::string err;

    // Invalid ROM size codes
    for (uint8_t code : {uint8_t(0x09), uint8_t(0x0A), uint8_t(0x51), uint8_t(0x55), uint8_t(0xFF)}) {
        CHECK(!cart.load(make_rom(32768, 0x01, 0x00, code, 0x00, "BADROM"), &err));
        CHECK(err.find("invalid ROM size code") != std::string::npos);
        CHECK(!cart.loaded());
    }

    // Invalid RAM size codes (0x06 is the non-standard 16 KiB size)
    for (uint8_t code : {uint8_t(0x07), uint8_t(0x08), uint8_t(0xFF)}) {
        CHECK(!cart.load(make_rom(32768, 0x03, 0x00, 0x00, code, "BADRAM"), &err));
        CHECK(err.find("invalid RAM size code") != std::string::npos);
        CHECK(!cart.loaded());
    }

    // Header sizes beyond each mapper's address range
    CHECK(!cart.load(make_rom(32768, 0x00, 0x00, 0x01, 0x00, "BIGRO"), &err));
    CHECK(err.find("ROM size") != std::string::npos && err.find("ROM-only") != std::string::npos);
    CHECK(!cart.load(make_rom(65536, 0x01, 0x00, 0x07, 0x00, "BIG1"), &err));  // 4 MiB > 2 MiB
    CHECK(err.find("ROM size") != std::string::npos && err.find("MBC1") != std::string::npos);
    CHECK(!cart.load(make_rom(65536, 0x06, 0x00, 0x04, 0x00, "BIG2"), &err));  // 512 KiB > 256 KiB
    CHECK(err.find("MBC2") != std::string::npos);
    CHECK(!cart.load(make_rom(65536, 0x13, 0x00, 0x07, 0x00, "BIG3"), &err));  // 4 MiB > 2 MiB
    CHECK(err.find("MBC3") != std::string::npos);

    // A file larger than the 32 KiB ROM-only maximum is rejected too.
    CHECK(!cart.load(make_rom(65536, 0x00, 0x00, 0x00, 0x00, "BIGROFILE"), &err));
    CHECK(err.find("ROM file") != std::string::npos && err.find("ROM-only") != std::string::npos);

    // RAM capacity per mapper
    CHECK(!cart.load(make_rom(32768, 0x09, 0x00, 0x00, 0x04, "RORAM"), &err));
    CHECK(err.find("RAM size") != std::string::npos && err.find("ROM-only") != std::string::npos);
    CHECK(!cart.load(make_rom(32768, 0x13, 0x00, 0x00, 0x04, "MBC3RAM"), &err));
    CHECK(err.find("MBC3") != std::string::npos);
    CHECK(!cart.load(make_rom(32768, 0x1E, 0x00, 0x00, 0x04, "RUMBLERAM"), &err));
    CHECK(err.find("MBC5") != std::string::npos);

    // Pan-Docs weird ROM sizes 0x52..0x54 (72/80/96 banks) are accepted when
    // the mapper can address them and are not rounded to a power of two.
    const size_t weird_banks[] = {72, 80, 96};
    const uint8_t weird_codes[] = {0x52, 0x53, 0x54};
    for (int i = 0; i < 3; ++i) {
        std::vector<uint8_t> rom = make_rom(32768, 0x1B, 0x00, weird_codes[i], 0x00, "WEIRD");
        CHECK(cart.load(rom, &err));
        CHECK_EQ(cart.rom_banks(), weird_banks[i]);
        CHECK_EQ(cart.rom().size(), weird_banks[i] * 0x4000u);
    }
}

// ---------------------------------------------------------------------------
// ROM-only carts
// ---------------------------------------------------------------------------

GB_TEST(cart_rom_only) {
    Cartridge cart;
    std::string err;
    std::vector<uint8_t> rom = make_rom(32768, 0x09, 0x00, 0x00, 0x02, "ROMONLY");
    mark_banks(rom, 2);
    CHECK(cart.load(rom, &err));

    CHECK_EQ(read_bank_marker(cart), uint16_t(1));
    CHECK_EQ(int(cart.read(0x0000)) & 0, 0);
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);  // no marker at the start of bank 1? (0x4000 itself is 0xFF)

    // No banking: mapper register writes are ignored
    cart.write_control(0x2000, 0x00);
    cart.write_control(0x4000, 0x03);
    cart.write_control(0x6000, 0x01);
    CHECK_EQ(read_bank_marker(cart), uint16_t(1));

    // ROM+RAM (type 0x08/0x09): RAM is always enabled
    CHECK_EQ(cart.ram().size(), size_t(8192));
    CHECK(cart.ram_enabled());
    cart.write_ram(0xA000, 0x42);
    CHECK_EQ(cart.read_ram(0xA000), 0x42);
    CHECK_EQ(cart.read_ram(0xBFFF), 0x00);
    cart.write_control(0x0000, 0x00);  // no enable register: stays enabled
    CHECK_EQ(cart.read_ram(0xA000), 0x42);
    // Address mirroring within the 8 KiB RAM
    cart.write_ram(0xA123, 0x77);
    CHECK_EQ(cart.read_ram(0xA123), 0x77);
    CHECK_EQ(cart.ram()[0x0123], 0x77);

    // A ROM-only cart without RAM returns 0xFF from the RAM area
    CHECK(cart.load(make_rom(32768, 0x00, 0x00, 0x00, 0x00), &err));
    CHECK(cart.ram().empty());
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
    cart.write_ram(0xA000, 0x12);
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
}

// ---------------------------------------------------------------------------
// MBC1
// ---------------------------------------------------------------------------

GB_TEST(cart_mbc1_rom_banking) {
    Cartridge cart;
    std::string err;
    // 2 MiB = 128 banks (the MBC1 maximum) so bank2 can select up to 0x7F.
    std::vector<uint8_t> rom = make_rom(2u * 1024u * 1024u, 0x01, 0x00, 0x06, 0x00, "MBC1ROM");
    mark_banks(rom, 128);
    CHECK(cart.load(rom, &err));
    CHECK(cart.mapper() == Mapper::MBC1);
    CHECK_EQ(cart.rom_banks(), size_t(128));

    // Default: 0x0000 = bank 0, 0x4000 = bank 1
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(1));
    CHECK_EQ(read_bank_marker(cart), uint16_t(1));
    CHECK_EQ(int(cart.read(0x1000)), 0);

    // Write bank 5 to the 5-bit register
    cart.write_control(0x2000, 0x05);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(5));
    CHECK_EQ(read_bank_marker(cart), uint16_t(5));
    CHECK_EQ(int(cart.read(0x1000)), 0);  // bank 0 at the lower region

    // Bank 0 written -> bank 1
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(1));
    CHECK_EQ(read_bank_marker(cart), uint16_t(1));

    // Upper 2 bits (bank2) and the 0 -> 1 rule keeping the upper bits
    cart.write_control(0x4000, 0x01);  // bank2 = 1
    cart.write_control(0x2000, 0x02);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x22));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x22));
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x21));  // (1<<5)|0 -> 0x21
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x21));
    cart.write_control(0x2000, 0x1F);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x3F));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x3F));

    // Only 2 bits are used for bank2
    cart.write_control(0x4000, 0xFF);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x7F));

    // Banking mode 0: lower region stays at bank 0
    cart.write_control(0x6000, 0x00);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0));
    CHECK_EQ(int(cart.read(0x1000)), 0);

    // Banking mode 1: lower region maps bank2 << 5
    cart.write_control(0x4000, 0x01);
    cart.write_control(0x2000, 0x02);
    cart.write_control(0x6000, 0x01);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0x20));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x22));
    CHECK_EQ(int(cart.read(0x1000)), 0x20);
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x22));

    // bank2 = 2 in mode 1
    cart.write_control(0x4000, 0x02);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0x40));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x42));
    CHECK_EQ(int(cart.read(0x1000)), 0x40);
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x42));

    // bank2 = 3: 0x60 / 0x62
    cart.write_control(0x4000, 0x03);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0x60));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x62));

    // Back to mode 0: lower region bank 0 again
    cart.write_control(0x6000, 0x00);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x62));  // bank1 = 2, bank2 = 3

    // Bank masking on a small 64 KiB ROM (4 banks)
    std::vector<uint8_t> small = make_rom(65536, 0x01, 0x00, 0x01, 0x00, "MBC1SMALL");
    mark_banks(small, 4);
    CHECK(cart.load(small, &err));
    cart.write_control(0x2000, 0x07);  // 7 & 3 = 3
    CHECK_EQ(cart.rom_bank_high(), uint16_t(3));
    CHECK_EQ(read_bank_marker(cart), uint16_t(3));
    cart.write_control(0x2000, 0x04);  // 4 & 3 = 0 (the 5-bit zero check runs before masking)
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0));
}

GB_TEST(cart_mbc1_4mbit_mode) {
    Cartridge cart;
    std::string err;
    // Classic 4-MBit mode: 512 KiB ROM (32 banks) + 32 KiB RAM (4 banks).
    std::vector<uint8_t> rom = make_rom(512u * 1024u, 0x03, 0x00, 0x04, 0x03, "MBC14MBIT");
    mark_banks(rom, 32);
    CHECK(cart.load(rom, &err));
    CHECK_EQ(cart.rom_banks(), size_t(32));
    CHECK_EQ(cart.ram().size(), size_t(32768));

    // In the 4-MBit layout (512 KiB ROM / 32 KiB RAM) the secondary register
    // only selects RAM banks; ROM banking uses the 5-bit BANK1 register and
    // the lower window stays on bank 0 even in mode 1.
    cart.write_control(0x2000, 0x05);
    cart.write_control(0x4000, 0x01);
    cart.write_control(0x6000, 0x01);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(5));
    CHECK_EQ(read_bank_marker(cart), uint16_t(5));
    cart.write_control(0x4000, 0x03);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(5));
    CHECK_EQ(cart.ram_bank_selected(), 3);

    // Mode 0 keeps RAM on bank 0; ROM banking is unchanged.
    cart.write_control(0x6000, 0x00);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(5));
    CHECK_EQ(cart.ram_bank_selected(), 0);

    // RAM banking only in mode 1.
    cart.write_control(0x0000, 0x0A);
    cart.write_ram(0xA000, 0x10);
    cart.write_control(0x6000, 0x01);
    cart.write_control(0x4000, 0x02);
    CHECK_EQ(cart.ram_bank_selected(), 2);
    cart.write_ram(0xA000, 0x20);
    CHECK_EQ(cart.ram()[2 * 0x2000], 0x20);
    cart.write_control(0x4000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x10);

    // A classic 2 MiB MBC1 cart with >=1 MiB ROM only has one 8 KiB RAM bank.
    std::vector<uint8_t> two_mib = make_rom(2u * 1024u * 1024u, 0x03, 0x00, 0x06, 0x02, "MBC1LARGE");
    CHECK(cart.load(two_mib, &err));
    CHECK_EQ(cart.rom_banks(), size_t(128));
    CHECK_EQ(cart.ram().size(), size_t(8192));
    CHECK(!cart.load(make_rom(2u * 1024u * 1024u, 0x03, 0x00, 0x06, 0x03, "MBC1LARGE32"), &err));
    CHECK(err.find("RAM size") != std::string::npos && err.find("MBC1") != std::string::npos);
}

GB_TEST(cart_mbc1_multicart) {
    Cartridge cart;
    std::string err;
    // 1 MiB MBC1 multicart: logo/header repeated in bank 0x10, slots 0x20/0x30 erased.
    std::vector<uint8_t> rom = make_rom(1024u * 1024u, 0x03, 0x00, 0x05, 0x02, "MBC1M");
    for (size_t i = 0; i < 0x30; ++i) rom[0x104 + i] = static_cast<uint8_t>(0x10 + i);
    std::copy(rom.begin() + 0x100, rom.begin() + 0x150, rom.begin() + 0x40100);
    mark_banks(rom, 64);
    CHECK(cart.load(rom, &err));
    CHECK(cart.mapper() == Mapper::MBC1);
    CHECK(cart.mbc1_multicart());
    CHECK_EQ(cart.rom_banks(), size_t(64));
    CHECK_EQ(cart.ram().size(), size_t(8192));

    // Mode 0: bank1 low 4 bits, bank2 contributes bits 4-5.
    cart.write_control(0x2000, 0x05);
    cart.write_control(0x4000, 0x01);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x15));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x15));

    // Mode 1: lower window maps bank2 << 4 (games at 0x00/0x10/0x20/0x30).
    cart.write_control(0x6000, 0x01);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0x10));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x15));
    CHECK_EQ(int(cart.read(0x0000)), int(rom[0]));
    CHECK_EQ(int(cart.read(0x1000)), 0x10);   // lower window: bank 0x10
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x15));  // upper window: bank 0x15

    // Bit 4 of BANK1 is not connected; only low 4 bits select the bank, and
    // an effective low value of 0 translates to bank 1 in the current slot.
    cart.write_control(0x2000, 0x10);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x11));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x11));

    // 00 -> 01 translation uses the effective low bits (slot 1: 0x10 -> 0x11).
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x11));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x11));
    cart.write_control(0x4000, 0x03);
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0x30));
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x31));
    cart.write_control(0x2000, 0x0F);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x3F));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x3F));

    // 8 KiB RAM is mirrored across the secondary register (single RAM bank).
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x2000, 0x01);
    cart.write_ram(0xA000, 0x5A);
    cart.write_control(0x4000, 0x02);
    CHECK_EQ(cart.ram_bank_selected(), 2);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x5A);
    cart.write_ram(0xA123, 0x77);
    CHECK_EQ(int(cart.ram()[0x123]), 0x77);

    // MBC1M with more than 8 KiB RAM (and >2 MiB ROM) is rejected cleanly.
    std::vector<uint8_t> big_ram = make_rom(1024u * 1024u, 0x03, 0x00, 0x05, 0x03, "MBC1MRAM");
    mark_banks(big_ram, 64);
    for (size_t i = 0; i < 0x30; ++i) big_ram[0x104 + i] = static_cast<uint8_t>(0x10 + i);
    std::copy(big_ram.begin() + 0x100, big_ram.begin() + 0x150, big_ram.begin() + 0x40100);
    CHECK(!cart.load(big_ram, &err));
    CHECK(err.find("MBC1 multicart") != std::string::npos);

    // A normal 1 MiB MBC1 ROM without the repeated header is not detected.
    std::vector<uint8_t> normal = make_rom(1024u * 1024u, 0x03, 0x00, 0x05, 0x02, "NORMAL1M");
    CHECK(cart.load(normal, &err));
    CHECK(!cart.mbc1_multicart());
    cart.write_control(0x2000, 0x05);
    cart.write_control(0x4000, 0x01);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x25));
}

GB_TEST(cart_mbc1_ram) {
    Cartridge cart;
    std::string err;
    std::vector<uint8_t> rom = make_rom(65536, 0x03, 0x00, 0x01, 0x03, "MBC1RAM");  // 32 KiB RAM
    mark_banks(rom, 4);
    CHECK(cart.load(rom, &err));
    CHECK_EQ(cart.ram().size(), size_t(32768));
    CHECK_EQ(cart.ram_banks(), size_t(4));

    // RAM disabled at start
    CHECK(!cart.ram_enabled());
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
    cart.write_ram(0xA000, 0x55);
    CHECK_EQ(cart.ram()[0], 0x00);

    // Enable with 0x0A in the low nibble
    cart.write_control(0x0000, 0x0A);
    CHECK(cart.ram_enabled());
    cart.write_ram(0xA000, 0x11);
    CHECK_EQ(cart.read_ram(0xA000), 0x11);
    CHECK_EQ(cart.ram()[0x0000], 0x11);
    cart.write_ram(0xA123, 0x12);
    CHECK_EQ(cart.read_ram(0xA123), 0x12);

    // Any value with low nibble 0x0A enables; 0x00 disables
    cart.write_control(0x0000, 0x1A);
    CHECK(cart.ram_enabled());
    cart.write_control(0x0000, 0x00);
    CHECK(!cart.ram_enabled());
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
    cart.write_ram(0xA000, 0x99);  // ignored while disabled
    cart.write_control(0x0000, 0x0A);
    CHECK_EQ(cart.read_ram(0xA000), 0x11);

    // Mode 0: bank2 does not affect RAM (always bank 0)
    cart.write_control(0x4000, 0x01);
    CHECK_EQ(cart.ram_bank_selected(), 0);
    CHECK_EQ(cart.read_ram(0xA000), 0x11);

    // Mode 1: bank2 selects the RAM bank
    cart.write_control(0x6000, 0x01);
    CHECK(cart.ram_bank_selected() == 1);
    cart.write_ram(0xA000, 0x33);
    CHECK_EQ(cart.ram()[0x2000], 0x33);
    cart.write_control(0x4000, 0x02);
    cart.write_ram(0xA000, 0x44);
    CHECK_EQ(cart.ram()[0x4000], 0x44);
    cart.write_control(0x4000, 0x03);
    CHECK_EQ(cart.read_ram(0xA000), 0x00);
    cart.write_control(0x4000, 0x01);
    CHECK_EQ(cart.read_ram(0xA000), 0x33);

    // Back to mode 0: bank 0 again
    cart.write_control(0x6000, 0x00);
    CHECK_EQ(cart.read_ram(0xA000), 0x11);

    // 8 KiB RAM cart: RAM banks are masked to bank 0
    std::vector<uint8_t> small = make_rom(65536, 0x03, 0x00, 0x01, 0x02, "MBC1RAM8");
    CHECK(cart.load(small, &err));
    CHECK_EQ(cart.ram().size(), size_t(8192));
    cart.write_control(0x0000, 0x0A);
    cart.write_ram(0xA000, 0x77);
    cart.write_control(0x6000, 0x01);
    cart.write_control(0x4000, 0x02);
    CHECK_EQ(cart.read_ram(0xA000), 0x77);
    cart.write_ram(0xA000, 0x88);
    cart.write_control(0x6000, 0x00);
    CHECK_EQ(cart.read_ram(0xA000), 0x88);
    CHECK_EQ(int(cart.ram()[0]), 0x88);
}

// ---------------------------------------------------------------------------
// MBC3
// ---------------------------------------------------------------------------

GB_TEST(cart_mbc3_rom_and_ram) {
    Cartridge cart;
    std::string err;
    std::vector<uint8_t> rom = make_rom(256 * 1024, 0x13, 0x00, 0x03, 0x03, "MBC3");  // 16 banks, 32 KiB RAM
    mark_banks(rom, 16);
    CHECK(cart.load(rom, &err));
    CHECK(cart.mapper() == Mapper::MBC3);
    CHECK(!cart.has_rtc());
    CHECK_EQ(cart.rom_banks(), size_t(16));
    CHECK_EQ(cart.ram().size(), size_t(32768));

    CHECK_EQ(read_bank_marker(cart), uint16_t(1));
    cart.write_control(0x2000, 0x05);
    CHECK_EQ(read_bank_marker(cart), uint16_t(5));
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(read_bank_marker(cart), uint16_t(1));
    cart.write_control(0x2000, 0x0F);  // 7-bit bank register, masked to 16 banks
    CHECK_EQ(read_bank_marker(cart), uint16_t(15));
    cart.write_control(0x2000, 0x80);  // bit 7 ignored -> bank 0 -> 1
    CHECK_EQ(read_bank_marker(cart), uint16_t(1));

    // RAM banking
    CHECK(!cart.ram_enabled());
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x4000, 0x01);
    cart.write_ram(0xA000, 0xAA);
    cart.write_control(0x4000, 0x02);
    cart.write_ram(0xA000, 0xBB);
    cart.write_control(0x4000, 0x03);
    cart.write_ram(0xA000, 0xCC);
    cart.write_control(0x4000, 0x01);
    CHECK_EQ(cart.read_ram(0xA000), 0xAA);
    CHECK_EQ(cart.ram()[0x2000], 0xAA);
    CHECK_EQ(cart.ram()[0x4000], 0xBB);
    CHECK_EQ(cart.ram()[0x6000], 0xCC);

    // RTC registers without an RTC chip return 0xFF
    cart.write_control(0x4000, 0x08);
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
    cart.write_control(0x4000, 0x0C);
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);

    // RAM bank 4 and higher does not exist (4 banks)
    cart.write_control(0x4000, 0x04);
    cart.write_ram(0xA000, 0xDD);  // masked to bank 0
    cart.write_control(0x4000, 0x00);
    CHECK_EQ(cart.read_ram(0xA000), 0xDD);
    CHECK_EQ(cart.ram()[0], 0xDD);

    // RAM disabled: RTC/RAM area returns 0xFF
    cart.write_control(0x4000, 0x01);
    cart.write_control(0x0000, 0x00);
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
}

GB_TEST(cart_mbc3_rtc) {
    Cartridge cart;
    std::string err;
    std::vector<uint8_t> rom = make_rom(65536, 0x10, 0x00, 0x01, 0x02, "MBC3RTC");  // MBC3+TIMER+RAM+BATTERY
    mark_banks(rom, 4);
    CHECK(cart.load(rom, &err));
    CHECK(cart.has_rtc());
    CHECK(cart.has_ram());
    CHECK(cart.has_battery());
    CHECK_EQ(cart.ram().size(), size_t(8192));

    uint32_t fake_now = 1700000000u;
    cart.rtc().set_time_source([&fake_now]() { return fake_now; });
    cart.rtc().reset();

    cart.write_control(0x0000, 0x0A);  // enable RAM/RTC

    auto select = [&](uint8_t reg) { cart.write_control(0x4000, reg); };
    auto latch = [&]() {
        cart.write_control(0x6000, 0x00);
        cart.write_control(0x6000, 0x01);
    };
    auto read_rtc = [&](uint8_t reg) {
        select(reg);
        return cart.read_ram(0xA000);
    };

    latch();
    CHECK_EQ(int(read_rtc(0x08)), 0);
    CHECK_EQ(int(read_rtc(0x09)), 0);
    CHECK_EQ(int(read_rtc(0x0A)), 0);
    CHECK_EQ(int(read_rtc(0x0B)), 0);
    CHECK_EQ(int(read_rtc(0x0C)), 0);

    // Time passes: reads stay on the latched values until the next latch.
    fake_now += 3661;  // 1h 1m 1s
    CHECK_EQ(int(read_rtc(0x08)), 0);
    latch();
    CHECK_EQ(int(read_rtc(0x08)), 1);
    CHECK_EQ(int(read_rtc(0x09)), 1);
    CHECK_EQ(int(read_rtc(0x0A)), 1);
    CHECK_EQ(int(read_rtc(0x0B)), 0);
    CHECK_EQ(int(read_rtc(0x0C)), 0);

    // Latching requires a 0x00 -> 0x01 sequence
    fake_now += 30;
    cart.write_control(0x6000, 0x01);  // previous write was 0x01 -> no latch
    CHECK_EQ(int(read_rtc(0x08)), 1);
    cart.write_control(0x6000, 0x00);
    cart.write_control(0x6000, 0x01);
    CHECK_EQ(int(read_rtc(0x08)), 31);

    // Day counter: +90000 s from the start = 1 day, 1 hour, 0 minutes, 0 seconds
    fake_now += 90000 - 3691;
    latch();
    CHECK_EQ(int(read_rtc(0x08)), 0);
    CHECK_EQ(int(read_rtc(0x09)), 0);
    CHECK_EQ(int(read_rtc(0x0A)), 1);
    CHECK_EQ(int(read_rtc(0x0B)), 1);
    CHECK_EQ(int(read_rtc(0x0C)), 0);

    // Halt bit freezes the clock
    select(0x0C);
    cart.write_ram(0xA000, 0x40);  // halt, carry clear, day bit 8 = 0
    CHECK(cart.rtc().halted());
    fake_now += 7200;
    latch();
    CHECK_EQ(int(read_rtc(0x0A)), 1);
    CHECK_EQ(int(read_rtc(0x0B)), 1);
    CHECK_EQ(int(read_rtc(0x0C)) & 0x40, 0x40);

    // Unhalt: time continues from where it stopped
    cart.write_ram(0xA000, 0x00);  // via the still-selected DH register
    CHECK(!cart.rtc().halted());
    fake_now += 10;
    latch();
    CHECK_EQ(int(read_rtc(0x08)), 10);  // 0 s + 10 s
    CHECK_EQ(int(read_rtc(0x0B)), 1);

    // Day counter carry: set day = 511 (DL=0xFF, DH bit0 = 1), then add a day
    cart.write_ram(0xA0FF, 0);  // no-op access (just making sure aliasing is fine)
    select(0x0B);
    cart.write_ram(0xA000, 0xFF);
    select(0x0C);
    cart.write_ram(0xA000, 0x01);  // day bit 8 = 1, halt = 0, carry = 0
    latch();
    CHECK_EQ(int(read_rtc(0x0B)), 0xFF);
    CHECK_EQ(int(read_rtc(0x0C)), 0x01);
    fake_now += 86400;  // one more day -> overflow past day 511
    latch();
    CHECK_EQ(int(read_rtc(0x0B)), 0x00);
    CHECK_EQ(int(read_rtc(0x0C)), 0x80);  // carry set, day wrapped to 0
    CHECK(cart.rtc().carry());

    // Clearing the carry flag by writing DH
    select(0x0C);
    cart.write_ram(0xA000, 0x00);
    CHECK(!cart.rtc().carry());
    latch();
    CHECK_EQ(int(read_rtc(0x0C)), 0x00);

    // Direct register write: set seconds to 30 and minutes to 2. Writes
    // change the live clock only; the latched shadow updates on latch().
    select(0x08);
    const int before_sec = cart.read_ram(0xA000);
    select(0x09);
    const int before_min = cart.read_ram(0xA000);
    select(0x08);
    cart.write_ram(0xA000, 30);
    CHECK_EQ(int(read_rtc(0x08)), before_sec);  // still the old latched value
    select(0x09);
    cart.write_ram(0xA000, 2);
    CHECK_EQ(int(read_rtc(0x09)), before_min);
    CHECK_EQ(int(read_rtc(0x08)), before_sec);
    latch();
    CHECK_EQ(int(read_rtc(0x08)), 30);
    CHECK_EQ(int(read_rtc(0x09)), 2);
    fake_now += 5;
    CHECK_EQ(int(read_rtc(0x08)), 30);  // latched until the next latch
    latch();
    CHECK_EQ(int(read_rtc(0x08)), 35);
    CHECK_EQ(int(read_rtc(0x09)), 2);

    // RAM and RTC share the 0xA000 window via the bank select register
    select(0x00);
    cart.write_ram(0xA010, 0x5A);
    CHECK_EQ(cart.read_ram(0xA010), 0x5A);
    CHECK_EQ(cart.ram()[0x10], 0x5A);
    select(0x08);
    CHECK_EQ(int(cart.read_ram(0xA000)), 35);

    // RTC registers are not reachable while the RAM/RTC enable is off
    cart.write_control(0x0000, 0x00);
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
    cart.write_ram(0xA000, 0x12);  // ignored
    cart.write_control(0x0000, 0x0A);
    latch();
    CHECK_EQ(int(read_rtc(0x08)), 35);

    // Out-of-range RTC register selection
    select(0x0D);
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
    select(0x3F);
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);

    // MBC3 + TIMER + BATTERY without RAM (type 0x0F): RTC works, RAM is gone
    std::vector<uint8_t> no_ram = make_rom(65536, 0x0F, 0x00, 0x01, 0x00, "MBC3RTCPURE");
    CHECK(cart.load(no_ram, &err));
    CHECK(cart.has_rtc());
    CHECK(!cart.has_ram());
    CHECK(cart.ram().empty());
    fake_now = 1700000000u;
    cart.rtc().set_time_source([&fake_now]() { return fake_now; });
    cart.rtc().reset();
    cart.write_control(0x0000, 0x0A);
    fake_now += 42;
    latch();
    CHECK_EQ(int(read_rtc(0x08)), 42);
    select(0x00);
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);  // no RAM chip
}

// ---------------------------------------------------------------------------
// MBC5
// ---------------------------------------------------------------------------

GB_TEST(cart_mbc5) {
    Cartridge cart;
    std::string err;
    // 512 banks (8 MiB) so the 9-bit ROM bank register can be checked completely.
    std::vector<uint8_t> rom = make_rom(512u * 16384u, 0x1B, 0x00, 0x08, 0x04, "MBC5");  // 128 KiB RAM
    mark_banks(rom, 512);
    CHECK(cart.load(rom, &err));
    CHECK(cart.mapper() == Mapper::MBC5);
    CHECK_EQ(cart.rom_banks(), size_t(512));
    CHECK_EQ(cart.ram().size(), size_t(131072));
    CHECK_EQ(cart.ram_banks(), size_t(16));

    // MBC5 allows bank 0 in the upper region
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0));

    cart.write_control(0x2000, 0x05);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(5));
    CHECK_EQ(read_bank_marker(cart), uint16_t(5));

    // 9-bit bank register: low at 0x2000-0x2FFF, bit 8 at 0x3000-0x3FFF
    cart.write_control(0x2000, 0x05);
    cart.write_control(0x3000, 0x01);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x105));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x105));

    // Only bit 0 of the high register is used; the low register keeps bit 8
    cart.write_control(0x3000, 0xFF);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x105));
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x100));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x100));
    cart.write_control(0x3000, 0x00);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x000));

    // 0x3000-0x3FFF writes do not change the low 8 bits
    cart.write_control(0x2000, 0x1F);
    cart.write_control(0x3000, 0x01);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x11F));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x11F));

    // Lower region always bank 0
    CHECK_EQ(cart.rom_bank_low(), uint16_t(0));
    CHECK_EQ(int(cart.read(0x1000)), 0);

    // RAM: disabled until 0x0A is written to 0x0000
    CHECK(!cart.ram_enabled());
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x4000, 0x0F);
    cart.write_ram(0xA000, 0xF1);
    CHECK_EQ(cart.read_ram(0xA000), 0xF1);
    CHECK_EQ(cart.ram()[15 * 0x2000], 0xF1);
    cart.write_control(0x4000, 0x07);
    cart.write_ram(0xA000, 0x77);
    cart.write_control(0x4000, 0x0F);
    CHECK_EQ(cart.read_ram(0xA000), 0xF1);
    cart.write_control(0x4000, 0x07);
    CHECK_EQ(cart.read_ram(0xA000), 0x77);

    // Only 4 bits of the RAM bank register are used
    cart.write_control(0x4000, 0xFF);
    CHECK_EQ(cart.ram_bank_selected(), 15);

    // Disabling RAM hides it again
    cart.write_control(0x0000, 0x00);
    CHECK_EQ(cart.read_ram(0xA000), 0xFF);
    cart.write_ram(0xA000, 0x00);  // ignored
    cart.write_control(0x0000, 0x0A);
    CHECK_EQ(cart.read_ram(0xA000), 0xF1);  // still bank 15
    cart.write_control(0x4000, 0x07);
    CHECK_EQ(cart.read_ram(0xA000), 0x77);

    // MBC5 + RUMBLE + RAM + BATTERY (type 0x1E) with 64 KiB RAM (8 banks).
    // Bit 3 of the RAM bank register drives the motor instead of A15 of RAM.
    std::vector<uint8_t> rumble = make_rom(131072, 0x1E, 0x00, 0x02, 0x05, "MBC5RUMBLE");
    mark_banks(rumble, 8);
    CHECK(cart.load(rumble, &err));
    CHECK(cart.header().has_rumble);
    CHECK(cart.has_ram());
    CHECK(cart.has_battery());
    CHECK_EQ(cart.ram().size(), size_t(65536));
    CHECK_EQ(cart.ram_banks(), size_t(8));
    CHECK(!cart.rumble_active());
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x4000, 0x03);
    CHECK_EQ(cart.ram_bank_selected(), 3);
    CHECK(!cart.rumble_active());
    cart.write_ram(0xA000, 0x3C);
    cart.write_control(0x4000, 0x0B);  // motor on, same RAM bank 3
    CHECK(cart.rumble_active());
    CHECK_EQ(cart.ram_bank_selected(), 3);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x3C);
    cart.write_control(0x4000, 0x08);  // motor on, RAM bank 0
    CHECK(cart.rumble_active());
    CHECK_EQ(cart.ram_bank_selected(), 0);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0);
    cart.write_ram(0xA000, 0x44);
    cart.write_control(0x4000, 0x02);  // motor off, RAM bank 2
    CHECK(!cart.rumble_active());
    CHECK_EQ(cart.ram_bank_selected(), 2);
    cart.write_ram(0xA000, 0x22);
    cart.write_control(0x4000, 0x0F);  // motor on, RAM bank 7
    CHECK(cart.rumble_active());
    CHECK_EQ(cart.ram_bank_selected(), 7);
    cart.write_ram(0xA000, 0x77);
    CHECK_EQ(int(cart.ram()[7 * 0x2000]), 0x77);
    CHECK_EQ(int(cart.ram()[3 * 0x2000]), 0x3C);
    cart.write_control(0x4000, 0x03);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x3C);
    // The motor bit is part of the mapper state and survives serialization.
    cart.write_control(0x4000, 0x0B);
    StateIO rout;
    cart.serialize(rout);
    cart.write_control(0x4000, 0x00);
    CHECK(!cart.rumble_active());
    StateIO rin = StateIO::reader(rout.take());
    cart.serialize(rin);
    CHECK(rin.ok());
    CHECK(cart.rumble_active());
    CHECK_EQ(cart.ram_bank_selected(), 3);

    // Non-rumble MBC5 ignores bit 3 for RAM banking? No: it is RAM bank bit 3.
    CHECK_EQ(cart.mapper(), Mapper::MBC5);
}

// ---------------------------------------------------------------------------
// Mapper state serialization
// ---------------------------------------------------------------------------

GB_TEST(cart_serialize) {
    Cartridge cart;
    std::string err;
    std::vector<uint8_t> rom = make_rom(65536, 0x03, 0x00, 0x01, 0x02, "SER");  // MBC1, 8 KiB RAM
    mark_banks(rom, 4);
    CHECK(cart.load(rom, &err));
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x2000, 0x02);
    cart.write_ram(0xA000, 0x5A);
    cart.write_ram(0xA001, 0xA5);

    StateIO out;
    cart.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    CHECK(blob.size() > 8192);

    // Change the live cart: bank and RAM
    cart.write_control(0x2000, 0x03);
    cart.write_ram(0xA000, 0x00);
    CHECK_EQ(read_bank_marker(cart), uint16_t(3));
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x00);

    StateIO in = StateIO::reader(blob);
    cart.serialize(in);
    CHECK(in.ok());
    CHECK_EQ(read_bank_marker(cart), uint16_t(2));
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x5A);
    CHECK_EQ(int(cart.read_ram(0xA001)), 0xA5);
    CHECK(cart.ram_enabled());

    // Mismatched RAM size on restore is rejected
    Cartridge other;
    CHECK(other.load(make_rom(65536, 0x03, 0x00, 0x01, 0x03, "SER"), &err));  // 32 KiB RAM
    StateIO bad = StateIO::reader(blob);
    other.serialize(bad);
    CHECK(!bad.ok());
    CHECK_EQ(other.ram().size(), size_t(32768));  // original RAM buffer preserved

    // RTC state round trip
    Cartridge rtc_cart;
    std::vector<uint8_t> rtc_rom = make_rom(65536, 0x10, 0x00, 0x01, 0x02, "RTCSER");
    CHECK(rtc_cart.load(rtc_rom, &err));
    uint32_t fake_now = 1700000000u;
    rtc_cart.rtc().set_time_source([&fake_now]() { return fake_now; });
    rtc_cart.rtc().reset();
    rtc_cart.write_control(0x0000, 0x0A);
    fake_now += 90061;  // 1 day, 1 hour, 1 minute, 1 second
    rtc_cart.write_control(0x6000, 0x00);
    rtc_cart.write_control(0x6000, 0x01);
    StateIO rtc_out;
    rtc_cart.serialize(rtc_out);
    const std::vector<uint8_t> rtc_blob = rtc_out.take();

    Cartridge restored;
    CHECK(restored.load(rtc_rom, &err));
    uint32_t restore_now = 1800000000u;
    restored.rtc().set_time_source([&restore_now]() { return restore_now; });
    StateIO rtc_in = StateIO::reader(rtc_blob);
    restored.serialize(rtc_in);
    CHECK(rtc_in.ok());
    restored.write_control(0x0000, 0x0A);
    restored.write_control(0x4000, 0x08);
    CHECK_EQ(int(restored.read_ram(0xA000)), 1);  // seconds
    restored.write_control(0x4000, 0x09);
    CHECK_EQ(int(restored.read_ram(0xA000)), 1);  // minutes
    restored.write_control(0x4000, 0x0A);
    CHECK_EQ(int(restored.read_ram(0xA000)), 1);  // hours
    restored.write_control(0x4000, 0x0B);
    CHECK_EQ(int(restored.read_ram(0xA000)), 1);  // day low
    // Clock resumes from the saved time on the new time source
    restore_now += 10;
    restored.write_control(0x6000, 0x00);
    restored.write_control(0x6000, 0x01);
    restored.write_control(0x4000, 0x08);
    CHECK_EQ(int(restored.read_ram(0xA000)), 11);
}

// ---------------------------------------------------------------------------
// MBC2
// ---------------------------------------------------------------------------

GB_TEST(cart_mbc2) {
    Cartridge cart;
    std::string err;
    std::vector<uint8_t> rom = make_rom(131072, 0x06, 0x00, 0x02, 0x00, "MBC2");
    mark_banks(rom, 8);
    CHECK(cart.load(rom, &err));
    CHECK(cart.mapper() == Mapper::MBC2);
    CHECK(cart.has_ram());
    CHECK(cart.has_battery());
    CHECK_EQ(cart.ram().size(), size_t(512));  // built-in 512 x 4 bit RAM
    CHECK_EQ(cart.rom_banks(), size_t(8));
    CHECK_EQ(read_bank_marker(cart), uint16_t(1));

    // 0x0000-0x3FFF with A8 = 1 selects the 4-bit ROM bank (0 -> 1)
    cart.write_control(0x2100, 0x05);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(5));
    CHECK_EQ(read_bank_marker(cart), uint16_t(5));
    cart.write_control(0x2000, 0x00);  // A8 = 0 -> RAM enable register, not bank
    CHECK_EQ(cart.rom_bank_high(), uint16_t(5));
    cart.write_control(0x0000, 0x0A);  // RAM enable
    CHECK(cart.ram_enabled());
    cart.write_control(0x0100, 0x00);  // A8 = 1 -> bank 0 -> 1
    CHECK_EQ(cart.rom_bank_high(), uint16_t(1));
    // Only 4 bank bits are used; masked with the ROM size (8 banks -> 7)
    cart.write_control(0x3F00, 0xFF);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(7));
    CHECK_EQ(read_bank_marker(cart), uint16_t(7));

    // RAM: only the low nibble is stored, reads return 0xF0 | nibble
    cart.write_ram(0xA000, 0x5A);  // stores 0x0A
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFA);
    CHECK_EQ(int(cart.ram()[0]), 0x0A);
    cart.write_ram(0xA000, 0xF5);  // stores 0x05
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xF5);
    cart.write_ram(0xA001, 0xAB);
    CHECK_EQ(int(cart.read_ram(0xA001)), 0xFB);
    // 512-byte mirror: 0xA200 aliases 0xA000
    cart.write_ram(0xA200, 0x0C);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFC);

    // RAM disabled: reads 0xFF, writes ignored
    cart.write_control(0x0000, 0x00);
    CHECK(!cart.ram_enabled());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);
    cart.write_ram(0xA000, 0x00);
    CHECK_EQ(int(cart.ram()[0]), 0x0C);

    // Re-enable through any A8 = 0 address in 0x0000-0x3FFF (e.g. 0x0200)
    cart.write_control(0x0200, 0x0A);
    CHECK(cart.ram_enabled());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFC);

    // Type 0x05 (no battery) also works and has no RTC trailer
    std::vector<uint8_t> no_bat = make_rom(65536, 0x05, 0x00, 0x01, 0x00, "MBC2NB");
    CHECK(cart.load(no_bat, &err));
    CHECK(cart.mapper() == Mapper::MBC2);
    CHECK(!cart.has_battery());
    CHECK_EQ(cart.ram().size(), size_t(512));
    CHECK_EQ(cart.save_ram_size(), size_t(512));
    CHECK_EQ(cart.export_save_ram().size(), size_t(512));

    // Save RAM export/import round trip
    cart.write_control(0x0000, 0x0A);
    cart.write_ram(0xA000, 0x07);
    std::vector<uint8_t> blob = cart.export_save_ram();
    std::vector<uint8_t> modified = blob;
    modified[0] = 0x03;
    CHECK(cart.import_save_ram(modified));
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xF3);
    CHECK(!cart.import_save_ram(std::vector<uint8_t>(511, 0)));
    CHECK(!cart.import_save_ram(std::vector<uint8_t>(513, 0)));
}

// ---------------------------------------------------------------------------
// MBC3 RTC in the .sav file
// ---------------------------------------------------------------------------

GB_TEST(cart_mbc3_rtc_save_file) {
    Cartridge cart;
    std::string err;
    const std::vector<uint8_t> rom = make_rom(65536, 0x10, 0x00, 0x01, 0x02, "RTCLOCK");
    CHECK(cart.load(rom, &err));
    uint32_t fake_now = 1700000000u;
    cart.rtc().set_time_source([&fake_now]() { return fake_now; });
    cart.rtc().reset();
    cart.write_control(0x0000, 0x0A);
    cart.write_ram(0xA000, 0x42);
    // Set RTC 3d 02:03:05 (day 3, hours 2, minutes 3, seconds 5)
    cart.write_control(0x4000, 0x08);
    cart.write_ram(0xA000, 5);
    cart.write_control(0x4000, 0x09);
    cart.write_ram(0xA000, 3);
    cart.write_control(0x4000, 0x0A);
    cart.write_ram(0xA000, 2);
    cart.write_control(0x4000, 0x0B);
    cart.write_ram(0xA000, 3);
    cart.write_control(0x4000, 0x0C);
    cart.write_ram(0xA000, 0);
    const uint32_t expected_secs = 3u * 86400u + 2u * 3600u + 3u * 60u + 5u;
    CHECK_EQ(cart.rtc().live_seconds(), expected_secs);

    const size_t ram_size = 8192;
    CHECK_EQ(cart.ram().size(), ram_size);
    CHECK_EQ(cart.save_ram_size(), ram_size + 16);
    const std::vector<uint8_t> blob = cart.export_save_ram();
    CHECK_EQ(blob.size(), ram_size + 16);
    CHECK_EQ(int(blob[0]), 0x42);  // cartridge RAM first
    CHECK_EQ(int(blob[ram_size + 0]), 'R');
    CHECK_EQ(int(blob[ram_size + 1]), 'T');
    CHECK_EQ(int(blob[ram_size + 2]), 'C');
    CHECK_EQ(int(blob[ram_size + 3]), '1');
    CHECK_EQ(int(blob[ram_size + 4]), 1);  // trailer version
    CHECK_EQ(int(blob[ram_size + 5]), 0);  // flags: running, no carry
    const auto read_le32 = [&](size_t off) {
        return uint32_t(blob[off]) | (uint32_t(blob[off + 1]) << 8) |
               (uint32_t(blob[off + 2]) << 16) | (uint32_t(blob[off + 3]) << 24);
    };
    CHECK_EQ(read_le32(ram_size + 6), expected_secs);
    CHECK_EQ(read_le32(ram_size + 10), fake_now);

    // Loading later adds the host time that passed in between (no time jump).
    Cartridge restored;
    CHECK(restored.load(rom, &err));
    fake_now += 3600;
    restored.rtc().set_time_source([&fake_now]() { return fake_now; });
    CHECK(restored.import_save_ram(blob));
    CHECK_EQ(restored.rtc().live_seconds(), expected_secs + 3600);
    CHECK_EQ(int(restored.ram()[0]), 0x42);
    // Latched registers reflect the advanced time: 3d 03:03:05
    restored.write_control(0x0000, 0x0A);
    restored.write_control(0x4000, 0x0A);
    CHECK_EQ(int(restored.read_ram(0xA000)), 3);  // hours
    restored.write_control(0x4000, 0x08);
    CHECK_EQ(int(restored.read_ram(0xA000)), 5);  // seconds

    // A save timestamp in the future never moves the clock backwards.
    std::vector<uint8_t> future = blob;
    const uint32_t future_host = fake_now + 500;
    future[ram_size + 10] = static_cast<uint8_t>(future_host);
    future[ram_size + 11] = static_cast<uint8_t>(future_host >> 8);
    future[ram_size + 12] = static_cast<uint8_t>(future_host >> 16);
    future[ram_size + 13] = static_cast<uint8_t>(future_host >> 24);
    CHECK(restored.import_save_ram(future));
    CHECK_EQ(restored.rtc().live_seconds(), expected_secs);

    // Halted RTC: flagged in the trailer, host time does not advance it.
    const uint32_t cart_live = cart.rtc().live_seconds();
    cart.write_control(0x4000, 0x0C);
    cart.write_ram(0xA000, 0x40);  // halt
    std::vector<uint8_t> halted_blob = cart.export_save_ram();
    CHECK_EQ(int(halted_blob[ram_size + 5]) & 1, 1);
    CHECK_EQ(int(halted_blob[ram_size + 5]) & 2, 0);
    Cartridge halted_cart;
    CHECK(halted_cart.load(rom, &err));
    fake_now += 7200;
    halted_cart.rtc().set_time_source([&fake_now]() { return fake_now; });
    CHECK(halted_cart.import_save_ram(halted_blob));
    CHECK(halted_cart.rtc().halted());
    CHECK_EQ(halted_cart.rtc().live_seconds(), cart_live);

    // Wrap across the 512-day cycle sets the carry flag in the trailer.
    std::vector<uint8_t> wrap = blob;
    const uint32_t epoch = Rtc::kCycleSeconds;
    const uint32_t wrap_secs = epoch - 5;
    const uint32_t wrap_host = fake_now - (epoch + 10);
    wrap[ram_size + 6] = static_cast<uint8_t>(wrap_secs);
    wrap[ram_size + 7] = static_cast<uint8_t>(wrap_secs >> 8);
    wrap[ram_size + 8] = static_cast<uint8_t>(wrap_secs >> 16);
    wrap[ram_size + 9] = static_cast<uint8_t>(wrap_secs >> 24);
    wrap[ram_size + 10] = static_cast<uint8_t>(wrap_host);
    wrap[ram_size + 11] = static_cast<uint8_t>(wrap_host >> 8);
    wrap[ram_size + 12] = static_cast<uint8_t>(wrap_host >> 16);
    wrap[ram_size + 13] = static_cast<uint8_t>(wrap_host >> 24);
    CHECK(restored.import_save_ram(wrap));
    CHECK_EQ(restored.rtc().live_seconds(), 5u);
    CHECK(restored.rtc().carry());

    // Invalid trailers and wrong sizes are rejected without touching RAM.
    std::vector<uint8_t> bad_magic = blob;
    bad_magic[ram_size] = 'X';
    CHECK(!restored.import_save_ram(bad_magic));
    std::vector<uint8_t> bad_version = blob;
    bad_version[ram_size + 4] = 2;
    CHECK(!restored.import_save_ram(bad_version));
    CHECK(!restored.import_save_ram(std::vector<uint8_t>(ram_size, 0)));
    CHECK(!restored.import_save_ram(std::vector<uint8_t>(ram_size + 15, 0)));
    CHECK_EQ(int(restored.ram()[0]), 0x42);  // untouched after rejected imports

    // MBC3 without RTC stays a plain RAM-only save file.
    Cartridge plain;
    CHECK(plain.load(make_rom(65536, 0x13, 0x00, 0x01, 0x03, "NORTC"), &err));
    CHECK(plain.has_ram());
    CHECK(!plain.has_rtc());
    CHECK_EQ(plain.save_ram_size(), size_t(32768));
    CHECK_EQ(plain.export_save_ram().size(), size_t(32768));

    // RTC-only cartridge (type 0x0F, no RAM) saves just the 16-byte trailer.
    Cartridge rtc_only;
    CHECK(rtc_only.load(make_rom(65536, 0x0F, 0x00, 0x01, 0x00, "RTCPURE"), &err));
    CHECK(rtc_only.has_rtc());
    CHECK(!rtc_only.has_ram());
    CHECK_EQ(rtc_only.save_ram_size(), size_t(16));
    std::vector<uint8_t> rtc_blob = rtc_only.export_save_ram();
    CHECK_EQ(rtc_blob.size(), size_t(16));
    CHECK_EQ(int(rtc_blob[0]), 'R');
    CHECK(rtc_only.import_save_ram(rtc_blob));
    CHECK(!rtc_only.import_save_ram(std::vector<uint8_t>(0, 0)));
}
