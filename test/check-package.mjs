import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const destination = ".opencode/artifacts";
mkdirSync(destination, { recursive: true });

const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", destination], {
    encoding: "utf8",
  }),
);
const paths = pack.files.map(({ path }) => path).sort();
assert.deepEqual(paths, [
  "README.md",
  "package.json",
  "src/errors.ts",
  "src/index.ts",
  "src/presentation.ts",
  "src/quota.ts",
  "src/rpc.ts",
  "src/tui.tsx",
  "src/updates.ts",
]);

const metadata = JSON.parse(
  execFileSync("tar", ["-xOzf", join(destination, pack.filename), "package/package.json"], {
    encoding: "utf8",
  }),
);
assert.equal(metadata.type, "module");
assert.deepEqual(metadata.exports, {
  ".": "./src/index.ts",
  "./tui": "./src/tui.tsx",
  "./rpc": "./src/rpc.ts",
});
assert.equal(metadata.peerDependencies["@opencode/plugin"], "2.4.5");
assert.equal(metadata.devDependencies["@opencode/plugin"], "2.4.5");
assert.equal(metadata.dependencies["string-width"], "7.2.0");
assert.equal(metadata.dependencies.valibot, "1.6.0");
for (const name of ["@opencode/plugin", "@opentui/core", "@opentui/solid", "solid-js"]) {
  assert.ok(metadata.peerDependencies[name]);
  assert.equal(metadata.peerDependenciesMeta?.[name]?.optional, true, `${name} must be optional`);
  assert.equal(metadata.dependencies[name], undefined);
}
assert.deepEqual(pack.bundled, []);
assert.ok(!metadata.bundleDependencies && !metadata.bundledDependencies);

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
for (const { resolved } of Object.values(lock.packages)) {
  if (!resolved) continue;
  const url = new URL(resolved);
  assert.ok(
    url.origin === "https://registry.npmjs.org" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    "Lockfile tarballs must reference the public npm registry without credentials or URL parameters",
  );
}
console.log(`Verified ${pack.filename}: ${paths.join(", ")}`);
