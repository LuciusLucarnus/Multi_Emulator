#pragma once

#include <cstdint>

#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Super Game Boy (SGB) host side: the SNES-side receiver that watches the
// Game Boy's JOYP (P1) register, decodes SGB packets (bit-banged by the boot
// ROM / game code) and keeps the SGB colour state: 4 palettes, the 20x18
// tile attribute map, MASK_EN mode and the (muted) SOUND registers.
//
// SGB detection uses the real boot-ROM path: header packets F1/F3/F5/F7/F9/FB
// are only accepted while a DMG boot ROM is mapped. The boot ROM must send
// the cartridge header; no SGB firmware is bundled. Without a boot ROM no
// SGB commands are accepted.
class Sgb {
public:
    static constexpr int kMaxPackets = 7;
    static constexpr int kPacketBits = 128;
    static constexpr int kPacketBytes = 16;
    static constexpr int kMaxCommandBytes = kMaxPackets * kPacketBytes;  // 112

    Sgb();
    void reset();

    // One JOYP (FF00) write. `old_joyp` is the P1 value read before the write
    // (select bits 4-5), `value` is the written byte. `boot_phase` is true
    // while the DMG boot ROM is still mapped (header handshake window).
    void write_joyp(uint8_t old_joyp, uint8_t value, bool boot_phase);

    bool active() const { return active_; }
    bool commands_disabled() const { return disabled_; }
    bool header_ok() const { return header_ok_; }
    uint32_t packets_received() const { return packets_received_; }
    uint32_t accepted_commands() const { return accepted_commands_; }
    uint32_t ignored_commands() const { return ignored_commands_; }
    uint8_t last_command() const { return last_command_; }

    // Palettes: 4 palettes x 4 colours, raw SNES BGR555 values.
    uint16_t palette_color(int palette, int color) const;
    uint8_t attribute_tile(int tx, int ty) const;
    uint8_t attribute_pixel(int x, int y) const;
    uint8_t mask_mode() const { return mask_mode_; }
    uint8_t sound_a() const { return sound_a_; }
    uint8_t sound_b() const { return sound_b_; }
    uint8_t sound_attr() const { return sound_attr_; }
    uint8_t sound_music() const { return sound_music_; }

    // Colours the DMG frame according to the attribute map and palettes
    // (MASK_EN disabled mode). `shades` is 160*144 2-bit DMG shades,
    // `out` is 160*144 pixels in 0xAARRGGBB.
    void compose_frame(const uint8_t* shades, uint32_t* out) const;
    uint32_t color0_argb() const;
    static uint32_t sgb_color_to_argb(uint16_t bgr555);

    void serialize(StateIO& s);

private:
    // Packet receiver
    bool ready_for_write_ = false;
    bool ready_for_stop_ = false;
    uint16_t write_index_ = 0;  // bits
    uint8_t command_[kMaxCommandBytes] = {};
    uint8_t received_header_[0x54] = {};

    bool active_ = false;
    bool disabled_ = false;
    bool header_ok_ = false;
    uint32_t packets_received_ = 0;

    // Host colour state
    uint16_t palettes_[4][4] = {};
    uint8_t attributes_[20 * 18] = {};
    uint8_t mask_mode_ = 0;
    uint8_t sound_a_ = 0;
    uint8_t sound_b_ = 0;
    uint8_t sound_attr_ = 0;
    uint8_t sound_music_ = 0;
    uint8_t last_command_ = 0;
    uint32_t accepted_commands_ = 0;
    uint32_t ignored_commands_ = 0;

    void command_ready(bool boot_phase);
    void execute_command(uint8_t header, int total_bytes);
    void palette_command(int first, int second);
    void attr_blk(const uint8_t* data, int len);
    void attr_lin(const uint8_t* data, int len);
    void attr_div(const uint8_t* data, int len);
    void attr_chr(const uint8_t* data, int len);
};

}  // namespace polycore::gb
