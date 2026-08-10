import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(new Request("http://localhost/", { headers: { accept: "text/html" } }), {
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
  }, { waitUntil() {}, passThroughOnException() {} });
}

test("server-renders the local trajectory viewer", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.match(html, /<title>Harbor trajectory visualizer<\/title>/i);
  assert.match(html, /No data loaded/);
  assert.match(html, /Tasks by run count/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|react-loading-skeleton/i);
});

test("ships an empty local workspace without a bundled data snapshot", async () => {
  const dashboard = await readFile(new URL("../app/Dashboard.tsx", import.meta.url), "utf8");
  assert.match(dashboard, /const EMPTY_DATA/);
  assert.match(dashboard, /No data loaded/);
  await assert.rejects(access(new URL("../public/data/index.json", import.meta.url)));
  await assert.rejects(access(new URL("../app/_sites-preview/SkeletonPreview.tsx", import.meta.url)));
});

test("includes a local-only folder picker and browser importer", async () => {
  const [dashboard, importer] = await Promise.all([
    readFile(new URL("../app/Dashboard.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/import-folder.ts", import.meta.url), "utf8"),
  ]);
  assert.match(dashboard, /Choose folder/);
  assert.match(dashboard, /webkitdirectory/);
  assert.match(dashboard, /files remain local/i);
  assert.match(dashboard, /Parsing runs and trajectories/);
  assert.match(dashboard, /role="progressbar"/);
  assert.match(dashboard, /performance\.now/);
  assert.match(importer, /No Harbor tasks were found/);
  assert.match(importer, /ImportProgress/);
  assert.doesNotMatch(importer, /fetch\(|XMLHttpRequest|FormData/);
});
