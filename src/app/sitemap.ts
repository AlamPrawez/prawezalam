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
      routes = [...routes, ...getClientRoutes(path.join(dir, file), baseRoute)];
      return;
    }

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

/** Accepts arrays, { data }, { items }, { results }, { rows }, { blogs }, { services }, { products }. */
function toArray(raw: any): any[] {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  if (raw.error) throw new Error(String(raw.error.message ?? raw.error));
  for (const key of ['data', 'items', 'results', 'rows', 'blogs', 'services', 'my-products']) {
    if (Array.isArray(raw[key])) return raw[key];
  }
  return [];
}

const RESOURCES = {
  services: {
    urlPrefix: 'services',
    fetch: () => cmsService.servicesSitemapGenerator(),
    map: (item) => ({ slug: item.slug, updatedAt: item.updated_at ?? item.created_at }),
    changeFrequency: 'weekly' as const,
    priority: 0.95,
  },
  'my-products': {
    urlPrefix: 'my-products',
    fetch: () =>
      (cmsProduct as unknown as {
        productsSitemapGenerator?: () => Promise<unknown>;
        getAll?: () => Promise<unknown>;
        list?: () => Promise<unknown>;
      }).productsSitemapGenerator?.() ??
      (cmsProduct as unknown as { getAll?: () => Promise<unknown>; list?: () => Promise<unknown> }).getAll?.() ??
      (cmsProduct as unknown as { list: () => Promise<unknown> }).list(),
    map: (item) => ({ slug: item.slug, updatedAt: item.updated_at ?? item.created_at }),
    changeFrequency: 'weekly' as const,
    priority: 0.9,
  },
  blogs: {
    urlPrefix: 'blogs',
    fetch: () => cmsBlog.blogsSitemapGenerator(),
    map: (item) => ({ slug: item.slug, updatedAt: item.updated_at ?? item.created_at }),
    changeFrequency: 'weekly' as const,
    priority: 0.85,
  },
} satisfies Record<string, ResourceConfig>;

const ACTIVE_RESOURCES: (keyof typeof RESOURCES)[] = ['services', 'my-products', 'blogs'];

async function loadResource(key: keyof typeof RESOURCES): Promise<MetadataRoute.Sitemap> {
  const config = RESOURCES[key];
  if (!config) return [];

  try {
    const raw = await config.fetch();
    const rows = toArray(raw);

    if (rows.length === 0) {
      console.warn(
        `[sitemap] ${key}: query returned 0 rows. Raw shape:`,
        typeof raw,
        raw && Object.keys(raw as object)
      );
      return [];
    }

    const prefix = config.urlPrefix ?? key;
    const entries = rows
      .map(config.map)
      .filter((item) => typeof item.slug === 'string' && item.slug.trim().length > 0)
      .map((item) => {
        const cleanSlug = item.slug.replace(/^\/+|\/+$/g, '');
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
  const clientPaths = getClientRoutes('src/app/(client)');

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

// import type { MetadataRoute } from 'next';
// import { cmsService, cmsBlog, cmsProduct } from '@/services/api/endpoints';

// export const dynamic = 'force-dynamic';

// const BLACKLIST = [
//   '/success',
//   '/thank-you',
//   '/404',
//   '/error',
//   '/(admin)/dashboard',
//   '/(auth)/*',
//   '/api',
//   '/private',
// ];

// const RAW_BASE_URL = process.env.NEXT_PUBLIC_BASE_URL
//   ? process.env.NEXT_PUBLIC_BASE_URL
//   : process.env.VERCEL_URL
//     ? `https://${process.env.VERCEL_URL}`
//     : 'http://localhost:3000';

// const BASE_URL = RAW_BASE_URL.replace(/\/+$/, '');

// interface CmsItem {
//   slug?: string | null;
//   updated_at?: string | Date | null;
//   created_at?: string | Date | null;
//   published?: boolean | null;
// }

// function isBlacklisted(pathname: string): boolean {
//   const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`;

//   return BLACKLIST.some((pattern) => {
//     if (pattern.endsWith('/*')) {
//       const prefix = pattern.slice(0, -2);
//       return normalized === prefix || normalized.startsWith(`${prefix}/`);
//     }
//     return normalized === pattern || normalized.startsWith(`${pattern}/`);
//   });
// }

// function toIsoDate(value?: string | Date | null, fallback = '2026-11-25T13:31:30.354Z'): string {
//   if (!value) return fallback;
//   const parsed = new Date(value);
//   return Number.isNaN(parsed.getTime()) ? fallback : parsed.toISOString();
// }

// async function safeFetchList(fetcher: () => Promise<unknown>): Promise<CmsItem[]> {
//   try {
//     const res = await fetcher();
//     if (Array.isArray(res)) return res as CmsItem[];
//     if (res && typeof res === 'object' && 'data' in res && Array.isArray((res as { data: unknown }).data)) {
//       return (res as { data: CmsItem[] }).data;
//     }
//     return [];
//   } catch {
//     return [];
//   }
// }

// export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
//   const [servicesRaw, blogsRaw, productsRaw] = await Promise.all([
//     safeFetchList(() => (cmsService as unknown as { getAll?: () => Promise<unknown>; list?: () => Promise<unknown> }).getAll?.() ?? (cmsService as unknown as { list: () => Promise<unknown> }).list()),
//     safeFetchList(() => (cmsBlog as unknown as { getAll?: () => Promise<unknown>; list?: () => Promise<unknown> }).getAll?.() ?? (cmsBlog as unknown as { list: () => Promise<unknown> }).list()),
//     safeFetchList(() => (cmsProduct as unknown as { getAll?: () => Promise<unknown>; list?: () => Promise<unknown> }).getAll?.() ?? (cmsProduct as unknown as { list: () => Promise<unknown> }).list()),
//   ]);

//   const services = servicesRaw.filter((item) => Boolean(item.slug) && item.published !== false);
//   const blogs = blogsRaw.filter((item) => Boolean(item.slug) && item.published !== false);
//   const products = productsRaw.filter((item) => Boolean(item.slug) && item.published !== false);

//   const latestServiceDate = toIsoDate(
//     services[0]?.updated_at ?? services[0]?.created_at,
//     '2026-10-11T06:28:54.708Z'
//   );
//   const latestBlogDate = toIsoDate(
//     blogs[0]?.updated_at ?? blogs[0]?.created_at,
//     '2026-11-25T13:26:37.315Z'
//   );
//   const latestProductDate = toIsoDate(
//     products[0]?.updated_at ?? products[0]?.created_at,
//     '2026-11-25T13:31:30.354Z'
//   );

//   const staticEntries: Array<{
//     path: string;
//     lastModified: string;
//     changeFrequency: MetadataRoute.Sitemap[number]['changeFrequency'];
//     priority: number;
//   }> = [
//     { path: '/', lastModified: '2026-11-25T13:31:30.354Z', changeFrequency: 'weekly', priority: 1.0 },
//     { path: '/hire-for-tasks', lastModified: '2026-11-25T13:31:30.354Z', changeFrequency: 'monthly', priority: 0.9 },
//     { path: '/services', lastModified: latestServiceDate, changeFrequency: 'weekly', priority: 0.8 },
//     { path: '/my-products', lastModified: latestProductDate, changeFrequency: 'weekly', priority: 0.8 },
//     { path: '/blogs', lastModified: latestBlogDate, changeFrequency: 'weekly', priority: 0.8 },
//     { path: '/experience', lastModified: '2026-11-25T13:31:30.354Z', changeFrequency: 'monthly', priority: 0.7 },
//     { path: '/skills', lastModified: '2026-11-25T13:31:30.354Z', changeFrequency: 'monthly', priority: 0.7 },
//     { path: '/about', lastModified: '2026-11-25T13:31:30.353Z', changeFrequency: 'monthly', priority: 0.7 },
//     { path: '/contact', lastModified: '2026-11-25T13:31:30.353Z', changeFrequency: 'yearly', priority: 0.6 },
//   ];

//   const staticRoutes: MetadataRoute.Sitemap = staticEntries
//     .filter((entry) => !isBlacklisted(entry.path))
//     .map((entry) => ({
//       url: entry.path === '/' ? `${BASE_URL}/` : `${BASE_URL}${entry.path}`,
//       lastModified: entry.lastModified,
//       changeFrequency: entry.changeFrequency,
//       priority: entry.priority,
//     }));

//   const serviceRoutes: MetadataRoute.Sitemap = services
//     .map((service) => ({
//       path: `/services/${service.slug}`,
//       lastModified: toIsoDate(service.updated_at ?? service.created_at, latestServiceDate),
//       changeFrequency: 'monthly' as const,
//       priority: 0.9,
//     }))
//     .filter((route) => !isBlacklisted(route.path))
//     .map(({ path, ...rest }) => ({
//       url: `${BASE_URL}${path}`,
//       ...rest,
//     }));

//   const productRoutes: MetadataRoute.Sitemap = products
//     .map((product) => ({
//       path: `/my-products/${product.slug}`,
//       lastModified: toIsoDate(product.updated_at ?? product.created_at, latestProductDate),
//       changeFrequency: 'monthly' as const,
//       priority: 0.85,
//     }))
//     .filter((route) => !isBlacklisted(route.path))
//     .map(({ path, ...rest }) => ({
//       url: `${BASE_URL}${path}`,
//       ...rest,
//     }));

//   const blogRoutes: MetadataRoute.Sitemap = blogs
//     .map((blog) => ({
//       path: `/blogs/${blog.slug}`,
//       lastModified: toIsoDate(blog.updated_at ?? blog.created_at, latestBlogDate),
//       changeFrequency: 'monthly' as const,
//       priority: 0.7,
//     }))
//     .filter((route) => !isBlacklisted(route.path))
//     .map(({ path, ...rest }) => ({
//       url: `${BASE_URL}${path}`,
//       ...rest,
//     }));

//   return [...staticRoutes, ...serviceRoutes, ...productRoutes, ...blogRoutes];
// }

// import { MetadataRoute } from 'next'
// import fs from 'fs'
// import path from 'path'
// import { cmsService, cmsBlog } from '@/services/api/endpoints';

// const BLACKLIST = ['/success', '/thank-you', '/404', '/error', '/(admin)/dashboard', '/(auth)/*', '/api', '/private'];
// const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL
//     ? process.env.NEXT_PUBLIC_BASE_URL
//     : process.env.VERCEL_URL
//         ? `https://${process.env.VERCEL_URL}`
//         : 'http://localhost:3000';

// export const dynamic = 'force-dynamic';

// interface ItemPayload {
//     slug: string;
//     updatedAt?: Date | string;
// }

// interface ResourceConfig {
//     /** URL segment, e.g. /blog/my-post — defaults to the key */
//     urlPrefix?: string;
//     fetch: () => Promise<unknown>;
//     map: (item: any) => ItemPayload;
// }

// function getClientRoutes(dir: string, baseRoute = ''): string[] {
//     const fullPath = path.join(process.cwd(), dir);
//     if (!fs.existsSync(fullPath)) return [];

//     const files = fs.readdirSync(fullPath);
//     let routes: string[] = [];

//     files.forEach((file) => {
//         const filePath = path.join(fullPath, file);
//         if (!fs.statSync(filePath).isDirectory()) return;

//         if (file.startsWith('(') && file.endsWith(')')) {
//             routes = [...routes, ...getClientRoutes(path.join(dir, file), baseRoute)];
//             return;
//         }

//         if (!file.startsWith('_') && !file.startsWith('[') && file !== 'api') {
//             const currentRoute = `${baseRoute}/${file}`;
//             const hasPage =
//                 fs.existsSync(path.join(filePath, 'page.tsx')) ||
//                 fs.existsSync(path.join(filePath, 'page.js'));

//             if (hasPage && !BLACKLIST.includes(currentRoute)) {
//                 routes.push(currentRoute);
//             }
//             routes = [...routes, ...getClientRoutes(path.join(dir, file), currentRoute)];
//         }
//     });

//     return routes;
// }

// /** Accepts arrays, { data }, { items }, { results } or a single object. */
// function toArray(raw: any): any[] {
//     if (Array.isArray(raw)) return raw;
//     if (!raw || typeof raw !== 'object') return [];
//     if (raw.error) throw new Error(String(raw.error.message ?? raw.error));
//     for (const key of ['data', 'items', 'results', 'rows', 'blogs', 'services']) {
//         if (Array.isArray(raw[key])) return raw[key];
//     }
//     return [];
// }

// const RESOURCES: Record<string, ResourceConfig> = {
//     services: {
//         fetch: () => cmsService.servicesSitemapGenerator(),
//         map: (item) => ({ slug: item.slug, updatedAt: item.updated_at }),
//     },
//     blogs: {
//         // change to 'blog' if your route is /blog/[slug]
//         urlPrefix: 'blogs',
//         fetch: () => cmsBlog.blogsSitemapGenerator(),
//         map: (item) => ({ slug: item.slug, updatedAt: item.updated_at || item.created_at }),
//     },
// };

// const ACTIVE_RESOURCES: (keyof typeof RESOURCES)[] = ['services', 'blogs' ,'my-products'];

// async function loadResource(key: string): Promise<MetadataRoute.Sitemap> {
//     const config = RESOURCES[key];
//     if (!config) return [];

//     try {
//         const raw = await config.fetch();
//         const rows = toArray(raw);

//         if (rows.length === 0) {
//             console.warn(`[sitemap] ${key}: query returned 0 rows. Raw shape:`, typeof raw, raw && Object.keys(raw as object));
//             return [];
//         }

//         const prefix = config.urlPrefix ?? key;
//         const entries = rows
//             .map(config.map)
//             .filter((item) => typeof item.slug === 'string' && item.slug.length > 0)
//             .map((item) => ({
//                 url: `${BASE_URL}/${prefix}/${item.slug}`,
//                 lastModified: new Date(item.updatedAt || Date.now()),
//                 changeFrequency: 'daily' as const,
//                 priority: 0.8,
//             }));

//         console.log(`[sitemap] ${key}: ${entries.length} of ${rows.length} rows usable`);
//         return entries;
//     } catch (error) {
//         console.error(`[sitemap] ${key} FAILED:`, error);
//         return [];
//     }
// }

// export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
//     const clientPaths = getClientRoutes('src/app/(client)');

//     const staticEntries: MetadataRoute.Sitemap = clientPaths.map((route) => ({
//         url: `${BASE_URL}${route}`,
//         lastModified: new Date(),
//         changeFrequency: 'monthly',
//         priority: 0.7,
//     }));

//     staticEntries.push({
//         url: BASE_URL,
//         lastModified: new Date(),
//         changeFrequency: 'weekly',
//         priority: 1.0,
//     });

//     const dynamicResults = await Promise.all(ACTIVE_RESOURCES.map(loadResource));

//     return [...staticEntries, ...dynamicResults.flat()];
// }







// import { MetadataRoute } from 'next'
// import fs from 'fs'
// import path from 'path'
// import { cmsService , cmsBlog } from '@/services/api/endpoints';

// // --- CONFIGURATION ---
// const BLACKLIST = ['/success', '/thank-you', '/404', '/error', '/(admin)/dashboard', '/(auth)/*', '/api', '/private'];
// const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL
//     ? process.env.NEXT_PUBLIC_BASE_URL
//     : process.env.VERCEL_URL
//         ? `https://${process.env.VERCEL_URL}`
//         : 'http://localhost:3000';



// // 1. Force Next.js to run this dynamically on first request after app restart
// export const dynamic = 'force-dynamic';

// // 2. Set 24-hour cache revalidation (86,400 seconds)
// export const revalidate = 86400;

// // Define the interface for items returned from your database
// interface ItemPayload {
//     slug: string;
//     updatedAt?: Date | string;
// }
// /**
//  * Automatically crawls the (client) directory to find all static pages.
//  */
// function getClientRoutes(dir: string, baseRoute = ''): string[] {
//     const fullPath = path.join(process.cwd(), dir);
//     if (!fs.existsSync(fullPath)) return [];

//     const files = fs.readdirSync(fullPath);
//     let routes: string[] = [];

//     files.forEach((file) => {
//         const filePath = path.join(fullPath, file);
//         const isDirectory = fs.statSync(filePath).isDirectory();

//         if (isDirectory) {
//             // 1. Handle Route Groups (skip the name in the URL)
//             if (file.startsWith('(') && file.endsWith(')')) {
//                 routes = [...routes, ...getClientRoutes(path.join(dir, file), baseRoute)];
//             }
//             // 2. Handle standard folders
//             else if (!file.startsWith('_') && !file.startsWith('[') && file !== 'api') {
//                 const currentRoute = `${baseRoute}/${file}`;

//                 // Only add if the folder contains a page.tsx/js
//                 if (fs.existsSync(path.join(filePath, 'page.tsx')) || fs.existsSync(path.join(filePath, 'page.js'))) {
//                     if (!BLACKLIST.includes(currentRoute)) {
//                         routes.push(currentRoute);
//                     }
//                 }
//                 // Recurse into subdirectories
//                 routes = [...routes, ...getClientRoutes(path.join(dir, file), currentRoute)];
//             }
//         }
//     });

//     return routes;
// }



// // Map each entity type to its direct database query function
// const resourceDataFetchers: Record<string, () => Promise<ItemPayload[]>> = {

//     services: async () => {
//         try {
//             // Fetch published services directly from Supabase via cmsService
//             const data = await cmsService.servicesSitemapGenerator();

//             if (!data || data.length === 0) return [];

//             // Map Supabase rows to sitemap payload format
//             return data.map((item: any) => ({
//                 slug: item.slug,
//                 updatedAt: item.updated_at,
//             }));
//         } catch (error) {
//             console.error('Sitemap fetch error (services):', error);
//             return [];
//         }
//     },

//     blogs: async () => {
//         try {
//             // Fetch published blogs dynamically via cmsBlog endpoint/repository
//             const data = await cmsBlog.blogsSitemapGenerator();

//             if (!data || data.length === 0) return [];

//             return data.map((item: any) => ({
//                 slug: item.slug,
//                 updatedAt: item.updated_at || item.created_at,
//             }));
//         } catch (error) {
//             console.error('Sitemap fetch error (blogs):', error);
//             return [];
//         }
//     },

// };

// // Control active dynamic entities here
// const ACTIVE_RESOURCES: (keyof typeof resourceDataFetchers)[] = [
//     'services',
//     'blogs',
// ];

// /**
//  * Main Sitemap Function
//  */
// export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
//     // --- 1. GET STATIC PAGES ---
//     // We point it specifically at the (client) group
//     const clientPaths = getClientRoutes('src/app/(client)');

//     const staticEntries: MetadataRoute.Sitemap = clientPaths.map((route) => ({
//         url: `${BASE_URL}${route}`,
//         lastModified: new Date(),
//         changeFrequency: 'monthly',
//         priority: 0.7,
//     }));

//     // Add the root homepage
//     staticEntries.push({
//         url: BASE_URL,
//         lastModified: new Date(),
//         changeFrequency: 'weekly',
//         priority: 1.0,
//     });



//     // --- 2. GET DYNAMIC ENTRIES FROM CMS SERVICES ---
//     const dynamicResults = await Promise.allSettled(
//         ACTIVE_RESOURCES.map(async (resourceKey) => {
//             const fetcher = resourceDataFetchers[resourceKey];
//             if (!fetcher) return [];

//             const items = await fetcher();

//             return items.map((item) => ({
//                 url: `${BASE_URL}/${resourceKey}/${item.slug}`,
//                 lastModified: new Date(item.updatedAt || new Date()),
//                 changeFrequency: 'daily' as const, // 24-hour cycle standard
//                 priority: 0.8,
//             }));
//         })
//     );

//     const dynamicEntries: MetadataRoute.Sitemap = dynamicResults.flatMap((result) =>
//         result.status === 'fulfilled' ? result.value : []
//     );

//     return [...staticEntries, ...dynamicEntries];
// }