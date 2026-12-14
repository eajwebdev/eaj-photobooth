import { GhostButton } from '@/components/chapel/gold-button';
import { changeDslrSetting, DslrError, fetchDslrSettings, openDslr, type DslrSession, type DslrSetting } from '@/lib/dslr';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

const LABELS: Record<string, string> = {
    mode: 'Mode',
    iso: 'ISO',
    shutterspeed: 'Shutter speed',
    aperture: 'Aperture',
    exposurecompensation: 'Exposure compensation',
    whitebalance: 'White balance',
    focusmode: 'Focus mode',
    compressionsetting: 'Image quality',
};

type Busy = 'loading' | 'changing' | 'starting' | 'photo' | null;

/** Changes the connected DSLR's own settings, with a live preview and a test photo to judge them by. */
export function DslrControls() {
    const id = useId();
    const [settings, setSettings] = useState<DslrSetting[]>([]);
    const [busy, setBusy] = useState<Busy>('loading');
    const [error, setError] = useState<string | null>(null);
    const [live, setLive] = useState(false);
    const [photoUrl, setPhotoUrl] = useState<string | null>(null);
    const session = useRef<DslrSession | null>(null);
    const video = useRef<HTMLVideoElement>(null);
    const mounted = useRef(true);

    const run = useCallback(async (kind: Exclude<Busy, null>, work: () => Promise<void>) => {
        setBusy(kind);
        setError(null);

        try {
            await work();
        } catch (caught) {
            setError(caught instanceof DslrError ? caught.message : 'The DSLR did not answer. Try again.');
        } finally {
            setBusy(null);
        }
    }, []);

    const refresh = useCallback(() => run('loading', async () => setSettings(await fetchDslrSettings())), [run]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    useEffect(() => {
        mounted.current = true;

        return () => {
            mounted.current = false;
            session.current?.stop();
            session.current = null;
        };
    }, []);

    useEffect(() => {
        if (live && video.current && session.current) {
            video.current.srcObject = session.current.stream;
            void video.current.play().catch(() => undefined);
        }
    }, [live]);

    useEffect(
        () => () => {
            if (photoUrl) {
                URL.revokeObjectURL(photoUrl);
            }
        },
        [photoUrl],
    );

    const startPreview = () =>
        run('starting', async () => {
            const opened = await openDslr((lost) => {
                session.current = null;

                if (mounted.current) {
                    setLive(false);
                    setError(lost.message);
                }
            });

            if (!mounted.current) {
                opened.stop();

                return;
            }

            session.current = opened;
            setLive(true);
        });

    const stopPreview = () => {
        session.current?.stop();
        session.current = null;
        setLive(false);
    };

    const takeTestPhoto = () =>
        run('photo', async () => {
            if (session.current) {
                setPhotoUrl(URL.createObjectURL(await session.current.takePhoto()));
            }
        });

    return (
        <div className="border-gold-light/20 flex flex-col gap-4 rounded-2xl border p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-gold-light text-lg">DSLR settings</h3>
                <GhostButton type="button" onClick={() => void refresh()} disabled={busy !== null}>
                    {busy === 'loading' ? 'Reading…' : 'Read from camera'}
                </GhostButton>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
                {settings.map((setting) => (
                    <div key={setting.name} className="flex flex-col gap-1.5">
                        <label htmlFor={`${id}-${setting.name}`} className="text-mist/80 text-sm">
                            {LABELS[setting.name] ?? setting.name}
                        </label>
                        <select
                            id={`${id}-${setting.name}`}
                            className="border-gold-light/30 bg-navy text-mist focus:border-gold h-12 w-full rounded-2xl border px-4 focus:outline-none disabled:opacity-45"
                            value={setting.value}
                            disabled={busy !== null || setting.options.length < 2}
                            onChange={(event) => {
                                const { value } = event.target;
                                void run('changing', async () => setSettings(await changeDslrSetting(setting.name, value)));
                            }}
                        >
                            {!setting.options.includes(setting.value) && <option value={setting.value}>{setting.value}</option>}
                            {setting.options.map((option) => (
                                <option key={option} value={option}>
                                    {option}
                                </option>
                            ))}
                        </select>
                    </div>
                ))}
            </div>
            {busy === null && settings.length === 0 && !error && (
                <p className="text-mist/70 text-sm">This camera does not share its settings. Change them on the camera itself.</p>
            )}
            <p role="status" className="text-mist/55 text-xs">
                {busy === 'changing'
                    ? 'Changing the camera…'
                    : 'Changes go to the camera straight away. A greyed-out setting is fixed by the camera’s mode dial or lens; M (manual) allows the most.'}
            </p>

            <div className="flex flex-wrap gap-3">
                <GhostButton type="button" onClick={() => (live ? stopPreview() : void startPreview())} disabled={busy !== null}>
                    {busy === 'starting' ? 'Starting…' : live ? 'Stop preview' : 'Start live preview'}
                </GhostButton>
                {live && (
                    <GhostButton type="button" onClick={() => void takeTestPhoto()} disabled={busy !== null}>
                        {busy === 'photo' ? 'Taking photo…' : 'Take a test photo'}
                    </GhostButton>
                )}
            </div>
            {error && (
                <p role="alert" className="text-sm text-[#f0b3aa]">
                    {error}
                </p>
            )}

            {(live || photoUrl) && (
                <div className="grid gap-3 sm:grid-cols-2">
                    {live && (
                        <figure className="flex flex-col gap-1.5">
                            <video ref={video} muted playsInline className="bg-navy w-full rounded-xl" />
                            <figcaption className="text-mist/55 text-xs">Live preview</figcaption>
                        </figure>
                    )}
                    {photoUrl && (
                        <figure className="flex flex-col gap-1.5">
                            <img src={photoUrl} alt="Test photo from the DSLR" className="w-full rounded-xl" />
                            <figcaption className="text-mist/55 text-xs">
                                Test photo, not added to the gallery. Judge brightness and flash here.
                            </figcaption>
                        </figure>
                    )}
                </div>
            )}
        </div>
    );
}
