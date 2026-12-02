import { test } from "node:test";
import assert from "node:assert/strict";
import { formToBlock, Form } from "../src/addModal";
import { normalizeStatblock, derive } from "../src/core";

function emptyForm(): Form {
  return {
    source: "", edition: "generic", name: "", size: "", type: "", hp: "", stun: "",
    modifier: "", speed: "", languages: "", stats: {}, skills: [], armor: "", actions: [],
    talents: [], complications: [], notes: "", count: "1", pc: false, saveTemplate: false,
  };
}

test("пустая форма не выводит ни одного поля верхнего блока", () => {
  const block = formToBlock(emptyForm());
  assert.deepEqual(block, { edition: "generic" });
});

test("заполненная форма повторяет поля блока из примера в том же порядке", () => {
  const f: Form = {
    ...emptyForm(),
    name: "Российский офицер", size: "Средний", type: "Человек", hp: "20", stun: "20",
    modifier: "3", speed: "5 MOVE", languages: "Немецкий",
    stats: { INT: "4", WILL: "3", PRE: "3", REF: "5", DEX: "4", TECH: "3", STR: "3", CON: "3", BOD: "4", MOVE: "5" },
    skills: [
      { name: "Холодное оружие", level: "4" },
      { name: "Огнестрельное оружие", level: "4" },
      { name: "Уклонение", level: "3" },
      { name: "Внимательность", level: "3" },
      { name: "Общение", level: "3" },
    ],
    armor: "0",
    actions: [
      { name: "**Luger P08**", desc: "+7, ROF 2, дальность 15 м. Урон 3d6" },
      { name: "**Нож**", desc: "+6, дальность 1 м. Урон 1d6+4" },
      { name: "**В атаку!(1 Действие)**", desc: "Выбранный вами союзник может совершить еще одной действие" },
    ],
    talents: ["Командир"],
    complications: ["Фанатичный служака"],
    notes: "Пример полного заполнения. Значения подберите под свою кампанию.",
  };
  const block = formToBlock(f);
  assert.deepEqual(Object.keys(block), [
    "name", "size", "type", "edition", "hp", "stun", "modifier", "speed", "languages",
    "stats", "skills", "armor", "actions", "talents", "complications", "notes",
  ]);
  assert.deepEqual(block.stats, { INT: 4, WILL: 3, PRE: 3, REF: 5, DEX: 4, TECH: 3, STR: 3, CON: 3, BOD: 4, MOVE: 5 });

  // Из блока сразу получается карточка с правильной защитой
  const sb = normalizeStatblock(block);
  const d = derive(sb);
  assert.equal(d.pEV, 12); // Уклонение 3 + DEX 4 + 5
  assert.equal(d.pMD, 13); // Холодное оружие 4 + DEX 4 + 5
  assert.equal(d.hits, 20);
  assert.equal(sb.attacks.length, 2);
});

test("незаполненные характеристики и навыки не попадают в блок", () => {
  const f: Form = { ...emptyForm(), name: "Гарт", stats: { REF: "6", DEX: "" }, skills: [{ name: "", level: "2" }, { name: "Скрытность", level: "" }] };
  const block = formToBlock(f);
  assert.deepEqual(block.stats, { REF: 6 });
  assert.equal(block.skills, undefined);
});

test("шаблон из бестиария: только переопределения и base", () => {
  const f: Form = { ...emptyForm(), source: "Гоблин", name: "Гарт", hp: "25", armor: "2" };
  const block = formToBlock(f);
  assert.deepEqual(block, { name: "Гарт", base: "Гоблин", hp: 25, armor: 2 });
});

test("pc попадает в блок только когда отмечен", () => {
  assert.equal("pc" in formToBlock({ ...emptyForm(), name: "A" }), false);
  assert.equal(formToBlock({ ...emptyForm(), name: "A", pc: true }).pc, true);
});
