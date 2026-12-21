// PolyCore GB headless runner.
// Usage: gb_runner <rom.gb> [frames=120] [frame.ppm]

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"

using namespace polycore::gb;

namespace {

bool write_ppm(const std::string& path, const uint32_t* fb) {
    std::ofstream out(path, std::ios::binary);
    if (!out) return false;
    out << "P6\n160 144\n255\n";
    for (int i = 0; i < 160 * 144; ++i) {
        const uint32_t p = fb[i];
        const char rgb[3] = {static_cast<char>((p >> 16) & 0xFF),
                             static_cast<char>((p >> 8) & 0xFF),
                             static_cast<char>(p & 0xFF)};
        out.write(rgb, 3);
    }
    return static_cast<bool>(out);
}

}  // namespace

int main(int argc, char** argv) {
    if (argc < 2) {
        std::printf("usage: gb_runner <rom.gb> [frames=120] [frame.ppm]\n");
        return 1;
    }
    const std::string rom_path = argv[1];
    const int frames = argc > 2 ? std::atoi(argv[2]) : 120;
    const std::string ppm_path = argc > 3 ? argv[3] : "";

    std::ifstream in(rom_path, std::ios::binary);
    if (!in) {
        std::fprintf(stderr, "error: cannot open %s\n", rom_path.c_str());
        return 1;
    }
    std::vector<uint8_t> rom((std::istreambuf_iterator<char>(in)),
                             std::istreambuf_iterator<char>());

    GameBoy gb;
    std::string error;
    if (!gb.load_rom(std::move(rom), &error)) {
        std::fprintf(stderr, "error: %s\n", error.c_str());
        return 1;
    }

    const char* mapper_names[] = {"ROM-only", "MBC1", "MBC2", "MBC3", "MBC5", "Unsupported"};
    std::printf("PolyCore GB | title=\"%s\" | mapper=%s | mode=%s\n", gb.header().title.c_str(),
                mapper_names[static_cast<int>(gb.mapper())], gb.is_cgb() ? "CGB" : "DMG");

    int total_cycles = 0;
    size_t total_audio_frames = 0;
    for (int i = 0; i < frames; ++i) {
        total_cycles += gb.run_frame();
        total_audio_frames += gb.audio_samples().size() / 2;
        gb.clear_audio_samples();
    }
    std::printf("frames=%d avg_cycles=%.1f serial_bytes=%zu audio_frames=%zu\n", frames,
                frames > 0 ? static_cast<double>(total_cycles) / frames : 0.0,
                gb.serial_log().size(), total_audio_frames);

    if (!gb.serial_log().empty()) {
        std::printf("serial: ");
        for (uint8_t b : gb.serial_log()) {
            if (b >= 0x20 && b < 0x7F) {
                std::putchar(b);
            } else {
                std::printf("\\x%02X", b);
            }
        }
        std::printf("\n");
    }

    if (!ppm_path.empty()) {
        if (!write_ppm(ppm_path, gb.framebuffer())) {
            std::fprintf(stderr, "error: cannot write %s\n", ppm_path.c_str());
            return 1;
        }
        std::printf("frame written to %s\n", ppm_path.c_str());
    }
    return 0;
}
