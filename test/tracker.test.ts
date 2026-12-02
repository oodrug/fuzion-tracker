import { test } from "node:test";
import assert from "node:assert/strict";
import { blankState, buildCombatants, normalizeState, syncState, EncounterState, TrackerHost } from "../src/tracker";
import { derive } from "../src/core";

const bestiary = new Map<string, Record<string, unknown>>([
  ["гоблин", { name: "Гоблин", stats: { BOD: 3, REF: 5, MOVE: 6 }, skills: { Fighting: 4 }, attacks: [{ name: "Меч", damage: "3d6 lethal" }] }],
]);
const host = {
  app: {},
  getBestiary: () => bestiary,
  getBestiaryList: () => [{ name: "Гоблин" }],
  getDefaultEdition: () => "generic",
} as unknown as TrackerHost;

test("buildCombatants: block entries, count expansion, duplicate numbering", () => {
  const spec = { name: "x", combatants: ["3: Гоблин", { name: "Гоблин", base: "Гоблин" }] };
  const st = normalizeState(undefined);
  const list = buildCombatants(spec, st, host);
  assert.equal(list.length, 4);
  assert.deepEqual(list.map((c) => c.label), ["Гоблин 1", "Гоблин 2", "Гоблин 3", "Гоблин 4"]);
  assert.deepEqual(list.map((c) => c.id), ["0.1", "0.2", "0.3", "1.1"]);
});

test("added via UI are appended, removed ids are filtered", () => {
  const st = normalizeState(undefined);
  st.added.push({ id: "aX", raw: { name: "Рыцарь", stats: { REF: 6 }, hits: 30 }, count: 2 });
  st.removed.push("0.2");
  const list = buildCombatants({ name: "x", combatants: ["3: Гоблин"] }, st, host);
  assert.deepEqual(list.map((c) => c.id), ["0.1", "0.3", "aX.1", "aX.2"]);
  assert.equal(list[2].sb.name, "Рыцарь");
  assert.equal(list[2].d.hits, 30);
  assert.equal(list[2].label, "Рыцарь 1");
});

test("syncState keeps turn order for existing participants and appends newcomers", () => {
  const st = normalizeState(undefined);
  const list = buildCombatants({ name: "x", combatants: ["2: Гоблин"] }, st, host);
  syncState(st, list);
  st.entries["0.2"].init = 15;
  st.entries["0.1"].init = 9;
  st.order = ["0.2", "0.1"];
  st.turn = 1;
  st.added.push({ id: "aN", raw: { name: "Новичок" }, count: 1 });
  const list2 = buildCombatants({ name: "x", combatants: ["2: Гоблин"] }, st, host);
  syncState(st, list2);
  assert.deepEqual(st.order, ["0.2", "0.1", "aN.1"]);
  assert.equal(st.entries["0.2"].init, 15);
});

test("old saved state without added/removed still works", () => {
  const old = { round: 2, turn: 0, order: ["0.1"], entries: { "0.1": { init: 4, hits: 1, stun: 0 } }, log: [] } as unknown as EncounterState;
  const st = normalizeState(old);
  assert.deepEqual(st.added, []);
  assert.deepEqual(st.removed, []);
  const list = buildCombatants({ name: "x", combatants: ["1: Гоблин"] }, st, host);
  syncState(st, list);
  assert.deepEqual(st.order, ["0.1"]);
  assert.equal(st.entries["0.1"].hits, 1);
});

import { findEncounterSource, summarizeEncounter } from "../src/tracker";

const encJson = (o: unknown) => JSON.stringify(o);

test("сводка для заметки: противники с числом, игроки отдельно", () => {
  const src = encJson({
    name: "Засада",
    combatants: ["3: Гоблин", { name: "Аэлин", pc: true }, { name: "Гарт", base: "Гоблин" }],
  });
  const s = summarizeEncounter(src);
  assert.equal(s.name, "Засада");
  assert.deepEqual(s.creatures, [
    { count: 3, name: "Гоблин" },
    { count: 1, name: "Гарт" },
  ]);
  assert.deepEqual(s.players, ["Аэлин"]);
});

test("поиск блока энкаунтера по имени в тексте заметки", () => {
  const a = encJson({ name: "Первый", combatants: [] });
  const b = encJson({ name: "Второй", combatants: ["1: Гоблин"] });
  const note = `# Бой\n\n\`\`\`fuzion-encounter\n${a}\n\`\`\`\n\nТекст\n\n\`\`\`fuzion-encounter\n${b}\n\`\`\`\n`;
  assert.equal(findEncounterSource(note, "Второй"), b);
  assert.equal(findEncounterSource(note, "Нет такого"), null);
});

import { addFromTable, rerollAll, startEncounter, tableEntriesOf } from "../src/tracker";
import { seededRng, Statblock } from "../src/core";

const emptyHost = {
  app: {},
  getBestiary: () => new Map(),
  getBestiaryList: () => [],
  getDefaultEdition: () => "generic",
} as unknown as TrackerHost;

/** Заглушка: DEX 4 у всех, имя берётся из записи. */
const resolveStub = (raw: Record<string, unknown>) =>
  ({ name: String(raw.name ?? raw.base), edition: "generic", stats: { DEX: 4, REF: 5 }, skills: {}, armor: 0, attacks: [] }) as unknown as Statblock;

const tableSrc = JSON.stringify({ name: "x", combatants: ["2: Гоблин", { name: "Аэлин", pc: true }] });
const emptyEnc = { name: "x", combatants: [] };

test("таблица из блока: записи с числом экземпляров", () => {
  const t = tableEntriesOf(tableSrc);
  assert.equal(t.length, 2);
  assert.equal(t[0].count, 2);
  assert.equal(String(t[1].raw.name), "Аэлин");
});

test("сброс и старт: старые участники уходят, таблица и партия получают инициативу", () => {
  const prev = { ...blankState(), added: [{ id: "old", raw: { name: "Старый" }, count: 1 }] };
  const next = startEncounter(prev, {
    tables: tableEntriesOf(tableSrc),
    resolve: resolveStub,
    rng: seededRng(3),
    party: { name: "Отряд", members: ["Лана", "аэлин", "Лана"] },
    withTable: true,
  });
  const list = buildCombatants(emptyEnc, next, emptyHost);
  const labels = list.map((c) => c.label);
  assert.deepEqual(labels, ["Гоблин 1", "Гоблин 2", "Аэлин", "Лана"]);
  assert.ok(list.every((c) => next.entries[c.id].init !== null));
  assert.equal(next.fromNote, false);
});

test("партия без таблицы: только её участники", () => {
  const next = startEncounter(blankState(), {
    tables: tableEntriesOf(tableSrc),
    resolve: resolveStub,
    rng: seededRng(3),
    party: { name: "Отряд", members: ["Лана"] },
    withTable: false,
  });
  assert.deepEqual(buildCombatants(emptyEnc, next, emptyHost).map((c) => c.label), ["Лана"]);
});

test("«+» из таблицы не трогает партию и не дублирует уже добавленных", () => {
  const party = startEncounter(blankState(), {
    tables: [],
    resolve: resolveStub,
    rng: seededRng(9),
    party: { name: "Отряд", members: ["Лана", "Тор"] },
    withTable: false,
  });
  const before = buildCombatants(emptyEnc, party, emptyHost);
  const partyInitBefore = before.map((c) => party.entries[c.id].init);

  addFromTable(party, before, { tables: tableEntriesOf(tableSrc), resolve: resolveStub, rng: seededRng(4) });
  const after = buildCombatants(emptyEnc, party, emptyHost);
  assert.deepEqual(after.map((c) => c.label).sort(), ["Аэлин", "Гоблин 1", "Гоблин 2", "Лана", "Тор"].sort());
  // Партия не тронута: её инициатива та же.
  for (const c of before) assert.equal(party.entries[c.id].init, partyInitBefore[before.indexOf(c)]);

  // Повторный «+» не создаёт дублей, а перебрасывает инициативу уже добавленных.
  addFromTable(party, after, { tables: tableEntriesOf(tableSrc), resolve: resolveStub, rng: seededRng(4) });
  assert.equal(buildCombatants(emptyEnc, party, emptyHost).length, 5);
});

test("переброс всем: инициатива = 1d10 + DEX", () => {
  const st = startEncounter(blankState(), {
    tables: [],
    resolve: resolveStub,
    rng: seededRng(1),
    party: { name: "Отряд", members: ["Лана", "Тор"] },
    withTable: false,
  });
  const list = buildCombatants(emptyEnc, st, emptyHost);
  rerollAll(st, list, () => 0);
  assert.ok(list.every((c) => st.entries[c.id].init === 1 + (c.sb.stats.DEX ?? 0)));
  rerollAll(st, list, () => 0.99);
  assert.ok(list.every((c) => st.entries[c.id].init === 10 + (c.sb.stats.DEX ?? 0)));
});

test("переброс в режиме 3d6 берёт боевую характеристику, модификатор и 3d6", () => {
  const st = startEncounter(blankState(), {
    tables: [],
    resolve: resolveStub,
    rng: () => 0.5,
    party: { name: "Отряд", members: ["Лана", "Тор"] },
    withTable: false,
    initiative: "3d6",
  });
  const list = buildCombatants(emptyEnc, st, emptyHost);
  rerollAll(st, list, () => 0.5, "3d6");
  // каждый d6 = 4 → 12 без натуральных 18/3
  assert.ok(list.length > 0);
  assert.ok(list.every((c) => st.entries[c.id].init === derive(c.sb).combat + c.sb.modifier + 12));
});
