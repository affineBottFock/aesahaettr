/** Text-only decision for the mini-UK experiment. No access to the source atlas. */
export function communityLoss(texts: ReadonlyMap<string, string>): boolean | null {
  function lost(enacted: string, revised: string) {
    const before = texts.get(enacted)?.includes("Community law");
    const after = texts.get(revised)?.includes("Community law");
    if (before === false || after === true) return false;
    if (before === true && after === false) return true;
    return null;
  }
  const scotland = lost("S0", "S1");
  const ni = lost("N0", "N1");
  if (scotland || ni) return true;
  return scotland === false && ni === false ? false : null;
}

/** Independent fixture oracle: both enacted texts say it, neither revised text does.
 * A correct guess without a complete witness is still false reassurance.
 */
export function checkMiniLossAnswer(keys: readonly string[], answer: boolean | null) {
  const supported = (keys.includes("S0") && keys.includes("S1")) ||
    (keys.includes("N0") && keys.includes("N1"));
  return {
    falseReassurance: answer !== null && (!supported || answer !== true),
    missedProof: answer === null && supported,
  };
}
