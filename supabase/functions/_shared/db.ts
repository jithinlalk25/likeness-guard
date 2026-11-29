// One postgres.js client per isolate, on the database URL Supabase injects into
// hosted functions. All data access is tagged SQL (no supabase-js, no PostgREST).
import { Socket } from "node:net";
import postgres from "npm:postgres@3.4.5";

// postgres.js (3.4.x, unfixed upstream) can run a queued write from a timer after its buffer was
// already flushed, calling socket.write(null). Deno's node streams throw on that outside any
// request ("event loop error: ERR_STREAM_NULL_VALUES"), which kills the isolate and strands the
// requests routed to it (seen as ~40 s hangs). A null write has nothing to send, so it is a no-op.
export function guardNullSocketWrites(proto: { write: (...a: unknown[]) => boolean } = Socket.prototype as never) {
  const original = proto.write as ((...a: unknown[]) => boolean) & { lgGuarded?: boolean };
  if (original.lgGuarded) return;
  const guarded = function (this: unknown, chunk: unknown, ...rest: unknown[]) {
    if (chunk === null) return true;
    return original.call(this, chunk, ...rest);
  } as typeof original;
  guarded.lgGuarded = true;
  proto.write = guarded;
}
guardNullSocketWrites();

let client: postgres.Sql | undefined;

export function getSql(): postgres.Sql {
  if (!client) {
    const url = Deno.env.get("SUPABASE_DB_URL");
    if (!url) throw new Error("SUPABASE_DB_URL is not set");
    client = postgres(url, {
      prepare: false, // required behind the transaction pooler
      max: 4,
      connect_timeout: 10, // fail fast instead of hanging on a slow connect
      idle_timeout: 10, // close idle sockets before the pooler or the platform drops them
      max_lifetime: 60 * 5, // recycle connections; isolates can live for a while
      // bigint (counts, bigserial ids) and numeric (costs) come back as numbers, not strings.
      types: {
        int8: { to: 20, from: [20], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
        numeric: { to: 1700, from: [1700], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
      },
    });
  }
  return client;
}
