/**
 * Проверка и установка обновлений плагина из GitHub Releases.
 * Модуль не зависит от Obsidian: сетевой запрос и запись файлов передаются извне.
 */

export const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"] as const;

/** Репозиторий для обновлений по умолчанию. */
export const DEFAULT_REPO = "oodrug/fuzion-tracker";

/** Ответ сети: статус и текст. Для Obsidian — requestUrl({ url, throw: false }). */
export type Fetcher = (url: string) => Promise<{ status: number; text: string }>;

/** Запись файла в папку плагина. Для Obsidian — app.vault.adapter.write. */
export type Writer = (path: string, content: string) => Promise<void>;

export interface ReleaseAssets {
  mainJs: string;
  manifestJson: string;
  stylesCss?: string;
}

export type UpdateCheck =
  | { kind: "no-repo" }
  | { kind: "invalid-repo"; value: string }
  | { kind: "error"; message: string }
  | { kind: "current"; version: string; latest: string }
  | { kind: "available"; version: string; latest: string; url: string; assets: ReleaseAssets };

/**
 * Приводит ввод к виду owner/repo.
 * Принимает «owner/repo», «github.com/owner/repo», «https://github.com/owner/repo(.git)».
 */
export function normalizeRepo(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  s = s.replace(/^https?:\/\//i, "").replace(/^(www\.)?github\.com\//i, "");
  s = s.replace(/\/+$/, "").replace(/\.git$/i, "");
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(s) ? s : null;
}

/** Разбор версии «v0.2.1» или «0.2.1» в числа. Null, если формат не распознан. */
export function parseVersion(v: string): number[] | null {
  const m = /^v?(\d+(?:\.\d+)*)$/.exec(v.trim());
  return m ? m[1].split(".").map((n) => Number(n)) : null;
}

/** true, если remote новее local. Неразборчивые версии считаются не новее. */
export function isNewer(remote: string, local: string): boolean {
  const a = parseVersion(remote);
  const b = parseVersion(local);
  if (!a || !b) return false;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** Лента релизов GitHub. Открывается без API, поэтому не упирается в лимит запросов API. */
export function releasesFeedUrl(repo: string): string {
  return `https://github.com/${repo}/releases.atom`;
}

/** Адреса файлов релиза по стандартному шаблону GitHub: /releases/download/<tag>/<файл>. */
export function assetUrls(repo: string, tag: string): ReleaseAssets {
  const base = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;
  return { mainJs: `${base}/main.js`, manifestJson: `${base}/manifest.json`, stylesCss: `${base}/styles.css` };
}

/**
 * Тег самого нового релиза из ленты Atom (первая запись).
 * Null, если записей нет или ссылка на тег не найдена.
 */
export function latestTagFromFeed(xml: string): string | null {
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(xml);
  if (!entry) return null;
  const href = /<link[^>]*href="[^"]*\/releases\/tag\/([^"]+)"/.exec(entry[1]);
  if (!href) return null;
  try {
    return decodeURIComponent(href[1]).trim();
  } catch {
    return null;
  }
}

/** Проверяет последний релиз репозитория и сравнивает его с локальной версией. */
export async function checkForUpdate(
  repoInput: string,
  localVersion: string,
  fetcher: Fetcher,
): Promise<UpdateCheck> {
  if (!repoInput.trim()) return { kind: "no-repo" };
  const repo = normalizeRepo(repoInput);
  if (!repo) return { kind: "invalid-repo", value: repoInput.trim() };

  let res: { status: number; text: string };
  try {
    res = await fetcher(releasesFeedUrl(repo));
  } catch (e) {
    return { kind: "error", message: `Нет связи с GitHub: ${(e as Error).message}` };
  }
  if (res.status === 404) return { kind: "error", message: "Репозиторий не найден. Проверьте адрес; он должен быть публичным." };
  if (res.status === 429 || res.status === 403) return { kind: "error", message: "GitHub временно ограничил запросы. Попробуйте позже." };
  if (res.status !== 200) return { kind: "error", message: `GitHub ответил кодом ${res.status}.` };

  const latest = latestTagFromFeed(res.text);
  if (!latest) return { kind: "error", message: "В репозитории ещё нет релизов." };
  if (!parseVersion(latest)) return { kind: "error", message: `Тег релиза «${latest}» не похож на версию.` };

  if (!isNewer(latest, localVersion)) return { kind: "current", version: localVersion, latest };

  return {
    kind: "available",
    version: localVersion,
    latest,
    url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(latest)}`,
    assets: assetUrls(repo, latest),
  };
}

/**
 * Скачивает файлы релиза и только после проверки записывает их в папку плагина.
 * Отказывает, если в manifest.json другой id или main.js пустой.
 */
export async function installRelease(
  assets: ReleaseAssets,
  pluginId: string,
  dir: string,
  fetcher: Fetcher,
  writer: Writer,
): Promise<string[]> {
  const load = async (url: string): Promise<string> => {
    const r = await fetcher(url);
    if (r.status !== 200) throw new Error(`Не удалось скачать ${url} (код ${r.status})`);
    return r.text;
  };
  const mainJs = await load(assets.mainJs);
  const manifestJson = await load(assets.manifestJson);
  const stylesCss = assets.stylesCss ? await load(assets.stylesCss) : undefined;

  let manifest: { id?: unknown };
  try {
    manifest = JSON.parse(manifestJson) as { id?: unknown };
  } catch {
    throw new Error("manifest.json из релиза не читается");
  }
  if (manifest.id !== pluginId) throw new Error(`id в релизе («${String(manifest.id)}») не совпадает с «${pluginId}»`);
  if (mainJs.trim().length === 0) throw new Error("main.js из релиза пустой");

  const written: string[] = [];
  await writer(`${dir}/main.js`, mainJs);
  written.push("main.js");
  await writer(`${dir}/manifest.json`, manifestJson);
  written.push("manifest.json");
  if (stylesCss !== undefined) {
    await writer(`${dir}/styles.css`, stylesCss);
    written.push("styles.css");
  }
  return written;
}
