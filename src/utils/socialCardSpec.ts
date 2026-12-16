import { createHash } from 'node:crypto';
import { formatShortMonthDayYear, formatShortMonthYear } from './date.ts';
import { normalizeSeoText, SITE_URL, truncateText } from './seo.ts';

export const SOCIAL_CARD_WIDTH = 1200;
export const SOCIAL_CARD_HEIGHT = 630;
export const SOCIAL_CARD_TEMPLATE_VERSION = 'v1-light-civic-journal';

export type StaticCardArt =
  | 'home'
  | 'visit'
  | 'volunteer'
  | 'donate'
  | 'about'
  | 'domain'
  | 'news'
  | 'rules'
  | 'faq'
  | 'contact'
  | 'assets'
  | 'privacy'
  | 'linkinbio'
  | 'dogs'
  | 'spotlight'
  | 'tour3d';

export type SocialCardVisual =
  | {
      kind: 'illustration';
      art: StaticCardArt;
    }
  | {
      kind: 'photo';
      imagePath: string;
      badge: string;
      caption: string;
      focalPosition: 'attention' | 'north' | 'center';
    }
  | {
      kind: 'event';
      monthYear: string;
      dayNumber: string;
      weekday: string;
      time: string;
      locationName: string;
    };

export interface SocialCardSpec {
  slug: string;
  eyebrow: string;
  headline: string;
  subtitle: string;
  footer: string;
  alt: string;
  ogTitle: string;
  ogDescription: string;
  visual: SocialCardVisual;
}

export const STATIC_SOCIAL_CARDS: readonly SocialCardSpec[] = [
  {
    slug: 'home',
    eyebrow: 'COLORADO SPRINGS · 550 ACRES',
    headline: 'Stewarding Ute Valley Park',
    subtitle: 'Volunteer trail care, visitor guides, and open-space advocacy for a 550-acre urban wildland.',
    footer: 'FRIENDS OF UTE VALLEY PARK · FUVP.ORG',
    alt: 'Stewarding Ute Valley Park. Volunteer trail care, visitor guides, and open-space advocacy. Illustrated stone arch, ponderosa pine, Pikes Peak skyline, and trail map, volunteer, and 3D badges.',
    ogTitle: 'Friends of Ute Valley Park — Colorado Springs Open Space Stewardship',
    ogDescription: 'Volunteer-led nonprofit protecting and maintaining 550 acres of trails, wildlife habitat, and open space at Ute Valley Park in Colorado Springs.',
    visual: { kind: 'illustration', art: 'home' },
  },
  {
    slug: 'visit',
    eyebrow: 'PLAN YOUR VISIT',
    headline: 'Trails, maps & trailheads',
    subtitle: 'Interactive park map, five trailhead lots, seasonal park hours, and current trail conditions.',
    footer: 'UTE VALLEY PARK · COLORADO SPRINGS, CO',
    alt: 'Trails, maps and trailheads. Interactive park map, five trailhead lots, seasonal park hours, and current trail conditions. Illustrated topographic trail map with five trailhead pins and compass.',
    ogTitle: 'Plan Your Visit to Ute Valley Park',
    ogDescription: 'Explore Ute Valley Park trailheads, interactive map, park hours, parking amenities, and trail difficulty guidance.',
    visual: { kind: 'illustration', art: 'visit' },
  },
  {
    slug: 'volunteer',
    eyebrow: 'GET INVOLVED',
    headline: 'Volunteer on the trails',
    subtitle: 'Join hands-on trail workdays, habitat restoration, and community stewardship sessions.',
    footer: 'ALL TOOLS PROVIDED · NO EXPERIENCE REQUIRED',
    alt: 'Volunteer on the trails. Join hands-on trail workdays, habitat restoration, and community stewardship sessions. Illustrated stewardship trail tools, pine sprig, and workday calendar badge.',
    ogTitle: 'Volunteer with Friends of Ute Valley Park',
    ogDescription: 'Sign up for upcoming trail maintenance workdays and stewardship events at Ute Valley Park in Colorado Springs.',
    visual: { kind: 'illustration', art: 'volunteer' },
  },
  {
    slug: 'donate',
    eyebrow: '501(C)(3) PUBLIC CHARITY',
    headline: 'Support Ute Valley Park',
    subtitle: 'Every dollar funds trail tools, native seed, signage, and volunteer-led park restoration.',
    footer: 'ALL-VOLUNTEER NONPROFIT · TAX-DEDUCTIBLE',
    alt: 'Support Ute Valley Park. Every dollar funds trail tools, native seed, signage, and volunteer-led park restoration. Illustrated sunlit heart framed with a ponderosa pine sprout.',
    ogTitle: 'Donate to Friends of Ute Valley Park',
    ogDescription: 'Support volunteer-led trail maintenance, restoration, and conservation at Ute Valley Park with a tax-deductible donation.',
    visual: { kind: 'illustration', art: 'donate' },
  },
  {
    slug: 'about',
    eyebrow: 'EST. 2012 · ALL VOLUNTEER',
    headline: 'About Friends of Ute Valley',
    subtitle: 'Meet the local volunteers partnering with Colorado Springs Parks to care for 550 acres.',
    footer: '501(C)(3) NONPROFIT · COLORADO SPRINGS, CO',
    alt: 'About Friends of Ute Valley. Meet the local volunteers partnering with Colorado Springs Parks to care for 550 acres. Illustrated trio of volunteer stewards with an Est. 2012 crest.',
    ogTitle: 'About Friends of Ute Valley Park',
    ogDescription: 'Learn about our mission, history since 2012, City of Colorado Springs partnership, and the volunteers behind FUVP.',
    visual: { kind: 'illustration', art: 'about' },
  },
  {
    slug: 'about/official-organization-domain',
    eyebrow: 'OFFICIAL IDENTITY',
    headline: 'Official organization domain',
    subtitle: 'Verification that fuvp.org is the official website and email domain for Friends of Ute Valley Park.',
    footer: 'VERIFIED PUBLIC RECORD · FUVP.ORG',
    alt: 'Official organization domain. Verification that fuvp.org is the official website and email domain. Illustrated verification shield with checkmark and fuvp.org badge.',
    ogTitle: 'Official Organization Domain — Friends of Ute Valley Park',
    ogDescription: 'Confirmation that fuvp.org is the official web and email domain of Friends of Ute Valley Park.',
    visual: { kind: 'illustration', art: 'domain' },
  },
  {
    slug: 'news',
    eyebrow: 'PARK DISPATCHES',
    headline: 'News & trail updates',
    subtitle: 'Workday recaps, trail improvements, wildlife notes, and stewardship announcements from the park.',
    footer: 'FIELD REPORTS · FUVP.ORG/NEWS',
    alt: 'News and trail updates. Workday recaps, trail improvements, wildlife notes, and stewardship announcements. Illustrated editorial dispatch folio with ponderosa crest.',
    ogTitle: 'Park News & Stewardship Updates — Friends of Ute Valley Park',
    ogDescription: 'Read the latest Ute Valley Park news, trail maintenance reports, and Friends of Ute Valley Park announcements.',
    visual: { kind: 'illustration', art: 'news' },
  },
  {
    slug: 'rules',
    eyebrow: 'ORDINANCES & ETIQUETTE',
    headline: 'Ute Valley Park rules',
    subtitle: 'Seasonal hours, leash laws, e-bike ordinances, trail right-of-way, and wildfire safety.',
    footer: 'COLORADO SPRINGS PARKS · PUBLIC GUIDANCE',
    alt: 'Ute Valley Park rules. Seasonal hours, leash laws, e-bike ordinances, trail right-of-way, and wildfire safety. Illustrated civic shield and trailhead regulation signpost.',
    ogTitle: 'Ute Valley Park Rules & City Ordinances',
    ogDescription: 'Review Ute Valley Park hours, leash laws, trail right-of-way etiquette, e-bike rules, and safety ordinances.',
    visual: { kind: 'illustration', art: 'rules' },
  },
  {
    slug: 'faq',
    eyebrow: 'VISITOR ANSWERS',
    headline: 'Frequently asked questions',
    subtitle: 'Quick answers on park hours, trailhead parking, restrooms, rattlesnakes, and volunteering.',
    footer: 'PRACTICAL PARK GUIDE · FUVP.ORG/FAQ',
    alt: 'Frequently asked questions. Quick answers on park hours, trailhead parking, restrooms, rattlesnakes, and volunteering. Illustrated trailhead information compass crest.',
    ogTitle: 'Ute Valley Park FAQ — Hours, Parking & Wildlife Safety',
    ogDescription: 'Answers to common questions about Ute Valley Park hours, parking trailheads, restrooms, wildlife safety, and volunteering.',
    visual: { kind: 'illustration', art: 'faq' },
  },
  {
    slug: 'contact',
    eyebrow: 'GET IN TOUCH',
    headline: 'Contact our volunteer team',
    subtitle: 'Questions about workdays, group volunteering, trail conditions, or community partnerships.',
    footer: 'VOLUNTEER-LED · COLORADO SPRINGS, CO',
    alt: 'Contact our volunteer team. Questions about workdays, group volunteering, trail conditions, or partnerships. Illustrated field dispatch postcard with trailhead pin.',
    ogTitle: 'Contact Friends of Ute Valley Park',
    ogDescription: 'Reach the Friends of Ute Valley Park volunteer team for questions about stewardship, events, or partnerships.',
    visual: { kind: 'illustration', art: 'contact' },
  },
  {
    slug: 'assets',
    eyebrow: 'BRAND & MEDIA KIT',
    headline: 'Official logos & brand assets',
    subtitle: 'Download high-resolution Friends of Ute Valley Park seals and marks for partner and media use.',
    footer: 'PARTNER & PRESS RESOURCES · FUVP.ORG',
    alt: 'Official logos and brand assets. Download high-resolution Friends of Ute Valley Park seals and marks. Illustrated brand sheet with Ponderosa and Sunlit Amber color swatches.',
    ogTitle: 'Official Brand Assets & Logos — Friends of Ute Valley Park',
    ogDescription: 'Download official Friends of Ute Valley Park logos and seals for approved community, partner, and media use.',
    visual: { kind: 'illustration', art: 'assets' },
  },
  {
    slug: 'privacy',
    eyebrow: 'PUBLIC TRUST',
    headline: 'Privacy policy',
    subtitle: 'How Friends of Ute Valley Park handles newsletter signups, contact messages, and website data.',
    footer: 'TRANSPARENT STEWARDSHIP · FUVP.ORG',
    alt: 'Privacy policy. How Friends of Ute Valley Park handles newsletter signups, contact messages, and website data. Illustrated civic shield with geometric padlock.',
    ogTitle: 'Privacy Policy — Friends of Ute Valley Park',
    ogDescription: 'How Friends of Ute Valley Park collects, uses, and protects website, newsletter, and contact form data.',
    visual: { kind: 'illustration', art: 'privacy' },
  },
  {
    slug: 'linkinbio',
    eyebrow: 'QUICK LINKS',
    headline: 'Friends of Ute Valley links',
    subtitle: 'Direct links to upcoming volunteer workdays, trail maps, donations, and our tool wishlist.',
    footer: 'ALL ESSENTIAL RESOURCES · FUVP.ORG',
    alt: 'Friends of Ute Valley links. Direct links to volunteer workdays, trail maps, donations, and tool wishlist. Illustrated trail signpost with directional arrows.',
    ogTitle: 'Quick Links — Friends of Ute Valley Park',
    ogDescription: 'Quick access to Friends of Ute Valley Park volunteer events, maps, donations, and current tool wishlist needs.',
    visual: { kind: 'illustration', art: 'linkinbio' },
  },
  {
    slug: 'leavenotrace/dogs',
    eyebrow: 'LEAVE NO TRACE',
    headline: 'Dogs at Ute Valley Park',
    subtitle: 'Six-foot leash rules, pack-it-out etiquette, wildlife safety, and nearby off-leash dog parks.',
    footer: 'KEEP DOGS LEASHED · PROTECT WILDLIFE',
    alt: 'Dogs at Ute Valley Park. Six-foot leash rules, pack-it-out etiquette, wildlife safety, and nearby off-leash dog parks. Illustrated paw print badge encircled by a leash arc.',
    ogTitle: 'Dogs at Ute Valley Park — Leash Rules & Safety',
    ogDescription: 'Dog rules for Ute Valley Park: leash requirements, waste pack-out, wildlife safety, and nearby off-leash dog parks.',
    visual: { kind: 'illustration', art: 'dogs' },
  },
  {
    slug: 'volunteerspotlight',
    eyebrow: 'COMMUNITY STEWARDS',
    headline: 'Volunteer spotlight',
    subtitle: 'Stories from the neighbors and trail stewards who build, restore, and advocate for the park.',
    footer: 'PEOPLE OF UTE VALLEY PARK · FUVP.ORG',
    alt: 'Volunteer spotlight. Stories from the neighbors and trail stewards who care for Ute Valley Park. Illustrated sunlit star medallion framing volunteer stewards.',
    ogTitle: 'Volunteer Spotlight — Friends of Ute Valley Park',
    ogDescription: 'Meet the volunteers behind Friends of Ute Valley Park and read stories from local trail stewards.',
    visual: { kind: 'illustration', art: 'spotlight' },
  },
  {
    slug: '3d-tour',
    eyebrow: 'INTERACTIVE 3D EXPLORER',
    headline: 'Explore Ute Valley in 3D',
    subtitle: 'Fly over real elevation terrain, designated trails, the stone arch, trailheads, and Pikes Peak vistas.',
    footer: 'WEBGL 3D TERRAIN · FUVP.ORG/3D-TOUR',
    alt: 'Explore Ute Valley in 3D. Fly over real elevation terrain, designated trails, the stone arch, and trailheads. Illustrated isometric 3D ridge wireframe with trail lines and pins.',
    ogTitle: '3D Park Tour — Explore Ute Valley Park',
    ogDescription: 'Explore Ute Valley Park in an interactive 3D tour featuring real trails, trailheads, the stone arch, and Pikes Peak vistas.',
    visual: { kind: 'illustration', art: 'tour3d' },
  },
];

const staticSocialCardMap = new Map<string, SocialCardSpec>(STATIC_SOCIAL_CARDS.map((spec) => [spec.slug, spec]));

export function getStaticSocialCardSpec(slug: string): SocialCardSpec {
  const found = staticSocialCardMap.get(slug);
  if (!found) {
    throw new Error(`No static social card spec configured for slug "${slug}"`);
  }
  return found;
}

export interface NewsSocialCardInput {
  slug: string;
  title: string;
  previewText: string;
  publishedOn: Date;
  imagePath: string;
}

export function createNewsSocialCardSpec(input: NewsSocialCardInput): SocialCardSpec {
  const cleanTitle = normalizeSeoText(input.title);
  const cleanPreview = normalizeSeoText(input.previewText);
  const shortDate = formatShortMonthDayYear(input.publishedOn);
  const eyebrowDate = formatShortMonthYear(input.publishedOn).toUpperCase();

  return {
    slug: `news/${input.slug}`,
    eyebrow: `PARK DISPATCH · ${eyebrowDate}`,
    headline: truncateText(cleanTitle, 72),
    subtitle: truncateText(cleanPreview, 125),
    footer: `PUBLISHED ${shortDate.toUpperCase()} · FUVP.ORG/NEWS`,
    alt: `${cleanTitle}. ${truncateText(cleanPreview, 120)} Framed park dispatch photograph from Ute Valley Park.`,
    ogTitle: cleanTitle,
    ogDescription: truncateText(cleanPreview, 160),
    visual: {
      kind: 'photo',
      imagePath: input.imagePath,
      badge: 'PARK DISPATCH',
      caption: shortDate.toUpperCase(),
      focalPosition: 'attention',
    },
  };
}

export interface EventSocialCardInput {
  slug: string;
  title: string;
  description: string;
  date: Date;
  time: string;
  locationName: string;
}

const monthYearUtcFormatter = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const weekdayUtcFormatter = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });

export function createEventSocialCardSpec(input: EventSocialCardInput): SocialCardSpec {
  const cleanTitle = normalizeSeoText(input.title);
  const cleanDescription = normalizeSeoText(input.description);
  const cleanTime = normalizeSeoText(input.time);
  const cleanLocation = normalizeSeoText(input.locationName);
  const shortDate = formatShortMonthDayYear(input.date);
  const monthYear = monthYearUtcFormatter.format(input.date).toUpperCase();
  const dayNumber = String(input.date.getUTCDate());
  const weekday = weekdayUtcFormatter.format(input.date).toUpperCase();

  return {
    slug: `events/${input.slug}`,
    eyebrow: 'VOLUNTEER WORKDAY',
    headline: truncateText(cleanTitle, 64),
    subtitle: truncateText(cleanDescription, 122),
    footer: `${cleanLocation.toUpperCase()} · ${cleanTime.toUpperCase()}`,
    alt: `${cleanTitle} on ${shortDate} (${cleanTime}) at ${cleanLocation}. Volunteer workday calendar card.`,
    ogTitle: `${cleanTitle} — ${shortDate}`,
    ogDescription: truncateText(`${shortDate} (${cleanTime}) at ${cleanLocation}. ${cleanDescription}`, 160),
    visual: {
      kind: 'event',
      monthYear,
      dayNumber,
      weekday,
      time: cleanTime,
      locationName: cleanLocation,
    },
  };
}

export interface TrailheadSocialCardInput {
  slug: string;
  name: string;
  description: string;
  latitude: number;
  longitude: number;
  imagePath: string;
}

export function createTrailheadSocialCardSpec(input: TrailheadSocialCardInput): SocialCardSpec {
  const cleanName = normalizeSeoText(input.name);
  const cleanDescription = normalizeSeoText(input.description);
  const coords = `${input.latitude.toFixed(4)}° N, ${Math.abs(input.longitude).toFixed(4)}° W`;

  return {
    slug: `trailheads/${input.slug}`,
    eyebrow: 'TRAILHEAD GUIDE',
    headline: cleanName,
    subtitle: truncateText(cleanDescription, 125),
    footer: `${coords} · PARKING & AMENITIES`,
    alt: `${cleanName}. ${truncateText(cleanDescription, 110)} Trailhead photograph and coordinates ${coords}.`,
    ogTitle: `${cleanName} — Ute Valley Park Parking & Directions`,
    ogDescription: truncateText(cleanDescription, 160),
    visual: {
      kind: 'photo',
      imagePath: input.imagePath,
      badge: 'TRAILHEAD',
      caption: coords,
      focalPosition: 'center',
    },
  };
}

export interface LeaveNoTraceSocialCardInput {
  slug: string;
  title: string;
  topText: string;
  imagePath: string;
  imageAlt: string;
}

export function createLeaveNoTraceSocialCardSpec(input: LeaveNoTraceSocialCardInput): SocialCardSpec {
  const cleanTitle = normalizeSeoText(input.title);
  const cleanTopText = normalizeSeoText(input.topText);
  const cleanAlt = normalizeSeoText(input.imageAlt);

  return {
    slug: `leavenotrace/${input.slug}`,
    eyebrow: 'LEAVE NO TRACE',
    headline: cleanTitle,
    subtitle: truncateText(cleanTopText, 125),
    footer: 'UTE VALLEY PARK STEWARDSHIP GUIDE',
    alt: `${cleanTitle}. Leave No Trace guide for Ute Valley Park. ${cleanAlt}.`,
    ogTitle: `${cleanTitle} — Leave No Trace at Ute Valley Park`,
    ogDescription: truncateText(cleanTopText, 160),
    visual: {
      kind: 'photo',
      imagePath: input.imagePath,
      badge: 'LEAVE NO TRACE',
      caption: 'UTE VALLEY PARK',
      focalPosition: 'attention',
    },
  };
}

export interface VolunteerSpotlightSocialCardInput {
  slug: string;
  name: string;
  intro: string;
  imagePath: string;
}

export function createVolunteerSpotlightSocialCardSpec(input: VolunteerSpotlightSocialCardInput): SocialCardSpec {
  const cleanName = normalizeSeoText(input.name);
  const cleanIntro = normalizeSeoText(input.intro);

  return {
    slug: `volunteerspotlight/${input.slug}`,
    eyebrow: 'VOLUNTEER SPOTLIGHT',
    headline: cleanName,
    subtitle: truncateText(cleanIntro, 125),
    footer: 'COMMUNITY STEWARDS · FUVP.ORG',
    alt: `Volunteer Spotlight: ${cleanName}. ${truncateText(cleanIntro, 110)} Framed volunteer portrait.`,
    ogTitle: `Volunteer Spotlight: ${cleanName} — Friends of Ute Valley Park`,
    ogDescription: truncateText(cleanIntro, 160),
    visual: {
      kind: 'photo',
      imagePath: input.imagePath,
      badge: 'SPOTLIGHT',
      caption: cleanName.toUpperCase(),
      focalPosition: 'north',
    },
  };
}

export function computeSocialCardVersion(spec: SocialCardSpec): string {
  const digest = createHash('sha256').update(SOCIAL_CARD_TEMPLATE_VERSION).update('\0').update(JSON.stringify(spec)).digest('hex');

  return digest.slice(0, 12);
}

export function buildSocialCardImageUrl(spec: SocialCardSpec): string {
  const version = computeSocialCardVersion(spec);
  return `${SITE_URL}/images/social/${spec.slug}.jpg?v=${version}`;
}
