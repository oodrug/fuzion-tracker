// Заглушка модуля obsidian для запуска логики в Node.
export function parseYaml(s: string): unknown { return JSON.parse(s); }
export function stringifyYaml(o: unknown): string { return JSON.stringify(o); }
export class Modal {}
export class Notice { constructor(_m: string) {} }
export class Setting {}
export class PluginSettingTab {}
export class Plugin {}
export class App {}
export type Editor = unknown;
export class Menu {
  addItem(_cb: unknown): this { return this; }
  addSeparator(): this { return this; }
  showAtMouseEvent(_e: unknown): void {}
}
