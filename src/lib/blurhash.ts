const BASE83 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';
const BASE83_MAP = new Map<string, number>(Array.from(BASE83).map((ch, idx) => [ch, idx]));

const dataUrlCache = new Map<string, string>();

function decodeBase83(str: string, from: number, to: number): number {
  let value = 0;
  for (let i = from; i < to; i++) {
    value = value * 83 + (BASE83_MAP.get(str[i]) ?? 0);
  }
  return value;
}

function srgbToLinear(val: number): number {
  const v = val / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(val: number): number {
  const v = Math.max(0, Math.min(1, val));
  const res = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(res * 255);
}

function signPow(val: number, exp: number): number {
  return Math.sign(val) * Math.abs(val) ** exp;
}

export function decodeBlurHashToDataUrl(hash?: string | null, width = 20, height = 28): string | null {
  if (!hash || hash.length < 6) return null;
  const cacheKey = `${hash}_${width}x${height}`;
  const hit = dataUrlCache.get(cacheKey);
  if (hit) return hit;

  try {
    const sizeFlag = decodeBase83(hash, 0, 1);
    const numY = Math.floor(sizeFlag / 9) + 1;
    const numX = (sizeFlag % 9) + 1;
    if (hash.length !== 4 + 2 * numX * numY) return null;

    const quantMax = decodeBase83(hash, 1, 2);
    const maxVal = (quantMax + 1) / 166;

    const colors: Array<[number, number, number]> = new Array(numX * numY);
    for (let i = 0; i < colors.length; i++) {
      if (i === 0) {
        const val = decodeBase83(hash, 2, 6);
        colors[0] = [srgbToLinear(val >> 16), srgbToLinear((val >> 8) & 255), srgbToLinear(val & 255)];
      } else {
        const val = decodeBase83(hash, 4 + i * 2, 6 + i * 2);
        const qR = Math.floor(val / (19 * 19));
        const qG = Math.floor(val / 19) % 19;
        const qB = val % 19;
        colors[i] = [
          signPow((qR - 9) / 9, 2) * maxVal,
          signPow((qG - 9) / 9, 2) * maxVal,
          signPow((qB - 9) / 9, 2) * maxVal,
        ];
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const imgData = ctx.createImageData(width, height);
    const pixels = imgData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let j = 0; j < numY; j++) {
          for (let i = 0; i < numX; i++) {
            const basis = Math.cos((Math.PI * x * i) / width) * Math.cos((Math.PI * y * j) / height);
            const [cr, cg, cb] = colors[i + j * numX];
            r += cr * basis;
            g += cg * basis;
            b += cb * basis;
          }
        }
        const offset = 4 * (x + y * width);
        pixels[offset] = linearToSrgb(r);
        pixels[offset + 1] = linearToSrgb(g);
        pixels[offset + 2] = linearToSrgb(b);
        pixels[offset + 3] = 255;
      }
    }

    ctx.putImageData(imgData, 0, 0);
    const dataUrl = canvas.toDataURL();
    if (dataUrlCache.size > 200) {
      const oldest = dataUrlCache.keys().next().value;
      if (oldest) dataUrlCache.delete(oldest);
    }
    dataUrlCache.set(cacheKey, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}
