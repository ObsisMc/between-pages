import { useRef, useState } from 'react';
import { burstFrom } from '../celebrate/index.ts';

// What a window's sill carries for a coming day (home-anniversary-countdown D8), drawn on the
// window's own 200 × 272 grid and tapped through buttons laid over it. The windows know no
// anniversary: the home says which items and which number. Slots: the sill left of the
// mascot (cake, flowers, calendar), right of it (gift, letter, flag), the glass (balloon,
// bunting) and the mascot's head (hat). Played on this device only, sending nothing (D10).
// Under reduced motion no piece carries an animation class and nothing throws confetti; the
// bubbles still say what a tap did (invariant 10).

export type SillItem =
  'gift' | 'letter' | 'calendar' | 'balloon' | 'cake' | 'flowers' | 'flag' | 'hat' | 'bunting';

export type Sill = {
  items: SillItem[];
  /** What a desk calendar (days left) or a flag (the round day) shows. */
  number: number | null;
};

/** The last tap on each piece (a new number restarts its animation) and the cake's candle. */
export type SillFx = { at: Partial<Record<SillItem, number>>; candleOut: boolean };

const anim = (still: boolean, className: string | false | 0 | undefined) =>
  still || !className ? undefined : className;

/** On the mascot's own grid, so it hops with it. */
export function PartyHat() {
  return (
    <g transform="rotate(12 60 8) translate(60 13) scale(1.3) translate(-60 -13)">
      <path d="M45 13 60 -26 75 13Z" fill="#f39a6b" />
      <path d="M52.5 -6.5 67.5 -6.5 70 0 50 0Z" fill="#fff6ec" opacity="0.85" />
      <path d="M47.6 6.5 72.4 6.5 74 10.5 46 10.5Z" fill="#fff6ec" opacity="0.85" />
      <ellipse cx="60" cy="13" rx="16" ry="3" fill="#c97a44" opacity="0.35" />
      <circle cx="60" cy="-27" r="5" fill="#f7e6b4" />
    </g>
  );
}

type Piece = { at: number | undefined; still: boolean };

function Gift({ at, still }: Piece) {
  return (
    <g key={at} className={anim(still, at && 'sill-hop')}>
      <ellipse cx="152" cy="244" rx="15" ry="2.5" fill="#3b2a1e" opacity="0.15" />
      <rect x="140" y="226" width="24" height="18" rx="2" fill="#f3b5c0" />
      <rect x="150" y="226" width="4" height="18" fill="#d9576f" />
      <g className="sill-lid">
        <rect x="138" y="221" width="28" height="7" rx="2" fill="#f7c9d1" />
        <rect x="150" y="221" width="4" height="7" fill="#d9576f" />
        <path d="M152 221c-6-8-13-4-9 0Zm0 0c6-8 13-4 9 0Z" fill="#d9576f" />
      </g>
    </g>
  );
}

function Cake({ out, at, still }: Piece & { out: boolean }) {
  return (
    <g transform="translate(50 243) scale(1.35) translate(-50 -243)">
      <ellipse cx="50" cy="243" rx="17" ry="3" fill="#e6dccf" />
      <rect x="37" y="226" width="26" height="16" rx="3" fill="#fff1de" />
      <path
        d="M37 230q4 4 6.5 0t6.5 0 6.5 0 6.5 0v-2a3 3 0 0 0-3-3H40a3 3 0 0 0-3 3Z"
        fill="#f6b2c0"
      />
      <rect x="49" y="214" width="2.5" height="11" rx="1" fill="#f39a6b" />
      {!out && (
        <ellipse
          data-flame=""
          className={anim(still, 'sill-flame')}
          cx="50.25"
          cy="211"
          rx="2.4"
          ry="3.6"
          fill="#f7ae55"
        />
      )}
      {out && !!at && !still && (
        <g key={at} className="sill-smoke" fill="#b6a691">
          <circle cx="50" cy="208" r="2" />
          <circle cx="52" cy="203" r="2.6" />
          <circle cx="49" cy="197" r="3" />
        </g>
      )}
    </g>
  );
}

function Balloon({ at, still }: Piece) {
  return (
    <g key={at} className={anim(still, at ? 'sill-away' : 'sill-balloon')}>
      <path d="M150 242c-6-20 8-38 4-66" fill="none" stroke="#7b6a5c" strokeWidth="1" />
      <path d="M151 177l3-5 3 5Z" fill="#e9875a" />
      <ellipse cx="154" cy="156" rx="13" ry="16" fill="#f39a6b" />
      <ellipse cx="149" cy="150" rx="3.5" ry="5.5" fill="#fff6ec" opacity="0.6" />
    </g>
  );
}

/** An envelope sealed with a heart; a tap lifts the flap and the heart floats out. */
function Letter({ at, still }: Piece) {
  return (
    <g transform="rotate(-8 152 236)">
      <g key={at} className={anim(still, at && 'sill-hop')}>
        <ellipse cx="152" cy="244" rx="15" ry="2.2" fill="#3b2a1e" opacity="0.12" />
        <rect x="138" y="226" width="28" height="18" rx="1.5" fill="#fff6ec" stroke="#e6dccf" />
        <path d="M138 244l11-9m17 9-11-9" stroke="#e6dccf" fill="none" />
        <path
          className="sill-flap"
          d="M138.5 226.5 152 237l13.5-10.5Z"
          fill="#f7ede0"
          stroke="#e6dccf"
        />
        <path
          className={anim(still, at && 'sill-float')}
          d="M152 238.5c-3.2-2.4-4.6-4-4.6-5.6a2.3 2.3 0 0 1 4.6-.6 2.3 2.3 0 0 1 4.6.6c0 1.6-1.4 3.2-4.6 5.6Z"
          fill="#ec7f8f"
        />
      </g>
    </g>
  );
}

/** A small vase; a tap makes the flowers sway and drop a petal. */
function Flowers({ at, still }: Piece) {
  return (
    <g>
      <ellipse cx="50" cy="244" rx="12" ry="2.2" fill="#3b2a1e" opacity="0.14" />
      <g key={at} className={anim(still, at && 'sill-sway')}>
        <path
          d="M50 228q-6-10-8-21M50 228q0-12 0-27M50 228q6-10 8-20"
          stroke="#6f978b"
          strokeWidth="1.6"
          fill="none"
        />
        <circle cx="42" cy="206" r="5" fill="#f6b2c0" />
        <circle cx="50" cy="200" r="5.5" fill="#f7ae55" />
        <circle cx="58" cy="207" r="5" fill="#f39a6b" />
        <circle cx="42" cy="206" r="1.8" fill="#fff6ec" />
        <circle cx="50" cy="200" r="2" fill="#fff6ec" />
        <circle cx="58" cy="207" r="1.8" fill="#fff6ec" />
      </g>
      {!!at && !still && (
        <g key={`p${at}`}>
          <circle className="sill-petal" cx="58" cy="210" r="2.4" fill="#f6b2c0" />
          <circle className="sill-petal sill-petal-2" cx="43" cy="209" r="2" fill="#f39a6b" />
        </g>
      )}
      <path d="M42 228h16l-2 16H44Z" fill="#8fb4a8" />
      <path d="M42 228h16v3H42Z" fill="#b4d0c6" />
    </g>
  );
}

/** Pennants under the transom, inside the glass; a tap swings them. */
function Bunting({ at, still }: Piece) {
  const flags = [48, 68, 88, 108, 128, 148];
  const colors = ['#f39a6b', '#f7e6b4', '#f6b2c0', '#b4d0c6', '#f7ae55', '#f6b2c0'];
  return (
    <g key={at} className={anim(still, at && 'sill-swing')}>
      <path d="M33 111Q100 132 167 111" stroke="#e6dccf" strokeWidth="0.9" fill="none" />
      {flags.map((x, i) => {
        // On the string's curve: 21 deep at the middle, 0 at the frame.
        const y = 111 + 21 * (1 - ((x - 100) / 67) ** 2);
        return <path key={x} d={`M${x - 6} ${y - 1}h12l-6 11Z`} fill={colors[i]} />;
      })}
    </g>
  );
}

/** A pennant on a stick with the round day on it; a tap makes it wave. */
function Flag({ n, at, still }: Piece & { n: number }) {
  return (
    <g>
      <ellipse cx="152" cy="244" rx="8" ry="2" fill="#3b2a1e" opacity="0.14" />
      <rect x="150" y="204" width="2" height="40" rx="1" fill="#c97a44" />
      <g key={at} className={anim(still, at && 'sill-wave')}>
        <path d="M152 204h28l-5 9 5 9h-28Z" fill="#f39a6b" />
        <text
          x="163"
          y="216.2"
          fontSize={n >= 1000 ? 7 : 8.5}
          textAnchor="middle"
          fill="#fff6ec"
          fontFamily="var(--font-serif)"
        >
          {n}
        </text>
      </g>
    </g>
  );
}

/** A desk calendar showing the days left; a tap tears off yesterday's page. */
function Calendar({ n, at, still }: Piece & { n: number }) {
  const page = (shown: number) => (
    <text
      x="48"
      y="237"
      fontSize="10"
      textAnchor="middle"
      fill="#3b322b"
      fontFamily="var(--font-serif)"
    >
      {shown}
    </text>
  );
  return (
    <g>
      <ellipse cx="48" cy="244" rx="13" ry="2.2" fill="#3b2a1e" opacity="0.14" />
      <path d="M38 244l4-22h12l4 22Z" fill="#e6dccf" />
      <rect x="35" y="220" width="26" height="22" rx="2" fill="#fff6ec" stroke="#e6dccf" />
      <rect x="35" y="220" width="26" height="6" rx="2" fill="#f39a6b" />
      {page(n)}
      {!!at && !still && (
        <g key={at} className="sill-tear">
          <rect x="35" y="226" width="26" height="16" fill="#fff6ec" stroke="#e6dccf" />
          {page(n + 1)}
        </g>
      )}
    </g>
  );
}

/** Everything but the hat, which rides on the mascot. */
export function SillArt({ sill, fx, still }: { sill: Sill; fx: SillFx; still: boolean }) {
  const has = (item: SillItem) => sill.items.includes(item);
  const n = sill.number ?? 0;
  return (
    <g>
      {has('bunting') && <Bunting at={fx.at.bunting} still={still} />}
      {has('gift') && <Gift at={fx.at.gift} still={still} />}
      {has('letter') && (
        <g transform="translate(160 244) scale(1.3) translate(-152 -244)">
          <Letter at={fx.at.letter} still={still} />
        </g>
      )}
      {has('flag') && (
        <g transform="translate(146 244) scale(1.2) translate(-152 -244)">
          <Flag n={n} at={fx.at.flag} still={still} />
        </g>
      )}
      {has('cake') && <Cake out={fx.candleOut} at={fx.at.cake} still={still} />}
      {has('flowers') && (
        <g transform="translate(42 244) scale(1.35) translate(-50 -244)">
          <Flowers at={fx.at.flowers} still={still} />
        </g>
      )}
      {has('calendar') && (
        <g transform="translate(42 244) scale(1.4) translate(-48 -244)">
          <Calendar n={n} at={fx.at.calendar} still={still} />
        </g>
      )}
      {has('balloon') && <Balloon at={fx.at.balloon} still={still} />}
    </g>
  );
}

/** Where each piece's tap target sits on the window, in percent of its box. */
export const SILL_HIT: Record<SillItem, string> = {
  hat: 'top-[52%] left-[43%] h-[15%] w-[16%]',
  cake: 'top-[72%] left-[14%] h-[20%] w-[22%]',
  flowers: 'top-[67%] left-[11%] h-[23%] w-[20%]',
  calendar: 'top-[76%] left-[11%] h-[14%] w-[20%]',
  gift: 'top-[77%] left-[67%] h-[15%] w-[18%]',
  letter: 'top-[78%] left-[69%] h-[13%] w-[21%]',
  flag: 'top-[71%] left-[70%] h-[19%] w-[20%]',
  balloon: 'top-[50%] left-[68%] h-[15%] w-[17%]',
  bunting: 'top-[39%] left-[17%] h-[10%] w-[66%]',
};

/** Each piece's button name, for screen readers (D8). */
export const sillLabel = (item: SillItem, fx: SillFx) =>
  ({
    hat: '碰碰派对帽',
    bunting: '拨一下彩旗',
    gift: '看看礼物',
    letter: '打开信封',
    calendar: '翻一页台历',
    balloon: '放走气球',
    cake: fx.candleOut ? '重新点上蜡烛' : '吹蜡烛',
    flowers: '闻闻花',
    flag: '挥挥小旗',
  })[item];

/** How long a balloon stays away before it floats back (D8). */
const BALLOON_AWAY_MS = 4200;

/** One window's pieces' state, and what a tap on each does (the D8 tap table). */
export function useSillTaps(n: number, still: boolean, say: (text: string) => void) {
  const [fx, setFx] = useState<SillFx>({ at: {}, candleOut: false });
  // Counts taps from 1, so a tapped piece always has a truthy, fresh key.
  const taps = useRef(0);
  const mark = (item: SillItem, at: number) =>
    setFx((f) => ({ ...f, at: { ...f.at, [item]: at } }));
  const burst = (target: Element, particles: number) => {
    if (!still) burstFrom(target, particles);
  };
  const tap = (item: SillItem, target: Element) => {
    const at = ++taps.current;
    switch (item) {
      case 'hat':
        burst(target, 50);
        return;
      case 'bunting':
        mark(item, at);
        burst(target, 30);
        return;
      case 'gift':
        mark(item, at);
        say('还没到日子，先藏好～');
        return;
      case 'letter':
        mark(item, at);
        say('给 TA 的话写好了吗？');
        return;
      case 'calendar':
        mark(item, at);
        say(`还有 ${n} 天`);
        return;
      case 'flag':
        mark(item, at);
        burst(target, 40);
        say(`第 ${n} 天啦`);
        return;
      case 'flowers':
        mark(item, at);
        say('香香的');
        return;
      case 'balloon':
        mark(item, at);
        setTimeout(
          () =>
            setFx((f) => {
              if (f.at.balloon !== at) return f;
              const rest = { ...f.at };
              delete rest.balloon;
              return { ...f, at: rest };
            }),
          BALLOON_AWAY_MS,
        );
        return;
      case 'cake':
        if (fx.candleOut) {
          setFx((f) => ({ ...f, candleOut: false }));
          return;
        }
        setFx((f) => ({ candleOut: true, at: { ...f.at, cake: at } }));
        burst(target, 80);
        say('许好愿啦');
    }
  };
  return { fx, tap };
}
