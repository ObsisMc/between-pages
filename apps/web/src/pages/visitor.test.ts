import { describe, expect, it } from 'vitest';
import { drawVisit, placeVisit, previewVisit, type Visit } from './visitor.ts';

// The home's draw of a visiting animal (home-anniversary-countdown D9): how often each comes,
// and that the two windows never hold more than one.

/** Deterministic PRNG (mulberry32), so a failing seed replays the same draws. */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const draws = (n: number, seed = 7) => {
  const random = seeded(seed);
  return Array.from({ length: n }, () => drawVisit(random));
};
const share = <T>(all: T[], test: (x: T) => boolean) => all.filter(test).length / all.length;

describe('drawVisit', () => {
  const all = draws(30_000);
  const visits = all.filter((v): v is Visit => v !== null);

  it('brings an animal about three times in four, cat, dog and bird a third each', () => {
    expect(visits.length / all.length).toBeCloseTo(0.75, 1);
    for (const kind of ['cat', 'dog', 'bird'])
      expect(share(visits, (v) => v.visitor.kind === kind)).toBeCloseTo(1 / 3, 1);
    expect(share(visits, (v) => v.window === 'mine')).toBeCloseTo(0.5, 1);
  });

  it('draws every variant, a facing pair of birds about two times in five, a shiba only with pricked ears', () => {
    const seen = new Set(
      visits.map(({ visitor: v }) =>
        v.kind === 'cat'
          ? `cat-${v.coat}-${v.pose}`
          : v.kind === 'dog'
            ? `dog-${v.coat}-${v.ears}`
            : `bird-${v.coat}`,
      ),
    );
    expect([...seen].sort()).toEqual(
      [
        ...['orange', 'grey', 'cream', 'black'].flatMap((c) => [
          `cat-${c}-lying`,
          `cat-${c}-sitting`,
        ]),
        'dog-shiba-pricked',
        ...['white', 'brown', 'black'].flatMap((c) => [`dog-${c}-pricked`, `dog-${c}-floppy`]),
        ...['blue', 'yellow', 'pink', 'robin'].map((c) => `bird-${c}`),
      ].sort(),
    );
    const birds = visits.flatMap((v) => (v.visitor.kind === 'bird' ? [v.visitor] : []));
    expect(share(birds, (b) => b.pair)).toBeCloseTo(0.4, 1);
  });
});

describe('placeVisit', () => {
  it('[adr:home-anniversary-countdown#9] puts at most one animal on the two windows, and only on the viewer’s own while unbound', () => {
    for (const seed of [1, 2, 3])
      for (const visit of draws(2_000, seed)) {
        const bound = placeVisit(visit, true);
        expect([bound.mine, bound.theirs].filter(Boolean).length).toBe(visit ? 1 : 0);
        const unbound = placeVisit(visit, false);
        expect(unbound.theirs).toBeNull();
        expect(unbound.mine).toBe(visit?.visitor ?? null);
      }
    const cat = { kind: 'cat', coat: 'orange', pose: 'lying' } as const;
    expect(placeVisit({ visitor: cat, window: 'theirs' }, true)).toEqual({
      mine: null,
      theirs: cat,
    });
  });
});

describe('previewVisit', () => {
  const random = seeded(11);

  it('brings the named animal and variant to the viewer’s window', () => {
    expect(previewVisit('?visitor=cat-grey-sitting', random)).toEqual({
      visitor: { kind: 'cat', coat: 'grey', pose: 'sitting' },
      window: 'mine',
    });
    expect(previewVisit('?visitor=dog-white-floppy', random)?.visitor).toEqual({
      kind: 'dog',
      coat: 'white',
      ears: 'floppy',
    });
    expect(previewVisit('?visitor=dog-shiba-floppy', random)?.visitor).toMatchObject({
      ears: 'pricked',
    });
    expect(previewVisit('?visitor=bird-robin-pair', random)?.visitor).toEqual({
      kind: 'bird',
      coat: 'robin',
      pair: true,
    });
    expect(previewVisit('?visitor=bird-single', random)?.visitor).toMatchObject({ pair: false });
    expect(previewVisit('?visitor=dog', random)?.visitor.kind).toBe('dog');
  });

  it('leaves the draw alone without a known animal', () => {
    expect(previewVisit('', random)).toBeNull();
    expect(previewVisit('?visitor=fox', random)).toBeNull();
  });
});
