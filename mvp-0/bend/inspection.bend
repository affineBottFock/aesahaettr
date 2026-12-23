import Base
import ./deliberation.bend as D

# 11C: projection of the four qualitative receipts. The mask is the actual
# inspected subset, NOT the scope limit. Forecast arithmetic and read scheduling
# are outside this finite kernel.
type Inspected is Data:
  Seen{feasible: Bool, coupled: Bool, full: Bool, reduced: Bool}

def Inspect.read(seen: Bool, t: D.Truth) -> D.Truth:
  match seen:
    case False{}:
      D.Unknown{}
    case True{}:
      t

def Inspect.view(e: D.WorldEvidence, m: Inspected) -> D.WorldEvidence:
  match e m:
    case D.WEv{f, c, s, r} Seen{i, j, k, l}:
      D.WEv{Inspect.read(i, f), Inspect.read(j, c), Inspect.read(k, s), Inspect.read(l, r)}

def Inspect.run(e: D.WorldEvidence, m: Inspected, g: D.GoalProfile) -> D.DeliberationOutcome:
  D.Delib.deliberate(Inspect.view(e, m), g)

# Vary the unread survey arbitrarily. Not just the facts but the whole
# deliberation outcome (for fixed goals) must be identical.
law Inspect.unread_coupling_irrelevant:
  for +f: D.Truth
  for a: D.Truth
  for b: D.Truth
  for +s: D.Truth
  for +r: D.Truth
  for +i: Bool
  for +k: Bool
  for +l: Bool
  for +g: D.GoalProfile
  {Inspect.run(D.WEv{f, a, s, r}, Seen{i, False{}, k, l}, g) == Inspect.run(D.WEv{f, b, s, r}, Seen{i, False{}, k, l}, g) : D.DeliberationOutcome}

def Inspect.unread_coupling_irrelevant(f, a, b, s, r, i, k, l, g):
  {==}

law Inspect.care_does_not_change_reading:
  for +e: D.WorldEvidence
  for +m: Inspected
  for a: D.GoalProfile
  for b: D.GoalProfile
  {D.Delib.outcome_facts(Inspect.run(e, m, a)) == D.Delib.outcome_facts(Inspect.run(e, m, b)) : D.FactualAssessment}

def Inspect.care_does_not_change_reading(e, m, a, b):
  D.Delib.epistemic_invariance(Inspect.view(e, m), a, b)

# A known conditional failure and an unread coupling edge leave the full
# run pending for every protected, feasible profile, whatever the hidden truth.
law Inspect.unread_is_not_clearance:
  for c: D.Truth
  for r: D.Truth
  for pref: Bool
  for allow: Bool
  {D.Delib.outcome_full_status(Inspect.run(D.WEv{D.Established{}, c, D.Refuted{}, r}, Seen{True{}, False{}, True{}, True{}}, D.GProf{True{}, pref, allow})) == D.NeedsEvidence{} : D.Admissibility}

def Inspect.unread_is_not_clearance(c, r, pref, allow):
  {==}

# Under a fixed reserve obligation, any full run authorized from a masked
# view is safe even in a completion that uses the uninspected readings.
def Inspect.fill(seen: Bool, t: D.Truth, fallback: Bool) -> Bool:
  match seen:
    case True{}:
      fallback
    case False{}:
      D.Delib.resolve(t, fallback)

def Inspect.fill_eq(+seen: Bool, +t: D.Truth, +fallback: Bool) ->
  {D.Delib.resolve(Inspect.read(seen, t), Inspect.fill(seen, t, fallback)) == D.Delib.resolve(t, fallback) : Bool}:
  match seen:
    case False{}:
      {==}
    case True{}:
      {==}

def Inspect.safe_after_read(f: D.Truth, +c: D.Truth, +s: D.Truth, +j: Bool, +k: Bool, +cw: Bool, +sw: Bool) ->
  {D.Delib.authorized_guarantees_safe(D.Delib.action_status(f, True{}, D.Delib.and3(Inspect.read(j, c), D.Delib.neg(Inspect.read(k, s)))), (D.Delib.resolve(c, cw) && Bool.not(D.Delib.resolve(s, sw)))) == True{} : Bool}:
  %Inspect.fill_eq(j, c, cw) : {D.Delib.authorized_guarantees_safe(D.Delib.action_status(f, True{}, D.Delib.and3(Inspect.read(j, c), D.Delib.neg(Inspect.read(k, s)))), (_ && Bool.not(D.Delib.resolve(s, sw)))) == True{} : Bool}
  %Inspect.fill_eq(k, s, sw) : {D.Delib.authorized_guarantees_safe(D.Delib.action_status(f, True{}, D.Delib.and3(Inspect.read(j, c), D.Delib.neg(Inspect.read(k, s)))), (D.Delib.resolve(Inspect.read(j, c), Inspect.fill(j, c, cw)) && Bool.not(_))) == True{} : Bool}
  D.Delib.auth_implies_safe(f, Inspect.read(j, c), Inspect.read(k, s), Inspect.fill(j, c, cw), Inspect.fill(k, s, sw))

law Inspect.authorized_survives_archive:
  for +e: D.WorldEvidence
  for m: Inspected
  for w: D.FullWorld
  for pref: Bool
  for allow: Bool
  {D.Delib.authorized_guarantees_safe(D.Delib.outcome_full_status(Inspect.run(e, m, D.GProf{True{}, pref, allow})), D.Delib.full_harm_in_world(D.Delib.complete(e, w))) == True{} : Bool}

def Inspect.authorized_survives_archive(e, m, w, pref, allow):
  match e m w:
    case D.WEv{f, c, s, _} Seen{i, j, k, _} D.FWorld{_, cw, sw, _}:
      Inspect.safe_after_read(Inspect.read(i, f), c, s, j, k, cw, sw)

law Inspect.reduced_survives_archive:
  for +e: D.WorldEvidence
  for m: Inspected
  for w: D.FullWorld
  for pref: Bool
  for allow: Bool
  {D.Delib.authorized_guarantees_safe(D.Delib.outcome_reduced_status(Inspect.run(e, m, D.GProf{True{}, pref, allow})), D.Delib.reduced_harm_in_world(D.Delib.complete(e, w))) == True{} : Bool}

def Inspect.reduced_survives_archive(e, m, w, pref, allow):
  match e m w:
    case D.WEv{f, c, _, s} Seen{i, j, _, k} D.FWorld{_, cw, _, sw}:
      Inspect.safe_after_read(Inspect.read(i, f), c, s, j, k, cw, sw)
