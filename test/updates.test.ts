import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeRepo, parseVersion, isNewer, checkForUpdate, installRelease, DEFAULT_REPO,
  releasesFeedUrl, assetUrls, latestTagFromFeed, Fetcher, Writer, ReleaseAssets,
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

function fakeFetch(map: Record<string, { status: number; text: string }>): Fetcher {
  return async (url: string) => {
    const r = map[url];
    if (!r) throw new Error(`нет сети для ${url}`);
    return r;
  };
}

const FEED_URL = "https://github.com/alice/fuzion-tracker/releases.atom";
const entry = (tag: string) => `
  <entry>
    <id>tag:github.com,2008:Repository/1/${tag}</id>
    <link rel="alternate" type="text/html" href="https://github.com/alice/fuzion-tracker/releases/tag/${tag}"/>
    <title>${tag}</title>
  </entry>`;
const feedXml = (...tags: string[]) =>
  `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Release notes</title>${tags.map(entry).join("")}</feed>`;

test("releasesFeedUrl и assetUrls строят адреса без API", () => {
  assert.equal(releasesFeedUrl("alice/fuzion-tracker"), FEED_URL);
  assert.deepEqual(assetUrls("alice/fuzion-tracker", "v0.2.0"), {
    mainJs: "https://github.com/alice/fuzion-tracker/releases/download/v0.2.0/main.js",
    manifestJson: "https://github.com/alice/fuzion-tracker/releases/download/v0.2.0/manifest.json",
    stylesCss: "https://github.com/alice/fuzion-tracker/releases/download/v0.2.0/styles.css",
  });
});

test("latestTagFromFeed берёт первую запись (самый новый релиз)", () => {
  assert.equal(latestTagFromFeed(feedXml("v0.2.1", "v0.2.0", "v0.1.0")), "v0.2.1");
  assert.equal(latestTagFromFeed(feedXml()), null);
  assert.equal(latestTagFromFeed("<html>не лента</html>"), null);
  assert.equal(latestTagFromFeed(feedXml("v0.3.0%2Bbeta")), "v0.3.0+beta");
});

test("checkForUpdate: без репозитория, с неверным адресом", async () => {
  const f = fakeFetch({});
  assert.deepEqual(await checkForUpdate("", "0.1.0", f), { kind: "no-repo" });
  assert.deepEqual(await checkForUpdate("не репо", "0.1.0", f), { kind: "invalid-repo", value: "не репо" });
});

test("checkForUpdate: новой версии нет — current", async () => {
  const f = fakeFetch({ [FEED_URL]: { status: 200, text: feedXml("v0.1.0") } });
  assert.deepEqual(await checkForUpdate("alice/fuzion-tracker", "0.1.0", f), { kind: "current", version: "0.1.0", latest: "v0.1.0" });
});

test("checkForUpdate: есть новее — available с адресами файлов", async () => {
  const f = fakeFetch({ [FEED_URL]: { status: 200, text: feedXml("v0.2.0", "v0.1.0") } });
  const r = await checkForUpdate("https://github.com/alice/fuzion-tracker", "0.1.0", f);
  assert.equal(r.kind, "available");
  if (r.kind === "available") {
    assert.equal(r.latest, "v0.2.0");
    assert.equal(r.assets.mainJs, "https://github.com/alice/fuzion-tracker/releases/download/v0.2.0/main.js");
    assert.equal(r.url, "https://github.com/alice/fuzion-tracker/releases/tag/v0.2.0");
  }
});

test("checkForUpdate: ошибки — нет репозитория, нет релизов, лимит, сеть, мусорный тег", async () => {
  const cases: Array<[Record<string, { status: number; text: string }>, RegExp]> = [
    [{ [FEED_URL]: { status: 404, text: "" } }, /не найден/],
    [{ [FEED_URL]: { status: 429, text: "" } }, /ограничил/],
    [{ [FEED_URL]: { status: 403, text: "" } }, /ограничил/],
    [{ [FEED_URL]: { status: 500, text: "" } }, /кодом 500/],
    [{ [FEED_URL]: { status: 200, text: feedXml() } }, /нет релизов/],
    [{ [FEED_URL]: { status: 200, text: feedXml("nightly") } }, /не похож на версию/],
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
