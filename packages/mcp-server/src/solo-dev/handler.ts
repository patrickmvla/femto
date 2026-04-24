import {
  listSessionSummaries,
  getCurrentSessionSummary,
  getSessionDetail,
  computeMasteryTrend,
  computeCostSummary,
  type MasteryTrend,
} from "./aggregations.js";
import { LruCache } from "./lru-cache.js";
import { loadPack, normalizePackRoots } from "../packs.js";

export const MASTERY_TREND_TTL_MS = 30_000;
export const MASTERY_TREND_CACHE_SIZE = 64;

export interface RouteContext {
  femto_root: string;
  pack_roots?: string[];
  /** @deprecated Legacy single-root field; normalized into pack_roots internally. */
  packs_root?: string;
  retention_days: number;
  now?: () => number;
}

interface ResolvedRouteContext {
  femto_root: string;
  pack_roots: string[];
  retention_days: number;
  thresholdLookup: (packId: string, packVersion: string) => number | undefined;
  requiredKcsLookup: (packId: string, packVersion: string) => string[] | undefined;
}

function resolveContext(ctx: RouteContext): ResolvedRouteContext {
  const packsRoots = normalizePackRoots(ctx);
  const cache = new Map<string, { threshold: number; required: string[] }>();
  const cacheLookup = (
    packId: string,
    packVersion: string,
  ): { threshold: number; required: string[] } | null => {
    const key = `${packId}@${packVersion}`;
    const hit = cache.get(key);
    if (hit) return hit;
    try {
      const pack = loadPack(packsRoots, packId).pack;
      const entry = {
        threshold: pack.threshold,
        required: pack.required_for_gating,
      };
      cache.set(key, entry);
      return entry;
    } catch {
      return null;
    }
  };
  return {
    femto_root: ctx.femto_root,
    pack_roots: packsRoots,
    retention_days: ctx.retention_days,
    thresholdLookup: (p, v) => cacheLookup(p, v)?.threshold,
    requiredKcsLookup: (p, v) => cacheLookup(p, v)?.required,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-cache" },
  });
}

export interface SoloDevRouteHandlers {
  apiSessionCurrent: (req: Request) => Response;
  apiSessions: (req: Request) => Response;
  apiSessionDetail: (req: Request & { params: { session_id: string } }) => Response;
  apiMasteryTrend: (
    req: Request & { params: { pack_id: string; kc_id: string } },
  ) => Response;
  apiCostSummary: (req: Request) => Response;
  fallback: (req: Request) => Response;
}

export function createRouteHandlers(rawCtx: RouteContext): SoloDevRouteHandlers {
  const ctx = resolveContext(rawCtx);
  const trendCache = new LruCache<string, MasteryTrend>(
    MASTERY_TREND_CACHE_SIZE,
    MASTERY_TREND_TTL_MS,
    rawCtx.now ?? (() => Date.now()),
  );

  const aggregationCtx = {
    femto_root: ctx.femto_root,
    threshold_lookup: ctx.thresholdLookup,
    required_kcs_lookup: ctx.requiredKcsLookup,
  };

  return {
    apiSessionCurrent: () => {
      const summary = getCurrentSessionSummary(aggregationCtx);
      if (!summary) return jsonResponse({ session: null, detail: null });
      const detail = getSessionDetail(ctx.femto_root, summary.session_id);
      return jsonResponse({ session: summary, detail });
    },
    apiSessions: () => {
      const sessions = listSessionSummaries(aggregationCtx);
      return jsonResponse({
        retention_days: ctx.retention_days,
        sessions,
      });
    },
    apiSessionDetail: (req) => {
      const sessionId = req.params.session_id;
      const detail = getSessionDetail(ctx.femto_root, sessionId);
      if (!detail) return jsonResponse({ error: `session not found: ${sessionId}` }, 404);
      return jsonResponse(detail);
    },
    apiMasteryTrend: (req) => {
      const { pack_id, kc_id } = req.params;
      const cacheKey = `${pack_id}::${kc_id}`;
      let trend = trendCache.get(cacheKey);
      if (!trend) {
        trend = computeMasteryTrend(aggregationCtx, pack_id, kc_id);
        trendCache.set(cacheKey, trend);
      }
      return jsonResponse(trend);
    },
    apiCostSummary: () => {
      const summary = computeCostSummary(ctx.femto_root, ctx.retention_days);
      return jsonResponse(summary);
    },
    fallback: () => jsonResponse({ error: "route not found" }, 404),
  };
}
