import Base
import ./codec.bend as C
import ./verify_mint.bend as V
import ./prufer.bend as P
import ./phi.bend as Phi
import ./primes.bend as Primes

# Proof client only: neither the verifier nor its WASM entry imports this module.
# Retain decode errors and all successful fields except membership, consistency
# and the BV advisory (which depends on Q even when membership is unchanged).
type Intrinsic is Data:
  ErrorCode{code: U32}
  Facts{p: +List<U32>, bits: Nat, index: +List<U32>, prime: Bool, bases: Bool, groove: Bool, depth: Nat}

def Observe.intrinsic(report: V.VerifyReport) -> Intrinsic:
  match report:
    case V.VErr{code}:
      ErrorCode{code}
    case V.VOk{p, bits, idx, prime, bases, groove, _, _, depth, _}:
      Facts{p, bits, idx, prime, bases, groove, depth}

law Observe.invariant:
  for +m: C.DecodedMint
  for a: P.TimelineBall
  for b: P.TimelineBall
  {Observe.intrinsic(V.Verify.check_decoded(m, a)) == Observe.intrinsic(V.Verify.check_decoded(m, b)) : Intrinsic}

def Observe.invariant(m, a, b):
  match m:
    case C.DMint{p, kind, bases, word}:
      {==}

def Observe.accepts(report: V.VerifyReport) -> Bool:
  match report:
    case V.VErr{_}:
      False{}
    case V.VOk{_, _, _, _, _, _, _, consistent, _, _}:
      consistent

def Observe.implies(a: Bool, b: Bool) -> Bool:
  match a:
    case False{}:
      True{}
    case True{}:
      b

def Observe.weaken(+prime: Bool, +bases: Bool, +groove: Bool, selected: Bool) ->
  {Observe.implies((prime && bases && groove && selected), (prime && bases && groove && True{})) == True{} : Bool}:
  match prime bases groove selected:
    case False{} _ _ _:
      {==}
    case True{} False{} _ _:
      {==}
    case True{} True{} False{} _:
      {==}
    case True{} True{} True{} False{}:
      {==}
    case True{} True{} True{} True{}:
      {==}

# Root membership reduces to True by definition (Prufer.root_accepts_all).
law Observe.acceptance_implies_root:
  for +m: C.DecodedMint
  for t: P.TimelineBall
  {Observe.implies(Observe.accepts(V.Verify.check_decoded(m, t)), Observe.accepts(V.Verify.check_decoded(m, P.Prufer.root_timeline()))) == True{} : Bool}

def Observe.acceptance_implies_root(m, t):
  match m:
    case C.DMint{+p, _, +bases, word}:
      +bits = Phi.Phi.default_cell_bits(p)
      Observe.weaken(Primes.Primes.is_prime(p), V.Verify.all_bases_valid(bases),
        V.Verify.model_word_in_groove(Phi.Phi.bitrev_cell_index(p, bits), bits, word, V.Verify.has_bases(bases)),
        P.Prufer.in_ball(p, t))

# Lift both facts through the actual decoder, including every malformed wire.
def Observe.same_result(+res: Result<&2, &2, U32, C.DecodedMint>, a: P.TimelineBall, b: P.TimelineBall) ->
  {Observe.intrinsic(V.Verify.verify_mint_wire.res(res, a)) == Observe.intrinsic(V.Verify.verify_mint_wire.res(res, b)) : Intrinsic}:
  match res:
    case Fail{_}:
      {==}
    case Done{m}:
      Observe.invariant(m, a, b)

law Observe.wire_invariant:
  for +wire: +List<U32>
  for a: P.TimelineBall
  for b: P.TimelineBall
  {Observe.intrinsic(V.Verify.verify_mint_wire(wire, a)) == Observe.intrinsic(V.Verify.verify_mint_wire(wire, b)) : Intrinsic}

def Observe.wire_invariant(wire, a, b):
  Observe.same_result(C.Codec.decode_mint(wire), a, b)

def Observe.root_result(+res: Result<&2, &2, U32, C.DecodedMint>, t: P.TimelineBall) ->
  {Observe.implies(Observe.accepts(V.Verify.verify_mint_wire.res(res, t)), Observe.accepts(V.Verify.verify_mint_wire.res(res, P.Prufer.root_timeline()))) == True{} : Bool}:
  match res:
    case Fail{_}:
      {==}
    case Done{m}:
      Observe.acceptance_implies_root(m, t)

law Observe.wire_acceptance_implies_root:
  for +wire: +List<U32>
  for t: P.TimelineBall
  {Observe.implies(Observe.accepts(V.Verify.verify_mint_wire(wire, t)), Observe.accepts(V.Verify.verify_mint_wire_root(wire))) == True{} : Bool}

def Observe.wire_acceptance_implies_root(wire, t):
  Observe.root_result(C.Codec.decode_mint(wire), t)

# A head survives both filters exactly when both keep it. Abstract the two
# membership decisions so no arithmetic or CRT assumptions enter the induction.
def Observe.pass_head(+a: P.TimelineBall, +h: +List<U32>, xs: +List<+List<U32>>, keep: Bool) ->
  {P.Prufer.polarize(a, P.Prufer.cons_if(h, xs, keep)) == P.Prufer.cons_if(h, P.Prufer.polarize(a, xs), (keep && P.Prufer.in_ball(h, a))) : +List<+List<U32>>}:
  match keep:
    case False{}:
      {==}
    case True{}:
      {==}

def Observe.swap_head(+h: +List<U32>, x: Bool, y: Bool, xs: +List<+List<U32>>, ys: +List<+List<U32>>,
  ih: {xs == ys : +List<+List<U32>>}) ->
  {P.Prufer.cons_if(h, xs, (x && y)) == P.Prufer.cons_if(h, ys, (y && x)) : +List<+List<U32>>}:
  match x y:
    case False{} False{}:
      ih
    case False{} True{}:
      ih
    case True{} False{}:
      ih
    case True{} True{}:
      Equal.cong(+List<+List<U32>>, +List<+List<U32>>, r => Con{h, r}, xs, ys, ih)

law Observe.polarize_commutes:
  for +a: P.TimelineBall
  for +b: P.TimelineBall
  for +xs: +List<+List<U32>>
  {P.Prufer.polarize(a, P.Prufer.polarize(b, xs)) == P.Prufer.polarize(b, P.Prufer.polarize(a, xs)) : +List<+List<U32>>}

def Observe.polarize_commutes(a, b, xs):
  match xs:
    case Nil{}:
      {==}
    case Con{+h, +t}:
      +x = P.Prufer.in_ball(h, b)
      +y = P.Prufer.in_ball(h, a)
      +bt = P.Prufer.polarize(b, t)
      +at = P.Prufer.polarize(a, t)
      +left = P.Prufer.polarize(a, P.Prufer.cons_if(h, bt, x))
      +right = P.Prufer.polarize(b, P.Prufer.cons_if(h, at, y))
      +l = P.Prufer.cons_if(h, P.Prufer.polarize(a, bt), (x && y))
      +r = P.Prufer.cons_if(h, P.Prufer.polarize(b, at), (y && x))
      mid = Observe.swap_head(h, x, y, P.Prufer.polarize(a, bt), P.Prufer.polarize(b, at), Observe.polarize_commutes(a, b, t))
      Equal.trans(+List<+List<U32>>, left, l, right, Observe.pass_head(a, h, bt, x),
        Equal.trans(+List<+List<U32>>, l, r, right, mid,
          Equal.sym(+List<+List<U32>>, right, r, Observe.pass_head(b, h, at, y))))

def Observe.append_head(+h: +List<U32>, keep: Bool, xs: +List<+List<U32>>, ys: +List<+List<U32>>, zs: +List<+List<U32>>,
  ih: {xs == List.append(&2, +List<U32>, ys, zs) : +List<+List<U32>>}) ->
  {P.Prufer.cons_if(h, xs, keep) == List.append(&2, +List<U32>, P.Prufer.cons_if(h, ys, keep), zs) : +List<+List<U32>>}:
  match keep:
    case False{}:
      ih
    case True{}:
      Equal.cong(+List<+List<U32>>, +List<+List<U32>>, r => Con{h, r}, xs, List.append(&2, +List<U32>, ys, zs), ih)

law Observe.polarize_append:
  for +a: P.TimelineBall
  for xs: +List<+List<U32>>
  for +ys: +List<+List<U32>>
  {P.Prufer.polarize(a, List.append(&2, +List<U32>, xs, ys)) == List.append(&2, +List<U32>, P.Prufer.polarize(a, xs), P.Prufer.polarize(a, ys)) : +List<+List<U32>>}

def Observe.polarize_append(a, xs, ys):
  match xs:
    case Nil{}:
      {==}
    case Con{+h, +t}:
      Observe.append_head(h, P.Prufer.in_ball(h, a), P.Prufer.polarize(a, List.append(&2, +List<U32>, t, ys)),
        P.Prufer.polarize(a, t), P.Prufer.polarize(a, ys), Observe.polarize_append(a, t, ys))
