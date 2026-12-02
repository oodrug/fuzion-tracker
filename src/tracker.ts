import { App, Menu, parseYaml } from "obsidian";
import {
  ConditionDef,
  Derived,
  DIFFICULTY_TABLE,
  Edition,
  MOVE_KEY,
  PartyDef,
  Rng,
  Statblock,
  characteristicsFor,
  derive,
  derivedWithConditions,
  healthStatus,
  resolveAttack,
  resolveRaw,
  rollInitiative,
  skillCheck,
  stripYamlTags,
  InitiativeRoll,
} from "./core";
import { renderStatblock } from "./render";
import { AddParticipantModal } from "./addModal";
import { ConditionsModal, PartyPickModal } from "./modals";

/** Участник, добавленный через интерфейс (не из текста блока). */
export interface AddedEntry {
  id: string;
  raw: Record<string, unknown>;
  count: number;
}

/** Состояние одного энкаунтера (хранится в data.json плагина). */
export interface EncounterState {
  round: number;
  /** Индекс в order, чей сейчас ход. */
  turn: number;
  /** Порядок ходов: массив id участников. */
  order: string[];
  entries: Record<string, { init: number | null; hits: number; stun: number; states?: string[] }>;
  log: string[];
  /** Участники, добавленные через интерфейс. */
  added: AddedEntry[];
  /** Id участников, убранных из боя. */
  removed: string[];
  /** Брать ли участников из текста блока. После «сброса» с таблицей или партией — нет. */
  fromNote?: boolean;
}

export type PanelMode = "start" | "add" | "view";

export interface TrackerHost {
  app: App;
  getBestiary(): Map<string, Record<string, unknown>>;
  getBestiaryList(): Array<{ name: string }>;
  /** Перечитывает юнитов из папки (асинхронно). Необязательно для тестов. */
  refreshBestiary?(): Promise<void>;
  getDefaultEdition(): Edition;
  getParties(): PartyDef[];
  getConditions(): ConditionDef[];
  /** Способ броска инициативы из настроек. Необязательно: по умолчанию 1d10 + DEX. */
  getInitiativeRoll?(): InitiativeRoll;
  /** Открывает трекер в правой панели. */
  openPanel?(sourcePath: string, name: string, mode: PanelMode): void;
  getState(key: string): EncounterState | undefined;
  setState(key: string, state: EncounterState): Promise<void>;
  deleteState(key: string): Promise<void>;
}

interface Combatant {
  id: string;
  label: string;
  raw: Record<string, unknown>;
  sb: Statblock;
  d: Derived;
  pc: boolean;
  found: boolean;
  wantedBase: boolean;
}

const LOG_LIMIT = 40;
const rng: Rng = Math.random;

/* ---------- разбор блока ---------- */

interface EncounterSpec {
  name: string;
  combatants: unknown[];
}

function parseSpec(source: string): EncounterSpec {
  const data = (parseYaml(stripYamlTags(source)) ?? {}) as Record<string, unknown>;
  return {
    name: String(data.name ?? "Энкаунтер"),
    combatants: Array.isArray(data.combatants) ? data.combatants : [],
  };
}

/** Превращает запись блока в { count, raw } либо null. */
function parseEntry(entry: unknown): { count: number; raw: Record<string, unknown> } | null {
  if (typeof entry === "string") {
    const m = /^\s*(\d+)\s*:\s*(.+?)\s*$/.exec(entry);
    if (m) return { count: parseInt(m[1], 10), raw: { name: m[2] } };
    return { count: 1, raw: { name: entry.trim() } };
  }
  if (entry && typeof entry === "object") {
    const o = { ...(entry as Record<string, unknown>) };
    const keys = Object.keys(o);
    if (!("name" in o) && keys.length === 1 && /^\d+$/.test(keys[0])) {
      return { count: parseInt(keys[0], 10), raw: { name: String(o[keys[0]]) } };
    }
    const count = o.count !== undefined ? Math.max(1, parseInt(String(o.count), 10) || 1) : 1;
    return { count, raw: o };
  }
  return null;
}

/** Имя участника для сравнения и отображения. */
function nameOf(raw: Record<string, unknown>): string {
  return String(raw.name ?? raw.base ?? "");
}

/** Записи таблицы из текста блока (противники и игроки). */
export interface TableEntry {
  count: number;
  raw: Record<string, unknown>;
}

export function tableEntriesOf(source: string): TableEntry[] {
  const spec = parseSpec(source);
  const out: TableEntry[] = [];
  for (const e of spec.combatants) {
    const p = parseEntry(e);
    if (p) out.push(p);
  }
  return out;
}

/**
 * Собирает участников: сначала из текста блока (если не сброшено), затем добавленные через интерфейс.
 * Убранные (removed) отфильтровываются. Одинаковые имена получают номера.
 */
export function buildCombatants(spec: EncounterSpec, state: EncounterState, host: TrackerHost): Combatant[] {
  const bestiary = host.getBestiary();
  const edition = host.getDefaultEdition();

  const sources: Array<{ baseId: string; parsed: { count: number; raw: Record<string, unknown> } | null }> = [];
  if (state.fromNote !== false) {
    spec.combatants.forEach((e, i) => sources.push({ baseId: String(i), parsed: parseEntry(e) }));
  }
  for (const a of state.added) sources.push({ baseId: a.id, parsed: { count: a.count, raw: a.raw } });

  const removed = new Set(state.removed);
  const out: Combatant[] = [];

  for (const { baseId, parsed } of sources) {
    if (!parsed) continue;
    const { count, raw } = parsed;
    const { sb, found } = resolveRaw(raw, bestiary, edition);
    const pc = Boolean(raw.pc);
    const wantedBase = raw.base !== undefined || (!found && raw.stats === undefined);
    for (let k = 1; k <= count; k++) {
      const id = `${baseId}.${k}`;
      if (removed.has(id)) continue;
      out.push({ id, label: sb.name, raw, sb, d: derive(sb), pc, found, wantedBase });
    }
  }

  // Номера одинаковым именам: «Гоблин 1», «Гоблин 2»...
  const total = new Map<string, number>();
  for (const c of out) total.set(c.label, (total.get(c.label) ?? 0) + 1);
  const seq = new Map<string, number>();
  for (const c of out) {
    if ((total.get(c.label) ?? 0) > 1) {
      const n = (seq.get(c.label) ?? 0) + 1;
      seq.set(c.label, n);
      c.label = `${c.label} ${n}`;
    }
  }
  return out;
}

/* ---------- состояние ---------- */

export function blankState(): EncounterState {
  return { round: 1, turn: 0, order: [], entries: {}, log: [], added: [], removed: [], fromNote: true };
}

/** Дополняет поля состояния (в т.ч. сохранённого старыми версиями) без изменения порядка. */
export function normalizeState(s: EncounterState | undefined): EncounterState {
  const st = s ?? blankState();
  st.added = st.added ?? [];
  st.removed = st.removed ?? [];
  st.entries = st.entries ?? {};
  st.log = st.log ?? [];
  st.order = st.order ?? [];
  st.fromNote = st.fromNote ?? true;
  return st;
}

/** Синхронизирует порядок и записи с фактическим составом участников. */
export function syncState(state: EncounterState, list: Combatant[]): EncounterState {
  for (const c of list) {
    if (!state.entries[c.id]) state.entries[c.id] = { init: null, hits: 0, stun: 0, states: [] };
    if (!state.order.includes(c.id)) state.order.push(c.id);
  }
  state.order = state.order.filter((id) => list.some((c) => c.id === id));
  if (state.turn >= state.order.length) state.turn = 0;
  return state;
}

function sortByInit(state: EncounterState): void {
  const val = (id: string) => state.entries[id]?.init ?? -Infinity;
  state.order.sort((a, b) => val(b) - val(a));
}

function pushLog(state: EncounterState, msg: string): void {
  state.log.unshift(`[Р${state.round}] ${msg}`);
  if (state.log.length > LOG_LIMIT) state.log.length = LOG_LIMIT;
}

function isAlive(c: Combatant, state: EncounterState): boolean {
  const e = state.entries[c.id];
  return healthStatus(c.d, { hitsDamage: e.hits, stunDamage: e.stun }) !== "dead";
}

function newId(): string {
  return `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/* ---------- действия с инициативой (чистые функции) ---------- */

export interface ActionOptions {
  tables: TableEntry[];
  resolve: (raw: Record<string, unknown>) => Statblock;
  rng: Rng;
  /** Способ броска инициативы; по умолчанию 1d10 + DEX. */
  initiative?: InitiativeRoll;
}

/** Добавляет запись в состояние и бросает инициативу каждому экземпляру. */
function rollInto(st: EncounterState, raw: Record<string, unknown>, count: number, opts: ActionOptions): void {
  const id = newId();
  st.added.push({ id, raw, count });
  const sb = opts.resolve(raw);
  for (let k = 1; k <= count; k++) {
    const cid = `${id}.${k}`;
    st.entries[cid] = { init: rollInitiative(sb, opts.rng, opts.initiative), hits: 0, stun: 0, states: [] };
    st.order.push(cid);
  }
}

/**
 * «Сброс и старт»: трекер очищается, затем добавляются записи таблицы (если нужны) и партия.
 * Все получают инициативу. Возвращает новое состояние.
 */
export function startEncounter(
  prev: EncounterState,
  opts: ActionOptions & { party: PartyDef | null; withTable: boolean },
): EncounterState {
  const st = blankState();
  st.fromNote = false;
  st.log = prev.log;
  const seen = new Set<string>();
  if (opts.withTable) {
    for (const t of opts.tables) {
      rollInto(st, t.raw, t.count, opts);
      seen.add(nameOf(t.raw).toLowerCase());
    }
  }
  if (opts.party) {
    for (const m of opts.party.members) {
      const name = m.trim();
      const key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      rollInto(st, { name }, 1, opts);
    }
  }
  sortByInit(st);
  const what = [opts.withTable ? "таблица" : null, opts.party ? `партия «${opts.party.name}»` : null]
    .filter(Boolean)
    .join(", ");
  pushLog(st, `Трекер сброшен${what ? `: ${what}` : ""}`);
  return st;
}

/**
 * «+» из таблицы: добавляет записи таблицы, которых ещё нет в трекере, и бросает инициативу.
 * Уже присутствующие участники с этим именем получают новый бросок, без дублей.
 */
export function addFromTable(state: EncounterState, list: Combatant[], opts: ActionOptions): void {
  const present = new Map<string, Combatant[]>();
  for (const c of list) {
    const key = nameOf(c.raw).toLowerCase() || c.label.toLowerCase();
    present.set(key, [...(present.get(key) ?? []), c]);
  }
  for (const t of opts.tables) {
    const same = present.get(nameOf(t.raw).toLowerCase()) ?? [];
    if (same.length) {
      for (const c of same) state.entries[c.id].init = rollInitiative(c.sb, opts.rng, opts.initiative);
    } else {
      rollInto(state, t.raw, t.count, opts);
    }
  }
  sortByInit(state);
  pushLog(state, "Добавлены участники из таблицы");
}

/** Переброс инициативы всем участникам трекера. */
export function rerollAll(state: EncounterState, list: Combatant[], rng: Rng, mode: InitiativeRoll = "1d10"): void {
  for (const c of list) state.entries[c.id].init = rollInitiative(c.sb, rng, mode);
  state.round = 1;
  state.turn = 0;
  sortByInit(state);
  pushLog(state, "Переброс инициативы");
}

/* ---------- рендер: полный трекер (панель) ---------- */

/** Участник, чья карточка открыта внизу панели (по ключу энкаунтера). */
const selectedCard = new Map<string, string>();

export function renderTracker(
  host: TrackerHost,
  el: HTMLElement,
  source: string,
  sourcePath: string,
  opts: { mode?: PanelMode } = {},
): void {
  el.empty();
  el.addClass("fz-encounter");

  let spec: EncounterSpec;
  try {
    spec = parseSpec(source);
  } catch (e) {
    el.createDiv({ cls: "fz-error", text: `Ошибка YAML: ${(e as Error).message}` });
    return;
  }

  const key = `${sourcePath}::${spec.name}`;
  const state = normalizeState(host.getState(key));
  const conditions = host.getConditions();
  const parties = host.getParties();
  const edition = host.getDefaultEdition();
  const resolve = (raw: Record<string, unknown>) => resolveRaw(raw, host.getBestiary(), edition).sb;
  const tables = tableEntriesOf(source);
  const list = buildCombatants(spec, state, host);
  syncState(state, list);
  const byId = new Map(list.map((c) => [c.id, c]));

  const rerender = () => {
    void (host.refreshBestiary?.() ?? Promise.resolve()).then(() => renderTracker(host, el, source, sourcePath));
  };
  const save = (msgs: string[] = []) => {
    for (const m of msgs) pushLog(state, m);
    void host.setState(key, state).then(() => rerender());
  };
  const selectCard = (id: string) => {
    selectedCard.set(key, id);
    renderTracker(host, el, source, sourcePath);
  };

  // Заголовок
  const head = el.createDiv({ cls: "fz-enc-head" });
  head.createEl("h3", { text: spec.name });
  const hasInit = list.length > 0 && list.every((c) => state.entries[c.id].init !== null);
  head.createDiv({ cls: "fz-enc-round", text: hasInit ? `Раунд ${state.round}` : "Инициатива не брошена" });

  // Способ броска инициативы из настроек
  const mode: InitiativeRoll = host.getInitiativeRoll?.() ?? "1d10";

  // Выбор партии: сброс и добавление
  const pickParty = (withTable: boolean) => {
    new PartyPickModal(host.app, {
      parties,
      noneLabel: withTable ? "Без партии (только таблица)" : "Без партии (очистить трекер)",
      onPick: (party) => {
        Object.assign(state, startEncounter(state, { tables, resolve, rng, party, withTable, initiative: mode }));
        save();
      },
    }).open();
  };

  const addNoteEntries = () => {
    addFromTable(state, list, { tables, resolve, rng, initiative: mode });
    save();
  };

  const openAdd = () => {
    new AddParticipantModal(host.app, {
      bestiary: host.getBestiaryList(),
      defaultEdition: host.getDefaultEdition(),
      onSubmit: ({ raw, count }) => {
        const id = newId();
        state.added.push({ id, raw, count });
        const fighting = list.some((c) => state.entries[c.id]?.init !== null);
        const { sb } = resolveRaw(raw, host.getBestiary(), host.getDefaultEdition());
        const msgs: string[] = [];
        for (let k = 1; k <= count; k++) {
          const cid = `${id}.${k}`;
          const init = fighting ? rollInitiative(sb, rng, mode) : null;
          state.entries[cid] = { init, hits: 0, stun: 0, states: [] };
          state.order.push(cid);
          msgs.push(init === null ? `Добавлен: ${sb.name}` : `Добавлен: ${sb.name}, инициатива ${init}`);
        }
        sortByInit(state);
        save(msgs);
      },
    }).open();
  };

  // Панель кнопок
  const bar = el.createDiv({ cls: "fz-enc-bar" });
  btn(bar, "👥 Партия", "fz-btn-primary", () => pickParty(false)).title = "Сбросить трекер и добавить партию";
  btn(bar, "🎲 Переброс", "", () => {
    rerollAll(state, list, rng, mode);
    save();
  }).title = "Бросить инициативу всем участникам";
  btn(bar, "➕ Участник", "", openAdd);
  btn(bar, "▶ Ход", "", () => {
    if (!state.order.length) return;
    let guard = 0;
    do {
      state.turn++;
      if (state.turn >= state.order.length) {
        state.turn = 0;
        state.round++;
      }
      guard++;
    } while (guard < 100 && !isAlive(byId.get(state.order[state.turn]) ?? list[0], state));
    const cur = byId.get(state.order[state.turn]);
    save([`Ход: ${cur?.label ?? "—"} (раунд ${state.round})`]);
  });
  btn(bar, "↺ Урон", "", () => {
    for (const id of Object.keys(state.entries)) {
      state.entries[id].hits = 0;
      state.entries[id].stun = 0;
    }
    save(["Урон сброшен"]);
  });
  btn(bar, "🗑 Очистить", "", () => {
    void host.deleteState(key).then(() => rerender());
  });

  if (opts.mode === "start") pickParty(true);
  if (opts.mode === "add") addNoteEntries();

  // Предупреждения
  for (const c of list) {
    if (c.wantedBase && !c.found) {
      el.createDiv({
        cls: "fz-warn",
        text: `«${c.label}» не найден в бестиарии. Используются значения по умолчанию — проверьте имя или папку с юнитами.`,
      });
    }
  }

  if (!list.length) {
    el.createDiv({ cls: "fz-empty", text: "Пока нет участников. Нажмите «👥 Партия» или «➕ Участник»." });
    return;
  }

  // Таблица: инициатива, участник, Hits, Stun, ⋮ (меню) и ▾ (урон)
  const table = el.createEl("table", { cls: "fz-table" });
  const thead = table.createEl("thead");
  for (const t of ["Иниц.", "Участник", "Hits", "Stun", ""]) {
    thead.createEl("th", { text: t });
  }
  const tbody = table.createEl("tbody");

  state.order.forEach((id, idx) => {
    const c = byId.get(id);
    if (!c) return;
    const e = state.entries[id];
    const activeStates = e.states ?? [];
    const dd = derivedWithConditions(c.sb, conditions, activeStates);
    const status = healthStatus(c.d, { hitsDamage: e.hits, stunDamage: e.stun });
    const isSelected = selectedCard.get(key) === c.id;
    const tr = tbody.createEl("tr", {
      cls: ["fz-row", idx === state.turn ? "fz-active" : "", status === "dead" ? "fz-dead" : "", isSelected ? "fz-selected" : ""]
        .filter(Boolean)
        .join(" "),
    });

    const tdInit = tr.createEl("td", { cls: "fz-init-cell" });
    const initInput = tdInit.createEl("input", {
      cls: "fz-init-input",
      attr: { type: "number", value: e.init === null ? "" : String(e.init) },
    });
    initInput.addEventListener("change", () => {
      const v = initInput.value === "" ? null : parseInt(initInput.value, 10);
      e.init = Number.isFinite(v as number) ? (v as number) : null;
      sortByInit(state);
      save([`${c.label}: инициатива изменена на ${e.init ?? "—"}`]);
    });

    const tdName = tr.createEl("td", { cls: "fz-name-cell" });
    tdName.addEventListener("click", () => selectCard(c.id));
    tdName.title = "Показать карточку";
    const nameLine = tdName.createDiv({ cls: "fz-name-line" });
    nameLine.createEl("b", { text: c.label });
    if (c.pc) nameLine.createSpan({ cls: "fz-tag", text: "PC" });
    tdName.createDiv({ cls: "fz-meta", text: `pEV ${dd.pEV} · pMD ${dd.pMD}` });
    if (activeStates.length || status !== "ok") {
      const tags = tdName.createDiv({ cls: "fz-cond-tags" });
      for (const sid of activeStates) {
        const def = conditions.find((d) => d.id === sid);
        if (def) tags.createSpan({ cls: "fz-cond-tag", text: def.name });
      }
      if (status !== "ok") tags.createSpan({ cls: `fz-status fz-status-${status}`, text: STATUS_LABEL[status] });
    }

    const hitsLeft = Math.max(0, c.d.hits - e.hits);
    const stunLeft = Math.max(0, c.d.stun - e.stun);
    tr.createEl("td").append(hpCell(hitsLeft, c.d.hits));
    tr.createEl("td").append(hpCell(stunLeft, c.d.stun));

    const tdMenu = tr.createEl("td", { cls: "fz-menu-cell" });
    const actRow = tbody.createEl("tr", { cls: "fz-row-actions" });
    actRow.hidden = true;
    btn(tdMenu, "▾", "fz-btn-icon", () => {
      actRow.hidden = !actRow.hidden;
    }).title = "Урон и лечение";
    btn(tdMenu, "⋮", "fz-btn-icon", (evt?: MouseEvent) => {
      const menu = new Menu();
      menu.addItem((i) =>
        i.setTitle("Сброс").setIcon("rotate-ccw").onClick(() => {
          e.hits = 0;
          e.stun = 0;
          e.states = [];
          save([`${c.label}: сброшен`]);
        }),
      );
      menu.addItem((i) =>
        i.setTitle("Состояния…").setIcon("list-checks").onClick(() => {
          new ConditionsModal(host.app, {
            title: c.label,
            defs: conditions,
            active: activeStates,
            onSave: (ids) => {
              e.states = ids;
              const names = ids
                .map((sid) => conditions.find((d) => d.id === sid)?.name)
                .filter(Boolean)
                .join(", ");
              save([`${c.label}: состояния: ${names || "нет"}`]);
            },
          }).open();
        }),
      );
      menu.addSeparator();
      menu.addItem((i) =>
        i.setTitle("Копия").setIcon("copy").onClick(() => {
          const copyId = newId();
          state.added.push({ id: copyId, raw: c.raw, count: 1 });
          state.entries[`${copyId}.1`] = { init: null, hits: 0, stun: 0, states: [...activeStates] };
          state.order.push(`${copyId}.1`);
          save([`Копия: ${c.label}`]);
        }),
      );
      menu.addItem((i) =>
        i.setTitle("Убрать из боя").setIcon("x").onClick(() => {
          state.removed.push(c.id);
          state.order = state.order.filter((x) => x !== c.id);
          if (state.turn >= state.order.length) state.turn = 0;
          save([`Убран из боя: ${c.label}`]);
        }),
      );
      if (evt) menu.showAtMouseEvent(evt);
      else menu.showAtMouseEvent(new MouseEvent("click"));
    }).title = "Меню: сброс, состояния";

    const cell = actRow.createEl("td", { attr: { colspan: "5" } });
    const amountWrap = cell.createDiv({ cls: "fz-dmg-cell" });
    const amount = amountWrap.createEl("input", { cls: "fz-amount", attr: { type: "number", min: "0", value: "1" } });
    const amountVal = () => Math.max(0, parseInt(amount.value, 10) || 0);
    btn(amountWrap, "Hits −", "fz-btn-danger", () => {
      e.hits += amountVal();
      save([`${c.label}: −${amountVal()} Hits`]);
    });
    btn(amountWrap, "Stun −", "fz-btn-warn", () => {
      e.stun += amountVal();
      save([`${c.label}: −${amountVal()} Stun`]);
    });
    btn(amountWrap, "Лечить", "", () => {
      e.hits = Math.max(0, e.hits - amountVal());
      e.stun = Math.max(0, e.stun - amountVal());
      save([`${c.label}: восстановлено ${amountVal()}`]);
    });
  });

  // Атака и проверка (свёрнуто)
  const alive = list.filter((c) => isAlive(c, state));
  const secActions = el.createEl("details", { cls: "fz-section" });
  secActions.createEl("summary", { text: "Атака и проверка" });
  const actions = secActions.createDiv({ cls: "fz-actions" });

  const atk = actions.createDiv({ cls: "fz-action" });
  atk.createEl("b", { text: "Атака" });
  const attackerSel = select(atk, alive.map((c): [string, string] => [c.id, c.label]));
  const attackSel = select(atk, []);
  const targetSel = select(atk, []);
  const fillAttacks = () => {
    attackSel.empty();
    const a = byId.get(attackerSel.value);
    const list2 = a?.sb.attacks ?? [];
    list2.forEach((x, i) => attackSel.createEl("option", { value: String(i), text: x.name }));
    if (!list2.length) attackSel.createEl("option", { value: "-1", text: "нет атак" });
    targetSel.empty();
    for (const c of alive) {
      if (c.id !== attackerSel.value) targetSel.createEl("option", { value: c.id, text: c.label });
    }
  };
  attackerSel.addEventListener("change", fillAttacks);
  fillAttacks();
  btn(atk, "Атаковать", "fz-btn-primary", () => {
    const a = byId.get(attackerSel.value);
    const t = byId.get(targetSel.value);
    const at = a?.sb.attacks[parseInt(attackSel.value, 10)];
    if (!a || !t || !at) return;
    const te = state.entries[t.id];
    // Защита цели учитывает её состояния (штрафы к DEX).
    const tDerived = derivedWithConditions(t.sb, conditions, te.states ?? []);
    const res = resolveAttack(a.sb, at, tDerived, t.sb.armor, rng);
    const dice = res.roll.dice.join("+");
    let line = `${a.label} → ${t.label} (${at.name}): AV ${res.attackValue} [${dice}${res.roll.bonus ? ` ${res.roll.bonus > 0 ? "+" : ""}${res.roll.bonus}` : ""}] vs ${res.defenseName} ${res.defenseDV} — `;
    if (!res.hit) {
      line += "промах";
    } else {
      line += `попадание, урон ${res.rawDamage} − защита ${res.defense} = ${res.damage} (${res.damageType === "lethal" ? "Hits" : "Stun"})`;
      if (res.damage > 0) {
        if (res.damageType === "lethal") te.hits += res.damage;
        else te.stun += res.damage;
      }
    }
    save([line]);
  });

  const chk = actions.createDiv({ cls: "fz-action" });
  chk.createEl("b", { text: "Проверка" });
  const checkWho = select(chk, alive.map((c): [string, string] => [c.id, c.label]));
  const chars = characteristicsFor(host.getDefaultEdition());
  const charSel = select(chk, [["", "— характеристика —"], ...chars.map((c): [string, string] => [c.key, c.label])]);
  const skillSel = select(chk, []);
  const dvSel = select(chk, DIFFICULTY_TABLE.map((d): [string, string] => [String(d.dv), `${d.label} — ${d.dv}`]));
  const fillSkills = () => {
    skillSel.empty();
    skillSel.createEl("option", { value: "", text: "— без навыка —" });
    const w = byId.get(checkWho.value);
    for (const [k, v] of Object.entries(w?.sb.skills ?? {})) {
      skillSel.createEl("option", { value: k, text: `${k} (${v})` });
    }
  };
  checkWho.addEventListener("change", fillSkills);
  fillSkills();
  btn(chk, "Бросить", "fz-btn-primary", () => {
    const w = byId.get(checkWho.value);
    if (!w || !charSel.value) return;
    const stat = w.sb.stats[charSel.value] ?? 0;
    const skill = skillSel.value ? w.sb.skills[skillSel.value] ?? 0 : 0;
    const dv = parseInt(dvSel.value, 10);
    const r = skillCheck(stat, skill, dv, rng);
    const dice = r.roll.dice.join("+");
    const skillTxt = skillSel.value ? ` + ${skillSel.value} ${skill}` : "";
    save([
      `${w.label}: ${charSel.value} ${stat}${skillTxt} + 3d6 [${dice}${r.roll.bonus ? ` ${r.roll.bonus > 0 ? "+" : ""}${r.roll.bonus}` : ""}] = ${r.actionTotal} vs DV ${dv} — ${r.success ? "успех" : "провал"}`,
    ]);
  });

  // Журнал (свёрнут)
  const secLog = el.createEl("details", { cls: "fz-section" });
  secLog.createEl("summary", { text: "Журнал" });
  const logBox = secLog.createDiv({ cls: "fz-log" });
  const ul = logBox.createEl("ul");
  for (const l of state.log.slice(0, 15)) ul.createEl("li", { text: l });
  if (!state.log.length) ul.createEl("li", { text: "Пока пусто" });

  // Карточка выбранного участника — внизу панели
  const pickedId = selectedCard.get(key);
  const picked = pickedId ? byId.get(pickedId) : undefined;
  if (pickedId && !picked) selectedCard.delete(key);
  if (picked) {
    const slot = el.createDiv({ cls: "fz-card-slot" });
    const slotHead = slot.createDiv({ cls: "fz-card-slot-head" });
    slotHead.createSpan({ cls: "fz-meta", text: `Карточка: ${picked.label}` });
    btn(slotHead, "✕", "fz-btn-icon", () => {
      selectedCard.delete(key);
      renderTracker(host, el, source, sourcePath);
    }).title = "Закрыть карточку";
    renderStatblock(slot.createDiv(), picked.sb, mode);
  }
}

const STATUS_LABEL: Record<string, string> = {
  ok: "в строю",
  stunned: "оглушён",
  critical: "критично",
  dead: "выбыл",
};

function hpCell(cur: number, max: number): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "fz-hp";
  const text = document.createElement("span");
  text.textContent = `${cur}/${max}`;
  wrap.appendChild(text);
  const track = document.createElement("div");
  track.className = "fz-bar";
  const fill = document.createElement("div");
  fill.className = "fz-bar-fill";
  fill.style.width = `${max > 0 ? Math.round((cur / max) * 100) : 0}%`;
  track.appendChild(fill);
  wrap.appendChild(track);
  return wrap;
}

function btn(
  parent: HTMLElement,
  label: string,
  extraCls: string,
  onClick: (evt?: MouseEvent) => void,
): HTMLButtonElement {
  const b = parent.createEl("button", { text: label, cls: `fz-btn ${extraCls}`.trim() });
  b.addEventListener("click", (evt) => onClick(evt));
  return b;
}

function select(parent: HTMLElement, options: Array<[string, string]>): HTMLSelectElement {
  const s = parent.createEl("select");
  for (const [v, t] of options) s.createEl("option", { value: v, text: t });
  return s;
}

/* ---------- заметка: компактная таблица ---------- */

export interface EncounterSummary {
  name: string;
  creatures: Array<{ count: number; name: string }>;
  players: string[];
}

/** Что показать в заметке: название, противники с числом, игроки. */
export function summarizeEncounter(source: string): EncounterSummary {
  const spec = parseSpec(source);
  const creatures: Array<{ count: number; name: string }> = [];
  const players: string[] = [];
  for (const entry of spec.combatants) {
    const p = parseEntry(entry);
    if (!p) continue;
    const name = nameOf(p.raw) || "?";
    if (p.raw.pc) players.push(name);
    else creatures.push({ count: p.count, name });
  }
  return { name: spec.name, creatures, players };
}

const ENCOUNTER_BLOCK_RE = /^```fuzion-encounter[^\n]*\r?\n([\s\S]*?)\r?\n```[ \t]*\r?$/gm;

/** Текст блока fuzion-encounter с нужным именем из текста заметки. */
export function findEncounterSource(noteText: string, name: string): string | null {
  for (const m of noteText.matchAll(ENCOUNTER_BLOCK_RE)) {
    try {
      if (parseSpec(m[1]).name === name) return m[1];
    } catch {
      // Ошибочный блок пропускаем, остальные ищем дальше.
    }
  }
  return null;
}

/** Компактная таблица в заметке: Название · Противники · Игроки · кнопки открытия трекера. */
export function renderEncounterNote(host: TrackerHost, el: HTMLElement, source: string, sourcePath: string): void {
  el.empty();
  el.addClass("fz-encounter-note");
  let info: EncounterSummary;
  try {
    info = summarizeEncounter(source);
  } catch (e) {
    el.createDiv({ cls: "fz-error", text: `Ошибка YAML: ${(e as Error).message}` });
    return;
  }

  const table = el.createEl("table", { cls: "fz-note-table" });
  const head = table.createEl("thead").createEl("tr");
  for (const t of ["Название", "Противники", "Игроки", "Трекер"]) head.createEl("th", { text: t });

  const row = table.createEl("tbody").createEl("tr");
  row.createEl("td", { text: info.name });

  const cr = row.createEl("td");
  if (info.creatures.length) {
    const ul = cr.createEl("ul", { cls: "fz-note-list" });
    for (const c of info.creatures) {
      const li = ul.createEl("li");
      li.createEl("b", { text: String(c.count) });
      li.createSpan({ text: ` ${c.name}` });
    }
  } else {
    cr.createSpan({ cls: "fz-meta", text: "нет" });
  }

  const pl = row.createEl("td");
  if (info.players.length) {
    const ul = pl.createEl("ul", { cls: "fz-note-list" });
    for (const p of info.players) ul.createEl("li", { text: p });
  } else {
    pl.createSpan({ cls: "fz-meta", text: "нет" });
  }

  const launch = row.createEl("td", { cls: "fz-launch" });
  // ⚔ — сброс и старт с партией; ＋ — добавить записи таблицы без сброса.
  const open = (mode: PanelMode) => () => host.openPanel?.(sourcePath, info.name, mode);
  btn(launch, "⚔", "fz-btn-icon", open("start")).title = "Открыть трекер: сброс и выбор партии";
  btn(launch, "＋", "fz-btn-icon", open("add")).title = "Добавить персонажей из таблицы в трекер";
}
