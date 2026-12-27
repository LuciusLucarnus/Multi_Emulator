#pragma once

#include <cstdint>
#include <functional>
#include <vector>

#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Super Game Boy (SGB) host side: the SNES-side receiver that watches the
// Game Boy's JOYP (P1) register, decodes SGB packets (bit-banged by the boot
// ROM / game code) and implements the command set $00-$19 (palettes, tile
// attributes, attribute files, border, sound, VRAM transfers, multiplayer
// and the prototype OBJ command).
//
// SGB detection normally uses the real boot-ROM path: header packets
// F1/F3/F5/F7/F9/FB are only accepted while a DMG boot ROM is mapped. No SGB
// firmware is bundled. Without a boot ROM the host must explicitly enable
// SGB mode with GameBoy::set_sgb(true); the receiver then accepts commands
// directly (commands_disabled()/header_ok() stay false).
class Sgb {
public:
    static constexpr int kMaxPackets = 7;
    static constexpr int kPacketBits = 128;
    static constexpr int kPacketBytes = 16;
    static constexpr int kMaxCommandBytes = kMaxPackets * kPacketBytes;  // 112
    static constexpr int kSystemPalettes = 512;
    static constexpr int kAttrFiles = 45;
    static constexpr int kAttrFileBytes = 90;  // 18 lines x 5 bytes
    static constexpr int kSoundUnits = 4;
    // Round 48: full 256x224 Super Game Boy composition. The Game Boy picture
    // sits at (48, 40) (32x28 tile border, tiles 6..25 x 5..22).
    static constexpr int kFullWidth = 256;
    static constexpr int kFullHeight = 224;
    static constexpr int kGameBoyX = 48;
    static constexpr int kGameBoyY = 40;
    // SOUND packet as an event for the host (no SNES SPC700/DSP emulation).
    struct SoundEvent {
        uint8_t sound_a = 0;
        uint8_t sound_b = 0;
        uint8_t sound_attr = 0;
        uint8_t sound_music = 0;
        uint32_t sequence = 0;
    };
    using SoundEventCallback = std::function<void(const SoundEvent&)>;
    // Defined rejection reasons for malformed SGB packets (round 48).
    enum class Error : uint8_t {
        None = 0,
        UnknownCommand = 1,
        WrongLength = 2,
        InvalidPayload = 3,
        DuplicateMultiRequest = 4,
        HeaderChecksum = 5,
        HeaderField = 6,
    };

    Sgb();
    void reset();

    // Explicit user switch: enable SGB mode without a boot ROM handshake.
    void enable_without_boot();

    // Optional pointer to the current VRAM bank 0 (0x8000-0x9FFF). SGB VRAM
    // transfers read the first 4 KiB (0x8000-0x8FFF) synchronously.
    void set_vram_source(const uint8_t* vram) { vram_source_ = vram; }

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
    uint32_t rejected_commands() const { return rejected_commands_; }
    Error last_error() const { return last_error_; }
    uint32_t sound_event_count() const { return sound_event_count_; }
    const SoundEvent& last_sound_event() const { return last_sound_event_; }
    void set_sound_event_callback(SoundEventCallback cb) { sound_callback_ = std::move(cb); }

    // Palettes: 4 active palettes x 4 colours, raw SNES BGR555 values.
    uint16_t palette_color(int palette, int color) const;
    uint16_t system_palette_color(int palette, int color) const;
    uint8_t attribute_tile(int tx, int ty) const;
    uint8_t attribute_pixel(int x, int y) const;
    uint8_t mask_mode() const { return mask_mode_; }
    uint8_t sound_a() const { return sound_a_; }
    uint8_t sound_b() const { return sound_b_; }
    uint8_t sound_attr() const { return sound_attr_; }
    uint8_t sound_music() const { return sound_music_; }

    // Extended command state.
    uint8_t attraction_disabled() const { return attr_control_; }
    uint8_t test_mode() const { return test_mode_; }
    uint8_t icon_disable() const { return icon_disable_; }
    // ICON_EN bits: 0 = built-in palettes, 1 = controller setup, 2 = lock.
    bool icon_builtin_palettes_disabled() const { return (icon_disable_ & 1) != 0; }
    bool icon_controller_setup_disabled() const { return (icon_disable_ & 2) != 0; }
    bool icon_commands_disabled() const { return (icon_disable_ & 4) != 0; }
    uint8_t palette_priority() const { return palette_priority_; }
    uint8_t multiplayer_players() const { return multiplayer_players_; }
    uint8_t active_player() const { return active_player_; }
    bool border_valid() const { return border_valid_ != 0; }
    uint8_t chr_transfer_mask() const { return chr_transfer_mask_; }
    uint8_t obj_chr_transfer_mask() const { return chr_obj_mask_; }
    // OBJ CHR_TRN destination (CHR_TRN bit 1 selects the OBJ set).
    uint8_t obj_chr_data_byte(int half, int index) const {
        if (half < 0 || half > 1 || index < 0 || index >= 4096) return 0;
        return obj_chr_data_[half][index];
    }
    // Round 23/24: prototype OBJ_TRN semantics. Retail SGB units stub the
    // command; the prototype reads 24 OAM entries from the lower character
    // line (VRAM 0x8F90-0x8FEF plus MSBs at 0x8FF0-0x8FF5) each frame and
    // builds 16-colour OBJ palettes 4-7 from four system palettes each
    // (wrapping at 512). Round 24 models the documented SNES PPU limits per
    // scanline: at most 32 sprites, at most 34 8-pixel slivers evaluated in
    // reverse OAM order (so low-index sprites drop off first when a line
    // needs more than 34 slivers), X=256 still consumes a sliver and does
    // not show, lowest OAM index wins overlapping pixels, and only SGB OBJ
    // priority 3 (bits 5-4) is drawn above the GB picture; priorities 0-2
    // still occupy evaluation slots but stay behind the background.
    void latch_obj_oam();
    bool obj_oam_valid() const { return obj_oam_valid_; }
    int obj_oam_x(int index) const;
    int obj_oam_y(int index) const;
    int obj_oam_tile(int index) const;
    int obj_oam_attr(int index) const;
    bool obj_oam_large(int index) const;
    uint16_t obj_palette_color(int palette_slot, int color) const;
    uint32_t obj_pixel(int x, int y) const;
    void compose_frame_with_objects(const uint8_t* shades, uint32_t* out) const;
    uint32_t palette_transfer_count() const { return pal_trn_count_; }
    uint32_t attribute_transfer_count() const { return attr_trn_count_; }
    uint32_t chr_transfer_count() const { return chr_trn_count_; }
    uint32_t pct_transfer_count() const { return pct_trn_count_; }
    uint32_t sound_transfer_count() const { return sou_trn_count_; }
    uint32_t data_transfer_count() const { return data_trn_count_; }
    uint32_t jump_count() const { return jump_count_; }
    uint32_t jump_pc() const { return jump_pc_; }
    uint32_t jump_nmi() const { return jump_nmi_; }
    uint32_t data_snd_address() const { return data_snd_address_; }
    uint8_t data_snd_count() const { return data_snd_count_; }
    uint8_t data_snd_byte(int index) const;
    uint32_t data_transfer_address() const { return data_trn_address_; }
    uint8_t data_transfer_byte(int index) const;
    uint8_t sound_transfer_byte(int index) const;
    bool obj_trn_enabled() const { return (obj_trn_control_ & 1) != 0; }
    bool obj_trn_change_colors() const { return (obj_trn_control_ & 2) != 0; }
    uint16_t obj_trn_palette_id(int index) const;
    uint8_t attribute_file_byte(int file, int line, int column) const;

    // Border (CHR_TRN tiles + PCT_TRN map and palettes, 256x224).
    uint16_t border_map_entry(int tx, int ty) const;
    uint16_t border_palette_color(int palette, int color) const;
    uint32_t border_pixel(int x, int y) const;
    // Round 48: full 256x224 frame from the 160x144 GB ARGB picture and the
    // CHR_TRN/PCT_TRN border. Non-zero border tile pixels overwrite the GB
    // window; colour 0 inside the GB window is transparent. Without a border
    // the area outside the GB window is opaque black.
    void compose_full_frame(const uint32_t* gb_pixels_160x144, uint32_t* out_256x224) const;

    // SGB sound: four square-wave units (A: units 0/1, B: units 2/3) mixed
    // into the APU sample stream as an additional source.
    int sound_active_units() const;
    int sound_unit_amplitude(int unit) const;
    void mix_audio(int base_cycles, std::vector<int16_t>& samples, size_t start_index);

    // Multiplayer joypad state (four button masks, MLT_REQ).
    void set_player_buttons(int player, uint8_t mask);
    uint8_t player_buttons(int player) const;

    // Colours the DMG frame according to the attribute map and palettes
    // (MASK_EN disabled mode). `shades` is 160*144 2-bit DMG shades,
    // `out` is 160*144 pixels in 0xAARRGGBB.
    void compose_frame(const uint8_t* shades, uint32_t* out) const;
    uint32_t color0_argb() const;
    static uint32_t sgb_color_to_argb(uint16_t bgr555);

    void serialize(StateIO& s, bool legacy_round16 = false);
    // Round 22 extension: OBJ CHR_TRN data/mask (kept out of the v5 SGB
    // block so old save-states keep exact offsets).
    void serialize_round22(StateIO& s);
    // Round 23 extension: latched OBJ OAM snapshot and valid flag.
    void serialize_round23(StateIO& s);
    // Round 48 extension (GB27 v11): SGB packet receiver, palettes,
    // attributes, mask, border cache and multiplayer state (12809 bytes).
    void serialize_round48(StateIO& s);
    void reset_round48_state();
    void reset_round22_extensions();
    void reset_round23_state();

private:
    struct ObjSliver {
        uint16_t x = 0;
        uint8_t palette = 0;
        uint8_t color[8] = {};
    };
    int eval_obj_scanline(int y, ObjSliver out[34]) const;
    uint32_t obj_pixel_from_slivers(const ObjSliver* slivers, int count, int x) const;

    struct SoundUnit {
        uint8_t active = 0;
        uint8_t duty = 0;
        uint32_t phase = 0;
        uint32_t phase_step = 0;
        int32_t amp = 0;
        int32_t amp_step = 0;
        uint32_t decay_left = 0;
    };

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
    uint32_t rejected_commands_ = 0;
    Error last_error_ = Error::None;
    SoundEventCallback sound_callback_;
    SoundEvent last_sound_event_;
    uint32_t sound_event_count_ = 0;

    // Extended (round 16) host state.
    const uint8_t* vram_source_ = nullptr;
    uint16_t system_palettes_[kSystemPalettes][4] = {};
    uint8_t atf_data_[kAttrFiles][kAttrFileBytes] = {};
    uint8_t chr_data_[2][4096] = {};
    uint8_t obj_chr_data_[2][4096] = {};
    uint8_t chr_obj_mask_ = 0;
    uint8_t obj_oam_[24][4] = {};
    uint8_t obj_oam_msb_[6] = {};
    bool obj_oam_valid_ = false;
    uint8_t pct_data_[4096] = {};
    uint8_t sou_data_[4096] = {};
    uint8_t data_trn_data_[4096] = {};
    uint32_t data_trn_address_ = 0;
    uint8_t attr_control_ = 0;
    uint8_t test_mode_ = 0;
    uint8_t icon_disable_ = 0;
    uint8_t palette_priority_ = 0;
    uint8_t multiplayer_players_ = 1;
    uint8_t active_player_ = 0;
    uint8_t player_buttons_[4] = {};
    uint8_t data_snd_count_ = 0;
    uint32_t data_snd_address_ = 0;
    uint8_t data_snd_data_[11] = {};
    uint8_t obj_trn_control_ = 0;
    uint16_t obj_trn_palette_ids_[4] = {};
    uint32_t jump_pc_ = 0;
    uint32_t jump_nmi_ = 0;
    uint32_t jump_count_ = 0;
    uint32_t pal_trn_count_ = 0;
    uint32_t attr_trn_count_ = 0;
    uint32_t chr_trn_count_ = 0;
    uint32_t pct_trn_count_ = 0;
    uint32_t sou_trn_count_ = 0;
    uint32_t data_trn_count_ = 0;
    uint8_t chr_transfer_mask_ = 0;
    uint8_t border_valid_ = 0;
    SoundUnit sound_units_[kSoundUnits];
    uint32_t sound_sample_acc_ = 0;

    void reset_extended_state();
    void command_ready(bool boot_phase);
    void execute_command(uint8_t header, int total_bytes);
    bool validate_command(uint8_t cmd, int length, int payload_len,
                          uint8_t& error_out) const;
    void reject(Error error);
    void palette_command(int first, int second);
    void attr_blk(const uint8_t* data, int len);
    void attr_lin(const uint8_t* data, int len);
    void attr_div(const uint8_t* data, int len);
    void attr_chr(const uint8_t* data, int len);
    void apply_atf(int index);
    void update_sound_state();
    void copy_vram(uint8_t* dest, size_t offset, size_t bytes);
    uint16_t border_entry_at(int tx, int ty) const;
};

}  // namespace polycore::gb
