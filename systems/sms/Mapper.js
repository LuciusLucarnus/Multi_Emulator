// Sega Memory Mapper (and Codemasters detection via header).
// Registers at $FFFC-$FFFF (RAM-mirrored):
//   $FFFC: b7 ROM write enable, b4 RAM enable C000-FFFF (cartridge), b3 RAM enable 8000-BFFF,
//          b2 RAM bank, b1-0 bank shift
//   $FFFD/$FFFE/$FFFF: 16 KiB ROM banks for slots 0 ($0400-$3FFF), 1, 2.
// Reset: FFFC=00, FFFD=00, FFFE=01, FFFF=02.

export class SegaMapper {
  constructor(rom, options = {}) {
    this.rom = rom;
    this.ram = new Uint8Array(0x2000); // 8 KiB system RAM ($C000-$DFFF)
    this.cartRam = new Uint8Array(0x4000); // two 8 KiB cartridge RAM banks
    this.hasCartRam = options.cartRam !== false;
    this.reset();
  }

  reset() {
    this.fffc = 0x00;
    this.fffd = 0x00;
    this.fffe = 0x01;
    this.ffff = 0x02;
    this.ram.fill(0);
    this.cartRam.fill(0);
  }

  setRom(rom) { this.rom = rom; }

  readRomBanked(offset) {
    const len = this.rom.length;
    if (len === 0) return 0xff;
    return this.rom[((offset % len) + len) % len];
  }

  read(addr) {
    addr &= 0xffff;
    if (addr < 0xc000) {
      if (addr >= 0x8000 && (this.fffc & 0x08) && this.hasCartRam) {
        const bank = (this.fffc & 0x04) ? 0x2000 : 0;
        return this.cartRam[((addr - 0x8000) & 0x1fff) + bank];
      }
      const shift = this.fffc & 3;
      if (addr < 0x0400) return this.readRomBanked(addr);
      if (addr < 0x4000) {
        const bank = (this.fffd << shift);
        return this.readRomBanked(bank * 0x4000 + addr);
      }
      if (addr < 0x8000) {
        const bank = (this.fffe << shift);
        return this.readRomBanked(bank * 0x4000 + (addr - 0x4000));
      }
      const bank = (this.ffff << shift);
      return this.readRomBanked(bank * 0x4000 + (addr - 0x8000));
    }
    if (addr >= 0xfffc && addr <= 0xffff) {
      // Mapper registers are readable through the RAM mirror.
      return this.ram[addr & 0x1fff];
    }
    return this.ram[addr & 0x1fff];
  }

  write(addr, val) {
    addr &= 0xffff; val &= 0xff;
    if (addr >= 0xc000) {
      this.ram[addr & 0x1fff] = val;
      if (addr >= 0xfffc) this.writeRegister(addr & 3, val);
      return;
    }
    if (addr >= 0x8000 && (this.fffc & 0x08) && this.hasCartRam) {
      const bank = (this.fffc & 0x04) ? 0x2000 : 0;
      this.cartRam[((addr - 0x8000) & 0x1fff) + bank] = val;
      return;
    }
    // ROM area writes are ignored (ROM write enable only matters for flash carts).
  }

  writeRegister(reg, val) {
    switch (reg) {
      case 0: this.fffc = val; break;
      case 1: this.fffd = val & 0x3f; break;
      case 2: this.fffe = val & 0x3f; break;
      case 3: this.ffff = val & 0x3f; break;
    }
  }

  saveState() {
    return {
      fffc: this.fffc, fffd: this.fffd, fffe: this.fffe, ffff: this.ffff,
      ram: Array.from(this.ram), cartRam: Array.from(this.cartRam)
    };
  }
  loadState(s) {
    this.fffc = s.fffc; this.fffd = s.fffd; this.fffe = s.fffe; this.ffff = s.ffff;
    this.ram.set(s.ram); this.cartRam.set(s.cartRam);
  }
}

export default SegaMapper;
