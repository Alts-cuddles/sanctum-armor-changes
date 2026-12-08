// Sanctum Armor Changes - pure rule logic (no Foundry globals; unit-tested in Node).

export const MODULE_ID = "sanctum-armor-changes";

/* ------------------------------------------------------------------ */
/* Armor identification: matched on the item name.                    */
/* Case-insensitive and loose on spaces, hyphens and punctuation:     */
/* the name and each pattern are compared with all non-alphanumerics  */
/* removed, so "Armor Jack" = "Armorjack", "Metal Gear" = "Metalgear",*/
/* "Firebrand Bunker Gear" = "Fire Brand Bunker Gear". A pattern      */
/* matches when it appears anywhere in the item name.                 */
/* Overlaps resolve to the first (most specific) pattern below.       */
/* ------------------------------------------------------------------ */

const P = {
  mediumArmorjack: { key: "mediumArmorjack", ablateOnly: "rangedOrThrown" },
  heavyArmorjack: { key: "heavyArmorjack", ablateOnly: "apOrMelee" },
  flak: { key: "flak", explosiveSpBonus: 10 },
  lightMetalgear: { key: "lightMetalgear", reduceAfterArmor: 1 },
  metalgear: { key: "metalgear", noHalfArmor: true },
  hybridMetalgear: { key: "hybridMetalgear", reduceAfterArmor: 1, ablateOnly: "apOrMelee" },
  heavyMetalgear: { key: "heavyMetalgear", noHalfArmor: true, firstCritNoDamage: true },
  fireBrandBunkerGear: { key: "fireBrandBunkerGear", explosiveSpBonus: 10 },
};

// Checked in this order; first match wins.
// Each entry: [pattern, profile] or [patternA, patternB, profile] (both must appear).
export const ARMOR_PATTERNS = [
  ["hybrid", P.hybridMetalgear],
  ["heavymetalgear", P.heavyMetalgear],
  ["lightmetalgear", P.lightMetalgear],
  ["dragoonplating", "metalgear", P.metalgear],
  ["heavyarmorjack", P.heavyArmorjack],
  ["heavysubdermal", P.heavyArmorjack],
  ["mediumarmorjack", P.mediumArmorjack],
  ["firebrandbunkergear", P.fireBrandBunkerGear],
  ["fbbg", P.fireBrandBunkerGear],
  ["dragoonplating", P.flak],
  ["flak", P.flak],
  ["metalgear", P.metalgear],
  // SOF-45 ACPAs (sanctum-sof45 "ACPAs" folder). Each is mapped to the ACPA Shell listed in its SOF 2045 / Interface RED v5
  // stat block (pg. 138-142). "Sewer Rat" has a Salvaged shell, which has no matching rule, so it is not listed.
  ["boris", P.heavyMetalgear],
  ["shindaioni", P.heavyMetalgear],
  ["neostandard", P.lightMetalgear],
  ["neoguardian", P.lightMetalgear],
  ["nyx", P.lightMetalgear],
  ["grasshopper", P.lightMetalgear],
  ["commando", P.hybridMetalgear],
  ["magus", P.hybridMetalgear],
  ["bombardier", P.metalgear],
];

export function compactArmorName(name) {
  return String(name ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/** Spaced form (®/™ dropped, punctuation to single spaces). */
export function normalizeArmorName(name) {
  return String(name ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[®™©]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Rule profile for an armor item name, or null. */
export function armorProfile(name) {
  const n = compactArmorName(name);
  for (const entry of ARMOR_PATTERNS) {
    const profile = entry[entry.length - 1];
    const patterns = entry.slice(0, -1);
    if (patterns.every((pat) => n.includes(pat))) return profile;
  }
  return null;
}

/**
 * ACPA marker: an armor counts as an ACPA when it carries an Active Effect named "ACPA" (loose match, so
 * "ACPA", "acpa", "ACPA - Marker" all count). This is separate from armorProfile(), which maps the shell rules
 * from the item name. A disabled effect does not count, so the GM can switch the ACPA rules off by disabling it.
 * @param {object} item  armor item (Foundry Item; effects can be a Collection or an Array)
 */
export function hasAcpaEffect(item) {
  const effects = item?.effects;
  if (!effects) return false;
  for (const e of Array.from(effects.contents ?? effects)) {
    if (e && !e.disabled && compactArmorName(e.name).includes("acpa")) return true;
  }
  return false;
}

/** Is this actor wearing (equipped) armor that carries the ACPA effect? */
export function actorWearsAcpa(actor) {
  if (!actor || typeof actor.getEquippedArmors !== "function") return false;
  try {
    return ["body", "head"].some((loc) => (actor.getEquippedArmors(loc) ?? []).some(hasAcpaEffect));
  } catch (e) {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Attack classification from what CPR puts on the damage roll.       */
/* ------------------------------------------------------------------ */

const MELEE_TYPES = new Set(["lightMelee", "medMelee", "heavyMelee", "vHeavyMelee", "martialArts", "unarmed"]);
const EXPLOSIVE_VARIETIES = new Set(["grenade", "rocket"]);
const EXPLOSIVE_WEAPON_TYPES = new Set(["grenadeLauncher", "rocketLauncher"]);
const C9_RE = /(^|[^a-z0-9])c-?9($|[^a-z0-9])/i;
// CPR 0.92.4 ammoVarieties that count as bullets or arrows. These only ablate
// Heavy Armorjack / Heavy Subdermal / Hybrid when the ammo is AP. Explosives
// (grenade, rocket, C9) are not in this list and ablate as normal.
export const BULLET_ARROW_VARIETIES = new Set([
  "arrow",
  "medPistol",
  "heavyPistol",
  "vHeavyPistol",
  "rifle",
  "shotgunSlug",
  "shotgunShell",
]);

/**
 * @param {object|null} info  flag saved on the damage roll message (null for cards rolled outside CPR's item rolls)
 * @param {string} cardAmmoVariety  data-ammo-variety from the damage card (what CPR passes to _applyDamage)
 * @param {string} cardTitle  roll title on the damage card (weapon name), used for C9 only when there is no flag
 */
export function classifyAttack(info, cardAmmoVariety = "", cardTitle = "") {
  const known = !!(info && info.weaponType);
  const weaponType = info?.weaponType ?? "";
  const ammoVariety = cardAmmoVariety || info?.ammoVariety || "";
  const isRanged = known && info.isRanged === true;
  // Melee: CPR's melee weapon types, martial arts, unarmed, and any non-ranged CPR weapon
  // (CPR models thrown melee weapons such as the Kendachi Mono-Star as thrownWeapon + isRanged:false).
  const isMelee = known && weaponType !== "program" && (MELEE_TYPES.has(weaponType) || info.isRanged !== true);
  const isAP = info?.ammoType === "armorPiercing";
  const isTech = !!info?.isTech;
  const names = [info?.itemName, info?.ammoName, cardTitle].filter(Boolean);
  const isC9 = names.some((n) => C9_RE.test(n));
  const isExplosive =
    EXPLOSIVE_VARIETIES.has(ammoVariety) ||
    (!ammoVariety && EXPLOSIVE_WEAPON_TYPES.has(weaponType)) ||
    isC9;
  const isAPBulletOrArrow = isAP && BULLET_ARROW_VARIETIES.has(ammoVariety);
  return { known, weaponType, ammoVariety, isRanged, isMelee, isAP, isAPBulletOrArrow, isTech, isExplosive, isC9 };
}

/* ------------------------------------------------------------------ */
/* Damage plan: how CPR's own _applyDamage arguments are adjusted.    */
/* ------------------------------------------------------------------ */

/**
 * @param {object} p
 * @param {Array<{id:string, name:string, sp:number, firstCritUsed?:boolean, isAcpa?:boolean}>} p.armors  equipped armors at the hit location, sp = current SP incl. ablation (CPR order)
 * @param {object} p.attack  classifyAttack() result
 * @param {object} p.args  { damage, bonusDamage, ablation, ammoVariety, ignoreArmorPercent, ignoreBelowSP }
 * @param {object|null} p.shield  { hp } of the shield CPR would use, or null
 * @param {boolean} p.useShield
 * @param {number} [p.shieldSp]  SP of the "Has a shield" toggle (0 when the toggle is off or there is no shield); added to the SP of the governing worn armor
 */
export function planDamage({ armors, attack, args, shield = null, useShield = false, shieldSp = 0 }) {
  const plan = {
    ablation: args.ablation,
    ignoreArmorPercent: args.ignoreArmorPercent,
    bonusDamage: args.bonusDamage,
    spBoosts: {}, // armor id -> +SP
    extraReduction: 0,
    consumeFirstCritOn: null, // armor id
    governing: null,
    notes: [],
  };
  if (!armors || armors.length === 0) return plan;

  // Effective SP per armor (Flak-type gets +10 vs grenades/rockets/C9). CPR uses the highest.
  let governing = null;
  let best = -Infinity;
  for (const a of armors) {
    const profile = armorProfile(a.name);
    let sp = Number(a.sp) || 0;
    if (profile?.explosiveSpBonus && attack.isExplosive) {
      plan.spBoosts[a.id] = profile.explosiveSpBonus;
      sp += profile.explosiveSpBonus;
      plan.notes.push(`${a.name}: +${profile.explosiveSpBonus} SP vs explosive`);
    }
    if (sp > best) {
      best = sp;
      governing = { ...a, profile, effectiveSp: sp };
    }
  }
  plan.governing = governing;

  // "Has a shield" toggle: its SP is added to the SP CPR uses. CPR uses the highest worn armor, so adding it to
  // the governing armor raises that value by exactly the shield's SP. The armor rules below are unchanged.
  if (shieldSp > 0) {
    plan.spBoosts[governing.id] = (plan.spBoosts[governing.id] || 0) + shieldSp;
    governing.effectiveSp += shieldSp;
    plan.notes.push(`Shield: +${shieldSp} SP`);
  }

  // ACPA (effect, not name): martial arts attacks never halve the SP of an ACPA (SOF 2045: "Martial Arts Attacks
  // and Special Moves don't halve an ACPA's SP"), whatever the shell rules say.
  if (governing.isAcpa && attack.known && attack.weaponType === "martialArts" && plan.ignoreArmorPercent > 0) {
    plan.ignoreArmorPercent = 0;
    plan.notes.push(`${governing.name}: ACPA, martial arts doesn't halve SP`);
  }

  const profile = governing.profile;
  if (!profile) return plan;

  // Metalgear-type: Tech and melee weapons don't halve its SP.
  if (profile.noHalfArmor && plan.ignoreArmorPercent > 0 && attack.known && (attack.isMelee || attack.isTech)) {
    plan.ignoreArmorPercent = 0;
    plan.notes.push(`${governing.name}: no half armor`);
  }

  // Ablation limits.
  plan.ablation = armorAblationFor(governing.name, attack, plan.ablation, plan.notes);
  // Would CPR's shield step stop the hit entirely? (same test CPR uses)
  const shieldStops = cprShieldStops({ args, shield, useShield });

  // Does the damage get through armor? (same arithmetic as CPR)
  const penetrates = damagePenetrates({
    sp: governing.effectiveSp,
    damage: args.damage,
    ignoreArmorPercent: plan.ignoreArmorPercent,
    ignoreBelowSP: args.ignoreBelowSP,
  });
  plan.penetrates = penetrates;

  if (profile.reduceAfterArmor && penetrates && !shieldStops) {
    plan.extraReduction = profile.reduceAfterArmor;
    plan.notes.push(`${governing.name}: -${profile.reduceAfterArmor} damage after armor`);
  }

  if (profile.firstCritNoDamage && plan.bonusDamage > 0 && !governing.firstCritUsed && !shieldStops) {
    plan.bonusDamage = 0;
    plan.consumeFirstCritOn = governing.id;
    plan.notes.push(`${governing.name}: first critical, bonus damage ignored`);
  }
  return plan;
}

/**
 * Would CPR's own shield-HP step stop the hit entirely? (same test CPR uses in _applyDamage)
 * When it does, SP never comes into play.
 */
export function cprShieldStops({ args, shield, useShield }) {
  return !!(
    useShield && shield && shield.hp > 0 &&
    (!(args.ammoVariety === "grenade" || args.ammoVariety === "rocket") ||
      shield.hp - Math.min(args.damage + args.bonusDamage, shield.hp) > 0)
  );
}

/** Ablation limits of the Armor Changes rule matched by an armor name (unchanged ablation when it has no rule). */
export function armorAblationFor(name, attack, ablation, notes = []) {
  const profile = armorProfile(name);
  if (profile?.ablateOnly === "rangedOrThrown" && attack.known && !attack.isRanged) {
    notes.push(`${name}: no ablation (not ranged/thrown)`);
    return 0;
  }
  if (profile?.ablateOnly === "apOrMelee" && attack.known && !(attack.isAPBulletOrArrow || attack.isMelee || attack.isExplosive)) {
    notes.push(`${name}: no ablation (not AP bullet/arrow, melee, or explosive)`);
    return 0;
  }
  return ablation;
}

/** Does the damage get through armor SP? (same arithmetic as CPR _applyDamage) */
export function damagePenetrates({ sp, damage, ignoreArmorPercent, ignoreBelowSP }) {
  const ignoreEntirely = sp < (Number(ignoreBelowSP) || 0);
  let spAfter = sp;
  if (ignoreArmorPercent !== 0 && !ignoreEntirely) {
    spAfter = Math.round(sp - sp * (ignoreArmorPercent / 100));
  }
  return ignoreEntirely || damage > spAfter;
}

/**
 * Shield SP of an armor marked as a shield: its existing body SP (system.bodyLocation.sp), current (minus its
 * ablation) and including SP upgrades. One value for head and body hits. Only if the body SP was never set (stored as 0,
 * with no ablation) and the hit is to the head, fall back to the head SP (minus head ablation), so items that only had a
 * head SP still count. A shield whose body SP was ablated down to 0 stays at 0.
 * @returns {Promise<{sp:number, loc:"body"|"head"}>}
 */
export async function shieldSpOf(item, location, calcSp) {
  const body = Number(await calcSp(item, "body", true)) || 0;
  const storedBody = Number(item?.system?.bodyLocation?.sp) || 0;
  const bodyAblation = Number(item?.system?.bodyLocation?.ablation) || 0;
  if (body > 0 || location !== "head" || storedBody > 0 || bodyAblation > 0) return { sp: body, loc: "body" };
  const head = Number(await calcSp(item, "head", true)) || 0;
  return head > 0 ? { sp: head, loc: "head" } : { sp: 0, loc: "body" };
}
