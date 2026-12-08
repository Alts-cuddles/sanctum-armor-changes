// Sanctum Armor Changes - "Shield SP" / "Shield Ablation" fields on the CPR armor item sheet, for shields only.
// Uses CPR's built-in shield marker (system.isShield); the values are stored in the item's existing body SP/ablation
// (system.bodyLocation.sp / system.bodyLocation.ablation). No Foundry globals, so it can be tested in Node.

import { MODULE_ID } from "./rules.js";

const CLS = `${MODULE_ID}-shield-sp`;

const isArmorSheet = (app) => (app?.item ?? app?.object)?.type === "armor";

const row = (cls, label, path, value, editable) =>
  `<li class="item flexrow ${CLS} ${CLS}-${cls}">` +
  `<div class="item flexrow setting-name text-nowrap">${label}</div>` +
  `<div class="item flexrow setting-value text-nowrap item-end">` +
  (editable
    ? `<input class="${CLS}-input" data-sac-path="${path}" type="number" min="0" step="1" value="${Number(value) || 0}"/>`
    : `<span>${Number(value) || 0}</span>`) +
  `</div></li>`;

/**
 * Called from the item sheet render hook. For a CPR armor item marked as a shield, adds two rows under CPR's
 * shield HP rows: "Shield SP" and "Shield Ablation". The inputs are saved with item.update on change; they have
 * no name attribute, so the sheet's own form submit never touches them.
 * @returns {boolean} true when the rows are shown
 */
export function injectShieldSpFields(app, html) {
  const item = app?.item ?? app?.object;
  if (!isArmorSheet(app) || !html?.find) return false;
  if (item.system?.isShield !== true) return false;
  if (html.find(`.${CLS}`).length) return false;
  const anchor = html.find('input[name="system.shieldHitPoints.value"]').closest("li");
  if (!anchor.length) return false;
  const editable = app.isEditable !== false;
  const body = item.system.bodyLocation ?? {};
  anchor.after(
    row("sp", "Shield SP", "system.bodyLocation.sp", body.sp, editable) +
      row("ablation", "Shield Ablation", "system.bodyLocation.ablation", body.ablation, editable)
  );
  if (editable) {
    html.find(`.${CLS}-input`).change(async (event) => {
      const el = event.currentTarget ?? event.target;
      const path = el?.dataset?.sacPath ?? el?.getAttribute?.("data-sac-path");
      if (path !== "system.bodyLocation.sp" && path !== "system.bodyLocation.ablation") return;
      const n = Math.max(0, Math.floor(Number(el.value) || 0));
      await item.update({ [path]: n });
    });
  }
  return true;
}
