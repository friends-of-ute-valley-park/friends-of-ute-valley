export const SITE_URL = 'https://fuvp.org';
export const SITE_NAME = 'Friends of Ute Valley Park';
export const SITE_ALTERNATE_NAME = 'FUVP';
export const SITE_LOCALE = 'en_US';
export const DEFAULT_DESCRIPTION = 'Friends of Ute Valley Park is a volunteer-led nonprofit helping protect, restore, and advocate for Ute Valley Park in Colorado Springs.';
export const ORGANIZATION_ID = `${SITE_URL}/#organization`;
export const WEBSITE_ID = `${SITE_URL}/#website`;
export const ORGANIZATION_LOGO_URL = `${SITE_URL}/images/logo-medium.jpg`;
export const ORGANIZATION_SAME_AS = ['https://www.facebook.com/FriendsOfUteValleyPark', 'https://www.instagram.com/friendsofutevalleypark/'] as const;

export interface BreadcrumbItem {
  name: string;
  path: string;
}

export interface OrganizationSchema {
  '@context': 'https://schema.org';
  '@type': 'NGO';
  '@id': string;
  name: string;
  alternateName: string;
  url: string;
  logo: string;
  foundingDate: string;
  description: string;
  areaServed: {
    '@type': 'City';
    name: string;
  };
  sameAs: readonly string[];
}

export interface WebSiteSchema {
  '@context': 'https://schema.org';
  '@type': 'WebSite';
  '@id': string;
  name: string;
  url: string;
  description: string;
  inLanguage: 'en';
  publisher: {
    '@id': string;
  };
}

export interface BreadcrumbListSchema {
  '@context': 'https://schema.org';
  '@type': 'BreadcrumbList';
  itemListElement: {
    '@type': 'ListItem';
    position: number;
    name: string;
    item: string;
  }[];
}

export interface NewsArticleSchema {
  '@context': 'https://schema.org';
  '@type': 'NewsArticle';
  headline: string;
  description: string;
  url: string;
  mainEntityOfPage: string;
  datePublished: string;
  image: string;
  inLanguage: 'en';
  author: {
    '@id': string;
  };
  publisher: {
    '@id': string;
  };
}

export interface VolunteerEventSchema {
  '@context': 'https://schema.org';
  '@type': 'Event';
  name: string;
  description: string;
  startDate: string;
  eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode';
  eventStatus: 'https://schema.org/EventScheduled';
  isAccessibleForFree: true;
  url: string;
  image: string;
  location: {
    '@type': 'Place';
    name: string;
    address: string;
    hasMap?: string;
    geo?: {
      '@type': 'GeoCoordinates';
      latitude: number;
      longitude: number;
    };
  };
  organizer: {
    '@id': string;
  };
}

export interface TrailheadPlaceSchema {
  '@context': 'https://schema.org';
  '@type': 'Place';
  name: string;
  description: string;
  url: string;
  image: string;
  hasMap: string;
  address: {
    '@type': 'PostalAddress';
    streetAddress: string;
    addressLocality: string;
    addressRegion: string;
    addressCountry: string;
  };
  geo: {
    '@type': 'GeoCoordinates';
    latitude: number;
    longitude: number;
  };
  containedInPlace: {
    '@type': 'Park';
    name: string;
  };
}

export interface FaqPageSchema {
  '@context': 'https://schema.org';
  '@type': 'FAQPage';
  mainEntity: {
    '@type': 'Question';
    name: string;
    acceptedAnswer: {
      '@type': 'Answer';
      text: string;
    };
  }[];
}

export interface WebApplicationSchema {
  '@context': 'https://schema.org';
  '@type': 'WebApplication';
  name: string;
  description: string;
  url: string;
  image: string;
  applicationCategory: string;
  operatingSystem: string;
  browserRequirements: string;
  isAccessibleForFree: true;
  offers: {
    '@type': 'Offer';
    price: string;
    priceCurrency: string;
  };
  inLanguage: 'en';
  publisher: {
    '@id': string;
  };
}

export type JsonLdNode = OrganizationSchema | WebSiteSchema | BreadcrumbListSchema | NewsArticleSchema | VolunteerEventSchema | TrailheadPlaceSchema | FaqPageSchema | WebApplicationSchema;

export function stripHtmlTags(input: string): string {
  return input
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeSeoText(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

export function truncateText(input: string, maxLength: number): string {
  const clean = normalizeSeoText(input);
  if (clean.length <= maxLength) {
    return clean;
  }

  const sliced = clean.slice(0, Math.max(1, maxLength - 1));
  const lastSpace = sliced.lastIndexOf(' ');
  const cutoff = lastSpace > Math.floor(maxLength * 0.55) ? sliced.slice(0, lastSpace) : sliced;

  return `${cutoff.replace(/[,;:\-–—\s]+$/u, '')}…`;
}

export function normalizeCanonicalPath(pathname: string): string {
  const trimmed = pathname.trim();
  if (!trimmed || trimmed === '/') {
    return '/';
  }

  const withoutQuery = trimmed.split(/[?#]/)[0] ?? '/';
  const withLeadingSlash = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
  const collapsed = withLeadingSlash.replace(/\/{2,}/g, '/');

  if (collapsed === '/') {
    return '/';
  }

  const lastSegment = collapsed.split('/').pop() ?? '';
  if (lastSegment.includes('.')) {
    return collapsed;
  }

  return collapsed.endsWith('/') ? collapsed : `${collapsed}/`;
}

export function buildCanonicalUrl(pathname: string): string {
  return `${SITE_URL}${normalizeCanonicalPath(pathname)}`;
}

export function formatDocumentTitle(title: string, isHome = false): string {
  const cleanTitle = normalizeSeoText(title);
  if (isHome || !cleanTitle || cleanTitle.toLowerCase() === 'home') {
    return `${SITE_NAME} — Colorado Springs Open Space Stewardship`;
  }

  if (cleanTitle.includes(SITE_NAME)) {
    return cleanTitle;
  }

  return `${cleanTitle} - ${SITE_NAME}`;
}

export function resolveSocialCardSlug(pathname: string): string {
  const normalized = normalizeCanonicalPath(pathname);
  if (normalized === '/') {
    return 'home';
  }

  return normalized.replace(/^\/+/, '').replace(/\/+$/, '');
}

export function buildHomeJsonLd(): JsonLdNode[] {
  const organization: OrganizationSchema = {
    '@context': 'https://schema.org',
    '@type': 'NGO',
    '@id': ORGANIZATION_ID,
    name: SITE_NAME,
    alternateName: SITE_ALTERNATE_NAME,
    url: `${SITE_URL}/`,
    logo: ORGANIZATION_LOGO_URL,
    foundingDate: '2012',
    description: DEFAULT_DESCRIPTION,
    areaServed: {
      '@type': 'City',
      name: 'Colorado Springs, CO',
    },
    sameAs: ORGANIZATION_SAME_AS,
  };

  const website: WebSiteSchema = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': WEBSITE_ID,
    name: SITE_NAME,
    url: `${SITE_URL}/`,
    description: DEFAULT_DESCRIPTION,
    inLanguage: 'en',
    publisher: {
      '@id': ORGANIZATION_ID,
    },
  };

  return [organization, website];
}

export function buildBreadcrumbJsonLd(items: readonly BreadcrumbItem[]): BreadcrumbListSchema {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: normalizeSeoText(item.name),
      item: buildCanonicalUrl(item.path),
    })),
  };
}

export interface NewsArticleJsonLdInput {
  headline: string;
  description: string;
  path: string;
  publishedOn: Date;
  imageUrl: string;
}

export function buildNewsArticleJsonLd(input: NewsArticleJsonLdInput): NewsArticleSchema {
  const canonicalUrl = buildCanonicalUrl(input.path);

  return {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: normalizeSeoText(input.headline),
    description: normalizeSeoText(input.description),
    url: canonicalUrl,
    mainEntityOfPage: canonicalUrl,
    datePublished: input.publishedOn.toISOString(),
    image: input.imageUrl,
    inLanguage: 'en',
    author: {
      '@id': ORGANIZATION_ID,
    },
    publisher: {
      '@id': ORGANIZATION_ID,
    },
  };
}

export interface EventJsonLdInput {
  name: string;
  description: string;
  path: string;
  startDate: Date;
  imageUrl: string;
  locationName: string;
  directionsLink?: string;
  latitude?: number;
  longitude?: number;
}

export function buildEventJsonLd(input: EventJsonLdInput): VolunteerEventSchema {
  const location: VolunteerEventSchema['location'] = {
    '@type': 'Place',
    name: normalizeSeoText(input.locationName),
    address: 'Ute Valley Park, Colorado Springs, CO',
  };

  if (input.directionsLink) {
    location.hasMap = input.directionsLink;
  }

  if (input.latitude !== undefined && input.longitude !== undefined) {
    location.geo = {
      '@type': 'GeoCoordinates',
      latitude: input.latitude,
      longitude: input.longitude,
    };
  }

  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: normalizeSeoText(input.name),
    description: normalizeSeoText(input.description),
    startDate: input.startDate.toISOString(),
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    eventStatus: 'https://schema.org/EventScheduled',
    isAccessibleForFree: true,
    url: buildCanonicalUrl(input.path),
    image: input.imageUrl,
    location,
    organizer: {
      '@id': ORGANIZATION_ID,
    },
  };
}

export interface TrailheadJsonLdInput {
  name: string;
  description: string;
  path: string;
  imageUrl: string;
  directionsLink: string;
  location: string;
  latitude: number;
  longitude: number;
}

export function buildTrailheadJsonLd(input: TrailheadJsonLdInput): TrailheadPlaceSchema {
  return {
    '@context': 'https://schema.org',
    '@type': 'Place',
    name: normalizeSeoText(input.name),
    description: normalizeSeoText(input.description),
    url: buildCanonicalUrl(input.path),
    image: input.imageUrl,
    hasMap: input.directionsLink,
    address: {
      '@type': 'PostalAddress',
      streetAddress: normalizeSeoText(input.location),
      addressLocality: 'Colorado Springs',
      addressRegion: 'CO',
      addressCountry: 'US',
    },
    geo: {
      '@type': 'GeoCoordinates',
      latitude: input.latitude,
      longitude: input.longitude,
    },
    containedInPlace: {
      '@type': 'Park',
      name: 'Ute Valley Park',
    },
  };
}

export interface FaqItemInput {
  question: string;
  answer: string;
}

export function buildFaqJsonLd(items: readonly FaqItemInput[]): FaqPageSchema {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: stripHtmlTags(item.question),
      acceptedAnswer: {
        '@type': 'Answer',
        text: stripHtmlTags(item.answer),
      },
    })),
  };
}

export interface WebApplicationJsonLdInput {
  name: string;
  description: string;
  path: string;
  imageUrl: string;
  applicationCategory: string;
}

export function buildWebApplicationJsonLd(input: WebApplicationJsonLdInput): WebApplicationSchema {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: normalizeSeoText(input.name),
    description: normalizeSeoText(input.description),
    url: buildCanonicalUrl(input.path),
    image: input.imageUrl,
    applicationCategory: input.applicationCategory,
    operatingSystem: 'Any',
    browserRequirements: 'Requires WebGL and JavaScript',
    isAccessibleForFree: true,
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
    },
    inLanguage: 'en',
    publisher: {
      '@id': ORGANIZATION_ID,
    },
  };
}

export function serializeJsonLd(nodes: readonly JsonLdNode[]): string {
  const payload = nodes.length === 1 ? nodes[0] : nodes;
  return JSON.stringify(payload).replaceAll('<', '\\u003c');
}
