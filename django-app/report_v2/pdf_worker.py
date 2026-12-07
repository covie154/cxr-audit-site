"""Render a frozen V2 snapshot with only shipped assets available to Chromium."""
import asyncio
import sys
from pathlib import Path

from playwright.async_api import async_playwright

ORIGIN = "https://primer-pdf.invalid"
STATIC = Path(__file__).resolve().parent / "static" / "report_v2"


async def render(html):
    assets = {ORIGIN + "/static/report_v2/" + path.relative_to(STATIC).as_posix(): path
              for path in [STATIC / "report.css", STATIC / "print.css", STATIC / "print.mjs",
                           STATIC / "vendor/echarts.min.js", *sorted((STATIC / "widgets").glob("*.mjs"))]}

    async def serve(route):
        url = route.request.url
        if url == ORIGIN + "/":
            await route.fulfill(body=html, content_type="text/html; charset=utf-8")
        elif url in assets:
            path = assets[url]
            mime = "text/css" if path.suffix == ".css" else "text/javascript"
            await route.fulfill(body=path.read_bytes(), content_type=mime)
        else:
            await route.abort()

    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(chromium_sandbox=True, timeout=15000)
        try:
            context = await browser.new_context(service_workers="block", viewport={"width": 794, "height": 1123})
            await context.route("**/*", serve)
            page = await context.new_page()
            await page.emulate_media(media="print")
            await page.goto(ORIGIN + "/", wait_until="load", timeout=10000)
            await page.wait_for_function("document.documentElement.dataset.printReady", timeout=10000)
            if await page.get_attribute("html", "data-print-ready") != "true":
                raise RuntimeError("A report card failed to render")
            await page.evaluate("""async () => {
                await document.fonts.ready;
                window.dispatchEvent(new Event('beforeprint'));
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            }""")
            return await asyncio.wait_for(page.pdf(format="A4", landscape=False,
                prefer_css_page_size=True, print_background=True), timeout=15)
        finally:
            await browser.close()


if __name__ == "__main__":
    sys.stdout.buffer.write(asyncio.run(render(sys.stdin.buffer.read().decode("utf-8"))))
