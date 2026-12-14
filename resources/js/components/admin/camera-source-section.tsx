import { DslrControls } from '@/components/admin/dslr-controls';
import { GhostButton } from '@/components/chapel/gold-button';
import { getCameraSource, setCameraSource, type CameraSource } from '@/lib/camera-source';
import { bridgeCommand, checkDslr, DslrError, type DslrCamera } from '@/lib/dslr';
import { cn } from '@/lib/utils';
import { useEffect, useState } from 'react';

const SOURCES: { value: CameraSource; label: string; description: string }[] = [
    { value: 'device', label: 'This device’s camera', description: 'The built-in camera, or a webcam' },
    { value: 'dslr', label: 'DSLR camera', description: 'Connected by USB to this Windows laptop' },
];

/** How often to look whether staff swapped the camera, e.g. a Canon for a Nikon. */
const CAMERA_WATCH_MS = 4000;

type Check = { state: 'idle' | 'checking' } | { state: 'ok'; text: string; camera: DslrCamera } | { state: 'error'; text: string };

const connected = (camera: DslrCamera): Check => ({ state: 'ok', text: `Connected: ${camera.name || 'DSLR'}`, camera });

/** Chooses the booth camera for this device only. Applies straight away, without Save settings. */
export function CameraSourceSection() {
    const [source, setSource] = useState<CameraSource>(getCameraSource);
    const [notSaved, setNotSaved] = useState(false);
    const [check, setCheck] = useState<Check>({ state: 'idle' });

    const choose = (next: CameraSource) => {
        setNotSaved(!setCameraSource(next));
        setSource(next);
        setCheck({ state: 'idle' });
    };

    const testConnection = async () => {
        setCheck({ state: 'checking' });
        setCheck(
            await checkDslr()
                .then(connected)
                .catch(
                    (caught): Check => ({ state: 'error', text: caught instanceof DslrError ? caught.message : 'The DSLR could not be checked.' }),
                ),
        );
    };

    // Coming back to this page with a DSLR already set up: show its settings without another tap.
    useEffect(() => {
        if (getCameraSource() === 'dslr') {
            void testConnection();
        }
    }, []);

    const watching = source === 'dslr' && (check.state === 'ok' || check.state === 'error');

    // A swapped camera shows up by itself, with its own settings. One slow answer (the bridge
    // is busy while a photo is taken) must not close the controls, so only a clear "no camera" does.
    useEffect(() => {
        if (!watching) {
            return;
        }

        let stopped = false;
        let timer = 0;

        const look = async () => {
            const next = await checkDslr()
                .then(connected)
                .catch((caught): Check | null =>
                    caught instanceof DslrError && caught.kind === 'no-camera' ? { state: 'error', text: caught.message } : null,
                );

            if (stopped) {
                return;
            }

            if (next) {
                setCheck(next);
            }

            timer = window.setTimeout(() => void look(), CAMERA_WATCH_MS);
        };

        timer = window.setTimeout(() => void look(), CAMERA_WATCH_MS);

        return () => {
            stopped = true;
            window.clearTimeout(timer);
        };
    }, [watching]);

    return (
        <>
            <div role="radiogroup" aria-label="Camera on this device" className="grid gap-3 sm:grid-cols-2">
                {SOURCES.map((option) => (
                    <label
                        key={option.value}
                        className={cn(
                            'has-focus-visible:ring-gold flex min-h-12 cursor-pointer flex-col gap-0.5 rounded-2xl border px-4 py-3 has-focus-visible:ring-2',
                            source === option.value ? 'border-gold bg-gold/15' : 'border-gold-light/25',
                        )}
                    >
                        <input
                            type="radio"
                            name="camera-source"
                            className="sr-only"
                            checked={source === option.value}
                            onChange={() => choose(option.value)}
                        />
                        <span className={source === option.value ? 'text-gold-light' : 'text-mist'}>{option.label}</span>
                        <span className="text-mist/65 text-sm">{option.description}</span>
                    </label>
                ))}
            </div>
            <p className="text-mist/55 text-xs">
                Only for this browser on this device, and it applies straight away. Guests’ phones keep using their own cameras.
            </p>
            {notSaved && (
                <p role="alert" className="text-sm text-[#f0b3aa]">
                    This browser is not keeping the choice. Leave private mode and choose again.
                </p>
            )}

            {source === 'dslr' && (
                <div className="flex flex-col gap-4">
                    <ol className="text-mist/80 flex list-decimal flex-col gap-2 pl-5 text-sm">
                        <li>
                            Install{' '}
                            <a
                                href="https://digicamcontrol.com"
                                target="_blank"
                                rel="noreferrer"
                                className="text-gold-light underline underline-offset-4"
                            >
                                digiCamControl
                            </a>{' '}
                            on this laptop. In its settings, turn on the web server (port 5513) and allow web server commands, then restart it.
                        </li>
                        <li>
                            Connect a Canon or Nikon by USB and set its image quality to JPEG only. To switch cameras later, unplug one and plug in
                            the other.
                        </li>
                        <li>
                            <a href="/dslr/dslr-bridge.ps1" download className="text-gold-light underline underline-offset-4">
                                Download the DSLR bridge
                            </a>{' '}
                            to your Downloads folder, then run this in PowerShell and keep the window open:
                            <code className="border-gold-light/30 bg-navy text-mist mt-2 block rounded-xl border p-3 text-xs break-all select-all">
                                {bridgeCommand(window.location.origin)}
                            </code>
                        </li>
                        <li>Test the connection. If the browser asks to reach devices on this network, allow it.</li>
                    </ol>
                    <div className="flex flex-wrap items-center gap-4">
                        <GhostButton type="button" onClick={() => void testConnection()} disabled={check.state === 'checking'}>
                            {check.state === 'checking' ? 'Checking…' : 'Test connection'}
                        </GhostButton>
                        {(check.state === 'ok' || check.state === 'error') && (
                            <p
                                role={check.state === 'error' ? 'alert' : 'status'}
                                className={cn('min-w-0 flex-1 text-sm', check.state === 'error' ? 'text-[#f0b3aa]' : 'text-gold-light')}
                            >
                                {check.text}
                            </p>
                        )}
                    </div>
                    {check.state === 'ok' && <DslrControls key={check.camera.id} />}
                    <p className="text-mist/55 text-xs">
                        Focus before guests arrive: the DSLR does not refocus for each photo. Virtual backdrops are off in DSLR mode, and boomerangs
                        use the live picture.
                    </p>
                </div>
            )}
        </>
    );
}
