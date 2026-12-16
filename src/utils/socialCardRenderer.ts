import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import sharp, { type OverlayOptions } from 'sharp';
import { buildSocialCardSvg, PHOTO_PLATE_RECT, SEAL_LOCKUP_RECT } from './socialCardArtwork.ts';
import type { SocialCardSpec } from './socialCardSpec.ts';

const FONTS_DIR = path.resolve(process.cwd(), 'src/assets/fonts/social');
const LOGO_SOURCE_PATH = path.resolve(process.cwd(), 'public/images/logo-medium.jpg');

const FONT_FILES = [
  path.join(FONTS_DIR, 'PlayfairDisplay-Black.ttf'),
  path.join(FONTS_DIR, 'Inter-Regular.ttf'),
  path.join(FONTS_DIR, 'Inter-SemiBold.ttf'),
  path.join(FONTS_DIR, 'JetBrainsMono-Bold.ttf'),
];

let cachedSealBufferPromise: Promise<Buffer> | undefined;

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

export async function renderSocialCardJpeg(spec: SocialCardSpec): Promise<Buffer> {
  const svg = buildSocialCardSvg(spec);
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

  const basePng = resvg.render().asPng();
  const sealPng = await getTransparentSealPng();

  const composites: OverlayOptions[] = [
    {
      input: sealPng,
      left: SEAL_LOCKUP_RECT.x,
      top: SEAL_LOCKUP_RECT.y,
    },
  ];

  if (spec.visual.kind === 'photo') {
    const resolvedPhotoPath = path.isAbsolute(spec.visual.imagePath) ? spec.visual.imagePath : path.resolve(process.cwd(), spec.visual.imagePath.replace(/^\/+/, ''));

    const positionMap: Record<'attention' | 'north' | 'center', string> = {
      attention: 'attention',
      north: 'north',
      center: 'centre',
    };

    const croppedPhoto = await sharp(resolvedPhotoPath)
      .rotate()
      .resize(PHOTO_PLATE_RECT.width, PHOTO_PLATE_RECT.height, {
        fit: 'cover',
        position: positionMap[spec.visual.focalPosition],
      })
      .jpeg({ quality: 92 })
      .toBuffer();

    composites.push({
      input: croppedPhoto,
      left: PHOTO_PLATE_RECT.x,
      top: PHOTO_PLATE_RECT.y,
    });
  }

  return sharp(basePng)
    .composite(composites)
    .jpeg({
      quality: 86,
      mozjpeg: true,
      progressive: true,
    })
    .toBuffer();
}
