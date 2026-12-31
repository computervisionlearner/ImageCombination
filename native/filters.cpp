// ImageCombination. One instance per fusion worker, no heap or WASI imports.
// The two-pass filter deliberately uses double sums and rounds to float only
// at the same stores as the original Float32Array implementation.
namespace {
constexpr int Side =
    768 + 2 * 64; // tile + both sides of maximum feather support
constexpr int N = Side * Side;
using Plane = float[N];
alignas(16) Plane input, reference, scratch, output[8];
alignas(16) unsigned char rgba[4 * N];
double columns[Side];

void check(int w, int h) {
  if (w <= 0 || h <= 0 || w > Side || h > Side)
    __builtin_trap();
}
int min(int a, int b) { return a < b ? a : b; }
int max(int a, int b) { return a > b ? a : b; }

// src and dst may alias. Vertical pass streams rows, keeping the individual
// column sums independent, including at clamped image boundaries.
void blur(const float *src, float *dst, int w, int h, int r) {
  if (r < 0 || r > 32)
    __builtin_trap();
  if (!r) {
    for (int i = 0; i < w * h; ++i)
      dst[i] = src[i];
    return;
  }
  const double divisor = 2 * r + 1;
  for (int pass = 0; pass < 2; ++pass) {
    for (int p = 0; p < w * h; p += w) {
      double sum = double(src[p]) * (r + 1);
      for (int j = 1; j <= r; ++j)
        sum += src[p + min(w - 1, j)];
      for (int x = 0; x < w; ++x) {
        scratch[p + x] = float(sum / divisor);
        sum += double(src[p + min(w - 1, x + r + 1)]) - src[p + max(0, x - r)];
      }
    }
    for (int x = 0; x < w; ++x)
      columns[x] = double(scratch[x]) * (r + 1);
    for (int k = 1; k <= r; ++k) {
      const int row = min(h - 1, k) * w;
      for (int x = 0; x < w; ++x)
        columns[x] += scratch[row + x];
    }
    for (int y = 0; y < h; ++y) {
      const int enter = min(h - 1, y + r + 1) * w, leave = max(0, y - r) * w;
      for (int x = 0; x < w; ++x) {
        dst[y * w + x] = float(columns[x] / divisor);
        columns[x] += double(scratch[enter + x]) - scratch[leave + x];
      }
    }
    src = dst;
  }
}

void grain(int w, int h) {
  auto &low = output[3], &xx = output[0], &yy = output[1], &power = output[7];
  blur(input, low, w, h, 2);
  for (int i = 0; i < w * h; ++i) {
    const double d = double(input[i]) - low[i];
    xx[i] = i % w >= 2 ? float(d * (double(input[i - 2]) - low[i - 2])) : 0;
    yy[i] =
        i >= 2 * w ? float(d * (double(input[i - 2 * w]) - low[i - 2 * w])) : 0;
    power[i] = float(d * d);
  }
  blur(xx, xx, w, h, 3);
  blur(yy, yy, w, h, 3);
  blur(power, power, w, h, 3);
  for (int i = 0; i < w * h; ++i) {
    const double a = __builtin_fabs(xx[i]), b = __builtin_fabs(yy[i]);
    const double correlation = (a > b ? a : b) / (power[i] + 0.01);
    const double attenuation = (0.48 - correlation) / 0.3;
    power[i] = float(attenuation < 0 ? 0 : attenuation > 1 ? 1 : attenuation);
  }
}
} // namespace

extern "C" {
int capacity() { return Side; }
unsigned char *pixels() { return rgba; }
float *source() { return input; }
float *base() { return reference; }
float *plane(unsigned i) {
  if (i >= 8)
    __builtin_trap();
  return output[i];
}

// Classic residuals/validity and the two mask radii use the same filter.
void pair(int w, int h, int r1, int r2, int slot) {
  check(w, h);
  if (slot < 0 || slot > 6)
    __builtin_trap();
  blur(input, output[slot], w, h, r1);
  blur(input, output[slot + 1], w, h, r2);
}

void measure(int w, int h) {
  check(w, h);
  auto &fine = output[0], &mid = output[1];
  pair(w, h, 2, 9, 0);
  for (int i = 0; i < w * h; ++i) {
    const double near = fine[i];
    const bool opaque = rgba[4 * i + 3] == 255;
    fine[i] = opaque ? float(__builtin_fabs(double(input[i]) - near)) : 0;
    mid[i] = opaque ? float(__builtin_fabs(near - mid[i])) : 0;
  }
  blur(fine, fine, w, h, 3);
  blur(mid, mid, w, h, 3);
}

// Reuse planes 5 and 6 for alpha normalization before the feather pass.
// The residual bands and optional grain plane remain live through blending.
void bands(int w, int h, int noise) {
  check(w, h);
  if (noise)
    grain(w, h);
  auto &diff = output[0], &alpha = output[5], &support = output[6];
  bool transparent = false;
  for (int i = 0; i < w * h; ++i) {
    const double a = rgba[4 * i + 3] / 255.0;
    transparent |= a != 1;
    alpha[i] = float(a);
    diff[i] = float((double(input[i]) - reference[i]) * a);
  }
  const int radii[] = {1, 2, 5, 9};
  for (int k = 0; k < 4; ++k) {
    auto &band = output[k + 1];
    blur(diff, band, w, h, radii[k]);
    if (!transparent)
      continue;
    blur(alpha, support, w, h, radii[k]);
    for (int i = 0; i < w * h; ++i)
      band[i] = support[i] ? float(double(band[i]) * alpha[i] / support[i]) : 0;
  }
}
}
