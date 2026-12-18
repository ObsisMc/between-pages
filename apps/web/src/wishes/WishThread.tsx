import { useEffect, useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { callApi } from '../api/client.ts';
import { DiaryBlock, usePeople, type PageSource } from '../diary/index.ts';
import { refusalText, type SeenTarget } from '../space-common/index.ts';
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/index.ts';
import { wishesKey, type Wish } from './queries.ts';

// A wish's thread (wish-threads ADR): the two write under a wish as on a shared page, each
// changing only their own characters (D2). It opens folded; opening it reads it (D5), and
// what the partner writes while it is open is read as the wishes answer brings its mark.
// On the gift wall it is "当时的留言", read-only (D4).

type Thread = NonNullable<Wish['thread']>;

/** "新留言" on a thread holding what the partner wrote since the viewer last opened it. */
export function ThreadLabel({ thread }: { thread: Wish['thread'] }) {
  return thread?.unread ? (
    <span className="ml-1 rounded-md bg-notice px-1.5 py-0.5 align-middle font-sans text-xs font-normal">
      新留言
    </span>
  ) : null;
}

/** Whether the partner wrote in a thread, for the deletion's warning (D6); unknown is no. */
export async function partnerWroteIn(thread: Wish['thread'], partnerId: string) {
  if (!thread) return false;
  try {
    const opened = await callApi('wishThread', { params: { threadId: thread.id } });
    return opened.bindings.some((b) => b.userId === partnerId);
  } catch {
    return false;
  }
}

export const THREAD_GOES_NOTE = 'TA 在这里留的言也会一起消失。';

function ThreadBody({
  me,
  threadId,
  thread,
  report,
}: {
  me: string;
  threadId: string;
  thread: Wish['thread'];
  report: (target: SeenTarget) => void;
}) {
  const client = useQueryClient();
  const { people, known } = usePeople();
  const source = useMemo<PageSource>(
    () => ({ thread: true, load: () => callApi('wishThread', { params: { threadId } }) }),
    [threadId],
  );
  const unread = thread?.unread;
  const mark = thread?.mark;
  useEffect(() => {
    if (unread && mark !== undefined) report({ type: 'wish_thread', id: threadId, mark });
  }, [unread, mark, threadId, report]);
  if (!known) return <p className="py-3 text-sm text-ink-soft">正在打开…</p>;
  return (
    <DiaryBlock
      userId={me}
      diaryId={threadId}
      page={source}
      people={people}
      // The wish was received, deleted or unbound under the writer: the list follows.
      onClosed={() => void client.invalidateQueries({ queryKey: wishesKey })}
    />
  );
}

/**
 * The thread under a wish still on a list. A wish nobody wrote under has no thread yet; the
 * first to open it makes it (D1), so an empty one never shows in either list.
 */
export function WishThread({
  me,
  wishId,
  thread,
  readOnly,
  report,
}: {
  me: string;
  wishId: string;
  thread: Wish['thread'];
  readOnly: boolean;
  report: (target: SeenTarget) => void;
}) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const threadId = thread?.id ?? opened;
  // Unbound, a thread nobody wrote in cannot be made.
  if (readOnly && !thread) return null;
  const toggle = async (next: boolean) => {
    setError(null);
    if (next && !threadId) {
      try {
        setOpened((await callApi('openWishThread', { params: { wishId }, body: {} })).thread.id);
      } catch (failure) {
        setError(refusalText(failure));
        return;
      }
    }
    setOpen(next);
  };
  return (
    <Collapsible open={open} onOpenChange={(next) => void toggle(next)} className="mt-3">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="group text-ink-soft">
          留言
          <ThreadLabel thread={thread} />
          <ChevronDown
            aria-hidden="true"
            className="transition-transform group-data-[state=open]:rotate-180"
          />
        </Button>
      </CollapsibleTrigger>
      {error && (
        <p className="mt-2 rounded-xl bg-notice px-4 py-3 text-sm" role="alert">
          {error}
        </p>
      )}
      <CollapsibleContent className="mt-2 rounded-xl border border-line px-4 pb-3">
        {open && threadId && (
          <ThreadBody me={me} threadId={threadId} thread={thread} report={report} />
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** "当时的留言" under a wall gift: what the two wrote before it was received (D4). */
export function PastThread({
  me,
  thread,
  report,
}: {
  me: string;
  thread: Thread;
  report: (target: SeenTarget) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-3">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="group text-ink-soft">
          当时的留言
          <ThreadLabel thread={thread} />
          <ChevronDown
            aria-hidden="true"
            className="transition-transform group-data-[state=open]:rotate-180"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 rounded-xl border border-line px-4 pb-3">
        {open && <ThreadBody me={me} threadId={thread.id} thread={thread} report={report} />}
      </CollapsibleContent>
    </Collapsible>
  );
}
