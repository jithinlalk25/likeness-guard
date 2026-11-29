import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import { Socket } from "node:net";
import { connect, TLSSocket } from "node:tls";
import { guardNullSocketWrites } from "./db.ts";

Deno.test("importing db.ts makes a null socket write a no-op (net and TLS sockets)", () => {
  const s = new Socket();
  assertEquals(s.write(null as never), true); // would throw ERR_STREAM_NULL_VALUES unguarded
  s.destroy();
  assert(Socket.prototype.isPrototypeOf(TLSSocket.prototype), "TLSSocket inherits the guarded write");
  void connect; // node:tls loaded
});

Deno.test("guardNullSocketWrites passes real chunks through and is idempotent", () => {
  const seen: unknown[] = [];
  const proto = { write(chunk: unknown) { seen.push(chunk); return true; } };
  guardNullSocketWrites(proto as never);
  const once = proto.write;
  guardNullSocketWrites(proto as never);
  assertEquals(proto.write, once);
  assertEquals(proto.write(null), true);
  proto.write("abc");
  assertEquals(seen, ["abc"]);
});
