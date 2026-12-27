import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

test("client bundle compiles with React Native Hermes without Metro", async t => {
  const binary = {
    win32: "win64-bin/hermesc.exe", darwin: "osx-bin/hermesc", linux: "linux64-bin/hermesc",
  }[process.platform];
  if (!binary) return t.skip("No Hermes compiler for this platform");
  const folder = await mkdtemp(join(tmpdir(), "reader-hermes-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const outfile = join(folder, "reader.js");
  // Match the client compiler's syntax target and async lowering. Host
  // modules (React, Paseo, Zod, etc.) are supplied by the mobile app.
  await build({
    entryPoints: ["index.client.tsx"], outfile, bundle: true, format: "cjs",
    platform: "neutral", packages: "external", target: "es2020",
    supported: { "async-await": false }, minifySyntax: true, minifyWhitespace: true,
  });
  execFileSync(resolve("node_modules/react-native/sdks/hermesc", binary), [
    "-w", "-emit-binary", "-out", join(folder, "reader.hbc"), outfile,
  ]);
});
