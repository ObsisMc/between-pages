import { useCallback, useEffect, useState } from 'react';
import { ApiError, callApi } from '../api/client.ts';
import { openJournal, type Journal } from '../journal/index.ts';
import type { DiaryDraft } from './session.ts';

type Editing = DiaryDraft['intent'];
type Kind = 'page' | 'thread';

/**
 * Whether the server says the document takes no more input here: deleted, or a thread whose
 * wish was received or whose space is unbound (wish-threads 失败与恢复). A list, even a fresh
 * one, can leave out one just made in another tab, whose input must still be sent; nothing
 * else settles it.
 */
async function goneOnServer(kind: Kind, id: string) {
  try {
    if (kind === 'thread') {
      const thread = await callApi('wishThread', { params: { threadId: id } });
      return thread.closed || thread.readOnly;
    }
    await callApi('sharedPage', { params: { pageId: id } });
    return false;
  } catch (error) {
    return error instanceof ApiError && error.code === 'NOT_FOUND';
  }
}

/**
 * Input left on this device for documents the server no longer lists as open for writing
 * (shared-pages and wish-threads 失败与恢复): deleted, or a thread closed, while this device was
 * offline or as its editor went away, so nothing else shows their text; it is shown here, and
 * stays until the user deletes it. `listed` is undefined until the server has answered, since
 * being offline says nothing about a document; a new `listed` looks again.
 */
export function useLeftDrafts(
  userId: string | undefined,
  listed: readonly string[] | undefined,
  kind: Kind,
) {
  const [drafts, setDrafts] = useState<DiaryDraft[]>([]);
  const known = listed?.join();

  const collect = useCallback(
    async (journal: Journal<Editing>) => {
      const kept = new Set(known?.split(','));
      const unlisted = (await journal.pages(kind)).filter((id) => !kept.has(id));
      const left: DiaryDraft[] = [];
      for (const id of unlisted) {
        if (!(await goneOnServer(kind, id))) continue;
        await journal.retire(id, async (batchId) => {
          const query = { batchId };
          return (await callApi('receipt', { params: { diaryId: id }, query })).receipt;
        });
        left.push(...(await journal.drafts(id)));
      }
      return left;
    },
    [known, kind],
  );

  useEffect(() => {
    if (!userId || known === undefined) return;
    let stopped = false;
    void (async () => {
      const journal = await openJournal<Editing>(userId);
      try {
        const left = await collect(journal);
        if (!stopped) setDrafts(left);
      } finally {
        journal.close();
      }
      // A journal or receipt that fails leaves the input where it is, for the next visit.
    })().catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [userId, known, collect]);

  const remove = async (draftIds: string[]) => {
    if (!userId) return;
    const journal = await openJournal<Editing>(userId);
    try {
      for (const draftId of draftIds) await journal.deleteDraft(draftId);
      setDrafts(await collect(journal));
    } finally {
      journal.close();
    }
  };

  return { drafts, remove };
}
