// ACPAs cannot suffer Critical Injuries (SOF 2045). CPR 0.92.4 never rolls an injury while applying damage: it adds the
// critical bonus damage there and leaves the injury to the "roll critical injury" button on the actor sheet. So the injury
// is stopped at that button, before CPR's table roll, and everything else in CPR's flow stays as it is.
import { actorWearsAcpa } from "./rules.js";

/**
 * @param {object} SheetClass  CPRActorSheet (character and mook sheets inherit _rollCriticalInjury from it)
 * @param {function} [notify]  (message) => void
 * @returns {boolean} true when wrapped
 */
export function installCritBlock(SheetClass, notify = (m) => globalThis.ui?.notifications?.info(m)) {
  const proto = SheetClass?.prototype;
  if (typeof proto?._rollCriticalInjury !== "function") return false;
  if (proto._rollCriticalInjury.sacAcpaWrapped) return true;
  const orig = proto._rollCriticalInjury;
  const wrapped = function sacRollCriticalInjury(...args) {
    if (actorWearsAcpa(this.actor)) {
      notify(`${this.actor?.name ?? "This actor"} is in an ACPA, which cannot suffer Critical Injuries (SOF 2045).`);
      return undefined;
    }
    return orig.apply(this, args);
  };
  wrapped.sacAcpaWrapped = true;
  proto._rollCriticalInjury = wrapped;
  return true;
}
