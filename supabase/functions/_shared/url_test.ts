import { assertEquals } from "jsr:@std/assert@1.0.13";
import { isGoogleGoto, normalizeUrl, platformOf } from "./url.ts";

const norm = (u: string) => normalizeUrl(u)?.url_norm;
const handle = (u: string) => normalizeUrl(u)?.handle_norm;

Deno.test("rejects non-http and garbage", () => {
  assertEquals(normalizeUrl(""), null);
  assertEquals(normalizeUrl("not a url"), null);
  assertEquals(normalizeUrl("javascript:alert(1)"), null);
  assertEquals(normalizeUrl("ftp://example.com/x"), null);
  assertEquals(normalizeUrl("http://localhost/x"), null);
});

Deno.test("lower-cases host, drops www/m, fragment, trailing slash, forces https", () => {
  assertEquals(norm("http://WWW.Example.COM/Path/?b=2&a=1#top"), "https://example.com/Path?a=1&b=2");
  assertEquals(norm("https://m.example.co.in/"), "https://example.co.in");
  assertEquals(norm("https://mobile.twitter.com/someone"), "https://twitter.com/someone");
});

Deno.test("strips tracking params", () => {
  assertEquals(
    norm("https://news.example.com/a?utm_source=x&utm_medium=y&fbclid=1&gclid=2&id=7&ref=home&mibextid=z"),
    "https://news.example.com/a?id=7",
  );
});

Deno.test("unwraps redirect links", () => {
  assertEquals(norm("https://www.google.com/url?q=https://example.com/a%3Futm_source%3Dg&sa=U&ved=1"), "https://example.com/a");
  assertEquals(norm("https://www.google.co.in/url?url=https://example.com/b"), "https://example.com/b");
  assertEquals(norm("https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Fc%3Ffbclid%3D9&h=AT0"), "https://example.com/c");
  assertEquals(norm("https://l.instagram.com/?u=https%3A%2F%2Fexample.com%2Fd&e=AT1"), "https://example.com/d");
  assertEquals(norm("https://www.youtube.com/redirect?event=video_description&q=https%3A%2F%2Fexample.com%2Fe"), "https://example.com/e");
  assertEquals(norm("https://www.google.com/aclk?sa=l&ai=X&adurl=https://shop.example.com/p%3Fgclid%3D1"), "https://shop.example.com/p");
  assertEquals(norm("https://www.googleadservices.com/pagead/aclk?sa=L&adurl=https%3A%2F%2Fexample.com%2Fad"), "https://example.com/ad");
  assertEquals(norm("https://www.google.co.in/imgres?imgurl=https://cdn.example.com/a.jpg&imgrefurl=https://example.com/page&h=1"), "https://example.com/page");
  // a non-http target is not followed
  assertEquals(norm("https://www.google.com/url?q=javascript:alert(1)"), "https://google.com/url?q=javascript%3Aalert%281%29");
});

Deno.test("opaque Google /goto links are not stored", () => {
  assertEquals(normalizeUrl("https://www.google.com/goto?url=CAESAbcDef_123&gsessionid=xyz"), null);
  assertEquals(isGoogleGoto("https://www.google.com/goto?url=CAESAbcDef_123"), true);
  assertEquals(isGoogleGoto("https://example.com/goto?url=x"), false);
});

Deno.test("canonical YouTube video URLs", () => {
  const want = "https://youtube.com/watch?v=abcDEF12345";
  assertEquals(norm("https://youtu.be/abcDEF12345?si=xyz&t=30"), want);
  assertEquals(norm("https://www.youtube.com/shorts/abcDEF12345?feature=share"), want);
  assertEquals(norm("https://m.youtube.com/watch?v=abcDEF12345&list=PL1&pp=ygU&t=4s"), want);
  assertEquals(handle(want), null);
});

Deno.test("instagram, x, threads, tiktok drop all params", () => {
  assertEquals(norm("https://www.instagram.com/p/Cxyz123/?igsh=abc&img_index=2"), "https://instagram.com/p/Cxyz123");
  assertEquals(norm("https://x.com/Some_One/status/123?s=20&t=abc"), "https://x.com/Some_One/status/123");
});

Deno.test("handles", () => {
  assertEquals(handle("https://www.instagram.com/Fan.Page_01/"), "fan.page_01");
  assertEquals(handle("https://instagram.com/p/Cxyz123/"), null);
  assertEquals(handle("https://instagram.com/reel/Cxyz123/"), null);
  assertEquals(handle("https://instagram.com/explore/tags/x/"), null);
  assertEquals(handle("https://instagram.com/stories/someone/123/"), "someone");
  assertEquals(handle("https://twitter.com/SomeOne/status/1"), "someone");
  assertEquals(handle("https://x.com/hashtag/abc"), null);
  assertEquals(handle("https://x.com/i/web/status/1"), null);
  assertEquals(handle("https://www.facebook.com/Some.Page/posts/1"), "some.page");
  assertEquals(handle("https://m.facebook.com/profile.php?id=10001&ref=x"), "10001");
  assertEquals(handle("https://facebook.com/watch/?v=123"), null);
  assertEquals(handle("https://facebook.com/groups/abc"), null);
  assertEquals(handle("https://www.youtube.com/@SomeChannel/videos"), "somechannel");
  assertEquals(handle("https://youtube.com/c/OldName"), "oldname");
  assertEquals(handle("https://youtube.com/channel/UCabc123"), "ucabc123");
  assertEquals(handle("https://www.tiktok.com/@some.one/video/123"), "some.one");
  assertEquals(handle("https://www.threads.net/@someone/post/abc"), "someone");
  assertEquals(handle("https://news.example.com/someone"), null);
});

Deno.test("platformOf", () => {
  assertEquals(platformOf("instagram.com"), "instagram");
  assertEquals(platformOf("in.pinterest.com"), "pinterest");
  assertEquals(platformOf("pinterest.co.uk"), "pinterest");
  assertEquals(platformOf("twitter.com"), "x");
  assertEquals(platformOf("fb.watch"), "facebook");
  assertEquals(platformOf("box.com"), null);
  assertEquals(platformOf("example.com"), null);
});

Deno.test("result carries domain and platform", () => {
  assertEquals(normalizeUrl("https://www.instagram.com/someone/"), {
    url_norm: "https://instagram.com/someone",
    domain: "instagram.com",
    platform: "instagram",
    handle_norm: "someone",
  });
});
