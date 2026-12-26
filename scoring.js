// Sound-match scoring: MFCC features + Dynamic Time Warping.
// Pure functions with no browser APIs, so they can be unit-tested in Node.

/** Mix an array of channel Float32Arrays down to one mono Float32Array. */
export function toMono(channels) {
  if (channels.length === 1) return Float32Array.from(channels[0]);
  const len = channels[0].length;
  const out = new Float32Array(len);
  for (const ch of channels) {
    for (let i = 0; i < len; i++) out[i] += ch[i];
  }
  for (let i = 0; i < len; i++) out[i] /= channels.length;
  return out;
}

/** Return a reversed copy of a Float32Array. */
export function reversed(samples) {
  return Float32Array.from(samples).reverse();
}

/** Peak-normalize and trim leading/trailing silence. */
export function prepare(samples, sampleRate) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  if (peak < 1e-4) return new Float32Array(0); // basically silence

  const norm = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) norm[i] = samples[i] / peak;

  // RMS in 10 ms windows; anything under 10% of the loudest window counts as silence.
  const win = Math.max(1, Math.round(sampleRate * 0.01));
  const nWin = Math.floor(norm.length / win);
  const rms = new Float32Array(nWin);
  let maxRms = 0;
  for (let w = 0; w < nWin; w++) {
    let s = 0;
    for (let i = w * win; i < (w + 1) * win; i++) s += norm[i] * norm[i];
    rms[w] = Math.sqrt(s / win);
    if (rms[w] > maxRms) maxRms = rms[w];
  }
  const thresh = Math.max(0.01, maxRms * 0.1);
  let first = 0;
  while (first < nWin && rms[first] < thresh) first++;
  let last = nWin - 1;
  while (last > first && rms[last] < thresh) last--;
  if (first >= nWin) return new Float32Array(0);

  const pad = 5; // keep 50 ms either side
  const start = Math.max(0, first - pad) * win;
  const end = Math.min(nWin, last + 1 + pad) * win;
  return norm.slice(start, end);
}

// In-place iterative radix-2 FFT.
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const hzToMel = (hz) => 2595 * Math.log10(1 + hz / 700);
const melToHz = (mel) => 700 * (10 ** (mel / 2595) - 1);

function melFilterbank(nFilters, fftSize, sampleRate, fMin, fMax) {
  const nBins = fftSize / 2 + 1;
  const melMin = hzToMel(fMin);
  const melMax = hzToMel(fMax);
  const points = [];
  for (let i = 0; i < nFilters + 2; i++) {
    const hz = melToHz(melMin + ((melMax - melMin) * i) / (nFilters + 1));
    points.push((hz * fftSize) / sampleRate);
  }
  const filters = [];
  for (let f = 0; f < nFilters; f++) {
    const w = new Float32Array(nBins);
    const [l, c, r] = [points[f], points[f + 1], points[f + 2]];
    for (let b = 0; b < nBins; b++) {
      if (b > l && b <= c) w[b] = (b - l) / (c - l);
      else if (b > c && b < r) w[b] = (r - b) / (r - c);
    }
    filters.push(w);
  }
  return filters;
}

/**
 * MFCC features. Returns an array of Float32Array frames (coefficients 1..nCoeffs,
 * c0/energy dropped), mean-normalized per coefficient.
 */
export function mfcc(samples, sampleRate, { nFilters = 26, nCoeffs = 13 } = {}) {
  const frameLen = Math.round(sampleRate * 0.025);
  const hop = Math.round(sampleRate * 0.01);
  let fftSize = 1;
  while (fftSize < frameLen) fftSize <<= 1;
  const filters = melFilterbank(nFilters, fftSize, sampleRate, 80, Math.min(sampleRate / 2, 8000));
  const hamming = new Float32Array(frameLen);
  for (let i = 0; i < frameLen; i++) hamming[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (frameLen - 1));

  const frames = [];
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const logMel = new Float64Array(nFilters);
  for (let start = 0; start + frameLen <= samples.length; start += hop) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < frameLen; i++) {
      // pre-emphasis then window
      const prev = start + i > 0 ? samples[start + i - 1] : 0;
      re[i] = (samples[start + i] - 0.97 * prev) * hamming[i];
    }
    fft(re, im);
    for (let f = 0; f < nFilters; f++) {
      const w = filters[f];
      let e = 0;
      for (let b = 0; b < w.length; b++) {
        if (w[b]) e += w[b] * (re[b] * re[b] + im[b] * im[b]);
      }
      logMel[f] = Math.log(e + 1e-10);
    }
    const coeffs = new Float32Array(nCoeffs - 1);
    for (let k = 1; k < nCoeffs; k++) {
      let s = 0;
      for (let f = 0; f < nFilters; f++) s += logMel[f] * Math.cos((Math.PI * k * (f + 0.5)) / nFilters);
      coeffs[k - 1] = s;
    }
    frames.push(coeffs);
  }

  // Cepstral mean normalization.
  if (frames.length) {
    const dim = frames[0].length;
    const mean = new Float64Array(dim);
    for (const fr of frames) for (let d = 0; d < dim; d++) mean[d] += fr[d];
    for (let d = 0; d < dim; d++) mean[d] /= frames.length;
    for (const fr of frames) for (let d = 0; d < dim; d++) fr[d] -= mean[d];
  }
  return frames;
}

function cosineDistance(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 1;
  return 1 - dot / Math.sqrt(na * nb);
}

/**
 * Banded DTW (Sakoe-Chiba band around the length-scaled diagonal, so an overall
 * faster/slower delivery is free). Returns total path cost / max(n, m).
 */
export function dtwDistance(a, b) {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return Infinity;
  const band = Math.max(10, Math.round(0.2 * Math.max(n, m)));
  const INF = Infinity;
  let prev = new Float64Array(m + 1).fill(INF);
  let cur = new Float64Array(m + 1);
  prev[0] = 0;
  for (let i = 1; i <= n; i++) {
    cur.fill(INF);
    const center = Math.round((i * m) / n);
    const jLo = Math.max(1, center - band);
    const jHi = Math.min(m, center + band);
    for (let j = jLo; j <= jHi; j++) {
      const c = cosineDistance(a[i - 1], b[j - 1]);
      cur[j] = c + Math.min(prev[j - 1], prev[j], cur[j - 1]);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[m] / Math.max(n, m);
}

// Score curve: DTW distance -> 0..100. Tuned on synthetic speech: same phrase
// in different voices lands around 0.4 (~90%), different phrases around 0.75 (~10%).
const CURVE = { mid: 0.6, width: 0.07 };

/**
 * Compare the original recording against the player's attempt (already flipped
 * forward). Both are mono Float32Arrays at the same sample rate.
 */
export function compareAudio(original, attemptForward, sampleRate) {
  const a = prepare(original, sampleRate);
  const b = prepare(attemptForward, sampleRate);
  if (a.length < sampleRate * 0.1 || b.length < sampleRate * 0.1) {
    return { score: 0, distance: Infinity, reason: 'too-quiet' };
  }
  const distance = dtwDistance(mfcc(a, sampleRate), mfcc(b, sampleRate));
  let score = 100 / (1 + Math.exp((distance - CURVE.mid) / CURVE.width));
  // Small penalty when the lengths are wildly different.
  const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
  if (ratio < 0.6) score *= 0.6 + 0.4 * (ratio / 0.6);
  return { score: Math.round(Math.max(0, Math.min(100, score))), distance };
}
