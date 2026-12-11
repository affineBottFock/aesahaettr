import Base

# Exact External Angle Words & Lavaurs Tuning Substitution in pure Bend 2.
# Matches core/tuning/index.ts (`0 ↦ B0`, `1 ↦ B1`, alphabet composition).

type Alphabet is Data:
  Alpha{b0: +List<Bool>, b1: +List<Bool>}

type ExtWord is Data:
  EWord{pre: +List<Bool>, per: +List<Bool>}

# Period-2 Basilica root alphabet: 0 ↦ 01, 1 ↦ 10
def Tune.period2_alphabet() -> Alphabet:
  Alpha{Con{False{}, Con{True{}, Nil{}}}, Con{True{}, Con{False{}, Nil{}}}}

def Tune.pick_block(bit: Bool, a: Alphabet) -> +List<Bool>:
  match bit a:
    case False{} Alpha{b0, _}:
      b0
    case True{} Alpha{_, b1}:
      b1

def Tune.expand_bits(bits: +List<Bool>, +a: Alphabet) -> +List<Bool>:
  match bits:
    case Nil{}:
      Nil{}
    case Con{b, rest}:
      List.append(&2, Bool, Tune.pick_block(b, a), Tune.expand_bits(rest, a))

def Tune.tune(w: ExtWord, +a: Alphabet) -> ExtWord:
  match w:
    case EWord{pre, per}:
      EWord{Tune.expand_bits(pre, a), Tune.expand_bits(per, a)}

def Tune.compose(+outer: Alphabet, inner: Alphabet) -> Alphabet:
  match inner:
    case Alpha{ib0, ib1}:
      Alpha{Tune.expand_bits(ib0, outer), Tune.expand_bits(ib1, outer)}

# ============================================================
# Formal Theorems (Kernel-Checked!)
# Theorem: Lavaurs tuning is a monoid homomorphism on bit strings
#   1. expand(xs ++ ys, A) == expand(xs, A) ++ expand(ys, A)
#   2. expand(expand(xs, inner), outer) == expand(xs, compose(outer, inner))
#   3. tune(tune(w, inner), outer) == tune(w, compose(outer, inner))
# ============================================================

law Tune.append_assoc:
  for xs: +List<Bool>
  for ys: +List<Bool>
  for zs: +List<Bool>
  {List.append(&2, Bool, List.append(&2, Bool, xs, ys), zs) == List.append(&2, Bool, xs, List.append(&2, Bool, ys, zs)) : +List<Bool>}

def Tune.append_assoc(xs, ys, zs):
  match xs:
    case Nil{}:
      {==}
    case Con{h, t}:
      ih = Tune.append_assoc(t, ys, zs)
      Equal.cong(+List<Bool>, +List<Bool>, r => Con{h, r},
        List.append(&2, Bool, List.append(&2, Bool, t, ys), zs),
        List.append(&2, Bool, t, List.append(&2, Bool, ys, zs)), ih)

law Tune.expand_append:
  for xs: +List<Bool>
  for +ys: +List<Bool>
  for +a: Alphabet
  {Tune.expand_bits(List.append(&2, Bool, xs, ys), a) == List.append(&2, Bool, Tune.expand_bits(xs, a), Tune.expand_bits(ys, a)) : +List<Bool>}

def Tune.expand_append(xs, ys, a):
  match xs:
    case Nil{}:
      {==}
    case Con{b, +rest}:
      +blk = Tune.pick_block(b, a)
      ih = Tune.expand_append(rest, ys, a)
      step1 = Equal.cong(+List<Bool>, +List<Bool>, r => List.append(&2, Bool, blk, r),
        Tune.expand_bits(List.append(&2, Bool, rest, ys), a),
        List.append(&2, Bool, Tune.expand_bits(rest, a), Tune.expand_bits(ys, a)), ih)
      step2 = Equal.sym(+List<Bool>,
        List.append(&2, Bool, List.append(&2, Bool, blk, Tune.expand_bits(rest, a)), Tune.expand_bits(ys, a)),
        List.append(&2, Bool, blk, List.append(&2, Bool, Tune.expand_bits(rest, a), Tune.expand_bits(ys, a))),
        Tune.append_assoc(blk, Tune.expand_bits(rest, a), Tune.expand_bits(ys, a)))
      Equal.trans(+List<Bool>,
        List.append(&2, Bool, blk, Tune.expand_bits(List.append(&2, Bool, rest, ys), a)),
        List.append(&2, Bool, blk, List.append(&2, Bool, Tune.expand_bits(rest, a), Tune.expand_bits(ys, a))),
        List.append(&2, Bool, List.append(&2, Bool, blk, Tune.expand_bits(rest, a)), Tune.expand_bits(ys, a)),
        step1, step2)

law Tune.pick_compose:
  for b: Bool
  for +outer: Alphabet
  for +inner: Alphabet
  {Tune.expand_bits(Tune.pick_block(b, inner), outer) == Tune.pick_block(b, Tune.compose(outer, inner)) : +List<Bool>}

def Tune.pick_compose(b, outer, inner):
  match b inner:
    case False{} Alpha{ib0, ib1}:
      {==}
    case True{} Alpha{ib0, ib1}:
      {==}

law Tune.expand_compose:
  for xs: +List<Bool>
  for +outer: Alphabet
  for +inner: Alphabet
  {Tune.expand_bits(Tune.expand_bits(xs, inner), outer) == Tune.expand_bits(xs, Tune.compose(outer, inner)) : +List<Bool>}

def Tune.expand_compose(xs, outer, inner):
  match xs:
    case Nil{}:
      {==}
    case Con{+b, +rest}:
      p_app = Tune.expand_append(Tune.pick_block(b, inner), Tune.expand_bits(rest, inner), outer)
      p_hd = Tune.pick_compose(b, outer, inner)
      p_tl = Tune.expand_compose(rest, outer, inner)
      step_hd = Equal.cong(+List<Bool>, +List<Bool>,
        r => List.append(&2, Bool, r, Tune.expand_bits(Tune.expand_bits(rest, inner), outer)),
        Tune.expand_bits(Tune.pick_block(b, inner), outer),
        Tune.pick_block(b, Tune.compose(outer, inner)), p_hd)
      step_tl = Equal.cong(+List<Bool>, +List<Bool>,
        r => List.append(&2, Bool, Tune.pick_block(b, Tune.compose(outer, inner)), r),
        Tune.expand_bits(Tune.expand_bits(rest, inner), outer),
        Tune.expand_bits(rest, Tune.compose(outer, inner)), p_tl)
      Equal.trans(+List<Bool>,
        Tune.expand_bits(List.append(&2, Bool, Tune.pick_block(b, inner), Tune.expand_bits(rest, inner)), outer),
        List.append(&2, Bool, Tune.expand_bits(Tune.pick_block(b, inner), outer), Tune.expand_bits(Tune.expand_bits(rest, inner), outer)),
        List.append(&2, Bool, Tune.pick_block(b, Tune.compose(outer, inner)), Tune.expand_bits(rest, Tune.compose(outer, inner))),
        p_app,
        Equal.trans(+List<Bool>,
          List.append(&2, Bool, Tune.expand_bits(Tune.pick_block(b, inner), outer), Tune.expand_bits(Tune.expand_bits(rest, inner), outer)),
          List.append(&2, Bool, Tune.pick_block(b, Tune.compose(outer, inner)), Tune.expand_bits(Tune.expand_bits(rest, inner), outer)),
          List.append(&2, Bool, Tune.pick_block(b, Tune.compose(outer, inner)), Tune.expand_bits(rest, Tune.compose(outer, inner))),
          step_hd, step_tl))

# Crown Jewel Theorem: Lavaurs Tuning Associativity!
#   tune(tune(w, inner), outer) == tune(w, compose(outer, inner))
law Tune.associative:
  for w: ExtWord
  for +outer: Alphabet
  for +inner: Alphabet
  {Tune.tune(Tune.tune(w, inner), outer) == Tune.tune(w, Tune.compose(outer, inner)) : ExtWord}

def Tune.associative(w, outer, inner):
  match w:
    case EWord{+pre, +per}:
      p_pre = Tune.expand_compose(pre, outer, inner)
      p_per = Tune.expand_compose(per, outer, inner)
      step1 = Equal.cong(+List<Bool>, ExtWord,
        r => EWord{r, Tune.expand_bits(Tune.expand_bits(per, inner), outer)},
        Tune.expand_bits(Tune.expand_bits(pre, inner), outer),
        Tune.expand_bits(pre, Tune.compose(outer, inner)), p_pre)
      step2 = Equal.cong(+List<Bool>, ExtWord,
        r => EWord{Tune.expand_bits(pre, Tune.compose(outer, inner)), r},
        Tune.expand_bits(Tune.expand_bits(per, inner), outer),
        Tune.expand_bits(per, Tune.compose(outer, inner)), p_per)
      Equal.trans(ExtWord,
        EWord{Tune.expand_bits(Tune.expand_bits(pre, inner), outer), Tune.expand_bits(Tune.expand_bits(per, inner), outer)},
        EWord{Tune.expand_bits(pre, Tune.compose(outer, inner)), Tune.expand_bits(Tune.expand_bits(per, inner), outer)},
        EWord{Tune.expand_bits(pre, Tune.compose(outer, inner)), Tune.expand_bits(per, Tune.compose(outer, inner))},
        step1, step2)
