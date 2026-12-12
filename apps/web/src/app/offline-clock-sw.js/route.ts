import { readFile } from "node:fs/promises";
import path from "node:path";
import { locales } from "@librehr/i18n";
import { stampOfflineClockWorker } from "@/lib/offline-clock-worker";
import { GET as offlineScreen } from "../offline-clock/screen/[file]/route";

// Rendered once at build time: the files below are read from the source
// tree, which the production image does not ship.
export const dynamic = "force-static";

const webRoot = process.cwd();
const read = (relative: string) =>
  readFile(path.join(webRoot, relative), "utf8");

/** The offline screens exactly as the worker will cache them. */
async function screens(): Promise<string[]> {
  return Promise.all(
    locales.map(async (locale) => {
      const file = `${locale}.html`;
      const response = await offlineScreen(
        new Request(`http://localhost/offline-clock/screen/${file}`),
        { params: Promise.resolve({ file }) },
      );
      return response.text();
    }),
  );
}

/**
 * TIM-001: serves the offline clock's service worker with a cache version
 * derived from the worker and everything it caches, so a changed offline
 * clock always reaches devices that hold an older one. Same URL as before
 * (`/offline-clock-sw.js`), so existing registrations update in place.
 */
export async function GET() {
  const [source, ...assets] = await Promise.all([
    read("src/offline-clock/worker.js"),
    read("public/offline-clock/client.js"),
    read("public/offline-clock/storage.js"),
    read("public/offline-clock/style.css"),
  ]);
  const body = stampOfflineClockWorker(source ?? "", [
    ...assets,
    ...(await screens()),
  ]);
  return new Response(body, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      // The browser must always ask for the worker itself; its cached
      // assets are what the version protects.
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
