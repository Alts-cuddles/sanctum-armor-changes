// Node simulation of CPR 0.92.4's damage-card path with the module installed.
// CPR_SRC=<cpr 0.93 src/modules> runs the same checks against CPR 0.93's damage code.
// The CPR methods used here (_applyDamage, _ablateArmor, getEquippedArmors, calculateArmorSP,
// damageApplication) are extracted verbatim from the 0.92.4 source; only Foundry/IO is stubbed.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { armorProfile, normalizeArmorName, classifyAttack, MODULE_ID } from "../scripts/rules.js";
import { install, firstCritResetChange } from "../scripts/damage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CPR_SRC = process.env.CPR_SRC || "/workspace/cpr-study/fvtt-cpr-core-v0.92.4/src/modules";

function extractMethod(src, signature) {
  const start = src.indexOf(signature);
  if (start < 0) throw new Error(`not found: ${signature}`);
  const re = /\)\s*\{/g;
  re.lastIndex = start;
  const m = re.exec(src);
  let i = m.index + m[0].length - 1;
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") { depth -= 1; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}

const actorSrc = fs.readFileSync(path.join(CPR_SRC, "actor/cpr-actor.js"), "utf8");
const utilsSrc = fs.readFileSync(path.join(CPR_SRC, "utils/ActorUtils.js"), "utf8");
const chatSrc = fs.readFileSync(path.join(CPR_SRC, "chat/cpr-chat.js"), "utf8");

const methods = ["  async _applyDamage(", "  async _ablateArmor(", "  getEquippedArmors("].map((s) => extractMethod(actorSrc, s));
const calcSrc = extractMethod(utilsSrc, "  static async calculateArmorSP(");
const damageAppSrc = extractMethod(chatSrc, "  static async damageApplication(");

// ---- stubs -------------------------------------------------------------------------------
const cards = [];
const SystemUtils = {
  GetEventDatum: (event, k) => event.currentTarget.getAttribute(k) ?? undefined,
  isNumeric: (n) => typeof n === "number" && !Number.isNaN(n),
  Format: (k) => k,
  Localize: (k) => k,
  DisplayMessage: () => {},
  getUserTargetedOrSelected: () => [],
};
const CPRDialog = { showDialog: async (data) => data };
// CPR 0.93 replaced CPRDialog.showDialog with cprFormPrompt({ data, title, template }) (DialogV2); both resolve to the data.
const cprFormPrompt = ({ data }) => CPRDialog.showDialog(data);
const LOGGER = { debug() {} };
const messages = new Map();
// CPR 0.93's _ablateArmor reads armor values with foundry.utils.getProperty
globalThis.foundry ??= { utils: { getProperty: (o, p) => p.split(".").reduce((x, k) => (x == null ? undefined : x[k]), o) } };
globalThis.game = { system: { id: "cyberpunk-red-core" }, actors: { tokens: {}, find: (fn) => actorsList.find(fn) } };
const actorsList = [];

const CPRActorUtils = new Function(`return class CPRActorUtils { ${calcSrc} }`)();
const CPRChat = new Function("SystemUtils", "CPRDialog", "LOGGER", "cprFormPrompt", `return class CPRChat {
  static RenderDamageApplicationCard(d) { this._cards.push(d); return Promise.resolve(); }
  static RenderRollCard(roll) {
    const id = "m" + (this._n = (this._n || 0) + 1);
    const flags = {};
    const msg = { id, content: '<div class="cpr-block chat-rollTitle-stat"><div class="text-center text-padding-top">' + roll.rollTitle + '</div></div>',
      flags, getFlag: (s, k) => flags[s]?.[k], setFlag: async (s, k, v) => { (flags[s] ??= {})[k] = v; return msg; } };
    this._messages.set(id, msg);
    return Promise.resolve(msg);
  }
  ${damageAppSrc}
}`)(SystemUtils, CPRDialog, LOGGER, cprFormPrompt);
CPRChat._cards = cards;
CPRChat._messages = messages;

const BaseActor = new Function("CPRChat", "CPRActorUtils", `return class StubActor { ${methods.join("\n")} }`)(CPRChat, CPRActorUtils);

const setPath = (obj, p, v) => { const ks = p.split("."); let o = obj; ks.slice(0, -1).forEach((k) => { o = o[k] ??= {}; }); o[ks.at(-1)] = v; };

class TestActor extends BaseActor {
  constructor(name, armors, { hp = 40, ae = 0 } = {}) {
    super();
    this.id = name; this.name = name; this.type = "character";
    this.items = armors;
    armors.forEach((a) => { a.actor = this; });
    this.system = { derivedStats: { hp: { value: hp, max: hp } },
      externalData: { currentArmorHead: { value: 0, max: 0 }, currentArmorBody: { value: 0, max: 0 }, currentArmorShield: { value: 0, max: 0 } } };
    this.ae = ae;
    this.prepare();
  }
  prepare() { this.bonuses = { universalDamageReduction: this.ae, brainDamageReduction: 0 }; }
  get itemTypes() { return { armor: this.items.filter((i) => i.type === "armor"), role: [] }; }
  async update(data) { for (const [k, v] of Object.entries(data)) setPath(this, k, v); this.prepare(); return this; }
  async updateEmbeddedDocuments(_t, list) {
    for (const u of list) {
      const it = this.items.find((i) => i.id === u._id);
      if (u.system && u.system !== it.system) Object.assign(it.system, u.system);
      // CPR 0.93's _ablateArmor sends flat paths ({ _id, "system.bodyLocation.ablation": n })
      for (const [k, v] of Object.entries(u)) if (k.startsWith("system.")) setPath(it, k, v);
    }
    this.prepare();
  }
}

let nextId = 0;
// `shield` marks the armor with CPR's own shield marker (system.isShield): { hp, body, head } = shield HP and the SP stored on the item.
function armor(name, { body = 0, head = 0, bodyAbl = 0, headAbl = 0, shieldHp = 0, shield = null, equipped = true, effects = [] } = {}) {
  const flags = {};
  if (shield) { shieldHp = shield.hp ?? 10; body = shield.body ?? 0; head = shield.head ?? 0; }
  const it = {
    id: `a${nextId += 1}`, name, type: "armor", flags, effects,
    system: { equipped: equipped ? "equipped" : "owned", isBodyLocation: !shield && body > 0, isHeadLocation: !shield && head > 0, isShield: shieldHp > 0,
      bodyLocation: { sp: body, ablation: bodyAbl }, headLocation: { sp: head, ablation: headAbl },
      shieldHitPoints: { value: shieldHp, max: shieldHp }, penalty: 0 },
    getTotalUpgradeValues: () => ({ type: "modifier", value: 0 }),
    update: async (data) => { for (const [k, v] of Object.entries(data)) setPath(it, k, v); return it; },
    getFlag: (s, k) => flags[s]?.[k],
    setFlag: async (s, k, v) => { (flags[s] ??= {})[k] = v; return it; },
  };
  return it;
}

class CPRDamageRoll {}
function damageRoll({ title = "Gun", weaponType = "heavyPistol", ammoType, ammoVariety, ablation = 1, iap = 0, ibsp = 0, total, crit = false, aimed = false, itemId }) {
  const r = new CPRDamageRoll();
  Object.assign(r, { rollTitle: title, weaponType, resultTotal: total, bonusDamage: 5, criticalCard: crit, isAimed: aimed, location: aimed ? "head" : "body",
    rollCardExtraArgs: { ammoType, ammoVariety, ablationValue: ablation, ignoreArmorPercent: iap, ignoreBelowSP: ibsp },
    entityData: { actor: "attacker", item: itemId } });
  return r;
}

// attacker actor with weapons, used by describeDamageRoll
const weapons = new Map();
function weapon(id, name, system, flags = {}, ammoName = null) {
  weapons.set(id, { id, name, system, getFlag: (s, k) => flags[s]?.[k], getInstalledItems: () => (ammoName ? [{ name: ammoName }] : []) });
}
const attacker = { items: { get: (id) => weapons.get(id) } };

const handle = install({
  actorProto: BaseActor.prototype, ActorUtils: CPRActorUtils, Chat: CPRChat,
  resolveActor: () => attacker,
  getMessage: (event) => messages.get(event.currentTarget.closest().dataset.messageId),
  log: { log() {}, warn: console.warn, error: console.error },
});

const flush = async () => { for (let i = 0; i < 30; i += 1) await new Promise((r) => setImmediate(r)); };

// Mirrors cpr-damage-rollcard.hbs data attributes on the local apply-damage glyph.
async function hit(target, rollSpec, { formData } = {}) {
  const roll = damageRoll(rollSpec);
  const msg = await CPRChat.RenderRollCard(roll);
  const attrs = {
    "data-action": "applyDamage", "data-scope": "local", "data-actor-id": target.id, "data-token-id": "",
    "data-total-damage": String(roll.resultTotal),
    "data-bonus-damage": roll.criticalCard ? String(roll.bonusDamage) : "0",
    "data-damage-location": roll.isAimed ? roll.location : "body",
    "data-damage-lethal": roll.rollCardExtraArgs.ammoType === "rubber" ? "false" : "true",
    "data-ablation": String(roll.rollCardExtraArgs.ablationValue ?? ""),
    "data-ammo-variety": roll.rollCardExtraArgs.ammoVariety ?? "",
    "data-ignore-armor-percent": String(roll.rollCardExtraArgs.ignoreArmorPercent ?? ""),
    "data-ignore-below-sp": String(roll.rollCardExtraArgs.ignoreBelowSP ?? ""),
  };
  const el = { getAttribute: (k) => attrs[k], closest: () => ({ dataset: { messageId: msg.id } }) };
  if (!actorsList.includes(target)) actorsList.push(target);
  const before = cards.length;
  if (formData) CPRDialog.showDialog = async (d) => Object.assign(d, formData);
  else CPRDialog.showDialog = async (d) => d;
  await CPRChat.damageApplication({ currentTarget: el, ctrlKey: false });
  await flush();
  assert.equal(cards.length, before + 1, "one damage application card");
  return cards.at(-1);
}

// ---- weapons ---------------------------------------------------------------------------------
weapon("pistol", "Heavy Pistol", { isRanged: true, weaponType: "heavyPistol" });
weapon("apPistol", "Heavy Pistol", { isRanged: true, weaponType: "heavyPistol" }, {}, "Heavy Pistol Armor-Piercing");
weapon("katana", "Katana", { isRanged: false, weaponType: "medMelee" });
weapon("martial", "Martial Arts", { isRanged: false, weaponType: "martialArts" });
weapon("monostar", "Kendachi Mono-Star", { isRanged: false, weaponType: "thrownWeapon" });
weapon("thrown", "Thrown Weapon", { isRanged: true, weaponType: "thrownWeapon" });
weapon("gl", "Grenade Launcher", { isRanged: true, weaponType: "grenadeLauncher" });
weapon("rl", "Rocket Launcher", { isRanged: true, weaponType: "rocketLauncher" });
weapon("c9", "C9 Charge", { isRanged: false, weaponType: "thrownWeapon" });
weapon("rifle", "Assault Rifle", { isRanged: true, weaponType: "assaultRifle" }, {}, "Rifle Explosive");
weapon("apRifle", "Assault Rifle", { isRanged: true, weaponType: "assaultRifle" });
weapon("bow", "Bow", { isRanged: true, weaponType: "bow" });
weapon("techRifle", "Tech Rifle", { isRanged: true, weaponType: "assaultRifle" }, { world: { isTechWeapon: true } });
const chargedFlags = { world: { isTechWeapon: true, isCharged: true } };
weapon("techCharged", "Tech Rifle", { isRanged: true, weaponType: "assaultRifle" }, chargedFlags);
weapon("chargedNotTech", "Rifle", { isRanged: true, weaponType: "assaultRifle" }, { world: { isCharged: true } });

const PISTOL = { itemId: "pistol", weaponType: "heavyPistol", ammoType: "basic", ammoVariety: "heavyPistol" };
const AP = { itemId: "apPistol", weaponType: "heavyPistol", ammoType: "armorPiercing", ammoVariety: "heavyPistol" };
const KATANA = { itemId: "katana", weaponType: "medMelee", iap: 50 };
const MARTIAL = { itemId: "martial", weaponType: "martialArts", iap: 50 };
const MONOSTAR = { itemId: "monostar", weaponType: "thrownWeapon", iap: 50 };
const THROWN_GRENADE = { itemId: "thrown", weaponType: "thrownWeapon", ammoType: "basic", ammoVariety: "grenade" };
const GRENADE = { itemId: "gl", weaponType: "grenadeLauncher", ammoType: "basic", ammoVariety: "grenade" };
const ROCKET = { itemId: "rl", weaponType: "rocketLauncher", ammoType: "armorPiercing", ammoVariety: "rocket" };
const C9 = { itemId: "c9", weaponType: "thrownWeapon", iap: 50 };
const EXPLOSIVE_AMMO = { itemId: "rifle", weaponType: "assaultRifle", ammoType: "special", ammoVariety: "rifle" };
const TECH = { itemId: "techRifle", weaponType: "assaultRifle", ammoType: "basic", ammoVariety: "rifle", iap: 50 };
const AP_RIFLE = { itemId: "apRifle", weaponType: "assaultRifle", ammoType: "armorPiercing", ammoVariety: "rifle" };
const AP_ARROW = { itemId: "bow", weaponType: "bow", ammoType: "armorPiercing", ammoVariety: "arrow" };
const AP_GRENADE = { itemId: "gl", weaponType: "grenadeLauncher", ammoType: "armorPiercing", ammoVariety: "grenade" };
const AP_ROCKET = { itemId: "rl", weaponType: "rocketLauncher", ammoType: "armorPiercing", ammoVariety: "rocket" };
const RIFLE = { itemId: "apRifle", weaponType: "assaultRifle", ammoType: "basic", ammoVariety: "rifle" };
const ARROW = { itemId: "bow", weaponType: "bow", ammoType: "basic", ammoVariety: "arrow" };

// ---- tests -----------------------------------------------------------------------------------
const results = [];
async function test(name, fn) {
  try { await fn(); results.push([true, name]); } catch (e) { results.push([false, name, e]); if (process.env.DEBUG) console.error(e); }
}
const bodyAbl = (a) => a.system.bodyLocation.ablation;

await test("names: normalization and list", () => {
  assert.equal(normalizeArmorName("Metalgear® (Body)"), "metalgear body");
  assert.equal(armorProfile("Metalgear® (Head)").key, "metalgear");
  assert.equal(armorProfile("Medium Armorjack (Body)").key, "mediumArmorjack");
  assert.equal(armorProfile("Heavy Armorjack (Head)").key, "heavyArmorjack");
  assert.equal(armorProfile("Heavy Subdermal Plating").key, "heavyArmorjack");
  assert.equal(armorProfile("Flak (Body)").key, "flak");
  assert.equal(armorProfile("Dragoon Plating").key, "flak");
  assert.equal(armorProfile("Dragoon Plating, Metalgear").key, "metalgear");
  assert.equal(armorProfile("Light Metalgear").key, "lightMetalgear");
  assert.equal(armorProfile("Hybrid Metalgear (ACPA)").key, "hybridMetalgear");
  assert.equal(armorProfile("ACPA Hybrid Metalgear").key, "hybridMetalgear");
  assert.equal(armorProfile("Hybrid Armorjack").key, "hybridMetalgear");
  assert.equal(armorProfile("Militech Hybrid Plate").key, "hybridMetalgear");
  assert.equal(armorProfile("Heavy Metalgear").key, "heavyMetalgear");
  assert.equal(armorProfile("Fire Brand Bunker Gear").key, "fireBrandBunkerGear");
  assert.equal(armorProfile("Light Armorjack (Body)"), null);
  assert.equal(armorProfile("Kevlar® (Body)"), null);
  assert.equal(armorProfile("Subdermal Armor"), null);
});

await test("names: substring, case, and spacing looseness", () => {
  assert.equal(armorProfile("Militech Heavy Armorjack Mk2").key, "heavyArmorjack");
  assert.equal(armorProfile("heavy armor jack").key, "heavyArmorjack");
  assert.equal(armorProfile("HEAVY-ARMORJACK (Body)").key, "heavyArmorjack");
  assert.equal(armorProfile("Kang Tao Light Metalgear").key, "lightMetalgear");
  assert.equal(armorProfile("Light Metal Gear").key, "lightMetalgear");
  assert.equal(armorProfile("Metalgear").key, "metalgear");
  assert.equal(armorProfile("Arasaka Metal Gear II").key, "metalgear");
  assert.equal(armorProfile("Hybrid Armorjack").key, "hybridMetalgear");
  assert.equal(armorProfile("Militech Medium Armor Jack").key, "mediumArmorjack");
  assert.equal(armorProfile("Heavy Sub-Dermal Plating").key, "heavyArmorjack");
  assert.equal(armorProfile("Firebrand Bunker Gear").key, "fireBrandBunkerGear");
  assert.equal(armorProfile("Fire Brand"), null);
  assert.equal(armorProfile("FBBG").key, "fireBrandBunkerGear");
});

await test("names: overlaps resolve to the most specific pattern", () => {
  assert.equal(armorProfile("Heavy Metalgear Mk3").key, "heavyMetalgear");
  assert.equal(armorProfile("Dragoon Plating, Metalgear").key, "metalgear");
  assert.equal(armorProfile("Metalgear Dragoon Plating").key, "metalgear");
  assert.equal(armorProfile("Dragoon Plating").key, "flak");
  assert.equal(armorProfile("Dragoon-Plating (Head)").key, "flak");
  assert.equal(armorProfile("Hybrid Heavy Metalgear").key, "hybridMetalgear");
  assert.equal(armorProfile("Hybrid Heavy Armorjack").key, "hybridMetalgear");
  assert.equal(armorProfile("Light Armorjack (Body)"), null);
  assert.equal(armorProfile("Armorjack"), null);
});


await test("explosive detection: grenade/rocket/launcher/C9 yes; explosive gun ammo no", () => {
  assert.equal(classifyAttack({ weaponType: "thrownWeapon", isRanged: true }, "grenade").isExplosive, true);
  assert.equal(classifyAttack({ weaponType: "rocketLauncher", isRanged: true }, "rocket").isExplosive, true);
  assert.equal(classifyAttack({ weaponType: "grenadeLauncher", isRanged: true }, "").isExplosive, true);
  assert.equal(classifyAttack({ weaponType: "thrownWeapon", isRanged: false, itemName: "Mini C9 Charge" }, "").isExplosive, true);
  assert.equal(classifyAttack({ weaponType: "thrownWeapon", isRanged: false, itemName: "C-9 Charge" }, "").isExplosive, true);
  assert.equal(classifyAttack({ weaponType: "assaultRifle", isRanged: true, ammoName: "Rifle Explosive", ammoType: "special" }, "rifle").isExplosive, false);
  assert.equal(classifyAttack(null, "", "C9 Charge").isExplosive, true);
});

// Medium Armorjack
await test("Medium Armorjack: ranged pistol ablates", async () => {
  const a = armor("Medium Armorjack (Body)", { body: 12 }); const t = new TestActor("t1", [a]);
  const c = await hit(t, { ...PISTOL, total: 15 });
  assert.equal(c.hpReduction, 3); assert.equal(bodyAbl(a), 1); assert.equal(c.ablation, 1);
});
await test("Medium Armorjack: thrown weapon (grenade via Thrown Weapon) ablates", async () => {
  const a = armor("Medium Armorjack (Body)", { body: 12 }); const t = new TestActor("t2", [a]);
  await hit(t, { ...THROWN_GRENADE, total: 20 }); assert.equal(bodyAbl(a), 1);
});
await test("Medium Armorjack: melee does not ablate", async () => {
  const a = armor("Medium Armorjack (Body)", { body: 12 }); const t = new TestActor("t3", [a]);
  const c = await hit(t, { ...KATANA, total: 15 });
  assert.equal(bodyAbl(a), 0); assert.equal(c.ablation, 0); assert.equal(c.hpReduction, 15 - 6);
});
await test("Medium Armorjack: Mono-Star (thrown melee) does not ablate", async () => {
  const a = armor("Medium Armorjack (Body)", { body: 12 }); const t = new TestActor("t4", [a]);
  await hit(t, { ...MONOSTAR, total: 10 }); assert.equal(bodyAbl(a), 0);
});
await test("Medium Armorjack (Head): aimed head shot with pistol ablates head", async () => {
  const a = armor("Medium Armorjack (Head)", { head: 12 }); const t = new TestActor("t4h", [a]);
  const c = await hit(t, { ...PISTOL, total: 14, aimed: true });
  assert.equal(a.system.headLocation.ablation, 1); assert.equal(c.hpReduction, 4);
});

// Heavy Armorjack / Heavy Subdermal
await test("Heavy Armorjack: basic pistol does NOT ablate", async () => {
  const a = armor("Heavy Armorjack (Body)", { body: 13 }); const t = new TestActor("t5", [a]);
  const c = await hit(t, { ...PISTOL, total: 16 });
  assert.equal(bodyAbl(a), 0); assert.equal(c.hpReduction, 3);
});
await test("Heavy Armorjack: AP ammo ablates (CPR's AP ablation 2 kept)", async () => {
  const a = armor("Heavy Armorjack (Body)", { body: 13 }); const t = new TestActor("t6", [a]);
  await hit(t, { ...AP, total: 16, ablation: 2 }); assert.equal(bodyAbl(a), 2);
});
await test("Heavy Armorjack: melee ablates", async () => {
  const a = armor("Heavy Armorjack (Body)", { body: 13 }); const t = new TestActor("t7", [a]);
  await hit(t, { ...KATANA, total: 10 }); assert.equal(bodyAbl(a), 1);
});
await test("Heavy Subdermal: basic grenade and AP rocket ablate as normal", async () => {
  const a = armor("Heavy Subdermal Plating", { body: 13, head: 13 }); const t = new TestActor("t8", [a]);
  await hit(t, { ...GRENADE, total: 20 }); assert.equal(bodyAbl(a), 1);
  await hit(t, { ...AP_ROCKET, total: 30 }); assert.equal(bodyAbl(a), 2);
});
async function checkApMeleeExplosiveAblation(armorName, { body, expectMinus1 }) {
  const cases = [
    ["AP rifle ablates", { ...AP_RIFLE, total: 20 }, 1],
    ["AP arrow ablates", { ...AP_ARROW, total: 20 }, 1],
    ["normal rifle does not", { ...RIFLE, total: 20 }, 0],
    ["normal arrow does not", { ...ARROW, total: 20 }, 0],
    ["normal grenade ablates", { ...GRENADE, total: 20 }, 1],
    ["AP rocket ablates", { ...AP_ROCKET, total: 30 }, 1],
    ["C9 ablates", { ...C9, iap: 0, total: 20 }, 1],
    ["melee ablates", { ...KATANA, total: 20 }, 1],
  ];
  for (const [label, spec, want] of cases) {
    const a = armor(armorName, { body });
    const t = new TestActor(`${armorName}:${label}`, [a]);
    const c = await hit(t, spec);
    assert.equal(bodyAbl(a), want, label);
    if (expectMinus1 && label === "AP rifle ablates") {
      assert.equal(c.hpReduction, 20 - body - 1, "Hybrid -1 after AP rifle");
    }
    if (expectMinus1 && label === "normal grenade ablates") {
      assert.equal(c.hpReduction, 20 - body - 1, "Hybrid -1 after grenade");
    }
  }
}
await test("Heavy Armorjack: AP rifle/arrow ablate; normal rifle/arrow don't; grenade, AP rocket, C9 and melee do", async () => {
  await checkApMeleeExplosiveAblation("Heavy Armorjack (Body)", { body: 13, expectMinus1: false });
});
await test("Hybrid: same ablation as Heavy Armorjack, and -1 after armor", async () => {
  await checkApMeleeExplosiveAblation("Hybrid Metalgear", { body: 16, expectMinus1: true });
});

// Flak / Dragoon / FBBG
await test("Flak: grenade treated as SP 25 (15+10)", async () => {
  const a = armor("Flak (Body)", { body: 15 }); const t = new TestActor("t9", [a]);
  const c = await hit(t, { ...GRENADE, total: 28 });
  assert.equal(c.armorData.value, 25); assert.equal(c.hpReduction, 3); assert.equal(bodyAbl(a), 1);
});
await test("Flak: grenade under SP 25 deals nothing and doesn't ablate", async () => {
  const a = armor("Flak (Body)", { body: 15 }); const t = new TestActor("t10", [a]);
  const c = await hit(t, { ...GRENADE, total: 22 }); assert.equal(c.hpReduction, 0); assert.equal(bodyAbl(a), 0);
});
await test("Dragoon Plating: rocket +10; Fire Brand Bunker Gear: C9 +10", async () => {
  const d = armor("Dragoon Plating", { body: 14 }); const t = new TestActor("t11", [d]);
  let c = await hit(t, { ...ROCKET, total: 30 }); assert.equal(c.armorData.value, 24); assert.equal(c.hpReduction, 6);
  const f = armor("Fire Brand Bunker Gear", { body: 15, head: 15 }); const t2 = new TestActor("t12", [f]);
  c = await hit(t2, { ...C9, iap: 0, total: 28 }); assert.equal(c.armorData.value, 25); assert.equal(c.hpReduction, 3);
});
await test("Flak: Explosive gun ammo and normal bullets get normal SP", async () => {
  const a = armor("Flak (Body)", { body: 15 }); const t = new TestActor("t13", [a]);
  let c = await hit(t, { ...EXPLOSIVE_AMMO, total: 20 }); assert.equal(c.armorData.value, 15); assert.equal(c.hpReduction, 5);
  c = await hit(t, { ...PISTOL, total: 20 }); assert.equal(c.armorData.value, 14); assert.equal(c.hpReduction, 6);
});
await test("Flak +10 does not leak into later hits", async () => {
  const a = armor("Flak (Body)", { body: 15 }); const t = new TestActor("t14", [a]);
  await hit(t, { ...GRENADE, total: 10 });
  assert.equal(await CPRActorUtils.calculateArmorSP(a, "body", true), 15);
  assert.equal(handle.state.boosts.size, 0);
});

// Light / Hybrid Metalgear -1
await test("Light Metalgear: -1 after armor when penetrated", async () => {
  const a = armor("Light Metalgear", { body: 14 }); const t = new TestActor("t15", [a]);
  const c = await hit(t, { ...PISTOL, total: 20 }); assert.equal(c.hpReduction, 5); assert.equal(c.totalDamageReduction, 1);
});
await test("Light Metalgear: no -1 when not penetrated (crit bonus still 5)", async () => {
  const a = armor("Light Metalgear", { body: 14 }); const t = new TestActor("t16", [a]);
  const c = await hit(t, { ...PISTOL, total: 10, crit: true }); assert.equal(c.hpReduction, 5);
});
await test("Light Metalgear: -1 stacks with AE reduction, and applies when AE box unticked", async () => {
  const a = armor("Light Metalgear", { body: 14 }); const t = new TestActor("t17", [a], { ae: 2 });
  let c = await hit(t, { ...PISTOL, total: 20 }); assert.equal(c.hpReduction, 3);
  assert.equal(t.bonuses.universalDamageReduction, 2, "AE value restored");
  c = await hit(t, { ...PISTOL, total: 20 }, { formData: { damageReductionAE: false } });
  assert.equal(c.hpReduction, 20 - 13 - 1);
});
await test("Hybrid Metalgear: -1 after armor; basic bullets don't ablate; melee/AP do", async () => {
  const a = armor("Hybrid Metalgear", { body: 16 }); const t = new TestActor("t18", [a]);
  let c = await hit(t, { ...PISTOL, total: 20 }); assert.equal(c.hpReduction, 3); assert.equal(bodyAbl(a), 0);
  await hit(t, { ...KATANA, total: 12 }); assert.equal(bodyAbl(a), 1);
  c = await hit(t, { ...AP, total: 20, ablation: 2 }); assert.equal(bodyAbl(a), 3); assert.equal(c.hpReduction, 20 - 15 - 1);
});
await test("Any Hybrid name: same -1 and ablation rules", async () => {
  const a = armor("Hybrid Armorjack", { body: 16 }); const t = new TestActor("t18b", [a]);
  const c = await hit(t, { ...PISTOL, total: 20 }); assert.equal(c.hpReduction, 3); assert.equal(bodyAbl(a), 0);
});

// Metalgear / Heavy Metalgear: no half armor
await test("Metalgear: katana does not halve SP", async () => {
  const a = armor("Metalgear® (Body)", { body: 18 }); const t = new TestActor("t19", [a]);
  const c = await hit(t, { ...KATANA, total: 20 }); assert.equal(c.hpReduction, 2); assert.equal(c.ignoreArmorPercent, 0);
});
await test("Metalgear: martial arts and Tech weapon do not halve SP", async () => {
  const a = armor("Metalgear® (Body)", { body: 18 }); const t = new TestActor("t20", [a]);
  let c = await hit(t, { ...MARTIAL, total: 12 }); assert.equal(c.hpReduction, 0);
  c = await hit(t, { ...TECH, total: 20 }); assert.equal(c.hpReduction, 20 - 18);
});
await test("Dragoon Plating, Metalgear: no half armor from melee", async () => {
  const a = armor("Dragoon Plating, Metalgear", { body: 18 }); const t = new TestActor("t21", [a]);
  const c = await hit(t, { ...KATANA, total: 20 }); assert.equal(c.hpReduction, 2);
});
await test("Heavy Metalgear: no half armor from melee", async () => {
  const a = armor("Heavy Metalgear", { body: 20 }); const t = new TestActor("t22", [a]);
  const c = await hit(t, { ...KATANA, total: 22 }); assert.equal(c.hpReduction, 2);
});

// Heavy Metalgear first critical
await test("Heavy Metalgear: first crit's +5 ignored once, second crit counts", async () => {
  const a = armor("Heavy Metalgear", { body: 20 }); const t = new TestActor("t23", [a]);
  let c = await hit(t, { ...PISTOL, total: 25, crit: true });
  assert.equal(c.bonusDamage, 0); assert.equal(c.hpReduction, 5); assert.equal(a.getFlag(MODULE_ID, "firstCritUsed"), true);
  c = await hit(t, { ...PISTOL, total: 25, crit: true });
  assert.equal(c.bonusDamage, 5); assert.equal(c.hpReduction, 25 - 19 + 5);
});
await test("Heavy Metalgear: non-crit hit doesn't use up the first crit", async () => {
  const a = armor("Heavy Metalgear", { body: 20 }); const t = new TestActor("t24", [a]);
  await hit(t, { ...PISTOL, total: 25 }); assert.equal(a.getFlag(MODULE_ID, "firstCritUsed"), undefined);
});
await test("Heavy Metalgear: repair (ablation back to 0) restores the first crit", () => {
  const src = { system: { headLocation: { ablation: 0 }, bodyLocation: { ablation: 2 } } };
  assert.deepEqual(firstCritResetChange(src, { system: { bodyLocation: { ablation: 0 } } }, true), { [`flags.${MODULE_ID}.firstCritUsed`]: false });
  assert.equal(firstCritResetChange(src, { system: { bodyLocation: { ablation: 1 } } }, true), null);
  assert.equal(firstCritResetChange({ system: { headLocation: { ablation: 0 }, bodyLocation: { ablation: 0 } } }, { system: { bodyLocation: { ablation: 0 } } }, true), null);
  assert.equal(firstCritResetChange(src, { name: "x" }, true), null);
});

// Unchanged cases
await test("Non-matching armor (Light Armorjack, Kevlar) unchanged for every attack", async () => {
  const a = armor("Light Armorjack (Body)", { body: 11 }); const t = new TestActor("t25", [a]);
  let c = await hit(t, { ...KATANA, total: 12 }); assert.equal(c.hpReduction, 12 - 6); assert.equal(bodyAbl(a), 1);
  c = await hit(t, { ...GRENADE, total: 15 }); assert.equal(c.armorData.value, 10); assert.equal(c.hpReduction, 5);
  c = await hit(t, { ...PISTOL, total: 9, crit: true }); assert.equal(c.hpReduction, 5);
});
await test("No armor: unchanged", async () => {
  const t = new TestActor("t26", []);
  const c = await hit(t, { ...GRENADE, total: 12, crit: true }); assert.equal(c.hpReduction, 17);
});
await test("Normal attack vs matching armor where no rule applies (Flak vs pistol) unchanged", async () => {
  const a = armor("Flak (Body)", { body: 15 }); const t = new TestActor("t27", [a]);
  const c = await hit(t, { ...PISTOL, total: 18 }); assert.equal(c.hpReduction, 3); assert.equal(bodyAbl(a), 1);
});
await test("Card without module flag (/red roll): Heavy Armorjack keeps CPR ablation", async () => {
  const a = armor("Heavy Armorjack (Body)", { body: 13 }); const t = new TestActor("t28", [a]);
  const c = await hit(t, { total: 16, itemId: undefined, weaponType: undefined, ablation: 1 });
  assert.equal(bodyAbl(a), 1); assert.equal(c.hpReduction, 3);
});
await test("Layered armor: highest SP governs (Metalgear over Medium Armorjack)", async () => {
  const m = armor("Medium Armorjack (Body)", { body: 12 }); const g = armor("Metalgear® (Body)", { body: 18 });
  const t = new TestActor("t29", [m, g]);
  const c = await hit(t, { ...KATANA, total: 20 }); assert.equal(c.hpReduction, 2);
});

// Chaining with Sanctum CPR Hooks' Tech/Power Rebuild wrap (direct prototype reassignment at ready).
await test("Works under an outer techpower-style wrap (bonus 5->10) and Heavy Metalgear still negates", async () => {
  const inner = BaseActor.prototype._applyDamage;
  BaseActor.prototype._applyDamage = async function (...args) { if (args[1] === 5) args[1] = 10; return inner.apply(this, args); };
  try {
    const a = armor("Heavy Metalgear", { body: 20 }); const t = new TestActor("t30", [a]);
    let c = await hit(t, { ...PISTOL, total: 25, crit: true }); assert.equal(c.bonusDamage, 0); assert.equal(c.hpReduction, 5);
    c = await hit(t, { ...PISTOL, total: 25, crit: true }); assert.equal(c.bonusDamage, 10);
    const f = armor("Flak (Body)", { body: 15 }); const t2 = new TestActor("t31", [f]);
    c = await hit(t2, { ...GRENADE, total: 28 }); assert.equal(c.hpReduction, 3);
  } finally { BaseActor.prototype._applyDamage = inner; }
});

// ---- "Has a shield" toggle (armor marked with CPR's built-in system.isShield) -------------------
const SHIELD_OFF = { useShield: false };
const SHIELD_ON = { useShield: false, hasShield: true };
await test("shield: toggle off by default (flag absent) adds no SP, even with an equipped shield", async () => {
  const fresh = (n) => new TestActor(n, [armor("Kevlar (Body)", { body: 10 }), armor("Riot Shield", { shield: { body: 5, head: 5 } })]);
  let c = await hit(fresh("sh1"), { ...PISTOL, total: 16 }, { formData: SHIELD_OFF }); assert.equal(c.hpReduction, 6);
  c = await hit(fresh("sh1b"), { ...PISTOL, total: 16 }, { formData: { useShield: false, hasShield: false } }); assert.equal(c.hpReduction, 6);
  // Ctrl-click path: CPR's default prompt data, which has no hasShield
  c = await hit(fresh("sh1c"), { ...PISTOL, total: 16 }, { formData: { useShield: false, damageReductionRole: true } }); assert.equal(c.hpReduction, 6);
});
await test("shield: toggle on adds the shield's SP; penetrating hit ablates both the worn armor and the shield", async () => {
  const a = armor("Kevlar (Body)", { body: 10 }); const s = armor("Riot Shield", { shield: { body: 5, head: 5 } });
  const t = new TestActor("sh2", [a, s]);
  const c = await hit(t, { ...PISTOL, total: 16 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 1); // 16 - (10 + 5)
  assert.equal(bodyAbl(a), 1); assert.equal(bodyAbl(s), 1); assert.equal(s.system.shieldHitPoints.value, 10);
  const a2 = armor("Kevlar (Body)", { body: 10 }); const s2 = armor("Riot Shield", { shield: { body: 5 } });
  const c2 = await hit(new TestActor("sh2b", [a2, s2]), { ...PISTOL, total: 15 }, { formData: SHIELD_ON });
  assert.equal(c2.hpReduction, 0); // 15 <= 15: stopped
  assert.equal(bodyAbl(a2), 0); assert.equal(bodyAbl(s2), 1); // combined SP not beaten: armor no; shield beaten (15 > 5): shield ablates
  assert.equal(handle.state.boosts.size, 0, "boost cleaned up");
});
await test("shield: several equipped shields use the highest SP", async () => {
  const a = armor("Kevlar (Body)", { body: 10 });
  const s1 = armor("Buckler", { shield: { body: 5 } }); const s2 = armor("Riot Shield", { shield: { body: 8 } });
  const t = new TestActor("sh3", [a, s1, s2]);
  const c = await hit(t, { ...PISTOL, total: 20 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 2); // 20 - 18
});
await test("shield: toggle on with no equipped shield adds nothing (none owned, or owned but not equipped)", async () => {
  const a = armor("Kevlar (Body)", { body: 10 });
  const t = new TestActor("sh4", [a]);
  let c = await hit(t, { ...PISTOL, total: 16 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 6);
  const s = armor("Riot Shield", { shield: { body: 5 }, equipped: false });
  const t2 = new TestActor("sh4b", [armor("Kevlar (Body)", { body: 10 }), s]);
  c = await hit(t2, { ...PISTOL, total: 16 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 6);
});
await test("shield: armor not marked as a shield is never added", async () => {
  const a = armor("Kevlar (Body)", { body: 10 }); const b = armor("Light Armorjack (Body)", { body: 7 });
  const t = new TestActor("sh5", [a, b]);
  const c = await hit(t, { ...PISTOL, total: 16 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 6);
});
await test("shield: toggle on with no worn armor uses the shield's SP, shield ablates on penetration, CPR lookup restored", async () => {
  const s = armor("Riot Shield", { shield: { body: 5, head: 5 } });
  const t = new TestActor("sh6", [s]);
  const c = await hit(t, { ...PISTOL, total: 8 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 3); assert.equal(bodyAbl(s), 1); assert.equal(s.system.shieldHitPoints.value, 10);
  assert.equal(c.ablation, 0);
  assert.ok(!Object.prototype.hasOwnProperty.call(t, "getEquippedArmors"), "instance override removed");
  assert.equal(t.getEquippedArmors("body").length, 0);
  const off = await hit(t, { ...PISTOL, total: 8 }, { formData: SHIELD_OFF }); assert.equal(off.hpReduction, 8);
});
await test("shield: one Shield SP (body value) for head and body hits; head SP only as fallback for head hits when body is empty", async () => {
  const a = armor("Kevlar (Head)", { head: 10 }); const s = armor("Riot Shield", { shield: { body: 3, head: 4 } });
  const t = new TestActor("sh7", [a, s]);
  const c = await hit(t, { ...PISTOL, total: 16, aimed: true }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 6); // 2 * (16 - 13)
  const a2 = armor("Kevlar (Head)", { head: 10 }); const s2 = armor("Riot Shield", { shield: { body: 0, head: 4 } });
  const c2 = await hit(new TestActor("sh7b", [a2, s2]), { ...PISTOL, total: 16, aimed: true }, { formData: SHIELD_ON }); assert.equal(c2.hpReduction, 4); // 2 * (16 - 14)
  const a3 = armor("Kevlar (Body)", { body: 10 }); const s3 = armor("Riot Shield", { shield: { body: 0, head: 4 } });
  const c3 = await hit(new TestActor("sh7c", [a3, s3]), { ...PISTOL, total: 16 }, { formData: SHIELD_ON }); assert.equal(c3.hpReduction, 6); // body hit: no fallback
});
await test("shield: armor that is both worn at the location and marked as a shield is not counted twice", async () => {
  const w = armor("Odd Shield Armor", { body: 10 }); w.system.isShield = true;
  const t = new TestActor("sh8", [w]);
  const c = await hit(t, { ...PISTOL, total: 16 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 6);
});
await test("shield: existing armor rules unchanged with the toggle on (Heavy Armorjack ablation, Flak +10, half armor)", async () => {
  const s = armor("Riot Shield", { shield: { body: 3 } });
  const h = armor("Heavy Armorjack (Body)", { body: 13 }); const t = new TestActor("sh9", [h, s]);
  let c = await hit(t, { ...PISTOL, total: 20 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 4); assert.equal(bodyAbl(h), 0); // basic pistol: no ablation
  c = await hit(t, { ...AP, total: 20, ablation: 2 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 5); assert.equal(bodyAbl(h), 2); assert.equal(bodyAbl(s), 3); // AP: ablates both; SP now (13-2)+2
  const f = armor("Flak (Body)", { body: 15 }); const s2 = armor("Riot Shield", { shield: { body: 3 } }); const t2 = new TestActor("sh9b", [f, s2]);
  c = await hit(t2, { ...GRENADE, total: 30 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 2); // 15 + 10 + 3 = 28
  const l = armor("Light Metalgear (Body)", { body: 12 }); const s3 = armor("Riot Shield", { shield: { body: 3 } }); const t3 = new TestActor("sh9c", [l, s3]);
  c = await hit(t3, { ...PISTOL, total: 20 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 4); // 20 - 15 = 5, minus 1
  const k = armor("Kevlar (Body)", { body: 10 }); const s4 = armor("Riot Shield", { shield: { body: 4 } }); const t4 = new TestActor("sh9d", [k, s4]);
  c = await hit(t4, { ...KATANA, total: 20 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 13); // half of (10 + 4) = 7; 20 - 7
});
await test("shield: CPR's own shield HP step wins when it stops the hit (no double apply); SP only counts when it does not", async () => {
  const a = armor("Kevlar (Body)", { body: 10 }); const s = armor("Riot Shield", { shield: { hp: 10, body: 5 } });
  const t = new TestActor("sh10", [a, s]);
  let c = await hit(t, { ...PISTOL, total: 16 }, { formData: { useShield: true, hasShield: true } });
  assert.equal(c.hpReduction, 0); assert.equal(c.shieldAblation, 10); assert.equal(s.system.shieldHitPoints.value, 0); assert.equal(bodyAbl(a), 0);
  // shield HP now 0: CPR's shield step no longer stops the hit, so the SP from the toggle applies
  c = await hit(t, { ...PISTOL, total: 16 }, { formData: { useShield: true, hasShield: true } });
  assert.equal(c.hpReduction, 1); assert.equal(c.shieldAblation, 0);
  // CPR "use shield" off and toggle on: HP untouched, SP added
  const s2 = armor("Riot Shield", { shield: { hp: 10, body: 5 } }); const t2 = new TestActor("sh10b", [armor("Kevlar (Body)", { body: 10 }), s2]);
  c = await hit(t2, { ...PISTOL, total: 16 }, { formData: SHIELD_ON }); assert.equal(c.hpReduction, 1); assert.equal(s2.system.shieldHitPoints.value, 10);
});

// ---- shield ablation ----------------------------------------------------------------------------------
await test("shield ablation: toggle off never ablates the shield", async () => {
  const a = armor("Kevlar (Body)", { body: 10 }); const s = armor("Riot Shield", { shield: { body: 5 } });
  const c = await hit(new TestActor("sa1", [a, s]), { ...PISTOL, total: 20 }, { formData: SHIELD_OFF });
  assert.equal(c.hpReduction, 10); assert.equal(bodyAbl(a), 1); assert.equal(bodyAbl(s), 0);
});
await test("shield ablation: worked examples shield 4 + armor 11 (combined 15): hit 3 nothing, hit 7 shield only, hit 20 both", async () => {
  const mk = (n) => { const a = armor("Kevlar (Body)", { body: 11 }); const s = armor("Riot Shield", { shield: { body: 4 } }); return { a, s, t: new TestActor(n, [a, s]) }; };
  let x = mk("ex3"); let c = await hit(x.t, { ...PISTOL, total: 3 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 0); assert.equal(bodyAbl(x.a), 0); assert.equal(bodyAbl(x.s), 0); // 3 <= 4
  x = mk("ex4"); c = await hit(x.t, { ...PISTOL, total: 4 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 0); assert.equal(bodyAbl(x.a), 0); assert.equal(bodyAbl(x.s), 0); // equal to shield SP is not "beaten"
  x = mk("ex7"); c = await hit(x.t, { ...PISTOL, total: 7 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 0); assert.equal(bodyAbl(x.a), 0); assert.equal(bodyAbl(x.s), 1); // 4 < 7 <= 15: shield only
  x = mk("ex15"); c = await hit(x.t, { ...PISTOL, total: 15 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 0); assert.equal(bodyAbl(x.a), 0); assert.equal(bodyAbl(x.s), 1); // equal to combined SP: no damage, shield only
  x = mk("ex20"); c = await hit(x.t, { ...PISTOL, total: 20 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 5); assert.equal(bodyAbl(x.a), 1); assert.equal(bodyAbl(x.s), 1); // 20 - 15
});
await test("shield ablation: half-armor halves the shield SP too (shield 4 + armor 11, 50%): shield beaten above 2, combined above 8", async () => {
  const mk = (n) => { const a = armor("Kevlar (Body)", { body: 11 }); const s = armor("Riot Shield", { shield: { body: 4 } }); return { a, s, t: new TestActor(n, [a, s]) }; };
  let x = mk("hf2"); let c = await hit(x.t, { ...KATANA, total: 2 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 0); assert.equal(bodyAbl(x.s), 0); // halved shield 2, 2 <= 2
  x = mk("hf3"); c = await hit(x.t, { ...KATANA, total: 3 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 0); assert.equal(bodyAbl(x.a), 0); assert.equal(bodyAbl(x.s), 1); // 3 > 2, combined halved = round(7.5) = 8
  x = mk("hf8"); c = await hit(x.t, { ...KATANA, total: 8 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 0); assert.equal(bodyAbl(x.a), 0); assert.equal(bodyAbl(x.s), 1);
  x = mk("hf9"); c = await hit(x.t, { ...KATANA, total: 9 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 1); assert.equal(bodyAbl(x.a), 1); assert.equal(bodyAbl(x.s), 1); // 9 - 8
});
await test("shield ablation: armor rules that stop ablation apply to the armor only (Heavy Armorjack vs basic pistol): shield still ablates", async () => {
  const h = armor("Heavy Armorjack (Body)", { body: 11 }); const s = armor("Riot Shield", { shield: { body: 4 } });
  const t = new TestActor("sa8", [h, s]);
  const c = await hit(t, { ...PISTOL, total: 20 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 5); assert.equal(bodyAbl(h), 0); assert.equal(bodyAbl(s), 1);
  const h2 = armor("Heavy Armorjack (Body)", { body: 11 }); const s2 = armor("Riot Shield", { shield: { body: 4 } });
  const c2 = await hit(new TestActor("sa8b", [h2, s2]), { ...PISTOL, total: 7 }, { formData: SHIELD_ON });
  assert.equal(c2.hpReduction, 0); assert.equal(bodyAbl(h2), 0); assert.equal(bodyAbl(s2), 1);
});
await test("shield ablation: shield follows its own name-matched rule (Heavy Armorjack shield: basic pistol no, AP yes); worn armor its own", async () => {
  const k = armor("Kevlar (Body)", { body: 10 }); const s = armor("Heavy Armorjack Shield", { shield: { body: 5 } });
  const t = new TestActor("sa3", [k, s]);
  await hit(t, { ...PISTOL, total: 20 }, { formData: SHIELD_ON });
  assert.equal(bodyAbl(k), 1); assert.equal(bodyAbl(s), 0); // worn Kevlar: normal CPR; shield: Heavy Armorjack rule, basic ammo
  await hit(t, { ...AP, total: 20, ablation: 2 }, { formData: SHIELD_ON });
  assert.equal(bodyAbl(k), 3); assert.equal(bodyAbl(s), 2); // AP: shield ablates too (worn Kevlar 1 + 2)
  const h = armor("Heavy Armorjack (Body)", { body: 13 }); const s2 = armor("Riot Shield", { shield: { body: 5 } });
  await hit(new TestActor("sa3b", [h, s2]), { ...PISTOL, total: 20 }, { formData: SHIELD_ON });
  assert.equal(bodyAbl(h), 0); assert.equal(bodyAbl(s2), 1); // worn Heavy Armorjack rule; plain shield: normal CPR
});
await test("shield ablation: never below 0 current SP (ablation capped at the shield SP), already-ablated shield", async () => {
  const s = armor("Riot Shield", { shield: { body: 5 } }); s.system.bodyLocation.ablation = 3; // current SP 2
  const a = armor("Kevlar (Body)", { body: 10 });
  const c = await hit(new TestActor("sa4", [a, s]), { ...PISTOL, total: 20, ablation: 5 }, { formData: SHIELD_ON });
  assert.equal(bodyAbl(s), 5); assert.equal(c.hpReduction, 8); // 20 - (10 + 2)
  const s2 = armor("Riot Shield", { shield: { body: 5 } }); s2.system.bodyLocation.ablation = 5; // current SP 0: adds nothing
  const c2 = await hit(new TestActor("sa4b", [armor("Kevlar (Body)", { body: 10 }), s2]), { ...PISTOL, total: 20 }, { formData: SHIELD_ON });
  assert.equal(c2.hpReduction, 10); assert.equal(bodyAbl(s2), 5);
});
await test("shield ablation: no worn armor, shield ablates when penetrated, not when stopped", async () => {
  const s = armor("Riot Shield", { shield: { body: 5 } });
  await hit(new TestActor("sa5", [s]), { ...PISTOL, total: 5 }, { formData: SHIELD_ON });
  assert.equal(bodyAbl(s), 0);
  const s2 = armor("Riot Shield", { shield: { body: 5 } });
  await hit(new TestActor("sa5b", [s2]), { ...PISTOL, total: 6 }, { formData: SHIELD_ON });
  assert.equal(bodyAbl(s2), 1);
});
await test("shield ablation: head hit ablates the body-stored shield ablation; head-only fallback ablates head storage", async () => {
  const s = armor("Riot Shield", { shield: { body: 3, head: 3 } });
  await hit(new TestActor("sa6", [armor("Kevlar (Head)", { head: 5 }), s]), { ...PISTOL, total: 16, aimed: true }, { formData: SHIELD_ON });
  assert.equal(bodyAbl(s), 1); assert.equal(s.system.headLocation.ablation, 0);
  const s2 = armor("Riot Shield", { shield: { body: 0, head: 3 } });
  await hit(new TestActor("sa6b", [armor("Kevlar (Head)", { head: 5 }), s2]), { ...PISTOL, total: 16, aimed: true }, { formData: SHIELD_ON });
  assert.equal(s2.system.headLocation.ablation, 1); assert.equal(bodyAbl(s2), 0);
});
await test("shield ablation: CPR Interpose Shield stopping the hit means no shield SP used, so no shield SP ablation", async () => {
  const s = armor("Riot Shield", { shield: { hp: 10, body: 5 } }); const a = armor("Kevlar (Body)", { body: 10 });
  await hit(new TestActor("sa7", [a, s]), { ...PISTOL, total: 20 }, { formData: { useShield: true, hasShield: true } });
  assert.equal(bodyAbl(s), 0); assert.equal(bodyAbl(a), 0);
});

await test("shield: body SP ablated down to 0 stays 0 on head hits (no head fallback); toggle off: shield never ablates even when penetrated", async () => {
  const s = armor("Riot Shield", { shield: { body: 5, head: 4 } }); s.system.bodyLocation.ablation = 5;
  const c = await hit(new TestActor("sh11", [armor("Kevlar (Head)", { head: 10 }), s]), { ...PISTOL, total: 16, aimed: true }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 12); // 2 * (16 - 10)
  const s2 = armor("Riot Shield", { shield: { body: 5 } });
  await hit(new TestActor("sh11b", [s2]), { ...PISTOL, total: 20 }, { formData: SHIELD_OFF });
  assert.equal(bodyAbl(s2), 0);
});

// ---- charged Tech shot (Sanctum CPR Hooks Tech & Power "Charged") ignores the shield but the shield still ablates ----
await test("charged Tech: shield SP not added; armor alone takes the hit (half armor 50%); shield still ablates", async () => {
  const a = armor("Kevlar (Body)", { body: 11 }); const s = armor("Riot Shield", { shield: { body: 4 } });
  const c = await hit(new TestActor("ct1", [a, s]), { itemId: "techCharged", weaponType: "assaultRifle", ammoType: "basic", ammoVariety: "rifle", iap: 50, total: 20 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 14); // armor halved: round(5.5) = 6 -> 20 - 6; shield not added (with shield: combined 15 -> 8 -> 12)
  assert.equal(bodyAbl(a), 1); assert.equal(bodyAbl(s), 1);
  // same shot, not charged: shield adds
  const a2 = armor("Kevlar (Body)", { body: 11 }); const s2 = armor("Riot Shield", { shield: { body: 4 } });
  const c2 = await hit(new TestActor("ct1b", [a2, s2]), { ...TECH, total: 20 }, { formData: SHIELD_ON });
  assert.equal(c2.hpReduction, 12); // not charged: shield 4 + armor 11 = 15, halved = 8 -> 12
});
await test("charged Tech: shield ablates even when no damage goes through (hit <= armor SP)", async () => {
  const a = armor("Kevlar (Body)", { body: 11 }); const s = armor("Riot Shield", { shield: { body: 4 } });
  const c = await hit(new TestActor("ct2", [a, s]), { itemId: "techCharged", weaponType: "assaultRifle", ammoType: "basic", ammoVariety: "rifle", iap: 50, total: 3 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 0); assert.equal(bodyAbl(a), 0); assert.equal(bodyAbl(s), 1);
});
await test("charged Tech: toggle off -> shield untouched", async () => {
  const a = armor("Kevlar (Body)", { body: 11 }); const s = armor("Riot Shield", { shield: { body: 4 } });
  await hit(new TestActor("ct3", [a, s]), { itemId: "techCharged", weaponType: "assaultRifle", ammoType: "basic", ammoVariety: "rifle", iap: 50, total: 20 }, { formData: SHIELD_OFF });
  assert.equal(bodyAbl(s), 0);
});
await test("charged Tech: snapshot at roll time; changing the weapon's Charged toggle after the roll does not change the card", async () => {
  const roll = damageRoll({ itemId: "techCharged", weaponType: "assaultRifle", total: 20, iap: 50 });
  const msg = await CPRChat.RenderRollCard(roll);
  assert.equal(msg.getFlag(MODULE_ID, "attack").isCharged, true);
  chargedFlags.world.isCharged = false; // toggled off after the roll
  const a = armor("Kevlar (Body)", { body: 11 }); const s = armor("Riot Shield", { shield: { body: 4 } });
  const target = new TestActor("ct4", [a, s]);
  const attrs = { "data-action": "applyDamage", "data-scope": "local", "data-actor-id": target.id, "data-token-id": "",
    "data-total-damage": "20", "data-bonus-damage": "0", "data-damage-location": "body", "data-damage-lethal": "true",
    "data-ablation": "1", "data-ammo-variety": "", "data-ignore-armor-percent": "50", "data-ignore-below-sp": "" };
  const el = { getAttribute: (k) => attrs[k], closest: () => ({ dataset: { messageId: msg.id } }) };
  actorsList.push(target);
  CPRDialog.showDialog = async (d) => Object.assign(d, SHIELD_ON);
  const before = cards.length;
  await CPRChat.damageApplication({ currentTarget: el, ctrlKey: false });
  await flush();
  assert.equal(cards.length, before + 1);
  assert.equal(cards.at(-1).hpReduction, 14); // still treated as charged: shield ignored
  chargedFlags.world.isCharged = true;
});
await test("charged Tech: isCharged without Tech flag, or CPR Hooks absent (no flags), behaves as before (shield adds)", async () => {
  const a = armor("Kevlar (Body)", { body: 11 }); const s = armor("Riot Shield", { shield: { body: 4 } });
  const c = await hit(new TestActor("ct5", [a, s]), { itemId: "chargedNotTech", weaponType: "assaultRifle", ammoType: "basic", ammoVariety: "rifle", iap: 50, total: 20 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 12); assert.equal(bodyAbl(s), 1); // combined 15 halved = 8
  const a2 = armor("Kevlar (Body)", { body: 11 }); const s2 = armor("Riot Shield", { shield: { body: 4 } });
  const c2 = await hit(new TestActor("ct5b", [a2, s2]), { itemId: undefined, weaponType: undefined, total: 20 }, { formData: SHIELD_ON });
  assert.equal(c2.hpReduction, 5); // no attack info: shield 4 + armor 11 = 15 -> 5
});
await test("charged Tech: CPR Interpose Shield HP stopping the hit -> shield SP ablation skipped", async () => {
  const a = armor("Kevlar (Body)", { body: 11 }); const s = armor("Riot Shield", { shield: { hp: 30, body: 4 } });
  const c = await hit(new TestActor("ct6", [a, s]), { itemId: "techCharged", weaponType: "assaultRifle", ammoType: "basic", ammoVariety: "rifle", iap: 50, total: 20 }, { formData: { useShield: true, hasShield: true } });
  assert.equal(c.hpReduction, 0); assert.equal(bodyAbl(s), 0); assert.equal(bodyAbl(a), 0);
});
await test("charged Tech: shield's own name rule still applies (Heavy Armorjack shield vs basic ammo: no ablation)", async () => {
  const a = armor("Kevlar (Body)", { body: 11 }); const s = armor("Heavy Armorjack Shield", { shield: { body: 4 } });
  await hit(new TestActor("ct7", [a, s]), { itemId: "techCharged", weaponType: "assaultRifle", ammoType: "basic", ammoVariety: "rifle", iap: 50, total: 20 }, { formData: SHIELD_ON });
  assert.equal(bodyAbl(s), 0);
});
await test("charged Tech: no worn armor -> shield SP ignored, full damage, shield ablates", async () => {
  const s = armor("Riot Shield", { shield: { body: 4 } });
  const c = await hit(new TestActor("ct8", [s]), { itemId: "techCharged", weaponType: "assaultRifle", ammoType: "basic", ammoVariety: "rifle", iap: 50, total: 20 }, { formData: SHIELD_ON });
  assert.equal(c.hpReduction, 20); assert.equal(bodyAbl(s), 1);
});

// ---- SOF-45 ACPAs: mapped to the ACPA Shell in their SOF 2045 stat block -------------------------------------
await test("ACPA names map to their Shell's armor rule; loose names; Sewer Rat (Salvaged shell) unmapped", () => {
  assert.equal(armorProfile("Boris").key, "heavyMetalgear");
  assert.equal(armorProfile("Shin DaiOni").key, "heavyMetalgear");
  assert.equal(armorProfile("shin-daioni").key, "heavyMetalgear");
  assert.equal(armorProfile("Neo Standard").key, "lightMetalgear");
  assert.equal(armorProfile("Neo Guardian").key, "lightMetalgear");
  assert.equal(armorProfile("Nyx").key, "lightMetalgear");
  assert.equal(armorProfile("Grasshopper").key, "lightMetalgear");
  assert.equal(armorProfile("Commando").key, "hybridMetalgear");
  assert.equal(armorProfile("Magus").key, "hybridMetalgear");
  assert.equal(armorProfile("Bombardier").key, "metalgear");
  assert.equal(armorProfile("Boris (ACPA)").key, "heavyMetalgear");
  assert.equal(armorProfile('"Sewer Rat"'), null);
  assert.equal(armorProfile("Sewer Rat"), null);
  // explicit armor words still win over an ACPA name
  assert.equal(armorProfile("Boris Hybrid Metalgear").key, "hybridMetalgear");
  assert.equal(armorProfile("Commando Flak").key, "flak");
  // unrelated armor is unchanged
  assert.equal(armorProfile("Kevlar (Body)"), null);
  assert.equal(armorProfile("Light Armorjack (Body)"), null);
});
await test("ACPA Boris (Heavy Metalgear shell): katana does not halve SP; first crit ignored once", async () => {
  const a = armor("Boris", { body: 19 }); const t = new TestActor("ac1", [a]);
  let c = await hit(t, { ...KATANA, total: 21 }); assert.equal(c.hpReduction, 2); assert.equal(c.ignoreArmorPercent, 0);
  const b = armor("Boris", { body: 19 }); const t2 = new TestActor("ac1b", [b]);
  c = await hit(t2, { ...PISTOL, total: 24, crit: true }); assert.equal(c.bonusDamage, 0);
  c = await hit(t2, { ...PISTOL, total: 24, crit: true }); assert.equal(c.bonusDamage, 5);
});
await test("ACPA Neo Standard / Grasshopper (Light Metalgear shell): -1 after armor when penetrated", async () => {
  const a = armor("Neo Standard", { body: 16 }); const t = new TestActor("ac2", [a]);
  const c = await hit(t, { ...PISTOL, total: 20 }); assert.equal(c.hpReduction, 3); assert.equal(c.totalDamageReduction, 1);
  const g = armor("Grasshopper", { body: 15 }); const t2 = new TestActor("ac2b", [g]);
  const c2 = await hit(t2, { ...PISTOL, total: 20 }); assert.equal(c2.hpReduction, 4);
});
await test("ACPA Commando / Magus (Hybrid shell): -1 after armor; basic bullets don't ablate; melee/AP do", async () => {
  const a = armor("Commando", { body: 17 }); const t = new TestActor("ac3", [a]);
  let c = await hit(t, { ...PISTOL, total: 20 }); assert.equal(c.hpReduction, 2); assert.equal(bodyAbl(a), 0);
  await hit(t, { ...KATANA, total: 12 }); assert.equal(bodyAbl(a), 1);
  c = await hit(t, { ...AP, total: 20, ablation: 2 }); assert.equal(bodyAbl(a), 3);
  const m = armor("Magus", { body: 17 }); const t2 = new TestActor("ac3b", [m]);
  await hit(t2, { ...PISTOL, total: 20 }); assert.equal(bodyAbl(m), 0);
});
await test("ACPA Bombardier (Metalgear shell): katana does not halve SP; normal ablation", async () => {
  const a = armor("Bombardier", { body: 18 }); const t = new TestActor("ac4", [a]);
  const c = await hit(t, { ...KATANA, total: 20 }); assert.equal(c.hpReduction, 2); assert.equal(c.ignoreArmorPercent, 0);
  const a2 = armor("Bombardier", { body: 18 });
  await hit(new TestActor("ac4b", [a2]), { ...PISTOL, total: 20 }); assert.equal(bodyAbl(a2), 1);
});
await test("ACPA Sewer Rat (Salvaged shell): behaves as normal CPR armor", async () => {
  const a = armor('"Sewer Rat"', { body: 14 }); const t = new TestActor("ac5", [a]);
  const c = await hit(t, { ...KATANA, total: 20 }); assert.equal(c.hpReduction, 20 - 7); assert.equal(bodyAbl(a), 1);
});

// ---- ACPA effect: martial arts never halves SP; shell rules stay with the name -----------------
const ACPA_FX = () => [{ name: "ACPA", disabled: false }];
await test("ACPA effect: martial arts does not halve SP (Salvaged-shell Sewer Rat, no name rule)", async () => {
  const a = armor('"Sewer Rat"', { body: 14, effects: ACPA_FX() }); const t = new TestActor("fx1", [a]);
  const c = await hit(t, { ...MARTIAL, total: 20 }); assert.equal(c.ignoreArmorPercent, 0); assert.equal(c.hpReduction, 6);
  const plain = armor('"Sewer Rat"', { body: 14 });
  const c2 = await hit(new TestActor("fx1b", [plain]), { ...MARTIAL, total: 20 }); assert.equal(c2.hpReduction, 13);
});
await test("ACPA effect + Light Metalgear shell (Grasshopper): martial arts not halved, shell's -1 still applies", async () => {
  const a = armor("Grasshopper", { body: 15, effects: ACPA_FX() }); const t = new TestActor("fx2", [a]);
  const c = await hit(t, { ...MARTIAL, total: 20 }); assert.equal(c.ignoreArmorPercent, 0); assert.equal(c.hpReduction, 4);
});
await test("name-only ACPA (Grasshopper, no ACPA effect): martial arts still halves SP (shell rules only)", async () => {
  const a = armor("Grasshopper", { body: 15 }); const t = new TestActor("fx3", [a]);
  const c = await hit(t, { ...MARTIAL, total: 20 }); assert.equal(c.ignoreArmorPercent, 50); assert.equal(c.hpReduction, 20 - 8 - 1);
});
await test("ACPA effect: other melee (katana) still halves SP; ranged unchanged", async () => {
  const a = armor("Grasshopper", { body: 16, effects: ACPA_FX() });
  const c = await hit(new TestActor("fx4", [a]), { ...KATANA, total: 20 }); assert.equal(c.ignoreArmorPercent, 50); assert.equal(c.hpReduction, 20 - 8 - 1);
  const b = armor("Grasshopper", { body: 16, effects: ACPA_FX() });
  const d = await hit(new TestActor("fx4b", [b]), { ...PISTOL, total: 20 }); assert.equal(d.hpReduction, 3);
});
await test("ACPA effect disabled: martial arts halves again; loose effect name counts", async () => {
  const off = armor('"Sewer Rat"', { body: 14, effects: [{ name: "ACPA", disabled: true }] });
  const c = await hit(new TestActor("fx5", [off]), { ...MARTIAL, total: 20 }); assert.equal(c.ignoreArmorPercent, 50);
  const loose = armor('"Sewer Rat"', { body: 14, effects: [{ name: " acpa - marker", disabled: false }] });
  const d = await hit(new TestActor("fx5b", [loose]), { ...MARTIAL, total: 20 }); assert.equal(d.ignoreArmorPercent, 0);
});
await test("ACPA effect: martial arts crit keeps CPR's critical bonus damage (neural feedback), no other change", async () => {
  const a = armor('"Sewer Rat"', { body: 14, effects: ACPA_FX() });
  const c = await hit(new TestActor("fx6", [a], { hp: 40 }), { ...MARTIAL, total: 20, crit: true }); assert.equal(c.ignoreArmorPercent, 0); assert.equal(c.hpReduction, 6 + 5);
});
await test("ACPA effect on a shielded ACPA: martial arts not halved for the combined SP", async () => {
  const a = armor('"Sewer Rat"', { body: 14, effects: ACPA_FX() }); const sh = armor("Shield", { shield: { hp: 10, body: 4 } });
  const c = await hit(new TestActor("fx7", [a, sh]), { ...MARTIAL, total: 20 }, { formData: { useShield: false, hasShield: true } }); assert.equal(c.hpReduction, 20 - 18);
});

let failed = 0;
for (const [ok, name, err] of results) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n      ${err?.message}`}`);
  if (!ok) failed += 1;
}
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
