import { SOCIAL_CARD_HEIGHT, SOCIAL_CARD_WIDTH, type SocialCardSpec, type StaticCardArt } from './socialCardSpec.ts';

export const PHOTO_PLATE_RECT = {
  x: 728,
  y: 116,
  width: 388,
  height: 328,
} as const;

export const SEAL_LOCKUP_RECT = {
  x: 72,
  y: 52,
  size: 54,
} as const;

export function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function wrapLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [];
  }

  const lines: string[] = [];
  let current = '';

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? '';
    const candidate = current ? `${current} ${word}` : word;

    if (candidate.length <= maxCharsPerLine || !current) {
      current = candidate;
      continue;
    }

    if (lines.length === maxLines - 1) {
      const remaining = `${current} ${words.slice(index).join(' ')}`;
      const trimmed = remaining.slice(0, Math.max(1, maxCharsPerLine - 1)).replace(/[\s,.;:\-–—]+$/u, '');
      lines.push(`${trimmed}…`);
      return lines;
    }

    lines.push(current);
    current = word;
  }

  if (current) {
    if (current.length > maxCharsPerLine && lines.length === maxLines - 1) {
      lines.push(`${current.slice(0, maxCharsPerLine - 1).replace(/[\s,.;:\-–—]+$/u, '')}…`);
    } else {
      lines.push(current);
    }
  }

  return lines.slice(0, maxLines);
}

interface HeadlineLayout {
  fontSize: number;
  lineHeight: number;
  lines: string[];
}

function computeHeadlineLayout(headline: string): HeadlineLayout {
  const clean = headline.trim();
  if (clean.length <= 24) {
    return {
      fontSize: 62,
      lineHeight: 68,
      lines: wrapLines(clean, 16, 2),
    };
  }

  if (clean.length <= 42) {
    return {
      fontSize: 54,
      lineHeight: 60,
      lines: wrapLines(clean, 20, 3),
    };
  }

  return {
    fontSize: 45,
    lineHeight: 51,
    lines: wrapLines(clean, 24, 3),
  };
}

function renderTopographicBackdrop(): string {
  return `
  <g fill="none" stroke="#d9d5ca" stroke-width="1.5" opacity="0.65">
    <path d="M 650 -20 C 720 75, 710 175, 790 250 C 875 330, 1020 300, 1110 385 C 1170 442, 1185 530, 1230 610" />
    <path d="M 710 -20 C 780 65, 780 155, 855 220 C 930 285, 1055 260, 1140 340 C 1190 388, 1210 460, 1235 530" />
    <path d="M 775 -20 C 845 55, 855 135, 920 190 C 990 248, 1095 228, 1175 298 C 1210 328, 1225 380, 1245 430" />
    <path d="M 590 650 C 655 565, 750 535, 850 545 C 945 555, 1035 505, 1115 470 C 1170 445, 1205 460, 1240 485" />
    <path d="M 680 650 C 745 595, 825 578, 915 588 C 1005 598, 1080 555, 1160 525 C 1200 510, 1220 520, 1245 540" />
    <path d="M -20 520 C 65 495, 125 540, 200 570 C 265 596, 335 580, 415 650" opacity="0.4" />
  </g>`;
}

function renderStaticIllustration(art: StaticCardArt): string {
  switch (art) {
    case 'home':
      return `
      <g transform="translate(706, 86)">
        <!-- Soft circular medallion base -->
        <circle cx="206" cy="226" r="176" fill="#eaf5ee" stroke="#c3e0cc" stroke-width="2" />
        <circle cx="206" cy="226" r="154" fill="none" stroke="#15803d" stroke-width="1.5" stroke-dasharray="6 8" opacity="0.45" />

        <!-- Distant Pikes Peak ridge -->
        <path d="M 60 282 L 132 162 L 178 202 L 242 126 L 354 282 Z" fill="#c7e6d1" />
        <path d="M 242 126 L 218 160 L 236 164 L 246 150 L 260 162 L 274 158 Z" fill="#ffffff" opacity="0.92" />

        <!-- Sculpted Ute Valley sandstone arch silhouette -->
        <path d="M 64 312 L 76 268 L 96 244 L 122 222 L 160 206 L 218 204 L 268 216 L 306 238 L 332 268 L 344 312 L 274 312 L 268 278 L 248 256 L 214 246 L 178 248 L 146 264 L 130 288 L 124 312 Z" fill="url(#ponderosaGrad)" stroke="#14532d" stroke-width="3" stroke-linejoin="round" />
        <!-- Subtle rock ridge highlight -->
        <path d="M 102 246 L 134 224 L 166 212 L 214 210 L 258 220" fill="none" stroke="#86efac" stroke-width="2.5" opacity="0.55" stroke-linecap="round" />
        <!-- Sunlit trail winding through arch -->
        <path d="M 196 254 C 194 280, 214 298, 178 338" fill="none" stroke="#f5b82e" stroke-width="10" stroke-linecap="round" />
        <path d="M 196 254 C 194 280, 214 298, 178 338" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-dasharray="6 8" stroke-linecap="round" />

        <!-- Windswept Ponderosa Pine crowning the arch -->
        <path d="M 282 222 C 282 194, 286 174, 294 148" fill="none" stroke="#14532d" stroke-width="8" stroke-linecap="round" />
        <path d="M 285 182 C 266 172, 248 168, 228 168" fill="none" stroke="#14532d" stroke-width="5.5" stroke-linecap="round" />
        <ellipse cx="296" cy="136" rx="44" ry="16" fill="#15803d" />
        <ellipse cx="278" cy="146" rx="34" ry="13" fill="#16a34a" />
        <ellipse cx="232" cy="166" rx="38" ry="14" fill="#15803d" />
        <ellipse cx="212" cy="176" rx="26" ry="11" fill="#14532d" />

        <!-- Three kidney.wiki-inspired circular feature badges around the crest -->
        <!-- Badge 1: Trail Map Pin (Amber) -->
        <g transform="translate(332, 62)">
          <circle cx="44" cy="44" r="42" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
          <circle cx="44" cy="44" r="34" fill="url(#amberGrad)" />
          <path d="M 44 26 C 35 26, 29 32, 29 40 C 29 51, 44 63, 44 63 C 44 63, 59 51, 59 40 C 59 32, 53 26, 44 26 Z" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
          <circle cx="44" cy="40" r="5.5" fill="#14532d" />
        </g>

        <!-- Badge 2: 3D Terrain Cube (Sage/Ponderosa) -->
        <g transform="translate(362, 194)">
          <circle cx="44" cy="44" r="42" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
          <circle cx="44" cy="44" r="34" fill="#d8f3e0" />
          <polygon points="44,24 62,34 44,44 26,34" fill="#16a34a" stroke="#14532d" stroke-width="2" />
          <polygon points="26,34 44,44 44,64 26,54" fill="#15803d" stroke="#14532d" stroke-width="2" />
          <polygon points="62,34 44,44 44,64 62,54" fill="#4ade80" stroke="#14532d" stroke-width="2" />
        </g>

        <!-- Badge 3: Stewardship / Volunteer Leaf (Deep Ponderosa) -->
        <g transform="translate(314, 322)">
          <circle cx="44" cy="44" r="42" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
          <circle cx="44" cy="44" r="34" fill="#14532d" />
          <path d="M 32 54 C 32 36, 46 26, 58 28 C 58 42, 48 54, 32 54 Z" fill="#f5b82e" />
          <path d="M 30 56 L 52 34" stroke="#14532d" stroke-width="2.5" stroke-linecap="round" />
        </g>
      </g>`;

    case 'visit':
      return `
      <g transform="translate(716, 102)">
        <!-- Hard amber offset shadow -->
        <rect x="14" y="14" width="396" height="396" fill="#f5b82e" />
        <!-- Folded topographic trail map plate -->
        <rect x="0" y="0" width="396" height="396" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
        <rect x="16" y="16" width="364" height="364" fill="#f4faf6" stroke="#d6d3d1" stroke-width="1.5" />

        <!-- Contour loops -->
        <g fill="none" stroke="#c7e2cf" stroke-width="2">
          <ellipse cx="196" cy="204" rx="142" ry="102" transform="rotate(-18 196 204)" />
          <ellipse cx="196" cy="204" rx="102" ry="68" transform="rotate(-18 196 204)" />
          <ellipse cx="196" cy="204" rx="58" ry="36" transform="rotate(-18 196 204)" />
        </g>

        <!-- Winding golden trail network -->
        <path d="M 66 286 C 110 250, 118 188, 174 172 C 232 156, 260 228, 324 190" fill="none" stroke="#14532d" stroke-width="6" stroke-linecap="round" />
        <path d="M 142 110 C 172 152, 178 172, 206 236 C 228 286, 274 300, 316 284" fill="none" stroke="#d97706" stroke-width="5" stroke-dasharray="10 8" stroke-linecap="round" />

        <!-- 5 Trailhead Pins -->
        <g>
          <circle cx="66" cy="286" r="14" fill="#14532d" stroke="#ffffff" stroke-width="3" />
          <circle cx="142" cy="110" r="14" fill="#15803d" stroke="#ffffff" stroke-width="3" />
          <circle cx="324" cy="190" r="14" fill="#15803d" stroke="#ffffff" stroke-width="3" />
          <circle cx="316" cy="284" r="14" fill="#14532d" stroke="#ffffff" stroke-width="3" />
          <!-- Featured central pin -->
          <path d="M 196 130 C 180 130, 168 142, 168 158 C 168 179, 196 202, 196 202 C 196 202, 224 179, 224 158 C 224 142, 212 130, 196 130 Z" fill="#f5b82e" stroke="#1c1917" stroke-width="3" />
          <circle cx="196" cy="158" r="9" fill="#14532d" />
        </g>

        <!-- Compass Rose top-right -->
        <g transform="translate(318, 74)">
          <circle cx="0" cy="0" r="30" fill="#ffffff" stroke="#1c1917" stroke-width="2" />
          <polygon points="0,-22 7,0 0,6 -7,0" fill="#14532d" />
          <polygon points="0,22 7,0 0,-6 -7,0" fill="#f5b82e" />
          <circle cx="0" cy="0" r="4" fill="#ffffff" stroke="#1c1917" stroke-width="1.5" />
        </g>

        <!-- Map Legend Strip -->
        <rect x="16" y="330" width="364" height="50" fill="#14532d" />
        <text x="34" y="361" font-family="JetBrains Mono" font-weight="700" font-size="14" fill="#f5b82e" letter-spacing="2">5 TRAILHEADS · 17+ MILES</text>
      </g>`;

    case 'volunteer':
      return `
      <g transform="translate(718, 98)">
        <circle cx="204" cy="214" r="176" fill="#eaf5ee" stroke="#c3e0cc" stroke-width="2" />
        <!-- Crossed trail-stewardship emblem -->
        <g transform="translate(204, 206)">
          <!-- Trail mattock (diagonal top-right head to bottom-left grip) -->
          <g transform="rotate(42)">
            <rect x="-10" y="-120" width="20" height="244" rx="4" fill="#d97706" stroke="#1c1917" stroke-width="3" />
            <path d="M -82 -106 C -36 -128, 36 -128, 82 -106 L 74 -78 C 34 -94, -34 -94, -74 -78 Z" fill="#14532d" stroke="#1c1917" stroke-width="3" />
          </g>

          <!-- Trail shovel (diagonal top-left grip to bottom-right blade) -->
          <g transform="rotate(-42)">
            <rect x="-10" y="-122" width="20" height="218" rx="4" fill="#f5b82e" stroke="#1c1917" stroke-width="3" />
            <path d="M -38 66 L 38 66 L 30 130 C 18 146, -18 146, -30 130 Z" fill="#15803d" stroke="#1c1917" stroke-width="3" />
          </g>

          <!-- Center pine medallion -->
          <circle cx="0" cy="0" r="54" fill="#ffffff" stroke="#1c1917" stroke-width="3" />
          <circle cx="0" cy="0" r="44" fill="#14532d" />
          <polygon points="0,-28 22,2 -22,2" fill="#86efac" />
          <polygon points="0,-10 26,20 -26,20" fill="#4ade80" />
          <rect x="-5" y="18" width="10" height="14" fill="#f5b82e" />
        </g>

        <!-- Workday Calendar Badge bottom-right -->
        <g transform="translate(252, 292)">
          <rect x="7" y="7" width="144" height="96" fill="#f5b82e" />
          <rect x="0" y="0" width="144" height="96" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
          <rect x="0" y="0" width="144" height="28" fill="#14532d" />
          <text x="72" y="19" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="11" fill="#ffffff" letter-spacing="1.6">WORKDAYS</text>
          <text x="72" y="61" text-anchor="middle" font-family="Playfair Display" font-weight="900" font-size="25" fill="#1c1917">JOIN IN</text>
          <text x="72" y="83" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="11" fill="#15803d" letter-spacing="1.2">OPEN TO ALL</text>
        </g>
      </g>`;

    case 'donate':
      return `
      <g transform="translate(724, 96)">
        <circle cx="202" cy="216" r="176" fill="#fef7e6" stroke="#f3dfb0" stroke-width="2" />
        <!-- Large sunlit amber-to-gold heart (warm light-mode nod to kidney.wiki donate card) -->
        <path d="M 202 356 C 202 356, 62 272, 62 174 C 62 118, 104 82, 150 82 C 178 82, 196 98, 202 116 C 208 98, 226 82, 254 82 C 300 82, 342 118, 342 174 C 342 272, 202 356, 202 356 Z" fill="url(#amberGrad)" stroke="#1c1917" stroke-width="3.5" />
        <!-- Inner highlight arc -->
        <path d="M 102 162 C 104 134, 122 116, 146 112" fill="none" stroke="#ffffff" stroke-width="8" stroke-linecap="round" opacity="0.85" />
        <!-- Ponderosa pine & plus stewardship emblem inside heart -->
        <circle cx="202" cy="204" r="64" fill="#ffffff" stroke="#14532d" stroke-width="3" />
        <polygon points="202,158 232,202 172,202" fill="#15803d" />
        <polygon points="202,182 238,228 166,228" fill="#14532d" />
        <rect x="195" y="226" width="14" height="20" fill="#b45309" />
      </g>`;

    case 'about':
      return `
      <g transform="translate(716, 102)">
        <circle cx="206" cy="204" r="174" fill="#eaf5ee" stroke="#c3e0cc" stroke-width="2" />
        <!-- Three steward silhouettes (light-mode counterpart to kidney.wiki about-us card) -->
        <!-- Left steward (Ponderosa Green) -->
        <g transform="translate(106, 134)">
          <circle cx="0" cy="0" r="38" fill="#16a34a" stroke="#1c1917" stroke-width="3" />
          <path d="M -68 128 C -68 72, -38 48, 0 48 C 38 48, 68 72, 68 128 Z" fill="#16a34a" stroke="#1c1917" stroke-width="3" />
        </g>
        <!-- Right steward (Sunlit Amber) -->
        <g transform="translate(306, 134)">
          <circle cx="0" cy="0" r="38" fill="#f5b82e" stroke="#1c1917" stroke-width="3" />
          <path d="M -68 128 C -68 72, -38 48, 0 48 C 38 48, 68 72, 68 128 Z" fill="#f5b82e" stroke="#1c1917" stroke-width="3" />
        </g>
        <!-- Center lead steward (Deep Ponderosa) -->
        <g transform="translate(206, 166)">
          <circle cx="0" cy="0" r="46" fill="#14532d" stroke="#1c1917" stroke-width="3.5" />
          <path d="M -86 154 C -86 84, -48 56, 0 56 C 48 56, 86 84, 86 154 Z" fill="#14532d" stroke="#1c1917" stroke-width="3.5" />
        </g>
        <!-- Civic EST. 2012 ribbon bar -->
        <rect x="64" y="330" width="288" height="48" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
        <rect x="64" y="330" width="12" height="48" fill="#f5b82e" />
        <text x="214" y="359" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="14" fill="#14532d" letter-spacing="2">EST. 2012 · 501(C)(3)</text>
      </g>`;

    case 'domain':
      return `
      <g transform="translate(722, 98)">
        <circle cx="202" cy="214" r="172" fill="#eaf5ee" stroke="#c3e0cc" stroke-width="2" />
        <!-- Verification Civic Shield -->
        <path d="M 202 64 L 326 112 L 326 218 C 326 296, 270 344, 202 368 C 134 344, 78 296, 78 218 L 78 112 Z" fill="#ffffff" stroke="#1c1917" stroke-width="3.5" />
        <path d="M 202 86 L 306 126 L 306 214 C 306 280, 260 322, 202 344 C 144 322, 98 280, 98 214 L 98 126 Z" fill="#14532d" />
        <!-- Bold amber check -->
        <path d="M 152 208 L 188 244 L 258 164" fill="none" stroke="#f5b82e" stroke-width="16" stroke-linecap="square" stroke-linejoin="miter" />
        <!-- Domain pill plate -->
        <rect x="92" y="330" width="220" height="48" fill="#f5b82e" stroke="#1c1917" stroke-width="2.5" />
        <text x="202" y="360" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="20" fill="#1c1917" letter-spacing="2">FUVP.ORG</text>
      </g>`;

    case 'tour3d':
      return `
      <g transform="translate(710, 96)">
        <!-- Architectural frame with amber offset -->
        <rect x="14" y="14" width="406" height="406" fill="#f5b82e" />
        <rect x="0" y="0" width="406" height="406" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
        <!-- Sky & Pikes Peak horizon -->
        <rect x="16" y="16" width="374" height="316" fill="url(#skyLightGrad)" />
        <path d="M 16 184 L 94 114 L 154 150 L 244 74 L 336 144 L 390 120 L 390 220 L 16 220 Z" fill="#cfe6d7" />
        <!-- Isometric 3D Terrain Mesh -->
        <g stroke="#14532d" stroke-width="2" fill="none">
          <path d="M 26 248 L 96 196 L 178 228 L 266 174 L 380 232" fill="#9fd9b2" />
          <path d="M 26 286 L 108 232 L 194 268 L 284 212 L 380 272" fill="#52b777" />
          <path d="M 26 328 L 122 272 L 210 308 L 302 252 L 380 318 L 380 332 L 26 332 Z" fill="#15803d" />
        </g>
        <!-- Glowing golden 3D trail line -->
        <path d="M 78 292 C 134 252, 186 270, 232 232 C 270 202, 304 206, 338 190" fill="none" stroke="#f5b82e" stroke-width="6" stroke-linecap="round" />
        <!-- Floating 3D Waypoint markers -->
        <circle cx="118" cy="258" r="10" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
        <circle cx="244" cy="218" r="12" fill="#f5b82e" stroke="#1c1917" stroke-width="2.5" />
        <circle cx="332" cy="190" r="10" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
        <!-- HUD Footer -->
        <rect x="16" y="332" width="374" height="58" fill="#14532d" />
        <text x="34" y="367" font-family="JetBrains Mono" font-weight="700" font-size="14" fill="#ffffff" letter-spacing="1.8">INTERACTIVE 3D TERRAIN</text>
        <rect x="314" y="347" width="60" height="28" fill="#f5b82e" />
        <text x="344" y="366" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="14" fill="#1c1917">3D</text>
      </g>`;

    case 'rules':
      return `
      <g transform="translate(722, 98)">
        <rect x="14" y="14" width="388" height="404" fill="#f5b82e" />
        <rect x="0" y="0" width="388" height="404" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
        <rect x="0" y="0" width="388" height="74" fill="#14532d" />
        <text x="30" y="45" font-family="JetBrains Mono" font-weight="700" font-size="17" fill="#ffffff" letter-spacing="2.2">PARK RULES</text>
        <rect x="330" y="25" width="24" height="24" transform="rotate(45 342 37)" fill="#f5b82e" />

        <!-- Three crisp civic rule rows -->
        <g transform="translate(30, 104)">
          <rect x="0" y="0" width="48" height="48" fill="#eaf5ee" stroke="#14532d" stroke-width="2" />
          <path d="M 14 25 L 22 33 L 36 16" fill="none" stroke="#15803d" stroke-width="4.5" stroke-linecap="square" />
          <text x="68" y="21" font-family="Inter" font-weight="600" font-size="20" fill="#1c1917">Stay on designated trails</text>
          <text x="68" y="44" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#78716c" letter-spacing="1">PROTECT HABITAT &amp; ROOTS</text>
        </g>

        <line x1="30" y1="176" x2="358" y2="176" stroke="#e7e5e4" stroke-width="1.5" />

        <g transform="translate(30, 198)">
          <rect x="0" y="0" width="48" height="48" fill="#fef7e6" stroke="#d97706" stroke-width="2" />
          <path d="M 14 25 L 22 33 L 36 16" fill="none" stroke="#d97706" stroke-width="4.5" stroke-linecap="square" />
          <text x="68" y="21" font-family="Inter" font-weight="600" font-size="20" fill="#1c1917">Keep dogs on 6-ft leash</text>
          <text x="68" y="44" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#78716c" letter-spacing="1">CITY ORDINANCE · PACK OUT</text>
        </g>

        <line x1="30" y1="270" x2="358" y2="270" stroke="#e7e5e4" stroke-width="1.5" />

        <g transform="translate(30, 292)">
          <rect x="0" y="0" width="48" height="48" fill="#eaf5ee" stroke="#14532d" stroke-width="2" />
          <path d="M 14 25 L 22 33 L 36 16" fill="none" stroke="#15803d" stroke-width="4.5" stroke-linecap="square" />
          <text x="68" y="21" font-family="Inter" font-weight="600" font-size="20" fill="#1c1917">Follow seasonal park hours</text>
          <text x="68" y="44" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#78716c" letter-spacing="1">5 AM TO 9 PM / 10 PM</text>
        </g>
      </g>`;

    case 'faq':
      return `
      <g transform="translate(722, 96)">
        <circle cx="204" cy="216" r="176" fill="#eaf5ee" stroke="#c3e0cc" stroke-width="2" />
        <!-- Surveyor Compass Outer Ring -->
        <circle cx="204" cy="216" r="142" fill="#ffffff" stroke="#1c1917" stroke-width="3.5" />
        <circle cx="204" cy="216" r="124" fill="none" stroke="#15803d" stroke-width="2" stroke-dasharray="8 8" />
        <!-- Cardinal Amber Ticks -->
        <rect x="198" y="54" width="12" height="28" fill="#f5b82e" stroke="#1c1917" stroke-width="2" />
        <rect x="198" y="350" width="12" height="28" fill="#14532d" stroke="#1c1917" stroke-width="2" />
        <rect x="42" y="210" width="28" height="12" fill="#14532d" stroke="#1c1917" stroke-width="2" />
        <rect x="338" y="210" width="28" height="12" fill="#14532d" stroke="#1c1917" stroke-width="2" />
        <!-- Editorial Question Mark -->
        <text x="204" y="274" text-anchor="middle" font-family="Playfair Display" font-weight="900" font-size="184" fill="#14532d">?</text>
      </g>`;

    case 'news':
      return `
      <g transform="translate(722, 98)">
        <rect x="14" y="14" width="388" height="404" fill="#f5b82e" />
        <rect x="0" y="0" width="388" height="404" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
        <!-- Dispatch Masthead -->
        <rect x="24" y="24" width="340" height="54" fill="#14532d" />
        <text x="194" y="58" text-anchor="middle" font-family="Playfair Display" font-weight="900" font-size="24" fill="#ffffff" letter-spacing="1">FIELD DISPATCH</text>
        <line x1="24" y1="92" x2="364" y2="92" stroke="#1c1917" stroke-width="2.5" />
        <!-- Photo plate block inside newspaper -->
        <rect x="24" y="108" width="340" height="148" fill="#eaf5ee" stroke="#c3e0cc" stroke-width="1.5" />
        <path d="M 24 256 L 122 152 L 194 206 L 264 134 L 364 256 Z" fill="#15803d" opacity="0.82" />
        <circle cx="310" cy="146" r="20" fill="#f5b82e" />
        <!-- Column lines -->
        <rect x="24" y="278" width="212" height="16" fill="#1c1917" />
        <rect x="24" y="308" width="160" height="10" fill="#a8a29e" />
        <rect x="24" y="330" width="184" height="10" fill="#d6d3d1" />
        <rect x="24" y="352" width="142" height="10" fill="#d6d3d1" />
        <!-- Side stat box -->
        <rect x="256" y="278" width="108" height="94" fill="#fef7e6" stroke="#f5b82e" stroke-width="2" />
        <text x="310" y="318" text-anchor="middle" font-family="Playfair Display" font-weight="900" font-size="32" fill="#14532d">550</text>
        <text x="310" y="346" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="11" fill="#b45309" letter-spacing="1">ACRES</text>
      </g>`;

    case 'contact':
      return `
      <g transform="translate(722, 114)">
        <circle cx="204" cy="198" r="172" fill="#eaf5ee" stroke="#c3e0cc" stroke-width="2" />
        <!-- Field Postcard / Envelope -->
        <g transform="translate(34, 82)">
          <rect x="12" y="12" width="340" height="224" fill="#f5b82e" />
          <rect x="0" y="0" width="340" height="224" fill="#ffffff" stroke="#1c1917" stroke-width="3" />
          <path d="M 0 0 L 170 124 L 340 0" fill="#f5f5f4" stroke="#1c1917" stroke-width="3" stroke-linejoin="miter" />
          <path d="M 0 224 L 128 118 M 340 224 L 212 118" stroke="#d6d3d1" stroke-width="2.5" />
          <!-- Pine Seal Wax Stamp -->
          <circle cx="170" cy="122" r="34" fill="#14532d" stroke="#ffffff" stroke-width="4" />
          <polygon points="170,100 186,126 154,126" fill="#f5b82e" />
          <rect x="167" y="126" width="6" height="12" fill="#86efac" />
        </g>
      </g>`;

    case 'assets':
      return `
      <g transform="translate(722, 98)">
        <rect x="14" y="14" width="388" height="404" fill="#f5b82e" />
        <rect x="0" y="0" width="388" height="404" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
        <!-- Swatch Grid -->
        <rect x="28" y="28" width="156" height="156" fill="#14532d" stroke="#1c1917" stroke-width="2" />
        <text x="44" y="164" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#ffffff" letter-spacing="1.4">PONDEROSA</text>

        <rect x="204" y="28" width="156" height="156" fill="#f5b82e" stroke="#1c1917" stroke-width="2" />
        <text x="220" y="164" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#1c1917" letter-spacing="1.4">SUNLIT AMBER</text>

        <rect x="28" y="204" width="156" height="108" fill="#f7f6f2" stroke="#1c1917" stroke-width="2" />
        <text x="44" y="292" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#44403c" letter-spacing="1.4">LIMESTONE</text>

        <rect x="204" y="204" width="156" height="108" fill="#1c1917" stroke="#1c1917" stroke-width="2" />
        <text x="220" y="292" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#f5b82e" letter-spacing="1.4">CHARCOAL</text>

        <text x="28" y="362" font-family="Playfair Display" font-weight="900" font-size="26" fill="#1c1917">Official Seal &amp; Kit</text>
      </g>`;

    case 'privacy':
      return `
      <g transform="translate(722, 98)">
        <circle cx="204" cy="214" r="172" fill="#eaf5ee" stroke="#c3e0cc" stroke-width="2" />
        <!-- Civic Shield -->
        <path d="M 204 66 L 324 112 L 324 216 C 324 294, 270 342, 204 366 C 138 342, 84 294, 84 216 L 84 112 Z" fill="#ffffff" stroke="#1c1917" stroke-width="3.5" />
        <!-- Padlock Shackle -->
        <path d="M 164 196 L 164 162 C 164 136, 244 136, 244 162 L 244 196" fill="none" stroke="#14532d" stroke-width="14" stroke-linecap="square" />
        <!-- Padlock Body -->
        <rect x="142" y="194" width="124" height="104" fill="#14532d" stroke="#1c1917" stroke-width="3" />
        <circle cx="204" cy="238" r="14" fill="#f5b82e" />
        <rect x="199" y="244" width="10" height="24" fill="#f5b82e" />
      </g>`;

    case 'linkinbio':
      return `
      <g transform="translate(722, 96)">
        <circle cx="204" cy="216" r="172" fill="#eaf5ee" stroke="#c3e0cc" stroke-width="2" />
        <!-- Trailhead Signpost Pole -->
        <rect x="194" y="64" width="20" height="310" fill="#1c1917" />
        <!-- Directional Sign 1 (Right, Deep Ponderosa) -->
        <polygon points="104,96 312,96 346,126 312,156 104,156" fill="#14532d" stroke="#1c1917" stroke-width="3" />
        <text x="134" y="132" font-family="JetBrains Mono" font-weight="700" font-size="16" fill="#ffffff" letter-spacing="2">VOLUNTEER</text>
        <!-- Directional Sign 2 (Left, Sunlit Amber) -->
        <polygon points="304,180 96,180 62,210 96,240 304,240" fill="#f5b82e" stroke="#1c1917" stroke-width="3" />
        <text x="116" y="216" font-family="JetBrains Mono" font-weight="700" font-size="16" fill="#1c1917" letter-spacing="2">TRAIL MAP</text>
        <!-- Directional Sign 3 (Right, Paper White) -->
        <polygon points="116,264 316,264 348,294 316,324 116,324" fill="#ffffff" stroke="#1c1917" stroke-width="3" />
        <text x="148" y="300" font-family="JetBrains Mono" font-weight="700" font-size="16" fill="#14532d" letter-spacing="2">DONATE</text>
      </g>`;

    case 'dogs':
      return `
      <g transform="translate(722, 96)">
        <circle cx="204" cy="216" r="174" fill="#fef7e6" stroke="#f3dfb0" stroke-width="2" />
        <circle cx="204" cy="216" r="138" fill="#ffffff" stroke="#14532d" stroke-width="4" />
        <!-- Leash arc -->
        <path d="M 76 268 C 72 146, 152 72, 268 88" fill="none" stroke="#f5b82e" stroke-width="10" stroke-linecap="round" stroke-dasharray="14 10" />
        <!-- Paw Print -->
        <ellipse cx="144" cy="176" rx="22" ry="28" transform="rotate(-18 144 176)" fill="#14532d" />
        <ellipse cx="188" cy="148" rx="22" ry="28" transform="rotate(-6 188 148)" fill="#15803d" />
        <ellipse cx="234" cy="154" rx="22" ry="28" transform="rotate(8 234 154)" fill="#15803d" />
        <ellipse cx="270" cy="186" rx="21" ry="27" transform="rotate(22 270 186)" fill="#14532d" />
        <path d="M 148 254 C 148 214, 260 214, 260 254 C 260 284, 232 292, 204 282 C 176 292, 148 284, 148 254 Z" fill="#14532d" />
        <!-- 6-FT LEASH Pill -->
        <rect x="116" y="328" width="176" height="44" fill="#14532d" stroke="#1c1917" stroke-width="2.5" />
        <text x="204" y="356" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="15" fill="#f5b82e" letter-spacing="2">6-FT LEASH</text>
      </g>`;

    case 'spotlight':
      return `
      <g transform="translate(722, 96)">
        <circle cx="204" cy="216" r="174" fill="#fef7e6" stroke="#f3dfb0" stroke-width="2" />
        <circle cx="204" cy="216" r="136" fill="#14532d" stroke="#1c1917" stroke-width="3.5" />
        <circle cx="204" cy="216" r="118" fill="none" stroke="#f5b82e" stroke-width="2" stroke-dasharray="6 8" />
        <!-- Bold Sunlit Star -->
        <polygon points="204,114 231,176 298,182 247,226 262,292 204,257 146,292 161,226 110,182 177,176" fill="url(#amberGrad)" stroke="#ffffff" stroke-width="3" />
        <!-- Inner silhouette icon -->
        <circle cx="204" cy="198" r="16" fill="#14532d" />
        <path d="M 178 242 C 178 224, 190 216, 204 216 C 218 216, 230 224, 230 242 Z" fill="#14532d" />
      </g>`;
  }
}

function renderPhotoFramePlate(badge: string, caption: string): string {
  const outerX = PHOTO_PLATE_RECT.x - 12;
  const outerY = PHOTO_PLATE_RECT.y - 12;
  const outerW = PHOTO_PLATE_RECT.width + 24;
  const outerH = PHOTO_PLATE_RECT.height + 92;

  return `
  <g>
    <!-- Hard Sunlit Amber offset shadow (DESIGN.md) -->
    <rect x="${outerX + 12}" y="${outerY + 12}" width="${outerW}" height="${outerH}" fill="#f5b82e" />
    <!-- Paper White architectural matte + Field Charcoal border -->
    <rect x="${outerX}" y="${outerY}" width="${outerW}" height="${outerH}" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
    <!-- Photo cutout placeholder (composited by sharp) -->
    <rect x="${PHOTO_PLATE_RECT.x}" y="${PHOTO_PLATE_RECT.y}" width="${PHOTO_PLATE_RECT.width}" height="${PHOTO_PLATE_RECT.height}" fill="#e7e5e4" />
    <!-- Bottom caption strip -->
    <rect x="${PHOTO_PLATE_RECT.x}" y="${PHOTO_PLATE_RECT.y + PHOTO_PLATE_RECT.height + 24}" width="10" height="10" transform="rotate(45 ${PHOTO_PLATE_RECT.x + 5} ${PHOTO_PLATE_RECT.y + PHOTO_PLATE_RECT.height + 29})" fill="#d97706" />
    <text x="${PHOTO_PLATE_RECT.x + 22}" y="${PHOTO_PLATE_RECT.y + PHOTO_PLATE_RECT.height + 35}" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#14532d" letter-spacing="1.8">${escapeXml(badge)}</text>
    <text x="${PHOTO_PLATE_RECT.x + PHOTO_PLATE_RECT.width}" y="${PHOTO_PLATE_RECT.y + PHOTO_PLATE_RECT.height + 35}" text-anchor="end" font-family="JetBrains Mono" font-weight="700" font-size="12" fill="#78716c" letter-spacing="1.2">${escapeXml(caption)}</text>
    <line x1="${PHOTO_PLATE_RECT.x}" y1="${PHOTO_PLATE_RECT.y + PHOTO_PLATE_RECT.height + 52}" x2="${PHOTO_PLATE_RECT.x + PHOTO_PLATE_RECT.width}" y2="${PHOTO_PLATE_RECT.y + PHOTO_PLATE_RECT.height + 52}" stroke="#e7e5e4" stroke-width="1.5" />
  </g>`;
}

function renderEventCalendarPlate(monthYear: string, dayNumber: string, weekday: string, time: string, locationName: string): string {
  const x = 724;
  const y = 102;
  const w = 396;
  const h = 416;
  const locationLines = wrapLines(locationName, 26, 2);

  return `
  <g>
    <!-- Hard Sunlit Amber offset shadow -->
    <rect x="${x + 12}" y="${y + 12}" width="${w}" height="${h}" fill="#f5b82e" />
    <!-- Architectural calendar plate -->
    <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ffffff" stroke="#1c1917" stroke-width="2.5" />
    <!-- Deep Ponderosa header band -->
    <rect x="${x}" y="${y}" width="${w}" height="82" fill="#14532d" />
    <rect x="${x}" y="${y + 76}" width="${w}" height="6" fill="#f5b82e" />
    <text x="${x + w / 2}" y="${y + 49}" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="19" fill="#ffffff" letter-spacing="2.8">${escapeXml(monthYear)}</text>

    <!-- Day number + Weekday -->
    <text x="${x + w / 2}" y="${y + 216}" text-anchor="middle" font-family="Playfair Display" font-weight="900" font-size="132" fill="#1c1917">${escapeXml(dayNumber)}</text>
    <text x="${x + w / 2}" y="${y + 266}" text-anchor="middle" font-family="JetBrains Mono" font-weight="700" font-size="17" fill="#15803d" letter-spacing="3">${escapeXml(weekday)}</text>

    <!-- Footer logistics strip -->
    <rect x="${x + 1}" y="${y + 296}" width="${w - 2}" height="${h - 297}" fill="#f7f6f2" />
    <line x1="${x}" y1="${y + 296}" x2="${x + w}" y2="${y + 296}" stroke="#d6d3d1" stroke-width="2" />
    <text x="${x + 28}" y="${y + 332}" font-family="JetBrains Mono" font-weight="700" font-size="15" fill="#1c1917" letter-spacing="1.4">${escapeXml(time.toUpperCase())}</text>
    ${locationLines.map((line, index) => `<text x="${x + 28}" y="${y + 362 + index * 24}" font-family="Inter" font-weight="600" font-size="18" fill="#44403c">${escapeXml(line)}</text>`).join('')}
  </g>`;
}

export function buildSocialCardSvg(spec: SocialCardSpec): string {
  const headlineLayout = computeHeadlineLayout(spec.headline);
  const subtitleLines = wrapLines(spec.subtitle, 43, 3);

  const headlineStartY = 228;
  const lastHeadlineBaseline = headlineStartY + (headlineLayout.lines.length - 1) * headlineLayout.lineHeight;
  const ruleY = lastHeadlineBaseline + 26;
  const subtitleStartY = ruleY + 42;

  const rightVisual =
    spec.visual.kind === 'illustration'
      ? renderStaticIllustration(spec.visual.art)
      : spec.visual.kind === 'photo'
        ? renderPhotoFramePlate(spec.visual.badge, spec.visual.caption)
        : renderEventCalendarPlate(spec.visual.monthYear, spec.visual.dayNumber, spec.visual.weekday, spec.visual.time, spec.visual.locationName);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${SOCIAL_CARD_WIDTH}" height="${SOCIAL_CARD_HEIGHT}" viewBox="0 0 ${SOCIAL_CARD_WIDTH} ${SOCIAL_CARD_HEIGHT}">
  <defs>
    <linearGradient id="limestoneGround" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fdfcf9" />
      <stop offset="55%" stop-color="#f9f8f4" />
      <stop offset="100%" stop-color="#f2efe7" />
    </linearGradient>
    <radialGradient id="mistAura" cx="78%" cy="50%" r="44%">
      <stop offset="0%" stop-color="#dff2e5" stop-opacity="0.9" />
      <stop offset="65%" stop-color="#ecf7ef" stop-opacity="0.35" />
      <stop offset="100%" stop-color="#f9f8f4" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="ponderosaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#16a34a" />
      <stop offset="100%" stop-color="#14532d" />
    </linearGradient>
    <linearGradient id="amberGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fcd34d" />
      <stop offset="100%" stop-color="#f59e0b" />
    </linearGradient>
    <linearGradient id="skyLightGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#eaf4fb" />
      <stop offset="100%" stop-color="#f8faf8" />
    </linearGradient>
  </defs>

  <!-- Light-mode Limestone Paper background -->
  <rect width="${SOCIAL_CARD_WIDTH}" height="${SOCIAL_CARD_HEIGHT}" fill="url(#limestoneGround)" />
  <rect width="${SOCIAL_CARD_WIDTH}" height="${SOCIAL_CARD_HEIGHT}" fill="url(#mistAura)" />

  <!-- Subtle topographic contours -->
  ${renderTopographicBackdrop()}

  <!-- Architectural Civic Field Journal top bar -->
  <rect x="0" y="0" width="${SOCIAL_CARD_WIDTH}" height="8" fill="#14532d" />
  <rect x="0" y="0" width="210" height="8" fill="#f5b82e" />

  <!-- Top-left Brand Lockup (FUVP circular seal composited at x=72, y=52, 54x54) -->
  <text x="142" y="75" font-family="Inter" font-weight="600" font-size="22" fill="#14532d">Friends of Ute Valley Park</text>
  <text x="142" y="98" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#78716c" letter-spacing="2">FUVP.ORG</text>

  <!-- Rotated Sunlit Amber Surveyor Diamond + Category Eyebrow -->
  <rect x="74" y="148" width="10" height="10" transform="rotate(45 79 153)" fill="#d97706" />
  <text x="98" y="159" font-family="JetBrains Mono" font-weight="700" font-size="15" fill="#15803d" letter-spacing="2.4">${escapeXml(spec.eyebrow)}</text>

  <!-- Editorial Playfair Display Black Headline -->
  ${headlineLayout.lines
    .map(
      (line, index) =>
        `<text x="72" y="${headlineStartY + index * headlineLayout.lineHeight}" font-family="Playfair Display" font-weight="900" font-size="${headlineLayout.fontSize}" fill="#1c1917">${escapeXml(line)}</text>`,
    )
    .join('\n  ')}

  <!-- Sunlit Amber Rule -->
  <rect x="72" y="${ruleY}" width="72" height="5" fill="#f5b82e" />

  <!-- Inter Body Subtitle -->
  ${subtitleLines.map((line, index) => `<text x="72" y="${subtitleStartY + index * 35}" font-family="Inter" font-weight="400" font-size="24" fill="#44403c">${escapeXml(line)}</text>`).join('\n  ')}

  <!-- Bottom Metadata Rule & Footnote -->
  <line x1="72" y1="534" x2="646" y2="534" stroke="#d6d3d1" stroke-width="1.5" />
  <text x="72" y="566" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="#57534e" letter-spacing="1.8">${escapeXml(spec.footer)}</text>

  <!-- Right-hand Page Visual -->
  ${rightVisual}
</svg>`;
}
