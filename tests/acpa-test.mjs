// ACPA effect: detection and the critical-injury stop on CPR's actor sheet.
// getEquippedArmors (actor) and _rollCriticalInjury (sheet) are extracted verbatim from the CPR 0.92.4 source.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { hasAcpaEffect, actorWearsAcpa } from "../scripts/rules.js";
import { installCritBlock } from "../scripts/crit.js";

const CPR_SRC = process.env.CPR_SRC || "/workspace/cpr-study/fvtt-cpr-core-v0.92.4/src/modules";
function extractMethod(src, signature) {
  const start = src.indexOf(signature);
  if (start < 0) throw new Error(`not found: ${signature}`);
  const re = /\)\s*\{/g; re.lastIndex = start;
  const m = re.exec(src);
  let i = m.index + m[0].length - 1, depth = 0;
  for (; i < src.length; i += 1) { if (src[i] === "{") depth += 1; else if (src[i] === "}") { depth -= 1; if (depth === 0) break; } }
  return src.slice(start, i + 1);
}
const actorSrc = fs.readFileSync(path.join(CPR_SRC, "actor/cpr-actor.js"), "utf8");
const sheetSrc = fs.readFileSync(path.join(CPR_SRC, "actor/sheet/cpr-actor-sheet.js"), "utf8");
const BaseActor = new Function(`return class StubActor { ${extractMethod(actorSrc, "  getEquippedArmors(")} }`)();

const calls = [];
globalThis.game = { system: { id: "cyberpunk-red-core" }, settings: { get: () => "table" } };
const SystemUtils = { GetCompendiumDoc: async () => { calls.push("cpr-table"); return null; }, GetCompendiumIdByLabel: () => "x" };
const SheetClass = new Function("SystemUtils", `return class CPRActorSheet {
  static async _setCriticalInjuryTable() { return "Critical Injuries (Body)"; }
  async _drawCriticalInjuryTable() { globalThis.__cprDraw = (globalThis.__cprDraw || 0) + 1; }
  ${extractMethod(sheetSrc, "  async _rollCriticalInjury(")}
}`)(SystemUtils);
class MookSheet extends SheetClass {}

let n = 0;
const check = (c, m) => { assert.ok(c, m); n += 1; };
const armor = (name, { equipped = true, head = false, effects = [] } = {}) => ({
  name, type: "armor", effects,
  system: { equipped: equipped ? "equipped" : "owned", isBodyLocation: !head, isHeadLocation: head },
});
const fx = (name, disabled = false) => ({ name, disabled });
const actor = (name, armors) => { const a = new BaseActor(); a.name = name; a.itemTypes = { armor: armors }; return a; };

// ---- detection
check(hasAcpaEffect(armor("Boris", { effects: [fx("ACPA")] })), "exact");
check(hasAcpaEffect(armor("x", { effects: [fx("Boris"), fx("acpa ")] })), "loose, among other effects");
check(hasAcpaEffect(armor("x", { effects: { contents: [fx("A.C.P.A")] } })), "Collection-like (contents)");
check(!hasAcpaEffect(armor("ACPA Boris", { effects: [fx("Boris")] })), "item name alone does not count");
check(!hasAcpaEffect(armor("Boris", { effects: [fx("ACPA", true)] })), "disabled effect does not count");
check(!hasAcpaEffect(armor("Boris")) && !hasAcpaEffect(null) && !hasAcpaEffect({}), "no effects / null safe");
check(actorWearsAcpa(actor("A", [armor("Boris", { effects: [fx("ACPA")] })])), "wears ACPA (body)");
check(actorWearsAcpa(actor("A", [armor("Helm", { head: true, effects: [fx("ACPA")] })])), "wears ACPA (head location only)");
check(!actorWearsAcpa(actor("A", [armor("Boris", { equipped: false, effects: [fx("ACPA")] })])), "owned but not worn does not count");
check(!actorWearsAcpa(actor("A", [armor("Boris")])), "name-only ACPA does not count");
check(!actorWearsAcpa({}) && !actorWearsAcpa(null), "non-armor-wearing actors are safe");

// ---- critical injury stop
const notes = [];
check(installCritBlock(SheetClass, (m) => notes.push(m)) === true, "wrapped");
check(installCritBlock(SheetClass, (m) => notes.push(m)) === true && SheetClass.prototype._rollCriticalInjury.sacAcpaWrapped, "second install is a no-op");
check(installCritBlock({}, () => {}) === false, "class without the method is reported, not wrapped");

const run = async (sheet) => { globalThis.__cprDraw = 0; calls.length = 0; await sheet._rollCriticalInjury(); return globalThis.__cprDraw; };
const acpaSheet = new SheetClass(); acpaSheet.actor = actor("Pilot", [armor("Boris", { effects: [fx("ACPA")] })]);
check((await run(acpaSheet)) === 0 && calls.length === 0, "ACPA wearer: CPR's table roll never starts");
check(notes.length === 1 && /Pilot/.test(notes[0]) && /Critical Injur/.test(notes[0]), "short notice names the actor");
const mook = new MookSheet(); mook.actor = actor("Mook", [armor("Nyx", { effects: [fx("ACPA")] })]);
check((await run(mook)) === 0 && notes.length === 2, "mook/character sheets inherit the stop");
const plain = new SheetClass(); plain.actor = actor("Biker", [armor("Kevlar")]);
check((await run(plain)) === 1 && notes.length === 2, "normal actor: CPR's roll runs as before");
const nameOnly = new SheetClass(); nameOnly.actor = actor("Pilot2", [armor("Boris")]);
check((await run(nameOnly)) === 1, "name-only ACPA (no effect): CPR's roll runs");
const unworn = new SheetClass(); unworn.actor = actor("Pilot3", [armor("Boris", { equipped: false, effects: [fx("ACPA")] })]);
check((await run(unworn)) === 1, "ACPA in the inventory but not worn: CPR's roll runs");
const off = new SheetClass(); off.actor = actor("Pilot4", [armor("Boris", { effects: [fx("ACPA", true)] })]);
check((await run(off)) === 1, "disabled ACPA effect: CPR's roll runs");

console.log(`acpa: ${n}/${n} passed`);
