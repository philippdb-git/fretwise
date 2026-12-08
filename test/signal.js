// Synthetic guitar sound for the tests: plucked strings and an FFT like the app's analyser.
const SR = 48000;   // sample rate
const N = 16384;    // FFT size, same as the app's AnalyserNode

// Sum of decaying harmonic tones (one per frequency) plus a little noise.
// `seed` makes the random amplitudes, detuning and phases repeatable.
function pluck(freqs, len, seed = 1) {
  const out = new Float32Array(len);
  let rnd = seed;
  const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647); // Park–Miller PRNG
  for (const freq of freqs) {
    const amp = 0.6 + 0.4 * rand();
    const detune = 1 + (rand() - 0.5) * 0.004;
    for (let h = 1; h <= 10; h++) {
      const harmonicFreq = freq * h * detune;
      if (harmonicFreq > SR / 2) break;
      const harmonicAmp = amp / Math.pow(h, 1.3);
      const phase = rand() * 6.28;
      // Higher harmonics decay faster, like a real string.
      for (let i = 0; i < len; i++) {
        out[i] += harmonicAmp * Math.sin(6.283185 * harmonicFreq * i / SR + phase) * Math.exp(-i / SR * (1.5 + h * 0.4));
      }
    }
  }
  for (let i = 0; i < len; i++) out[i] += (rand() - 0.5) * 0.02; // room noise
  return out;
}

// Radix-2 FFT with Blackman window, like AnalyserNode. Returns |X|/n in dB.
function fftDb(x) {
  const n = x.length;
  const re = new Float64Array(n), im = new Float64Array(n);

  // Blackman window.
  for (let i = 0; i < n; i++) {
    const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / n) + 0.08 * Math.cos(4 * Math.PI * i / n);
    re[i] = x[i] * w;
  }

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }

  // Butterflies.
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const c = Math.cos(ang * k), s = Math.sin(ang * k);
        const a = i + k, b = a + len / 2;
        const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }

  const db = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) db[i] = 20 * Math.log10(Math.hypot(re[i], im[i]) / n + 1e-12);
  return db;
}

module.exports = { SR, N, pluck, fftDb };
