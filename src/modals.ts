import { App, Modal } from "obsidian";
import { ConditionDef, PartyDef } from "./core";

/** Выбор партии. onPick(null) — без партии. */
export class PartyPickModal extends Modal {
  constructor(
    app: App,
    private opts: { parties: PartyDef[]; noneLabel: string; onPick: (party: PartyDef | null) => void },
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "Выберите партию" });
    if (!this.opts.parties.length) {
      contentEl.createDiv({ cls: "fz-meta", text: "Партии не заданы. Добавьте их в настройках плагина." });
    }
    for (const p of this.opts.parties) {
      const b = contentEl.createEl("button", { text: `${p.name} (${p.members.length})`, cls: "fz-btn fz-btn-primary" });
      b.addEventListener("click", () => {
        this.close();
        this.opts.onPick(p);
      });
    }
    const none = contentEl.createEl("button", { text: this.opts.noneLabel, cls: "fz-btn" });
    none.addEventListener("click", () => {
      this.close();
      this.opts.onPick(null);
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Выбор состояний для одного участника. */
export class ConditionsModal extends Modal {
  constructor(
    app: App,
    private opts: { title: string; defs: ConditionDef[]; active: string[]; onSave: (ids: string[]) => void },
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: `Состояния: ${this.opts.title}` });
    const boxes = new Map<string, HTMLInputElement>();
    for (const d of this.opts.defs) {
      const row = contentEl.createDiv({ cls: "fz-cond-row" });
      const cb = row.createEl("input", { attr: { type: "checkbox" } });
      cb.checked = this.opts.active.includes(d.id);
      boxes.set(d.id, cb);
      const label = row.createEl("label");
      label.createEl("b", { text: d.name });
      label.createSpan({
        cls: "fz-meta",
        text: d.dexPenalty ? `  DEX ${d.dexPenalty}` : "  без штрафа DEX",
      });
      if (d.note) row.createDiv({ cls: "fz-meta", text: d.note });
    }
    if (!this.opts.defs.length) {
      contentEl.createDiv({ cls: "fz-meta", text: "Состояний нет. Добавьте их в настройках плагина." });
    }
    const save = contentEl.createEl("button", { text: "Сохранить", cls: "fz-btn fz-btn-primary" });
    save.addEventListener("click", () => {
      const ids = this.opts.defs.filter((d) => boxes.get(d.id)?.checked).map((d) => d.id);
      this.close();
      this.opts.onSave(ids);
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
