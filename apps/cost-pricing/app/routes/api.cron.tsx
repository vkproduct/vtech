import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import { autoScan } from "../services/jobs.server";

/**
 * Endpoint for an external scheduler (Render cron, GitHub Actions, cron-job.org...).
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<app-url>/api/cron
 * Runs the auto-recalculation scan for every shop that has it enabled.
 */
async function run(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const shops = await db.shopSettings.findMany({ where: { autoRecalc: true }, select: { shop: true } });
  const results: Record<string, unknown> = {};
  for (const { shop } of shops) {
    try {
      results[shop] = await autoScan(shop);
    } catch (err) {
      results[shop] = { error: String((err as Error)?.message ?? err) };
    }
  }
  return Response.json({ shops: shops.length, results });
}

export const action = ({ request }: ActionFunctionArgs) => run(request);
export const loader = ({ request }: LoaderFunctionArgs) => run(request);
