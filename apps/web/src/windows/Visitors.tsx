// A small animal visiting the top of a window's arch (home-anniversary-countdown D9), drawn on
// the window's own 200 × 272 grid over the frame. The windows know no reason for a visit: the
// home says which animal and which variant. Asleep until tapped; a tap wakes it for a moment
// (ears, tail, wings, a hop) and the window says its sound. Played on this device only,
// sending nothing (D10). Under reduced motion it never carries an animation class; it still
// opens its eyes and the bubble still shows (invariant 10).

export const CAT_COATS = ['orange', 'grey', 'cream', 'black'] as const;
export const CAT_POSES = ['lying', 'sitting'] as const;
/** A shiba always pricks its ears; the others come either way. */
export const DOG_COATS = ['shiba', 'white', 'brown', 'black'] as const;
export const DOG_EARS = ['pricked', 'floppy'] as const;
export const BIRD_COATS = ['blue', 'yellow', 'pink', 'robin'] as const;

export type Visitor =
  | { kind: 'cat'; coat: (typeof CAT_COATS)[number]; pose: (typeof CAT_POSES)[number] }
  | { kind: 'dog'; coat: (typeof DOG_COATS)[number]; ears: (typeof DOG_EARS)[number] }
  /** `pair`: two birds facing each other. */
  | { kind: 'bird'; coat: (typeof BIRD_COATS)[number]; pair: boolean };
export type VisitorKind = Visitor['kind'];

type CatPaint = { fur: string; stripe: string; line: string };
type DogPaint = { fur: string; muzzle: string; ear: string; line: string };
type BirdPaint = { body: string; belly: string; wing: string };

const CAT: Record<(typeof CAT_COATS)[number], CatPaint> = {
  orange: { fur: '#f4c48f', stripe: '#d9914f', line: '#6b5a4c' },
  grey: { fur: '#cdc8c3', stripe: '#948d86', line: '#4f4741' },
  cream: { fur: '#f6ecdf', stripe: '#e3d0b6', line: '#6b5a4c' },
  black: { fur: '#4a4340', stripe: '#4a4340', line: '#f7e6b4' },
};
const DOG: Record<(typeof DOG_COATS)[number], DogPaint> = {
  shiba: { fur: '#e9b07a', muzzle: '#fff4e6', ear: '#e9b07a', line: '#3b322b' },
  white: { fur: '#f5efe6', muzzle: '#ffffff', ear: '#e2d3c1', line: '#3b322b' },
  brown: { fur: '#b07d55', muzzle: '#ead2b6', ear: '#7f5436', line: '#3b322b' },
  black: { fur: '#4a4340', muzzle: '#efe4d6', ear: '#3a3431', line: '#f7e6b4' },
};
const BIRD: Record<(typeof BIRD_COATS)[number], BirdPaint> = {
  blue: { body: '#8fb7e0', belly: '#f6efe0', wing: '#6f97c4' },
  yellow: { body: '#f6d36b', belly: '#fff4d6', wing: '#e3b544' },
  pink: { body: '#f3b5c0', belly: '#fff0f2', wing: '#e48b9b' },
  robin: { body: '#9c8b7c', belly: '#f39a6b', wing: '#7b6a5c' },
};

/** Where the animal's tap target sits on the window, in percent of its box: the arch's top. */
export const VISITOR_HIT = '-top-[9%] left-[30%] h-[18%] w-[42%]';
/** Its button name, for screen readers. */
export const visitorLabel: Record<VisitorKind, string> = {
  cat: '摸摸猫咪',
  dog: '摸摸小狗',
  bird: '逗逗小鸟',
};
/** What it says when woken (D9). */
export const visitorSound: Record<VisitorKind, string> = { cat: '喵～', dog: '汪！', bird: '啾啾' };

/** A class that moves a part, given only while awake and moving is allowed. */
type Motion = (className: string) => string | undefined;

const around = (scale: number) => `translate(100 22) scale(${scale}) translate(-100 -22)`;

function Eyes({ awake, at, y, color }: { awake: boolean; at: number[]; y: number; color: string }) {
  if (awake)
    return (
      <g fill={color}>
        {at.map((x) => (
          <ellipse key={x} cx={x} cy={y} rx="1.1" ry="1.5" />
        ))}
      </g>
    );
  return (
    <path
      d={at.map((x) => `M${x - 1.4} ${y}q1.4 1.2 2.8 0`).join('')}
      stroke={color}
      strokeWidth="0.9"
      fill="none"
      strokeLinecap="round"
    />
  );
}

/** Stretched along the top of the arch, its tail hanging over the right. */
function LyingCat({ paint, awake, move }: { paint: CatPaint; awake: boolean; move: Motion }) {
  return (
    <g transform={around(1.45)}>
      <path
        className={move('visitor-tail')}
        d="M117 18c9 0 13 6 11 15"
        fill="none"
        stroke={paint.fur}
        strokeWidth="4.5"
        strokeLinecap="round"
      />
      <ellipse cx="102" cy="22.5" rx="18" ry="2" fill="#3b2a1e" opacity="0.15" />
      <ellipse cx="102" cy="15.5" rx="17" ry="7.5" fill={paint.fur} />
      <path
        d="M99 8.5q2 4 0 8M106 8.5q2 4 0 8M112 9.5q2 3.5 0 7"
        stroke={paint.stripe}
        strokeWidth="1.6"
        fill="none"
      />
      <g className={move('visitor-ear-l')}>
        <path d="M79.5 10 80.5 1.5l6 5Z" fill={paint.fur} />
        <path d="M81 8.5l.6-4.5 3.2 2.8Z" fill="#f3c1c4" />
      </g>
      <g className={move('visitor-ear-r')}>
        <path d="M87 6.5l5-5.5 1.5 8Z" fill={paint.fur} />
      </g>
      <circle cx="86.5" cy="13" r="8" fill={paint.fur} />
      <Eyes awake={awake} at={[83, 90]} y={12.6} color={paint.line} />
      <path d="M85.8 15.4h1.6l-.8.9Z" fill="#e48b93" />
      <ellipse cx="82" cy="21" rx="3" ry="1.8" fill={paint.fur} />
      <ellipse cx="89" cy="21.5" rx="3" ry="1.8" fill={paint.fur} />
    </g>
  );
}

/** Sitting up on the top of the arch, its tail curled up beside it. */
function SittingCat({ paint, awake, move }: { paint: CatPaint; awake: boolean; move: Motion }) {
  return (
    <g transform={around(1.3)}>
      <path
        className={move('visitor-tail-up')}
        d="M104 20c10 2 13-7 8-13"
        fill="none"
        stroke={paint.fur}
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <ellipse cx="100" cy="22.5" rx="12" ry="1.8" fill="#3b2a1e" opacity="0.15" />
      <ellipse cx="100" cy="12" rx="9.5" ry="10" fill={paint.fur} />
      <ellipse cx="100" cy="14" rx="5" ry="6" fill="#fff6ec" opacity="0.45" />
      <g className={move('visitor-ear-l')}>
        <path d="M92.5-5l1-9.5 6.5 5Z" fill={paint.fur} />
        <path d="M94.2-6.5l.6-5.2 3.4 2.6Z" fill="#f3c1c4" />
      </g>
      <g className={move('visitor-ear-r')}>
        <path d="M107.5-5l-1-9.5-6.5 5Z" fill={paint.fur} />
        <path d="M105.8-6.5l-.6-5.2-3.4 2.6Z" fill="#f3c1c4" />
      </g>
      <circle cx="100" cy="-2" r="8.5" fill={paint.fur} />
      <path d="M98-10v2.5M100-10.5v3M102-10v2.5" stroke={paint.stripe} strokeWidth="1.1" />
      <Eyes awake={awake} at={[96.5, 103.5]} y={-2.2} color={paint.line} />
      <path d="M99.2 0.6h1.6l-.8.9Z" fill="#e48b93" />
      <ellipse cx="96.8" cy="21.4" rx="2.6" ry="1.6" fill={paint.fur} />
      <ellipse cx="103.2" cy="21.4" rx="2.6" ry="1.6" fill={paint.fur} />
    </g>
  );
}

/** Resting its chin on the top of the arch, paws over the frame; awake, its tongue is out. */
function Dog({
  paint,
  ears,
  awake,
  move,
}: {
  paint: DogPaint;
  ears: (typeof DOG_EARS)[number];
  awake: boolean;
  move: Motion;
}) {
  return (
    <g transform={around(1.35)}>
      {ears === 'pricked' && (
        <g>
          <g className={move('visitor-ear-l')}>
            <path d="M88.5 4l2-12.5 9 7Z" fill={paint.ear} />
            <path d="M90.8 1.5l1-6.5 4.2 3.4Z" fill="#f3c1c4" />
          </g>
          <g className={move('visitor-ear-r')}>
            <path d="M111.5 4l-2-12.5-9 7Z" fill={paint.ear} />
            <path d="M109.2 1.5l-1-6.5-4.2 3.4Z" fill="#f3c1c4" />
          </g>
        </g>
      )}
      <ellipse cx="100" cy="22.5" rx="16" ry="2" fill="#3b2a1e" opacity="0.15" />
      <ellipse cx="100" cy="9" rx="13" ry="11.5" fill={paint.fur} />
      {ears === 'floppy' && (
        <g fill={paint.ear}>
          {/* The wrappers move; the ellipses keep their own hang. */}
          <g className={move('visitor-flop-l')}>
            <ellipse cx="87.5" cy="8" rx="4.5" ry="8.5" transform="rotate(18 87.5 1)" />
          </g>
          <g className={move('visitor-flop-r')}>
            <ellipse cx="112.5" cy="8" rx="4.5" ry="8.5" transform="rotate(-18 112.5 1)" />
          </g>
        </g>
      )}
      <ellipse cx="100" cy="14" rx="6.5" ry="5" fill={paint.muzzle} />
      {awake && <ellipse data-tongue="" cx="101" cy="18.5" rx="2.2" ry="3" fill="#ec7f8f" />}
      <ellipse cx="100" cy="11.6" rx="2.3" ry="1.7" fill="#3b322b" />
      <path
        d="M100 13.2v1.6M97.6 15.6q2.4 1.4 2.4-.8 0 2.2 2.4.8"
        stroke="#3b322b"
        strokeWidth="0.7"
        fill="none"
        strokeLinecap="round"
      />
      <g fill={paint.line}>
        <circle cx="95" cy="6.2" r={awake ? 1.6 : 1.3} />
        <circle cx="105" cy="6.2" r={awake ? 1.6 : 1.3} />
      </g>
      <ellipse cx="89.5" cy="22" rx="4.5" ry="3" fill={paint.fur} />
      <ellipse cx="110.5" cy="22" rx="4.5" ry="3" fill={paint.fur} />
      <path
        d="M88 21v2.2M91 21v2.2M109 21v2.2M112 21v2.2"
        stroke={paint.ear}
        strokeWidth="0.6"
        opacity="0.7"
      />
    </g>
  );
}

/** One bird on its own grid, feet at the origin, facing right. */
function Bird({ paint, move }: { paint: BirdPaint; move: Motion }) {
  return (
    <g className={move('visitor-hop')}>
      <path d="M-6-5l-7 2 3-5Z" fill={paint.wing} />
      <ellipse cx="0" cy="-6" rx="7.5" ry="6.5" fill={paint.body} />
      <ellipse cx="1.5" cy="-4.5" rx="4.5" ry="4" fill={paint.belly} />
      <circle cx="4.5" cy="-12" r="4.8" fill={paint.body} />
      <path d="M9-12.6l3.6 1-3.6 1.4Z" fill="#f7ae55" />
      <circle cx="6" cy="-13" r="0.9" fill="#3b322b" />
      <path className={move('visitor-wing')} d="M-5-8q5-2.5 7.5 3-5 2-7.5-3Z" fill={paint.wing} />
      <path d="M-1 0v-1.5M2 0v-1.5" stroke="#c97a44" strokeWidth="0.8" />
    </g>
  );
}

/** A point on the outside of the arch, `deg` from its top, turned to the tangent there. */
const onArch = (deg: number) => {
  const r = (deg * Math.PI) / 180;
  return `translate(${100 + 82 * Math.sin(r)} ${104 - 82 * Math.cos(r)}) rotate(${deg})`;
};

function Birds({ paint, pair, move }: { paint: BirdPaint; pair: boolean; move: Motion }) {
  return (
    <g>
      {/* A pair faces each other: the left one looks right, the right one is mirrored. */}
      <g transform={`${onArch(pair ? -14 : 4)} scale(1.7)`}>
        <Bird paint={paint} move={move} />
      </g>
      {pair && (
        <g transform={`${onArch(14)} scale(-1.6 1.6)`}>
          <Bird paint={paint} move={move} />
        </g>
      )}
    </g>
  );
}

/**
 * The visitor itself. `awake` numbers the wake-ups (0: asleep); a new number restarts its
 * motions. `still` (reduced motion) leaves every motion out.
 */
export function VisitorArt({
  visitor,
  awake,
  still,
}: {
  visitor: Visitor;
  awake: number;
  still: boolean;
}) {
  const move: Motion = (className) => (awake && !still ? className : undefined);
  return (
    <g key={awake} data-visitor={visitor.kind}>
      {visitor.kind === 'cat' &&
        (visitor.pose === 'lying' ? (
          <LyingCat paint={CAT[visitor.coat]} awake={!!awake} move={move} />
        ) : (
          <SittingCat paint={CAT[visitor.coat]} awake={!!awake} move={move} />
        ))}
      {visitor.kind === 'dog' && (
        <Dog paint={DOG[visitor.coat]} ears={visitor.ears} awake={!!awake} move={move} />
      )}
      {visitor.kind === 'bird' && (
        <Birds paint={BIRD[visitor.coat]} pair={visitor.pair} move={move} />
      )}
    </g>
  );
}
