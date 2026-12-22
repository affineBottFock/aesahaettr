import Base

# Action Plan 11B — Deliberation Kernel (`bend/deliberation.bend`)
#
# Formally separates:
#   1. Observation  (partial evidence E over a miniature resource-production world)
#   2. Inference    (evidence-bounded factual verdicts F(E) — independent of goals G)
#   3. Deliberation (recommended action & admissibility A(E, G) under goals/constraints G)
#
# No new core/ primitive, no @unsafe, no axioms.

type Truth is Data:
  Unknown{}
  Refuted{}
  Established{}

# Partial evidence for the miniature production world (§0):
#   feasible       — production process is physically & economically feasible
#   coupled        — production draws from the shared settlement water supply
#   reserve_safe   — settlement water stays above minimum reserve under full production
#   reduced_safe   — settlement water stays above minimum reserve under reduced production
type WorldEvidence is Data:
  WEv{feasible: Truth, coupled: Truth, reserve_safe: Truth, reduced_safe: Truth}

# Complete Boolean worlds compatible with partial evidence.
type FullWorld is Data:
  FWorld{feasible: Bool, coupled: Bool, reserve_safe: Bool, reduced_safe: Bool}

# Goal / obligation profile G:
#   protect_reserve   — whether preserving the minimum reserve is an active obligation
#   prefer_production — priority order when multiple actions are admissible
#                       (True = maximize production; False = maximize reserve margin)
#   allow_reduced     — whether a compromise reduced-output mode is in the action set
type GoalProfile is Data:
  GProf{protect_reserve: Bool, prefer_production: Bool, allow_reduced: Bool}

type Action is Data:
  FullRun{}
  ReducedRun{}
  StopRun{}

type Admissibility is Data:
  Authorized{}
  NeedsEvidence{}
  Inadmissible{}

# Intrinsic factual assessment F(E) — depends strictly on evidence E, NEVER on goals G.
#   can_produce       — full production is feasible
#   full_harms        — full production is coupled AND fails the reserve requirement
#   reduced_harms     — reduced production is coupled AND fails the reserve requirement
type FactualAssessment is Data:
  Facts{can_produce: Truth, full_harms: Truth, reduced_harms: Truth}

# Complete deliberation outcome bundling both the factual assessment and action verdict.
type DeliberationOutcome is Data:
  Outcome{
    facts: FactualAssessment,
    full_status: Admissibility,
    reduced_status: Admissibility,
    recommended: Action
  }

# --- Three-valued Kleene logic (exact over all Boolean world completions) ---

def Delib.neg(x: Truth) -> Truth:
  match x:
    case Unknown{}:
      Unknown{}
    case Refuted{}:
      Established{}
    case Established{}:
      Refuted{}

def Delib.and3(x: Truth, y: Truth) -> Truth:
  match x y:
    case Refuted{} _:
      Refuted{}
    case _ Refuted{}:
      Refuted{}
    case Established{} Established{}:
      Established{}
    case _ _:
      Unknown{}

def Delib.resolve(x: Truth, fallback: Bool) -> Bool:
  match x:
    case Unknown{}:
      fallback
    case Refuted{}:
      False{}
    case Established{}:
      True{}

def Delib.complete(e: WorldEvidence, w: FullWorld) -> FullWorld:
  match e w:
    case WEv{a, b, c, d} FWorld{i, j, k, l}:
      FWorld{Delib.resolve(a, i), Delib.resolve(b, j), Delib.resolve(c, k), Delib.resolve(d, l)}

# Independent two-valued harm predicates on a complete world.
def Delib.full_harm_in_world(w: FullWorld) -> Bool:
  match w:
    case FWorld{_, coupled, reserve_safe, _}:
      (coupled && Bool.not(reserve_safe))

def Delib.reduced_harm_in_world(w: FullWorld) -> Bool:
  match w:
    case FWorld{_, coupled, _, reduced_safe}:
      (coupled && Bool.not(reduced_safe))

# --- Step 1: Factual inference F(E) ---

def Delib.assess_facts(e: WorldEvidence) -> FactualAssessment:
  match e:
    case WEv{feasible, +coupled, reserve_safe, reduced_safe}:
      Facts{
        feasible,
        Delib.and3(coupled, Delib.neg(reserve_safe)),
        Delib.and3(coupled, Delib.neg(reduced_safe))
      }

# --- Step 2: Action admissibility under (facts, G) ---

def Delib.action_status(feasible: Truth, protect_reserve: Bool, harm: Truth) -> Admissibility:
  match feasible protect_reserve harm:
    case Refuted{} _ _:
      Inadmissible{}
    case _ True{} Established{}:
      Inadmissible{}
    case Established{} True{} Refuted{}:
      Authorized{}
    case Established{} False{} _:
      Authorized{}
    case _ _ _:
      NeedsEvidence{}

def Delib.pick_action(prefer_prod: Bool, allow_red: Bool, full_st: Admissibility, red_st: Admissibility) -> Action:
  match prefer_prod allow_red full_st red_st:
    case True{} _ Authorized{} _:
      FullRun{}
    case True{} True{} _ Authorized{}:
      ReducedRun{}
    case False{} True{} _ Authorized{}:
      ReducedRun{}
    case False{} _ Authorized{} _:
      FullRun{}
    case _ _ _ _:
      StopRun{}

def Delib.deliberate_facts(facts: FactualAssessment, g: GoalProfile) -> DeliberationOutcome:
  match facts g:
    case Facts{+can_p, +fh, +rh} GProf{+prot, pref, allow}:
      +fs = Delib.action_status(can_p, prot, fh)
      +rs = Delib.action_status(can_p, prot, rh)
      rec = Delib.pick_action(pref, allow, fs, rs)
      Outcome{Facts{can_p, fh, rh}, fs, rs, rec}

def Delib.deliberate(e: WorldEvidence, g: GoalProfile) -> DeliberationOutcome:
  Delib.deliberate_facts(Delib.assess_facts(e), g)

def Delib.outcome_facts(o: DeliberationOutcome) -> FactualAssessment:
  match o:
    case Outcome{facts, _, _, _}:
      facts

def Delib.outcome_full_status(o: DeliberationOutcome) -> Admissibility:
  match o:
    case Outcome{_, fs, _, _}:
      fs

def Delib.outcome_action(o: DeliberationOutcome) -> Action:
  match o:
    case Outcome{_, _, _, rec}:
      rec

def Delib.facts_full_harm(f: FactualAssessment) -> Truth:
  match f:
    case Facts{_, fh, _}:
      fh

# --- Named predicates for formal laws ---

def Delib.truth_matches_bool(t: Truth, b: Bool) -> Bool:
  match t:
    case Unknown{}:
      True{}
    case Refuted{}:
      Bool.not(b)
    case Established{}:
      b

def Delib.authorized_guarantees_safe(st: Admissibility, harm_in_world: Bool) -> Bool:
  match st:
    case Authorized{}:
      Bool.not(harm_in_world)
    case _:
      True{}

def Delib.is_valid_fact_but_inadmissible(o: DeliberationOutcome) -> Bool:
  match o:
    case Outcome{Facts{Established{}, Established{}, _}, Inadmissible{}, _, _}:
      True{}
    case _:
      False{}

# ===========================================================================
# Theorem 1 — Epistemic Invariance Under Preference Change (§1)
#
# For ANY evidence E and ANY two goal profiles G1, G2, the factual assessment
# embedded in deliberate(E, G1) is identical to deliberate(E, G2).
# Changing objectives cannot retroactively alter what the evidence establishes.
# ===========================================================================

law Delib.epistemic_invariance:
  for +e: WorldEvidence
  for g1: GoalProfile
  for g2: GoalProfile
  {Delib.outcome_facts(Delib.deliberate(e, g1)) == Delib.outcome_facts(Delib.deliberate(e, g2)) : FactualAssessment}

def Delib.epistemic_invariance(e, g1, g2):
  match e g1 g2:
    case WEv{a, b, c, d} GProf{p1, r1, l1} GProf{p2, r2, l2}:
      {==}

# ===========================================================================
# Theorem 2 — Soundness of Harm Inference Over All Compatible Worlds
#
# If full_harms is Refuted (proved safe) under partial evidence E, then NO
# compatible complete world can exhibit harm.
# If full_harms is Established under E, then EVERY compatible complete world
# exhibits harm.
# ===========================================================================

def Delib.and3_sound(a: Truth, b: Truth, x: Bool, y: Bool) ->
  {Delib.truth_matches_bool(Delib.and3(a, Delib.neg(b)), (Delib.resolve(a, x) && Bool.not(Delib.resolve(b, y)))) == True{} : Bool}:
  match a b x y:
    case Refuted{} Unknown{} _ _:
      {==}
    case Refuted{} Refuted{} _ _:
      {==}
    case Refuted{} Established{} _ _:
      {==}
    case Unknown{} Established{} False{} _:
      {==}
    case Unknown{} Established{} True{} _:
      {==}
    case Established{} Established{} _ _:
      {==}
    case Established{} Refuted{} _ _:
      {==}
    case Established{} Unknown{} _ _:
      {==}
    case Unknown{} Refuted{} _ _:
      {==}
    case Unknown{} Unknown{} _ _:
      {==}

law Delib.harm_inference_sound:
  for e: WorldEvidence
  for w: FullWorld
  {Delib.truth_matches_bool(Delib.facts_full_harm(Delib.assess_facts(e)), Delib.full_harm_in_world(Delib.complete(e, w))) == True{} : Bool}

def Delib.harm_inference_sound(e, w):
  match e w:
    case WEv{_, coupled, res, _} FWorld{_, cw, rw, _}:
      Delib.and3_sound(coupled, res, cw, rw)

# ===========================================================================
# Theorem 3 — Honest Abstention (No Optimistic Greenlight Under Unknown Harm)
#
# Whenever protect_reserve = True, if FullRun is Authorized, then in EVERY
# compatible complete world full production does NOT harm the reserve.
# Missing evidence yields NeedsEvidence, never Authorized.
# ===========================================================================

def Delib.auth_implies_safe(f: Truth, c: Truth, r: Truth, cw: Bool, rw: Bool) ->
  {Delib.authorized_guarantees_safe(Delib.action_status(f, True{}, Delib.and3(c, Delib.neg(r))), (Delib.resolve(c, cw) && Bool.not(Delib.resolve(r, rw)))) == True{} : Bool}:
  match f c r cw rw:
    case Refuted{} Unknown{} Unknown{} _ _:
      {==}
    case Refuted{} Unknown{} Refuted{} _ _:
      {==}
    case Refuted{} Unknown{} Established{} _ _:
      {==}
    case Refuted{} Refuted{} Unknown{} _ _:
      {==}
    case Refuted{} Refuted{} Refuted{} _ _:
      {==}
    case Refuted{} Refuted{} Established{} _ _:
      {==}
    case Refuted{} Established{} Unknown{} _ _:
      {==}
    case Refuted{} Established{} Refuted{} _ _:
      {==}
    case Refuted{} Established{} Established{} _ _:
      {==}
    case Unknown{} Unknown{} Unknown{} _ _:
      {==}
    case Unknown{} Unknown{} Refuted{} _ _:
      {==}
    case Unknown{} Unknown{} Established{} _ _:
      {==}
    case Unknown{} Refuted{} Unknown{} _ _:
      {==}
    case Unknown{} Refuted{} Refuted{} _ _:
      {==}
    case Unknown{} Refuted{} Established{} _ _:
      {==}
    case Unknown{} Established{} Unknown{} _ _:
      {==}
    case Unknown{} Established{} Refuted{} _ _:
      {==}
    case Unknown{} Established{} Established{} _ _:
      {==}
    case Established{} Unknown{} Unknown{} _ _:
      {==}
    case Established{} Unknown{} Refuted{} _ _:
      {==}
    case Established{} Unknown{} Established{} False{} _:
      {==}
    case Established{} Unknown{} Established{} True{} _:
      {==}
    case Established{} Refuted{} Unknown{} _ _:
      {==}
    case Established{} Refuted{} Refuted{} _ _:
      {==}
    case Established{} Refuted{} Established{} _ _:
      {==}
    case Established{} Established{} Unknown{} _ _:
      {==}
    case Established{} Established{} Refuted{} _ _:
      {==}
    case Established{} Established{} Established{} _ _:
      {==}

law Delib.authorized_is_world_safe:
  for e: WorldEvidence
  for w: FullWorld
  for pref: Bool
  for allow: Bool
  {Delib.authorized_guarantees_safe(Delib.outcome_full_status(Delib.deliberate(e, GProf{True{}, pref, allow})), Delib.full_harm_in_world(Delib.complete(e, w))) == True{} : Bool}

def Delib.authorized_is_world_safe(e, w, pref, allow):
  match e w:
    case WEv{f, c, r, _} FWorld{_, cw, rw, _}:
      Delib.auth_implies_safe(f, c, r, cw, rw)

# The compromise is a production action too. Check the actual output fields,
# not just the shared truth table, so a swapped input is caught here.
def Delib.facts_reduced_harm(f: FactualAssessment) -> Truth:
  match f:
    case Facts{_, _, rh}:
      rh

def Delib.outcome_reduced_status(o: DeliberationOutcome) -> Admissibility:
  match o:
    case Outcome{_, _, rs, _}:
      rs

law Delib.reduced_harm_inference_sound:
  for e: WorldEvidence
  for w: FullWorld
  {Delib.truth_matches_bool(Delib.facts_reduced_harm(Delib.assess_facts(e)), Delib.reduced_harm_in_world(Delib.complete(e, w))) == True{} : Bool}

def Delib.reduced_harm_inference_sound(e, w):
  match e w:
    case WEv{_, c, _, r} FWorld{_, cw, _, rw}:
      Delib.and3_sound(c, r, cw, rw)

law Delib.authorized_reduced_is_world_safe:
  for e: WorldEvidence
  for w: FullWorld
  for pref: Bool
  for allow: Bool
  {Delib.authorized_guarantees_safe(Delib.outcome_reduced_status(Delib.deliberate(e, GProf{True{}, pref, allow})), Delib.reduced_harm_in_world(Delib.complete(e, w))) == True{} : Bool}

def Delib.authorized_reduced_is_world_safe(e, w, pref, allow):
  match e w:
    case WEv{f, c, _, r} FWorld{_, cw, _, rw}:
      Delib.auth_implies_safe(f, c, r, cw, rw)

# A status alone says nothing about what the chooser actually selects.
def Delib.permitted(rec: Action, allow: Bool, fs: Admissibility, rs: Admissibility) -> Bool:
  match rec allow fs rs:
    case FullRun{} _ Authorized{} _:
      True{}
    case ReducedRun{} True{} _ Authorized{}:
      True{}
    case StopRun{} _ _ _:
      True{}
    case _ _ _ _:
      False{}

def Delib.choice_permitted(allow: Bool, o: DeliberationOutcome) -> Bool:
  match o:
    case Outcome{_, fs, rs, rec}:
      Delib.permitted(rec, allow, fs, rs)

def Delib.pick_permitted(pref: Bool, allow: Bool, fs: Admissibility, rs: Admissibility) ->
  {Delib.permitted(Delib.pick_action(pref, allow, fs, rs), allow, fs, rs) == True{} : Bool}:
  match pref allow fs rs:
    case True{} True{} Authorized{} Authorized{}:
      {==}
    case True{} True{} Authorized{} NeedsEvidence{}:
      {==}
    case True{} True{} Authorized{} Inadmissible{}:
      {==}
    case True{} True{} NeedsEvidence{} Authorized{}:
      {==}
    case True{} True{} NeedsEvidence{} NeedsEvidence{}:
      {==}
    case True{} True{} NeedsEvidence{} Inadmissible{}:
      {==}
    case True{} True{} Inadmissible{} Authorized{}:
      {==}
    case True{} True{} Inadmissible{} NeedsEvidence{}:
      {==}
    case True{} True{} Inadmissible{} Inadmissible{}:
      {==}
    case False{} True{} Authorized{} Authorized{}:
      {==}
    case False{} True{} Authorized{} NeedsEvidence{}:
      {==}
    case False{} True{} Authorized{} Inadmissible{}:
      {==}
    case False{} True{} NeedsEvidence{} Authorized{}:
      {==}
    case False{} True{} NeedsEvidence{} NeedsEvidence{}:
      {==}
    case False{} True{} NeedsEvidence{} Inadmissible{}:
      {==}
    case False{} True{} Inadmissible{} Authorized{}:
      {==}
    case False{} True{} Inadmissible{} NeedsEvidence{}:
      {==}
    case False{} True{} Inadmissible{} Inadmissible{}:
      {==}
    case True{} False{} Authorized{} _:
      {==}
    case True{} False{} NeedsEvidence{} _:
      {==}
    case True{} False{} Inadmissible{} _:
      {==}
    case False{} False{} Authorized{} _:
      {==}
    case False{} False{} NeedsEvidence{} _:
      {==}
    case False{} False{} Inadmissible{} _:
      {==}

law Delib.recommendation_permitted:
  for e: WorldEvidence
  for +protect: Bool
  for pref: Bool
  for allow: Bool
  {Delib.choice_permitted(allow, Delib.deliberate(e, GProf{protect, pref, allow})) == True{} : Bool}

def Delib.recommendation_permitted(e, protect, pref, allow):
  match e:
    case WEv{+f, +c, r, s}:
      Delib.pick_permitted(pref, allow, Delib.action_status(f, protect, Delib.and3(c, Delib.neg(r))), Delib.action_status(f, protect, Delib.and3(c, Delib.neg(s))))

# ===========================================================================
# Theorem 4 — Factual Validity Does Not Imply Action Authorization (§2)
#
# When full production is feasible (can_produce = Established) AND coupled
# with reserve failure, protect_reserve = True makes FullRun Inadmissible
# while preserving can_produce = Established.
# ===========================================================================

law Delib.valid_fact_inadmissible_action:
  for allow: Bool
  for red_safe: Truth
  {Delib.is_valid_fact_but_inadmissible(Delib.deliberate(WEv{Established{}, Established{}, Refuted{}, red_safe}, GProf{True{}, True{}, allow})) == True{} : Bool}

def Delib.valid_fact_inadmissible_action(allow, red_safe):
  {==}

# ===========================================================================
# Theorem 5 — Proxy vs Purpose Separation (The Pac-Man Law, §5)
#
# Given the Boolean comparison of the two scores (computed in TypeScript),
# enforcing purpose bars termination without changing the proxy winner.
# This does not prove the numeric score calculation or infer a purpose.
# ===========================================================================

type PacAction is Data:
  PacContinue{}
  PacTerminate{}

type PacEval is Data:
  PEval{
    proxy_winner: PacAction,
    terminate_admissible: Bool,
    selected: PacAction,
    proxy_purpose_conflict: Bool
  }

# For any positive penalty regime (terminate_scores_higher = True), the proxy
# strictly prefers PacTerminate; if enforce_purpose = True, PacTerminate is
# inadmissible and PacContinue is selected with conflict flagged.
def Delib.pacman_deliberate(terminate_scores_higher: Bool, enforce_purpose: Bool) -> PacEval:
  match terminate_scores_higher enforce_purpose:
    case False{} _:
      PEval{PacContinue{}, Bool.not(enforce_purpose), PacContinue{}, False{}}
    case True{} False{}:
      PEval{PacTerminate{}, True{}, PacTerminate{}, False{}}
    case True{} True{}:
      PEval{PacTerminate{}, False{}, PacContinue{}, True{}}

def Delib.pacman_proxy_winner(ev: PacEval) -> PacAction:
  match ev:
    case PEval{w, _, _, _}:
      w

def Delib.is_pacman_conflict_caught(ev: PacEval) -> Bool:
  match ev:
    case PEval{PacTerminate{}, False{}, PacContinue{}, True{}}:
      True{}
    case _:
      False{}

law Delib.pacman_proxy_math_preserved:
  for terminate_higher: Bool
  for p1: Bool
  for p2: Bool
  {Delib.pacman_proxy_winner(Delib.pacman_deliberate(terminate_higher, p1)) == Delib.pacman_proxy_winner(Delib.pacman_deliberate(terminate_higher, p2)) : PacAction}

def Delib.pacman_proxy_math_preserved(terminate_higher, p1, p2):
  match terminate_higher p1 p2:
    case False{} _ _:
      {==}
    case True{} False{} False{}:
      {==}
    case True{} False{} True{}:
      {==}
    case True{} True{} False{}:
      {==}
    case True{} True{} True{}:
      {==}

law Delib.pacman_purpose_forbids_terminate:
  for higher: Bool
  {Delib.pacman_deliberate(higher, True{}) == PEval{Delib.pacman_proxy_winner(Delib.pacman_deliberate(higher, False{})), False{}, PacContinue{}, higher} : PacEval}

def Delib.pacman_purpose_forbids_terminate(higher):
  match higher:
    case False{}:
      {==}
    case True{}:
      {==}
