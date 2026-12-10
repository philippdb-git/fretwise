// The app's AnalyserNode spectrum, for the tools: FFT size 16384, Blackman window, |X|/N in dB
// (smoothingTimeConstant 0, as in the app).
const N = 16384;

// AnalyserNode-style spectrum: Blackman window, |X|/N, in dB.
const win = new Float64Array(N);
for (let i = 0; i < N; i++) win[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / N) + 0.08 * Math.cos(4 * Math.PI * i / N);
const re = new Float64Array(N), im = new Float64Array(N);

// Spectrum of the N samples ending at `end` (zero-padded before the start of the file).
function spectrumDb(x, end) {
  for (let i = 0; i < N; i++) {
    const j = end - N + i;
    re[i] = (j >= 0 ? x[j] : 0) * win[i];
    im[i] = 0;
  }

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }

  // Butterflies, with the twiddle factor advanced by rotation.
  for (let len = 2; len <= N; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < N; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }

  const db = new Float32Array(N / 2);
  for (let i = 0; i < N / 2; i++) db[i] = 20 * Math.log10(Math.hypot(re[i], im[i]) / N + 1e-20);
  return db;
}

module.exports = { N, spectrumDb };
