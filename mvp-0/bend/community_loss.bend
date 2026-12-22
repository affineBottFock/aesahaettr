import Base

# Pilot only. Each reading is evidence for the literal occurrence of
# "Community law" in one fixed text. Unknown = unavailable, NOT absent.
# The same three values describe evidence for the final proposition.
type Truth is Data:
  Unknown{}
  Refuted{}
  Established{}

type Evidence is Data:
  Readings{s0: Truth, s1: Truth, n0: Truth, n1: Truth}

type World is Data:
  Texts{s0: Bool, s1: Bool, n0: Bool, n1: Bool}

def Loss.neg(x: Truth) -> Truth:
  match x:
    case Unknown{}:
      Unknown{}
    case Refuted{}:
      Established{}
    case Established{}:
      Refuted{}

def Loss.either(x: Truth, y: Truth) -> Truth:
  match x y:
    case Established{} _:
      Established{}
    case Refuted{} _:
      y
    case Unknown{} Established{}:
      Established{}
    case Unknown{} _:
      Unknown{}

# Loss in one jurisdiction = NOT (absent before OR present after).
def Loss.pair(before: Truth, after: Truth) -> Truth:
  Loss.neg(Loss.either(Loss.neg(before), after))

def Loss.decide(e: Evidence) -> Truth:
  match e:
    case Readings{s0, s1, n0, n1}:
      Loss.either(Loss.pair(s0, s1), Loss.pair(n0, n1))

# Independent two-valued question, evaluated only on complete worlds.
def Loss.holds(w: World) -> Bool:
  match w:
    case Texts{s0, s1, n0, n1}:
      ((s0 && Bool.not(s1)) || (n0 && Bool.not(n1)))

def Loss.resolve(x: Truth, fallback: Bool) -> Bool:
  match x:
    case Unknown{}:
      fallback
    case Refuted{}:
      False{}
    case Established{}:
      True{}

# W(e) = {complete(e, w) | w : World}. All four missing bits vary
# independently. Every representable observation admits at least one world.
def Loss.complete(e: Evidence, w: World) -> World:
  match e w:
    case Readings{a, b, c, d} Texts{i, j, k, l}:
      Texts{Loss.resolve(a, i), Loss.resolve(b, j), Loss.resolve(c, k), Loss.resolve(d, l)}

def Loss.known(b: Bool) -> Truth:
  match b:
    case True{}:
      Established{}
    case False{}:
      Refuted{}

# Compatible extensions fill holes only. A new state e' is an extension
# exactly when extend(e, e') = e'. Contradictory replacements are not covered.
def Loss.fill(x: Truth, extra: Truth) -> Truth:
  match x:
    case Unknown{}:
      extra
    case Refuted{}:
      Refuted{}
    case Established{}:
      Established{}

def Loss.extend(e: Evidence, extra: Evidence) -> Evidence:
  match e extra:
    case Readings{a, b, c, d} Readings{i, j, k, l}:
      Readings{Loss.fill(a, i), Loss.fill(b, j), Loss.fill(c, k), Loss.fill(d, l)}

# A definite result must persist. Unknown imposes no restriction.
def Loss.preserves(old: Truth, new: Truth) -> Bool:
  match old new:
    case Unknown{} _:
      True{}
    case Established{} Established{}:
      True{}
    case Refuted{} Refuted{}:
      True{}
    case _ _:
      False{}

def Loss.fill_preserves(+x: Truth, y: Truth) -> {Loss.preserves(x, Loss.fill(x, y)) == True{} : Bool}:
  match x:
    case Unknown{}:
      {==}
    case Refuted{}:
      {==}
    case Established{}:
      {==}

def Loss.false_type(x: Bool) -> Type:
  match x:
    case False{}:
      Unit
    case True{}:
      Empty

def Loss.absurd(p: {False{} == True{} : Bool}) -> Empty:
  %p : Loss.false_type(_)
  Unit{}

def Loss.right_true(u: Truth) -> {Loss.preserves(Established{}, Loss.either(u, Established{})) == True{} : Bool}:
  match u:
    case Established{}:
      {==}
    case Refuted{}:
      {==}
    case Unknown{}:
      {==}

def Loss.either_preserves(x: Truth, y: Truth, u: Truth, v: Truth,
  p: {Loss.preserves(x, u) == True{} : Bool}, q: {Loss.preserves(y, v) == True{} : Bool}) ->
  {Loss.preserves(Loss.either(x, y), Loss.either(u, v)) == True{} : Bool}:
  match x y u v:
    case Established{} _ Established{} _:
      {==}
    case Unknown{} Established{} _ Established{}:
      Loss.right_true(u)
    case Unknown{} Refuted{} _ _:
      {==}
    case Unknown{} Unknown{} _ _:
      {==}
    case Refuted{} _ Refuted{} _:
      q
    case Unknown{} Established{} _ Refuted{}:
      Empty.absurd({Loss.preserves(Loss.either(x, y), Loss.either(u, v)) == True{} : Bool}, Loss.absurd(q))
    case Unknown{} Established{} _ Unknown{}:
      Empty.absurd({Loss.preserves(Loss.either(x, y), Loss.either(u, v)) == True{} : Bool}, Loss.absurd(q))
    case Refuted{} _ Established{} _:
      Empty.absurd({Loss.preserves(Loss.either(x, y), Loss.either(u, v)) == True{} : Bool}, Loss.absurd(p))
    case Refuted{} _ Unknown{} _:
      Empty.absurd({Loss.preserves(Loss.either(x, y), Loss.either(u, v)) == True{} : Bool}, Loss.absurd(p))
    case Established{} _ Refuted{} _:
      Empty.absurd({Loss.preserves(Loss.either(x, y), Loss.either(u, v)) == True{} : Bool}, Loss.absurd(p))
    case Established{} _ Unknown{} _:
      Empty.absurd({Loss.preserves(Loss.either(x, y), Loss.either(u, v)) == True{} : Bool}, Loss.absurd(p))

def Loss.neg_preserves(x: Truth, y: Truth, p: {Loss.preserves(x, y) == True{} : Bool}) ->
  {Loss.preserves(Loss.neg(x), Loss.neg(y)) == True{} : Bool}:
  match x y:
    case Unknown{} _:
      {==}
    case Refuted{} Unknown{}:
      p
    case Refuted{} Refuted{}:
      p
    case Refuted{} Established{}:
      p
    case Established{} Unknown{}:
      p
    case Established{} Refuted{}:
      p
    case Established{} Established{}:
      p

def Loss.pair_preserves(+a: Truth, +b: Truth, +i: Truth, +j: Truth,
  p: {Loss.preserves(a, i) == True{} : Bool}, q: {Loss.preserves(b, j) == True{} : Bool}) ->
  {Loss.preserves(Loss.pair(a, b), Loss.pair(i, j)) == True{} : Bool}:
  Loss.neg_preserves(Loss.either(Loss.neg(a), b), Loss.either(Loss.neg(i), j),
    Loss.either_preserves(Loss.neg(a), b, Loss.neg(i), j, Loss.neg_preserves(a, i, p), q))

law Loss.extension:
  for +e: Evidence
  for extra: Evidence
  {Loss.preserves(Loss.decide(e), Loss.decide(Loss.extend(e, extra))) == True{} : Bool}

def Loss.extension(e, extra):
  match e extra:
    case Readings{+a, +b, +c, +d} Readings{+i, +j, +k, +l}:
      +aa = Loss.fill(a, i)
      +bb = Loss.fill(b, j)
      +cc = Loss.fill(c, k)
      +dd = Loss.fill(d, l)
      Loss.either_preserves(Loss.pair(a, b), Loss.pair(c, d), Loss.pair(aa, bb), Loss.pair(cc, dd),
        Loss.pair_preserves(a, b, aa, bb, Loss.fill_preserves(a, i), Loss.fill_preserves(b, j)),
        Loss.pair_preserves(c, d, cc, dd, Loss.fill_preserves(c, k), Loss.fill_preserves(d, l)))

# Going backwards along an extension may erase certainty but cannot reverse it.
def Loss.no_reversal(stronger: Truth, weaker: Truth) -> Bool:
  match stronger weaker:
    case Established{} Refuted{}:
      False{}
    case Refuted{} Established{}:
      False{}
    case _ _:
      True{}

def Loss.backwards(x: Truth, y: Truth, p: {Loss.preserves(x, y) == True{} : Bool}) ->
  {Loss.no_reversal(y, x) == True{} : Bool}:
  match x y:
    case Established{} Refuted{}:
      p
    case Refuted{} Established{}:
      p
    case Established{} Established{}:
      {==}
    case Refuted{} Refuted{}:
      {==}
    case Unknown{} Established{}:
      {==}
    case Unknown{} Refuted{}:
      {==}
    case _ Unknown{}:
      {==}

law Loss.forgetting:
  for +e: Evidence
  for +extra: Evidence
  {Loss.no_reversal(Loss.decide(Loss.extend(e, extra)), Loss.decide(e)) == True{} : Bool}

def Loss.forgetting(e, extra):
  Loss.backwards(Loss.decide(e), Loss.decide(Loss.extend(e, extra)), Loss.extension(e, extra))

# A completion is an extension by the four independently supplied Boolean bits.
def Loss.read(w: World) -> Evidence:
  match w:
    case Texts{i, j, k, l}:
      Readings{Loss.known(i), Loss.known(j), Loss.known(k), Loss.known(l)}

def Loss.complete_bit(x: Truth, i: Bool) -> {Loss.fill(x, Loss.known(i)) == Loss.known(Loss.resolve(x, i)) : Truth}:
  match x:
    case Unknown{}:
      {==}
    case Refuted{}:
      {==}
    case Established{}:
      {==}

def Loss.complete_read(+e: Evidence, +w: World) -> {Loss.extend(e, Loss.read(w)) == Loss.read(Loss.complete(e, w)) : Evidence}:
  match e w:
    case Readings{+a, +b, +c, +d} Texts{+i, +j, +k, +l}:
      +left = Loss.extend(e, Loss.read(w))
      %Loss.complete_bit(a, i) : {left == Readings{_, Loss.known(Loss.resolve(b, j)), Loss.known(Loss.resolve(c, k)), Loss.known(Loss.resolve(d, l))} : Evidence}
      %Loss.complete_bit(b, j) : {left == Readings{Loss.fill(a, Loss.known(i)), _, Loss.known(Loss.resolve(c, k)), Loss.known(Loss.resolve(d, l))} : Evidence}
      %Loss.complete_bit(c, k) : {left == Readings{Loss.fill(a, Loss.known(i)), Loss.fill(b, Loss.known(j)), _, Loss.known(Loss.resolve(d, l))} : Evidence}
      %Loss.complete_bit(d, l) : {left == Readings{Loss.fill(a, Loss.known(i)), Loss.fill(b, Loss.known(j)), Loss.fill(c, Loss.known(k)), _} : Evidence}
      {==}

def Loss.known_pair(a: Bool, b: Bool) -> {Loss.pair(Loss.known(a), Loss.known(b)) == Loss.known((a && Bool.not(b))) : Truth}:
  match a b:
    case False{} _:
      {==}
    case True{} False{}:
      {==}
    case True{} True{}:
      {==}

def Loss.known_either(a: Bool, b: Bool) -> {Loss.either(Loss.known(a), Loss.known(b)) == Loss.known((a || b)) : Truth}:
  match a:
    case True{}:
      {==}
    case False{}:
      {==}

def Loss.total(+w: World) -> {Loss.decide(Loss.read(w)) == Loss.known(Loss.holds(w)) : Truth}:
  match w:
    case Texts{+a, +b, +c, +d}:
      +x = (a && Bool.not(b))
      +y = (c && Bool.not(d))
      %Loss.known_either(x, y) : {Loss.decide(Loss.read(w)) == _ : Truth}
      %Loss.known_pair(a, b) : {Loss.decide(Loss.read(w)) == Loss.either(_, Loss.known(y)) : Truth}
      %Loss.known_pair(c, d) : {Loss.decide(Loss.read(w)) == Loss.either(Loss.pair(Loss.known(a), Loss.known(b)), _) : Truth}
      {==}

# Every definite answer agrees with every compatible world.
law Loss.sound:
  for +e: Evidence
  for +w: World
  {Loss.preserves(Loss.decide(e), Loss.known(Loss.holds(Loss.complete(e, w)))) == True{} : Bool}

def Loss.sound(e, w):
  %Loss.total(Loss.complete(e, w)) : {Loss.preserves(Loss.decide(e), _) == True{} : Bool}
  %Loss.complete_read(e, w) : {Loss.preserves(Loss.decide(e), Loss.decide(_)) == True{} : Bool}
  Loss.extension(e, Loss.read(w))

# Constructive completeness. Missing before/after bits have opposite polarity.
# No bit is shared by the two pairs, so both can realize the same extremum.
def Loss.seed(+target: Bool) -> World:
  Texts{target, Bool.not(target), target, Bool.not(target)}

def Loss.pair_bound(a: Truth, b: Truth, +t: Bool) ->
  {(Loss.resolve(a, t) && Bool.not(Loss.resolve(b, Bool.not(t)))) == Loss.resolve(Loss.pair(a, b), t) : Bool}:
  match a b t:
    case Refuted{} _ _:
      {==}
    case Established{} Refuted{} _:
      {==}
    case Established{} Established{} _:
      {==}
    case Established{} Unknown{} True{}:
      {==}
    case Established{} Unknown{} False{}:
      {==}
    case Unknown{} _ False{}:
      {==}
    case Unknown{} Unknown{} True{}:
      {==}
    case Unknown{} Refuted{} True{}:
      {==}
    case Unknown{} Established{} True{}:
      {==}

def Loss.either_bound(x: Truth, y: Truth, +t: Bool) ->
  {(Loss.resolve(x, t) || Loss.resolve(y, t)) == Loss.resolve(Loss.either(x, y), t) : Bool}:
  match x y t:
    case Established{} _ _:
      {==}
    case Refuted{} _ _:
      {==}
    case Unknown{} Established{} True{}:
      {==}
    case Unknown{} Established{} False{}:
      {==}
    case Unknown{} Unknown{} True{}:
      {==}
    case Unknown{} Unknown{} False{}:
      {==}
    case Unknown{} Refuted{} True{}:
      {==}
    case Unknown{} Refuted{} False{}:
      {==}

# In particular, if decide(e) = Unknown, either Boolean outcome can be
# exhibited by taking the corresponding target, not just conjectured.
law Loss.witness:
  for +e: Evidence
  for +target: Bool
  {Loss.holds(Loss.complete(e, Loss.seed(target))) == Loss.resolve(Loss.decide(e), target) : Bool}

def Loss.witness(e, target):
  match e:
    case Readings{+a, +b, +c, +d}:
      +left = Loss.holds(Loss.complete(e, Loss.seed(target)))
      %Loss.either_bound(Loss.pair(a, b), Loss.pair(c, d), target) : {left == _ : Bool}
      %Loss.pair_bound(a, b, target) : {left == (_ || Loss.resolve(Loss.pair(c, d), target)) : Bool}
      %Loss.pair_bound(c, d, target) : {left == ((Loss.resolve(a, target) && Bool.not(Loss.resolve(b, Bool.not(target)))) || _) : Bool}
      {==}

def Loss.agreement(x: Truth, +answer: Bool,
  lo: {Loss.resolve(x, False{}) == answer : Bool}, hi: {Loss.resolve(x, True{}) == answer : Bool}) ->
  {x == Loss.known(answer) : Truth}:
  match x answer:
    case Established{} _:
      %lo : {Established{} == Loss.known(_) : Truth}
      {==}
    case Refuted{} _:
      %lo : {Refuted{} == Loss.known(_) : Truth}
      {==}
    case Unknown{} True{}:
      Empty.absurd({Unknown{} == Established{} : Truth}, Loss.absurd(lo))
    case Unknown{} False{}:
      Empty.absurd({Unknown{} == Refuted{} : Truth}, Loss.absurd(Equal.sym(Bool, True{}, False{}, hi)))

# Unanimity over all completions implies unanimity on these two particular
# completions. This stronger sufficient condition needs no enumeration.
law Loss.complete_decision:
  for +e: Evidence
  for +answer: Bool
  for lo: {Loss.holds(Loss.complete(e, Loss.seed(False{}))) == answer : Bool}
  for hi: {Loss.holds(Loss.complete(e, Loss.seed(True{}))) == answer : Bool}
  {Loss.decide(e) == Loss.known(answer) : Truth}

def Loss.complete_decision(e, answer, lo, hi):
  p = Equal.trans(Bool, Loss.resolve(Loss.decide(e), False{}), Loss.holds(Loss.complete(e, Loss.seed(False{}))), answer,
    Equal.sym(Bool, Loss.holds(Loss.complete(e, Loss.seed(False{}))), Loss.resolve(Loss.decide(e), False{}), Loss.witness(e, False{})), lo)
  q = Equal.trans(Bool, Loss.resolve(Loss.decide(e), True{}), Loss.holds(Loss.complete(e, Loss.seed(True{}))), answer,
    Equal.sym(Bool, Loss.holds(Loss.complete(e, Loss.seed(True{}))), Loss.resolve(Loss.decide(e), True{}), Loss.witness(e, True{})), hi)
  Loss.agreement(Loss.decide(e), answer, p, q)
