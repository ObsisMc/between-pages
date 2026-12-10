import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { BookOpen, PenLine } from 'lucide-react';
import { callApi } from '../api/client.ts';
import { useMe } from '../auth/me.ts';
import { BackupBanner } from '../backup/index.ts';
import { HomeCountdown, useSills } from '../home-countdown/index.ts';
import { MailHint } from '../mail/index.ts';
import { pendingInvite } from '../join/index.ts';
import { BadgePermissionCard } from '../pwa/index.ts';
import { InvitationBanner, PartnerCard, useBinding, useSpaces } from '../relationship/index.ts';
import { usePokes, receivedText } from '../pokes/index.ts';
import { asleepAt } from '@between-pages/time';
import { browserZone, dayPeriod, HomeClocks, useClocks, useNow } from '../two-clocks/index.ts';
import { Button } from '../ui/index.ts';
import { PairedWindows } from '../windows/index.ts';
import { RecentDays, type HomePerson } from './RecentDays.tsx';
import { drawVisit, placeVisit, previewVisit } from './visitor.ts';
import { localToday } from '../today/index.ts';

// The home (digital-paper-interface D2): the paired windows, a greeting, while bound the
// anniversary countdown (home-anniversary-countdown D1) with the sills dressed for it (D8)
// and now and then an animal on one window (D9), "继续写今天" and the partner's new content,
// the recent dates without any diary text, and both local times with their waking overlap
// (opening-book-home D2). Unbound, two short lines instead of the countdown and a small
// partner card in the partner's place (opening-book-home D5); the invitation itself lives
// under 设置 → 搭档.

const dateLine = (now: number) => {
  const part = Object.fromEntries(
    new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'long',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  ) as Record<'year' | 'month' | 'day' | 'weekday', string>;
  return `${part.year} 年 ${part.month} 月 ${part.day} 日 · ${part.weekday}`;
};

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

const greeting = (hour: number) =>
  hour >= 5 && hour < 11
    ? '早上好'
    : hour >= 11 && hour < 14
      ? '中午好'
      : hour >= 14 && hour < 18
        ? '下午好'
        : hour >= 18 && hour < 23
          ? '晚上好'
          : '夜深了';

export function HomePage() {
  const me = useMe();
  const binding = useBinding();
  const spaces = useSpaces();
  const clocks = useClocks();
  const now = useNow();
  const navigate = useNavigate();
  // The nearest date the partner left something the viewer has not read, from the newest.
  const unread = useQuery({
    queryKey: ['home', 'next-unread'],
    queryFn: () => callApi('nextUnread', { query: {} }),
  });

  const bound = !!binding.data?.binding;
  const partnerClock = clocks.data?.partner;
  // The partner's sky only while bound, from the zone their browser reported (null: unknown).
  const partnerZone = partnerClock?.timezone ?? null;
  // Their mascot sleeps inside their usual sleep, as "大概在睡" says, never from whether they
  // are online (window-mascots D6).
  const partnerAsleep =
    !!partnerZone && !!partnerClock?.sleep && asleepAt(now, partnerZone, partnerClock.sleep);
  const pokes = usePokes(bound, partnerAsleep);
  // The sills dress for the countdown's nearest day; unbound there is neither (D8).
  const sills = useSills(me.data?.user.id, bound);
  // This visit's animal, drawn once per mount and kept on this device (D9, D10).
  const [visit] = useState(() => {
    // `import.meta.env.DEV` is false in production builds, which drop the preview entirely.
    if (import.meta.env.DEV) {
      const preview = previewVisit(window.location.search, Math.random);
      if (preview) return preview;
    }
    return drawVisit(Math.random);
  });
  // Placed only once the binding has answered, so the animal comes once, to the window it
  // drew, rather than to the viewer's while the binding is still loading.
  const visitors = placeVisit(binding.isPending ? null : visit, bound);

  // Login always lands here; an invitation opened before signing in continues at /join.
  useEffect(() => {
    if (pendingInvite()) void navigate('/join', { replace: true });
  }, [navigate]);

  if (!me.data) return null;
  const user = me.data.user;
  // One fixed partner in the first release: the current space, else the archived one.
  const space = binding.data?.binding?.space ?? spaces.data?.spaces[0];
  const slotOf = (id: string) => space?.participants.find((p) => p.user.id === id)?.authorSlot;
  const partnerUser = space?.participants.find((p) => p.user.id !== user.id)?.user;
  const self: HomePerson = { name: user.displayName, tone: slotOf(user.id) ?? null };
  const partner: HomePerson = {
    name: partnerUser?.displayName ?? 'TA',
    tone: partnerUser ? (slotOf(partnerUser.id) ?? null) : null,
  };
  const unreadDate = unread.data?.date;

  return (
    <main className="mx-auto w-full max-w-6xl px-5 pt-8 pb-16 font-sans text-ink wrap-anywhere sm:px-8 sm:pt-12">
      <BackupBanner />
      <InvitationBanner />
      <MailHint />
      <BadgePermissionCard />
      <section className="grid items-center gap-10 md:grid-cols-[1.1fr_1fr] md:gap-14">
        <div>
          <p className="text-sm tracking-[0.2em] text-ink-soft">{dateLine(now)}</p>
          <h1 className="mt-4 font-serif text-4xl leading-tight font-medium sm:text-5xl">
            {user.displayName}，{greeting(new Date(now).getHours())}。
          </h1>
          {bound ? (
            <div className="mt-7">
              <HomeCountdown me={user.id} />
            </div>
          ) : (
            <p className="mt-5 text-lg leading-relaxed text-ink-soft">
              先写给自己，也可以邀请 TA 一起。
              <br />
              今天，也有想留给彼此的话吗？
            </p>
          )}
          {/* Below sm two equal halves, or one alone across; wider, side by side (D6). */}
          <div
            className={`mt-8 grid gap-3 sm:flex sm:flex-wrap ${unreadDate ? 'grid-cols-2' : 'grid-cols-1'}`}
          >
            <Button asChild className="h-12 min-w-0 px-3 text-base sm:px-6">
              <Link to={`/days/${localToday()}`} state={{ edit: true }}>
                <PenLine aria-hidden="true" />
                继续写今天
              </Link>
            </Button>
            {unreadDate && (
              <Button asChild variant="outline" className="h-12 min-w-0 px-3 text-base sm:px-6">
                <Link to="/days" state={{ feed: { date: unreadDate, offset: 0 } }}>
                  <BookOpen aria-hidden="true" />
                  {/* A long name shortens on a phone's half-row rather than leaving it. */}
                  <span className="truncate">读{partner.name}的新内容</span>
                </Link>
              </Button>
            )}
          </div>
        </div>
        {/* Wide, room above the arches for a visitor sitting on one (D9). */}
        <div className="mx-auto w-full max-w-md md:pt-6">
          <PairedWindows
            left={{
              tone: self.tone ?? 1,
              sky: dayPeriod(now, browserZone()),
              ...pokes.mine,
              poke: { label: '戳戳或摸摸自己的团子', onPoke: pokes.pokeSelf, onPet: pokes.petSelf },
              sill: sills.mine,
              visitor: visitors.mine,
            }}
            right={
              bound
                ? {
                    tone: partner.tone ?? 2,
                    sky: partnerZone ? dayPeriod(now, partnerZone) : null,
                    ...pokes.theirs,
                    mood: pokes.theirs.mood ?? (partnerAsleep ? 'asleep' : 'idle'),
                    poke: {
                      label: `戳戳或摸摸${partner.name}`,
                      onPoke: () => pokes.pokePartner(partner.name),
                      onPet: () => pokes.petPartner(partner.name),
                    },
                    sill: sills.theirs,
                    visitor: visitors.theirs,
                  }
                : { tone: partner.tone ?? 2, sky: null, empty: true }
            }
          />
          {/* What the partner sent during this visit, added up (window-mascots D5). */}
          <p role="status" className="mt-4 min-h-6 text-center text-sm text-ink-soft">
            {pokes.received &&
              `${partner.name} 在 ${timeOf(pokes.received.lastAt)} ${receivedText(pokes.received)}`}
          </p>
        </div>
      </section>

      <hr className="my-12 border-line" />

      <div className="grid gap-12 md:grid-cols-[1.15fr_1fr] md:gap-16">
        <RecentDays me={self} partner={partner} />
        <div className="space-y-10">
          <HomeClocks />
          {!bound && <PartnerCard userId={user.id} />}
        </div>
      </div>
    </main>
  );
}
