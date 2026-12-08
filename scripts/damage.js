// Sanctum Armor Changes - wraps CPR 0.92.4's own damage path.
// Dependencies are passed in so the same code runs in Foundry and in the Node tests.

import { MODULE_ID, hasAcpaEffect, classifyAttack, planDamage, cprShieldStops, armorAblationFor, damagePenetrates, shieldSpOf } from "./rules.js";

const TECH_FLAG_SCOPE = "world"; // Sanctum CPR Hooks "Has Tech Rebuild" -> flags.world.isTechWeapon

/** Info about the attack, read from a CPR damage roll at the moment CPR posts its card. */
export function describeDamageRoll(cprRoll, actor) {
  if (!cprRoll || cprRoll.constructor?.name !== "CPRDamageRoll") return null;
  const itemId = cprRoll.entityData?.item;
  const item = itemId ? actor?.items?.get(itemId) : null;
  const extra = cprRoll.rollCardExtraArgs ?? {};
  let ammoName = null;
  try {
    ammoName = item?.getInstalledItems?.("ammo")?.[0]?.name ?? null;
  } catch (e) {
    ammoName = null;
  }
  return {
    weaponType: cprRoll.weaponType || item?.system?.weaponType || "",
    isRanged: item ? item.system?.isRanged === true : null,
    ammoType: extra.ammoType ?? null,
    ammoVariety: extra.ammoVariety ?? null,
    itemName: item?.name ?? cprRoll.rollTitle ?? null,
    ammoName,
    isTech: !!item?.getFlag?.(TECH_FLAG_SCOPE, "isTechWeapon"),
    // Sanctum CPR Hooks "Charged" toggle, snapshotted when the damage card is posted (roll time), not read later.
    isCharged: !!item?.getFlag?.(TECH_FLAG_SCOPE, "isCharged"),
  };
}

/**
 * Install the wraps.
 * @param {object} deps
 * @param {object} deps.actorProto     CPRActor.prototype (character + mook)
 * @param {object} deps.ActorUtils     CPRActorUtils (static calculateArmorSP)
 * @param {object} deps.Chat           CPRChat (static RenderRollCard, damageApplication)
 * @param {function} deps.resolveActor (entityData) => actor
 * @param {function} deps.getMessage   (event) => ChatMessage | null
 * @param {object} [deps.log]
 */
export function install({ actorProto, ActorUtils, Chat, resolveActor, getMessage, log = console }) {
  const state = {
    boosts: new Map(), // armor item -> { head|body: +SP }
    contexts: [], // active damageApplication contexts
  };

  // 1) Remember what the attack was when CPR posts its damage card.
  const origRender = Chat.RenderRollCard;
  Chat.RenderRollCard = function sacRenderRollCard(cprRoll, ...rest) {
    let info = null;
    try {
      if (cprRoll?.constructor?.name === "CPRDamageRoll") info = describeDamageRoll(cprRoll, resolveActor(cprRoll.entityData));
    } catch (e) {
      log.warn?.(`${MODULE_ID} | could not read damage roll`, e);
    }
    const result = origRender.call(this, cprRoll, ...rest);
    if (!info) return result;
    return Promise.resolve(result).then(async (message) => {
      try {
        if (message?.setFlag) await message.setFlag(MODULE_ID, "attack", info);
      } catch (e) {
        log.warn?.(`${MODULE_ID} | could not flag damage card`, e);
      }
      return message;
    });
  };

  // 2) When the GM clicks CPR's apply-damage glyph, keep the card's attack info for _applyDamage.
  const origApplication = Chat.damageApplication;
  Chat.damageApplication = async function sacDamageApplication(event, ...rest) {
    const ctx = { info: null, title: "", key: null };
    try {
      const message = getMessage(event);
      ctx.info = message?.getFlag?.(MODULE_ID, "attack") ?? null;
      ctx.title = ctx.info?.itemName ?? readCardTitle(message);
      const el = event?.currentTarget;
      const d = (k) => el?.getAttribute?.(k) ?? "";
      ctx.key = [d("data-total-damage"), d("data-ablation"), d("data-ammo-variety"), d("data-ignore-armor-percent")]
        .map((v) => String(parseFloat(v) || v || 0)).join("|");
    } catch (e) {
      log.warn?.(`${MODULE_ID} | could not read damage card`, e);
    }
    state.contexts.push(ctx);
    try {
      return await origApplication.call(this, event, ...rest);
    } finally {
      state.contexts.splice(state.contexts.indexOf(ctx), 1);
    }
  };

  function findContext(damage, ablation, ammoVariety, ignoreArmorPercent) {
    const key = [damage, ablation, ammoVariety, ignoreArmorPercent].map((v) => String(parseFloat(v) || v || 0)).join("|");
    for (let i = state.contexts.length - 1; i >= 0; i -= 1) {
      if (state.contexts[i].key === key) return state.contexts[i];
    }
    return state.contexts[state.contexts.length - 1] ?? null;
  }

  // 3) +SP for Flak-type armor vs explosives goes through CPR's own SP calculation.
  // CPR 0.92.4 reads armor SP inside `await armors.forEach(async ...)` (not really awaited), so the
  // promise returned here must settle exactly as fast as CPR's own; we therefore return CPR's own
  // promise and add the bonus through the armor's upgrade value, which CPR reads synchronously.
  const origCalc = ActorUtils.calculateArmorSP;
  ActorUtils.calculateArmorSP = function sacCalculateArmorSP(armor, location, withAblation = false, ...rest) {
    const bonus = withAblation ? state.boosts.get(armor)?.[location] : 0;
    if (!bonus || typeof armor?.getTotalUpgradeValues !== "function") {
      return origCalc.call(this, armor, location, withAblation, ...rest);
    }
    const hadOwn = Object.prototype.hasOwnProperty.call(armor, "getTotalUpgradeValues");
    const origUpgrades = armor.getTotalUpgradeValues;
    armor.getTotalUpgradeValues = function sacUpgrades(key, ...more) {
      const r = origUpgrades.call(this, key, ...more);
      if (key !== `${location}Sp`) return r;
      return { ...r, value: (Number(r?.value) || 0) + bonus };
    };
    try {
      return origCalc.call(this, armor, location, withAblation, ...rest);
    } finally {
      if (hadOwn) armor.getTotalUpgradeValues = origUpgrades;
      else delete armor.getTotalUpgradeValues;
    }
  };

  // 4) CPR's _applyDamage (characters and mooks): adjust its arguments, then let CPR do everything.
  const origApply = actorProto._applyDamage;
  actorProto._applyDamage = async function sacApplyDamage(
    damage, bonusDamage, location, ablation, ammoVariety, ignoreArmorPercent, ignoreBelowSP, damageLethal, formData, ...rest
  ) {
    // "Has a shield" toggle from the damage prompt, read right away (the prompt's data object is reused for the next target).
    const hasShield = formData?.hasShield === true;
    const call = (a) => origApply.call(this, ...a, ...rest);
    const original = [damage, bonusDamage, location, ablation, ammoVariety, ignoreArmorPercent, ignoreBelowSP, damageLethal, formData];
    if (location === "brain" || (location !== "head" && location !== "body") || typeof this.getEquippedArmors !== "function") {
      return call(original);
    }

    let plan;
    let armors;
    let shieldCarrier = null; // shield armor standing in as the worn armor when the target wears none
    let shieldAblation = null; // { item, loc, amount } to ablate on the shield after CPR has applied the hit
    try {
      const ctx = findContext(damage, ablation, ammoVariety, ignoreArmorPercent);
      const attack = classifyAttack(ctx?.info ?? null, ammoVariety || "", ctx?.title ?? "");
      armors = this.getEquippedArmors(location);
      const shields = this.getEquippedArmors("shield");
      const armorData = [];
      for (const a of armors) {
        armorData.push({
          id: a.id,
          name: a.name,
          sp: await origCalc.call(ActorUtils, a, location, true),
          firstCritUsed: !!a.getFlag?.(MODULE_ID, "firstCritUsed"),
          isAcpa: hasAcpaEffect(a),
        });
      }
      const shield = shields.length
        ? { hp: Math.max(...shields.map((s) => Number(s.system?.shieldHitPoints?.value) || 0)) }
        : null;
      const args = { damage, bonusDamage, ablation, ammoVariety, ignoreArmorPercent, ignoreBelowSP };
      const useShield = !!formData?.useShield;

      // "Has a shield": SP of the highest-SP equipped shield (CPR's armor "shield" marker, system.isShield).
      // Shield SP is the item's body SP (one value for head and body hits; head SP as fallback for head hits).
      // An armor that is also worn at this location is already counted as worn armor, so it is not counted again.
      let shieldSp = 0;
      let shieldItem = null;
      let shieldLoc = "body";
      // Charged Tech shot (CPR Hooks Tech & Power): ignores the shield completely (no shield SP), but the shield still ablates.
      const chargedTech = ctx?.info?.isTech === true && ctx?.info?.isCharged === true;
      if (hasShield && !cprShieldStops({ args, shield, useShield })) {
        for (const s of shields) {
          if (armors.some((a) => a.id === s.id)) continue;
          const r = await shieldSpOf(s, location, (item, loc, withAbl) => origCalc.call(ActorUtils, item, loc, withAbl));
          if (r.sp > shieldSp) { shieldSp = r.sp; shieldItem = s; shieldLoc = r.loc; }
        }
      }

      // SP the shield adds to the hit: none for a charged Tech shot.
      const shieldSpUsed = chargedTech ? 0 : shieldSp;
      plan = planDamage({ armors: armorData, attack, args, shield, useShield, shieldSp: armors.length ? shieldSpUsed : 0 });
      if (shieldSpUsed > 0 && armors.length === 0) {
        // No worn armor at this location: CPR reads the shield armor as the only armor for its SP lookup (see below).
        shieldCarrier = { item: shieldItem, loc: shieldLoc, sp: shieldSp };
        plan.notes.push(`Shield: ${shieldItem.name} gives ${shieldSp} SP (no worn armor)`);
      }

      // Shield ablation: when the shield SP was used and the damage "beats" the shield's own SP, i.e. the damage is
      // greater than the shield SP (CPR penetrates only when damage > SP), after the same halving CPR applies to SP.
      // This is independent of whether the combined SP (armor + shield) is beaten: the actor and the worn armor are
      // only affected when the combined SP is beaten (CPR's normal flow). The shield follows its own name-matched rule.
      if (shieldItem && chargedTech) {
        // Charged Tech shot: the shield ablates whenever the hit lands (Interpose Shield HP did not stop it), even if no damage
        // goes through; still by the shield's own name-matched rule.
        const amount = armorAblationFor(shieldItem.name, attack, Number(args.ablation) || 0);
        if (amount > 0) shieldAblation = { item: shieldItem, loc: shieldLoc, amount };
        plan.notes.push(`Charged Tech shot: shield ignored${amount > 0 ? ", shield ablates" : ""}`);
      } else if (shieldSp > 0 && shieldItem) {
        const cardAblation = Number(args.ablation) || 0;
        const beatsShield = damagePenetrates({ sp: shieldSp, damage, ignoreArmorPercent: plan.ignoreArmorPercent, ignoreBelowSP });
        const amount = beatsShield ? armorAblationFor(shieldItem.name, attack, cardAblation) : 0;
        if (amount > 0) shieldAblation = { item: shieldItem, loc: shieldLoc, amount };
      }
    } catch (e) {
      log.error?.(`${MODULE_ID} | rule check failed, applying CPR damage unchanged`, e);
      return call(original);
    }
    if (plan.notes.length) log.log?.(`${MODULE_ID} | ${this.name}: ${plan.notes.join("; ")}`);

    // Heavy Metalgear: mark its first critical as used before the hit lands.
    if (plan.consumeFirstCritOn) {
      const armor = armors.find((a) => a.id === plan.consumeFirstCritOn);
      try {
        await armor?.setFlag?.(MODULE_ID, "firstCritUsed", true);
      } catch (e) {
        log.warn?.(`${MODULE_ID} | could not mark first critical`, e);
      }
    }

    // SP boosts, keyed to the armor objects CPR will read.
    const boosted = [];
    for (const a of armors) {
      const b = plan.spBoosts[a.id];
      if (!b) continue;
      const entry = state.boosts.get(a) ?? {};
      entry[location] = (entry[location] ?? 0) + b;
      state.boosts.set(a, entry);
      boosted.push(a);
    }

    // -1 after armor rides on CPR's own damage-reduction step (the AE reduction value).
    let fd = formData;
    let restore = null;
    if (plan.extraReduction && this.bonuses) {
      const bonuses = this.bonuses;
      const prev = bonuses.universalDamageReduction ?? 0;
      bonuses.universalDamageReduction = (formData?.damageReductionAE ? prev : 0) + plan.extraReduction;
      if (!formData?.damageReductionAE) fd = { ...formData, damageReductionAE: true };
      restore = () => {
        // CPR rebuilds this.bonuses when the actor updates; only undo our change if it's still the same object.
        if (this.bonuses === bonuses) bonuses.universalDamageReduction = prev;
      };
    }

    // No worn armor + shield toggle: for CPR's first armor lookup at this location only, hand it the shield armor (with the shield SP copied
    // into the hit location, so a shield whose SP is stored in body also counts for head hits).
    let restoreEquipped = null;
    let restoreCarrierSp = null;
    if (shieldCarrier) {
      const carrier = shieldCarrier.item;
      if (shieldCarrier.loc !== location) {
        // present the body SP/ablation as the hit location's SP (in memory only, CPR reads it synchronously)
        const hadLoc = Object.prototype.hasOwnProperty.call(carrier.system, `${location}Location`);
        const origLoc = carrier.system[`${location}Location`];
        carrier.system[`${location}Location`] = { ...carrier.system[`${shieldCarrier.loc}Location`] };
        restoreCarrierSp = () => {
          if (hadLoc) carrier.system[`${location}Location`] = origLoc;
          else delete carrier.system[`${location}Location`];
        };
      }
      const hadOwn = Object.prototype.hasOwnProperty.call(this, "getEquippedArmors");
      const origEquipped = this.getEquippedArmors;
      let handedOut = false;
      this.getEquippedArmors = function sacGetEquippedArmors(loc, ...more) {
        if (!handedOut && loc === location) { handedOut = true; return [carrier]; }
        return origEquipped.call(this, loc, ...more);
      };
      restoreEquipped = () => {
        if (hadOwn) this.getEquippedArmors = origEquipped;
        else delete this.getEquippedArmors;
      };
      // nothing is worn, so nothing worn ablates; the shield ablates below, under its own rule
      plan.ablation = 0;
    }

    let result;
    try {
      result = await call([
        damage, plan.bonusDamage, location, plan.ablation, ammoVariety, plan.ignoreArmorPercent, ignoreBelowSP, damageLethal, fd,
      ]);
    } finally {
      restore?.();
      restoreEquipped?.();
      restoreCarrierSp?.();
      for (const a of boosted) {
        const entry = state.boosts.get(a);
        if (!entry) continue;
        entry[location] -= plan.spBoosts[a.id];
        if (!entry[location]) delete entry[location];
        if (!Object.keys(entry).length) state.boosts.delete(a);
      }
    }

    // Ablate the shield once, after CPR applied the hit (CPR's own ablation of the worn armor is untouched).
    if (shieldAblation) {
      try {
        await ablateShield(shieldAblation.item, shieldAblation.loc, shieldAblation.amount, origCalc, ActorUtils);
      } catch (e) {
        log.warn?.(`${MODULE_ID} | could not ablate the shield`, e);
      }
    }
    return result;
  };

  return {
    state,
    uninstall() {
      Chat.RenderRollCard = origRender;
      Chat.damageApplication = origApplication;
      ActorUtils.calculateArmorSP = origCalc;
      actorProto._applyDamage = origApply;
    },
  };
}

function readCardTitle(message) {
  const html = message?.content ?? "";
  const m = /chat-rollTitle-stat[\s\S]*?<div[^>]*text-center[^>]*>\s*([^<]*?)\s*<\/div>/.exec(html);
  return m ? m[1] : "";
}

/**
 * Heavy Metalgear first-critical flag: cleared when the armor is repaired, i.e. an update takes its
 * ablation from above 0 back to 0 at every location (CPR's repair glyph, or reversing the hit).
 * Returns the flag change to merge into the update, or null.
 */
export function firstCritResetChange(itemSource, changes, flagUsed) {
  if (!flagUsed) return null;
  const get = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
  const locs = ["headLocation", "bodyLocation"];
  let touched = false;
  let wasAblated = false;
  let allZero = true;
  for (const loc of locs) {
    const before = Number(get(itemSource, `system.${loc}.ablation`)) || 0;
    const changed = get(changes, `system.${loc}.ablation`) ?? changes?.[`system.${loc}.ablation`];
    const after = changed === undefined ? before : Number(changed) || 0;
    if (changed !== undefined) touched = true;
    if (before > 0) wasAblated = true;
    if (after > 0) allZero = false;
  }
  if (touched && wasAblated && allZero) return { [`flags.${MODULE_ID}.firstCritUsed`]: false };
  return null;
}

/**
 * Ablate a shield's stored SP (body by default) by `amount`, the way CPR ablates armor: clamped so the current SP never
 * goes below 0 (ablation never above the SP, including upgrades).
 * @returns {Promise<number>} ablation actually applied
 */
export async function ablateShield(item, loc, amount, calcSp, ActorUtils) {
  const key = `${loc}Location`;
  const before = Number(item.system?.[key]?.ablation) || 0;
  const maxSp = Number(await calcSp.call(ActorUtils, item, loc, false)) || 0;
  const after = Math.min(before + amount, maxSp);
  if (after <= before) return 0;
  await item.update({ [`system.${key}.ablation`]: after });
  return after - before;
}
