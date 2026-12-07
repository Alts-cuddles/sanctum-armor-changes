// Sanctum Armor Changes - pure rule logic (no Foundry globals; unit-tested in Node).

export const MODULE_ID = "sanctum-armor-changes";

/* ------------------------------------------------------------------ */
/* Armor identification: one list, matched on the item name.          */
/* Names are compared case-insensitively after removing ®/™, anything */
/* in parentheses such as "(Body)" / "(Head)", and punctuation.       */
/* So "Metalgear® (Body)" -> "metalgear" and                          */
/* "Dragoon Plating, Metalgear" -> "dragoon plating metalgear".       */
/* Any name whose normalized form contains "hybrid" uses Hybrid       */
/* Metalgear rules.                                                   */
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

export const ARMOR_NAMES = {
  "medium armorjack": P.mediumArmorjack,
  "heavy armorjack": P.heavyArmorjack,
  "heavy subdermal": P.heavyArmorjack,
  "heavy subdermal armor": P.heavyArmorjack,
  "heavy subdermal plating": P.heavyArmorjack,
  "flak": P.flak,
  "dragoon plating": P.flak,
  "light metalgear": P.lightMetalgear,
  "metalgear": P.metalgear,
  "dragoon plating metalgear": P.metalgear,
  "metalgear dragoon plating": P.metalgear,
  "hybrid metalgear": P.hybridMetalgear,
  "heavy metalgear": P.heavyMetalgear,
  "fire brand bunker gear": P.fireBrandBunkerGear,
  "fbbg": P.fireBrandBunkerGear,
};

export function normalizeArmorName(name) {
  return String(name ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[®™©]/g, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Rule profile for an armor item name, or null. */
export function armorProfile(name) {
  const n = normalizeArmorName(name);
  if (n.includes("hybrid")) return P.hybridMetalgear;
  return ARMOR_NAMES[n] ?? null;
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
 * @param {Array<{id:string, name:string, sp:number, firstCritUsed?:boolean}>} p.armors  equipped armors at the hit location, sp = current SP incl. ablation (CPR order)
 * @param {object} p.attack  classifyAttack() result
 * @param {object} p.args  { damage, bonusDamage, ablation, ammoVariety, ignoreArmorPercent, ignoreBelowSP }
 * @param {object|null} p.shield  { hp } of the shield CPR would use, or null
 * @param {boolean} p.useShield
 */
export function planDamage({ armors, attack, args, shield = null, useShield = false }) {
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
  const profile = governing.profile;
  if (!profile) return plan;

  // Metalgear-type: Tech and melee weapons don't halve its SP.
  if (profile.noHalfArmor && plan.ignoreArmorPercent > 0 && attack.known && (attack.isMelee || attack.isTech)) {
    plan.ignoreArmorPercent = 0;
    plan.notes.push(`${governing.name}: no half armor`);
  }

  // Ablation limits.
  if (profile.ablateOnly === "rangedOrThrown" && attack.known && !attack.isRanged) {
    plan.ablation = 0;
    plan.notes.push(`${governing.name}: no ablation (not ranged/thrown)`);
  } else if (profile.ablateOnly === "apOrMelee" && attack.known && !(attack.isAPBulletOrArrow || attack.isMelee || attack.isExplosive)) {
    plan.ablation = 0;
    plan.notes.push(`${governing.name}: no ablation (not AP bullet/arrow, melee, or explosive)`);
  }

  // Would CPR's shield step stop the hit entirely? (same test CPR uses)
  const shieldStops =
    useShield && shield && shield.hp > 0 &&
    (!(args.ammoVariety === "grenade" || args.ammoVariety === "rocket") ||
      shield.hp - Math.min(args.damage + args.bonusDamage, shield.hp) > 0);

  // Does the damage get through armor? (same arithmetic as CPR)
  const sp = governing.effectiveSp;
  const ignoreEntirely = sp < (Number(args.ignoreBelowSP) || 0);
  let spAfter = sp;
  if (plan.ignoreArmorPercent !== 0 && !ignoreEntirely) {
    spAfter = Math.round(sp - sp * (plan.ignoreArmorPercent / 100));
  }
  const penetrates = ignoreEntirely || args.damage > spAfter;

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
