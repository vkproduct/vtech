/**
 * Console command: full stock check + delivery for one shop or all installed shops.
 *   npm run check                 # all shops
 *   npm run check -- my.myshopify.com
 */
import db from "../app/db.server";
import { runCheck } from "../app/services/check.server";

const only = process.argv[2];
const shops = only
  ? [only]
  : (await db.session.findMany({ where: { isOnline: false }, select: { shop: true }, distinct: ["shop"] })).map((s) => s.shop);
for (const shop of shops) {
  try {
    console.log(shop, await runCheck(shop));
  } catch (err) {
    console.error(shop, err);
    process.exitCode = 1;
  }
}
await db.$disconnect();
