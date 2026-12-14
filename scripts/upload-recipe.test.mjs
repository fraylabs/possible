// prepareUpload is what Infra's go-live upload sends to Convex; this checks it on fixture zips.
// convex/paidRecipes.test.ts covers recordUpload, the step that follows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { prepareUpload } from "./upload-recipe.mjs";
import { demoRecipeFiles, makeZip } from "../apps/cli/test/zip-fixture.mjs";

const execute = promisify(execFile);

async function site(t, { recipes = { "demo-series": { kind: "series" } }, links = { "demo-series": "" } } = {}) {
  const root = await mkdtemp(join(tmpdir(), "possible-upload-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "apps/web/src"), { recursive: true });
  await writeFile(join(root, "apps/web/src/paid-recipes.json"), JSON.stringify(recipes));
  await writeFile(join(root, "apps/web/src/payment-links.json"), JSON.stringify(links));
  const zip = async (files, name = "recipe.zip") => { const path = join(root, name); await writeFile(path, makeZip(files)); return path; };
  return { root, zip };
}

test("prepares the preview, the kind, the mirrored link and the sha256 from a top-level zip", async (t) => {
  const { root, zip } = await site(t, { links: { "demo-series": " https://buy.stripe.com/test_demo " } });
  const path = await zip(demoRecipeFiles);
  const { zip: bytes, args } = await prepareUpload("demo-series", path, { siteRoot: root });
  assert.equal(args.recipeId, "demo-series");
  assert.equal(args.kind, "series");
  assert.equal(args.paymentLinkUrl, "https://buy.stripe.com/test_demo");
  assert.equal(args.manifest, "# Demo series recipe (test fixture)\n\nRemotion is free only for individuals and small companies; check its licence.");
  assert.equal(args.guideSummary, "# Guide\n\nRender one episode from SERIES.md.");
  assert.equal(args.sha256, createHash("sha256").update(bytes).digest("hex"));
});

test("reads MANIFEST.md and GUIDE.md one folder deep, and an empty link stays off sale", async (t) => {
  const { root, zip } = await site(t);
  const path = await zip(demoRecipeFiles.map((file) => ({ ...file, name: `demo-series/${file.name}` })));
  const { args } = await prepareUpload("demo-series", path, { siteRoot: root });
  assert.equal(args.paymentLinkUrl, "");
  assert.match(args.manifest, /^# Demo series recipe/);
  assert.equal(args.guideSummary, "# Guide\n\nRender one episode from SERIES.md.");
});

test("refuses an unlisted id, a missing link entry, a bad id, and a zip without one MANIFEST.md and GUIDE.md", async (t) => {
  const { root, zip } = await site(t, { recipes: { "demo-series": { kind: "series" }, "no-link": { kind: "series" } } });
  const good = await zip(demoRecipeFiles);
  await assert.rejects(prepareUpload("other-series", good, { siteRoot: root }), /not listed/);
  await assert.rejects(prepareUpload("no-link", good, { siteRoot: root }), /no entry in apps\/web\/src\/payment-links\.json/);
  await assert.rejects(prepareUpload("Bad_Id", good, { siteRoot: root }), /lowercase/);
  const noGuide = await zip(demoRecipeFiles.filter((file) => file.name !== "GUIDE.md"), "no-guide.zip");
  await assert.rejects(prepareUpload("demo-series", noGuide, { siteRoot: root }), /exactly one GUIDE\.md/);
  const twoManifests = await zip([...demoRecipeFiles, { name: "extra/MANIFEST.md", data: "# Other" }], "two.zip");
  await assert.rejects(prepareUpload("demo-series", twoManifests, { siteRoot: root }), /exactly one MANIFEST\.md/);
  const deep = await zip(demoRecipeFiles.map((file) => ({ ...file, name: `a/b/${file.name}` })), "deep.zip");
  await assert.rejects(prepareUpload("demo-series", deep, { siteRoot: root }), /exactly one MANIFEST\.md/);
});

test("run through a symlinked path, the script still starts (and stops at the missing Convex settings)", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "possible-upload-link-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const linked = join(folder, "linked-scripts");
  await symlink(fileURLToPath(new URL(".", import.meta.url)), linked);
  const run = execute(process.execPath, [join(linked, "upload-recipe.mjs"), "demo-series", "missing.zip"], { env: { PATH: process.env.PATH } });
  await assert.rejects(run, (error) => error.code === 1 && /Set CONVEX_URL and CONVEX_DEPLOY_KEY/.test(error.stderr));
});
