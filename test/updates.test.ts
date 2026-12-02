import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeRepo, parseVersion, isNewer, pickAssets, checkForUpdate, installRelease, DEFAULT_REPO,
  Fetcher, Writer, ReleaseAssets,
} from "../src/updates";

test("normalizeRepo принимает owner/repo, ссылки и .git", () => {
  assert.equal(normalizeRepo("alice/fuzion-tracker"), "alice/fuzion-tracker");
  assert.equal(normalizeRepo("https://github.com/alice/fuzion-tracker"), "alice/fuzion-tracker");
  assert.equal(normalizeRepo("github.com/alice/fuzion-tracker.git/"), "alice/fuzion-tracker");
  assert.equal(normalizeRepo("  alice/fuzion-tracker  "), "alice/fuzion-tracker");
  assert.equal(normalizeRepo(""), null);
  assert.equal(normalizeRepo("alice"), null);
  assert.equal(normalizeRepo("a b/c"), null);
});

test("parseVersion и isNewer сравнивают версии по числам, а не по строкам", () => {
  assert.deepEqual(parseVersion("v0.2.10"), [0, 2, 10]);
  assert.equal(parseVersion("latest"), null);
  assert.equal(isNewer("v0.2.0", "0.1.0"), true);
  assert.equal(isNewer("0.10.0", "0.9.0"), true);   // не строковое сравнение
  assert.equal(isNewer("0.1.0", "0.1.0"), false);
  assert.equal(isNewer("0.1.0", "0.2.0"), false);
  assert.equal(isNewer("0.1", "0.1.0"), false);
  assert.equal(isNewer("0.1.1", "0.1"), true);
  assert.equal(isNewer("abc", "0.1.0"), false);
});

test("pickAssets берёт main.js и manifest.json, styles.css необязателен", () => {
  const a = pickAssets([
    { name: "main.js", browser_download_url: "https://x/main.js" },
    { name: "manifest.json", browser_download_url: "https://x/manifest.json" },
    { name: "styles.css", browser_download_url: "https://x/styles.css" },
    { name: "other.zip", browser_download_url: "https://x/other.zip" },
  ]);
  assert.deepEqual(a, { mainJs: "https://x/main.js", manifestJson: "https://x/manifest.json", stylesCss: "https://x/styles.css" });
  assert.deepEqual(
    pickAssets([{ name: "main.js", browser_download_url: "m" }, { name: "manifest.json", browser_download_url: "f" }]),
    { mainJs: "m", manifestJson: "f" },
  );
  assert.equal(pickAssets([{ name: "main.js", browser_download_url: "m" }]), null);
  assert.equal(pickAssets(undefined), null);
});

function fakeFetch(map: Record<string, { status: number; text: string }>): Fetcher {
  return async (url: string) => {
    const r = map[url];
    if (!r) throw new Error(`нет сети для ${url}`);
    return r;
  };
}

const RELEASE_URL = "https://api.github.com/repos/alice/fuzion-tracker/releases/latest";
const releaseJson = (tag: string, withAssets = true) =>
  JSON.stringify({
    tag_name: tag,
    html_url: `https://github.com/alice/fuzion-tracker/releases/tag/${tag}`,
    assets: withAssets
      ? [
          { name: "main.js", browser_download_url: "https://dl/main.js" },
          { name: "manifest.json", browser_download_url: "https://dl/manifest.json" },
          { name: "styles.css", browser_download_url: "https://dl/styles.css" },
        ]
      : [],
  });

test("checkForUpdate: без репозитория, с неверным адресом", async () => {
  const f = fakeFetch({});
  assert.deepEqual(await checkForUpdate("", "0.1.0", f), { kind: "no-repo" });
  assert.deepEqual(await checkForUpdate("не репо", "0.1.0", f), { kind: "invalid-repo", value: "не репо" });
});

test("checkForUpdate: новой версии нет — current", async () => {
  const f = fakeFetch({ [RELEASE_URL]: { status: 200, text: releaseJson("v0.1.0") } });
  const r = await checkForUpdate("alice/fuzion-tracker", "0.1.0", f);
  assert.deepEqual(r, { kind: "current", version: "0.1.0", latest: "v0.1.0" });
});

test("checkForUpdate: есть новее — available с файлами релиза", async () => {
  const f = fakeFetch({ [RELEASE_URL]: { status: 200, text: releaseJson("v0.2.0") } });
  const r = await checkForUpdate("https://github.com/alice/fuzion-tracker", "0.1.0", f);
  assert.equal(r.kind, "available");
  if (r.kind === "available") {
    assert.equal(r.latest, "v0.2.0");
    assert.equal(r.assets.mainJs, "https://dl/main.js");
    assert.equal(r.url, "https://github.com/alice/fuzion-tracker/releases/tag/v0.2.0");
  }
});

test("checkForUpdate: ошибки сети, 404, лимит, битый JSON, нет файлов", async () => {
  const cases: Array<[Record<string, { status: number; text: string }>, RegExp]> = [
    [{ [RELEASE_URL]: { status: 404, text: "" } }, /нет релизов/],
    [{ [RELEASE_URL]: { status: 403, text: "" } }, /ограничил/],
    [{ [RELEASE_URL]: { status: 500, text: "" } }, /кодом 500/],
    [{ [RELEASE_URL]: { status: 200, text: "{не json" } }, /не удалось разобрать/i],
    [{ [RELEASE_URL]: { status: 200, text: releaseJson("nightly") } }, /не похож на версию/],
    [{ [RELEASE_URL]: { status: 200, text: releaseJson("v0.3.0", false) } }, /нет main\.js или manifest\.json/],
  ];
  for (const [map, re] of cases) {
    const r = await checkForUpdate("alice/fuzion-tracker", "0.1.0", fakeFetch(map));
    assert.equal(r.kind, "error");
    if (r.kind === "error") assert.match(r.message, re);
  }
  const offline = await checkForUpdate("alice/fuzion-tracker", "0.1.0", fakeFetch({}));
  assert.equal(offline.kind, "error");
  if (offline.kind === "error") assert.match(offline.message, /Нет связи/);
});

const ASSETS: ReleaseAssets = { mainJs: "https://dl/main.js", manifestJson: "https://dl/manifest.json", stylesCss: "https://dl/styles.css" };

test("installRelease записывает три файла после проверки id", async () => {
  const files: Record<string, string> = {};
  const writer: Writer = async (p, c) => { files[p] = c; };
  const f = fakeFetch({
    "https://dl/main.js": { status: 200, text: "console.log(1)" },
    "https://dl/manifest.json": { status: 200, text: JSON.stringify({ id: "fuzion-tracker", version: "0.2.0" }) },
    "https://dl/styles.css": { status: 200, text: ".a{}" },
  });
  const written = await installRelease(ASSETS, "fuzion-tracker", ".obsidian/plugins/fuzion-tracker", f, writer);
  assert.deepEqual(written, ["main.js", "manifest.json", "styles.css"]);
  assert.equal(files[".obsidian/plugins/fuzion-tracker/main.js"], "console.log(1)");
  assert.equal(files[".obsidian/plugins/fuzion-tracker/styles.css"], ".a{}");
});

test("installRelease не пишет ничего, если id чужой, JSON битый или main.js пустой", async () => {
  const cases: Array<[string, string, RegExp]> = [
    ["console.log(1)", JSON.stringify({ id: "other-plugin" }), /не совпадает/],
    ["console.log(1)", "{плохой", /не читается/],
    ["   ", JSON.stringify({ id: "fuzion-tracker" }), /пустой/],
  ];
  for (const [main, manifest, re] of cases) {
    const writes: string[] = [];
    const writer: Writer = async (p) => { writes.push(p); };
    const f = fakeFetch({
      "https://dl/main.js": { status: 200, text: main },
      "https://dl/manifest.json": { status: 200, text: manifest },
      "https://dl/styles.css": { status: 200, text: "" },
    });
    await assert.rejects(installRelease(ASSETS, "fuzion-tracker", "dir", f, writer), re);
    assert.deepEqual(writes, []);
  }
});

test("installRelease: при ошибке загрузки файла ничего не записывается", async () => {
  const writes: string[] = [];
  const writer: Writer = async (p) => { writes.push(p); };
  const f = fakeFetch({
    "https://dl/main.js": { status: 200, text: "x" },
    "https://dl/manifest.json": { status: 404, text: "" },
  });
  await assert.rejects(installRelease(ASSETS, "fuzion-tracker", "dir", f, writer), /не удалось скачать|404/i);
  assert.deepEqual(writes, []);
});

test("репозиторий по умолчанию — oodrug/fuzion-tracker и проходит проверку", () => {
  assert.equal(DEFAULT_REPO, "oodrug/fuzion-tracker");
  assert.equal(normalizeRepo(DEFAULT_REPO), DEFAULT_REPO);
});
