/**
 * Console command for cron:
 *   npm run recalc                 # every shop with auto-recalculation on
 *   npm run recalc -- my.myshopify.com
 * Uses the shops' offline sessions from the database, so no admin login is needed.
 */
import db from "../app/db.server";
import { autoScan } from "../app/services/jobs.server";

async function main() {
  const only = process.argv[2];
  const shops = only
    ? [{ shop: only }]
    : await db.shopSettings.findMany({ where: { autoRecalc: true }, select: { shop: true } });
  let failed = 0;
  for (const { shop } of shops) {
    try {
      const r = await autoScan(shop);
      console.log(
        `${shop}: ${r.initialized ? "snapshot saved (first run)" : `${r.changed} cost change(s)`}${r.runId ? `, run ${r.runId}` : ""}`,
      );
    } catch (err) {
      failed++;
      console.error(`${shop}: failed`, err);
    }
  }
  await db.$disconnect();
  process.exit(failed ? 1 : 0);
}

main();
