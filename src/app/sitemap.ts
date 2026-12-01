import { MetadataRoute } from 'next';
import fs from 'fs';
import path from 'path';
import { cmsService, cmsBlog, cmsProduct } from '@/services/api/endpoints';

export const dynamic = 'force-dynamic';

const BLACKLIST = [
  '/success',
  '/thank-you',
  '/404',
  '/error',
  '/(admin)/dashboard',
  '/(auth)/*',
  '/api',
  '/private',
];

const RAW_BASE_URL = process.env.NEXT_PUBLIC_BASE_URL
  ? process.env.NEXT_PUBLIC_BASE_URL
  : process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : 'http://localhost:3000';

const BASE_URL = RAW_BASE_URL.replace(/\/+$/, '');

interface ItemPayload {
  slug: string;
  updatedAt?: Date | string;
}

interface ResourceConfig {
  /** URL segment, e.g. /blogs/my-post — defaults to the key */
  urlPrefix?: string;
  fetch: () => Promise<unknown>;
  map: (item: any) => ItemPayload;
  priority?: number;
  changeFrequency?: MetadataRoute.Sitemap[number]['changeFrequency'];
}

function isBlacklisted(pathname: string): boolean {
  const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`;

  return BLACKLIST.some((pattern) => {
    if (pattern.endsWith('/*')) {
      const prefix = pattern.slice(0, -2);
      return normalized === prefix || normalized.startsWith(`${prefix}/`);
    }
    return normalized === pattern || normalized.startsWith(`${pattern}/`);
  });
}

function getClientRoutes(dir: string, baseRoute = ''): string[] {
  const fullPath = path.join(process.cwd(), dir);
  if (!fs.existsSync(fullPath)) return [];

  const files = fs.readdirSync(fullPath);
  let routes: string[] = [];

  files.forEach((file) => {
    const filePath = path.join(fullPath, file);
    if (!fs.statSync(filePath).isDirectory()) return;

    if (file.startsWith('(') && file.endsWith(')')) {
      // e.g. my-products/(site)/page.tsx serves /my-products,
      // so the group folder itself can hold the page for baseRoute.
      const groupHasPage =
        fs.existsSync(path.join(filePath, 'page.tsx')) ||
        fs.existsSync(path.join(filePath, 'page.js'));

      if (groupHasPage && baseRoute && !isBlacklisted(baseRoute)) {
        routes.push(baseRoute);
      }
      routes = [...routes, ...getClientRoutes(path.join(dir, file), baseRoute)];
      return;
    }

    // Dynamic folders like [slug] are skipped on purpose:
    // their URLs are generated from the CMS below.
    if (!file.startsWith('_') && !file.startsWith('[') && file !== 'api') {
      const currentRoute = `${baseRoute}/${file}`;
      const hasPage =
        fs.existsSync(path.join(filePath, 'page.tsx')) ||
        fs.existsSync(path.join(filePath, 'page.js'));

      if (hasPage && !isBlacklisted(currentRoute)) {
        routes.push(currentRoute);
      }
      routes = [...routes, ...getClientRoutes(path.join(dir, file), currentRoute)];
    }
  });

  return routes;
}

const ARRAY_KEYS = [
  'data',
  'items',
  'results',
  'result',
  'rows',
  'docs',
  'list',
  'blogs',
  'services',
  'products',
  'my-products',
  'myProducts',
];

/**
 * Finds the array of records in whatever shape the API returns:
 * [..], { data: [..] }, { data: { items: [..] } }, axios { data: { data: [..] } }, etc.
 */
function toArray(raw: any, depth = 0): any[] {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object' || depth > 4) return [];
  if (raw.error) throw new Error(String(raw.error.message ?? raw.error));

  for (const key of ARRAY_KEYS) {
    if (key in raw) {
      const found = toArray(raw[key], depth + 1);
      if (found.length > 0) return found;
    }
  }

  // Last resort: first property that is an array
  for (const value of Object.values(raw)) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function pickSlug(item: any): string {
  const slug = item?.slug ?? item?.url_slug ?? item?.urlSlug ?? item?.seo?.slug ?? '';
  return typeof slug === 'string' ? slug : '';
}

function pickDate(item: any): Date | string | undefined {
  return item?.updated_at ?? item?.updatedAt ?? item?.created_at ?? item?.createdAt;
}

/** Calls the first list/sitemap method that actually exists on cmsProduct. */
function fetchProducts(): Promise<unknown> {
  const api = cmsProduct as unknown as Record<string, unknown>;
  const candidates = [
    'productsSitemapGenerator',
    'getAll',
    'list',
    'getProducts',
    'getAllProducts',
  ];

  for (const name of candidates) {
    const fn = api[name];
    if (typeof fn === 'function') {
      return (fn as () => Promise<unknown>).call(cmsProduct);
    }
  }
  return Promise.reject(
    new Error(`cmsProduct has none of: ${candidates.join(', ')}`)
  );
}

const RESOURCES = {
  services: {
    urlPrefix: 'services',
    fetch: () => cmsService.servicesSitemapGenerator(),
    map: (item) => ({ slug: pickSlug(item), updatedAt: pickDate(item) }),
    changeFrequency: 'weekly' as const,
    priority: 0.95,
  },
  'my-products': {
    urlPrefix: 'my-products',
    fetch: fetchProducts,
    map: (item) => ({ slug: pickSlug(item), updatedAt: pickDate(item) }),
    changeFrequency: 'weekly' as const,
    priority: 0.9,
  },
  blogs: {
    urlPrefix: 'blogs',
    fetch: () => cmsBlog.blogsSitemapGenerator(),
    map: (item) => ({ slug: pickSlug(item), updatedAt: pickDate(item) }),
    changeFrequency: 'weekly' as const,
    priority: 0.85,
  },
} satisfies Record<string, ResourceConfig>;

const ACTIVE_RESOURCES: (keyof typeof RESOURCES)[] = ['services', 'my-products', 'blogs'];

async function loadResource(key: keyof typeof RESOURCES): Promise<MetadataRoute.Sitemap> {
  const config: ResourceConfig = RESOURCES[key];
  if (!config) return [];

  try {
    const raw = await config.fetch();
    const rows = toArray(raw);

    if (rows.length === 0) {
      console.warn(
        `[sitemap] ${key}: 0 rows found. Raw response:`,
        JSON.stringify(raw)?.slice(0, 500)
      );
      return [];
    }

    const prefix = config.urlPrefix ?? key;
    const mapped = rows.map((row) => config.map(row));
    const withSlug = mapped.filter((item) => item.slug.trim().length > 0);

    if (withSlug.length === 0) {
      console.warn(
        `[sitemap] ${key}: ${rows.length} rows but none had a slug. First row:`,
        JSON.stringify(rows[0])?.slice(0, 500)
      );
      return [];
    }

    const entries = withSlug
      .map((item) => {
        const cleanSlug = item.slug.trim().replace(/^\/+|\/+$/g, '');
        const routePath = `/${prefix}/${cleanSlug}`;
        const parsedDate = item.updatedAt ? new Date(item.updatedAt) : new Date();
        const lastModified = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

        return {
          path: routePath,
          url: `${BASE_URL}${routePath}`,
          lastModified,
          changeFrequency: config.changeFrequency ?? ('weekly' as const),
          priority: config.priority ?? 0.9,
        };
      })
      .filter((entry) => !isBlacklisted(entry.path))
      .map(({ path: _path, ...rest }) => rest);

    console.log(`[sitemap] ${key}: ${entries.length} of ${rows.length} rows usable`);
    return entries;
  } catch (error) {
    console.error(`[sitemap] ${key} FAILED:`, error);
    return [];
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const clientPaths = Array.from(new Set(getClientRoutes('src/app/(client)')));

  const staticEntries: MetadataRoute.Sitemap = clientPaths.map((route) => ({
    url: `${BASE_URL}${route}`,
    lastModified: new Date('2026-11-25T13:31:30.354Z'),
    changeFrequency: 'weekly',
    priority: route === '/hire-for-tasks' ? 0.95 : 0.8,
  }));

  staticEntries.unshift({
    url: `${BASE_URL}/`,
    lastModified: new Date('2026-11-25T13:31:30.354Z'),
    changeFrequency: 'weekly',
    priority: 1.0,
  });

  const dynamicResults = await Promise.all(ACTIVE_RESOURCES.map(loadResource));

  return [...staticEntries, ...dynamicResults.flat()];
}