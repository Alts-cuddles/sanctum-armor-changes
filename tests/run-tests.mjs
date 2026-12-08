// Node simulation of CPR 0.92.4's damage-card path with the module installed.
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
const LOGGER = { debug() {} };
const messages = new Map();
globalThis.game = { system: { id: "cyberpunk-red-core" }, actors: { tokens: {}, find: (fn) => actorsList.find(fn) } };
const actorsList = [];

const CPRActorUtils = new Function(`return class CPRActorUtils { ${calcSrc} }`)();
const CPRChat = new Function("SystemUtils", "CPRDialog", "LOGGER", `return class CPRChat {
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
}`)(SystemUtils, CPRDialog, LOGGER);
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
    for (const u of list) { const it = this.items.find((i) => i.id === u._id); if (u.system && u.system !== it.system) Object.assign(it.system, u.system); }
    this.prepare();
  }
}

let nextId = 0;
function armor(name, { body = 0, head = 0, bodyAbl = 0, headAbl = 0, shieldHp = 0 } = {}) {
  const flags = {};
  const it = {
    id: `a${nextId += 1}`, name, type: "armor", flags,
    system: { equipped: "equipped", isBodyLocation: body > 0, isHeadLocation: head > 0, isShield: shieldHp > 0,
      bodyLocation: { sp: body, ablation: bodyAbl }, headLocation: { sp: head, ablation: headAbl },
      shieldHitPoints: { value: shieldHp, max: shieldHp }, penalty: 0 },
    getTotalUpgradeValues: () => ({ type: "modifier", value: 0 }),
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

let failed = 0;
for (const [ok, name, err] of results) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n      ${err?.message}`}`);
  if (!ok) failed += 1;
}
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
