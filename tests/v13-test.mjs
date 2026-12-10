// Foundry V13 / CPR 0.93 paths: the damage prompt is a DialogV2 and the item sheet an ItemSheetV2, so the render
// hooks pass an HTMLElement instead of jQuery. Uses jsdom (see jsdom-loader.mjs); the V12 paths are in prompt-test / sheet-test.
import assert from "node:assert/strict";
import { loadJSDOM } from "./jsdom-loader.mjs";

const JSDOM = loadJSDOM();
if (!JSDOM) {
  console.log("v13: skipped (jsdom not found; set JSDOM_NODE_MODULES)");
  process.exit(0);
}
const { window } = new JSDOM("<!doctype html><body></body>");
globalThis.HTMLElement = window.HTMLElement;
const { document } = window;
const { injectShieldToggleV2, injectShieldToggle } = await import("../scripts/prompt.js");
const { injectShieldSpFields } = await import("../scripts/sheet.js");

let n = 0;
const check = (c, m) => { assert.ok(c, m); n += 1; };

// --- damage application prompt (CPR 0.93 cprFormPrompt -> DialogV2) ---
const promptRows = `
  <li class="dialog-item flexrow"><div class="dialog-item-name">Use shield</div><div class="dialog-item-input"><input type="checkbox" name="useShield" checked/></div></li>
  <li class="dialog-item flexrow"><div class="dialog-item-name">Role</div><div class="dialog-item-input"><input type="checkbox" name="damageReductionRole"/></div></li>
  <li class="dialog-item flexrow"><div class="dialog-item-name">AE</div><div class="dialog-item-input"><input type="checkbox" name="damageReductionAE" checked/></div></li>`;
const dialog = (cls = "cpr cpr-dialog", rows = promptRows) => {
  const el = document.createElement("div");
  el.className = `application dialog ${cls}`;
  el.innerHTML = `<form class="dialog-form"><div class="dialog-content"><div class="dialog-sheet"><ol class="dialog-list">${rows}</ol></div></div></form>`;
  document.body.append(el);
  return el;
};
const app = { options: { classes: ["cpr", "cpr-dialog"] } };
let el = dialog();
check(injectShieldToggleV2(app, el) === true, "toggle added to the V2 damage prompt");
const lis = [...el.querySelectorAll("li")];
check(lis[1].querySelector('input[name="hasShield"]') && lis[0].querySelector('input[name="useShield"]'), "placed right under CPR's shield row");
check(el.querySelector('input[name="hasShield"]').checked === false, "starts off");
check(injectShieldToggleV2(app, el) === true && el.querySelectorAll('input[name="hasShield"]').length === 1, "no duplicate on re-render");
check(el.querySelector("form").elements.hasShield?.type === "checkbox", "inside the dialog form, so CPR's FormDataExtended reads it");
check(injectShieldToggleV2(app, [el]) === true, "a jQuery-like wrapper also works");
const other = dialog("dialog");
check(injectShieldToggleV2({ options: { classes: [] } }, other) === false && !other.querySelector('input[name="hasShield"]'), "non-CPR dialogs untouched");
const notDamage = dialog("cpr cpr-dialog", `<li><input type="checkbox" name="useShield"/></li>`);
check(injectShieldToggleV2(app, notDamage) === false, "a CPR dialog without the damage prompt's fields is untouched");
check(injectShieldToggle({ options: {} }, el) === false, "the V12 handler ignores the V13 dialog");

// --- armor item sheet (CPR 0.93 ItemSheetV2) ---
const sheet = () => {
  const root = document.createElement("form");
  root.innerHTML = `<ul>
    <li class="item flexrow"><div class="item flexrow setting-name text-nowrap">Max HP</div><div><input name="system.shieldHitPoints.max" type="number" value="10"/></div></li>
    <li class="item flexrow"><div class="item flexrow setting-name text-nowrap">Current HP</div><div><input class="armor-shield-value" name="system.shieldHitPoints.value" type="number" value="10"/></div></li>
    <li class="item flexrow"><div>Other</div></li></ul>`;
  document.body.append(root);
  return root;
};
const updates = [];
const armor = (isShield = true) => ({ type: "armor", system: { isShield, bodyLocation: { sp: 7, ablation: 1 } }, update: async (u) => { updates.push(u); } });
let root = sheet();
let formChanges = 0;
root.addEventListener("change", () => { formChanges += 1; });
const sheetApp = { item: armor(), isEditable: true };
check(injectShieldSpFields(sheetApp, root) === true, "rows added on the V2 sheet");
const names = [...root.querySelectorAll("li")].map((li) => li.className);
check(/shield-sp-sp/.test(names[2]) && /shield-sp-ablation/.test(names[3]), "Shield SP and Shield Ablation right under the shield HP row");
const [spIn, ablIn] = root.querySelectorAll(".sanctum-armor-changes-shield-sp-input");
check(spIn.value === "7" && ablIn.value === "1" && !spIn.name, "values from body SP/ablation, inputs have no name");
spIn.value = "-3.7";
spIn.dispatchEvent(new window.Event("change", { bubbles: true }));
await new Promise((r) => setTimeout(r, 0));
check(updates.at(-1)?.["system.bodyLocation.sp"] === 0, "saved and clamped like V12");
check(formChanges === 0, "the sheet's own submit-on-change is not triggered by these inputs");
ablIn.value = "4";
ablIn.dispatchEvent(new window.Event("change", { bubbles: true }));
await new Promise((r) => setTimeout(r, 0));
check(updates.at(-1)?.["system.bodyLocation.ablation"] === 4, "ablation saved");
check(injectShieldSpFields(sheetApp, root) === false && root.querySelectorAll(".sanctum-armor-changes-shield-sp-sp").length === 1, "no duplicate on re-render");
root = sheet();
check(injectShieldSpFields({ item: armor(false), isEditable: true }, root) === false && !root.querySelector(".sanctum-armor-changes-shield-sp"), "not a shield: nothing added");
root = sheet();
injectShieldSpFields({ item: armor(), isEditable: false }, root);
check(!root.querySelector(".sanctum-armor-changes-shield-sp-input") && root.querySelector(".sanctum-armor-changes-shield-sp span")?.textContent === "7", "read-only sheet shows plain values");

// --- main.js registers the V13 hooks next to the V12 ones ---
const hooks = {};
globalThis.Hooks = { on: (k, f) => { hooks[k] = f; }, once: (k, f) => { hooks[`once:${k}`] = f; } };
globalThis.game = { system: { id: "cyberpunk-red-core" } };
globalThis.foundry = { utils: { expandObject: (o) => o, mergeObject: (a, b) => Object.assign(a, b) } };
await import("../scripts/main.js");
check(typeof hooks.renderFormApplication === "function" && typeof hooks.renderItemSheet === "function", "V12 hooks still registered");
check(typeof hooks.renderDialogV2 === "function" && typeof hooks.renderItemSheetV2 === "function", "V13 hooks registered");
el = dialog();
hooks.renderDialogV2(app, el);
check(el.querySelector('input[name="hasShield"]'), "renderDialogV2 hook adds the toggle");

console.log(`v13: ${n}/${n} passed`);
