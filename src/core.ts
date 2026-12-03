// Чистая игровая логика FUZION (без зависимостей от Obsidian) — легко тестируется.

export type Edition = "generic" | "instant";

/** Таблица сложностей для неоппозированных проверок (Generic FUZION). */
export const DIFFICULTY_TABLE: ReadonlyArray<{ label: string; dv: number }> = [
  { label: "Вызов (Challenged)", dv: 10 },
  { label: "Обычно (Everyday)", dv: 14 },
  { label: "Компетентно (Competent)", dv: 18 },
  { label: "Исключительно (Exceptional)", dv: 22 },
  { label: "Невероятно (Incredible)", dv: 26 },
  { label: "Легендарно (Legendary)", dv: 30 },
  { label: "Сверхгеройски (Superheroic)", dv: 34 },
];

export interface CharacteristicDef {
  key: string;
  label: string;
  group: string;
}

export const GENERIC_CHARACTERISTICS: CharacteristicDef[] = [
  { key: "INT", label: "Интеллект", group: "Ментальные" },
  { key: "WILL", label: "Воля", group: "Ментальные" },
  { key: "PRE", label: "Присутствие", group: "Ментальные" },
  { key: "REF", label: "Рефлексы", group: "Боевые" },
  { key: "DEX", label: "Ловкость", group: "Боевые" },
  { key: "TECH", label: "Техника", group: "Боевые" },
  { key: "STR", label: "Сила", group: "Физические" },
  { key: "CON", label: "Конституция", group: "Физические" },
  { key: "BOD", label: "Телосложение", group: "Физические" },
];

export const INSTANT_CHARACTERISTICS: CharacteristicDef[] = [
  { key: "MENTAL", label: "Ментальные", group: "Ментальные" },
  { key: "COMBAT", label: "Боевые", group: "Боевые" },
  { key: "PHYSICAL", label: "Физические", group: "Физические" },
];

export const MOVE_KEY = "MOVE";

export function characteristicsFor(edition: Edition): CharacteristicDef[] {
  return edition === "instant" ? INSTANT_CHARACTERISTICS : GENERIC_CHARACTERISTICS;
}

/**
 * Стандартные навыки на русском и их английские имена в FUZION.
 * Старые блоки с английскими именами продолжают работать.
 */
export const SKILL_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["Холодное оружие", "Fighting"],
  ["Огнестрельное оружие", "Ranged Weapons"],
  ["Уклонение", "Evasion"],
  ["Внимательность", "Awareness"],
  ["Управление", "Control"],
  ["Атлетика", "Body"],
  ["Скрытность", "Stealth"],
  ["Образование", "Education"],
  ["Общение", "Social"],
  ["Ремесло", "Technique"],
  ["Выступление", "Performance"],
];

export const STANDARD_SKILLS_RU: string[] = SKILL_ALIASES.map(([ru]) => ru);

/** Имя навыка без базовой характеристики в скобках: «Холодное оружие (REF)» → «Холодное оружие». */
export function skillBaseName(key: string): string {
  return key.replace(/\s*\([^()]*\)\s*$/, "").trim();
}

/** Базовая характеристика из скобок: «Уклонение (DEX)» → «DEX»; без скобок — null. */
export function skillCharacteristic(key: string): string | null {
  const m = /\(([^()]+)\)\s*$/.exec(key);
  return m ? m[1].trim() : null;
}

/**
 * Уровень навыка по русскому или английскому имени; 0, если навыка нет.
 * Ключ может содержать базовую характеристику в скобках: «Уклонение (DEX)» находится по «Уклонение».
 */
export function skillLevel(skills: Record<string, number>, name: string): number {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(skills, k);
  if (has(name)) return skills[name];
  const want = skillBaseName(name);
  const keys = Object.keys(skills);
  const pair = SKILL_ALIASES.find(([ru, en]) => ru === want || en === want);
  const names = pair ? [want, pair[0], pair[1]] : [want];
  for (const n of names) {
    const k = keys.find((key) => skillBaseName(key) === n);
    if (k !== undefined) return skills[k];
  }
  return 0;
}

export interface Attack {
  name: string;
  /** Имя навыка атаки, по умолчанию "Fighting" (Рукопашный бой). */
  skill: string;
  /** Количество d6 урона (DC). */
  dc: number;
  /** Летальный ли урон (по Hits) или оглушающий (по Stun). */
  lethal: boolean;
  /** Пояснение (оружие, дистанция и т. п.). */
  note?: string;
  /** Готовый бонус к AV (например «+7» из текста действия). Заменяет Combat + навык. */
  bonus?: number;
  /** Плоская прибавка к урону (например «1d6+4» → flat 4). */
  flat?: number;
  /** Получена из текстового действия — в карточке показывается текстом. */
  fromAction?: boolean;
  /** Ближний или дальний бой: от этого зависит, какую пассивную защиту бьёт атака. */
  kind?: "melee" | "ranged";
}

/** Текстовое действие в духе Fantasy Statblocks: имя и описание. */
export interface ActionText {
  name: string;
  desc: string;
}

export interface Statblock {
  name: string;
  /** Размер: «Средний», «Большой» и т. п. */
  size?: string;
  type?: string;
  edition: Edition;
  /** Текст скорости как в исходнике, например «5 MOVE». */
  speed?: string;
  languages?: string;
  /** Модификатор инициативы, прибавляется к броску. */
  modifier: number;
  /** Значения характеристик, ключи — из characteristicsFor(edition) + MOVE. */
  stats: Record<string, number>;
  /** Навыки: имя -> уровень. */
  skills: Record<string, number>;
  /** Структурированные атаки (для бросков в трекере). */
  attacks: Attack[];
  /** Текстовые действия (отображаются как есть). */
  actions: ActionText[];
  /** Броня (защита от летального урона). */
  armor: number;
  /** Необязательное переопределение производных значений. */
  hits?: number;
  stun?: number;
  talents: string[];
  complications: string[];
  notes?: string;
  pc?: boolean;
  image?: string;
}

export interface Derived {
  hits: number;
  stun: number;
  stunDefense: number;
  recovery: number;
  move: number;
  /** Боевая характеристика (REF или COMBAT). */
  combat: number;
  /** Пассивное уклонение: Уклонение + DEX + 5 (для Instant вместо DEX берётся COMBAT). */
  pEV: number;
  /** Пассивная защита в ближнем бою: Холодное оружие + DEX + 5. */
  pMD: number;
}

export function num(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

/** Первое целое число из строки («20 (-)» → 20, «5 MOVE» → 5). */
export function leadingInt(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string") return undefined;
  const m = /-?\d+/.exec(v);
  return m ? parseInt(m[0], 10) : undefined;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Убирает YAML-теги вида `!!int`, которые не понимает парсер Obsidian:
 * `"hp": !!int "20"` → `"hp": "20"`.
 */
export function stripYamlTags(src: string): string {
  return src.replace(/((?::|-)\s+)!!\w+\s+/g, "$1");
}

/** Превращает строку действия вида «**Luger P08**» в «Luger P08». */
export function cleanName(s: string): string {
  return s.replace(/\*+/g, "").trim();
}

/**
 * Пытается превратить текстовое действие в атаку для броска.
 * Ищет «+N» в начале описания (бонус к атаке) и «Урон XdY[+Z]».
 */
export function actionToAttack(name: string, desc: string): Attack | null {
  const dm = /Урон\s*(\d+)\s*d6(?:\s*\+\s*(\d+))?/i.exec(desc);
  if (!dm) return null;
  const bm = /^\s*\+\s*(\d+)/.exec(desc);
  const lethal = !/оглуш|stun/i.test(desc);
  const dist = /дальность\s*(\d+)\s*м/i.exec(desc);
  const ranged = /ROF|огнестрел|стрел/i.test(desc) || (dist !== null && parseInt(dist[1], 10) > 1);
  return {
    name: cleanName(name),
    skill: ranged ? "Огнестрельное оружие" : "Холодное оружие",
    dc: parseInt(dm[1], 10),
    lethal,
    flat: dm[2] !== undefined ? parseInt(dm[2], 10) : undefined,
    bonus: bm ? parseInt(bm[1], 10) : undefined,
    note: desc,
    fromAction: true,
    kind: ranged ? "ranged" : "melee",
  };
}

/** Нормализует произвольный объект (frontmatter или YAML-блок) в Statblock. */
export function normalizeStatblock(raw: Record<string, unknown>): Statblock {
  const edition: Edition = String(raw.edition ?? "generic").toLowerCase() === "instant" ? "instant" : "generic";
  const defs = characteristicsFor(edition);

  const rawStats: Record<string, unknown> = isObj(raw.stats) ? raw.stats : isObj(raw.char) ? raw.char : {};
  const stats: Record<string, number> = {};
  for (const d of defs) stats[d.key] = num(rawStats[d.key] ?? rawStats[d.key.toLowerCase()], 3);
  stats[MOVE_KEY] = num(rawStats[MOVE_KEY] ?? rawStats.move ?? leadingInt(raw.speed), 6);

  const skills: Record<string, number> = {};
  if (isObj(raw.skills)) for (const [k, v] of Object.entries(raw.skills)) skills[k] = num(v, 0);

  const attacks: Attack[] = [];
  const rawAttacks = Array.isArray(raw.attacks) ? raw.attacks : [];
  for (const a of rawAttacks as Array<Record<string, unknown>>) {
    if (!isObj(a)) continue;
    const parsed = parseDamage(String(a.damage ?? "1d6"));
    attacks.push({
      name: String(a.name ?? "Атака"),
      skill: String(a.skill ?? "Холодное оружие"),
      dc: parsed.dc,
      lethal: a.lethal !== undefined ? Boolean(a.lethal) : parsed.lethal,
      note: a.note !== undefined ? String(a.note) : undefined,
      bonus: a.bonus !== undefined ? leadingInt(a.bonus) : undefined,
      flat: a.flat !== undefined ? leadingInt(a.flat) : undefined,
      kind: a.kind === "ranged" ? "ranged" : a.kind === "melee" ? "melee" : undefined,
    });
  }

  const actions: ActionText[] = [];
  const rawActions = Array.isArray(raw.actions) ? raw.actions : [];
  for (const a of rawActions) {
    if (!isObj(a)) continue;
    const name = cleanName(String(a.name ?? ""));
    const desc = String(a.desc ?? "");
    actions.push({ name, desc });
    const att = actionToAttack(name, desc);
    if (att) attacks.push(att);
  }

  return {
    name: cleanName(String(raw.name ?? "Без имени")) || "Без имени",
    size: raw.size !== undefined ? String(raw.size) : undefined,
    type: raw.type !== undefined ? String(raw.type) : undefined,
    edition,
    speed: raw.speed !== undefined && raw.speed !== null ? String(raw.speed) : undefined,
    languages: raw.languages !== undefined && raw.languages !== null ? String(raw.languages) : undefined,
    modifier: num(raw.modifier ?? raw.init_modifier, 0),
    stats,
    skills,
    attacks,
    actions,
    armor: num(raw.armor, 0),
    hits: leadingInt(raw.hits ?? raw.hp),
    stun: leadingInt(raw.stun),
    talents: toStringArray(raw.talents),
    complications: toStringArray(raw.complications),
    notes: raw.notes !== undefined ? String(raw.notes) : undefined,
    pc: Boolean(raw.pc),
    image: raw.image !== undefined ? String(raw.image) : undefined,
  };
}

function toStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === "string" && v.trim()) return v.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  return [];
}

/** "3d6" / "3d6 lethal" / "3" -> { dc, lethal } */
export function parseDamage(s: string): { dc: number; lethal: boolean } {
  const m = /^\s*(\d+)\s*(?:d6)?\s*(lethal|stun)?\s*$/i.exec(s);
  if (!m) return { dc: 1, lethal: false };
  return { dc: parseInt(m[1], 10), lethal: (m[2] ?? "stun").toLowerCase() === "lethal" };
}

export function derive(sb: Statblock): Derived {
  const s = sb.stats;
  const move = s[MOVE_KEY];
  // Ловкость: в Generic это DEX, в Instant аналога нет — берём COMBAT.
  const dex = sb.edition === "instant" ? s.COMBAT : s.DEX;
  const pEV = skillLevel(sb.skills, "Уклонение") + dex + 5;
  const pMD = skillLevel(sb.skills, "Холодное оружие") + dex + 5;
  if (sb.edition === "instant") {
    const hits = sb.hits ?? 5 * s.PHYSICAL;
    return {
      hits,
      stun: sb.stun ?? hits,
      stunDefense: s.PHYSICAL * 2,
      recovery: s.PHYSICAL,
      move,
      combat: s.COMBAT,
      pEV,
      pMD,
    };
  }
  const hits = sb.hits ?? 5 * s.BOD;
  return {
    hits,
    stun: sb.stun ?? hits,
    stunDefense: 2 * s.CON,
    recovery: s.STR + s.CON,
    move,
    combat: s.REF,
    pEV,
    pMD,
  };
}

/** Генератор случайных чисел — подменяемый для тестов. */
export type Rng = () => number;

export function d6(rng: Rng): number {
  return Math.floor(rng() * 6) + 1;
}

export interface Roll3d6 {
  dice: number[];
  base: number;
  bonus: number;
  total: number;
  /** "18" -> добавили 2d6; "3" (все единицы) -> вычли 2d6. */
  extra?: "bonus" | "penalty";
}

/**
 * 3d6 FUZION: при натуральных 18 докидываем 2d6 и прибавляем,
 * при 3 (все единицы) докидываем 2d6 и вычитаем.
 */
export function roll3d6(rng: Rng): Roll3d6 {
  const dice = [d6(rng), d6(rng), d6(rng)];
  const base = dice.reduce((a, b) => a + b, 0);
  let bonus = 0;
  let extra: Roll3d6["extra"];
  if (base === 18) {
    bonus = d6(rng) + d6(rng);
    extra = "bonus";
  } else if (base === 3) {
    bonus = -(d6(rng) + d6(rng));
    extra = "penalty";
  }
  return { dice, base, bonus, total: base + bonus, extra };
}

export function rollDamage(dc: number, rng: Rng): number {
  let t = 0;
  for (let i = 0; i < dc; i++) t += d6(rng);
  return t;
}

export interface CheckResult {
  stat: number;
  skill: number;
  roll: Roll3d6;
  actionTotal: number;
  dv: number;
  success: boolean;
}

/** Проверка: Характеристика + Навык + 3d6 против DV. */
export function skillCheck(stat: number, skill: number, dv: number, rng: Rng): CheckResult {
  const roll = roll3d6(rng);
  const actionTotal = stat + skill + roll.total;
  return { stat, skill, roll, actionTotal, dv, success: actionTotal >= dv };
}

export interface AttackResult {
  attackValue: number;
  /** Значение пассивной защиты, против которой бросали. */
  defenseDV: number;
  /** Какую защиту использовали: pEV или pMD. */
  defenseName: "pEV" | "pMD";
  hit: boolean;
  roll: Roll3d6;
  rawDamage: number;
  defense: number;
  damage: number;
  damageType: "lethal" | "stun";
}

/**
 * Атака: (Combat + Fighting + 3d6) против DV защиты.
 * Если у атаки задан bonus (из текста действия), AV = bonus + 3d6.
 * При попадании урон = xd6 (+flat) − защита (броня для летального, Stun Defense для оглушающего).
 */
export function resolveAttack(
  attacker: Statblock,
  attack: Attack,
  defenderDerived: Derived,
  defenderArmor: number,
  rng: Rng,
): AttackResult {
  const att = derive(attacker);
  const skill = skillLevel(attacker.skills, attack.skill);
  const roll = roll3d6(rng);
  const base = attack.bonus ?? att.combat + skill;
  const attackValue = base + roll.total;
  const defenseName: "pEV" | "pMD" = attack.kind === "ranged" ? "pEV" : "pMD";
  const defenseDV = defenseName === "pEV" ? defenderDerived.pEV : defenderDerived.pMD;
  const hit = attackValue > defenseDV;
  let rawDamage = 0;
  let defense = 0;
  let damage = 0;
  if (hit) {
    rawDamage = rollDamage(attack.dc, rng) + (attack.flat ?? 0);
    defense = attack.lethal ? defenderArmor : defenderDerived.stunDefense;
    damage = Math.max(0, rawDamage - defense);
  }
  return {
    attackValue,
    defenseDV,
    defenseName,
    hit,
    roll,
    rawDamage,
    defense,
    damage,
    damageType: attack.lethal ? "lethal" : "stun",
  };
}

/** Ловкость для инициативы и защит: DEX в Generic, COMBAT в Instant (аналога DEX нет). */
export function dexOf(sb: Statblock): number {
  return (sb.edition === "instant" ? sb.stats.COMBAT : sb.stats.DEX) ?? 0;
}

/** Способ броска инициативы: 1d10 + DEX (по умолчанию) или 3d6 + боевая характеристика + модификатор. */
export type InitiativeRoll = "1d10" | "3d6";

/**
 * Инициатива.
 * 1d10: 1d10 + DEX (модификатор юнита не добавляется).
 * 3d6: боевая характеристика (REF, в Instant — COMBAT) + модификатор юнита + 3d6.
 */
export function rollInitiative(sb: Statblock, rng: Rng, mode: InitiativeRoll = "1d10"): number {
  if (mode === "3d6") return derive(sb).combat + sb.modifier + roll3d6(rng).total;
  const d10 = Math.floor(rng() * 10) + 1;
  return d10 + dexOf(sb);
}

/**
 * Как бросать инициативу: каждому участнику отдельно («each») или один бросок на всех
 * участников с одинаковым именем («group»).
 */
export type InitiativeGrouping = "each" | "group";

/**
 * Бросает инициативу для списка участников и возвращает значения по id.
 * В режиме «group» участники с одинаковым именем (без учёта регистра) получают один бросок.
 */
export function rollInitiativeFor(
  items: Array<{ id: string; sb: Statblock }>,
  rng: Rng,
  mode: InitiativeRoll = "1d10",
  grouping: InitiativeGrouping = "each",
): Map<string, number> {
  const out = new Map<string, number>();
  const byName = new Map<string, number>();
  for (const it of items) {
    if (grouping === "group") {
      const key = it.sb.name.trim().toLowerCase();
      let v = byName.get(key);
      if (v === undefined) {
        v = rollInitiative(it.sb, rng, mode);
        byName.set(key, v);
      }
      out.set(it.id, v);
    } else {
      out.set(it.id, rollInitiative(it.sb, rng, mode));
    }
  }
  return out;
}

/* ---------- состояния и партии ---------- */

/** Состояние трекера. dexPenalty — штраф к DEX (отрицательный), снижает pEV и pMD. */
export interface ConditionDef {
  id: string;
  name: string;
  dexPenalty: number;
  note?: string;
}

/** Партия игроков: название и имена персонажей (как в бестиарии/блоках). */
export interface PartyDef {
  name: string;
  members: string[];
}

/** Стандартные состояния FUZION. Штраф к DEX указан только там, где правила его задают. */
export const DEFAULT_CONDITIONS: ConditionDef[] = [
  { id: "stunned", name: "Оглушён", dexPenalty: -5, note: "Stun больше половины за одну атаку: −5 ко всем основным характеристикам, не может действовать фазу" },
  { id: "unconscious", name: "Без сознания", dexPenalty: 0, note: "Stun ≤ 0: без сознания" },
  { id: "dying", name: "Умирает", dexPenalty: 0, note: "Hits ≤ 0: умирает" },
  { id: "impaired", name: "Ранен", dexPenalty: 0, note: "Hits снижены до ранения: тяжёлое ранение" },
  { id: "prone", name: "Сбит с ног", dexPenalty: 0, note: "Цель лежит: −2 к атаке по ней" },
];

/** Сумма штрафов к DEX у активных состояний. */
export function dexPenalty(defs: ConditionDef[], active: string[]): number {
  let sum = 0;
  for (const d of defs) if (active.includes(d.id)) sum += d.dexPenalty;
  return sum;
}

/** Производные с учётом состояний: DEX снижается, pEV и pMD пересчитываются, остальное без изменений. */
export function derivedWithConditions(sb: Statblock, defs: ConditionDef[], active: string[]): Derived {
  const base = derive(sb);
  const penalty = dexPenalty(defs, active);
  if (!penalty) return base;
  const key = sb.edition === "instant" ? "COMBAT" : "DEX";
  const shifted = derive({ ...sb, stats: { ...sb.stats, [key]: (sb.stats[key] ?? 0) + penalty } });
  return { ...base, pEV: shifted.pEV, pMD: shifted.pMD };
}

export interface Health {
  hitsDamage: number;
  stunDamage: number;
}

export function healthStatus(d: Derived, h: Health): "ok" | "stunned" | "critical" | "dead" {
  const hitsLeft = d.hits - h.hitsDamage;
  const stunLeft = d.stun - h.stunDamage;
  if (hitsLeft <= 0) return "dead";
  if (hitsLeft <= d.hits * 0.25) return "critical";
  if (stunLeft <= 0) return "stunned";
  return "ok";
}

/** Простой PRNG (mulberry32) для воспроизводимости в тестах. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Слияние сырых полей: переопределения поверх шаблона из бестиария (stats/skills — поэлементно). */
export function mergeRaw(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base, ...over };
  for (const k of ["stats", "skills"]) {
    const b = base[k];
    const o = over[k];
    if (isObj(b) && isObj(o)) {
      out[k] = { ...b, ...o };
    }
  }
  delete out.base;
  delete out.count;
  delete out.position;
  return out;
}

export interface Resolved {
  sb: Statblock;
  /** Найден ли шаблон в бестиарии. */
  found: boolean;
}

/**
 * Превращает запись (из блока или заметки) в Statblock.
 * Поле base задаёт шаблон из бестиария; иначе ищется по name.
 */
export function resolveRaw(
  raw: Record<string, unknown>,
  bestiary: Map<string, Record<string, unknown>>,
  defaultEdition: Edition,
): Resolved {
  const lookup = cleanName(String(raw.base ?? raw.name ?? "")).toLowerCase();
  const tpl = lookup ? bestiary.get(lookup) : undefined;
  const merged = tpl ? mergeRaw(tpl, raw) : raw;
  const withEdition = { edition: defaultEdition, ...merged };
  return { sb: normalizeStatblock(withEdition), found: Boolean(tpl) };
}
