import type { RoundStepLabel as Label } from './round-focus.ts';

/**
 * Where a drag or the wheel stands among the rounds, "第 2 轮 / 共 4" (text-round-numbers D5
 * 位置提示): at the top of the visible part of the text it is placed just before, never
 * moving it, fading out once `label` is no longer shown.
 */
export function RoundStepLabel({ label }: { label: Label | null }) {
  if (!label) return null;
  return (
    <div className="round-step-anchor" aria-hidden={!label.shown}>
      <p className={label.shown ? 'round-step-label round-step-label-shown' : 'round-step-label'}>
        第 {label.round} 轮 / 共 {label.count}
      </p>
    </div>
  );
}
