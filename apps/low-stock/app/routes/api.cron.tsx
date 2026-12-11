import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import { cronTick } from "../services/check.server";

/**
 * Endpoint for an external scheduler (Render cron, GitHub Actions, cron-job.org...), every 15 minutes:
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<app-url>/api/cron
 * Delivers queued alerts and the daily digest, and runs a full stock check when the last one
 * is older than CHECK_INTERVAL_MINUTES (default 60).
 */
async function run(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const sessions = await db.session.findMany({ where: { isOnline: false }, select: { shop: true }, distinct: ["shop"] });
  const results: Record<string, unknown> = {};
  for (const { shop } of sessions) {
    try {
      results[shop] = await cronTick(shop);
    } catch (err) {
      results[shop] = { error: String((err as Error)?.message ?? err) };
    }
  }
  return Response.json({ shops: sessions.length, results });
}

export const action = ({ request }: ActionFunctionArgs) => run(request);
export const loader = ({ request }: LoaderFunctionArgs) => run(request);
