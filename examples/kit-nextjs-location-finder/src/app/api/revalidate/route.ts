import { revalidatePath } from 'next/cache';
import { NextRequest, NextResponse } from 'next/server';
import scConfig from 'sitecore.config';
import { routing } from 'src/i18n/routing';

export const dynamic = 'force-dynamic';

interface RevalidateRequestBody {
    site?: unknown;
    locale?: unknown;
    path?: unknown;
    paths?: unknown;
}

/**
 * On-demand ISR revalidation for cuttingEdge / custom webhooks.
 * Place on the destination site: app/api/revalidate/route.ts
 *
 * Supports:
 * - Query params: ?secret=...&path=/page&site=events&locale=en
 * - Headers: x-revalidate-secret or Authorization: Bearer <secret>
 * - Body: { "site": "events", "locale": "en", "paths": ["/page1"] }
 *
 * App Router pages are cached as /[site]/[locale]/[[...path]].
 * When site/locale are omitted, defaults from sitecore.config / routing are used.
 * Both original and lowercase path casings are purged (Vercel is case-sensitive).
 */
export async function POST(req: NextRequest) {
    const expectedSecret = process.env.REVALIDATE_SECRET;

    const querySecret = req.nextUrl.searchParams.get('secret');
    const headerSecret = req.headers.get('x-revalidate-secret');
    const authHeader = req.headers.get('authorization');
    const bearerSecret = authHeader?.startsWith('Bearer ')
        ? authHeader.substring(7).trim()
        : null;
    const providedSecret = querySecret || headerSecret || bearerSecret;

    if (!expectedSecret || providedSecret !== expectedSecret.trim()) {
        return NextResponse.json({ ok: false, error: 'Unauthorized.' }, { status: 401 });
    }

    let body: RevalidateRequestBody = {};
    try {
        body = (await req.json()) as RevalidateRequestBody;
    } catch {
        // Body is optional if params are provided in query string
    }

    const site =
        (typeof body.site === 'string' && body.site.trim()) ||
        req.nextUrl.searchParams.get('site')?.trim() ||
        scConfig.defaultSite ||
        '';

    const localeOverride =
        (typeof body.locale === 'string' && body.locale.trim()) ||
        req.nextUrl.searchParams.get('locale')?.trim() ||
        '';
    const locales = localeOverride ? [localeOverride] : routing.locales.slice();

    const paths: string[] = [];
    if (Array.isArray(body.paths)) {
        paths.push(...body.paths.map(String).map((p) => p.trim()).filter(Boolean));
    } else if (typeof body.path === 'string' && body.path.trim()) {
        paths.push(body.path.trim());
    }

    const queryPath = req.nextUrl.searchParams.get('path')?.trim();
    if (queryPath && !paths.includes(queryPath)) {
        paths.push(queryPath);
    }

    if (paths.length === 0) {
        return NextResponse.json({ ok: false, error: 'No path provided' }, { status: 400 });
    }

    if (!site || locales.length === 0) {
        return NextResponse.json(
            { ok: false, error: 'Site and locale are required (provide them or configure defaults).' },
            { status: 400 }
        );
    }

    const targetPaths = new Set<string>();
    for (const raw of paths) {
        const normalized = (raw.startsWith('/') ? raw : `/${raw}`).replace(/\/+$/, '') || '/';

        // Public URL variants
        targetPaths.add(normalized);
        targetPaths.add(normalized.toLowerCase());

        // App Router rewrite destinations: /[site]/[locale]/...
        for (const locale of locales) {
            const rewritten = `/${site}/${locale}${normalized === '/' ? '' : normalized}`;
            targetPaths.add(rewritten);
            targetPaths.add(rewritten.toLowerCase());
        }
    }

    const revalidatedPaths = [...targetPaths];
    for (const p of revalidatedPaths) {
        revalidatePath(p, 'page');
        revalidatePath(p);
    }

    return NextResponse.json({
        ok: true,
        revalidated: true,
        site,
        locales,
        paths: revalidatedPaths,
        now: Date.now(),
    });
}
