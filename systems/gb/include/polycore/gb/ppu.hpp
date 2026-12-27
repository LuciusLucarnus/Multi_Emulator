#pragma once

#include <cstdint>

#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Game Boy PPU (DMG and CGB):
//  - background, window, sprites (8x8 / 8x16, flips, priority)
//  - DMG palettes (BGP/OBP0/OBP1) and CGB palette RAM (BCPS/BCPD, OCPS/OCPD)
//  - CGB VRAM banking (VBK), BG/OBJ attribute maps, CGB priority rules
//  - PPU modes 0-3, LY/LYC coincidence, STAT interrupt (edge triggered)
//  - VRAM / OAM / palette access restrictions during modes 2 and 3
//
// Framebuffer: 160x144 pixels, one uint32_t per pixel in 0xAARRGGBB format.
// Scanlines are rendered dot by dot during mode 3: OAM scan runs during mode 2
// (2 dots per OAM entry, max 10 sprites selected in OAM order), the background
// fetcher advances Get Tile/Get Data Low/Get Data High/Sleep every two dots,
// and pixels stream out after a 12-dot startup plus SCX%8, window (6 dots) and
// per-sprite fetch penalties. Mode 3 length is therefore variable. Sprite
// fetch order is sorted by X (ties by OAM index); pixel priority follows
// hardware rules: Pan Docs "OAM" Drawing priority (Non-CGB: smaller X then
// OAM index; CGB: OAM index) and FF6C OPRI (Pan Docs "GBC Enhancements",
// SameBoy Core/memory.c + Core/display.c). In CGB mode OPRI bit 0 selects
// the mode: 0 = CGB OAM-index priority (default), 1 = DMG X-then-OAM
// priority; Non-CGB (DMG and DMG compatibility mode) always uses X then OAM
// and OPRI reads $FF with writes ignored. Round 35 OPRI write timing:
// writing OPRI changes only the readable register after the boot ROM has
// been unmapped (unless KEY0 selects PGB mode, bit 3); the effective
// priority latch changes immediately only while the boot ROM is mapped or
// PGB mode is selected (SameBoy memory.c GB_IO_OPRI; Pan Docs notes late
// writes have no instant effect). Sprite selection scans OAM in
// order and takes the first 10 Y matches (Y only: X=0/X>=168 are hidden but
// count, Y=0 is not selected); an active OAM DMA makes the PPU read $FF
// and hides all sprites on that line. Mid-scanline writes
// to LCDC/SCX/SCY/WY/WX/palettes affect the not-yet-emitted pixels.
// Round 35 window rules: the Y condition is latched at the start of each
// scanline while the window line counter is 0 (WY==LY, including while the
// window is disabled); the line counter advances only on scanlines where a
// window pixel is actually emitted and resets at VBlank/LCD off/on. WX
// 1..6 starts the window before x=0 (left-shifted by 7-WX columns), WX=0
// switches before the SCX fine-scroll adjustment (shifted by SCX%8, visible),
// WX 7..166 starts at x=WX-7 and WX>=167 is invisible. On DMG silicon WX=166
// reproduces the full-screen window shifted down by one scanline; on CGB it
// shows the single right-edge pixel. Enabling LCDC.5 mid-line starts the
// window at the WX trigger only if that point has not passed. CGB clearing
// LCDC.5 resets the Y condition (Pan Docs "Window").
// In DMG compatibility mode on CGB hardware (compat = true), BGP/OBP0/OBP1
// index into the CGB palette RAM (BG palette 0, OBJ palettes 0/1).
class PPU {
public:
    static constexpr int kWidth = 160;
    static constexpr int kHeight = 144;
    // Round 47 named line-phase constants. Pan Docs "Rendering" and "PPU
    // modes" (mode 2 = 80 dots, mode 3 = 172 + SCX%8 dots, mode 0 fills the
    // rest of the 456-dot line), gbdev "Scanline" and Mooneye timing tests.
    // The dot grid is documented; exact sub-dot and per-pixel pipeline
    // alignment remain model values (see systems/gb/MODEL.md).
    static constexpr int kCyclesPerLine = 456;   // 70224 dots per frame
    static constexpr int kMode2Dots = 80;        // OAM scan: 20 M-cycles, 2 dots per entry
    static constexpr int kMode2End = kMode2Dots; // OAM scan -> pixel transfer
    static constexpr int kMode3PixelDots = 160;  // one dot per visible pixel
    static constexpr int kMode3StartupDots = 12; // first BG tile fetch before x=0
    static constexpr int kMode3BaseDots = kMode3PixelDots + kMode3StartupDots;  // 172
    static constexpr int kScxFinePenaltyDots = 1;  // extra dot per SCX & 7 (0..7)
    static constexpr int kMode3End = kMode2End + kMode3BaseDots;  // 252 at fine SCX 0
    static constexpr int kHBlankBaseDots = kCyclesPerLine - kMode3End;  // 204 at fine SCX 0
    static_assert(kMode2End == 80 && kMode3BaseDots == 172, "Pan Docs line phases");
    static_assert(kHBlankBaseDots == 204, "HBlank fills the 456-dot line");
    // First line after LCD on (DMG silicon, Mooneye lcdon_timing-GS): the
    // internal OAM scan still lasts 80 dots, but STAT reads mode 0 and OAM is
    // not blocked; the DMG scanline is 454 dots (2-dot shorter HBlank). On CGB
    // hardware (CGB mode and DMG compatibility mode) the first line is a full
    // 456-dot line like every following line; only the hidden scan differs.
    static constexpr int kFirstLineLength = 454;
    // CGB extra-OAM ($FEA0-$FEFF) hardware revisions. SameBoy memory.c and
    // which.gb: 0/A/B/C fold the address with ~0x18 (24 distinct bytes), D
    // folds 0xC0-0xFF onto 0xF0-0xFF (48 distinct bytes), E/AGB/GBP return
    // the address-derived pattern and ignore writes.
    static constexpr uint8_t kCgbRevision0ToC = 0;
    static constexpr uint8_t kCgbRevisionD = 1;
    static constexpr uint8_t kCgbRevisionE = 2;
    // Round 36 MODEL VALUE: extra fetcher steps run during the fixed window
    // penalty for a left-shifted window start (WX 1..6 or WX=0 with
    // SCX%8 > 0). Pan Docs documents only the 6-dot (5-dot at WX=0 with
    // fine SCX) penalty; SameBoy just lets the fetcher run. The 12 extra
    // steps (two window tiles) keep the documented penalty from growing
    // through a FIFO-underrun stall; no source describes this prefill.
    static constexpr int kWindowPrefillSteps = 12;
    // Round 36 CGB STOP frozen video-memory locks (Pan Docs "GBC
    // Enhancements" STOP pause): the lock state is captured when STOP is
    // entered and stays fixed while the CPU is stopped. Values:
    // 0 = none (normal, LCD off or DMG), 1 = all PPU video-memory access
    // blocked (STOP in mode 0/1: black pixels), 2 = PPU OAM access blocked
    // only (STOP in mode 2: BG/window but no sprites), 3 = unaffected
    // (STOP in mode 3). Serialized in GB27 v8.
    enum StopLocks : uint8_t {
        kStopLockNone = 0,
        kStopLockAllBlocked = 1,
        kStopLockOamBlocked = 2,
        kStopLockUnaffected = 3,
    };

    explicit PPU(IrqSink* irq = nullptr);

    void set_irq_sink(IrqSink* irq) { irq_ = irq; }

    // cgb selects full CGB behaviour, compat selects DMG compatibility mode on
    // CGB hardware (CGB palette RAM used through BGP/OBP, attributes ignored).
    // post_boot = false starts from the power-on state (LCD off) for boot ROMs.
    // Call reset() after changing the mode.
    void reset(bool cgb, bool compat = false, bool post_boot = true);
    bool cgb() const { return cgb_; }
    bool compat() const { return compat_; }
    // DMG palette: 4 colors in 0x00RRGGBB format (index 0..3).
    void set_dmg_palette(uint32_t color0, uint32_t color1, uint32_t color2, uint32_t color3);

    // Optional GBC LCD colour correction (host setting, default off, not part
    // of the save-state): compensates the CGB LCD's green/blue tint with
    //   R' = (26R + 4G + 2B) >> 5
    //   G' = (24G + 8B) >> 5
    //   B' = (16G + 16B) >> 5
    // Applied to the final colours of CGB and DMG-compatibility rendering;
    // plain DMG hardware is unchanged.
    void set_color_correction(bool enabled) { color_correction_ = enabled; }
    bool color_correction() const { return color_correction_; }

    // Advance the PPU by `dots` base-clock dots (4.194304 MHz).
    void tick(int dots);

    // Register access; `reg` is the offset from 0xFF00:
    // 0x40-0x45, 0x47-0x4B, 0x4F (VBK), 0x68-0x6C (CGB palette / OPRI).
    bool owns_register(uint8_t reg) const;
    uint8_t read_reg(uint8_t reg);
    void write_reg(uint8_t reg, uint8_t value);
    // FF6C OPRI write. `priority_unlocked` is true while the boot ROM is
    // mapped or PGB mode is selected (KEY0 bit 3): only then does the write
    // update the effective priority latch; otherwise only the register
    // changes (SameBoy memory.c; Pan Docs TO BE VERIFIED note). Direct PPU
    // users can call write_opri(value, true) for the boot/PGB path.
    void write_opri(uint8_t value, bool priority_unlocked);
    void set_opri_priority_unlocked(bool unlocked) { opri_priority_unlocked_ = unlocked; }
    bool opri_priority_unlocked() const { return opri_priority_unlocked_; }
    bool opri_priority_dmg() const { return (opri_priority_ & 1) != 0; }

    uint8_t read_vram(uint16_t addr);
    void write_vram(uint16_t addr, uint8_t value);
    uint8_t read_vram_bank(uint8_t bank, uint16_t offset) const;
    void write_vram_bank(uint8_t bank, uint16_t offset, uint8_t value);

    uint8_t read_oam(uint16_t addr);
    // CPU read: blocked OAM reads return $FF (Pan Docs: undefined, typically
    // $FF); a blocked mode-2 read on DMG additionally applies the Pan Docs
    // read corruption. SameBoy's row-dependent read variants and 0xA0 sentinel
    // are rejected (round 33 decision).
    uint8_t cpu_read_oam(uint16_t addr);
    void write_oam(uint16_t addr, uint8_t value);
    void dma_write_oam(uint16_t addr, uint8_t value);  // bypasses mode restrictions
    // $FEA0-$FEFF (OAM offsets 0xA0-0xFF): separate extra-OAM area. Blocked
    // like OAM in modes 2/3 (except the first line after LCD on); on DMG
    // reads $00 and writes are ignored; on CGB revision E/AGB/GBP reads return
    // the high nibble of the low address byte twice and ignore writes; CGB
    // revisions 0/A/B/C and D use folded extra-OAM RAM.
    uint8_t read_extra_oam(uint16_t offset);
    void write_extra_oam(uint16_t offset, uint8_t value);
    // SameBoy memory.c GB_hdma_run -> write_oam(gb, hdma_current_src, byte):
    // the 16-bit HDMA source is truncated to its low byte. Below 0xA0 it is a
    // direct OAM write (bypasses PPU mode blocking, like OAM DMA); from 0xA0
    // it uses the extra-OAM storage of CGB revisions 0-D and is ignored on
    // revision E/AGB/GBP and DMG. No DMG OAM corruption is triggered (HDMA is
    // CGB only). MODEL VALUE after SameBoy (round 33); no Pan Docs or
    // independent hardware source documents this alias.
    void hdma_alias_write(uint8_t addr, uint8_t value);
    void set_cgb_revision(uint8_t revision) {
        if (revision <= kCgbRevisionE) cgb_revision_ = revision;
    }
    uint8_t cgb_revision() const { return cgb_revision_; }
    // While an OAM DMA moves bytes the PPU reads $FF from OAM: mode 2 sees
    // sprites as off-screen and mode 3 fetches a corrupted tile/attribute
    // byte for sprites that were already selected during mode 2.
    void set_oam_dma_active(bool active) { oam_dma_active_ = active; }
    bool oam_dma_active() const { return oam_dma_active_; }
    // Round 44: automatic STAT mode-edge delay is one CPU M-cycle, i.e.
    // 4 base dots at normal speed and 2 base dots in CGB double speed.
    void set_double_speed(bool enabled) { double_speed_ = enabled; }
    // Round 47: own model switch for the DMG OAM scan corruption bug
    // (Pan Docs "OAM Corruption Bug"): blocked CPU reads/writes of OAM or
    // $FEA0-$FEFF during mode 2 corrupt the row scanned in that M-cycle.
    // Default on (DMG silicon behaviour); CGB and CGB-DMG-compat never
    // corrupt. Host/model setting like color correction: not serialized, so
    // the GB27 v10 save-state layout stays unchanged.
    void set_oam_bug_enabled(bool enabled) { oam_bug_enabled_ = enabled; }
    bool oam_bug_enabled() const { return oam_bug_enabled_; }

    bool lcd_enabled() const { return (lcdc_ & 0x80) != 0; }
    uint8_t mode() const { return mode_; }
    int line() const { return line_; }
    int dot() const { return dot_; }
    uint8_t window_line() const { return window_line_; }
    uint8_t lcdc() const { return lcdc_; }
    int mode3_length() const { return mode3_length_; }
    int fetcher_step() const { return bg_fetcher_step_; }
    int sprite_fetch_count() const { return sprite_fetch_count_; }
    int last_sprite_fetch_oam() const { return last_sprite_fetch_oam_; }
    int line_sprite_count() const { return line_count_; }
    int pixel_cursor() const { return pixel_x_; }
    bool window_started() const { return window_started_ != 0; }
    bool wy_condition_latched() const { return wy_triggered_ != 0; }
    bool bg_glitch_pixel_pending() const { return bg_glitch_pixel_pending_ != 0; }
    bool stat_write_pending() const { return stat_write_ticks_ != 0; }
    bool lyc_match() const { return lyc_match_ != 0; }
    bool stat_irq_delay_pending() const { return stat_irq_delay_active_ != 0; }
    int stat_irq_delay_dots() const { return stat_irq_delay_; }

    const uint8_t* vram_data() const { return &vram_[0][0]; }
    const uint32_t* framebuffer() const { return framebuffer_; }
    uint32_t* framebuffer() { return framebuffer_; }
    uint32_t pixel(int x, int y) const { return framebuffer_[y * kWidth + x]; }
    // 2-bit DMG shade per pixel from the most recent rendered frame (used by
    // the SGB colour composer).
    const uint8_t* sgb_shades() const { return sgb_shade_; }

    bool frame_complete() const { return frame_complete_ != 0; }
    void clear_frame_complete() { frame_complete_ = 0; }

    // True once after mode 0 (HBlank) was entered; used to drive HDMA.
    bool take_mode0_event() {
        const bool v = mode0_event_ != 0;
        mode0_event_ = 0;
        return v;
    }
    bool in_mode0_now() const { return lcd_enabled() && line_ < kHeight && mode_ == 0; }

    uint8_t vram_bank() const { return vbk_; }
    int bg_fifo_count() const { return bg_fifo_count_; }
    int obj_fifo_count() const { return obj_fifo_count_; }
    bool lcd_first_frame() const { return lcd_first_frame_ != 0; }
    // True while the first scanline after LCD on is in its hidden OAM scan:
    // STAT reads mode 0, no mode-2 interrupt, OAM/VRAM are accessible.
    bool first_line_scan() const {
        return lcd_enabled() && lcd_first_frame_ != 0 && line_ == 0 && mode_ == 2;
    }
    bool lcd_off_glitch_active() const { return lcd_off_glitch_ != 0; }
    int lcd_off_dots() const { return lcd_off_dots_; }
    bool lcd_off_held() const { return lcd_off_held_ != 0; }
    bool dmg_glitch_frame() const { return dmg_render_glitch_ != 0; }

    void serialize(StateIO& s, bool legacy_round16 = false);
    // Round 28 extension tail: frozen LYC=LY comparison latch (LCD off) and
    // the one-M-cycle delayed STAT mode-interrupt edge.
    void serialize_round28(StateIO& s);
    void reset_round28_state();
    // Round 31 extension tail: CGB hardware revision and the folded extra-OAM
    // RAM of revisions 0/A/B/C and D (96 canonical bytes; zero on E).
    void serialize_round31(StateIO& s);
    void reset_round31_state();
    // Round 35 extension tail: effective OPRI priority latch (1 byte).
    void serialize_round35(StateIO& s);
    void reset_round35_state();
    // Round 36 extension tail: captured CGB STOP video-memory lock byte.
    void serialize_round36(StateIO& s);
    void reset_round36_state();
    // Round 36 CGB STOP state: capture the frozen video-memory locks from
    // the PPU mode at STOP entry and clear them when STOP ends. On DMG the
    // whole PPU is frozen by GameBoy instead. An LCD off/on during STOP
    // clears the frozen locks (model value; hardware cannot write LCDC
    // while the CPU is stopped).
    void enter_cpu_stop(bool cgb_hardware);
    void leave_cpu_stop();
    uint8_t stop_locks() const { return stop_locks_; }
    bool ppu_oam_blocked_by_stop() const {
        return stop_locks_ == kStopLockAllBlocked || stop_locks_ == kStopLockOamBlocked;
    }
    bool ppu_vram_blocked_by_stop() const { return stop_locks_ == kStopLockAllBlocked; }
    bool ppu_palette_blocked_by_stop() const { return stop_locks_ == kStopLockAllBlocked; }
    // Loads PPU state from old layouts 1/2/31-33/4 (round 1-8 formats).
    void deserialize_legacy(StateIO& s, int layout);

private:
    IrqSink* irq_;
    bool cgb_ = false;
    bool compat_ = false;
    bool color_correction_ = false;
    bool oam_bug_enabled_ = true;

    // Registers
    uint8_t lcdc_ = 0;
    uint8_t stat_ = 0;  // interrupt enable bits 3-6 only
    uint8_t scy_ = 0;
    uint8_t scx_ = 0;
    uint8_t lyc_ = 0;
    uint8_t bgp_ = 0xFC;
    uint8_t obp0_ = 0xFF;
    uint8_t obp1_ = 0xFF;
    uint8_t wy_ = 0;
    uint8_t wx_ = 0;
    uint8_t vbk_ = 0;
    uint8_t bcps_ = 0;  // bit 7 auto-increment, bits 0-5 index
    uint8_t ocps_ = 0;
    // FF6C OPRI (CGB mode only): bit 0 = 0 -> CGB OAM-index object priority,
    // 1 -> DMG X-then-OAM priority. Reset value 0 (CGB-style). In Non-CGB
    // mode the register reads $FF and writes are ignored (Pan Docs "GBC
    // Enhancements"; SameBoy memory.c GB_IO_OPRI + display.c overlay).
    uint8_t opri_ = 0;
    // Effective object priority latch (bit 0: 0=CGB OAM index, 1=DMG X).
    // Separate from the readable OPRI register; round 35, persisted in
    // GB27 v7. Old states restore it from opri_.
    uint8_t opri_priority_ = 0;
    bool opri_priority_unlocked_ = false;  // derived, not serialized
    uint8_t stop_locks_ = kStopLockNone;  // CGB STOP frozen locks (round 36)
    uint8_t cgb_revision_ = kCgbRevisionE;
    uint8_t extra_oam_[0x60] = {};

    // Timing state
    uint8_t line_ = 0;
    int16_t dot_ = 0;
    uint8_t mode_ = 0;
    uint8_t stat_line_ = 0;
    uint8_t window_line_ = 0;
    uint8_t render_win_line_ = 0;  // window line used for the current scanline
    uint8_t frame_complete_ = 0;
    uint8_t mode0_event_ = 0;

    // OAM scan (mode 2) and latched sprites for the current scanline.
    uint8_t scan_count_ = 0;
    uint8_t scan_index_ = 0;
    uint8_t scan_sprites_[10] = {};     // OAM indices selected during mode 2
    uint8_t line_count_ = 0;
    uint8_t line_oam_[10][4] = {};      // latched OAM bytes (OAM order)
    uint8_t line_oam_index_[10] = {};   // original OAM indices
    uint8_t fetch_order_[10] = {};      // indices into line_oam_, sorted by X
    uint8_t fetch_count_ = 0;           // sprites with X < 168
    uint8_t fetch_pos_ = 0;
    uint8_t sprite_fetch_count_ = 0;
    uint8_t last_sprite_fetch_oam_ = 0xFF;
    bool oam_dma_active_ = false;  // transient: set by GameBoy while DMA runs

    // Pixel FIFOs (16 entries each, pushed in 8-pixel tile chunks).
    struct BgPixel {
        uint8_t color = 0;    // 2-bit colour index
        uint8_t palette = 0;  // CGB palette 0-7
        uint8_t priority = 0; // CGB BG attribute bit 7
    };
    struct ObjPixel {
        uint8_t valid = 0;
        uint8_t color = 0;
        uint8_t palette = 0;
        uint8_t priority = 0;
        uint8_t oam_index = 0xFF;
        int8_t sx = 0;
    };
    static constexpr int kFifoSize = 16;
    BgPixel bg_fifo_[kFifoSize] = {};
    int16_t bg_fifo_head_ = 0;
    int16_t bg_fifo_count_ = 0;
    uint8_t bg_discard_ = 0;
    ObjPixel obj_fifo_[kFifoSize] = {};
    int16_t obj_fifo_count_ = 0;
    ObjPixel sprite_pending_[8] = {};
    uint8_t sprite_pending_valid_ = 0;
    int8_t sprite_pending_sx_ = 0;

    // Background/window fetcher and data latches (mode 3).
    uint8_t bg_fetcher_step_ = 0;       // 0 tile, 1 low, 2 high, 3 sleep, 4 push wait
    uint8_t bg_fetcher_timer_ = 2;      // dots left in the current 2-dot step
    uint8_t bg_fetch_window_ = 0;
    uint16_t bg_fetch_offset_ = 0;      // pixels fetched from the BG map
    uint16_t win_fetch_offset_ = 0;     // pixels fetched from the window map
    uint8_t bg_fetch_tile_ = 0;
    uint8_t bg_fetch_attr_ = 0;
    uint8_t bg_fetch_bank_ = 0;
    uint8_t bg_fetch_lo_ = 0;
    uint8_t bg_fetch_hi_ = 0;
    uint16_t bg_fetch_row_addr_ = 0;
    uint8_t window_started_ = 0;
    uint8_t window_line_counted_ = 0;
    uint8_t wy_triggered_ = 0;           // WY==LY latched for this frame
    uint8_t window_wx_pending_ = 0;      // WX changed after window start
    uint8_t bg_glitch_pixel_pending_ = 0;  // insert colour-0 pixel
    int16_t pixel_x_ = 0;               // next pixel to emit
    int16_t first_pixel_dot_ = kMode2End + kMode3StartupDots;
    int16_t stall_dots_ = 0;            // remaining window/sprite fetch stall dots
    int16_t mode3_length_ = kMode3BaseDots;  // duration of the current/last mode 3

    // LCD enable/disable quirks: first frame blank after enable, DMG glitch
    // frame after a mid-frame disable, CGB last-frame hold while off.
    uint8_t lcd_first_frame_ = 0;
    uint8_t lcd_off_glitch_ = 0;
    uint8_t lcd_off_held_ = 0;
    uint8_t dmg_render_glitch_ = 0;
    uint8_t dmg_off_midframe_ = 0;
    int32_t lcd_off_dots_ = 0;

    // DMG spurious STAT interrupt write quirk (as if 0x78 were written for
    // one M-cycle / 4 dots, then the real value).
    uint8_t stat_write_value_ = 0;
    uint8_t stat_write_ticks_ = 0;
    // Cached LY=LYC comparison (STAT bit 2). The comparison clock stops while
    // the LCD is off, so the bit keeps its last value and LYC writes have no
    // effect until the LCD is re-enabled.
    uint8_t lyc_match_ = 0;
    // STAT mode-interrupt delay: an automatic mode 0/1/2 rising edge is
    // requested one CPU M-cycle later (4 base dots normal, 2 dots in CGB
    // double speed). LYC matches and STAT writes stay immediate.
    bool double_speed_ = false;
    uint8_t stat_irq_delay_ = 0;
    uint8_t stat_irq_delay_active_ = 0;

    // Memories. OAM is 20 rows of 8 bytes (Pan Docs); corrupt_oam_row maps
    // dot/4 clamped to 0..19, so the last mode-2 M-cycle (dots 76..79) uses
    // row 19, not SameBoy's internal 0xA0 end marker.
    uint8_t vram_[2][0x2000] = {};
    uint8_t oam_[0xA0] = {};
    uint8_t bg_cram_[64] = {};
    uint8_t obj_cram_[64] = {};
    uint32_t framebuffer_[kWidth * kHeight] = {};
    uint8_t sgb_shade_[kWidth * kHeight] = {};
    uint32_t dmg_colors_[4] = {0xFF9BBC0F, 0xFF8BAC0F, 0xFF306230, 0xFF0F380F};

    int effective_ly() const;
    void start_lcd();
    void stop_lcd();
    void latch_wy_condition();
    void advance_line();
    void reset_oam_scan();
    void set_mode(uint8_t mode);
    bool stat_irq_line() const;
    void refresh_lyc_match();
    void update_stat_irq(bool delay_mode_edge = false);
    void advance_stat_write(int dots);
    void advance_stat_delay(int dots);
    void scan_oam_to(int target_dot);
    void begin_mode3();
    void init_bg_fetcher(bool window);
    void advance_bg_fetcher();
    void fetch_bg_tile_start();
    bool try_push_bg_tile();
    void pop_bg();
    void start_sprite_fetch(int slot);
    void push_sprite_pending();
    void pop_obj();
    uint32_t mix_pixel(const BgPixel& bg, const ObjPixel& obj, uint8_t* shade_out = nullptr) const;
    void corrupt_oam_row(bool read);
    uint8_t extra_oam_addr(uint8_t addr) const;
    void blank_framebuffer();
    void step_mode3_dot();
    void init_compat_palettes();
    bool dmg_silicon() const { return !cgb_ && !compat_; }
    int line_length() const {
        // Only DMG silicon shortens the first line to 454 dots. CGB mode and
        // CGB DMG-compatibility mode keep 456 dots on line 0, so the first
        // line has the same length as lines 1, 2, ... (tested in round 32).
        return (dmg_silicon() && lcd_first_frame_ != 0 && line_ == 0)
                   ? kFirstLineLength : kCyclesPerLine;
    }
    uint8_t ppu_read_vram(uint8_t bank, uint16_t addr) const;
    uint32_t cram_color(const uint8_t* cram, uint8_t palette, uint8_t index) const;
    uint32_t dmg_color(uint8_t index) const;
    uint32_t correct_color(uint32_t argb) const;
    static uint32_t rgb555_to_rgb(uint16_t color);
};

}  // namespace polycore::gb
