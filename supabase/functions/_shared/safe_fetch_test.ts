import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1.0.13";
import { checkUrl, isGlobalIp, parseIPv6, safeFetch } from "./safe_fetch.ts";

Deno.test("IPv4 classifier", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "142.250.183.14", "100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0", "11.0.0.1", "223.255.255.254"]) {
    assert(isGlobalIp(ip), ip);
  }
  for (
    const ip of [
      "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.255.0.1",
      "169.254.169.254", "169.254.0.1", "172.16.0.1", "172.31.255.255", "192.0.0.8", "192.0.2.1", "192.88.99.1",
      "192.168.1.1", "198.18.0.1", "198.19.255.255", "198.51.100.7", "203.0.113.9", "224.0.0.1", "239.255.255.250",
      "240.0.0.1", "255.255.255.255",
    ]
  ) assertFalse(isGlobalIp(ip), ip);
});

Deno.test("IPv6 parser", () => {
  assertEquals(parseIPv6("::1")?.[15], 1);
  assertEquals(parseIPv6("::")?.every((b) => b === 0), true);
  assertEquals(parseIPv6("2001:db8::1")?.slice(0, 4), [0x20, 0x01, 0x0d, 0xb8]);
  assertEquals(parseIPv6("::ffff:127.0.0.1")?.slice(10), [0xff, 0xff, 127, 0, 0, 1]);
  assertEquals(parseIPv6("[fe80::1%eth0]")?.[0], 0xfe);
  assertEquals(parseIPv6("1:2:3:4:5:6:7:8")?.[15], 8);
  for (const bad of ["1::2::3", "12345::", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "g::1", "8.8.8.8", "::ffff:300.1.1.1"]) {
    assertEquals(parseIPv6(bad), null, bad);
  }
});

Deno.test("IPv6 classifier, including IPv4-mapped forms", () => {
  for (const ip of ["2606:4700:4700::1111", "2a00:1450:4001:82a::200e", "2400:cb00::1", "::ffff:8.8.8.8", "::ffff:808:808"]) {
    assert(isGlobalIp(ip), ip);
  }
  for (
    const ip of [
      "::", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:192.168.0.1",
      "::ffff:100.64.0.1", "::127.0.0.1", "64:ff9b::a9fe:a9fe", "64:ff9b::8.8.8.8", "fc00::1", "fd12:3456::1",
      "fe80::1", "febf::1", "fec0::1", "ff02::1", "100::1", "2001:db8::1", "2001::1", "2001:0:4136:e378::1",
      "2002:c0a8:101::1", "3fff::1", "4000::1", "[::1]",
    ]
  ) assertFalse(isGlobalIp(ip), ip);
  assertFalse(isGlobalIp("not-an-ip"));
});

Deno.test("checkUrl: scheme, port, host", () => {
  assert(checkUrl("https://www.example.com/a").ok);
  assert(checkUrl("http://example.com:80/").ok);
  assert(checkUrl("https://example.com:443/").ok);
  assert(checkUrl("https://Example.COM./x").ok);
  const err = (u: string) => {
    const c = checkUrl(u);
    return c.ok ? "ok" : c.error;
  };
  assertEquals(err("ftp://example.com/"), "blocked_scheme");
  assertEquals(err("file:///etc/passwd"), "blocked_scheme");
  assertEquals(err("https://example.com:8443/"), "blocked_port");
  assertEquals(err("http://localhost/"), "blocked_host");
  assertEquals(err("http://localhost./"), "blocked_host");
  assertEquals(err("http://api.localhost/"), "blocked_host");
  assertEquals(err("http://printer.local/"), "blocked_host");
  assertEquals(err("http://db.internal/"), "blocked_host");
  assertEquals(err("http://intranet/"), "blocked_host");
  assertEquals(err("http://127.0.0.1/"), "blocked_address");
  assertEquals(err("http://2130706433/"), "blocked_address"); // decimal form of 127.0.0.1
  assertEquals(err("http://0x7f.1/"), "blocked_address");
  assertEquals(err("http://169.254.169.254/latest/meta-data"), "blocked_address");
  assertEquals(err("http://[::1]/"), "blocked_address");
  assertEquals(err("http://[::ffff:127.0.0.1]/"), "blocked_address");
  assertEquals(err("http://user:pw@example.com/"), "bad_url");
  assertEquals(err("not a url"), "bad_url");
  assert(checkUrl("http://8.8.8.8/").ok);
});

/** Fake network: DNS map and canned responses per URL. */
function fakeNet(dns: Record<string, string[]>, pages: Record<string, () => Response>) {
  const fetched: string[] = [];
  return {
    fetched,
    deps: {
      resolve: (h: string) => Promise.resolve(dns[h] ?? []),
      fetch: ((u: string) => {
        fetched.push(String(u));
        const p = pages[String(u)];
        return Promise.resolve(p ? p() : new Response("nf", { status: 404 }));
      }) as typeof fetch,
    },
  };
}

Deno.test("safeFetch: blocks a public-looking name that resolves to a private address", async () => {
  const net = fakeNet({ "evil.example.com": ["93.184.216.34", "10.0.0.5"] }, {});
  const r = await safeFetch("https://evil.example.com/", {}, net.deps);
  assertEquals(r.error, "blocked_address");
  assertEquals(net.fetched.length, 0);
});

Deno.test("safeFetch: checks every redirect hop", async () => {
  const net = fakeNet(
    { "a.example.com": ["93.184.216.34"], "meta.example.com": ["169.254.169.254"] },
    { "https://a.example.com/": () => new Response(null, { status: 302, headers: { location: "http://meta.example.com/x" } }) },
  );
  const r = await safeFetch("https://a.example.com/", {}, net.deps);
  assertEquals(r.error, "blocked_address");
  assertEquals(r.finalUrl, "http://meta.example.com/x");
  assertEquals(net.fetched, ["https://a.example.com/"]);

  const net2 = fakeNet({ "a.example.com": ["93.184.216.34"] }, {
    "https://a.example.com/": () => new Response(null, { status: 301, headers: { location: "http://127.0.0.1/" } }),
  });
  assertEquals((await safeFetch("https://a.example.com/", {}, net2.deps)).error, "blocked_address");
});

Deno.test("safeFetch: redirect limit, no addresses", async () => {
  const loop = fakeNet({ "a.example.com": ["93.184.216.34"] }, {
    "https://a.example.com/": () => new Response(null, { status: 302, headers: { location: "/" } }),
  });
  assertEquals((await safeFetch("https://a.example.com/", {}, loop.deps)).error, "too_many_redirects");
  assertEquals(loop.fetched.length, 6);
  const none = fakeNet({}, {});
  assertEquals((await safeFetch("https://nx.example.com/", {}, none.deps)).error, "dns_no_address");
});

Deno.test("safeFetch: follows a relative redirect, caps the body, filters by type", async () => {
  const net = fakeNet({ "a.example.com": ["93.184.216.34"] }, {
    "https://a.example.com/": () => new Response(null, { status: 301, headers: { location: "/page" } }),
    "https://a.example.com/page": () => new Response("x".repeat(5000), { headers: { "content-type": "text/html" } }),
    "https://a.example.com/img": () => new Response("bin", { headers: { "content-type": "image/png" } }),
  });
  const r = await safeFetch("https://a.example.com/", { maxBytes: 1000 }, net.deps);
  assert(r.ok);
  assertEquals(r.status, 200);
  assertEquals(r.finalUrl, "https://a.example.com/page");
  assertEquals((r.body as string).length, 1000);
  assert(r.truncated);
  const img = await safeFetch("https://a.example.com/img", { onlyTypes: /html/ }, net.deps);
  assertEquals(img.body, null);
  assertEquals(img.headers?.get("content-type"), "image/png");
  const bytes = await safeFetch("https://a.example.com/img", { as: "bytes" }, net.deps);
  assert(bytes.body instanceof Uint8Array);
});

Deno.test("safeFetch: network errors and DNS errors never throw", async () => {
  const deps = {
    resolve: () => Promise.resolve(["93.184.216.34"]),
    fetch: (() => Promise.reject(new TypeError("connection refused"))) as typeof fetch,
  };
  assertEquals((await safeFetch("https://a.example.com/", {}, deps)).error, "network");
  const dnsDown = { resolve: () => Promise.reject(new Error("x")) };
  assertEquals((await safeFetch("https://a.example.com/", {}, dnsDown)).error, "dns_failed");
});
