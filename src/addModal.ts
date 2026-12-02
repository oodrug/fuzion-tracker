import { App, Modal, Notice, Setting, stringifyYaml } from "obsidian";
import { Edition, STANDARD_SKILLS_RU, characteristicsFor, MOVE_KEY, derive, normalizeStatblock } from "./core";

export interface AddedRaw {
  raw: Record<string, unknown>;
  count: number;
}

export interface AddModalOptions {
  bestiary: Array<{ name: string }>;
  defaultEdition: Edition;
  onSubmit: (entry: AddedRaw) => void;
}

const TEMPLATE_FOLDER = "FUZION/Бестиарий";
const SKILL_LIST_ID = "fz-skill-list";

interface SkillRow {
  name: string;
  level: string;
}
interface ActionRow {
  name: string;
  desc: string;
}

/**
 * Форма участника повторяет поля блока statblock (Fantasy Statblocks),
 * но все значения верхнего блока пустые: заполняется только то, что нужно.
 * Внизу — предпросмотр блока, который получится в заметке.
 */
export interface Form {
  source: string;
  edition: Edition;
  name: string;
  size: string;
  type: string;
  hp: string;
  stun: string;
  modifier: string;
  speed: string;
  languages: string;
  stats: Record<string, string>;
  skills: SkillRow[];
  armor: string;
  actions: ActionRow[];
  talents: string[];
  complications: string[];
  notes: string;
  count: string;
  pc: boolean;
  saveTemplate: boolean;
}

const PLACEHOLDERS = {
  name: "Например, Российский офицер",
  size: "Средний",
  type: "Человек",
  hp: "20",
  stun: "как Hits",
  modifier: "3",
  speed: "5 MOVE",
  languages: "Немецкий",
};

/** Блок в том же порядке полей, что и в Fantasy Statblocks. Пустые поля не выводятся. */
export function formToBlock(f: Form): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  const put = (k: string, v: string) => {
    if (v.trim()) raw[k] = v.trim();
  };
  const putNum = (k: string, v: string) => {
    const n = parseInt(v, 10);
    if (Number.isFinite(n)) raw[k] = n;
  };
  if (f.source) {
    raw.base = f.source;
  }
  put("name", f.name);
  if (!f.source) {
    put("size", f.size);
    put("type", f.type);
    raw.edition = f.edition;
  }
  putNum("hp", f.hp);
  putNum("stun", f.stun);
  putNum("modifier", f.modifier);
  put("speed", f.speed);
  put("languages", f.languages);

  if (!f.source) {
    const stats: Record<string, number> = {};
    for (const [k, v] of Object.entries(f.stats)) {
      const n = parseInt(v, 10);
      if (Number.isFinite(n)) stats[k] = n;
    }
    if (Object.keys(stats).length) raw.stats = stats;

    const skills: Record<string, number> = {};
    for (const s of f.skills) {
      const n = parseInt(s.level, 10);
      if (s.name.trim() && Number.isFinite(n)) skills[s.name.trim()] = n;
    }
    if (Object.keys(skills).length) raw.skills = skills;
  }

  if (f.armor.trim()) raw.armor = parseInt(f.armor, 10) || 0;

  const actions = f.actions.filter((a) => a.name.trim() || a.desc.trim());
  if (actions.length) raw.actions = actions.map((a) => ({ name: a.name.trim(), desc: a.desc.trim() }));

  if (!f.source) {
    const talents = f.talents.map((t) => t.trim()).filter(Boolean);
    if (talents.length) raw.talents = talents;
    const compl = f.complications.map((t) => t.trim()).filter(Boolean);
    if (compl.length) raw.complications = compl;
    if (f.notes.trim()) raw.notes = f.notes.trim();
  }
  if (f.pc) raw.pc = true;
  return raw;
}

export class AddParticipantModal extends Modal {
  private opts: AddModalOptions;
  private f: Form;
  private previewEl: HTMLElement | null = null;
  private defenseEl: HTMLElement | null = null;

  constructor(app: App, opts: AddModalOptions) {
    super(app);
    this.opts = opts;
    this.f = {
      source: "",
      edition: opts.defaultEdition,
      name: "",
      size: "",
      type: "",
      hp: "",
      stun: "",
      modifier: "",
      speed: "",
      languages: "",
      stats: {},
      skills: [],
      armor: "",
      actions: [],
      talents: [],
      complications: [],
      notes: "",
      count: "1",
      pc: false,
      saveTemplate: false,
    };
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("fz-modal");
    contentEl.createEl("h2", { text: "Добавить участника" });

    // Подсказки стандартных навыков (можно вводить и свои названия)
    const dl = contentEl.createEl("datalist", { attr: { id: SKILL_LIST_ID } });
    for (const s of STANDARD_SKILLS_RU) dl.createEl("option", { value: s });

    const body = contentEl.createDiv();
    const draw = () => {
      body.empty();
      this.drawBody(body, draw);
      this.updatePreview();
    };
    draw();

    const footer = contentEl.createDiv({ cls: "fz-modal-footer" });
    footer.createEl("button", { text: "Отмена" }).addEventListener("click", () => this.close());
    footer.createEl("button", { text: "Добавить в бой", cls: "mod-cta" }).addEventListener("click", () => void this.submit());
  }

  onClose(): void {
    this.contentEl.empty();
  }

  /* ---------- разметка ---------- */

  private drawBody(root: HTMLElement, rerender: () => void): void {
    new Setting(root)
      .setName("Источник")
      .setDesc("Новый участник или шаблон из бестиария")
      .addDropdown((dd) => {
        dd.addOption("", "— новый участник —");
        for (const b of this.opts.bestiary) dd.addOption(b.name, b.name);
        dd.setValue(this.f.source).onChange((v) => {
          this.f.source = v;
          rerender();
        });
      });

    if (this.f.source) {
      this.drawFromBestiary(root);
    } else {
      this.drawNew(root, rerender);
    }

    this.drawBattleSettings(root);

    root.createEl("h4", { text: "Предпросмотр блока" });
    this.previewEl = root.createEl("pre", { cls: "fz-preview" });
  }

  /** Шаблон из бестиария: только переопределения. */
  private drawFromBestiary(root: HTMLElement): void {
    root.createEl("p", {
      cls: "fz-modal-hint",
      text: "Характеристики и навыки берутся из шаблона. Ниже можно переопределить Здоровье, Stun и броню для этого участника.",
    });
    const grid = root.createDiv({ cls: "fz-grid-3" });
    this.field(grid, "Здоровье (пусто — по шаблону)", this.f.hp, (v) => (this.f.hp = v), "20", "number");
    this.field(grid, "Stun (пусто — по шаблону)", this.f.stun, (v) => (this.f.stun = v), "как Hits", "number");
    this.field(grid, "Броня (пусто — по шаблону)", this.f.armor, (v) => (this.f.armor = v), "0", "number");
  }

  /** Новый участник: поля в порядке блока statblock. */
  private drawNew(root: HTMLElement, rerender: () => void): void {
    root.createEl("h4", { text: "Верхний блок" });
    const top = root.createDiv({ cls: "fz-grid-2" });
    this.field(top, "Имя", this.f.name, (v) => (this.f.name = v), PLACEHOLDERS.name);
    this.field(top, "Размер", this.f.size, (v) => (this.f.size = v), PLACEHOLDERS.size);
    this.field(top, "Тип", this.f.type, (v) => (this.f.type = v), PLACEHOLDERS.type);
    this.field(top, "Здоровье (Hits)", this.f.hp, (v) => (this.f.hp = v), PLACEHOLDERS.hp, "number");
    this.field(top, "Stun", this.f.stun, (v) => (this.f.stun = v), PLACEHOLDERS.stun, "number");
    this.field(top, "Модификатор инициативы", this.f.modifier, (v) => (this.f.modifier = v), PLACEHOLDERS.modifier, "number");
    this.field(top, "Скорость", this.f.speed, (v) => (this.f.speed = v), PLACEHOLDERS.speed);
    this.field(top, "Языки", this.f.languages, (v) => (this.f.languages = v), PLACEHOLDERS.languages);

    new Setting(root).setName("Редакция").addDropdown((dd) =>
      dd
        .addOption("generic", "Generic FUZION")
        .addOption("instant", "Instant FUZION")
        .setValue(this.f.edition)
        .onChange((v) => {
          this.f.edition = v as Edition;
          rerender();
        }),
    );

    root.createEl("h4", { text: "Характеристики" });
    const stats = root.createDiv({ cls: "fz-grid-stats" });
    for (const c of characteristicsFor(this.f.edition)) {
      this.field(stats, c.label, this.f.stats[c.key] ?? "", (v) => this.setStat(c.key, v), "3", "number");
    }
    this.field(stats, "Движение", this.f.stats[MOVE_KEY] ?? "", (v) => this.setStat(MOVE_KEY, v), "6", "number");

    const defenseBox = root.createDiv({ cls: "fz-defense" });
    defenseBox.createDiv({ cls: "fz-defense-title", text: "Защита (считается автоматически)" });
    this.defenseEl = defenseBox.createDiv({ cls: "fz-defense-value" });

    root.createEl("h4", { text: "Навыки" });
    root.createEl("p", {
      cls: "fz-modal-hint",
      text: "Выберите стандартный навык из подсказки или введите свой. pEV считается от «Уклонение», pMD — от «Холодное оружие».",
    });
    this.rowList(root, this.f.skills, () => ({ name: "", level: "" }), (row, wrap) => {
      this.textInput(wrap, row.name, (v) => (row.name = v), "Название навыка", "fz-input-wide", SKILL_LIST_ID);
      this.textInput(wrap, row.level, (v) => (row.level = v), "уровень", "fz-input-small", undefined, "number");
    }, "Добавить навык");

    root.createEl("h4", { text: "Действия" });
    root.createEl("p", {
      cls: "fz-modal-hint",
      text: "Как в блоке: имя и описание. Для броска в трекере укажите «+бонус» в начале описания и «Урон XdY» (+Z).",
    });
    this.rowList(root, this.f.actions, () => ({ name: "", desc: "" }), (row, wrap) => {
      this.textInput(wrap, row.name, (v) => (row.name = v), "Имя действия", "fz-input-wide");
      const ta = wrap.createEl("textarea", { cls: "fz-input-desc", attr: { placeholder: "Описание", rows: "2" } });
      ta.value = row.desc;
      ta.addEventListener("input", () => {
        row.desc = ta.value;
        this.updatePreview();
      });
    }, "Добавить действие");

    root.createEl("h4", { text: "Таланты и осложнения" });
    this.stringList(root, this.f.talents, "Талант", "Добавить талант");
    this.stringList(root, this.f.complications, "Осложнение", "Добавить осложнение");

    root.createEl("h4", { text: "Прочее" });
    this.field(root, "Броня (защита от летального урона)", this.f.armor, (v) => (this.f.armor = v), "0", "number");
    const notes = root.createDiv({ cls: "fz-field" });
    notes.createEl("label", { text: "Заметки" });
    const ta = notes.createEl("textarea", { attr: { rows: "2", placeholder: "Произвольный текст" } });
    ta.value = this.f.notes;
    ta.addEventListener("input", () => {
      this.f.notes = ta.value;
      this.updatePreview();
    });
  }

  private drawBattleSettings(root: HTMLElement): void {
    root.createEl("h4", { text: "Для боя" });
    const grid = root.createDiv({ cls: "fz-grid-2" });
    this.field(grid, "Количество", this.f.count, (v) => (this.f.count = v), "1", "number");
    new Setting(grid).setName("Персонаж игрока").addToggle((tg) =>
      tg.setValue(this.f.pc).onChange((v) => {
        this.f.pc = v;
        this.updatePreview();
      }),
    );
    if (!this.f.source) {
      new Setting(root)
        .setName("Сохранить как шаблон в бестиарий")
        .setDesc(`Создаст заметку в «${TEMPLATE_FOLDER}» с блоком fuzion-statblock. Такой юнит виден в трекере из любой папки или из всего хранилища`)
        .addToggle((tg) => tg.setValue(this.f.saveTemplate).onChange((v) => (this.f.saveTemplate = v)));
    }
  }

  /* ---------- помощники ---------- */

  private setStat(key: string, v: string): void {
    this.f.stats[key] = v;
    this.updatePreview();
  }

  private field(
    parent: HTMLElement,
    label: string,
    value: string,
    set: (v: string) => void,
    placeholder: string,
    type: "text" | "number" = "text",
  ): void {
    const wrap = parent.createDiv({ cls: "fz-field" });
    wrap.createEl("label", { text: label });
    const input = wrap.createEl("input", { attr: { type, value, placeholder } });
    input.addEventListener("input", () => {
      set(input.value);
      this.updatePreview();
    });
  }

  private textInput(
    parent: HTMLElement,
    value: string,
    set: (v: string) => void,
    placeholder: string,
    cls: string,
    list?: string,
    type: "text" | "number" = "text",
  ): HTMLInputElement {
    const attr: Record<string, string> = { placeholder, value, type };
    if (list) attr.list = list;
    const input = parent.createEl("input", { cls, attr });
    input.addEventListener("input", () => {
      set(input.value);
      this.updatePreview();
    });
    return input;
  }

  /** Список строк (талант, осложнение): одно поле на строку. */
  private stringList(root: HTMLElement, items: string[], placeholder: string, addLabel: string): void {
    this.rowList(root, items, () => "", (row, wrap, idx) => {
      const input = wrap.createEl("input", { cls: "fz-input-wide", attr: { placeholder, value: row } });
      input.addEventListener("input", () => {
        items[idx] = input.value;
        this.updatePreview();
      });
    }, addLabel);
  }

  /** Динамический список с кнопками добавления и удаления. */
  private rowList<T>(
    root: HTMLElement,
    items: T[],
    factory: () => T,
    fill: (row: T, wrap: HTMLElement, idx: number) => void,
    addLabel: string,
  ): void {
    const box = root.createDiv({ cls: "fz-rows" });
    const draw = () => {
      box.empty();
      items.forEach((row, idx) => {
        const wrap = box.createDiv({ cls: "fz-row-edit" });
        fill(row, wrap, idx);
        const del = wrap.createEl("button", { text: "✕", cls: "fz-row-del" });
        del.addEventListener("click", () => {
          items.splice(idx, 1);
          draw();
          this.updatePreview();
        });
      });
      box.createEl("button", { text: `+ ${addLabel}` }).addEventListener("click", () => {
        items.push(factory());
        draw();
        this.updatePreview();
      });
    };
    draw();
  }

  /* ---------- блок и предпросмотр ---------- */

  private buildBlock(): Record<string, unknown> {
    return formToBlock(this.f);
  }

  private updatePreview(): void {
    const block = this.buildBlock();
    if (this.previewEl) {
      const { pc: _pc, ...shown } = block;
      void _pc;
      const yaml = Object.keys(shown).length ? stringifyYaml(shown) : "# пока пусто\n";
      this.previewEl.setText("```fuzion-statblock\n" + yaml + "```");
    }
    if (this.defenseEl && !this.f.source) {
      try {
        const sb = normalizeStatblock({ ...block, edition: this.f.edition });
        const d = derive(sb);
        this.defenseEl.setText(`pEV ${d.pEV} · pMD ${d.pMD}`);
      } catch {
        this.defenseEl.setText("—");
      }
    }
  }

  /* ---------- сабмит ---------- */

  private async submit(): Promise<void> {
    const count = Math.min(20, Math.max(1, parseInt(this.f.count, 10) || 1));
    const raw = this.buildBlock();

    if (!this.f.source && !this.f.name.trim()) {
      new Notice("Введите имя участника");
      return;
    }
    if (this.f.source && !raw.name) raw.name = this.f.source;

    if (this.f.saveTemplate && !this.f.source) {
      try {
        const path = await this.saveAsTemplate(raw);
        new Notice(`Шаблон сохранён: ${path}`);
      } catch (e) {
        new Notice(`Не удалось сохранить шаблон: ${(e as Error).message}`);
      }
    }

    this.opts.onSubmit({ raw, count });
    this.close();
  }

  private async saveAsTemplate(raw: Record<string, unknown>): Promise<string> {
    const { vault } = this.app;
    const folder = TEMPLATE_FOLDER;
    if (!vault.getAbstractFileByPath(folder)) {
      await vault.createFolder(folder);
    }
    const safe = String(raw.name).replace(/[\\/:*?"<>|#^[\]]/g, "-");
    let path = `${folder}/${safe}.md`;
    let n = 2;
    while (vault.getAbstractFileByPath(path)) {
      path = `${folder}/${safe} ${n}.md`;
      n++;
    }
    const data: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k === "pc" || k === "base") continue;
      data[k] = v;
    }
    const content = `# ${safe}\n\n\`\`\`fuzion-statblock\n${stringifyYaml(data)}\`\`\`\n`;
    await vault.create(path, content);
    return path;
  }
}
