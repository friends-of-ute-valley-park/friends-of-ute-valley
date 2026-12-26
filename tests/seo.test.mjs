import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {
  buildBreadcrumbJsonLd,
  buildCanonicalUrl,
  buildEventJsonLd,
  buildFaqJsonLd,
  buildHomeJsonLd,
  buildNewsArticleJsonLd,
  buildTrailheadJsonLd,
  formatDocumentTitle,
  normalizeCanonicalPath,
  normalizeSeoText,
  resolveSocialCardSlug,
  serializeJsonLd,
  stripHtmlTags,
  truncateText,
} from '../src/utils/seo.ts';
import {
  buildSocialCardImageUrl,
  computeSocialCardVersion,
  createEventSocialCardSpec,
  createNewsSocialCardSpec,
  createTrailheadSocialCardSpec,
  getStaticSocialCardSpec,
  STATIC_SOCIAL_CARDS,
} from '../src/utils/socialCardSpec.ts';
import { buildSocialCardSvg } from '../src/utils/socialCardArtwork.ts';
import { renderSocialCardJpeg } from '../src/utils/socialCardRenderer.ts';

void test('normalizeCanonicalPath and buildCanonicalUrl enforce trailing slashes for page routes', () => {
  assert.equal(normalizeCanonicalPath('/'), '/');
  assert.equal(normalizeCanonicalPath('/visit'), '/visit/');
  assert.equal(normalizeCanonicalPath('/visit/'), '/visit/');
  assert.equal(normalizeCanonicalPath('/news/update?ref=1#top'), '/news/update/');
  assert.equal(normalizeCanonicalPath('/sitemap-index.xml'), '/sitemap-index.xml');
  assert.equal(buildCanonicalUrl('/3d-tour'), 'https://fuvp.org/3d-tour/');
});

void test('resolveSocialCardSlug maps routes cleanly to card slugs', () => {
  assert.equal(resolveSocialCardSlug('/'), 'home');
  assert.equal(resolveSocialCardSlug('/visit/'), 'visit');
  assert.equal(resolveSocialCardSlug('/about/official-organization-domain/'), 'about/official-organization-domain');
  assert.equal(resolveSocialCardSlug('/leavenotrace/dogs/'), 'leavenotrace/dogs');
});

void test('formatDocumentTitle handles home and subpages without duplicate brand suffix', () => {
  assert.equal(formatDocumentTitle('Home', true), 'Friends of Ute Valley Park — Colorado Springs Open Space Stewardship');
  assert.equal(formatDocumentTitle('Visit'), 'Visit - Friends of Ute Valley Park');
  assert.equal(formatDocumentTitle('Friends of Ute Valley Park Rules'), 'Friends of Ute Valley Park Rules');
});

void test('stripHtmlTags, normalizeSeoText, and truncateText clean copy cleanly', () => {
  assert.equal(stripHtmlTags('  See <a href="/visit/">trail map</a>.  '), 'See trail map.');
  assert.equal(normalizeSeoText('  Under < 2 miles  '), 'Under < 2 miles');
  const truncated = truncateText('Volunteer trail maintenance and invasive species removal across Ute Valley Park in Colorado Springs.', 60);
  assert.ok(truncated.length <= 60);
  assert.ok(truncated.endsWith('…'));
});

void test('JSON-LD builders produce valid structured data and escape script-breaking characters', () => {
  const homeNodes = buildHomeJsonLd();
  assert.equal(homeNodes.length, 2);
  assert.equal(homeNodes[0]['@type'], 'NGO');
  assert.equal(homeNodes[1]['@type'], 'WebSite');

  const faq = buildFaqJsonLd([{ question: 'Where to park?', answer: 'Check <a href="/visit/">Visit</a>.' }]);
  assert.equal(faq.mainEntity[0].acceptedAnswer.text, 'Check Visit.');

  const article = buildNewsArticleJsonLd({
    headline: 'Trail <Update>',
    description: 'Summary',
    path: '/news/test',
    publishedOn: new Date('2026-07-08T12:00:00.000Z'),
    imageUrl: 'https://fuvp.org/images/social/news/test.jpg?v=1234567890ab',
  });
  const serialized = serializeJsonLd([article, buildBreadcrumbJsonLd([{ name: 'Home', path: '/' }])]);
  assert.ok(!serialized.includes('<'));
  const parsed = JSON.parse(serialized);
  assert.equal(Array.isArray(parsed), true);

  const event = buildEventJsonLd({
    name: 'Trail Workday',
    description: 'Help out',
    path: '/events/workday',
    startDate: new Date('2026-10-31T08:30:00.000Z'),
    imageUrl: 'https://fuvp.org/images/social/events/workday.jpg?v=1234567890ab',
    locationName: 'Vindicator Trailhead',
    latitude: 38.9254,
    longitude: -104.857,
  });
  assert.equal(event.location.geo?.latitude, 38.9254);

  const trailhead = buildTrailheadJsonLd({
    name: 'Vindicator Trailhead',
    description: 'Parking lot',
    path: '/trailheads/vindicator-trailhead',
    imageUrl: 'https://fuvp.org/images/social/trailheads/vindicator-trailhead.jpg?v=1234567890ab',
    directionsLink: 'https://goo.gl/maps/example',
    location: 'Vindicator Drive',
    latitude: 38.9254,
    longitude: -104.857,
  });
  assert.equal(trailhead.containedInPlace.name, 'Ute Valley Park');
});

void test('all static social cards have unique slugs and deterministic version hashes', () => {
  const slugs = new Set(STATIC_SOCIAL_CARDS.map((card) => card.slug));
  assert.equal(slugs.size, STATIC_SOCIAL_CARDS.length);
  assert.equal(STATIC_SOCIAL_CARDS.length, 16);

  const homeCard = getStaticSocialCardSpec('home');
  const v1 = computeSocialCardVersion(homeCard);
  const v2 = computeSocialCardVersion(homeCard);
  assert.match(v1, /^[a-f0-9]{12}$/);
  assert.equal(v1, v2);
  assert.equal(buildSocialCardImageUrl(homeCard), `https://fuvp.org/images/social/home.jpg?v=${v1}`);
});

void test('social card SVG builder escapes XML and renderer produces 1200x630 light-mode JPEGs', async () => {
  const newsSpec = createNewsSocialCardSpec({
    slug: 'sample',
    title: 'Rock & Pine <Test> "Quotes"',
    previewText: 'Testing XML escaping & layout.',
    publishedOn: new Date('2026-07-08T12:00:00.000Z'),
    imagePath: 'src/data/news/rattlesnake-ridge-corridor-clearing-july-2026.jpg',
  });
  const svg = buildSocialCardSvg(newsSpec);
  assert.ok(svg.includes('&amp;'));
  assert.ok(svg.includes('&lt;Test&gt;'));

  const [homeBuf, trailheadBuf, eventBuf] = await Promise.all([
    renderSocialCardJpeg(getStaticSocialCardSpec('home')),
    renderSocialCardJpeg(
      createTrailheadSocialCardSpec({
        slug: 'vindicator-trailhead',
        name: 'Vindicator Trailhead',
        description: 'Convenient trailhead access.',
        latitude: 38.9254,
        longitude: -104.857,
        imagePath: 'src/data/trailheads/vindicator-trailhead-1.jpg',
      }),
    ),
    renderSocialCardJpeg(
      createEventSocialCardSpec({
        slug: 'workday',
        title: 'Trail Work Volunteer Day',
        description: 'Extend rock armoring on the Black and Blue Loop.',
        date: new Date('2026-10-31T08:30:00.000Z'),
        time: '8:30AM-12:30PM',
        locationName: 'South Rockrimmon Trailhead',
      }),
    ),
  ]);

  for (const buf of [homeBuf, trailheadBuf, eventBuf]) {
    const meta = await sharp(buf).metadata();
    assert.equal(meta.width, 1200);
    assert.equal(meta.height, 630);
    assert.equal(meta.format, 'jpeg');
  }
});

void test('renderSocialCardJpeg reuses disk cache entries and invalidates when spec changes', async () => {
  const cacheDir = await mkdtemp(path.join(tmpdir(), 'fuvp-social-cache-'));
  try {
    const spec = getStaticSocialCardSpec('home');
    const first = await renderSocialCardJpeg(spec, { cacheDir });
    const firstMeta = await sharp(first).metadata();
    assert.equal(firstMeta.width, 1200);
    assert.equal(firstMeta.height, 630);
    assert.equal(firstMeta.format, 'jpeg');

    const filesAfterFirst = await readdir(cacheDir);
    assert.equal(filesAfterFirst.length, 1);
    assert.ok(filesAfterFirst[0].endsWith('.jpg'));

    const second = await renderSocialCardJpeg(spec, { cacheDir });
    assert.equal(Buffer.compare(first, second), 0);
    const filesAfterSecond = await readdir(cacheDir);
    assert.equal(filesAfterSecond.length, 1);

    const modifiedSpec = { ...spec, headline: `${spec.headline} Updated` };
    const third = await renderSocialCardJpeg(modifiedSpec, { cacheDir });
    assert.notEqual(Buffer.compare(first, third), 0);
    const filesAfterThird = await readdir(cacheDir);
    assert.equal(filesAfterThird.length, 2);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});
