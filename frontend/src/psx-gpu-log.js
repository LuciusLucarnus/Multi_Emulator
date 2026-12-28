// @ts-check
// Pure GP0/GP1 command decoder for the PSX debugger command list.
//
// The PSX GPU core (`systems/psx/Gpu.js`) exposes GP0/GP1 writes but no command
// history. `psx-adapter.js` wraps the two write methods and records the last
// commands with their register address, raw word and the name decoded here.
// Names follow PSX-SPX (GP0 opcode groups 0-7, GP1 commands 00h..20h); unknown
// or reserved opcodes keep their raw number instead of being invented.

export const PSX_GP0_PORT = 0x1f801810;
export const PSX_GP1_PORT = 0x1f801814;

const hex2 = (value) => (value & 0xff).toString(16).toUpperCase().padStart(2, '0');
const hex4 = (value) => (value & 0xffff).toString(16).toUpperCase().padStart(4, '0');

/** Descriptive GP0 command name for one command word (first word of a command). */
export function psxGp0CommandName(word) {
  const w = word >>> 0;
  const op = w >>> 29;
  const byte = (w >>> 24) & 0xff;
  // GP0(E1h..E6h) live in opcode group 7.
  if (byte >= 0xe1 && byte <= 0xe6) {
    switch (byte) {
      case 0xe1: return 'Draw Mode';
      case 0xe2: return 'Texture Window';
      case 0xe3: return 'Draw Area Top Left';
      case 0xe4: return 'Draw Area Bottom Right';
      case 0xe5: return 'Draw Offset';
      default: return 'Mask Settings';
    }
  }
  switch (op) {
    case 0: {
      if (byte === 0x00) return 'NOP';
      if (byte === 0x01) return 'Clear Texture Cache';
      if (byte === 0x02) return 'Fill Rectangle';
      if (byte === 0x03) return 'NOP (unknown 03h)';
      if (byte === 0x1f) return 'IRQ Request';
      return `NOP (${hex2(byte)}h)`;
    }
    case 1: {
      const iip = (byte & 0x10) !== 0;
      const vtx = (byte & 0x08) !== 0;
      const tme = (byte & 0x04) !== 0;
      const abe = (byte & 0x02) !== 0;
      const tge = (byte & 0x01) !== 0;
      const parts = [vtx ? 'quad' : 'triangle', iip ? 'Gouraud' : 'flat'];
      if (tme) parts.push('textured');
      if (abe) parts.push('semi-transparent');
      if (tge) parts.push('raw');
      return `Polygon (${parts.join(', ')})`;
    }
    case 2: {
      const iip = (byte & 0x10) !== 0;
      const pll = (byte & 0x08) !== 0;
      const abe = (byte & 0x02) !== 0;
      const parts = [iip ? 'Gouraud' : 'flat'];
      if (abe) parts.push('semi-transparent');
      return `${pll ? 'Polyline' : 'Line'} (${parts.join(', ')})`;
    }
    case 3: {
      const siz = (byte >> 3) & 3;
      const tme = (byte & 0x04) !== 0;
      const abe = (byte & 0x02) !== 0;
      const tge = (byte & 0x01) !== 0;
      const size = ['variable size', '1x1', '8x8', '16x16'][siz];
      const parts = [size];
      if (tme) parts.push('textured');
      if (abe) parts.push('semi-transparent');
      if (tge) parts.push('raw');
      return `Rectangle (${parts.join(', ')})`;
    }
    case 4:
      return 'VRAM Copy';
    case 5:
      return 'CPU-to-VRAM Upload';
    case 6:
      return 'VRAM-to-CPU Readback';
    default: {
      if (byte === 0xe0 || byte >= 0xe7) return `NOP (${hex2(byte)}h)`;
      return `GP0(${hex2(byte)}h)`;
    }
  }
}

/** Descriptive GP1 command name for one 32-bit GP1 word. */
export function psxGp1CommandName(word) {
  const cmd = ((word >>> 24) & 0xff);
  switch (cmd) {
    case 0x00: return 'Reset GPU';
    case 0x01: return 'Reset Command Buffer';
    case 0x02: return 'Acknowledge IRQ';
    case 0x03: return 'Display Enable';
    case 0x04: return 'DMA Direction';
    case 0x05: return 'Display Start';
    case 0x06: return 'Horizontal Display Range';
    case 0x07: return 'Vertical Display Range';
    case 0x08: return 'Display Mode';
    case 0x09: return 'VRAM Size (v2)';
    case 0x20: return 'VRAM Size (v1)';
    default:
      if (cmd >= 0x10 && cmd <= 0x1f) return `Get GPU Info (${(word & 0x0f)})`;
      return `GP1(${hex2(cmd)}h)`;
  }
}

/** Decode a command name for a port address or 'gp0'/'gp1' key. */
export function psxGpuCommandName(port, word) {
  const key = typeof port === 'string' ? port.toLowerCase() : (port >>> 0);
  if (key === 'gp1' || key === PSX_GP1_PORT) return psxGp1CommandName(word);
  if (key === 'gp0' || key === PSX_GP0_PORT) return psxGp0CommandName(word);
  return `GPU(${hex4(port)})`;
}
