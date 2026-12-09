import {
  BIRD_COATS,
  CAT_COATS,
  CAT_POSES,
  DOG_COATS,
  DOG_EARS,
  type Visitor,
  type VisitorKind,
} from '../windows/index.ts';

// Which animal visits the home this time (home-anniversary-countdown D9): drawn once per
// mount of the home, on this device alone. No sync with the partner, no memory of the last
// visit and no tie to anniversaries (依据 6). `random` returns [0, 1) like `Math.random`, so
// tests can script the draw.

/** How often an animal comes at all. */
const VISIT_CHANCE = 0.75;
/** How often a bird brings a second one, facing it. */
const PAIR_CHANCE = 0.4;
const KINDS = ['cat', 'dog', 'bird'] as const satisfies readonly VisitorKind[];

/** A visitor and the window it chose: the viewer's own or the partner's. */
export type Visit = { visitor: Visitor; window: 'mine' | 'theirs' };

const pick = <T>(all: readonly T[], random: () => number): T =>
  all[Math.floor(random() * all.length)]!;

function animal(kind: VisitorKind, random: () => number): Visitor {
  if (kind === 'cat') return { kind, coat: pick(CAT_COATS, random), pose: pick(CAT_POSES, random) };
  if (kind === 'dog') {
    const coat = pick(DOG_COATS, random);
    return { kind, coat, ears: coat === 'shiba' ? 'pricked' : pick(DOG_EARS, random) };
  }
  return { kind, coat: pick(BIRD_COATS, random), pair: random() < PAIR_CHANCE };
}

/** This mount's draw: nobody about a quarter of the time, else one animal at one window. */
export function drawVisit(random: () => number): Visit | null {
  if (random() >= VISIT_CHANCE) return null;
  const visitor = animal(pick(KINDS, random), random);
  return { visitor, window: random() < 0.5 ? 'mine' : 'theirs' };
}

/**
 * The visitor of each window: at most one of the two has one (invariant 9). Unbound there is
 * nobody at the partner's window, so the animal comes to the viewer's.
 */
export function placeVisit(
  visit: Visit | null,
  bound: boolean,
): { mine: Visitor | null; theirs: Visitor | null } {
  if (!visit) return { mine: null, theirs: null };
  return bound && visit.window === 'theirs'
    ? { mine: null, theirs: visit.visitor }
    : { mine: visit.visitor, theirs: null };
}

/**
 * Development only: `?visitor=<kind>[-<variant>…]` brings that animal to the viewer's window
 * for close-ups, e.g. `cat-grey-sitting`, `dog-white-floppy`, `bird-robin-pair`, `bird-single`;
 * what is not named is drawn as usual.
 */
export function previewVisit(search: string, random: () => number): Visit | null {
  const [kind, ...variant] = new URLSearchParams(search).get('visitor')?.split('-') ?? [];
  if (!KINDS.includes(kind as VisitorKind)) return null;
  const visitor = animal(kind as VisitorKind, random);
  const named = <T extends string>(all: readonly T[]) =>
    variant.find((v): v is T => all.includes(v as T));
  if (visitor.kind === 'cat') {
    visitor.coat = named(CAT_COATS) ?? visitor.coat;
    visitor.pose = named(CAT_POSES) ?? visitor.pose;
  } else if (visitor.kind === 'dog') {
    visitor.coat = named(DOG_COATS) ?? visitor.coat;
    visitor.ears = visitor.coat === 'shiba' ? 'pricked' : (named(DOG_EARS) ?? visitor.ears);
  } else {
    visitor.coat = named(BIRD_COATS) ?? visitor.coat;
    if (variant.includes('pair')) visitor.pair = true;
    if (variant.includes('single')) visitor.pair = false;
  }
  return { visitor, window: 'mine' };
}
