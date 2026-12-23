// Minimal RIFF/WAV reader for the tools (16-bit PCM).
// readWav(file) -> { x: first channel as floats in -1..1, rate, chunks }
// `chunks` holds every chunk by id as raw bytes, for example the "fwdb" chunk with the
// details of a strumming debug recording.
const fs = require('fs');

function readWav(file) {
  const bytes = fs.readFileSync(file);
  const chunks = {};
  let pos = 12, fmt = null;
  while (pos < bytes.length - 8) {
    const id = bytes.toString('ascii', pos, pos + 4), size = bytes.readUInt32LE(pos + 4);
    chunks[id] = bytes.subarray(pos + 8, pos + 8 + Math.min(size, bytes.length - pos - 8));
    if (id === 'fmt ') {
      fmt = { channels: bytes.readUInt16LE(pos + 10), rate: bytes.readUInt32LE(pos + 12), bits: bytes.readUInt16LE(pos + 22) };
    }
    pos += 8 + size + (size & 1); // chunks are padded to an even length
  }
  const data = chunks.data;
  if (!fmt || !data || fmt.bits !== 16) throw new Error('need 16-bit PCM WAV: ' + file);
  const n = Math.floor(data.length / 2 / fmt.channels), x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = data.readInt16LE(i * 2 * fmt.channels) / 32768;
  return { x, rate: fmt.rate, chunks };
}

// One line about how the app picked up the sound (`mic` in the details, since v46).
function describeMic({ mic }) {
  if (!mic) return 'mic: not saved (recorded before v46)';
  const settings = Object.entries(mic.settings || {}).map(([key, value]) => `${key} ${value}`).join(', ');
  return `mic: ${settings || 'no settings'} · ${mic.browser} · clock corrected ${mic.corrected} times`;
}

module.exports = { readWav, describeMic };
