import type { APIRoute, GetStaticPaths } from 'astro';
import { getAllSocialCardSpecs } from '@/utils/socialCardCatalog';
import { renderSocialCardJpeg } from '@/utils/socialCardRenderer';
import type { SocialCardSpec } from '@/utils/socialCardSpec';

export const prerender = true;

interface RouteProps {
  spec: SocialCardSpec;
}

export const getStaticPaths: GetStaticPaths = async () => {
  const specs = await getAllSocialCardSpecs();

  return specs.map((spec) => ({
    params: { slug: spec.slug },
    props: { spec },
  }));
};

export const GET: APIRoute<RouteProps> = async ({ props }) => {
  const { spec } = props;
  const jpegBuffer = await renderSocialCardJpeg(spec);

  return new Response(new Uint8Array(jpegBuffer), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
};
