#include "polycore/gb/sgb.hpp"

#include <algorithm>
#include <cstring>

namespace polycore::gb {

namespace {

constexpr int kAttrWidth = 20;
constexpr int kAttrHeight = 18;
constexpr uint32_t kBaseClock = 4194304;
constexpr uint32_t kSampleRate = 44100;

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
    rejected_commands_ = 0;
    last_error_ = Error::None;
    last_sound_event_ = SoundEvent{};
    sound_event_count_ = 0;
    reset_extended_state();
}

void Sgb::reset_extended_state() {
    std::memset(system_palettes_, 0, sizeof(system_palettes_));
    std::memset(atf_data_, 0, sizeof(atf_data_));
    std::memset(chr_data_, 0, sizeof(chr_data_));
    reset_round22_extensions();
    reset_round23_state();
    std::memset(pct_data_, 0, sizeof(pct_data_));
    std::memset(sou_data_, 0, sizeof(sou_data_));
    std::memset(data_trn_data_, 0, sizeof(data_trn_data_));
    data_trn_address_ = 0;
    attr_control_ = 0;
    test_mode_ = 0;
    icon_disable_ = 0;
    palette_priority_ = 0;
    multiplayer_players_ = 1;
    active_player_ = 0;
    std::memset(player_buttons_, 0, sizeof(player_buttons_));
    data_snd_count_ = 0;
    data_snd_address_ = 0;
    std::memset(data_snd_data_, 0, sizeof(data_snd_data_));
    obj_trn_control_ = 0;
    std::memset(obj_trn_palette_ids_, 0, sizeof(obj_trn_palette_ids_));
    jump_pc_ = jump_nmi_ = jump_count_ = 0;
    pal_trn_count_ = attr_trn_count_ = chr_trn_count_ = 0;
    pct_trn_count_ = sou_trn_count_ = data_trn_count_ = 0;
    chr_transfer_mask_ = 0;
    border_valid_ = 0;
    for (SoundUnit& u : sound_units_) u = SoundUnit{};
    sound_sample_acc_ = 0;
    reset_round48_state();
}

void Sgb::reset_round48_state() {
    rejected_commands_ = 0;
    last_error_ = Error::None;
    last_sound_event_ = SoundEvent{};
    sound_event_count_ = 0;
}

void Sgb::enable_without_boot() {
    active_ = true;
    header_ok_ = false;
    disabled_ = false;
}

void Sgb::write_joyp(uint8_t old_joyp, uint8_t value, bool boot_phase) {
    if (disabled_) return;

    // Multiplayer: P15 low -> high advances to the next joypad.
    if (active_ && multiplayer_players_ > 1 && (old_joyp & 0x20) == 0 &&
        (value & 0x20) != 0) {
        active_player_ = uint8_t((active_player_ + 1) % multiplayer_players_);
    }

    // Header packets are only heard while the boot ROM is mapped; regular
    // commands require a successful handshake (or the explicit user switch).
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
            ++rejected_commands_;
            last_error_ = Error::HeaderChecksum;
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
                ++rejected_commands_;
                last_error_ = Error::HeaderField;
                return;
            }
            active_ = true;
            header_ok_ = true;
        }
        return;
    }

    if (!active_) return;
    if (icon_disable_ & 0x04) {
        // ICON_EN bit 2 suppresses all further packets/commands.
        ++ignored_commands_;
        return;
    }
    const uint8_t length = uint8_t(header & 7);
    if (length == 0) {
        ++ignored_commands_;
        return;
    }
    execute_command(header, length * kPacketBytes);
}

bool Sgb::validate_command(uint8_t cmd, int length, int payload_len,
                           uint8_t& error_out) const {
    auto fail = [&](Error e) {
        error_out = uint8_t(e);
        return false;
    };
    switch (cmd) {
        case 0x00: case 0x01: case 0x02: case 0x03:  // PAL01/23/03/12
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 12) return fail(Error::InvalidPayload);
            return true;
        case 0x04: {  // ATTR_BLK
            if (length < 1 || length > 7) return fail(Error::WrongLength);
            if (payload_len < 1) return fail(Error::InvalidPayload);
            const int count = command_[1];
            if (count < 1 || count > 0x12) return fail(Error::InvalidPayload);
            if (payload_len < 1 + count * 6) return fail(Error::InvalidPayload);
            return true;
        }
        case 0x05: {  // ATTR_LIN
            if (length < 1 || length > 7) return fail(Error::WrongLength);
            if (payload_len < 1) return fail(Error::InvalidPayload);
            const int count = command_[1];
            if (count < 1 || count > 0x6E) return fail(Error::InvalidPayload);
            if (payload_len < 1 + count) return fail(Error::InvalidPayload);
            return true;
        }
        case 0x06:  // ATTR_DIV
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 2) return fail(Error::InvalidPayload);
            return true;
        case 0x07: {  // ATTR_CHR
            if (length < 1 || length > 6) return fail(Error::WrongLength);
            if (payload_len < 5) return fail(Error::InvalidPayload);
            const int count = int(read_le16(command_ + 3));
            if (count < 1 || count > 360) return fail(Error::InvalidPayload);
            if (payload_len < 5 + (count + 3) / 4) return fail(Error::InvalidPayload);
            return true;
        }
        case 0x08:  // SOUND
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 4) return fail(Error::InvalidPayload);
            return true;
        case 0x09:  // SOU_TRN
            if (length != 1) return fail(Error::WrongLength);
            return true;
        case 0x0A:  // PAL_SET
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 9) return fail(Error::InvalidPayload);
            return true;
        case 0x0B:  // PAL_TRN
        case 0x15:  // ATTR_TRN
        case 0x14:  // PCT_TRN
            if (length != 1) return fail(Error::WrongLength);
            return true;
        case 0x0C: case 0x0D: case 0x0E:  // ATRC_EN/TEST_EN/ICON_EN
        case 0x16: case 0x17: case 0x19:  // ATTR_SET/MASK_EN/PAL_PRI
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 1) return fail(Error::InvalidPayload);
            return true;
        case 0x0F:  // DATA_SND
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 4) return fail(Error::InvalidPayload);
            return true;
        case 0x10:  // DATA_TRN
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 3) return fail(Error::InvalidPayload);
            return true;
        case 0x11:  // MLT_REQ
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 1) return fail(Error::InvalidPayload);
            return true;
        case 0x12:  // JUMP
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 6) return fail(Error::InvalidPayload);
            return true;
        case 0x13:  // CHR_TRN
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 1) return fail(Error::InvalidPayload);
            return true;
        case 0x18:  // OBJ_TRN
            if (length != 1) return fail(Error::WrongLength);
            if (payload_len < 1) return fail(Error::InvalidPayload);
            return true;
        default:
            return fail(Error::UnknownCommand);
    }
}

void Sgb::reject(Error error) {
    ++ignored_commands_;
    ++rejected_commands_;
    last_error_ = error;
}

void Sgb::execute_command(uint8_t header, int total_bytes) {
    const uint8_t cmd = uint8_t(header >> 3);
    const int payload_len = total_bytes - 1;
    const uint8_t* data = command_ + 1;
    last_command_ = cmd;
    uint8_t error_code = 0;
    if (!validate_command(cmd, header & 7, payload_len, error_code)) {
        reject(static_cast<Error>(error_code));
        return;
    }
    last_error_ = Error::None;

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
        case 0x08:  // SOUND: capture packet and emit an event
            sound_a_ = data[0];
            sound_b_ = data[1];
            sound_attr_ = data[2];
            sound_music_ = data[3];
            last_sound_event_ = SoundEvent{sound_a_, sound_b_, sound_attr_,
                                           sound_music_, ++sound_event_count_};
            if (sound_callback_) sound_callback_(last_sound_event_);
            update_sound_state();
            ++accepted_commands_;
            break;
        case 0x09:  // SOU_TRN (4 KiB VRAM transfer to the SNES sound CPU)
            copy_vram(sou_data_, 0, sizeof(sou_data_));
            ++sou_trn_count_;
            ++accepted_commands_;
            break;
        case 0x0A: {  // PAL_SET
            for (int p = 0; p < 4; ++p) {
                const uint16_t id = uint16_t(read_le16(data + p * 2) & 0x1FF);
                for (int c = 0; c < 4; ++c) {
                    palettes_[p][c] = system_palettes_[id][c];
                }
            }
            // Pan Docs: the flags are one byte at data[8] (bit 7 cancel mask,
            // bit 6 apply attribute file, bits 5-0 file number).
            const uint8_t flags = data[8];
            if (flags & 0x40) mask_mode_ = 0;
            if (flags & 0x80) {
                const int atf = flags & 0x3F;
                if (atf < kAttrFiles) apply_atf(atf);
            }
            ++accepted_commands_;
            break;
        }
        case 0x0B: {  // PAL_TRN: 512 system palettes from VRAM 0x8000-0x8FFF
            uint8_t raw[4096];
            copy_vram(raw, 0, sizeof(raw));
            for (int p = 0; p < kSystemPalettes; ++p) {
                for (int c = 0; c < 4; ++c) {
                    system_palettes_[p][c] =
                        uint16_t(read_le16(raw + (p * 4 + c) * 2) & 0x7FFF);
                }
            }
            ++pal_trn_count_;
            ++accepted_commands_;
            break;
        }
        case 0x0C:  // ATRC_EN
            if (payload_len >= 1) attr_control_ = uint8_t(data[0] & 1);
            ++accepted_commands_;
            break;
        case 0x0D:  // TEST_EN
            if (payload_len >= 1) test_mode_ = uint8_t(data[0] & 1);
            ++accepted_commands_;
            break;
        case 0x0E:  // ICON_EN
            if (payload_len >= 1) icon_disable_ = uint8_t(data[0] & 7);
            ++accepted_commands_;
            break;
        case 0x0F: {  // DATA_SND
            if (payload_len >= 4) {
                data_snd_address_ = uint32_t(data[0]) | (uint32_t(data[1]) << 8) |
                                    (uint32_t(data[2]) << 16);
                int count = data[3];
                if (count > 11) count = 11;
                const int avail = payload_len - 4;
                if (count > avail) count = avail;
                data_snd_count_ = uint8_t(count);
                for (int i = 0; i < count; ++i) data_snd_data_[i] = data[4 + i];
            }
            ++accepted_commands_;
            break;
        }
        case 0x10:  // DATA_TRN
            if (payload_len >= 3) {
                data_trn_address_ = uint32_t(data[0]) | (uint32_t(data[1]) << 8) |
                                    (uint32_t(data[2]) << 16);
                copy_vram(data_trn_data_, 0, sizeof(data_trn_data_));
                ++data_trn_count_;
            }
            ++accepted_commands_;
            break;
        case 0x11: {  // MLT_REQ
            const uint8_t control = data[0];
            uint8_t players = 1;
            if (control & 1) players = (control & 2) ? 4 : 2;
            if (players > 1 && players == multiplayer_players_) {
                // A second request for the same player count is a protocol
                // error; the existing multiplayer state stays unchanged.
                reject(Error::DuplicateMultiRequest);
                return;
            }
            if (players != multiplayer_players_) active_player_ = 0;
            multiplayer_players_ = players;
            if (active_player_ >= multiplayer_players_) active_player_ = 0;
            ++accepted_commands_;
            break;
        }
        case 0x12:  // JUMP
            if (payload_len >= 6) {
                jump_pc_ = uint32_t(data[0]) | (uint32_t(data[1]) << 8) |
                           (uint32_t(data[2]) << 16);
                jump_nmi_ = uint32_t(data[3]) | (uint32_t(data[4]) << 8) |
                            (uint32_t(data[5]) << 16);
                ++jump_count_;
            }
            ++accepted_commands_;
            break;
        case 0x13:  // CHR_TRN (bit 0: half, bit 1: OBJ tile set)
            if (payload_len >= 1) {
                const int half = data[0] & 1;
                if (data[0] & 2) {
                    copy_vram(obj_chr_data_[half], 0, sizeof(obj_chr_data_[half]));
                    chr_obj_mask_ = uint8_t(chr_obj_mask_ | (1u << half));
                } else {
                    copy_vram(chr_data_[half], 0, sizeof(chr_data_[half]));
                    chr_transfer_mask_ = uint8_t(chr_transfer_mask_ | (1u << half));
                }
                ++chr_trn_count_;
            }
            ++accepted_commands_;
            break;
        case 0x14:  // PCT_TRN
            copy_vram(pct_data_, 0, sizeof(pct_data_));
            border_valid_ = 1;
            ++pct_trn_count_;
            ++accepted_commands_;
            break;
        case 0x15: {  // ATTR_TRN: 45 attribute files (90 bytes each)
            uint8_t raw[4096];
            copy_vram(raw, 0, sizeof(raw));
            std::memcpy(atf_data_, raw, sizeof(atf_data_));
            ++attr_trn_count_;
            ++accepted_commands_;
            break;
        }
        case 0x16:  // ATTR_SET
            if (payload_len >= 1) {
                const int file = data[0] & 0x3F;
                if (file < kAttrFiles) apply_atf(file);
                if (data[0] & 0x40) mask_mode_ = 0;
            }
            ++accepted_commands_;
            break;
        case 0x17:  // MASK_EN
            if (payload_len >= 1) mask_mode_ = uint8_t(data[0] & 3);
            ++accepted_commands_;
            break;
        case 0x18:  // OBJ_TRN (prototype): only bits 0-1 are defined
            if (payload_len >= 1) {
                obj_trn_control_ = uint8_t(data[0] & 0x03);
                if (!(obj_trn_control_ & 0x01)) obj_oam_valid_ = false;
            }
            // Palette definitions are ignored unless the change-colour bit is set.
            if ((obj_trn_control_ & 0x02) && payload_len >= 9) {
                for (int i = 0; i < 4; ++i) {
                    obj_trn_palette_ids_[i] = uint16_t(read_le16(data + 1 + i * 2) & 0x1FF);
                }
            }
            ++accepted_commands_;
            break;
        case 0x19:  // PAL_PRI
            if (payload_len >= 1) palette_priority_ = uint8_t(data[0] & 1);
            ++accepted_commands_;
            break;
        default:
            reject(Error::UnknownCommand);
            break;
    }
}

void Sgb::copy_vram(uint8_t* dest, size_t offset, size_t bytes) {
    if (vram_source_) {
        std::memcpy(dest, vram_source_ + offset, bytes);
    } else {
        std::memset(dest, 0, bytes);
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

void Sgb::apply_atf(int index) {
    if (index < 0 || index >= kAttrFiles) return;
    for (int y = 0; y < kAttrHeight; ++y) {
        for (int x = 0; x < kAttrWidth; ++x) {
            const uint8_t byte = atf_data_[index][y * 5 + x / 4];
            const int shift = (3 - (x & 3)) * 2;
            attributes_[x + kAttrWidth * y] = uint8_t((byte >> shift) & 3);
        }
    }
}

void Sgb::update_sound_state() {
    const uint8_t a_vol = uint8_t((sound_attr_ >> 2) & 3);
    const uint8_t b_vol = uint8_t((sound_attr_ >> 6) & 3);
    const uint8_t a_pitch = uint8_t(sound_attr_ & 3);
    const uint8_t b_pitch = uint8_t((sound_attr_ >> 4) & 3);
    const bool mute = (a_vol == 3);
    const uint8_t vol_levels[3] = {0, 1, 2};  // 0 loud, 1 medium, 2 low
    const int amps[3] = {2600, 1700, 900};
    static const uint32_t kPitchNum[4] = {2, 3, 4, 6};  // /4 => 0.5..1.5
    auto setup = [&](int index, uint8_t code, uint8_t vol, uint8_t pitch,
                     uint32_t detune_num, uint32_t detune_den, bool decay) {
        SoundUnit& u = sound_units_[index];
        u = SoundUnit{};
        if (mute || code == 0 || code == 0x80 || vol == 3) return;
        const uint32_t base = 150u + uint32_t(code & 0x3F) * 12u;
        uint32_t freq = base * kPitchNum[pitch & 3] * detune_num /
                        (4u * detune_den);
        if (freq < 40u) freq = 40u;
        if (freq > 12000u) freq = 12000u;
        u.active = 1;
        u.duty = uint8_t((code ^ (index * 2)) & 3);
        u.phase = 0;
        u.phase_step = (freq * 65536u) / kSampleRate;
        u.amp = amps[vol_levels[vol & 3]];
        if (decay) {
            u.amp_step = u.amp > 16000 ? u.amp / 16000 : 1;
            u.decay_left = 16000;  // ~0.36 s decrescendo
        }
    };
    // A: two voices, decrescendo; B: two voices, sustaining.
    setup(0, sound_a_, a_vol, a_pitch, 1, 1, true);
    setup(1, sound_a_, a_vol, a_pitch, 3, 2, true);
    setup(2, sound_b_, b_vol, b_pitch, 3, 4, false);
    setup(3, sound_b_, b_vol, b_pitch, 1, 1, false);
}

int Sgb::sound_active_units() const {
    int n = 0;
    for (const SoundUnit& u : sound_units_) n += u.active ? 1 : 0;
    return n;
}

int Sgb::sound_unit_amplitude(int unit) const {
    if (unit < 0 || unit >= kSoundUnits) return 0;
    return sound_units_[unit].active ? int(sound_units_[unit].amp) : 0;
}

void Sgb::mix_audio(int base_cycles, std::vector<int16_t>& samples, size_t start_index) {
    // Track the SGB clock for save-state compatibility, but align the actual
    // mix with the stereo samples the APU appended since start_index: both
    // run at 44.1 kHz, and generating per available APU sample avoids any
    // phase drift between the two accumulators when ticked in small steps.
    sound_sample_acc_ += uint32_t(base_cycles) * kSampleRate;
    if (sound_sample_acc_ >= kBaseClock) sound_sample_acc_ %= kBaseClock;
    bool any = false;
    for (const SoundUnit& u : sound_units_) {
        if (u.active) {
            any = true;
            break;
        }
    }
    if (!any || samples.size() <= start_index) return;
    static const uint8_t kDuty[4] = {0x80, 0xC0, 0xF0, 0xFC};
    const size_t count = (samples.size() - start_index) / 2;
    for (size_t i = 0; i < count; ++i) {
        int32_t mono = 0;
        for (SoundUnit& u : sound_units_) {
            if (!u.active) continue;
            const int step = int((u.phase >> 29) & 7);
            const bool high = ((kDuty[u.duty & 3] << step) & 0x80) != 0;
            mono += high ? u.amp : -u.amp;
            u.phase += u.phase_step;
            if (u.decay_left > 0) {
                u.amp -= u.amp_step;
                --u.decay_left;
                if (u.amp <= 0) u.active = 0;
            }
        }
        const size_t out = start_index + i * 2;
        int32_t l = int32_t(samples[out]) + mono;
        int32_t r = int32_t(samples[out + 1]) + mono;
        if (l > 32767) l = 32767;
        if (l < -32768) l = -32768;
        if (r > 32767) r = 32767;
        if (r < -32768) r = -32768;
        samples[out] = int16_t(l);
        samples[out + 1] = int16_t(r);
    }
}

void Sgb::set_player_buttons(int player, uint8_t mask) {
    if (player < 0 || player >= 4) return;
    player_buttons_[player] = mask;
}

uint8_t Sgb::player_buttons(int player) const {
    if (player < 0 || player >= 4) return 0;
    return player_buttons_[player];
}

uint16_t Sgb::palette_color(int palette, int color) const {
    if (palette < 0 || palette >= 4 || color < 0 || color >= 4) return 0;
    return palettes_[palette][color];
}

uint16_t Sgb::system_palette_color(int palette, int color) const {
    if (palette < 0 || palette >= kSystemPalettes || color < 0 || color >= 4) return 0;
    return system_palettes_[palette][color];
}

uint8_t Sgb::attribute_tile(int tx, int ty) const {
    if (tx < 0 || tx >= kAttrWidth || ty < 0 || ty >= kAttrHeight) return 0;
    return uint8_t(attributes_[tx + kAttrWidth * ty] & 3);
}

uint8_t Sgb::attribute_pixel(int x, int y) const {
    if (x < 0 || x >= 160 || y < 0 || y >= 144) return 0;
    return attribute_tile(x / 8, y / 8);
}

uint8_t Sgb::data_snd_byte(int index) const {
    if (index < 0 || index >= data_snd_count_ || index >= 11) return 0;
    return data_snd_data_[index];
}

uint8_t Sgb::data_transfer_byte(int index) const {
    if (index < 0 || index >= 4096) return 0;
    return data_trn_data_[index];
}

uint8_t Sgb::sound_transfer_byte(int index) const {
    if (index < 0 || index >= 4096) return 0;
    return sou_data_[index];
}

uint16_t Sgb::obj_trn_palette_id(int index) const {
    if (index < 0 || index >= 4) return 0;
    return obj_trn_palette_ids_[index];
}

uint8_t Sgb::attribute_file_byte(int file, int line, int column) const {
    if (file < 0 || file >= kAttrFiles || line < 0 || line >= 18 ||
        column < 0 || column >= 5) {
        return 0;
    }
    return atf_data_[file][line * 5 + column];
}

uint16_t Sgb::border_entry_at(int tx, int ty) const {
    if (tx < 0 || tx >= 32 || ty < 0 || ty >= 28) return 0;
    return read_le16(pct_data_ + (ty * 32 + tx) * 2);
}

uint16_t Sgb::border_map_entry(int tx, int ty) const {
    return border_entry_at(tx, ty);
}

uint16_t Sgb::border_palette_color(int palette, int color) const {
    if (palette < 0 || palette >= 3 || color < 0 || color >= 16) return 0;
    const int off = 0x800 + palette * 32 + color * 2;
    return uint16_t(read_le16(pct_data_ + off) & 0x7FFF);
}

uint32_t Sgb::border_pixel(int x, int y) const {
    if (x < 0 || x >= 256 || y < 0 || y >= 224 || !border_valid_) return 0;
    const uint16_t entry = border_entry_at(x / 8, y / 8);
    const int palette = int((entry >> 10) & 7);
    int pal_idx = palette >= 4 && palette <= 6 ? palette - 4 : 0;
    const int tile = int(entry & 0xFF);
    int px = x & 7;
    int py = y & 7;
    if (entry & 0x4000) px = 7 - px;
    if (entry & 0x8000) py = 7 - py;
    const uint8_t* t = chr_data_[tile >= 128 ? 1 : 0] + (tile & 0x7F) * 32;
    const uint8_t lo0 = t[py * 2];
    const uint8_t hi0 = t[py * 2 + 1];
    const uint8_t lo1 = t[16 + py * 2];
    const uint8_t hi1 = t[16 + py * 2 + 1];
    const int bit = 7 - px;
    const int low2 = ((lo0 >> bit) & 1) | (((hi0 >> bit) & 1) << 1);
    const int high2 = ((lo1 >> bit) & 1) | (((hi1 >> bit) & 1) << 1);
    const int color = low2 | (high2 << 2);
    return sgb_color_to_argb(border_palette_color(pal_idx, color));
}

void Sgb::compose_full_frame(const uint32_t* gb_pixels_160x144,
                            uint32_t* out_256x224) const {
    if (!out_256x224) return;
    const uint32_t border_base = border_valid_
        ? sgb_color_to_argb(border_palette_color(0, 0)) : 0xFF000000u;
    for (int y = 0; y < kFullHeight; ++y) {
        const int ty = y / 8;
        const int py = y & 7;
        for (int x = 0; x < kFullWidth; ++x) {
            const int tx = x / 8;
            const int px = x & 7;
            const bool inside = x >= kGameBoyX && x < kGameBoyX + 160 &&
                                y >= kGameBoyY && y < kGameBoyY + 144;
            uint32_t pixel = inside
                ? (gb_pixels_160x144
                    ? gb_pixels_160x144[(y - kGameBoyY) * 160 + (x - kGameBoyX)]
                    : 0xFF000000u)
                : border_base;
            if (border_valid_) {
                const uint16_t entry = border_entry_at(tx, ty);
                if ((entry & 0x0300) == 0) {
                    const int palette = int((entry >> 10) & 7);
                    const int pal_idx = (palette >= 4 && palette <= 6) ? palette - 4 : 0;
                    int sx = (entry & 0x4000) ? 7 - px : px;
                    int sy = (entry & 0x8000) ? 7 - py : py;
                    const int tile = int(entry & 0xFF);
                    const uint8_t* t = chr_data_[tile >= 128 ? 1 : 0] +
                                       size_t(tile & 0x7F) * 32;
                    const int bit = 7 - sx;
                    const int low2 = ((t[sy * 2] >> bit) & 1) |
                                     (((t[sy * 2 + 1] >> bit) & 1) << 1);
                    const int high2 = ((t[16 + sy * 2] >> bit) & 1) |
                                      (((t[16 + sy * 2 + 1] >> bit) & 1) << 1);
                    const int color = low2 | (high2 << 2);
                    if (color != 0 || !inside) {
                        pixel = sgb_color_to_argb(border_palette_color(pal_idx, color));
                    }
                }
            }
            out_256x224[y * kFullWidth + x] = pixel;
        }
    }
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

void Sgb::serialize(StateIO& s, bool legacy_round16) {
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

    if (legacy_round16) {
        if (s.reading()) reset_extended_state();
        return;
    }
    s.raw(system_palettes_, sizeof(system_palettes_));
    s.raw(atf_data_, sizeof(atf_data_));
    s.raw(chr_data_, sizeof(chr_data_));
    s.raw(pct_data_, sizeof(pct_data_));
    s.raw(sou_data_, sizeof(sou_data_));
    s.raw(data_trn_data_, sizeof(data_trn_data_));
    s.value(data_trn_address_);
    s.value(attr_control_);
    s.value(test_mode_);
    s.value(icon_disable_);
    s.value(palette_priority_);
    s.value(multiplayer_players_);
    s.value(active_player_);
    s.raw(player_buttons_, sizeof(player_buttons_));
    s.value(data_snd_count_);
    s.value(data_snd_address_);
    s.raw(data_snd_data_, sizeof(data_snd_data_));
    s.value(obj_trn_control_);
    s.raw(obj_trn_palette_ids_, sizeof(obj_trn_palette_ids_));
    s.value(jump_pc_);
    s.value(jump_nmi_);
    s.value(jump_count_);
    s.value(pal_trn_count_);
    s.value(attr_trn_count_);
    s.value(chr_trn_count_);
    s.value(pct_trn_count_);
    s.value(sou_trn_count_);
    s.value(data_trn_count_);
    s.value(chr_transfer_mask_);
    s.value(border_valid_);
    for (SoundUnit& u : sound_units_) {
        s.value(u.active);
        s.value(u.duty);
        s.value(u.phase);
        s.value(u.phase_step);
        s.value(u.amp);
        s.value(u.amp_step);
        s.value(u.decay_left);
    }
    s.value(sound_sample_acc_);

    if (legacy_round16 && s.reading()) {
        std::memset(obj_chr_data_, 0, sizeof(obj_chr_data_));
        chr_obj_mask_ = 0;
    }
}

void Sgb::serialize_round22(StateIO& s) {
    s.raw(obj_chr_data_, sizeof(obj_chr_data_));
    s.value(chr_obj_mask_);
}

void Sgb::serialize_round23(StateIO& s) {
    s.raw(obj_oam_, sizeof(obj_oam_));
    s.raw(obj_oam_msb_, sizeof(obj_oam_msb_));
    s.boolean(obj_oam_valid_);
}

void Sgb::serialize_round48(StateIO& s) {
    s.raw(palettes_, sizeof(palettes_));
    s.raw(attributes_, sizeof(attributes_));
    s.value(mask_mode_);
    s.raw(chr_data_, sizeof(chr_data_));
    s.raw(pct_data_, sizeof(pct_data_));
    s.value(border_valid_);
    s.value(chr_transfer_mask_);
    s.boolean(ready_for_write_);
    s.boolean(ready_for_stop_);
    s.value(write_index_);
    s.raw(command_, sizeof(command_));
    s.value(multiplayer_players_);
    s.value(active_player_);
    s.raw(player_buttons_, sizeof(player_buttons_));
    s.value(sound_event_count_);
    if (s.reading()) {
        if (multiplayer_players_ < 1 || multiplayer_players_ > 4) multiplayer_players_ = 1;
        if (active_player_ >= multiplayer_players_) active_player_ = 0;
        if (write_index_ > sizeof(command_) * 8) write_index_ = 0;
        last_sound_event_ = SoundEvent{};
        last_error_ = Error::None;
    }
}

void Sgb::reset_round22_extensions() {
    std::memset(obj_chr_data_, 0, sizeof(obj_chr_data_));
    chr_obj_mask_ = 0;
}

void Sgb::reset_round23_state() {
    std::memset(obj_oam_, 0, sizeof(obj_oam_));
    std::memset(obj_oam_msb_, 0, sizeof(obj_oam_msb_));
    obj_oam_valid_ = false;
}

void Sgb::latch_obj_oam() {
    obj_oam_valid_ = false;
    if (!(obj_trn_control_ & 0x01) || !vram_source_) return;
    // Lower character line: 24 SNES OAM entries at 0x8F90 and their MSBs at
    // 0x8FF0 (offset 0x0F90/0x0FF0 from the start of VRAM).
    std::memcpy(obj_oam_, vram_source_ + 0x0F90, sizeof(obj_oam_));
    std::memcpy(obj_oam_msb_, vram_source_ + 0x0FF0, sizeof(obj_oam_msb_));
    obj_oam_valid_ = true;
}

int Sgb::obj_oam_x(int index) const {
    if (!obj_oam_valid_ || index < 0 || index >= 24) return 0;
    const uint8_t msb = obj_oam_msb_[index / 4];
    return int(obj_oam_[index][0]) | (((msb >> (2 * (index & 3))) & 1) << 8);
}

int Sgb::obj_oam_y(int index) const {
    if (!obj_oam_valid_ || index < 0 || index >= 24) return 0;
    return obj_oam_[index][1];
}

int Sgb::obj_oam_tile(int index) const {
    if (!obj_oam_valid_ || index < 0 || index >= 24) return 0;
    return obj_oam_[index][2];
}

int Sgb::obj_oam_attr(int index) const {
    if (!obj_oam_valid_ || index < 0 || index >= 24) return 0;
    return obj_oam_[index][3];
}

bool Sgb::obj_oam_large(int index) const {
    if (!obj_oam_valid_ || index < 0 || index >= 24) return false;
    const uint8_t msb = obj_oam_msb_[index / 4];
    return ((msb >> (2 * (index & 3) + 1)) & 1) != 0;
}

uint16_t Sgb::obj_palette_color(int palette_slot, int color) const {
    if (palette_slot < 0 || palette_slot >= 4 || color < 0 || color >= 16) return 0;
    // Four system palettes (4 colours each) form one 16-colour OBJ palette;
    // palette numbers wrap at 511 back to system palette 0.
    const uint16_t base = obj_trn_palette_ids_[palette_slot] & 0x1FF;
    const uint16_t sys = uint16_t((base + (color >> 2)) & 0x1FF);
    return system_palettes_[sys][color & 3];
}

int Sgb::eval_obj_scanline(int y, ObjSliver out[34]) const {
    // SNES PPU OAM evaluation and tile fetch per scanline (bsnes object.cpp):
    // 1. Range: up to 32 sprites on the line, ascending OAM index. Sprites
    //    with X in 257..(512-width) are fully offscreen to the right; X=256
    //    is kept (hidden but it still consumes a fetch slot).
    // 2. Time: slivers are fetched in reverse OAM order (highest index
    //    first), at most 34 per line. Each sliver is 8 pixels; 16x16 sprites
    //    use two. Later sprites beyond 34 slivers drop off, which means the
    //    lowest OAM indices (the highest-priority sprites) disappear first.
    // 3. The GB window is 160x144 inside the 256x224 SNES screen; slivers
    //    with sx 257..(512-8) are skipped without consuming a slot.
    int items[32];
    int item_count = 0;
    for (int i = 0; i < 24; ++i) {
        const int width = obj_oam_large(i) ? 16 : 8;
        const int xpos = obj_oam_x(i);
        if (xpos > 256 && xpos + width - 1 < 512) continue;
        const int ypos = obj_oam_y(i);
        const bool on_line = (y >= ypos && y < ypos + width) ||
                             (ypos + width >= 256 && y < ((ypos + width) & 255));
        if (!on_line) continue;
        if (item_count < 32) items[item_count++] = i;
    }
    int sliver_count = 0;
    for (int k = item_count - 1; k >= 0; --k) {
        const int i = items[k];
        const int width = obj_oam_large(i) ? 16 : 8;
        const int tile_width = width / 8;
        const int xpos = obj_oam_x(i);
        const int ypos = obj_oam_y(i);
        const uint8_t attr = uint8_t(obj_oam_attr(i));
        const bool hflip = (attr & 0x40) != 0;
        const bool vflip = (attr & 0x80) != 0;
        // SGB OBJ priority bits 5-4: only 3 is documented and visible above
        // the GB picture. Palettes are the OBJ_TRN slots 4-7 (bits 3-1).
        const bool visible = ((attr >> 4) & 3) == 3 && ((attr >> 1) & 7) >= 4;
        const int palette = visible ? int(((attr >> 1) & 7) - 4) : 0;
        int sy = (y - ypos) & 0xFF;
        if (vflip) sy = width - 1 - sy;
        const int base_tile = obj_oam_tile(i) & (width == 16 ? 0xFE : 0xFF);
        for (int tx = 0; tx < tile_width; ++tx) {
            const int sx = (xpos + tx * 8) & 511;
            if (xpos != 256 && sx >= 256 && sx + 7 < 512) continue;
            if (sliver_count >= 34) break;
            ObjSliver& sl = out[sliver_count++];
            sl.x = uint16_t(sx);
            sl.palette = uint8_t(palette);
            std::memset(sl.color, 0, sizeof(sl.color));
            if (!visible || sx >= 256) continue;
            const int mx = hflip ? (tile_width - 1 - tx) : tx;
            int tile = width == 16 ? base_tile + mx + (sy >= 8 ? 16 : 0) : base_tile;
            tile &= 0xFF;
            const int half = tile >= 128 ? 1 : 0;
            const uint8_t* t = obj_chr_data_[half] + size_t(tile & 0x7F) * 32;
            const int py = sy & 7;
            for (int px = 0; px < 8; ++px) {
                const int bit = hflip ? px : 7 - px;
                const int low = ((t[py * 2] >> bit) & 1) |
                                (((t[py * 2 + 1] >> bit) & 1) << 1);
                const int high = ((t[16 + py * 2] >> bit) & 1) |
                                 (((t[16 + py * 2 + 1] >> bit) & 1) << 1);
                sl.color[px] = uint8_t(low | (high << 2));
            }
        }
    }
    return sliver_count;
}

uint32_t Sgb::obj_pixel_from_slivers(const ObjSliver* slivers, int count, int x) const {
    // Fetch stored slivers highest OAM index first; the lowest index is the
    // last stored and therefore wins (run loop overwrites in fetch order).
    for (int n = count - 1; n >= 0; --n) {
        const ObjSliver& sl = slivers[n];
        if (x < int(sl.x) || x >= int(sl.x) + 8) continue;
        const uint8_t color = sl.color[x - int(sl.x)];
        if (color == 0) continue;
        return sgb_color_to_argb(obj_palette_color(sl.palette, color));
    }
    return 0;
}

uint32_t Sgb::obj_pixel(int x, int y) const {
    if (!(obj_trn_control_ & 0x01) || !obj_oam_valid_) return 0;
    if (x < 0 || x >= 160 || y < 0 || y >= 144) return 0;
    ObjSliver slivers[34];
    const int count = eval_obj_scanline(y, slivers);
    return obj_pixel_from_slivers(slivers, count, x);
}

void Sgb::compose_frame_with_objects(const uint8_t* shades, uint32_t* out) const {
    compose_frame(shades, out);
    if (!(obj_trn_control_ & 0x01) || !obj_oam_valid_) return;
    ObjSliver slivers[34];
    for (int y = 0; y < 144; ++y) {
        const int count = eval_obj_scanline(y, slivers);
        if (count == 0) continue;
        uint32_t* row = out + y * 160;
        for (int x = 0; x < 160; ++x) {
            const uint32_t px = obj_pixel_from_slivers(slivers, count, x);
            if (px != 0) row[x] = px;
        }
    }
}

}  // namespace polycore::gb
