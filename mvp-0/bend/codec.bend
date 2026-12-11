import Base
import ./bignat.bend as BN
import ./word.bend as W
import ./prufer.bend as Prufer

# Lossless binary wire parser for Æsahættr v0.4 (`RECORD_VERSION = 4`):
#   - `serializeMint(mint)`: `[ver=4][varUint(p)][kind][bases][word]`
#   - `serializeInvite(invite)`: `[ver=4][TimelineBall(Q, r?)][varUint(p)][kind][bases][word]`
#   - `serializeRelativeMint(mint, anchor)`: `[tag=0x84][varUint(p)][kind][varUint(pop)][varUint(push)][pushBases][word]`
#
# Every error returns `Fail{code}` cleanly (total, no exceptions, zero `@unsafe`).

type DecodedMint is Data:
  DMint{
    p: +List<U32>,
    kind: U32,
    bases: +List<W.Alphabet>,
    model_word: W.ExtWord,
  }

type DecodedInvite is Data:
  DInvite{
    timeline: Prufer.TimelineBall,
    mint: DecodedMint,
  }

type DecodedRelativeMint is Data:
  DRelMint{
    p: +List<U32>,
    kind: U32,
    pop_count: Nat,
    push_bases: +List<W.Alphabet>,
    model_word: W.ExtWord,
  }

type ParseState<a, -A: Kind(a)> is Kind(a):
  PErr{code: U32}
  POk{val: A, rest: +List<U32>}

# ============================================================
# Low-level Byte Readers on `+List<U32>` (each element is 0..255)
# ============================================================

def Codec.read_u8(bs: +List<U32>) -> ParseState<&2, U32>:
  match bs:
    case Nil{}:
      PErr{1}
    case Con{b, rest}:
      POk{(b .&. 255 : U32), rest}

def Codec.read_u32(bs: +List<U32>) -> ParseState<&2, U32>:
  match bs:
    case Con{b0, Con{b1, Con{b2, Con{b3, rest}}}}:
      v = ((((b0 .&. 255 : U32) << 24n : U32)
        .|. ((b1 .&. 255 : U32) << 16n : U32) : U32)
        .|. (((b2 .&. 255 : U32) << 8n : U32)
        .|. (b3 .&. 255 : U32) : U32) : U32)
      POk{v, rest}
    case _:
      PErr{2}

# Canonical unsigned LEB128 varUint -> BigNat
# Rejects > 64 bytes and redundant trailing 0x00 bytes on multi-byte varints.
def Codec.read_varuint.run(
  fuel: Nat,
  active: Bool,
  failed: Bool,
  bs: +List<U32>,
  +shift: Nat,
  is_first: Bool,
  acc: +List<U32>,
) -> ParseState<&2, +List<U32>>:
  match fuel:
    case 0n:
      match active:
        case False{}:
          match failed:
            case True{}:
              PErr{4}
            case False{}:
              POk{acc, bs}
        case True{}:
          PErr{3}
    case 1n+p:
      match active:
        case False{}:
          match failed:
            case True{}:
              PErr{4}
            case False{}:
              POk{acc, bs}
        case True{}:
          match bs:
            case Nil{}:
              PErr{1}
            case Con{+b, rest}:
              +low7 = (b .&. 127 : U32)
              term = BN.BN.shln(shift, BN.BN.from_u32(low7))
              next_acc = BN.BN.add(acc, term)
              +bad_zero = (Bool.not(is_first) && U32.is_zero(b))
              cont = U32.is_ne((b .&. 128 : U32), 0)
              Codec.read_varuint.run(
                p,
                (cont && Bool.not(bad_zero)),
                bad_zero,
                rest,
                Nat.add(shift, 7n),
                False{},
                next_acc,
              )

def Codec.read_varuint(bs: +List<U32>) -> ParseState<&2, +List<U32>>:
  Codec.read_varuint.run(64n, True{}, False{}, bs, 0n, True{}, BN.BN.zero())

# ============================================================
# Bitstring Reader (MSB-first, strict zero-padding check)
# ============================================================

# Extract `k` MSB-first bits from byte `b` (starting at bit 7 down to 8-k)
def Codec.byte_bits_msb(k: Nat, +b: U32, +bit_pos: Nat) -> +List<Bool>:
  match k:
    case 0n:
      Nil{}
    case 1n+p:
      bit = U32.is_ne(((b >> bit_pos : U32) .&. 1 : U32), 0)
      Con{bit, Codec.byte_bits_msb(p, b, Nat.sub(bit_pos, 1n))}

# Check that the lowest `unused` bits of `b` are 0
def Codec.pad_ok(unused: Nat, +b: U32) -> Bool:
  match unused:
    case 0n:
      True{}
    case 1n+p:
      mask = ((1 << (1n+p) : U32) - 1 : U32)
      U32.is_zero((b .&. mask : U32))

def Codec.read_bits.last(bits: +List<Bool>, rest: +List<U32>, ok: Bool) -> ParseState<&2, +List<Bool>>:
  match ok:
    case True{}:
      POk{bits, rest}
    case False{}:
      PErr{6}

# Read `bit_len` MSB-first bits from `bs`, verifying zero padding in final byte.
def Codec.read_bits.go(
  bytes_left: Nat,
  +rem_bits: Nat,
  bs: +List<U32>,
  acc: +List<Bool>,
) -> ParseState<&2, +List<Bool>>:
  match bytes_left bs:
    case 0n _:
      POk{acc, bs}
    case 1n+0n Nil{}:
      PErr{5}
    case 1n+0n Con{+b, rest}:
      unused = Nat.sub(8n, rem_bits)
      chunk = Codec.byte_bits_msb(rem_bits, b, 7n)
      Codec.read_bits.last(List.append(&2, Bool, acc, chunk), rest, Codec.pad_ok(unused, b))
    case 1n+(1n+p2) Nil{}:
      PErr{5}
    case 1n+(1n+p2) Con{+b, rest}:
      chunk = Codec.byte_bits_msb(8n, b, 7n)
      Codec.read_bits.go(1n+p2, Nat.sub(rem_bits, 8n), rest, List.append(&2, Bool, acc, chunk))

def Codec.read_bits(+bit_len: Nat, bs: +List<U32>) -> ParseState<&2, +List<Bool>>:
  bytes_needed = Nat.div(Nat.add(bit_len, 7n), 8n)
  Codec.read_bits.go(bytes_needed, bit_len, bs, Nil{})

# Split a bit list into (first n bits, remaining bits)
def Codec.split_bits.cons(h: Bool, pair: +List<Bool> & +List<Bool>) -> +List<Bool> & +List<Bool>:
  match pair:
    case (a, b):
      (Con{h, a}, b)

def Codec.split_bits(n: Nat, xs: +List<Bool>) -> +List<Bool> & +List<Bool>:
  match n:
    case 0n:
      (Nil{}, xs)
    case 1n+p:
      match xs:
        case Nil{}:
          (Nil{}, Nil{})
        case Con{h, t}:
          Codec.split_bits.cons(h, Codec.split_bits(p, t))

# ============================================================
# Factorized Base Path & Raw Word Parsers
# ============================================================

def Codec.read_one_alpha.b1(b0: +List<Bool>, st: ParseState<&2, +List<Bool>>) -> ParseState<&2, W.Alphabet>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{b1, rest}:
      POk{W.Alpha{b0, b1}, rest}

def Codec.read_one_alpha.b0(pn: Nat, st: ParseState<&2, +List<Bool>>) -> ParseState<&2, W.Alphabet>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{b0, rest}:
      Codec.read_one_alpha.b1(b0, Codec.read_bits(pn, rest))

def Codec.read_one_alpha.check(per: U32, rest: +List<U32>, ok: Bool) -> ParseState<&2, W.Alphabet>:
  match ok:
    case False{}:
      PErr{7}
    case True{}:
      +pn = U32.to_nat(per)
      Codec.read_one_alpha.b0(pn, Codec.read_bits(pn, rest))

def Codec.read_one_alpha.p(st: ParseState<&2, U32>) -> ParseState<&2, W.Alphabet>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{+per, rest}:
      Codec.read_one_alpha.check(per, rest, (U32.is_ge(per, 2) && U32.is_le(per, 512)))

def Codec.read_one_alpha(bs: +List<U32>) -> ParseState<&2, W.Alphabet>:
  Codec.read_one_alpha.p(Codec.read_u32(bs))

def Codec.read_bases.push(
  acc: +List<W.Alphabet>,
  st: ParseState<&2, W.Alphabet>,
) -> ParseState<&2, +List<W.Alphabet>>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{alpha, rest}:
      POk{Con{alpha, acc}, rest}

def Codec.read_bases.loop(
  count: Nat,
  st: ParseState<&2, +List<W.Alphabet>>,
) -> ParseState<&2, +List<W.Alphabet>>:
  match count:
    case 0n:
      match st:
        case PErr{c}:
          PErr{c}
        case POk{acc, rest}:
          POk{List.reverse(&2, W.Alphabet, acc), rest}
    case 1n+p:
      match st:
        case PErr{c}:
          PErr{c}
        case POk{acc, rest}:
          next_st = Codec.read_bases.push(acc, Codec.read_one_alpha(rest))
          Codec.read_bases.loop(p, next_st)

def Codec.read_bases.check(cnt: U32, rest: +List<U32>, ok: Bool) -> ParseState<&2, +List<W.Alphabet>>:
  match ok:
    case False{}:
      PErr{8}
    case True{}:
      Codec.read_bases.loop(U32.to_nat(cnt), POk{Nil{}, rest})

def Codec.read_bases.cnt(st: ParseState<&2, U32>) -> ParseState<&2, +List<W.Alphabet>>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{+cnt, rest}:
      Codec.read_bases.check(cnt, rest, U32.is_le(cnt, 64))

def Codec.read_bases(bs: +List<U32>) -> ParseState<&2, +List<W.Alphabet>>:
  Codec.read_bases.cnt(Codec.read_u32(bs))

# Read Raw Word: [preperiod: u32][period: u32][bits]
def Codec.read_word.mk(pair: +List<Bool> & +List<Bool>) -> W.ExtWord:
  match pair:
    case (pre, per):
      W.EWord{pre, per}

def Codec.read_word.bits(pre_n: Nat, st: ParseState<&2, +List<Bool>>) -> ParseState<&2, W.ExtWord>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{all_bits, rest}:
      POk{Codec.read_word.mk(Codec.split_bits(pre_n, all_bits)), rest}

def Codec.read_word.check(
  pre: U32,
  per: U32,
  rest: +List<U32>,
  ok: Bool,
) -> ParseState<&2, W.ExtWord>:
  match ok:
    case False{}:
      PErr{9}
    case True{}:
      +pre_n = U32.to_nat(pre)
      per_n = U32.to_nat(per)
      Codec.read_word.bits(pre_n, Codec.read_bits(Nat.add(pre_n, per_n), rest))

def Codec.read_word.per(+pre: U32, st: ParseState<&2, U32>) -> ParseState<&2, W.ExtWord>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{+per, rest}:
      ok = (U32.is_ge(per, 1) && U32.is_le(per, 512) && U32.is_le(pre, 65536))
      Codec.read_word.check(pre, per, rest, ok)

def Codec.read_word.pre(st: ParseState<&2, U32>) -> ParseState<&2, W.ExtWord>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{pre, rest}:
      Codec.read_word.per(pre, Codec.read_u32(rest))

def Codec.read_word(bs: +List<U32>) -> ParseState<&2, W.ExtWord>:
  Codec.read_word.pre(Codec.read_u32(bs))

# ============================================================
# Full v4 Mint Decoder (`deserializeMint`)
# ============================================================

def Codec.decode_mint.eof(
  p: +List<U32>,
  kind: U32,
  bases: +List<W.Alphabet>,
  st: ParseState<&2, W.ExtWord>,
) -> Result<&2, &2, U32, DecodedMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{mw, rest}:
      match rest:
        case Nil{}:
          Done{DMint{p, kind, bases, mw}}
        case Con{_, _}:
          Fail{12}

def Codec.decode_mint.bases(
  p: +List<U32>,
  kind: U32,
  st: ParseState<&2, +List<W.Alphabet>>,
) -> Result<&2, &2, U32, DecodedMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{bases, rest}:
      Codec.decode_mint.eof(p, kind, bases, Codec.read_word(rest))

def Codec.decode_mint.kind_ok(
  p: +List<U32>,
  kind: U32,
  rest: +List<U32>,
  ok: Bool,
) -> Result<&2, &2, U32, DecodedMint>:
  match ok:
    case False{}:
      Fail{11}
    case True{}:
      Codec.decode_mint.bases(p, kind, Codec.read_bases(rest))

def Codec.decode_mint.kind(
  p: +List<U32>,
  st: ParseState<&2, U32>,
) -> Result<&2, &2, U32, DecodedMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{+kind, rest}:
      Codec.decode_mint.kind_ok(p, kind, rest, U32.is_le(kind, 2))

def Codec.decode_mint.p(st: ParseState<&2, +List<U32>>) -> Result<&2, &2, U32, DecodedMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{p, rest}:
      Codec.decode_mint.kind(p, Codec.read_u8(rest))

def Codec.decode_mint.ver_ok(rest: +List<U32>, ok: Bool) -> Result<&2, &2, U32, DecodedMint>:
  match ok:
    case False{}:
      Fail{10}
    case True{}:
      Codec.decode_mint.p(Codec.read_varuint(rest))

def Codec.decode_mint.ver(st: ParseState<&2, U32>) -> Result<&2, &2, U32, DecodedMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{ver, rest}:
      Codec.decode_mint.ver_ok(rest, U32.is_eq(ver, 4))

def Codec.decode_mint(bs: +List<U32>) -> Result<&2, &2, U32, DecodedMint>:
  Codec.decode_mint.ver(Codec.read_u8(bs))

# ============================================================
# Full v4 Invite Decoder (`deserializeInvite`):
#   [version: u8 (= 4)][TimelineBall(varUint(Q), optional varUint(r))][varUint(p)][kind][bases][word]
# ============================================================

def Codec.read_timeline_ball.res_ok(
  q: +List<U32>,
  r: +List<U32>,
  rest: +List<U32>,
  ok: Bool,
) -> ParseState<&2, Prufer.TimelineBall>:
  match ok:
    case False{}:
      PErr{13}
    case True{}:
      POk{Prufer.Ball{q, r}, rest}

def Codec.read_timeline_ball.res(
  +q: +List<U32>,
  st: ParseState<&2, +List<U32>>,
) -> ParseState<&2, Prufer.TimelineBall>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{+r, rest}:
      # Valid Prüfer TimelineBall: odd Q >= 1, 0 <= r < Q, gcd(r, Q) == 1
      valid = (BN.BN.is_odd(q) && BN.BN.is_lt(r, q) && BN.BN.is_one(BN.BN.gcd(r, q)))
      Codec.read_timeline_ball.res_ok(q, r, rest, valid)

def Codec.read_timeline_ball.q_check(
  +q: +List<U32>,
  rest: +List<U32>,
  is_one: Bool,
) -> ParseState<&2, Prufer.TimelineBall>:
  match is_one:
    case True{}:
      POk{Prufer.Ball{BN.BN.one(), BN.BN.zero()}, rest}
    case False{}:
      Codec.read_timeline_ball.res(q, Codec.read_varuint(rest))

def Codec.read_timeline_ball.q(st: ParseState<&2, +List<U32>>) -> ParseState<&2, Prufer.TimelineBall>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{+q, rest}:
      Codec.read_timeline_ball.q_check(q, rest, BN.BN.is_one(q))

def Codec.read_timeline_ball(bs: +List<U32>) -> ParseState<&2, Prufer.TimelineBall>:
  Codec.read_timeline_ball.q(Codec.read_varuint(bs))

def Codec.decode_invite.body(
  ball: Prufer.TimelineBall,
  res: Result<&2, &2, U32, DecodedMint>,
) -> Result<&2, &2, U32, DecodedInvite>:
  match res:
    case Fail{c}:
      Fail{c}
    case Done{dm}:
      Done{DInvite{ball, dm}}

def Codec.decode_invite.ball(
  st: ParseState<&2, Prufer.TimelineBall>,
) -> Result<&2, &2, U32, DecodedInvite>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{ball, rest}:
      Codec.decode_invite.body(ball, Codec.decode_mint.p(Codec.read_varuint(rest)))

def Codec.decode_invite.ver_ok(rest: +List<U32>, ok: Bool) -> Result<&2, &2, U32, DecodedInvite>:
  match ok:
    case False{}:
      Fail{10}
    case True{}:
      Codec.decode_invite.ball(Codec.read_timeline_ball(rest))

def Codec.decode_invite.ver(st: ParseState<&2, U32>) -> Result<&2, &2, U32, DecodedInvite>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{ver, rest}:
      Codec.decode_invite.ver_ok(rest, U32.is_eq(ver, 4))

def Codec.decode_invite(bs: +List<U32>) -> Result<&2, &2, U32, DecodedInvite>:
  Codec.decode_invite.ver(Codec.read_u8(bs))

# ============================================================
# Anchor-Relative v4 Mint Decoder (`deserializeRelativeMint`):
#   [tag=0x84][varUint(p)][kind:u8][varUint(pop)][varUint(push)][pushBases(varUint period)][word]
# ============================================================

# Small BigNat -> U32 helper (exact when value fits in 16 bits, i.e., <= 65535)
def Codec.bn_to_u32(n: +List<U32>) -> U32:
  match n:
    case Nil{}:
      0
    case Con{lo, Nil{}}:
      lo
    case Con{_, Con{_, _}}:
      65535

def Codec.bn_fits_u16(n: +List<U32>) -> Bool:
  match n:
    case Nil{}:
      True{}
    case Con{_, Nil{}}:
      True{}
    case Con{_, Con{_, _}}:
      False{}

def Codec.read_rel_alpha.p(st: ParseState<&2, +List<U32>>) -> ParseState<&2, W.Alphabet>:
  match st:
    case PErr{c}:
      PErr{c}
    case POk{+per_bn, rest}:
      +per = Codec.bn_to_u32(per_bn)
      ok = (Codec.bn_fits_u16(per_bn) && U32.is_ge(per, 2) && U32.is_le(per, 512))
      Codec.read_one_alpha.check(per, rest, ok)

def Codec.read_rel_alpha(bs: +List<U32>) -> ParseState<&2, W.Alphabet>:
  Codec.read_rel_alpha.p(Codec.read_varuint(bs))

def Codec.read_rel_bases.loop(
  count: Nat,
  st: ParseState<&2, +List<W.Alphabet>>,
) -> ParseState<&2, +List<W.Alphabet>>:
  match count:
    case 0n:
      match st:
        case PErr{c}:
          PErr{c}
        case POk{acc, rest}:
          POk{List.reverse(&2, W.Alphabet, acc), rest}
    case 1n+p:
      match st:
        case PErr{c}:
          PErr{c}
        case POk{acc, rest}:
          next_st = Codec.read_bases.push(acc, Codec.read_rel_alpha(rest))
          Codec.read_rel_bases.loop(p, next_st)

def Codec.decode_rel.eof(
  p: +List<U32>,
  kind: U32,
  pop_n: Nat,
  push_bases: +List<W.Alphabet>,
  st: ParseState<&2, W.ExtWord>,
) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{mw, rest}:
      match rest:
        case Nil{}:
          Done{DRelMint{p, kind, pop_n, push_bases, mw}}
        case Con{_, _}:
          Fail{12}

def Codec.decode_rel.push_bases(
  p: +List<U32>,
  kind: U32,
  pop_n: Nat,
  st: ParseState<&2, +List<W.Alphabet>>,
) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{push_bases, rest}:
      Codec.decode_rel.eof(p, kind, pop_n, push_bases, Codec.read_word(rest))

def Codec.decode_rel.push_ok(
  p: +List<U32>,
  kind: U32,
  pop_n: Nat,
  push_u: U32,
  rest: +List<U32>,
  ok: Bool,
) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match ok:
    case False{}:
      Fail{8}
    case True{}:
      Codec.decode_rel.push_bases(p, kind, pop_n, Codec.read_rel_bases.loop(U32.to_nat(push_u), POk{Nil{}, rest}))

def Codec.decode_rel.push(
  p: +List<U32>,
  kind: U32,
  pop_n: Nat,
  st: ParseState<&2, +List<U32>>,
) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{+push_bn, rest}:
      +push_u = Codec.bn_to_u32(push_bn)
      ok = (Codec.bn_fits_u16(push_bn) && U32.is_le(push_u, 64))
      Codec.decode_rel.push_ok(p, kind, pop_n, push_u, rest, ok)

def Codec.decode_rel.pop_ok(
  p: +List<U32>,
  kind: U32,
  pop_u: U32,
  rest: +List<U32>,
  ok: Bool,
) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match ok:
    case False{}:
      Fail{14}
    case True{}:
      Codec.decode_rel.push(p, kind, U32.to_nat(pop_u), Codec.read_varuint(rest))

def Codec.decode_rel.pop(
  p: +List<U32>,
  kind: U32,
  st: ParseState<&2, +List<U32>>,
) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{+pop_bn, rest}:
      +pop_u = Codec.bn_to_u32(pop_bn)
      ok = (Codec.bn_fits_u16(pop_bn) && U32.is_le(pop_u, 65535))
      Codec.decode_rel.pop_ok(p, kind, pop_u, rest, ok)

def Codec.decode_rel.kind_ok(
  p: +List<U32>,
  kind: U32,
  rest: +List<U32>,
  ok: Bool,
) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match ok:
    case False{}:
      Fail{11}
    case True{}:
      Codec.decode_rel.pop(p, kind, Codec.read_varuint(rest))

def Codec.decode_rel.kind(
  p: +List<U32>,
  st: ParseState<&2, U32>,
) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{+kind, rest}:
      Codec.decode_rel.kind_ok(p, kind, rest, U32.is_le(kind, 2))

def Codec.decode_rel.p(st: ParseState<&2, +List<U32>>) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{p, rest}:
      Codec.decode_rel.kind(p, Codec.read_u8(rest))

def Codec.decode_rel.tag_ok(rest: +List<U32>, ok: Bool) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match ok:
    case False{}:
      Fail{10}
    case True{}:
      Codec.decode_rel.p(Codec.read_varuint(rest))

def Codec.decode_rel.tag(st: ParseState<&2, U32>) -> Result<&2, &2, U32, DecodedRelativeMint>:
  match st:
    case PErr{c}:
      Fail{c}
    case POk{tag, rest}:
      Codec.decode_rel.tag_ok(rest, U32.is_eq(tag, 132))

def Codec.decode_relative_mint(bs: +List<U32>) -> Result<&2, &2, U32, DecodedRelativeMint>:
  Codec.decode_rel.tag(Codec.read_u8(bs))

# Reconstruct full base chain from anchorBases + (pop_count, push_bases):
#   take(len(anchor) - pop_count, anchor) ++ push_bases
def Codec.take_alphas(n: Nat, xs: +List<W.Alphabet>) -> +List<W.Alphabet>:
  match n xs:
    case 0n _:
      Nil{}
    case 1n+p Con{h, t}:
      Con{h, Codec.take_alphas(p, t)}
    case _ Nil{}:
      Nil{}

def Codec.apply_base_delta.if(
  anchor: +List<W.Alphabet>,
  keep: Nat,
  push: +List<W.Alphabet>,
  ok: Bool,
) -> Result<&2, &2, U32, +List<W.Alphabet>>:
  match ok:
    case False{}:
      Fail{14}
    case True{}:
      Done{List.append(&2, W.Alphabet, Codec.take_alphas(keep, anchor), push)}

def Codec.apply_base_delta(
  +anchor: +List<W.Alphabet>,
  +pop_count: Nat,
  push: +List<W.Alphabet>,
) -> Result<&2, &2, U32, +List<W.Alphabet>>:
  +alen = List.length(&2, W.Alphabet, anchor)
  Codec.apply_base_delta.if(anchor, Nat.sub(alen, pop_count), push, Nat.is_le(pop_count, alen))
