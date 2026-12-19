import canvasConfetti from 'canvas-confetti';

// Paper-toned confetti, the only use of canvas-confetti (home-anniversary-countdown D7, D11).
// Played on this device only, and not at all for anyone who asked the system for less motion
// (invariant 10): each call checks that itself, so no caller can forget.

// Drawn on the page's own thread. The library's default draws in a worker on an offscreen
// canvas, and WebKit then held a navigation away from a page mid-burst for seconds (about
// 3 s on a dev machine, past 20 s in CI), as when "看看 TA 的心愿" is tapped under the day's
// confetti.
const confetti = canvasConfetti.create(undefined, { resize: true, useWorker: false });

const COLORS = ['#f39a6b', '#f7ae55', '#f6b2c0', '#8fb4a8', '#f7e6b4', '#e9975e'];

/**
 * Whether the system asks for less motion, read afresh on each call. Callers use it to leave
 * out what only throws confetti, such as the countdown's "撒花" button (invariant 10).
 */
export const reducedMotion = () =>
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** A small handful from the middle of `el`, as a tapped sill item throws (D8). */
export function burstFrom(el: Element, particles = 40) {
  if (reducedMotion()) return;
  const r = el.getBoundingClientRect();
  void confetti({
    particleCount: particles,
    spread: 70,
    startVelocity: 28,
    gravity: 0.9,
    scalar: 0.8,
    ticks: 160,
    colors: COLORS,
    origin: {
      x: (r.left + r.width / 2) / window.innerWidth,
      y: (r.top + r.height / 2) / window.innerHeight,
    },
    disableForReducedMotion: true,
  });
}

/** Two bursts from the top corners across the whole page, for the day itself (D7). */
export function celebrate() {
  if (reducedMotion()) return;
  for (const [x, angle] of [
    [0.1, 60],
    [0.9, 120],
  ] as const)
    void confetti({
      particleCount: 90,
      angle,
      spread: 60,
      startVelocity: 45,
      origin: { x, y: 0.15 },
      colors: COLORS,
      scalar: 0.9,
      disableForReducedMotion: true,
    });
}
