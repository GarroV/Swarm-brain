import { assert, assertEquals, assertThrows } from "@std/assert";
import { imageFromHtml, previewTarget, publicAddress } from "./useful-link-preview.ts";
import { linkFields } from "./useful-links-core.ts";

Deno.test("previews reject non-public destinations, credential URLs and active schemes", () => {
  for (
    const address of [
      "127.0.0.1",
      "10.1.2.3",
      "169.254.169.254",
      "192.168.1.2",
      "::1",
      "::ffff:127.0.0.1",
      "fc00::1",
      "0.0.0.0",
    ]
  ) {
    assertEquals(publicAddress(address), false, address);
  }
  assert(publicAddress("8.8.8.8"));
  assert(publicAddress("2606:4700:4700::1111"));
  for (
    const url of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "http://user:password@example.com",
      "https://example.com:8000",
      "http://localhost",
    ]
  ) assertThrows(() => previewTarget(url));
  assertEquals(
    imageFromHtml('<meta content="/preview.png?a=1&amp;b=2" property="og:image">', "https://example.com/path"),
    "https://example.com/preview.png?a=1&b=2",
  );
  assertEquals(imageFromHtml('<meta property="og:image" content="javascript:alert(1)">', "https://example.com"), null);
  assertEquals(imageFromHtml("<title>Private dashboard</title>", "https://example.com"), null);
  assertThrows(() => linkFields({ title: "Title", url: "javascript:alert(1)", category_id: "other" }));
});
