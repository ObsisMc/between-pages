import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { Link } from 'react-router';
import {
  Cloud,
  CloudAlert,
  CloudCheck,
  CloudOff,
  History,
  RefreshCw,
  SmilePlus,
  SquareArrowOutUpRight,
} from 'lucide-react';
import type { ResponseOf } from '@between-pages/contracts';
import { Button, Popover, PopoverAnchor, PopoverContent, cn } from '../ui/index.ts';
import type { StatusLine } from './status.ts';

/** This diary in the caller's own Google Drive (server-backup-and-google-docs D9). */
export type GoogleCopy = {
  connected: boolean;
  backedUpAt: string | null;
  docUrl: string | null;
  problem: ResponseOf<'day'>['google']['problem'];
};

const writtenText = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const timeText = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

/** Why newer text is not in the Doc yet; every failure says so (D9, Ray 2026-10-29). */
const PROBLEM_TEXT: Record<NonNullable<GoogleCopy['problem']>, string> = {
  reconnect: 'Google 备份已暂停：需要到备份页重新连接',
  storage_full: 'Google 空间已满，备份暂停',
  unreachable: '暂时连不上 Google，正在自动重试',
  failed: '备份到 Google 失败，正在自动重试',
};

/** The few words left beside the buttons while a backup problem lasts (invariant 12). */
const PROBLEM_SHORT: Record<NonNullable<GoogleCopy['problem']>, string> = {
  reconnect: 'Google 备份已暂停',
  storage_full: 'Google 空间已满',
  unreachable: '连不上 Google',
  failed: 'Google 备份失败',
};

/** How long the green check stays after a sync completes (D12). */
export const SYNCED_SHOWN_MS = 1_500;
/** A sync shorter than this never starts the spinning icon, so quick saves do not flash. */
export const SPIN_AFTER_MS = 500;

type SyncIcon = 'idle' | 'syncing' | 'done' | 'offline' | 'alert';

/** The sync button's icon for a status, with the delay before spinning and the check after. */
function useSyncIcon(status: StatusLine | null): SyncIcon {
  const wanted: SyncIcon = !status
    ? 'idle'
    : status.icon === 'busy'
      ? 'syncing'
      : status.icon === 'saved'
        ? 'idle'
        : status.icon;
  const [shown, setShown] = useState<SyncIcon>(wanted);
  const was = useRef<SyncIcon>(wanted);
  useEffect(() => {
    const before = was.current;
    was.current = wanted;
    if (wanted === 'syncing') {
      const timer = setTimeout(() => setShown('syncing'), SPIN_AFTER_MS);
      return () => clearTimeout(timer);
    }
    if (wanted === 'idle' && before === 'syncing') {
      setShown('done');
      const timer = setTimeout(() => setShown('idle'), SYNCED_SHOWN_MS);
      return () => clearTimeout(timer);
    }
    setShown(wanted);
  }, [wanted]);
  return shown;
}

const SYNC_ICON = {
  idle: Cloud,
  syncing: RefreshCw,
  done: CloudCheck,
  offline: CloudOff,
  alert: CloudAlert,
};

const ghost = 'size-8 rounded-lg text-ink-soft hover:text-ink [&_svg]:size-[1.05rem]';

/**
 * A ghost button whose explanation shows on hover with a mouse and on a tap with a finger
 * (D12: a touch screen has no hover); a click or a key toggles it. With `href` a mouse
 * click or a key follows the link instead, and a finger finds it in the explanation.
 */
function InfoButton({
  label,
  className,
  href,
  children,
  explain,
}: {
  label: string;
  className?: string;
  href?: string | undefined;
  children: ReactNode;
  explain: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const touched = useRef(false);
  const shared = {
    'aria-label': label,
    'aria-expanded': open,
    className: cn(ghost, className),
    onPointerDown: (event: PointerEvent) => (touched.current = event.pointerType !== 'mouse'),
    onPointerEnter: (event: PointerEvent) => event.pointerType === 'mouse' && setOpen(true),
    onPointerLeave: (event: PointerEvent) => event.pointerType === 'mouse' && setOpen(false),
    onClick: (event: MouseEvent) => {
      const finger = touched.current;
      touched.current = false;
      if (href && !finger) return setOpen(false);
      event.preventDefault();
      setOpen(!open);
    },
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        {href ? (
          <Button asChild variant="ghost" size="icon" {...shared}>
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="icon" {...shared}>
            {children}
          </Button>
        )}
      </PopoverAnchor>
      <PopoverContent
        align="end"
        className="w-auto max-w-72 px-3 py-2"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onPointerEnter={() => setOpen(true)}
        onPointerLeave={() => setOpen(false)}
      >
        {explain}
      </PopoverContent>
    </Popover>
  );
}

/**
 * One diary's info line (markdown-formatting D12): its title on the left, and on the right a
 * row of ghost icon buttons, emoji, sync, Google Docs and history. Only while all is well
 * does the state live in the icons alone; any save or backup problem also leaves a few
 * words beside them (invariant 12). The status text stays in a visually hidden
 * `role="status"`, so a screen reader still hears every change.
 */
export function InfoRow({
  title,
  status,
  syncedAt,
  googleCopy,
  history,
  emoji,
}: {
  title?: ReactNode;
  status: StatusLine | null;
  /** When the server last confirmed everything saved, as seen here. */
  syncedAt: Date | null;
  googleCopy?: GoogleCopy | undefined;
  /** The history toggle; none for a shared page, which has no history. */
  history?: { open: boolean; toggle(): void } | undefined;
  /** The emoji picker's opener, on the one diary that can be written now. */
  emoji?: { open(): void; disabled?: boolean } | undefined;
}) {
  const icon = useSyncIcon(status);
  const SyncIcon = SYNC_ICON[icon];
  const problem = googleCopy?.connected ? googleCopy.problem : null;
  const short = [status?.short, problem && PROBLEM_SHORT[problem]].filter(Boolean).join(' · ');
  return (
    <div className="diary-info flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1">
      {title}
      <div className="ml-auto flex items-center gap-0.5">
        {short && <p className="info-short mr-1 text-sm text-warm">{short}</p>}
        {emoji && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="插入表情"
            title="插入表情（⌘⇧E）"
            className={ghost}
            disabled={emoji.disabled}
            onPointerDown={(event) => event.preventDefault()}
            onClick={emoji.open}
          >
            <SmilePlus aria-hidden="true" />
          </Button>
        )}
        {status && (
          <InfoButton
            label="保存状态"
            className={cn(
              'sync-button',
              `sync-${icon}`,
              icon === 'done' && 'text-done hover:text-done',
              (icon === 'offline' || icon === 'alert') && 'text-warm hover:text-warm',
            )}
            explain={
              <>
                <p>{status.text}</p>
                {syncedAt && <p className="text-ink-soft">最近同步 {timeText.format(syncedAt)}</p>}
              </>
            }
          >
            <SyncIcon aria-hidden="true" />
          </InfoButton>
        )}
        {googleCopy && <DocsButton copy={googleCopy} />}
        {history && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={history.open ? '收起历史' : '历史'}
            title={history.open ? '收起历史' : '历史'}
            aria-expanded={history.open}
            className={cn(ghost, history.open && 'bg-accent text-ink')}
            onClick={history.toggle}
          >
            <History aria-hidden="true" />
          </Button>
        )}
      </div>
      {status && (
        // `save-status` and its tone name the status for tests and the check mark's style.
        <p className={cn('save-status sr-only', status.tone)} role="status">
          {status.text}
        </p>
      )}
    </div>
  );
}

function DocsButton({ copy }: { copy: GoogleCopy }) {
  if (!copy.connected)
    return (
      <Button
        asChild
        variant="ghost"
        size="icon"
        className={cn(ghost, 'opacity-50')}
        aria-label="未开启 Google 备份"
        title="未开启 Google 备份"
      >
        <Link to="/backup">
          <SquareArrowOutUpRight aria-hidden="true" />
        </Link>
      </Button>
    );
  const backedUp = copy.backedUpAt
    ? `已备份到 Google ${writtenText.format(new Date(copy.backedUpAt))}`
    : '等待备份到 Google';
  return (
    <InfoButton
      label={copy.docUrl ? '在 Google Docs 打开' : 'Google 备份'}
      href={copy.docUrl ?? undefined}
      className={cn(copy.problem && 'text-warm hover:text-warm')}
      explain={
        <>
          {copy.problem && <p className="text-warm">{PROBLEM_TEXT[copy.problem]}</p>}
          <p>{backedUp}</p>
          {copy.docUrl && (
            <a
              href={copy.docUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4"
            >
              打开
            </a>
          )}
        </>
      }
    >
      <SquareArrowOutUpRight aria-hidden="true" />
    </InfoButton>
  );
}
