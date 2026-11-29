import { assertEquals } from "jsr:@std/assert@1.0.13";
import { deobfuscate, linkedHosts, lookupHost } from "./lockers.ts";

Deno.test("lookupHost: exact and subdomains, www stripped, unknown hosts null", () => {
  assertEquals(lookupHost("www.terabox.com")?.operator, "TeraBox");
  assertEquals(lookupHost("dm.nephobox.com")?.host, "nephobox.com");
  assertEquals(lookupHost("drive.google.com")?.kind, "locker");
  assertEquals(lookupHost("google.com"), null); // only Drive counts, not all of Google
  assertEquals(lookupHost("i.imgur.com")?.kind, "image_host");
  assertEquals(lookupHost("example.com"), null);
});

Deno.test("deobfuscate common forms", () => {
  assertEquals(deobfuscate("terabox[.]com/s/x"), "terabox.com/s/x");
  assertEquals(deobfuscate("mega (.) nz"), "mega.nz");
  assertEquals(deobfuscate("bit dot ly"), "bit.ly");
  assertEquals(deobfuscate("Tera Box link"), "terabox link");
});

Deno.test("linkedHosts: hrefs and text, deduped, own site skipped, domains only", () => {
  const html = `<a href="https://www.terabox.com/s/1AbC">full video</a>
    <a href='//bit.ly/3xyz'>mirror</a> <a href="https://news.example.com/x">news</a>
    <a href=https://mega.nz/file/abc#key>mega</a> <a href="/relative">x</a>
    <a href="https://www.terabox.com/s/other">again</a>`;
  const r = linkedHosts({ html, text: "backup: diskwala[.]com/app", title: "Leak tera box", snippet: null, pageHost: "bit.ly" });
  assertEquals(r.map((h) => h.host), ["diskwala.com", "mega.nz", "terabox.com"]); // bit.ly is the page's own host
  assertEquals(r.find((h) => h.host === "mega.nz"), { operator: "MEGA", kind: "locker", host: "mega.nz" });
  assertEquals(JSON.stringify(r).includes("1AbC"), false); // no paths or share ids stored
  assertEquals(linkedHosts({ html: '<a href="https://example.com">x</a>', text: "nothing here" }), []);
});
