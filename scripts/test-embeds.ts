import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "playwright-core";

const origin = process.env.APP_ORIGIN ?? "http://127.0.0.1:3000";
const title = "Elementary Music EDGE® Assistant";

const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><h1>Learn placement test</h1>
<iframe title="Inline assistant" src="${origin}/" style="width:100%;height:540px;border:0"></iframe>
<script src="${origin}/widget.js" defer></script>
<script src="${origin}/widget.js" defer></script></body></html>`);
});

async function main() {
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(3001, "127.0.0.1", resolve));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
  try {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 600 }]) {
      const page = await browser.newPage({ viewport });
      try {
        await page.goto("http://127.0.0.1:3001");
        const inline = page.frameLocator('iframe[title="Inline assistant"]');
        await inline.getByRole("heading", { name: title }).waitFor();
        const portraitSize = async (img: HTMLImageElement) => {
          await img.decode();
          return [img.naturalWidth > 0, img.getBoundingClientRect().width, img.getBoundingClientRect().height];
        };
        assert.deepEqual(await inline.locator('img[src="/avatar.png"]').evaluate(portraitSize), [true, 36, 36]);
        const launcher = page.getByRole("button", { name: "Open " + title });
        await launcher.waitFor();
        assert.deepEqual(await launcher.locator('img[src$="/avatar.png"]').evaluate(portraitSize), [true, 49, 49]);
        assert.equal(await launcher.count(), 1);
        assert.equal(await launcher.getAttribute("aria-expanded"), "false");
        assert.equal(await page.locator("[data-edge-assistant-widget] iframe[src]").count(), 0);

        await launcher.click();
        const panel = page.getByRole("region", { name: title });
        const bounds = await panel.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width);
        const widget = page.frameLocator(`iframe[title="${title}"]`);
        await widget.getByRole("heading", { name: title }).waitFor();
        for (const button of [widget.getByRole("button", { name: "Send", exact: true }), page.getByRole("button", { name: "Close assistant", exact: true })]) {
          const target = await button.boundingBox();
          assert.ok(target && target.width >= 44 && target.height >= 44);
        }
        const textbox = widget.getByRole("textbox");
        await textbox.fill("Where do I request a certificate?");
        await textbox.press("Enter");
        const certificate = widget.getByRole("link", { name: "Open certificate request form" });
        await certificate.waitFor();
        assert.equal(await certificate.getAttribute("href"), "https://forms.gle/XMd1sjcM2ebT5GbQ7");
        assert.equal(await inline.getByText("Where do I request a certificate?").count(), 0);

        const inlineTextbox = inline.getByRole("textbox");
        await inlineTextbox.fill("The workshop link is broken");
        await inlineTextbox.press("Enter");
        await inline.getByText("If you're reporting a link", { exact: false }).waitFor();

        await textbox.press("Escape");
        await launcher.waitFor();
        assert.equal(await launcher.getAttribute("aria-expanded"), "false");
        await launcher.click();
        await certificate.waitFor();
        await page.getByRole("button", { name: "Close assistant", exact: true }).click();
        await launcher.waitFor();
        await page.reload();
        await launcher.waitFor();
        assert.equal(await launcher.getAttribute("aria-expanded"), "false");

        console.log(`${viewport.width} × ${viewport.height}: inline and floating placements passed`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => server.close());
