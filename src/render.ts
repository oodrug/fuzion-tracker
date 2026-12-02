import {
  Statblock,
  derive,
  characteristicsFor,
  MOVE_KEY,
  skillLevel,
  dexOf,
  InitiativeRoll,
} from "./core";

/**
 * Карточка юнита в стиле Fantasy Statblocks (читаемый вид):
 * заголовок, строки «Поле значение», разделители, блок «Действия».
 * Характеристики FUZION выводятся ниже «Действий», чтобы верх карточки
 * совпадал с привычным статблоком. Только DOM.
 */
export function renderStatblock(el: HTMLElement, sb: Statblock, initiative: InitiativeRoll = "1d10"): void {
  const d = derive(sb);
  el.addClass("fz-card");
  if (sb.pc) el.addClass("fz-card-pc");

  // Заголовок и подзаголовок
  const head = el.createDiv({ cls: "fz-card-head" });
  if (sb.image) {
    head.createEl("img", { cls: "fz-card-img", attr: { src: sb.image, alt: sb.name } });
  }
  head.createDiv({ cls: "fz-card-title", text: sb.name });
  const sub = [sb.size, sb.type].filter(Boolean).join(", ");
  if (sub) el.createDiv({ cls: "fz-card-sub", text: sub });
  rule(el);

  // Верхний блок — как в образце
  row(el, "Защита", `pEV ${d.pEV} · pMD ${d.pMD}`);
  row(el, "Здоровье", `${d.hits} (Stun ${d.stun})`);
  row(el, "Скорость", sb.speed ?? `${sb.stats[MOVE_KEY]} MOVE`);
  rule(el);
  if (sb.languages) {
    row(el, "Языки", sb.languages);
    rule(el);
  }
  const initText = initiative === "3d6" ? `3d6 ${formatMod(d.combat + sb.modifier)}` : `1d10 ${formatMod(dexOf(sb))}`;
  row(el, "Боевые", `${d.combat}`, "Инициатива", initText);
  rule(el);

  // Действия: текстовые как есть, структурированные атаки — с расчётом
  const structured = sb.attacks.filter((a) => !a.fromAction);
  if (sb.actions.length || structured.length) {
    el.createDiv({ cls: "fz-actions-title", text: "Действия" });
    for (const a of sb.actions) {
      const r = el.createDiv({ cls: "fz-action-row" });
      r.createSpan({ cls: "fz-action-name", text: a.name });
      if (a.desc) r.createSpan({ cls: "fz-action-body", text: ` ${a.desc}` });
    }
    for (const a of structured) {
      const skill = skillLevel(sb.skills, a.skill);
      const r = el.createDiv({ cls: "fz-action-row" });
      r.createSpan({ cls: "fz-action-name", text: a.name });
      r.createSpan({
        cls: "fz-action-body",
        text: ` +${d.combat + skill}+3d6 (${a.skill} ${skill}). Урон ${a.dc}d6 ${a.lethal ? "летальный" : "оглушающий"}`,
      });
      if (a.note) r.createSpan({ cls: "fz-action-note", text: ` (${a.note})` });
    }
  }

  // Характеристики FUZION — ниже действий
  {
    rule(el);
    el.createDiv({ cls: "fz-actions-title fz-title-small", text: "Характеристики" });
    row(el, "Броня", `${sb.armor}`, "Stun Defense", `${d.stunDefense}`);
    row(el, "Восстановление", `${d.recovery}`);
    const groups = new Map<string, Array<{ key: string; label: string }>>();
    for (const c of characteristicsFor(sb.edition)) {
      const arr = groups.get(c.group) ?? [];
      arr.push({ key: c.key, label: c.label });
      groups.set(c.group, arr);
    }
    const chars = el.createDiv({ cls: "fz-chars" });
    for (const [group, items] of groups) {
      const col = chars.createDiv({ cls: "fz-char-col" });
      col.createDiv({ cls: "fz-char-title", text: group });
      for (const it of items) {
        const r = col.createDiv({ cls: "fz-char-row" });
        r.createSpan({ cls: "fz-char-label", text: it.label });
        r.createSpan({ cls: "fz-char-value", text: String(sb.stats[it.key]) });
      }
    }
    const skillEntries = Object.entries(sb.skills);
    if (skillEntries.length) textRow(el, "Навыки", skillEntries.map(([k, v]) => `${k} ${v}`).join(", "));
    if (sb.talents.length) textRow(el, "Таланты", sb.talents.join(", "));
    if (sb.complications.length) textRow(el, "Осложнения", sb.complications.join(", "));
  }

  if (sb.notes) {
    rule(el);
    el.createDiv({ cls: "fz-card-notes", text: sb.notes });
  }

  el.createDiv({
    cls: "fz-card-foot",
    text: sb.edition === "instant" ? "Instant FUZION" : "Generic FUZION",
  });
}

function formatMod(m: number): string {
  return m >= 0 ? `+${m}` : `${m}`;
}

function rule(el: HTMLElement): void {
  el.createDiv({ cls: "fz-rule" });
}

/** Строка «Метка значение» и, опционально, пара справа. */
function row(el: HTMLElement, label: string, value: string, rLabel?: string, rValue?: string): void {
  const r = el.createDiv({ cls: "fz-line" });
  r.createSpan({ cls: "fz-line-label", text: label });
  r.createSpan({ cls: "fz-line-value", text: ` ${value}` });
  if (rLabel !== undefined) {
    const right = r.createSpan({ cls: "fz-line-extra" });
    right.createSpan({ cls: "fz-line-label", text: `${rLabel} ` });
    right.createSpan({ cls: "fz-line-value", text: rValue ?? "-" });
  }
}

function textRow(el: HTMLElement, label: string, text: string): void {
  const r = el.createDiv({ cls: "fz-line fz-line-text" });
  r.createSpan({ cls: "fz-line-label", text: label });
  r.createSpan({ cls: "fz-line-value", text: ` ${text}` });
}
