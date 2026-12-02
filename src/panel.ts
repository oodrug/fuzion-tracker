import { ItemView, ViewStateResult, WorkspaceLeaf } from "obsidian";
import { PanelMode, renderTracker, TrackerHost } from "./tracker";

export const VIEW_TYPE = "fuzion-tracker";

/** Что показывать в панели: заметка и имя трекера в ней. */
export interface PanelState {
  sourcePath: string;
  name: string;
  mode?: PanelMode;
}

/** Загрузка трекера по заметке и имени (делает плагин). */
export interface PanelDeps {
  load(sourcePath: string, name: string): Promise<{ source: string; host: TrackerHost } | null>;
}

export class FuzionTrackerView extends ItemView {
  private state: PanelState | null = null;

  constructor(leaf: WorkspaceLeaf, private deps: PanelDeps) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.state ? `Трекер: ${this.state.name}` : "Трекер инициативы";
  }

  getIcon(): string {
    return "swords";
  }

  getState(): Record<string, unknown> {
    return this.state ? { ...this.state } : {};
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const s = state as Partial<PanelState> | null;
    this.state = s && typeof s.sourcePath === "string" && typeof s.name === "string"
      ? { sourcePath: s.sourcePath, name: s.name, mode: s.mode ?? "view" }
      : null;
    await super.setState(state, result);
    await this.draw();
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("fz-panel");
    await this.draw();
  }

  private async draw(): Promise<void> {
    const el = this.contentEl;
    el.empty();
    el.addClass("fz-panel");
    if (!this.state) {
      el.createDiv({ cls: "fz-empty", text: "Откройте трекер кнопкой ⚔ в заметке с блоком fuzion-encounter." });
      return;
    }
    const found = await this.deps.load(this.state.sourcePath, this.state.name);
    if (!found) {
      el.createDiv({
        cls: "fz-error",
        text: `Трекер «${this.state.name}» не найден в заметке ${this.state.sourcePath}. Возможно, блок переименован или удалён.`,
      });
      return;
    }
    // Режим старта или добавления срабатывает один раз: дальше панель просто показывает трекер.
    const mode = this.state.mode ?? "view";
    this.state.mode = "view";
    renderTracker(found.host, el, found.source, this.state.sourcePath, { mode });
  }
}
