import { test } from "node:test";
import assert from "node:assert/strict";
import { BestiaryFile, BestiaryIndex, inScope } from "../src/bestiary";

const parse = (s: string) => JSON.parse(s);

function block(obj: Record<string, unknown>): string {
  return "# Заметка\n\n```fuzion-statblock\n" + JSON.stringify(obj) + "\n```\n";
}

function fakeFile(path: string, text: string, mtime = 1, counter?: { n: number }, fm?: Record<string, unknown>): BestiaryFile {
  return {
    path,
    basename: path.split("/").pop()!.replace(/\.md$/, ""),
    mtime,
    read: async () => {
      if (counter) counter.n++;
      return text;
    },
    frontmatter: fm,
  };
}

test("inScope: пустая папка — всё хранилище, иначе только внутри папки", () => {
  assert.equal(inScope("a/b.md", ""), true);
  assert.equal(inScope("FUZION/Бестиарий/x.md", "FUZION/Бестиарий"), true);
  assert.equal(inScope("FUZION/Бестиарий/x.md", "/FUZION/Бестиарий/"), true);
  assert.equal(inScope("FUZION/Бестиарий2/x.md", "FUZION/Бестиарий"), false);
  assert.equal(inScope("other/x.md", "FUZION/Бестиарий"), false);
});

test("блоки fuzion-statblock находятся во всём хранилище при пустой папке", async () => {
  const idx = new BestiaryIndex(parse);
  const files = [
    fakeFile("FUZION/Бестиарий/Офицер.md", block({ name: "Российский офицер", hp: 20 })),
    fakeFile("Походы/Сцена.md", block({ name: "Гоблин", hp: 8 })),
    fakeFile("Заметки.md", "просто текст"),
  ];
  const map = await idx.scan(files, "");
  assert.ok(map.has("российский офицер"));
  assert.ok(map.has("гоблин"));
  assert.equal(map.size, 2);
});

test("при указанной папке берутся только юниты из неё", async () => {
  const idx = new BestiaryIndex(parse);
  const files = [
    fakeFile("FUZION/Бестиарий/Офицер.md", block({ name: "Офицер", hp: 20 })),
    fakeFile("Походы/Сцена.md", block({ name: "Гоблин", hp: 8 })),
  ];
  const map = await idx.scan(files, "FUZION/Бестиарий");
  assert.ok(map.has("офицер"));
  assert.equal(map.has("гоблин"), false);
});

test("без имени в блоке ключом служит имя заметки", async () => {
  const idx = new BestiaryIndex(parse);
  const map = await idx.scan([fakeFile("Лесной разбойник.md", block({ hp: 10 }))], "");
  assert.ok(map.has("лесной разбойник"));
});

test("кэш: неизменённая заметка не читается повторно, изменённая читается", async () => {
  const idx = new BestiaryIndex(parse);
  const c = { n: 0 };
  const files = [fakeFile("A/x.md", block({ name: "Х", hp: 5 }), 1, c)];
  await idx.scan(files, "");
  await idx.scan(files, "");
  assert.equal(c.n, 1);
  const changed = [fakeFile("A/x.md", block({ name: "Х", hp: 9 }), 2, c)];
  const map = await idx.scan(changed, "");
  assert.equal(c.n, 2);
  assert.equal(map.get("х")?.hp, 9);
});

test("старый формат: frontmatter fuzion-statblock: true тоже виден", async () => {
  const idx = new BestiaryIndex(parse);
  const f = fakeFile("Старый.md", "текст", 1, undefined, { "fuzion-statblock": true, name: "Старый юнит", hp: 7, position: {} });
  const map = await idx.scan([f], "");
  assert.equal(map.get("старый юнит")?.hp, 7);
  assert.equal(map.get("старый")?.hp, 7);
  assert.equal("position" in (map.get("старый юнит") ?? {}), false);
});

test("битый YAML в одном блоке не ломает остальные", async () => {
  const idx = new BestiaryIndex(parse);
  const text = "```fuzion-statblock\n{не json}\n```\n\n```fuzion-statblock\n" + JSON.stringify({ name: "Целый", hp: 3 }) + "\n```\n";
  const map = await idx.scan([fakeFile("Смешанный.md", text)], "");
  assert.ok(map.has("целый"));
});

test("удалённые файлы выпадают из кэша и поиска", async () => {
  const idx = new BestiaryIndex(parse);
  await idx.scan([fakeFile("A/x.md", block({ name: "Х", hp: 5 }))], "");
  const map = await idx.scan([], "");
  assert.equal(map.size, 0);
});
