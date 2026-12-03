import { ExportButton } from '@/components/admin/export-button';
import { FramesPanel } from '@/components/admin/frames-panel';
import { OverviewPanel } from '@/components/admin/overview-panel';
import { PartyPanel } from '@/components/admin/party-panel';
import { PhotosPanel } from '@/components/admin/photos-panel';
import { SettingsPanel } from '@/components/admin/settings-panel';
import { GhostButton } from '@/components/chapel/gold-button';
import { Monogram } from '@/components/chapel/monogram';
import { PinPad } from '@/components/chapel/pin-pad';
import { RoyalBackground } from '@/components/chapel/royal-background';
import { StationSheet } from '@/components/chapel/station-sheet';
import { ApiError } from '@/lib/api';
import { pinFetch, storedPin, storePin } from '@/lib/pin-api';
import { getStation } from '@/lib/station';
import { cn } from '@/lib/utils';
import type { SharedData } from '@/types';
import { Head, Link, router, usePage } from '@inertiajs/react';
import { House, LockKeyhole } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

type Tab = 'overview' | 'photos' | 'frames' | 'party' | 'settings' | 'export';

const TABS: { value: Tab; label: string }[] = [
    { value: 'overview', label: 'Overview' },
    { value: 'photos', label: 'Photos' },
    { value: 'frames', label: 'Frames' },
    { value: 'party', label: 'Party' },
    { value: 'settings', label: 'Settings' },
    { value: 'export', label: 'Export' },
];

/** The staff control room, behind the admin PIN or the administrator login at /login. */
export default function AdminControlRoom() {
    const { auth } = usePage<SharedData>().props;
    const signedInAsAdmin = auth.user?.is_admin === true;
    const [unlocked, setUnlocked] = useState<boolean | null>(signedInAsAdmin ? true : null);
    const [tab, setTab] = useState<Tab>('overview');
    const [station, setStationName] = useState<string | null>(null);
    const [renaming, setRenaming] = useState(false);
    const tabsRef = useRef<HTMLElement>(null);

    // On a narrow screen the chosen section scrolls fully into view.
    useEffect(() => {
        tabsRef.current
            ?.querySelector<HTMLElement>(`[data-tab="${tab}"]`)
            ?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
    }, [tab]);

    // A PIN entered earlier in this tab is checked again silently.
    useEffect(() => {
        setStationName(getStation());

        if (signedInAsAdmin) {
            return;
        }

        if (!storedPin('admin')) {
            setUnlocked(false);

            return;
        }

        pinFetch('admin', '/session', { method: 'POST' })
            .then(() => setUnlocked(true))
            .catch(() => {
                storePin('admin', null);
                setUnlocked(false);
            });
    }, [signedInAsAdmin]);

    const lock = useCallback(() => {
        storePin('admin', null);
        setUnlocked(false);
    }, []);

    // Signed in with the administrator account: Lock signs out, so the next person needs the password or PIN.
    const signOut = useCallback(() => {
        storePin('admin', null);
        router.post(route('logout'));
    }, []);

    const checkPin = useCallback(async (pin: string): Promise<string | null> => {
        storePin('admin', pin);

        try {
            await pinFetch('admin', '/session', { method: 'POST' });
            setUnlocked(true);

            return null;
        } catch (error) {
            storePin('admin', null);

            return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
        }
    }, []);

    if (unlocked !== true) {
        return (
            <RoyalBackground className="short:py-4 flex items-center justify-center px-4 py-10">
                <Head title="Control room" />
                {unlocked === false && (
                    <div className="short:gap-2 flex w-full flex-col items-center gap-8">
                        <div className="short:hidden w-20">
                            <Monogram />
                        </div>
                        <PinPad title="Staff only" hint="Enter the admin PIN to open the control room." onSubmit={checkPin} />
                        <div className="flex flex-wrap items-center justify-center gap-x-6">
                            <Link href={route('login')} className="text-gold-light inline-flex min-h-12 items-center text-sm underline underline-offset-4">
                                Sign in with username
                            </Link>
                            <Link href="/" className="text-mist/70 inline-flex min-h-12 items-center text-sm underline underline-offset-4">
                                Back to the welcome screen
                            </Link>
                        </div>
                    </div>
                )}
            </RoyalBackground>
        );
    }

    return (
        <RoyalBackground className="pb-16">
            <Head title="Control room" />
            {/*
              Phones and tablets: a slim top row (name, welcome screen, lock) and the sections in their own
              full-width row below, so every section can be reached. Desktops: all on one row.
            */}
            <header className="frosted sticky top-0 z-30 border-x-0 border-t-0">
                <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 px-4 pt-2 sm:px-6 lg:flex-nowrap lg:py-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3 lg:flex-none">
                        <div className="w-8 shrink-0 sm:w-9">
                            <Monogram />
                        </div>
                        <h1 className="font-display text-gold-light truncate text-xl italic sm:text-2xl">Control room</h1>
                    </div>
                    <nav
                        ref={tabsRef}
                        role="tablist"
                        aria-label="Sections"
                        className="order-last -mx-4 flex w-[calc(100%+2rem)] gap-1 overflow-x-auto px-4 py-2 [mask-image:linear-gradient(90deg,transparent,#000_1rem,#000_calc(100%-1rem),transparent)] [scrollbar-width:none] sm:-mx-6 sm:w-[calc(100%+3rem)] sm:px-6 lg:order-none lg:mx-0 lg:w-auto lg:flex-1 lg:px-1 lg:py-0 lg:[mask-image:none]"
                    >
                        {TABS.map((item) => (
                            <button
                                key={item.value}
                                type="button"
                                role="tab"
                                data-tab={item.value}
                                aria-selected={tab === item.value}
                                onClick={() => setTab(item.value)}
                                className={cn(
                                    'min-h-11 shrink-0 rounded-full px-4 text-[0.95rem] transition-colors duration-200',
                                    tab === item.value ? 'bg-gold-light/15 text-gold-light ring-gold/70 ring-1' : 'text-mist/75 hover:text-mist',
                                )}
                            >
                                {item.label}
                            </button>
                        ))}
                    </nav>
                    <div className="flex shrink-0 items-center gap-1 text-sm sm:gap-2">
                        <button
                            type="button"
                            onClick={() => setRenaming(true)}
                            className="text-mist/75 hidden min-h-11 max-w-48 truncate px-2 underline underline-offset-4 sm:inline-block"
                        >
                            {station ? `This booth: ${station}` : 'Name this booth'}
                        </button>
                        <Link
                            href="/"
                            aria-label="Welcome screen"
                            className="text-mist/75 hover:text-mist inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-2 underline-offset-4 sm:underline"
                        >
                            <House className="size-5 sm:hidden" strokeWidth={1.5} aria-hidden="true" />
                            <span className="hidden sm:inline">Welcome screen</span>
                        </Link>
                        <GhostButton type="button" onClick={signedInAsAdmin ? signOut : lock} className="min-h-11 gap-1.5 px-4 text-sm">
                            <LockKeyhole className="size-4" strokeWidth={1.75} aria-hidden="true" />
                            {signedInAsAdmin ? 'Sign out' : 'Lock'}
                        </GhostButton>
                    </div>
                </div>
            </header>

            <main className="mx-auto max-w-7xl px-4 pt-6 sm:px-6 sm:pt-8">
                {tab === 'overview' && <OverviewPanel onLocked={lock} station={station} onRenameStation={() => setRenaming(true)} />}
                {tab === 'photos' && <PhotosPanel onLocked={lock} />}
                {tab === 'frames' && <FramesPanel onLocked={lock} />}
                {tab === 'party' && <PartyPanel onLocked={lock} />}
                {tab === 'settings' && <SettingsPanel onLocked={lock} />}
                {tab === 'export' && (
                    <div className="flex max-w-2xl flex-col gap-10">
                        <section className="flex flex-col gap-3">
                            <h2 className="font-display text-gold-light text-2xl italic">Everything, in one ZIP</h2>
                            <p className="text-mist/75">
                                Every collage and boomerang in full quality, the raw photos behind each collage, the guestbook signatures, and a
                                spreadsheet (CSV) of names, wishes and album codes.
                            </p>
                            <ExportButton pinKind="admin" kind="archive" label="Prepare the archive" readyLabel="Download the archive" primary />
                        </section>
                        <section className="flex flex-col gap-3">
                            <h2 className="font-display text-gold-light text-2xl italic">Guestbook PDF</h2>
                            <p className="text-mist/75">
                                An A4 book: a cover, one page per guest with their photo, wish and signature, and the totals.
                            </p>
                            <ExportButton pinKind="admin" kind="guestbook" label="Prepare the guestbook" readyLabel="Download the guestbook PDF" />
                        </section>
                    </div>
                )}
            </main>

            <StationSheet
                open={renaming}
                current={station}
                onSaved={(name) => {
                    setStationName(name);
                    setRenaming(false);
                }}
                onCancel={() => setRenaming(false)}
            />
        </RoyalBackground>
    );
}
