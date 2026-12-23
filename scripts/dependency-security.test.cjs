"use strict";
// override とパッチを当てた依存が、web-ext から実際に解決される組合せで動くことを確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");
const webExtRequire = createRequire(require.resolve("web-ext"));
const addonsRequire = createRequire(webExtRequire.resolve("addons-linter"));

test("web-extのmultimatchがminimatch 11で包含・除外・隠しファイルを処理する", async () => {
  const { default: multimatch } = await import(pathToFileURL(webExtRequire.resolve("multimatch")).href);
  assert.deepEqual(multimatch(["a.js", "b.js", "b.txt", ".hidden.js"], ["*.js", "!b*"], { dot: true }), ["a.js", ".hidden.js"]);
  assert.deepEqual(multimatch(["src/a.js", "src/a.css"], ["src/**/*.js"]), ["src/a.js"]);
});

test("addons-linterのESLint設定がCJS/ESMともminimatch 11でinclude/excludeを評価する", async () => {
  const eslintRequire = createRequire(addonsRequire.resolve("eslint"));
  const configEntry = eslintRequire.resolve("@eslint/eslintrc");
  const { Legacy: esm } = await import(pathToFileURL(path.resolve(path.dirname(configEntry), "../lib/index.js")).href);
  const { Legacy: cjs } = eslintRequire("@eslint/eslintrc");
  for (const api of [cjs, esm]) {
    const configs = new api.ConfigArrayFactory().create({ overrides: [{
      files: ["**/*.js"], excludedFiles: ["**/excluded.js"], rules: { semi: "error" },
    }] }, { basePath: process.cwd() });
    assert.equal(configs.extractConfig(path.join(process.cwd(), "src/included.js")).rules.semi[0], "error");
    assert.equal(configs.extractConfig(path.join(process.cwd(), "src/excluded.js")).rules.semi, undefined);
    assert.equal(configs.extractConfig(path.join(process.cwd(), "src/other.css")).rules.semi, undefined);
  }
});

test("addons-linterのConfigArrayがCJS/ESMともminimatch 11で設定対象を評価する", async () => {
  const eslintRequire = createRequire(addonsRequire.resolve("eslint"));
  const entry = eslintRequire.resolve("@eslint/config-array");
  const esm = await import(pathToFileURL(path.resolve(path.dirname(entry), "../esm/index.js")).href);
  for (const { ConfigArray } of [eslintRequire("@eslint/config-array"), esm]) {
    const configs = new ConfigArray([{ files: ["**/*.js"], ignores: ["**/excluded.js"], value: 42 }], {
      basePath: process.cwd(), schema: { value: { merge: "replace", validate: "number" } },
    });
    await configs.normalize();
    assert.equal(configs.getConfig(path.join(process.cwd(), "src/included.js")).value, 42);
    assert.equal(configs.getConfig(path.join(process.cwd(), "src/excluded.js")), undefined);
    assert.equal(configs.getConfig(path.join(process.cwd(), "src/other.css")), undefined);
  }
});

test("web-extのFileFilterが実OSのパスで秘密ファイル・依存・成果物を除外する", async () => {
  const entry = path.join(path.dirname(require.resolve("web-ext")), "lib/util/file-filter.js");
  const { FileFilter } = await import(pathToFileURL(entry).href);
  for (const suffix of ["normal-source", "source [beta]"]) {
    const sourceDir = path.join(process.cwd(), suffix);
    const filter = new FileFilter({ sourceDir, artifactsDir: path.join(sourceDir, "web-ext-artifacts"),
      ignoreFiles: ["ignore-me/**", "!ignore-me/keep.js"],
    });
    for (const file of ["manifest.json", "src/content.js", "ignore-me/keep.js"]) {
      assert.equal(filter.wantFile(path.join(sourceDir, file)), true, `${suffix}: ${file}`);
    }
    for (const file of [".git/config", ".env", "node_modules/foo/index.js", "archive.xpi", "archive.zip", "web-ext-artifacts/output.js", "ignore-me/drop.js"]) {
      assert.equal(filter.wantFile(path.join(sourceDir, file)), false, `${suffix}: ${file}`);
    }
  }
});
