import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getCollection, type CollectionEntry } from 'astro:content';
import { resolveMeetingLocation } from './EventData.ts';
import {
  createEventSocialCardSpec,
  createLeaveNoTraceSocialCardSpec,
  createNewsSocialCardSpec,
  createTrailheadSocialCardSpec,
  createVolunteerSpotlightSocialCardSpec,
  STATIC_SOCIAL_CARDS,
  type SocialCardSpec,
} from './socialCardSpec.ts';

function extractFrontmatter(markdown: string): string {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return match?.[1] ?? '';
}

function resolveRawImagePath(rawPath: string, entryFilePath: string): string {
  const cleaned = rawPath.trim().replace(/^['"]|['"]$/g, '');
  if (cleaned.startsWith('/src/')) {
    return path.relative(process.cwd(), path.resolve(process.cwd(), cleaned.slice(1)));
  }

  if (path.isAbsolute(cleaned)) {
    return path.relative(process.cwd(), cleaned);
  }

  const entryDir = path.dirname(path.resolve(process.cwd(), entryFilePath));
  return path.relative(process.cwd(), path.resolve(entryDir, cleaned));
}

async function readFrontmatterImagePath(entryFilePath: string | undefined, pattern: RegExp, fallbackPath: string): Promise<string> {
  if (!entryFilePath) {
    return fallbackPath;
  }

  const absoluteEntryPath = path.resolve(process.cwd(), entryFilePath);
  const contents = await readFile(absoluteEntryPath, 'utf8');
  const frontmatter = extractFrontmatter(contents);
  const match = frontmatter.match(pattern);
  if (!match?.[1]) {
    return fallbackPath;
  }

  return resolveRawImagePath(match[1], entryFilePath);
}

const DEFAULT_PARK_PHOTO = 'src/assets/images/ute-valley-park-hero.jpg';

export async function buildNewsCardSpec(entry: CollectionEntry<'news'>): Promise<SocialCardSpec> {
  const imagePath = await readFrontmatterImagePath(entry.filePath, /^coverImage:\s*(.+)$/m, DEFAULT_PARK_PHOTO);

  return createNewsSocialCardSpec({
    slug: entry.id,
    title: entry.data.title,
    previewText: entry.data.previewText,
    publishedOn: entry.data.publishedOn,
    imagePath,
  });
}

export function buildEventCardSpec(entry: CollectionEntry<'events'>, trailheads: CollectionEntry<'trailheads'>[]): SocialCardSpec {
  const location = resolveMeetingLocation(entry.data, trailheads);

  return createEventSocialCardSpec({
    slug: entry.id,
    title: entry.data.title,
    description: entry.data.description,
    date: entry.data.date,
    time: entry.data.time,
    locationName: location.name,
  });
}

export async function buildTrailheadCardSpec(entry: CollectionEntry<'trailheads'>): Promise<SocialCardSpec> {
  const imagePath = await readFrontmatterImagePath(entry.filePath, /photo:\s*['"]?([^'",}\r\n]+)['"]?/, DEFAULT_PARK_PHOTO);

  return createTrailheadSocialCardSpec({
    slug: entry.id,
    name: entry.data.name,
    description: entry.data.description,
    latitude: entry.data.latitude,
    longitude: entry.data.longitude,
    imagePath,
  });
}

export async function buildLeaveNoTraceCardSpec(entry: CollectionEntry<'leavenotrace'>): Promise<SocialCardSpec> {
  const imagePath = await readFrontmatterImagePath(entry.filePath, /^image:\s*(.+)$/m, DEFAULT_PARK_PHOTO);

  return createLeaveNoTraceSocialCardSpec({
    slug: entry.id,
    title: entry.data.title,
    topText: entry.data.topText,
    imagePath,
    imageAlt: entry.data.imageAlt,
  });
}

export async function buildVolunteerSpotlightCardSpec(entry: CollectionEntry<'volunteer-spotlight'>): Promise<SocialCardSpec> {
  const imagePath = await readFrontmatterImagePath(entry.filePath, /image:\s*['"]?([^'",}\r\n]+)['"]?/, DEFAULT_PARK_PHOTO);

  return createVolunteerSpotlightSocialCardSpec({
    slug: entry.id,
    name: entry.data.name,
    intro: entry.data.intro,
    imagePath,
  });
}

export async function getAllSocialCardSpecs(): Promise<SocialCardSpec[]> {
  const [newsEntries, eventEntries, trailheadEntries, leaveNoTraceEntries, spotlightEntries] = await Promise.all([
    getCollection('news'),
    getCollection('events'),
    getCollection('trailheads'),
    getCollection('leavenotrace'),
    getCollection('volunteer-spotlight'),
  ]);

  const [newsSpecs, trailheadSpecs, lntSpecs, spotlightSpecs] = await Promise.all([
    Promise.all(newsEntries.map((entry) => buildNewsCardSpec(entry))),
    Promise.all(trailheadEntries.map((entry) => buildTrailheadCardSpec(entry))),
    Promise.all(leaveNoTraceEntries.map((entry) => buildLeaveNoTraceCardSpec(entry))),
    Promise.all(spotlightEntries.map((entry) => buildVolunteerSpotlightCardSpec(entry))),
  ]);

  const eventSpecs = eventEntries.map((entry) => buildEventCardSpec(entry, trailheadEntries));

  return [...STATIC_SOCIAL_CARDS, ...newsSpecs, ...eventSpecs, ...trailheadSpecs, ...lntSpecs, ...spotlightSpecs];
}
