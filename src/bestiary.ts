import { stripYamlTags } from "./core";

/** Минимум сведений о заметке, нужный для поиска юнитов. */
export interface BestiaryFile {
  /** Путь внутри хранилища, например «FUZION/Бестиарий/Офицер.md». */
  path: string;
  basename: string;
  mtime: number;
  /** Текст заметки. Вызывается только для файлов, изменившихся с прошлого поиска. */
  read: () => Promise<string>;
  /** Frontmatter из metadataCache (старый формат с fuzion-statblock: true). */
  frontmatter?: Record<string, unknown>;
}

export type Bestiary = Map<string, Record<string, unknown>>;

interface Item {
  keys: string[];
  data: Record<string, unknown>;
}

interface Cached {
  mtime: number;
  blocks: Item[];
}

/** Блок ```fuzion-statblock; захватывает YAML внутри. */
const BLOCK_RE = /^```fuzion-statblock[^\n]*\r?\n([\s\S]*?)\r?\n```[ \t]*\r?$/gm;

/** Входит ли файл в папку. Пустая папка — всё хранилище. */
export function inScope(path: string, folder: string): boolean {
  const f = folder.trim().replace(/^\.?\/+|\/+$/g, "");
  return f === "" || path.startsWith(f + "/");
}

/**
 * Поиск юнитов по заметкам. Заметки разбираются заново только если изменился mtime,
 * поэтому повторный поиск при каждом броске почти ничего не читает.
 */
export class BestiaryIndex {
  private cache = new Map<string, Cached>();

  constructor(private parse: (src: string) => unknown) {}

  async scan(files: BestiaryFile[], folder: string): Promise<Bestiary> {
    const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
    const alive = new Set(sorted.map((f) => f.path));
    for (const p of [...this.cache.keys()]) if (!alive.has(p)) this.cache.delete(p);

    const map: Bestiary = new Map();
    for (const file of sorted) {
      if (!inScope(file.path, folder)) continue;
      for (const item of await this.itemsOf(file)) {
        for (const k of item.keys) {
          const key = k.trim().toLowerCase();
          if (key && !map.has(key)) map.set(key, item.data);
        }
      }
    }
    return map;
  }

  private async itemsOf(file: BestiaryFile): Promise<Item[]> {
    const items: Item[] = [];
    if (file.frontmatter?.["fuzion-statblock"]) {
      const data = { ...file.frontmatter };
      delete data.position;
      items.push({ keys: [String(data.name ?? file.basename), file.basename], data });
    }
    items.push(...(await this.blocksOf(file)));
    return items;
  }

  private async blocksOf(file: BestiaryFile): Promise<Item[]> {
    const cached = this.cache.get(file.path);
    if (cached && cached.mtime === file.mtime) return cached.blocks;

    const blocks: Item[] = [];
    const text = await file.read();
    if (text.includes("fuzion-statblock")) {
      for (const m of text.matchAll(BLOCK_RE)) {
        try {
          const data = this.parse(stripYamlTags(m[1])) as Record<string, unknown> | null;
          if (!data || typeof data !== "object") continue;
          const keys = data.name ? [String(data.name)] : [file.basename];
          blocks.push({ keys, data: { ...data } });
        } catch {
          // Ошибочный YAML в одном блоке не должен ломать поиск остальных.
        }
      }
    }
    this.cache.set(file.path, { mtime: file.mtime, blocks });
    return blocks;
  }
}
