import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import sharp, { type OutputInfo, type OverlayOptions } from 'sharp';
import { buildSocialCardSvg, PHOTO_PLATE_RECT, SEAL_LOCKUP_RECT } from './socialCardArtwork.ts';
import type { SocialCardSpec } from './socialCardSpec.ts';

const FONTS_DIR = path.resolve(process.cwd(), 'src/assets/fonts/social');
const LOGO_SOURCE_PATH = path.resolve(process.cwd(), 'public/images/logo-medium.jpg');
const DEFAULT_SOCIAL_CARD_CACHE_DIR = path.resolve(process.cwd(), 'node_modules/.astro/social-cards');
const RENDERER_CACHE_VERSION = 'v2-raw-progressive-q86';

const FONT_FILES = [
  path.join(FONTS_DIR, 'PlayfairDisplay-Black.ttf'),
  path.join(FONTS_DIR, 'Inter-Regular.ttf'),
  path.join(FONTS_DIR, 'Inter-SemiBold.ttf'),
  path.join(FONTS_DIR, 'JetBrainsMono-Bold.ttf'),
];

interface RawPhotoBuffer {
  data: Buffer;
  info: OutputInfo;
}

export interface RenderSocialCardOptions {
  cacheDir?: string | null;
}

let cachedSealBufferPromise: Promise<Buffer> | undefined;
let cachedStaticAssetsHashPromise: Promise<string> | undefined;
const photoHashPromises = new Map<string, Promise<string>>();
const croppedPhotoPromises = new Map<string, Promise<RawPhotoBuffer>>();

async function hashFileContents(filePath: string): Promise<string> {
  const contents = await readFile(filePath);
  return createHash('sha256').update(contents).digest('hex');
}

async function getStaticAssetsHash(): Promise<string> {
  if (!cachedStaticAssetsHashPromise) {
    cachedStaticAssetsHashPromise = (async () => {
      const hash = createHash('sha256');
      hash.update(await readFile(LOGO_SOURCE_PATH));
      for (const fontFile of FONT_FILES) {
        hash.update(await readFile(fontFile));
      }
      return hash.digest('hex');
    })();
  }

  return cachedStaticAssetsHashPromise;
}

async function getPhotoHash(resolvedPhotoPath: string): Promise<string> {
  const existing = photoHashPromises.get(resolvedPhotoPath);
  if (existing) {
    return existing;
  }

  const next = hashFileContents(resolvedPhotoPath);
  photoHashPromises.set(resolvedPhotoPath, next);
  return next;
}

async function getCroppedPhoto(resolvedPhotoPath: string, focalPosition: 'attention' | 'north' | 'center'): Promise<RawPhotoBuffer> {
  const key = `${resolvedPhotoPath}::${focalPosition}`;
  const existing = croppedPhotoPromises.get(key);
  if (existing) {
    return existing;
  }

  const positionMap: Record<'attention' | 'north' | 'center', string> = {
    attention: 'attention',
    north: 'north',
    center: 'centre',
  };

  const next = sharp(resolvedPhotoPath)
    .rotate()
    .resize(PHOTO_PLATE_RECT.width, PHOTO_PLATE_RECT.height, {
      fit: 'cover',
      position: positionMap[focalPosition],
    })
    .raw()
    .toBuffer({ resolveWithObject: true });

  croppedPhotoPromises.set(key, next);
  return next;
}

async function getTransparentSealPng(): Promise<Buffer> {
  if (!cachedSealBufferPromise) {
    cachedSealBufferPromise = (async () => {
      const size = SEAL_LOCKUP_RECT.size;
      const { data, info } = await sharp(LOGO_SOURCE_PATH)
        .resize(size * 2, size * 2, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 1 } })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const output = Buffer.alloc(data.length);
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i] ?? 255;
        const g = data[i + 1] ?? 255;
        const b = data[i + 2] ?? 255;
        const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
        // Turn white background transparent while preserving crisp dark-green linework
        const alpha = luminance >= 242 ? 0 : Math.min(255, Math.round(((242 - luminance) / 185) * 255));
        output[i] = 20;
        output[i + 1] = 83;
        output[i + 2] = 45;
        output[i + 3] = alpha;
      }

      return sharp(output, {
        raw: { width: info.width, height: info.height, channels: 4 },
      })
        .resize(size, size)
        .png()
        .toBuffer();
    })();
  }

  return cachedSealBufferPromise;
}

export async function renderSocialCardJpeg(spec: SocialCardSpec, options?: RenderSocialCardOptions): Promise<Buffer> {
  const svg = buildSocialCardSvg(spec);
  const cacheDir = options?.cacheDir === undefined ? DEFAULT_SOCIAL_CARD_CACHE_DIR : options.cacheDir;
  const resolvedPhotoPath =
    spec.visual.kind === 'photo' ? (path.isAbsolute(spec.visual.imagePath) ? spec.visual.imagePath : path.resolve(process.cwd(), spec.visual.imagePath.replace(/^\/+/, ''))) : null;

  let cacheKey: string | null = null;
  let cachePath: string | null = null;

  if (cacheDir !== null) {
    const hash = createHash('sha256');
    hash.update(RENDERER_CACHE_VERSION);
    hash.update('\0');
    hash.update(await getStaticAssetsHash());
    hash.update('\0');
    hash.update(svg);

    if (spec.visual.kind === 'photo' && resolvedPhotoPath !== null) {
      hash.update('\0');
      hash.update(await getPhotoHash(resolvedPhotoPath));
      hash.update('\0');
      hash.update(spec.visual.focalPosition);
    }

    cacheKey = hash.digest('hex');
    cachePath = path.join(cacheDir, `${cacheKey}.jpg`);

    try {
      return await readFile(cachePath);
    } catch {
      // Cache miss or unreadable cache entry — render fresh below.
    }
  }

  const resvg = new Resvg(svg, {
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: 'Inter',
    },
    fitTo: {
      mode: 'width',
      value: 1200,
    },
  });

  const rendered = resvg.render();
  const sealPng = await getTransparentSealPng();

  const composites: OverlayOptions[] = [
    {
      input: sealPng,
      left: SEAL_LOCKUP_RECT.x,
      top: SEAL_LOCKUP_RECT.y,
    },
  ];

  if (spec.visual.kind === 'photo' && resolvedPhotoPath !== null) {
    const croppedPhoto = await getCroppedPhoto(resolvedPhotoPath, spec.visual.focalPosition);

    composites.push({
      input: croppedPhoto.data,
      raw: {
        width: croppedPhoto.info.width,
        height: croppedPhoto.info.height,
        channels: croppedPhoto.info.channels,
      },
      left: PHOTO_PLATE_RECT.x,
      top: PHOTO_PLATE_RECT.y,
    });
  }

  const jpegBuffer = await sharp(rendered.pixels, {
    raw: {
      width: rendered.width,
      height: rendered.height,
      channels: 4,
    },
  })
    .composite(composites)
    .jpeg({
      quality: 86,
      progressive: true,
    })
    .toBuffer();

  if (cacheDir !== null && cacheKey !== null && cachePath !== null) {
    try {
      await mkdir(cacheDir, { recursive: true });
      const tempPath = path.join(cacheDir, `.${cacheKey}.${process.pid}.${randomUUID()}.tmp`);
      await writeFile(tempPath, jpegBuffer);
      await rename(tempPath, cachePath);
    } catch {
      // Ignore cache write failures in read-only environments.
    }
  }

  return jpegBuffer;
}
