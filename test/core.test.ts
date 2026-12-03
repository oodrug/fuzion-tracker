import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeStatblock, derive, parseDamage, roll3d6, resolveAttack, resolveRaw,
  mergeRaw, healthStatus, seededRng, Rng, skillCheck,
  stripYamlTags, rollInitiative, actionToAttack, skillLevel,
  derivedWithConditions, DEFAULT_CONDITIONS, dexPenalty, rollInitiativeFor,
} from "../src/core";

const goblinRaw = {
  name: "Гоблин",
  stats: { INT: 3, WILL: 2, PRE: 2, REF: 5, DEX: 4, TECH: 3, STR: 3, CON: 3, BOD: 3, MOVE: 6 },
  skills: { Fighting: 4, Evasion: 3 },
  armor: 1,
  attacks: [{ name: "Меч", skill: "Fighting", damage: "3d6 lethal" }],
};

test("parseDamage", () => {
  assert.deepEqual(parseDamage("3d6 lethal"), { dc: 3, lethal: true });
  assert.deepEqual(parseDamage("2"), { dc: 2, lethal: false });
  assert.deepEqual(parseDamage("4d6 stun"), { dc: 4, lethal: false });
});

test("derived stats generic: Hits/Stun = BOD*5, StunDef = CON*2, DV = REF+Evasion+10", () => {
  const sb = normalizeStatblock(goblinRaw);
  const d = derive(sb);
  assert.equal(d.hits, 15);
  assert.equal(d.stun, 15);
  assert.equal(d.stunDefense, 6);
  assert.equal(d.recovery, 6);
  // pEV = Уклонение(Evasion 3) + DEX(4) + 5; pMD = Холодное оружие(Fighting 4) + DEX(4) + 5
  assert.equal(d.pEV, 12);
  assert.equal(d.pMD, 13);
});

test("derived stats instant: HP = 5*Physical", () => {
  const sb = normalizeStatblock({ edition: "instant", stats: { MENTAL: 4, COMBAT: 6, PHYSICAL: 5, MOVE: 8 } });
  const d = derive(sb);
  assert.equal(d.hits, 25);
  // Instant: вместо DEX берётся COMBAT (6): pEV = 0 + 6 + 5, pMD = 0 + 6 + 5
  assert.equal(d.pEV, 11);
  assert.equal(d.pMD, 11);
});

test("hits override: stun follows hits unless set explicitly", () => {
  const d = derive(normalizeStatblock({ ...goblinRaw, hits: 40 }));
  assert.equal(d.hits, 40);
  assert.equal(d.stun, 40);
  const d2 = derive(normalizeStatblock({ ...goblinRaw, hits: 40, stun: 22 }));
  assert.equal(d2.stun, 22);
});

test("3d6: natural 18 adds 2d6, all ones subtracts 2d6", () => {
  const seq = (vals: number[]): Rng => {
    let i = 0;
    return () => ((vals[i++] - 1) + 0.5) / 6; // d6 -> vals
  };
  const r18 = roll3d6(seq([6, 6, 6, 4, 5]));
  assert.equal(r18.base, 18);
  assert.equal(r18.bonus, 9);
  assert.equal(r18.total, 27);
  const r3 = roll3d6(seq([1, 1, 1, 2, 3]));
  assert.equal(r3.base, 3);
  assert.equal(r3.bonus, -5);
  assert.equal(r3.total, -2);
  const rn = roll3d6(seq([2, 3, 4]));
  assert.equal(rn.total, 9);
  assert.equal(rn.extra, undefined);
});

test("skillCheck success threshold", () => {
  const rng = seededRng(1);
  const r = skillCheck(5, 3, 10, rng);
  assert.equal(r.actionTotal, r.stat + r.skill + r.roll.total);
  assert.equal(r.success, r.actionTotal >= 10);
});

test("resolveAttack: miss vs hit, lethal uses armor, stun uses StunDef", () => {
  const attacker = normalizeStatblock(goblinRaw);
  const target = normalizeStatblock({ ...goblinRaw, name: "Цель", armor: 2 });
  const dTarget = derive(target);
  // Попадание гарантируем: большой AV через сильный навык
  const strong = normalizeStatblock({ ...goblinRaw, skills: { Fighting: 50 } });
  const res = resolveAttack(strong, strong.attacks[0], dTarget, target.armor, seededRng(7));
  assert.equal(res.hit, true);
  assert.equal(res.defense, 2);
  assert.equal(res.damage, Math.max(0, res.rawDamage - 2));
  assert.equal(res.damageType, "lethal");

  const stunAtk = normalizeStatblock({ ...goblinRaw, skills: { Fighting: 50 }, attacks: [{ name: "Кулак", damage: "2d6 stun" }] });
  const r2 = resolveAttack(stunAtk, stunAtk.attacks[0], dTarget, 0, seededRng(9));
  assert.equal(r2.defense, dTarget.stunDefense);
  assert.equal(r2.damageType, "stun");

  const weak = normalizeStatblock({ ...goblinRaw, stats: { ...goblinRaw.stats, REF: 1 }, skills: { Fighting: 0 } });
  const miss = resolveAttack(weak, weak.attacks[0], derive(normalizeStatblock({ ...goblinRaw, stats: { ...goblinRaw.stats, REF: 10 }, skills: { Evasion: 10 } })), 0, seededRng(3));
  assert.equal(miss.hit, miss.attackValue > miss.defenseDV);
});

test("mergeRaw: stats and skills merge element-wise", () => {
  const m = mergeRaw(goblinRaw, { name: "Гарт", stats: { REF: 7 }, base: "Гоблин" });
  const sb = normalizeStatblock(m);
  assert.equal(sb.name, "Гарт");
  assert.equal(sb.stats.REF, 7);
  assert.equal(sb.stats.BOD, 3);
  assert.equal(sb.skills.Fighting, 4);
  assert.equal("base" in m, false);
});

test("resolveRaw finds template in bestiary and applies overrides", () => {
  const bestiary = new Map([["гоблин", goblinRaw as Record<string, unknown>]]);
  const r = resolveRaw({ base: "Гоблин", name: "Гоблин-командир", hits: 30 }, bestiary, "generic");
  assert.equal(r.found, true);
  assert.equal(r.sb.name, "Гоблин-командир");
  assert.equal(r.sb.hits, 30);
  assert.equal(r.sb.stats.REF, 5);
  const miss = resolveRaw({ name: "Дракон" }, bestiary, "generic");
  assert.equal(miss.found, false);
});

test("healthStatus thresholds", () => {
  const d = derive(normalizeStatblock(goblinRaw)); // hits 15, stun 15
  assert.equal(healthStatus(d, { hitsDamage: 0, stunDamage: 0 }), "ok");
  assert.equal(healthStatus(d, { hitsDamage: 0, stunDamage: 15 }), "stunned");
  assert.equal(healthStatus(d, { hitsDamage: 12, stunDamage: 0 }), "critical");
  assert.equal(healthStatus(d, { hitsDamage: 15, stunDamage: 0 }), "dead");
});

test("stripYamlTags removes !!int from fantasy-statblock style fields", () => {
  const src = '"ac": !!int "11/11(0)"\n"hp": !!int "20"\n  - "desc": !!int 5';
  const out = stripYamlTags(src);
  assert.equal(out.includes("!!"), false);
  assert.ok(out.includes('"hp": "20"'));
});

const officer = {
  name: "**Российский офицер**",
  size: "Средний",
  type: "Человек",
  ac: "11/11(0)",
  hp: "20",
  hit_dice: "-",
  modifier: "3",
  stats: null,
  speed: "5 MOVE",
  languages: "Немецки",
  actions: [
    { desc: "+7, ROF 2, дальность 15 м. Урон 3d6", name: "**Luger P08**" },
    { desc: "+6, дальность 1 м. Урон 1d6+4", name: "**Нож**" },
    { desc: "Выбранный вами союзник может совершить еще одной действие", name: "**В атаку!(1 Действие)**" },
  ],
};

test("fantasy-statblock format: fields map to FUZION card", () => {
  const sb = normalizeStatblock(officer);
  assert.equal(sb.name, "Российский офицер");
  assert.equal(sb.size, "Средний");
  assert.equal(sb.type, "Человек");
  assert.equal(sb.speed, "5 MOVE");
  assert.equal(sb.languages, "Немецки");
  assert.equal(sb.modifier, 3);
  assert.equal(sb.stats.MOVE, 5);
  const d = derive(sb);
  assert.equal(d.hits, 20);
  assert.equal(d.stun, 20);
  assert.equal(sb.actions.length, 3);
  assert.equal(sb.actions[0].name, "Luger P08");
});

test("text actions with damage become rollable attacks", () => {
  const sb = normalizeStatblock(officer);
  assert.equal(sb.attacks.length, 2);
  const luger = sb.attacks[0];
  assert.equal(luger.bonus, 7);
  assert.equal(luger.dc, 3);
  assert.equal(luger.lethal, true);
  assert.equal(luger.fromAction, true);
  const knife = sb.attacks[1];
  assert.equal(knife.bonus, 6);
  assert.equal(knife.dc, 1);
  assert.equal(knife.flat, 4);
  assert.equal(actionToAttack("x", "Выбранный союзник может"), null);
});

test("skills: Russian names and English FUZION aliases resolve to the same level", () => {
  assert.equal(skillLevel({ "Холодное оружие": 4 }, "Fighting"), 4);
  assert.equal(skillLevel({ Fighting: 2 }, "Холодное оружие"), 2);
  assert.equal(skillLevel({ Уклонение: 5 }, "Evasion"), 5);
  assert.equal(skillLevel({}, "Выживание"), 0);
  assert.equal(skillLevel({ Выживание: 3 }, "Выживание"), 3);
});

test("custom Russian skill is used in an attack and in pMD", () => {
  const sb = normalizeStatblock({
    name: "Охотник",
    stats: { REF: 4, DEX: 6 },
    skills: { "Холодное оружие": 5, "Следопыт": 4 },
    attacks: [{ name: "Копьё", skill: "Холодное оружие", damage: "2d6 lethal" }],
  });
  assert.equal(derive(sb).pMD, 5 + 6 + 5);
  const res = resolveAttack(sb, sb.attacks[0], derive(sb), 0, seededRng(4));
  assert.equal(res.attackValue, 4 + 5 + res.roll.total);
});

test("ranged attacks are defended by pEV, melee by pMD", () => {
  const sb = normalizeStatblock(officer);
  const target = normalizeStatblock({ name: "Цель", stats: { DEX: 2 }, skills: { Уклонение: 1, "Холодное оружие": 6 } });
  const dTarget = derive(target);
  const luger = resolveAttack(sb, sb.attacks[0], dTarget, 0, seededRng(2));
  assert.equal(luger.defenseName, "pEV");
  assert.equal(luger.defenseDV, dTarget.pEV);
  const knife = resolveAttack(sb, sb.attacks[1], dTarget, 0, seededRng(2));
  assert.equal(knife.defenseName, "pMD");
  assert.equal(knife.defenseDV, dTarget.pMD);
});

test("resolveAttack uses the text bonus as AV", () => {
  const sb = normalizeStatblock(officer);
  const target = normalizeStatblock({ name: "Цель", stats: { REF: 3, BOD: 3 } });
  const res = resolveAttack(sb, sb.attacks[0], derive(target), 0, seededRng(11));
  assert.equal(res.attackValue, 7 + res.roll.total);
});

test("initiative is 1d10 + DEX, the statblock modifier is not added", () => {
  const sb = normalizeStatblock({ name: "A", stats: { DEX: 4, REF: 9 }, modifier: 7 });
  assert.equal(rollInitiative(sb, () => 0), 1 + 4);
  assert.equal(rollInitiative(sb, () => 0.99), 10 + 4);
});

test("initiative in Instant uses COMBAT as DEX", () => {
  const sb = normalizeStatblock({ name: "A", edition: "instant", stats: { COMBAT: 3 } });
  assert.equal(rollInitiative(sb, () => 0.5), 6 + 3);
});

test("conditions: stunned lowers pEV and pMD by DEX penalty, other values stay", () => {
  const sb = normalizeStatblock({ name: "A", stats: { DEX: 4, REF: 5, CON: 3, BOD: 4 }, skills: { "Уклонение": 3, "Холодное оружие": 4 } });
  const base = derive(sb);
  const stunned = derivedWithConditions(sb, DEFAULT_CONDITIONS, ["stunned"]);
  assert.equal(base.pEV, 3 + 4 + 5);
  assert.equal(stunned.pEV, base.pEV - 5);
  assert.equal(stunned.pMD, base.pMD - 5);
  assert.equal(stunned.hits, base.hits);
  assert.equal(stunned.combat, base.combat);
  assert.equal(derivedWithConditions(sb, DEFAULT_CONDITIONS, ["prone"]).pEV, base.pEV);
});

test("conditions: penalties add up and unknown ids are ignored", () => {
  const defs = [
    { id: "a", name: "A", dexPenalty: -2 },
    { id: "b", name: "B", dexPenalty: -3 },
  ];
  assert.equal(dexPenalty(defs, ["a", "b", "zzz"]), -5);
  assert.equal(dexPenalty(defs, []), 0);
});

test("навык с базовой характеристикой в скобках находится по имени и по английскому имени", () => {
  assert.equal(skillLevel({ "Уклонение (DEX)": 3 }, "Уклонение"), 3);
  assert.equal(skillLevel({ "Холодное оружие (REF)": 4 }, "Холодное оружие"), 4);
  assert.equal(skillLevel({ "Холодное оружие (REF)": 4 }, "Fighting"), 4);
  assert.equal(skillLevel({ "Холодное оружие (REF)": 4 }, "Огнестрельное оружие"), 0);
  assert.equal(skillLevel({ "Выживание (INT)": 2 }, "Выживание (INT)"), 2);
});

test("pEV и pMD учитывают навыки со скобками: Уклонение (DEX) и Холодное оружие (REF)", () => {
  const sb = normalizeStatblock({
    name: "Проверка",
    stats: { INT: 3, WILL: 4, PRE: 3, REF: 3, DEX: 3, TECH: 3, STR: 4, CON: 4, BOD: 4, MOVE: 5 },
    skills: { "Уклонение (DEX)": 3, "Холодное оружие (REF)": 3 },
  });
  const d = derive(sb);
  assert.equal(d.pEV, 3 + 3 + 5);
  assert.equal(d.pMD, 3 + 3 + 5);
});

test("инициатива 3d6: боевая характеристика + модификатор юнита + 3d6", () => {
  const sb = normalizeStatblock({
    name: "Тест",
    stats: { INT: 3, WILL: 3, PRE: 3, REF: 5, DEX: 4, TECH: 3, STR: 3, CON: 3, BOD: 3, MOVE: 5 },
    modifier: 3,
  });
  // каждый d6 = 4 → 12, без натуральных 18 и 3: REF 5 + модификатор 3 + 12
  assert.equal(rollInitiative(sb, () => 0.5, "3d6"), 5 + 3 + 12);
  // все единицы → 3 − 2d6 (1+1) = 1: REF 5 + модификатор 3 + 1
  assert.equal(rollInitiative(sb, () => 0, "3d6"), 5 + 3 + 1);
  // режим по умолчанию остаётся 1d10 + DEX
  assert.equal(rollInitiative(sb, () => 0, "1d10"), 1 + 4);
});

const sbNamed = (name: string, dex: number) =>
  normalizeStatblock({ name, stats: { REF: 5, DEX: dex, MOVE: 5 } });

test("группировка «each»: каждый участник бросает отдельно", () => {
  const seq = [0.0, 0.5, 0.9];
  let i = 0;
  const rng = () => seq[i++ % seq.length];
  const items = [
    { id: "g1", sb: sbNamed("Гоблин", 4) },
    { id: "g2", sb: sbNamed("Гоблин", 4) },
    { id: "w1", sb: sbNamed("Волк", 4) },
  ];
  const r = rollInitiativeFor(items, rng, "1d10", "each");
  assert.equal(i, 3);
  assert.notEqual(r.get("g1"), r.get("g2"));
});

test("группировка «group»: одинаковые имена — один бросок, разные имена — свой", () => {
  let n = 0;
  const seq = [0.0, 0.5, 0.9];
  const rng = () => seq[n++ % seq.length];
  const items = [
    { id: "g1", sb: sbNamed("Гоблин", 4) },
    { id: "g2", sb: sbNamed("гоблин", 4) },
    { id: "g3", sb: sbNamed("Гоблин", 4) },
    { id: "w1", sb: sbNamed("Волк", 4) },
  ];
  const r = rollInitiativeFor(items, rng, "1d10", "group");
  assert.equal(n, 2, "два броска: гоблины и волк");
  assert.equal(r.get("g1"), r.get("g2"));
  assert.equal(r.get("g2"), r.get("g3"));
  assert.notEqual(r.get("g1"), r.get("w1"));
});
