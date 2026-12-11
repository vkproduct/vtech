/* eslint-disable @typescript-eslint/no-explicit-any -- untyped Admin API JSON and web-component elements */
/**
 * Thin wrapper around the Admin GraphQL client with throttle-aware retries.
 * Works with both `authenticate.admin(request).admin` and `unauthenticated.admin(shop).admin`.
 */

export interface AdminGraphql {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isThrottle(err: unknown): boolean {
  const s = err instanceof Error ? `${err.message} ${JSON.stringify((err as { response?: unknown }).response ?? "")}` : String(err);
  return /throttl/i.test(s) || /\b429\b/.test(s);
}

export async function gql<T = any>(
  admin: AdminGraphql,
  query: string,
  variables?: Record<string, unknown>,
  attempt = 0,
): Promise<T> {
  let json: any;
  try {
    const res = await admin.graphql(query, { variables });
    json = await res.json();
  } catch (err) {
    if (attempt < 6 && isThrottle(err)) {
      await sleep(1000 * 2 ** attempt);
      return gql<T>(admin, query, variables, attempt + 1);
    }
    throw err;
  }
  if (json.errors?.length) {
    const throttled = json.errors.some((e: any) => e?.extensions?.code === "THROTTLED");
    if (throttled && attempt < 6) {
      await sleep(1000 * 2 ** attempt);
      return gql<T>(admin, query, variables, attempt + 1);
    }
    throw new Error(json.errors.map((e: any) => e.message).join("; "));
  }
  // Be gentle with the leaky bucket: pause when we are running low.
  const status = json.extensions?.cost?.throttleStatus;
  if (status && status.currentlyAvailable < 200) {
    const need = 200 - status.currentlyAvailable;
    await sleep(Math.ceil((need / Math.max(status.restoreRate, 1)) * 1000));
  }
  return json.data as T;
}
