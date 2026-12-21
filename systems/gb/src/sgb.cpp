#include "polycore/gb/sgb.hpp"

#include <cstring>

namespace polycore::gb {

namespace {

constexpr int kAttrWidth = 20;
constexpr int kAttrHeight = 18;

uint16_t read_le16(const uint8_t* p) {
    return uint16_t(p[0] | (uint16_t(p[1]) << 8));
}

}  // namespace

Sgb::Sgb() { reset(); }

void Sgb::reset() {
    ready_for_write_ = false;
    ready_for_stop_ = false;
    write_index_ = 0;
    std::memset(command_, 0, sizeof(command_));
    std::memset(received_header_, 0, sizeof(received_header_));
    active_ = false;
    disabled_ = false;
    header_ok_ = false;
    packets_received_ = 0;
    std::memset(palettes_, 0, sizeof(palettes_));
    std::memset(attributes_, 0, sizeof(attributes_));
    mask_mode_ = 0;
    sound_a_ = sound_b_ = sound_attr_ = sound_music_ = 0;
    last_command_ = 0;
    accepted_commands_ = 0;
    ignored_commands_ = 0;
}

void Sgb::write_joyp(uint8_t old_joyp, uint8_t value, bool boot_phase) {
    if (disabled_) return;
    // Header packets are only heard while the boot ROM is mapped; regular
    // commands require a successful handshake first.
    if (!active_ && !boot_phase) return;

    const uint8_t old = uint8_t((old_joyp >> 4) & 3);
    const uint8_t now = uint8_t((value >> 4) & 3);

    const uint8_t length = uint8_t(command_[0] & 7);
    uint16_t command_size = uint16_t((length ? length : 1) * kPacketBits);
    if ((command_[0] & 0xF1) == 0xF1) command_size = kPacketBits;

    switch (now) {
        case 3:
            if (old == 0) {
                ready_for_write_ = true;
                break;
            }
            if (old == 1 || old == 2) {
                if (!ready_for_write_) break;
                if (ready_for_stop_) {
                    if (write_index_ == command_size) {
                        command_ready(boot_phase);
                        write_index_ = 0;
                        std::memset(command_, 0, sizeof(command_));
                    }
                    ready_for_write_ = false;
                    ready_for_stop_ = false;
                } else if (write_index_ < sizeof(command_) * 8) {
                    // SameBoy wiring: P14 low/P15 high (select = 1) sends 1,
                    // P14 high/P15 low (select = 2) sends 0. Bits are LSB first.
                    if (old == 1) {
                        command_[write_index_ / 8] |= uint8_t(1u << (write_index_ & 7));
                    }
                    ++write_index_;
                    if ((write_index_ & (kPacketBits - 1)) == 0) ready_for_stop_ = true;
                }
                break;
            }
            break;
        case 1:  // pending 1 bit, committed on the next idle (3) write
        case 2:  // pending 0 bit
            break;
        case 0:
            // Both lines low: reset pulse. Keeps a partial multi-packet
            // command intact at an exact packet boundary.
            ready_for_write_ = false;
            if ((write_index_ & (kPacketBits - 1)) != 0 || write_index_ == 0 || ready_for_stop_) {
                write_index_ = 0;
                std::memset(command_, 0, sizeof(command_));
                ready_for_stop_ = false;
            }
            break;
        default:
            break;
    }
}

void Sgb::command_ready(bool boot_phase) {
    const uint8_t header = command_[0];
    // Count physical 16-byte packets: header packets and single-packet
    // commands are 1, a multi-packet command contributes all its packets.
    const int packets = ((header & 0xF1) == 0xF1) ? 1 : ((header & 7) ? (header & 7) : 1);
    packets_received_ += uint32_t(packets);

    // Header commands: 0b1111xxx1 (F1/F3/F5/F7/F9/FB/FD/FF)
    if ((header & 0xF1) == 0xF1) {
        if (!boot_phase) return;
        uint8_t sum = 0;
        for (int i = 2; i < 16; ++i) sum = uint8_t(sum + command_[i]);
        if (sum != command_[1]) {
            disabled_ = true;
            ++ignored_commands_;
            return;
        }
        const unsigned index = (header >> 1) & 7;
        if (index > 5) return;
        std::memcpy(received_header_ + index * 14, command_ + 2, 14);
        if (header == 0xFB) {
            // SGB flag (0x146 == 0x03) and old licensee (0x14B == 0x33).
            if (received_header_[0x42] != 3 || received_header_[0x47] != 0x33) {
                disabled_ = true;
                ++ignored_commands_;
                return;
            }
            active_ = true;
            header_ok_ = true;
        }
        return;
    }

    if (!active_) return;
    const uint8_t length = uint8_t(header & 7);
    if (length == 0) {
        ++ignored_commands_;
        return;
    }
    execute_command(header, length * kPacketBytes);
}

void Sgb::execute_command(uint8_t header, int total_bytes) {
    const uint8_t cmd = uint8_t(header >> 3);
    const int payload_len = total_bytes - 1;
    const uint8_t* data = command_ + 1;
    last_command_ = cmd;

    switch (cmd) {
        case 0x00:  // PAL01
            palette_command(0, 1);
            ++accepted_commands_;
            break;
        case 0x01:  // PAL23
            palette_command(2, 3);
            ++accepted_commands_;
            break;
        case 0x02:  // PAL03
            palette_command(0, 3);
            ++accepted_commands_;
            break;
        case 0x03:  // PAL12
            palette_command(1, 2);
            ++accepted_commands_;
            break;
        case 0x04:  // ATTR_BLK
            attr_blk(data, payload_len);
            ++accepted_commands_;
            break;
        case 0x05:  // ATTR_LIN
            attr_lin(data, payload_len);
            ++accepted_commands_;
            break;
        case 0x06:  // ATTR_DIV
            attr_div(data, payload_len);
            ++accepted_commands_;
            break;
        case 0x07:  // ATTR_CHR
            attr_chr(data, payload_len);
            ++accepted_commands_;
            break;
        case 0x08:  // SOUND (muted; registers are stored and acknowledged)
            if (payload_len >= 4) {
                sound_a_ = data[0];
                sound_b_ = data[1];
                sound_attr_ = data[2];
                sound_music_ = data[3];
            }
            ++accepted_commands_;
            break;
        case 0x17:  // MASK_EN
            if (payload_len >= 1) mask_mode_ = uint8_t(data[0] & 3);
            ++accepted_commands_;
            break;
        default:
            ++ignored_commands_;
            break;
    }
}

void Sgb::palette_command(int first, int second) {
    // Data layout: color 0 (both palettes, shared), palette A colors 1-3,
    // palette B colors 1-3; 16-bit BGR555 little-endian.
    const uint8_t* d = command_ + 1;
    const uint16_t color0 = read_le16(d);
    for (int p = 0; p < 4; ++p) palettes_[p][0] = color0;
    if (first >= 0 && first < 4) {
        for (int i = 0; i < 3; ++i) palettes_[first][i + 1] = read_le16(d + 2 + i * 2);
    }
    if (second >= 0 && second < 4) {
        for (int i = 0; i < 3; ++i) palettes_[second][i + 1] = read_le16(d + 8 + i * 2);
    }
}

void Sgb::attr_blk(const uint8_t* data, int len) {
    if (len < 1) return;
    const int count = data[0];
    if (count > 0x12) return;
    if (1 + count * 6 > len) return;
    for (int i = 0; i < count; ++i) {
        const uint8_t* d = data + 1 + i * 6;
        const uint8_t control = d[0];
        const uint8_t palettes = d[1];
        bool inside = (control & 1) != 0;
        bool middle = (control & 2) != 0;
        bool outside = (control & 4) != 0;
        uint8_t inside_palette = palettes & 3;
        uint8_t middle_palette = (palettes >> 2) & 3;
        uint8_t outside_palette = (palettes >> 4) & 3;
        if (inside && !middle && !outside) {
            middle = true;
            middle_palette = inside_palette;
        } else if (outside && !middle && !inside) {
            middle = true;
            middle_palette = outside_palette;
        }
        const int left = d[2] & 0x1F;
        const int top = d[3] & 0x1F;
        const int right = d[4] & 0x1F;
        const int bottom = d[5] & 0x1F;
        for (int y = 0; y < kAttrHeight; ++y) {
            for (int x = 0; x < kAttrWidth; ++x) {
                if (x < left || x > right || y < top || y > bottom) {
                    if (outside) attributes_[x + kAttrWidth * y] = outside_palette;
                } else if (x > left && x < right && y > top && y < bottom) {
                    if (inside) attributes_[x + kAttrWidth * y] = inside_palette;
                } else if (middle) {
                    attributes_[x + kAttrWidth * y] = middle_palette;
                }
            }
        }
    }
}

void Sgb::attr_lin(const uint8_t* data, int len) {
    if (len < 1) return;
    int count = data[0];
    if (count > len - 1) count = len - 1;
    for (int i = 0; i < count; ++i) {
        const uint8_t d = data[1 + i];
        const bool horizontal = (d & 0x80) != 0;
        const uint8_t palette = uint8_t((d >> 5) & 3);
        const int line = d & 0x1F;
        if (horizontal) {
            if (line >= kAttrHeight) continue;
            for (int x = 0; x < kAttrWidth; ++x) {
                attributes_[x + kAttrWidth * line] = palette;
            }
        } else {
            if (line >= kAttrWidth) continue;
            for (int y = 0; y < kAttrHeight; ++y) {
                attributes_[line + kAttrWidth * y] = palette;
            }
        }
    }
}

void Sgb::attr_div(const uint8_t* data, int len) {
    if (len < 2) return;
    const uint8_t attr = data[0];
    const uint8_t high_palette = attr & 3;         // below/right of the line
    const uint8_t low_palette = (attr >> 2) & 3;   // above/left of the line
    const uint8_t middle_palette = (attr >> 4) & 3;
    const bool horizontal = (attr & 0x40) != 0;
    const int line = data[1] & 0x1F;
    for (int y = 0; y < kAttrHeight; ++y) {
        for (int x = 0; x < kAttrWidth; ++x) {
            const int axis = horizontal ? y : x;
            uint8_t pal;
            if (axis < line) pal = low_palette;
            else if (axis == line) pal = middle_palette;
            else pal = high_palette;
            attributes_[x + kAttrWidth * y] = pal;
        }
    }
}

void Sgb::attr_chr(const uint8_t* data, int len) {
    if (len < 5) return;
    int x = data[0];
    int y = data[1];
    if (x >= kAttrWidth || y >= kAttrHeight) return;
    int count = int(read_le16(data + 2));
    const bool vertical = data[4] != 0;
    const int available_sets = (len - 5) * 4;
    if (count > available_sets) count = available_sets;
    const uint8_t* sets = data + 5;
    for (int i = 0; i < count; ++i) {
        const uint8_t palette = uint8_t((sets[i / 4] >> (((~i) & 3) << 1)) & 3);
        attributes_[x + kAttrWidth * y] = palette;
        if (vertical) {
            ++y;
            if (y == kAttrHeight) {
                ++x;
                y = 0;
                if (x == kAttrWidth) break;
            }
        } else {
            ++x;
            if (x == kAttrWidth) {
                ++y;
                x = 0;
                if (y == kAttrHeight) break;
            }
        }
    }
}

uint16_t Sgb::palette_color(int palette, int color) const {
    if (palette < 0 || palette >= 4 || color < 0 || color >= 4) return 0;
    return palettes_[palette][color];
}

uint8_t Sgb::attribute_tile(int tx, int ty) const {
    if (tx < 0 || tx >= kAttrWidth || ty < 0 || ty >= kAttrHeight) return 0;
    return uint8_t(attributes_[tx + kAttrWidth * ty] & 3);
}

uint8_t Sgb::attribute_pixel(int x, int y) const {
    if (x < 0 || x >= 160 || y < 0 || y >= 144) return 0;
    return attribute_tile(x / 8, y / 8);
}

uint32_t Sgb::sgb_color_to_argb(uint16_t bgr555) {
    const uint32_t r = bgr555 & 0x1F;
    const uint32_t g = (bgr555 >> 5) & 0x1F;
    const uint32_t b = (bgr555 >> 10) & 0x1F;
    auto expand = [](uint32_t v) { return (v << 3) | (v >> 2); };
    return 0xFF000000u | (expand(r) << 16) | (expand(g) << 8) | expand(b);
}

void Sgb::compose_frame(const uint8_t* shades, uint32_t* out) const {
    for (int y = 0; y < 144; ++y) {
        const int ty = (y / 8) * kAttrWidth;
        for (int x = 0; x < 160; ++x) {
            const uint8_t attr = uint8_t(attributes_[ty + (x / 8)] & 3);
            const uint8_t shade = uint8_t(shades[y * 160 + x] & 3);
            out[y * 160 + x] = sgb_color_to_argb(palettes_[attr][shade]);
        }
    }
}

uint32_t Sgb::color0_argb() const { return sgb_color_to_argb(palettes_[0][0]); }

void Sgb::serialize(StateIO& s) {
    s.boolean(ready_for_write_);
    s.boolean(ready_for_stop_);
    s.value(write_index_);
    s.raw(command_, sizeof(command_));
    s.raw(received_header_, sizeof(received_header_));
    s.boolean(active_);
    s.boolean(disabled_);
    s.boolean(header_ok_);
    s.value(packets_received_);
    s.raw(palettes_, sizeof(palettes_));
    s.raw(attributes_, sizeof(attributes_));
    s.value(mask_mode_);
    s.value(sound_a_);
    s.value(sound_b_);
    s.value(sound_attr_);
    s.value(sound_music_);
    s.value(last_command_);
    s.value(accepted_commands_);
    s.value(ignored_commands_);
}

}  // namespace polycore::gb
