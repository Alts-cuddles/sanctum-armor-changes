// Sanctum Armor Changes - wraps CPR 0.92.4's own damage path.
// Dependencies are passed in so the same code runs in Foundry and in the Node tests.

import { MODULE_ID, classifyAttack, planDamage } from "./rules.js";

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
    const call = (a) => origApply.call(this, ...a, ...rest);
    const original = [damage, bonusDamage, location, ablation, ammoVariety, ignoreArmorPercent, ignoreBelowSP, damageLethal, formData];
    if (location === "brain" || (location !== "head" && location !== "body") || typeof this.getEquippedArmors !== "function") {
      return call(original);
    }

    let plan;
    let armors;
    try {
      const ctx = findContext(damage, ablation, ammoVariety, ignoreArmorPercent);
      const attack = classifyAttack(ctx?.info ?? null, ammoVariety || "", ctx?.title ?? "");
      armors = this.getEquippedArmors(location);
      const armorData = [];
      for (const a of armors) {
        armorData.push({
          id: a.id,
          name: a.name,
          sp: await origCalc.call(ActorUtils, a, location, true),
          firstCritUsed: !!a.getFlag?.(MODULE_ID, "firstCritUsed"),
        });
      }
      const shields = this.getEquippedArmors("shield");
      const shield = shields.length
        ? { hp: Math.max(...shields.map((s) => Number(s.system?.shieldHitPoints?.value) || 0)) }
        : null;
      plan = planDamage({
        armors: armorData,
        attack,
        args: { damage, bonusDamage, ablation, ammoVariety, ignoreArmorPercent, ignoreBelowSP },
        shield,
        useShield: !!formData?.useShield,
      });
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

    try {
      return await call([
        damage, plan.bonusDamage, location, plan.ablation, ammoVariety, plan.ignoreArmorPercent, ignoreBelowSP, damageLethal, fd,
      ]);
    } finally {
      restore?.();
      for (const a of boosted) {
        const entry = state.boosts.get(a);
        if (!entry) continue;
        entry[location] -= plan.spBoosts[a.id];
        if (!entry[location]) delete entry[location];
        if (!Object.keys(entry).length) state.boosts.delete(a);
      }
    }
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
