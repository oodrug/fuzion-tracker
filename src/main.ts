import { App, Editor, Notice, Plugin, PluginSettingTab, Setting, TFile, parseYaml, requestUrl } from "obsidian";
import { Bestiary, BestiaryFile, BestiaryIndex } from "./bestiary";
import { ConditionDef, DEFAULT_CONDITIONS, Edition, PartyDef, resolveRaw, stripYamlTags, InitiativeRoll, InitiativeGrouping } from "./core";
import { renderStatblock } from "./render";
import { FuzionTrackerView, VIEW_TYPE } from "./panel";
import { EncounterState, findEncounterSource, PanelMode, renderEncounterNote, TrackerHost } from "./tracker";
import { checkForUpdate, DEFAULT_REPO, Fetcher, installRelease, ReleaseAssets, UpdateCheck } from "./updates";

interface FuzionSettings {
  defaultEdition: Edition;
  /** Перехватывать блоки ```statblock (формат Fantasy Statblocks). Нужна перезагрузка плагина. */
  takeOverStatblock: boolean;
  /** Папка с юнитами для блоков fuzion-encounter. Пусто — всё хранилище. */
  bestiaryFolder: string;
  /** Бросок инициативы: 1d10 + DEX или 3d6 + боевая характеристика + модификатор. */
  initiativeRoll: InitiativeRoll;
  /** each — каждому участнику отдельно; group — один бросок на участников с одинаковым именем. */
  initiativeGrouping: InitiativeGrouping;
  /** Репозиторий GitHub для обновлений, в виде owner/repo. Пусто — проверка выключена. */
  githubRepo: string;
  /** Партии игроков: название и имена персонажей. */
  parties: PartyDef[];
  /** Состояния трекера с штрафами к DEX. */
  conditions: ConditionDef[];
}

interface PluginData {
  settings: FuzionSettings;
  encounters: Record<string, EncounterState>;
}

const DEFAULT_DATA: PluginData = {
  settings: {
    defaultEdition: "generic",
    takeOverStatblock: false,
    bestiaryFolder: "",
    initiativeRoll: "1d10",
    initiativeGrouping: "each",
    githubRepo: DEFAULT_REPO,
    parties: [],
    conditions: JSON.parse(JSON.stringify(DEFAULT_CONDITIONS)) as ConditionDef[],
  },
  encounters: {},
};

const TPL_STATBLOCK = `\`\`\`fuzion-statblock
name: Российский офицер
size: Средний
type: Человек
edition: generic            # generic или instant
hp: 20                      # Hits (необязательно, по умолчанию BOD×5)
stun: 20                    # Stun (необязательно, по умолчанию = Hits)
modifier: 3                 # модификатор инициативы
speed: "5 MOVE"             # скорость текстом (необязательно)
languages: "Немецкий"
stats:                      # характеристики FUZION
  INT: 4
  WILL: 3
  PRE: 3
  REF: 5
  DEX: 4                    # для pEV и pMD
  TECH: 3
  STR: 3
  CON: 3
  BOD: 4
  MOVE: 5
skills:                     # навыки: стандартные и свои, на русском
  Холодное оружие: 4        # pMD = Холодное оружие + DEX + 5
  Огнестрельное оружие: 4
  Уклонение: 3              # pEV = Уклонение + DEX + 5
armor: 0
attacks:                    # структурированные атаки (для бросков)
  - name: Нож
    skill: Холодное оружие
    kind: melee             # melee → бьёт pMD, ranged → бьёт pEV
    damage: 1d6 lethal
    flat: 4
talents: [Командир]
complications: [Фанатичный служака]
notes: Выбранный союзник может совершить ещё одно действие.
\`\`\`
`;

const TPL_ENCOUNTER = `\`\`\`fuzion-encounter
name: Засада в лесу
combatants:
  - "3: Гоблин-разведчик"
  - name: Аэлин
    pc: true
    base: Аэлин
\`\`\`
`;

export default class FuzionPlugin extends Plugin {
  data: PluginData = DEFAULT_DATA;
  private index = new BestiaryIndex((src) => parseYaml(src));

  async onload(): Promise<void> {
    await this.loadAllData();

    this.addSettingTab(new FuzionSettingTab(this.app, this));

    const renderBlock = async (source: string, el: HTMLElement) => {
      el.empty();
      try {
        const raw = (parseYaml(stripYamlTags(source)) ?? {}) as Record<string, unknown>;
        const bestiary = await this.scanBestiary(this.data.settings.bestiaryFolder);
        const { sb } = resolveRaw(raw, bestiary, this.data.settings.defaultEdition);
        renderStatblock(el, sb, this.data.settings.initiativeRoll);
      } catch (e) {
        el.createDiv({ cls: "fz-error", text: `Ошибка статблока: ${(e as Error).message}` });
      }
    };
    this.registerMarkdownCodeBlockProcessor("fuzion-statblock", (source, el) => renderBlock(source, el));
    if (this.data.settings.takeOverStatblock) {
      this.registerMarkdownCodeBlockProcessor("statblock", (source, el) => renderBlock(source, el));
    }

    this.registerView(
      VIEW_TYPE,
      (leaf) => new FuzionTrackerView(leaf, { load: (sourcePath, name) => this.loadEncounter(sourcePath, name) }),
    );

    this.registerMarkdownCodeBlockProcessor("fuzion-encounter", (source, el, ctx) => {
      renderEncounterNote(this.trackerHost(this.data.settings.bestiaryFolder), el, source, ctx.sourcePath);
    });

    this.addCommand({
      id: "insert-fuzion-statblock",
      name: "Вставить статблок FUZION",
      editorCallback: (editor: Editor) => editor.replaceSelection(TPL_STATBLOCK),
    });
    this.addCommand({
      id: "insert-fuzion-encounter",
      name: "Вставить трекер инициативы FUZION",
      editorCallback: (editor: Editor) => editor.replaceSelection(TPL_ENCOUNTER),
    });
    this.addCommand({
      id: "fuzion-roll-initiative-info",
      name: "FUZION: напомнить правила броска",
      callback: () =>
        new Notice("3d6: Характеристика + Навык + 3d6 против DV. Атака: Combat + Навык + 3d6 против Combat + Evasion + 10."),
    });
  }

  /**
   * Юниты из папки (или всего хранилища): блоки ```fuzion-statblock и заметки
   * с frontmatter fuzion-statblock: true. Разбор кэшируется по mtime.
   */
  async scanBestiary(folder: string): Promise<Bestiary> {
    const files: BestiaryFile[] = this.app.vault.getMarkdownFiles().map((f: TFile) => ({
      path: f.path,
      basename: f.basename,
      mtime: f.stat.mtime,
      read: () => this.app.vault.cachedRead(f),
      frontmatter: this.app.metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined,
    }));
    return this.index.scan(files, folder);
  }

  /** Окружение трекера для одного блока: юниты берутся из заданной папки. */
  trackerHost(folder: string): TrackerHost {
    let bestiary: Bestiary = new Map();
    let list: Array<{ name: string }> = [];
    return {
      app: this.app,
      getBestiary: () => bestiary,
      getBestiaryList: () => list,
      refreshBestiary: async () => {
        bestiary = await this.scanBestiary(folder);
        list = listOf(bestiary);
      },
      getParties: () => this.data.settings.parties,
      getInitiativeRoll: () => this.data.settings.initiativeRoll,
      getInitiativeGrouping: () => this.data.settings.initiativeGrouping,
      getConditions: () => this.data.settings.conditions,
      openPanel: (sourcePath, name, mode) => void this.openPanel(sourcePath, name, mode),
      getDefaultEdition: () => this.data.settings.defaultEdition,
      getState: (key) => this.data.encounters[key],
      setState: async (key, state) => {
        this.data.encounters[key] = state;
        await this.saveAllData();
      },
      deleteState: async (key) => {
        delete this.data.encounters[key];
        await this.saveAllData();
      },
    };
  }

  /** Открывает трекер в правой панели. Одна панель переиспользуется. */
  async openPanel(sourcePath: string, name: string, mode: PanelMode): Promise<void> {
    const leaf =
      this.app.workspace.getLeavesOfType(VIEW_TYPE)[0] ?? this.app.workspace.getRightLeaf(false);
    if (!leaf) return;
    await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { sourcePath, name, mode } });
    void this.app.workspace.revealLeaf(leaf);
  }

  /** Текст блока fuzion-encounter для панели и его трекер. */
  async loadEncounter(sourcePath: string, name: string): Promise<{ source: string; host: TrackerHost } | null> {
    const file = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(file instanceof TFile)) return null;
    const source = findEncounterSource(await this.app.vault.cachedRead(file), name);
    if (source === null) return null;
    const host = this.trackerHost(encounterFolder(source) ?? this.data.settings.bestiaryFolder);
    await host.refreshBestiary?.();
    return { source, host };
  }

  async loadAllData(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<PluginData> | null;
    const defaults = JSON.parse(JSON.stringify(DEFAULT_DATA.settings)) as FuzionSettings;
    this.data = {
      settings: { ...defaults, ...(loaded?.settings ?? {}) },
      encounters: { ...(loaded?.encounters ?? {}) },
    };
  }

  async saveAllData(): Promise<void> {
    await this.saveData(this.data);
  }

  /** Загрузка по сети для модуля updates: без выбрасывания исключений на кодах ошибок. */
  readonly fetchUrl: Fetcher = async (url) => {
    const r = await requestUrl({ url, throw: false });
    return { status: r.status, text: r.text };
  };

  /** Проверка наличия новой версии в репозитории из настроек. */
  async checkUpdates(): Promise<UpdateCheck> {
    return checkForUpdate(this.data.settings.githubRepo, this.manifest.version, this.fetchUrl);
  }

  /** Установка релиза в папку плагина и перезагрузка плагина. */
  async installUpdate(check: { assets: ReleaseAssets }): Promise<string[]> {
    const adapter = this.app.vault.adapter;
    const written = await installRelease(
      check.assets,
      this.manifest.id,
      this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`,
      this.fetchUrl,
      (path, content) => adapter.write(path, content),
    );
    // Перезагрузка: Obsidian сам не подхватывает новый main.js до отключения и включения плагина
    const plugins = (this.app as unknown as { plugins: { disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> } }).plugins;
    await plugins.disablePlugin(this.manifest.id);
    await plugins.enablePlugin(this.manifest.id);
    return written;
  }
}

/** Новый id состояния. */
function newConditionId(): string {
  return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Имена юнитов для выпадающего списка, по алфавиту. */
function listOf(bestiary: Bestiary): Array<{ name: string }> {
  const seen = new Set<string>();
  const out: Array<{ name: string }> = [];
  for (const raw of bestiary.values()) {
    const name = String(raw.name ?? "");
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push({ name });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "ru"));
}

/** Поле folder в блоке fuzion-encounter (если задано). */
function encounterFolder(source: string): string | undefined {
  try {
    const data = parseYaml(stripYamlTags(source)) as Record<string, unknown> | null;
    return typeof data?.folder === "string" ? data.folder : undefined;
  } catch {
    return undefined;
  }
}

class FuzionSettingTab extends PluginSettingTab {
  plugin: FuzionPlugin;

  constructor(app: App, plugin: FuzionPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "FUZION Statblocks & Initiative" });

    new Setting(containerEl)
      .setName("Редакция по умолчанию")
      .setDesc("Generic FUZION — 9 характеристик + Move. Instant FUZION — упрощённые 3 группы.")
      .addDropdown((dd) =>
        dd
          .addOption("generic", "Generic FUZION")
          .addOption("instant", "Instant FUZION")
          .setValue(this.plugin.data.settings.defaultEdition)
          .onChange(async (v) => {
            this.plugin.data.settings.defaultEdition = v as Edition;
            await this.plugin.saveAllData();
          }),
      );

    new Setting(containerEl)
      .setName("Перехватывать ```statblock")
      .setDesc("Показывать блоки ```statblock (как в Fantasy Statblocks) карточкой FUZION. Не включайте вместе с Fantasy Statblocks. После изменения перезагрузите плагин.")
      .addToggle((tg) =>
        tg.setValue(this.plugin.data.settings.takeOverStatblock).onChange(async (v) => {
          this.plugin.data.settings.takeOverStatblock = v;
          await this.plugin.saveAllData();
        }),
      );

    new Setting(containerEl)
      .setName("Папка с юнитами")
      .setDesc(
        "Блок fuzion-encounter берёт юнитов из блоков ```fuzion-statblock этой папки. Пусто — из всего хранилища. В самом блоке можно указать folder: для другой папки.",
      )
      .addText((t) =>
        t
          .setPlaceholder("например, FUZION/Бестиарий")
          .setValue(this.plugin.data.settings.bestiaryFolder)
          .onChange(async (v) => {
            this.plugin.data.settings.bestiaryFolder = v.trim();
            await this.plugin.saveAllData();
          }),
      );

    new Setting(containerEl)
      .setName("Бросок инициативы")
      .setDesc("1d10 + DEX — по умолчанию. 3d6 — боевая характеристика (REF, в Instant — COMBAT) + модификатор инициативы юнита + 3d6.")
      .addDropdown((dd) =>
        dd
          .addOption("1d10", "1d10 + DEX")
          .addOption("3d6", "3d6 + боевая + модификатор")
          .setValue(this.plugin.data.settings.initiativeRoll)
          .onChange(async (v) => {
            this.plugin.data.settings.initiativeRoll = v as InitiativeRoll;
            await this.plugin.saveAllData();
          }),
      );

    new Setting(containerEl)
      .setName("Группировка броска инициативы")
      .setDesc("Каждому — каждый участник бросает сам. Одинаковым — участники с одинаковым именем (например, гоблины) получают один бросок на всех.")
      .addDropdown((dd) =>
        dd
          .addOption("each", "Каждому персонажу отдельно")
          .addOption("group", "Один бросок на одинаковых")
          .setValue(this.plugin.data.settings.initiativeGrouping)
          .onChange(async (v) => {
            this.plugin.data.settings.initiativeGrouping = v as InitiativeGrouping;
            await this.plugin.saveAllData();
          }),
      );

    this.displayUpdates(containerEl);
    this.displayParties(containerEl);
    this.displayConditions(containerEl);

    new Setting(containerEl)
      .setName("Состояние трекеров")
      .setDesc("Сбрасывает урон, инициативу и добавленных участников во всех блоках fuzion-encounter.")
      .addButton((b) =>
        b.setButtonText("Очистить все энкаунтеры").onClick(async () => {
          this.plugin.data.encounters = {};
          await this.plugin.saveAllData();
          new Notice("Состояния энкаунтеров очищены");
        }),
      );
  }

  /** Обновления: репозиторий GitHub, проверка и установка в один клик. */
  private displayUpdates(containerEl: HTMLElement): void {
    containerEl.createEl("h3", { text: "Обновления с GitHub" });

    new Setting(containerEl)
      .setName("Репозиторий")
      .setDesc("Адрес в виде owner/repo или ссылка github.com/owner/repo. Репозиторий должен быть публичным, иначе файлы релиза не скачаются.")
      .addText((t) =>
        t
          .setPlaceholder("oodrug/fuzion-tracker")
          .setValue(this.plugin.data.settings.githubRepo)
          .onChange(async (v) => {
            this.plugin.data.settings.githubRepo = v.trim();
            await this.plugin.saveAllData();
          }),
      );

    const result = new Setting(containerEl)
      .setName("Версия")
      .setDesc(`Установлена: ${this.plugin.manifest.version}`);

    const renderControls = (check?: UpdateCheck): void => {
      result.controlEl.empty();
      result.addButton((b) =>
        b.setButtonText("Проверить обновления").onClick(async () => {
          b.setDisabled(true);
          const next = await this.plugin.checkUpdates();
          renderControls(next);
          this.showUpdateResult(result, next);
        }),
      );
      if (check?.kind === "available") {
        const latest = check;
        result.addButton((b) =>
          b.setButtonText("Установить").setCta().onClick(async () => {
            b.setDisabled(true);
            try {
              await this.plugin.installUpdate(latest);
              new Notice(`FUZION: установлена версия ${latest.latest}`);
            } catch (e) {
              new Notice(`Не удалось установить обновление: ${(e as Error).message}`);
              b.setDisabled(false);
            }
          }),
        );
      }
    };
    renderControls();
  }

  private showUpdateResult(setting: Setting, check: UpdateCheck): void {
    switch (check.kind) {
      case "no-repo":
        setting.setDesc("Сначала укажите репозиторий выше.");
        return;
      case "invalid-repo":
        setting.setDesc(`Не удалось разобрать адрес «${check.value}». Нужен вид owner/repo.`);
        return;
      case "error":
        setting.setDesc(`Проверка не удалась: ${check.message}`);
        return;
      case "current":
        setting.setDesc(`Установлена последняя версия (${check.version}). Новых релизов нет.`);
        return;
      case "available":
        setting.setDesc(`Доступна версия ${check.latest} (установлена ${check.version}). Установка заменит main.js, manifest.json и styles.css.`);
        return;
    }
  }

  /** Партии: название и имена персонажей через запятую. */
  private displayParties(containerEl: HTMLElement): void {
    const settings = this.plugin.data.settings;
    containerEl.createEl("h3", { text: "Партии игроков" });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Имена персонажей, как у юнитов в бестиарии. Партию выбирают при старте трекера и кнопкой «👥 Партия».",
    });
    settings.parties.forEach((party, i) => {
      const row = new Setting(containerEl).setName(`Партия ${i + 1}`);
      row.addText((t) =>
        t.setPlaceholder("Название").setValue(party.name).onChange(async (v) => {
          party.name = v.trim();
          await this.plugin.saveAllData();
        }),
      );
      row.addTextArea((t) =>
        t
          .setPlaceholder("Персонажи через запятую")
          .setValue(party.members.join(", "))
          .onChange(async (v) => {
            party.members = v.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
            await this.plugin.saveAllData();
          }),
      );
      row.addExtraButton((b) =>
        b.setIcon("trash").setTooltip("Удалить партию").onClick(async () => {
          settings.parties.splice(i, 1);
          await this.plugin.saveAllData();
          this.display();
        }),
      );
    });
    new Setting(containerEl).addButton((b) =>
      b.setButtonText("+ Партия").onClick(async () => {
        settings.parties.push({ name: `Партия ${settings.parties.length + 1}`, members: [] });
        await this.plugin.saveAllData();
        this.display();
      }),
    );
  }

  /** Состояния: редактирование, копирование, удаление, добавление. */
  private displayConditions(containerEl: HTMLElement): void {
    const settings = this.plugin.data.settings;
    containerEl.createEl("h3", { text: "Состояния" });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Штраф к DEX снижает pEV и pMD персонажа, когда состояние выставлено в трекере. Значение с минусом, например −5.",
    });
    settings.conditions.forEach((c, i) => {
      const row = new Setting(containerEl).setName(c.name || "Без названия");
      row.setDesc(c.note ?? "");
      row.addText((t) =>
        t.setPlaceholder("Название").setValue(c.name).onChange(async (v) => {
          c.name = v.trim();
          await this.plugin.saveAllData();
        }),
      );
      row.addText((t) => {
        t.inputEl.type = "number";
        t.inputEl.style.width = "5em";
        t.setPlaceholder("DEX").setValue(String(c.dexPenalty)).onChange(async (v) => {
          c.dexPenalty = parseInt(v, 10) || 0;
          await this.plugin.saveAllData();
        });
      });
      row.addExtraButton((b) =>
        b.setIcon("copy").setTooltip("Копировать состояние").onClick(async () => {
          settings.conditions.splice(i + 1, 0, { ...c, id: newConditionId(), name: `${c.name} (копия)` });
          await this.plugin.saveAllData();
          this.display();
        }),
      );
      row.addExtraButton((b) =>
        b.setIcon("trash").setTooltip("Удалить состояние").onClick(async () => {
          settings.conditions.splice(i, 1);
          await this.plugin.saveAllData();
          this.display();
        }),
      );
    });
    new Setting(containerEl)
      .addButton((b) =>
        b.setButtonText("+ Состояние").onClick(async () => {
          settings.conditions.push({ id: newConditionId(), name: "Новое состояние", dexPenalty: 0 });
          await this.plugin.saveAllData();
          this.display();
        }),
      )
      .addButton((b) =>
        b.setButtonText("Вернуть стандартные").onClick(async () => {
          settings.conditions = JSON.parse(JSON.stringify(DEFAULT_CONDITIONS)) as ConditionDef[];
          await this.plugin.saveAllData();
          this.display();
        }),
      );
  }
}


