// Sega Master System / Game Gear cartridge mappers.
// SegaMapper: registers $FFFC-$FFFF (RAM-mirrored):
//   $FFFC: b7 ROM write enable (flash), b4 RAM enable C000-FFFF (cart RAM),
//          b3 RAM enable 8000-BFFF, b2 RAM bank, b1-0 bank shift
//   $FFFD/$FFFE/$FFFF: 16 KiB ROM banks for slots 0/1/2.
//   Reset: FFFC=00, FFFD=00, FFFE=01, FFFF=02.
// CodemastersMapper: writes anywhere in slot 0/1/2 ($0000-$3FFF, $4000-$7FFF,
//   $8000-$BFFF) select that slot's 16 KiB bank; reset banks 0,1,0; no first-1KB
//   protection and no RAM mirror. A slot-1 write with bit 7 set maps 8 KiB
//   cartridge RAM at $A000-$BFFF (Ernie Els Golf).
// Flash extension: slot-0 register bit 7 is the flash write-enable latch. While
//   it is set, writes to slots 1/2 program the currently mapped flash ROM
//   instead of changing the bank register; a slot-0 write with bit 7 clear
//   disables it again.
// Battery option: cartridge RAM is preserved across reset() when battery is true.

function readWrapped(rom, offset) {
  const len = rom.length;
  if (len === 0) return 0xff;
  return rom[((offset % len) + len) % len];
}

export class SegaMapper {
  constructor(rom, options = {}) {
    this.kind = 'sega';
    this.flash = !!options.flash;
    this.rom = this.flash ? Uint8Array.from(rom) : rom;
    this.ram = new Uint8Array(0x2000); // 8 KiB system RAM ($C000-$DFFF)
    this.cartRam = new Uint8Array(0x4000); // two 8 KiB cartridge RAM banks
    this.hasCartRam = options.cartRam !== false;
    this.battery = options.battery === true;
    this.reset();
  }

  reset() {
    this.fffc = 0x00;
    this.fffd = 0x00;
    this.fffe = 0x01;
    this.ffff = 0x02;
    this.ram.fill(0);
    if (!this.battery) this.cartRam.fill(0);
  }

  setRom(rom) { this.rom = rom; }

  readRomBanked(offset) {
    return readWrapped(this.rom, offset);
  }

  romOffset(addr) {
    const shift = this.fffc & 3;
    if (addr < 0x0400) return addr;
    if (addr < 0x4000) return ((this.fffd << shift) * 0x4000) + addr;
    if (addr < 0x8000) return ((this.fffe << shift) * 0x4000) + (addr - 0x4000);
    return ((this.ffff << shift) * 0x4000) + (addr - 0x8000);
  }

  read(addr) {
    addr &= 0xffff;
    if (addr < 0xc000) {
      if (addr >= 0x8000 && (this.fffc & 0x08) && this.hasCartRam) {
        const bank = (this.fffc & 0x04) ? 0x2000 : 0;
        return this.cartRam[((addr - 0x8000) & 0x1fff) + bank];
      }
      return this.readRomBanked(this.romOffset(addr));
    }
    if (addr >= 0xfffc) {
      // Mapper registers are readable through the RAM mirror.
      return this.ram[addr & 0x1fff];
    }
    if ((this.fffc & 0x10) && this.hasCartRam) {
      // Cartridge RAM mapped into $C000-$FFFF (system RAM should be disabled).
      const bank = (this.fffc & 0x04) ? 0x2000 : 0;
      return this.cartRam[((addr - 0xc000) & 0x1fff) + bank];
    }
    return this.ram[addr & 0x1fff];
  }

  write(addr, val) {
    addr &= 0xffff; val &= 0xff;
    if (addr >= 0xc000) {
      if (addr >= 0xfffc) {
        this.ram[addr & 0x1fff] = val;
        this.writeRegister(addr & 3, val);
        return;
      }
      if ((this.fffc & 0x10) && this.hasCartRam) {
        const bank = (this.fffc & 0x04) ? 0x2000 : 0;
        this.cartRam[((addr - 0xc000) & 0x1fff) + bank] = val;
        return;
      }
      this.ram[addr & 0x1fff] = val;
      return;
    }
    if (addr >= 0x8000 && (this.fffc & 0x08) && this.hasCartRam) {
      const bank = (this.fffc & 0x04) ? 0x2000 : 0;
      this.cartRam[((addr - 0x8000) & 0x1fff) + bank] = val;
      return;
    }
    // Flash carts accept ROM writes only when $FFFC bit 7 (ROM write enable) is set.
    if (this.flash && (this.fffc & 0x80)) {
      const off = this.romOffset(addr);
      const len = this.rom.length;
      if (len > 0) this.rom[((off % len) + len) % len] = val;
    }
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
      kind: 'sega', flash: this.flash, battery: this.battery,
      fffc: this.fffc, fffd: this.fffd, fffe: this.fffe, ffff: this.ffff,
      ram: Array.from(this.ram), cartRam: Array.from(this.cartRam),
      flashRom: this.flash ? Array.from(this.rom) : null
    };
  }
  loadState(s) {
    this.fffc = s.fffc; this.fffd = s.fffd; this.fffe = s.fffe; this.ffff = s.ffff;
    this.ram.set(s.ram); this.cartRam.set(s.cartRam);
    if (s.battery !== undefined) this.battery = !!s.battery;
    if (this.flash && s.flashRom) this.rom = Uint8Array.from(s.flashRom);
  }
}

export class CodemastersMapper {
  constructor(rom, options = {}) {
    this.kind = 'codemasters';
    this.flash = !!options.flash;
    this.rom = this.flash ? Uint8Array.from(rom) : rom;
    this.ram = new Uint8Array(0x2000);
    this.cartRam = new Uint8Array(0x2000); // 8 KiB cartridge RAM ($A000-$BFFF)
    this.hasCartRam = options.cartRam !== false;
    this.battery = options.battery === true;
    this.reset();
  }

  reset() {
    this.banks = [0, 1, 0];
    this.ram.fill(0);
    if (!this.battery) this.cartRam.fill(0);
  }

  flashWriteEnabled() { return this.flash && (this.banks[0] & 0x80) !== 0; }

  setRom(rom) { this.rom = rom; }

  readRomBanked(offset) {
    return readWrapped(this.rom, offset);
  }

  read(addr) {
    addr &= 0xffff;
    if (addr >= 0xc000) return this.ram[addr & 0x1fff];
    if (addr >= 0xa000 && (this.banks[1] & 0x80) && this.hasCartRam) {
      return this.cartRam[(addr - 0xa000) & 0x1fff];
    }
    const slot = addr < 0x4000 ? 0 : addr < 0x8000 ? 1 : 2;
    const bank = this.banks[slot] & 0x3f;
    return this.readRomBanked(bank * 0x4000 + (addr & 0x3fff));
  }

  write(addr, val) {
    addr &= 0xffff; val &= 0xff;
    if (addr >= 0xc000) {
      this.ram[addr & 0x1fff] = val;
      return;
    }
    if (addr >= 0xa000 && (this.banks[1] & 0x80) && this.hasCartRam) {
      this.cartRam[(addr - 0xa000) & 0x1fff] = val;
      return;
    }
    // Flash programming: while slot-0 bit 7 is set, writes outside slot 0 go
    // to the mapped flash ROM and leave the bank registers untouched.
    if (this.flashWriteEnabled() && addr >= 0x4000) {
      const bank = (addr < 0x8000 ? this.banks[1] : this.banks[2]) & 0x3f;
      const off = bank * 0x4000 + (addr & 0x3fff);
      const len = this.rom.length;
      if (len > 0) this.rom[((off % len) + len) % len] = val;
      return;
    }
    if (addr < 0x4000) { this.banks[0] = val; return; }
    if (addr < 0x8000) { this.banks[1] = val; return; }
    this.banks[2] = val;
  }

  saveState() {
    return {
      kind: 'codemasters', flash: this.flash, battery: this.battery,
      banks: this.banks.slice(),
      ram: Array.from(this.ram), cartRam: Array.from(this.cartRam),
      flashRom: this.flash ? Array.from(this.rom) : null
    };
  }
  loadState(s) {
    this.banks = s.banks.slice();
    this.ram.set(s.ram); this.cartRam.set(s.cartRam);
    if (s.battery !== undefined) this.battery = !!s.battery;
    if (this.flash && s.flashRom) this.rom = Uint8Array.from(s.flashRom);
  }
}

export default SegaMapper;
