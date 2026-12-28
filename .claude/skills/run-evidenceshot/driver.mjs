// 拡張機能を headless の Chrome for Testing へ実際に読み込み、代表操作を通して撮影する。
// 使い方（リポジトリ直下）: bun --no-env-file .claude/skills/run-evidenceshot/driver.mjs [出力先フォルダー]
// 外部通信は遮断し、127.0.0.1 の固定ページと fixture だけを使う。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

// ---- 設定 ----
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const NAME = "evidenceshot";
const EXT_DIR = REPO; // アイコン（Git 管理外）の生成が先に必要

// 保存先を専用プロファイルの中へ向ける（本人のダウンロードフォルダーへ書かない）
const downloadsOf = (profile) => path.join(profile, "downloads");
let downloadDir;
function prepareProfile(profile) {
  downloadDir = downloadsOf(profile);
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  fs.mkdirSync(downloadDir);
  fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({
    download: { default_directory: downloadDir, prompt_for_download: false },
  }));
}

// ---- 代表操作: ポップアップの撮影ボタンで表示領域を PNG に保存する（クリップボードへのコピーは切る） ----
async function operate({ browser, newPage, shot, openPopup }) {
  const session = await browser.target().createCDPSession();
  await session.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => new Response('<!doctype html><meta charset="utf-8"><title>fixture</title><body style="margin:0;background:#1d6fa5;color:#fff;font:48px sans-serif;padding:48px">EvidenceShot fixture',
      { headers: { "content-type": "text/html; charset=utf-8" } }),
  });
  try {
    const site = await newPage();
    await site.goto(`http://127.0.0.1:${server.port}/`);
    const popup = await openPopup(site);
    await popup.waitForSelector("#copy-to-clipboard:not([disabled])");
    // クリップボードは本人と共有されうるので、撮影前に必ずコピーを切る
    if (await popup.$eval("#copy-to-clipboard", (e) => e.checked)) await popup.$eval("#copy-to-clipboard", (e) => e.click());
    await popup.waitForFunction(async () => {
      const all = await chrome.storage.local.get(null);
      return JSON.stringify(all).includes('"copyToClipboard":false') || JSON.stringify(await chrome.storage.sync.get(null)).includes('"copyToClipboard":false');
    });
    await popup.waitForSelector("#capture-now:not([disabled])");
    await shot(popup, "popup");
    await popup.click("#capture-now");

    let saved;
    for (let i = 0; i < 100 && !saved; i++) {
      saved = fs.readdirSync(downloadDir, { recursive: true }).find((f) => String(f).endsWith(".png"));
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!saved) throw new Error("PNG が保存されませんでした");
    const png = fs.readFileSync(path.join(downloadDir, String(saved)));
    console.log(`保存: ${saved} ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`);
    const out = path.join(outDir, "evidenceshot.png");
    fs.writeFileSync(out, png);
    console.log(`保存画像の写し: ${out}`);
  } finally {
    server.stop(true);
  }
}

// ---- ここから下は共通 ----
const outDir = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), `run-${NAME}`));
fs.mkdirSync(outDir, { recursive: true });
const requireRepo = createRequire(path.join(REPO, "package.json"));
const requirePuppeteer = process.env.PUPPETEER_FROM
  ? createRequire(path.join(path.resolve(process.env.PUPPETEER_FROM), "package.json"))
  : requireRepo;
const mod = await import(pathToFileURL(requirePuppeteer.resolve("puppeteer")).href);
const puppeteer = mod.default ?? mod;

// Windows アカウントのロック防止: 起動前に Local State を書く（省かない）
const profile = fs.mkdtempSync(path.join(outDir, "profile-"));
fs.writeFileSync(path.join(profile, "Local State"), JSON.stringify({
  password_manager: { os_password_blank: false, os_password_last_changed: "9223372036854775000" },
}));
if (typeof prepareProfile === "function") prepareProfile(profile);

const errors = [];
const watch = (source, label) => {
  source.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    if (/ERR_NAME_NOT_RESOLVED/.test(text)) return; // 遮断した外部通信
    errors.push(`[${label}] ${text}`);
  });
  source.on("pageerror", (e) => errors.push(`[${label}] ${e.message}`));
  source.on("error", (e) => errors.push(`[${label}] ${e.message}`));
};

let browser;
try {
  browser = await puppeteer.launch({
    headless: true, pipe: true, enableExtensions: true, userDataDir: profile,
    args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--lang=en-US"],
  });
  console.log(`起動: ${await browser.version()} PID ${browser.process()?.pid}`);
  const installed = await browser.installExtension(EXT_DIR);
  const id = installed.id ?? installed;
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  console.log(`読み込み: 拡張 ID ${id} v${manifest.version}`);

  let worker;
  if (manifest.background?.service_worker) {
    const target = await browser.waitForTarget(
      (t) => t.type() === "service_worker" && t.url().startsWith(`chrome-extension://${id}/`), { timeout: 10000 });
    worker = await target.worker();
    watch(worker, "service_worker");
    console.log(`service worker: ${target.url()}`);
  }

  const newPage = async (label = "page") => {
    const page = await browser.newPage();
    watch(page, label);
    await page.setViewport({ width: 900, height: 700 });
    return page;
  };
  const shot = async (page, label) => {
    const file = path.join(outDir, `${label}.png`);
    await page.screenshot({ path: file });
    console.log(`撮影: ${file}`);
  };
  // ツールバーのアイコンを押す（activeTab が付き、ポップアップは実物が開く）
  const clickAction = async (page) => {
    await page.bringToFront();
    const session = await browser.target().createCDPSession();
    const pageSession = await page.createCDPSession();
    const { targetInfo } = await pageSession.send("Target.getTargetInfo");
    const { targetInfos } = await session.send("Target.getTargets", { filter: [{ type: "tab" }] });
    const tab = targetInfos.find((t) => t.url === targetInfo.url);
    if (!tab) throw new Error("タブの target が見つかりません");
    await session.send("Extensions.triggerAction", { id, targetId: tab.targetId });
    await session.detach();
    await pageSession.detach();
  };
  const openPopup = async (page) => {
    await clickAction(page);
    const target = await browser.waitForTarget(
      (t) => t.url().startsWith(`chrome-extension://${id}/`) && t.url().endsWith("popup.html"), { timeout: 10000 });
    const popup = await target.asPage();
    watch(popup, "popup");
    await popup.waitForFunction(() => document.readyState === "complete");
    return popup;
  };
  await operate({ browser, id, worker, newPage, shot, clickAction, openPopup });
} finally {
  await browser?.close(); // この driver が起動した Chrome だけが終了する
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
if (errors.length) {
  console.error(`コンソールエラー ${errors.length} 件:\n${errors.join("\n")}`);
  process.exit(1);
}
console.log("OK（コンソールエラーなし）");
