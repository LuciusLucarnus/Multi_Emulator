/**
 * PolyCore – PlayStation 1 memory card (128 KiB RAM card, JOY byte protocol),
 * Round 50.
 *
 * Sources: PSX-SPX "Controllers and Memory Cards" / "Memory Card Read/Write
 * Commands" (https://psx-spx.consoledev.net/dev/ps1/sio/controllersandmemorycards/),
 * psx.wiki Memory Card. The card rides on SIO0 (/JOY) with the memory-card
 * address byte 81h. There is one card object per controller port in Sio.js
 * (port 1 has a card by default, port 2 is empty); an absent card never
 * acknowledges 81h and returns FFh for every byte.
 *
 * Protocol (byte stream while /CS is selected):
 * - 81h address -> dummy response FFh, /ACK
 * - 52h Read / 57h Write / 53h Get ID -> FLAG byte (power-up 08h, bit3 "new
 *   card" is cleared by the first successful write), /ACK
 * - Read:  5Ah 5Dh | address MSB, LSB | 5Ch 5Dh | confirmed MSB, LSB |
 *   128 data bytes | checksum (MSB xor LSB xor all data bytes) | 47h (G)
 * - Write: host sends 128 data bytes + checksum; replies echo the sent byte
 *   (the "(pre)" bytes); then 5Ch 5Dh and 47h (good), 4Eh (bad checksum) or
 *   FFh (invalid sector). Data is stored only when the address is < 400h
 *   and the checksum is correct.
 * - Get ID: 5Ah 5Dh 5Ch 5Dh 04h 00h 00h 80h (Sony ID: 0400h sectors,
 *   0080h bytes/sector modelled as these fixed bytes).
 * - Invalid sector number: confirmed address FFFFh and no data/end byte;
 *   write ends with FFh and stores nothing.
 * - ACK is returned for every byte that has a following response byte; the
 *   last end byte has no ACK (like the pad's last button byte).
 *
 * Model values: byte transfer timing stays the SIO model delay
 * (SIO_ACK_DELAY_CYCLES=100 cycles), the Sony read extra delay of ~31000
 * cycles after byte 7 is not modelled, and there is no write protection tab
 * or sector wear model. Card content is 1024 sectors x 128 bytes = 128 KiB.
 */
export const MEMORY_CARD_SIZE = 128 * 1024;
export const MEMORY_CARD_SECTOR_SIZE = 128;
export const MEMORY_CARD_SECTOR_COUNT = MEMORY_CARD_SIZE / MEMORY_CARD_SECTOR_SIZE;
export const MEMORY_CARD_ADDRESS = 0x81;
export const MEMORY_CARD_READ = 0x52;
export const MEMORY_CARD_WRITE = 0x57;
export const MEMORY_CARD_GET_ID = 0x53;
export const MEMORY_CARD_FLAG_NEW = 0x08;
export const MEMORY_CARD_ID1 = 0x5a;
export const MEMORY_CARD_ID2 = 0x5d;
export const MEMORY_CARD_ACK1 = 0x5c;
export const MEMORY_CARD_ACK2 = 0x5d;
export const MEMORY_CARD_GOOD = 0x47;
export const MEMORY_CARD_BAD_CHECKSUM = 0x4e;
export const MEMORY_CARD_BAD_SECTOR = 0xff;
export const MEMORY_CARD_ID_BYTES = Object.freeze([0x5a, 0x5d, 0x5c, 0x5d, 0x04, 0x00, 0x00, 0x80]);

export const MEMORY_CARD_SAVE_STATE_VERSION = 1;
export const MEMORY_CARD_PAGE_SIZE = 4096;

export const MEMORY_CARD_NOT_MODELLED = Object.freeze([
  'SIO byte timing stays the SIO_ACK_DELAY_CYCLES=100 model delay; the Sony read extra delay (~31000 cycles after byte 7) is not modelled',
  'no write-protect tab, no sector wear/flash write timing, no multi-sector directory semantics (only raw 128-byte sectors)',
  'card insertion/removal is a host operation (Sio cards array); no hot-plug detection timing',
  'Get ID returns the fixed Sony bytes 5A 5D 5C 5D 04 00 00 80',
]);

function checksumFor(address, data) {
  let sum = (address >>> 8) & 0xff;
  sum ^= address & 0xff;
  for (let i = 0; i < data.length; i++) sum ^= data[i] & 0xff;
  return sum & 0xff;
}

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(text) {
  const clean = String(text).replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') return Uint8Array.from(Buffer.from(clean, 'base64'));
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export class MemoryCard {
  constructor(options = {}) {
    this.data = new Uint8Array(MEMORY_CARD_SIZE);
    if (options.data) {
      const source = options.data instanceof Uint8Array ? options.data : Uint8Array.from(options.data);
      this.data.set(source.subarray(0, MEMORY_CARD_SIZE));
    }
    this.flag = (options.flag ?? MEMORY_CARD_FLAG_NEW) & 0xff;
    this.counters = {
      bytes: 0,
      reads: 0,
      writes: 0,
      getIds: 0,
      checksumErrors: 0,
      badSectors: 0,
      invalidCommands: 0,
      sessions: 0,
    };
    this.resetSession();
  }

  /** Start a new /CS session (keeps card data, flag and counters). */
  resetSession() {
    this.state = 0;
    this.command = null;
    this.address = 0;
    this.addressHigh = 0;
    this.invalidAddress = false;
    this.readData = null;
    this.readPos = 0;
    this.readChecksum = 0;
    this.writeBuffer = null;
    this.writePos = 0;
    this.writeChecksum = 0;
    this.writeGood = false;
    this.done = false;
    this.counters.sessions++;
    return this;
  }

  sector(sectorNumber) {
    const index = Number(sectorNumber);
    if (!Number.isInteger(index) || index < 0 || index >= MEMORY_CARD_SECTOR_COUNT) return null;
    return this.data.subarray(index * MEMORY_CARD_SECTOR_SIZE, (index + 1) * MEMORY_CARD_SECTOR_SIZE);
  }

  readSector(sectorNumber) {
    const view = this.sector(sectorNumber);
    return view ? Uint8Array.from(view) : null;
  }

  writeSector(sectorNumber, bytes) {
    const view = this.sector(sectorNumber);
    if (!view) return false;
    const source = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? []);
    const copy = new Uint8Array(MEMORY_CARD_SECTOR_SIZE);
    copy.set(source.subarray(0, MEMORY_CARD_SECTOR_SIZE));
    view.set(copy);
    return true;
  }

  sectorChecksum(sectorNumber, bytes = null) {
    const view = bytes ? (bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes)) : this.sector(sectorNumber);
    if (!view) return null;
    return checksumFor(sectorNumber, view);
  }

  _result(response, ack, addressed = true) {
    return { response: response & 0xff, ack: !!ack, addressed, device: 'card' };
  }

  _enterRead() {
    if (this.address >= MEMORY_CARD_SECTOR_COUNT) {
      this.invalidAddress = true;
      this.state = 8;
      return;
    }
    this.invalidAddress = false;
    this.readData = Uint8Array.from(this.data.subarray(
      this.address * MEMORY_CARD_SECTOR_SIZE,
      (this.address + 1) * MEMORY_CARD_SECTOR_SIZE,
    ));
    this.readPos = 0;
    this.readChecksum = checksumFor(this.address, this.readData);
    this.state = 6;
  }

  _endTransfer() {
    this.done = true;
    this.state = 99;
  }

  /**
   * Exchange one byte while selected. Returns {response, ack, addressed}.
   */
  exchange(byte) {
    const value = Number(byte) & 0xff;
    this.counters.bytes++;
    if (this.done) return this._result(0xff, false);
    switch (this.state) {
      case 0: // wait for address 81h
        if (value === MEMORY_CARD_ADDRESS) {
          this.state = 1;
          return this._result(0xff, true);
        }
        return this._result(0xff, false, false);
      case 1: // command
        if (value === MEMORY_CARD_READ) {
          this.command = 'read';
          this.state = 2;
          this.counters.reads++;
          return this._result(this.flag, true);
        }
        if (value === MEMORY_CARD_WRITE) {
          this.command = 'write';
          this.state = 2;
          return this._result(this.flag, true);
        }
        if (value === MEMORY_CARD_GET_ID) {
          this.command = 'id';
          this.state = 2;
          this.counters.getIds++;
          return this._result(this.flag, true);
        }
        this.counters.invalidCommands++;
        this._endTransfer();
        return this._result(0xff, false);
      case 2: // ID1
        this.state = 3;
        return this._result(MEMORY_CARD_ID1, true);
      case 3: // ID2
        if (this.command === 'id') {
          this.state = 20;
        } else {
          this.state = 4;
        }
        return this._result(MEMORY_CARD_ID2, true);
      case 20: this.state = 21; return this._result(MEMORY_CARD_ACK1, true);
      case 21: this.state = 22; return this._result(MEMORY_CARD_ACK2, true);
      case 22: this.state = 23; return this._result(MEMORY_CARD_ID_BYTES[4], true);
      case 23: this.state = 24; return this._result(MEMORY_CARD_ID_BYTES[5], true);
      case 24: this.state = 25; return this._result(MEMORY_CARD_ID_BYTES[6], true);
      case 25:
        this._endTransfer();
        return this._result(MEMORY_CARD_ID_BYTES[7], false);
      case 4: // address MSB
        this.addressHigh = value;
        this.state = 5;
        return this._result(0x00, true);
      case 5: // address LSB ("pre" reply = previous byte sent, the address MSB)
        this.address = ((this.addressHigh << 8) | value) & 0xffff;
        if (this.command === 'read') this._enterRead();
        else {
          this.writeBuffer = new Uint8Array(MEMORY_CARD_SECTOR_SIZE);
          this.writePos = 0;
          this.writeChecksum = 0;
          this.state = 30;
        }
        return this._result(this.addressHigh, true);
      case 6: this.state = 7; return this._result(MEMORY_CARD_ACK1, true);
      case 7: this.state = 8; return this._result(MEMORY_CARD_ACK2, true);
      case 8: // confirmed address MSB
        if (this.invalidAddress) {
          this.state = 9;
          return this._result(0xff, true);
        }
        this.state = 9;
        return this._result((this.address >>> 8) & 0xff, true);
      case 9: // confirmed address LSB
        if (this.invalidAddress) {
          this.counters.badSectors++;
          this._endTransfer();
          return this._result(0xff, false);
        }
        this.state = 10;
        return this._result(this.address & 0xff, true);
      case 10: { // read data bytes 0..127
        const dataByte = this.readData[this.readPos];
        this.readPos++;
        if (this.readPos >= MEMORY_CARD_SECTOR_SIZE) this.state = 11;
        return this._result(dataByte, true);
      }
      case 11: // read checksum
        this.state = 12;
        return this._result(this.readChecksum, true);
      case 12: // read end byte
        this._endTransfer();
        return this._result(MEMORY_CARD_GOOD, false);
      case 30: { // write data bytes (echo)
        this.writeBuffer[this.writePos] = value;
        this.writeChecksum ^= value;
        this.writePos++;
        if (this.writePos >= MEMORY_CARD_SECTOR_SIZE) this.state = 31;
        return this._result(value, true);
      }
      case 31: { // write checksum byte; validate against addr XOR data
        const expected = ((this.address >>> 8) ^ (this.address & 0xff) ^ this.writeChecksum) & 0xff;
        this.writeGood = value === expected && this.address < MEMORY_CARD_SECTOR_COUNT;
        if (value !== expected) this.counters.checksumErrors++;
        if (this.address >= MEMORY_CARD_SECTOR_COUNT) this.counters.badSectors++;
        this.state = 32;
        return this._result(value, true);
      }
      case 32: this.state = 33; return this._result(MEMORY_CARD_ACK1, true);
      case 33: this.state = 34; return this._result(MEMORY_CARD_ACK2, true);
      case 34: { // write end byte
        let end;
        if (this.address >= MEMORY_CARD_SECTOR_COUNT) {
          end = MEMORY_CARD_BAD_SECTOR;
        } else if (!this.writeGood) {
          end = MEMORY_CARD_BAD_CHECKSUM;
        } else {
          this.data.set(this.writeBuffer, this.address * MEMORY_CARD_SECTOR_SIZE);
          this.flag &= ~MEMORY_CARD_FLAG_NEW;
          this.counters.writes++;
          end = MEMORY_CARD_GOOD;
        }
        this._endTransfer();
        return this._result(end, false);
      }
      default:
        return this._result(0xff, false);
    }
  }

  saveState() {
    const pages = [];
    for (let offset = 0; offset < MEMORY_CARD_SIZE; offset += MEMORY_CARD_PAGE_SIZE) {
      const end = Math.min(MEMORY_CARD_SIZE, offset + MEMORY_CARD_PAGE_SIZE);
      let nonZero = false;
      for (let i = offset; i < end; i++) {
        if (this.data[i] !== 0) {
          nonZero = true;
          break;
        }
      }
      if (nonZero) pages.push([offset / MEMORY_CARD_PAGE_SIZE, bytesToBase64(this.data.subarray(offset, end))]);
    }
    return {
      present: true,
      flag: this.flag & 0xff,
      state: this.state,
      command: this.command,
      address: this.address,
      addressHigh: this.addressHigh,
      invalidAddress: !!this.invalidAddress,
      readPos: this.readPos,
      readChecksum: this.readChecksum,
      readData: this.readData ? bytesToBase64(this.readData) : null,
      writeBuffer: this.writeBuffer ? bytesToBase64(this.writeBuffer) : null,
      writePos: this.writePos,
      writeChecksum: this.writeChecksum,
      writeGood: !!this.writeGood,
      done: !!this.done,
      counters: { ...this.counters },
      pageSize: MEMORY_CARD_PAGE_SIZE,
      pages,
    };
  }

  loadState(state) {
    this.data.fill(0);
    if (state && typeof state === 'object') {
      const pageSize = Number(state.pageSize) || MEMORY_CARD_PAGE_SIZE;
      if (Array.isArray(state.pages)) {
        for (const entry of state.pages) {
          if (!Array.isArray(entry) || entry.length < 2) continue;
          const pageIndex = Number(entry[0]);
          if (!Number.isInteger(pageIndex) || pageIndex < 0) continue;
          const offset = pageIndex * pageSize;
          if (offset >= MEMORY_CARD_SIZE) continue;
          const bytes = base64ToBytes(entry[1]);
          const length = Math.min(pageSize, MEMORY_CARD_SIZE - offset);
          this.data.set(bytes.subarray(0, length), offset);
        }
      }
      this.flag = Number(state.flag ?? MEMORY_CARD_FLAG_NEW) & 0xff;
      this.state = Math.max(0, Math.trunc(Number(state.state) || 0));
      this.command = state.command === 'read' || state.command === 'write' || state.command === 'id' ? state.command : null;
      this.address = Number(state.address) & 0xffff;
      this.addressHigh = Number(state.addressHigh) & 0xff;
      this.invalidAddress = !!state.invalidAddress;
      this.readPos = Math.max(0, Math.trunc(Number(state.readPos) || 0));
      this.readChecksum = Number(state.readChecksum) & 0xff;
      this.readData = typeof state.readData === 'string' && state.readData.length > 0
        ? base64ToBytes(state.readData)
        : null;
      this.writeBuffer = typeof state.writeBuffer === 'string' && state.writeBuffer.length > 0
        ? base64ToBytes(state.writeBuffer)
        : null;
      this.writePos = Math.max(0, Math.trunc(Number(state.writePos) || 0));
      this.writeChecksum = Number(state.writeChecksum) & 0xff;
      this.writeGood = !!state.writeGood;
      this.done = !!state.done;
      const saved = state.counters && typeof state.counters === 'object' ? state.counters : {};
      for (const key of Object.keys(this.counters)) {
        this.counters[key] = Math.max(0, Math.trunc(Number(saved[key]) || 0));
      }
    }
    return this;
  }

  resetPowerOn() {
    this.data.fill(0);
    this.flag = MEMORY_CARD_FLAG_NEW;
    this.counters = {
      bytes: 0, reads: 0, writes: 0, getIds: 0, checksumErrors: 0,
      badSectors: 0, invalidCommands: 0, sessions: 0,
    };
    this.resetSession();
    this.counters.sessions = 0;
    return this;
  }
}
