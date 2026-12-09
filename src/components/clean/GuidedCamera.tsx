// Persistent camera for the guided clean checklist.
//
// The old form used <input type="file" capture>, which opens the phone's camera
// app and CLOSES it after every single shot: 40 photos meant 40 open/close
// cycles. This keeps one live camera open and just swaps the prompt text, so a
// cleaner shoots the whole room without leaving the screen.
//
// Flow per photo (9 Dec 2026, BJ: "remove the use photo / retake"):
//   prompt on screen -> shutter -> photo saved, next prompt appears at once.
// A small thumbnail flashes in the corner so they know it took. A bad shot is
// fixed from the room's photo list, not by a confirm step on every photo.
//
// What you see is what you get: the preview is letterboxed (object-contain),
// never cropped, so the framing on screen is the framing in the photo. The old
// object-cover preview hid the edges, which made the camera feel "too close".
//
// 0.5x: real ultra-wide where the phone exposes it. Android Chrome does it via
// the track's zoom range going below 1. iPhone Safari lists the ultra-wide as
// its own camera ("Back Ultra Wide Camera"), so we switch to that device.
// If neither exists, "Phone camera" opens the phone's own camera app (with its
// own 0.5x) for that one shot, and the live camera carries on after.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Loader2, ImageOff, X, Smartphone, Check } from 'lucide-react';
import { captureFromVideo, compressFile } from '@/lib/imageCompress';

interface Props {
  /** What to photograph, shown large over the viewfinder. */
  prompt: string;
  /** e.g. "Kitchen · photo 3 of 10" */
  subtitle?: string;
  /** Removable item -> offer "Not in this property". */
  canRemove?: boolean;
  onCapture: (blob: Blob) => Promise<void> | void;
  onNotPresent?: () => void;
  onBack?: () => void;
  saving?: boolean;
  /**
   * Airbnb only: the admin's reference photos for this room. A small thumbnail
   * over the viewfinder the cleaner can open to see how the room should look.
   * Purely a glance: nothing to tap before shooting, nothing recorded.
   */
  reference?: {
    roomTitle: string;
    photos: { id: string; url: string; caption: string | null }[];
    onViewAll?: () => void;
  };
}

type Lens = 'main' | 'ultra';

export default function GuidedCamera({
  prompt, subtitle, canRemove, onCapture, onNotPresent, onBack, saving, reference,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const flashTimer = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [denied, setDenied] = useState(false);
  const [working, setWorking] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [refOpen, setRefOpen] = useState(false);
  // Zoom. Fixed stops rather than a pinch gesture: this is used in gloves,
  // one-handed, often against a wall, and a stop you can hit without looking
  // beats a gesture you have to aim. 2.5x is there because BJ asked for it.
  //
  // hardwareZoom is the track `zoom` constraint: real lens/sensor zoom, full
  // quality (Android Chrome). iOS Safari does NOT have it, so there we crop
  // the frame on capture and scale the preview to match.
  const [zoom, setZoom] = useState(1);
  const [hardwareZoom, setHardwareZoom] = useState<{ min: number; max: number } | null>(null);
  const [lens, setLens] = useState<Lens>('main');
  const [ultraWideId, setUltraWideId] = useState<string | null>(null);

  const open = useCallback(async (which: Lens, ultraId: string | null) => {
    setDenied(false);
    setReady(false);
    // iPhones only allow one camera stream at a time: stop before switching.
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          ...(which === 'ultra' && ultraId
            ? { deviceId: { exact: ultraId } }
            : { facingMode: { ideal: 'environment' } }),
          // 4:3, the shape the phone's own camera shoots. A 16:9 stream turned
          // upright is narrower than a normal photo, which reads as zoomed in.
          // Extra pixels also pay for digital zoom. `ideal` degrades on its own.
          width: { ideal: 4032 },
          height: { ideal: 3024 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      const track = stream.getVideoTracks()[0];
      const caps = (track?.getCapabilities?.() ?? {}) as { zoom?: { max?: number; min?: number } };
      if (which === 'main' && caps.zoom && typeof caps.zoom.max === 'number' && (caps.zoom.max > 1 || (caps.zoom.min ?? 1) < 1)) {
        setHardwareZoom({ min: Math.max(caps.zoom.min ?? 1, 0.5), max: Math.min(caps.zoom.max, 5) });
      } else {
        setHardwareZoom(null);
      }
      // Device labels are only readable once permission is granted, so look
      // for the ultra-wide after the first stream is up.
      if (ultraId === null) {
        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
        const uw = devices.find(d => d.kind === 'videoinput' && /ultra ?wide/i.test(d.label) && !/front/i.test(d.label));
        if (uw?.deviceId) setUltraWideId(uw.deviceId);
      }
      setLens(which);
      setZoom(which === 'ultra' ? 0.5 : 1);
      setReady(true);
    } catch {
      if (which === 'ultra') { void open('main', ultraId); return; } // ultra-wide refused: carry on with the main lens
      setDenied(true);
      setReady(false);
    }
  }, []);

  const start = useCallback(() => open('main', ultraWideId), [open, ultraWideId]);

  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia) { setDenied(true); return; }
    void open('main', null);
    return () => {
      streamRef.current?.getTracks().forEach(t => t.stop());
      streamRef.current = null;
      if (flashTimer.current) window.clearTimeout(flashTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Release the flash thumbnail's object URL when it changes/unmounts.
  useEffect(() => () => { if (flash) URL.revokeObjectURL(flash); }, [flash]);

  const canHalf = !!ultraWideId || (!!hardwareZoom && hardwareZoom.min <= 0.6);
  const stops = [...(canHalf ? [0.5] : []), 1, 1.5, 2, 2.5]
    .filter(z => z <= 1 || !hardwareZoom || z <= hardwareZoom.max);

  const applyZoom = useCallback(async (next: number) => {
    // 0.5x on an iPhone: a different physical camera.
    if (next < 1 && !hardwareZoom && ultraWideId) { if (lens !== 'ultra') await open('ultra', ultraWideId); return; }
    // Anything else on the ultra-wide: back to the main lens first.
    if (next >= 1 && lens === 'ultra') await open('main', ultraWideId);
    setZoom(next);
    if (!hardwareZoom) return;
    const track = streamRef.current?.getVideoTracks()[0];
    try {
      // `zoom` is real on Android Chrome but not in the TS DOM lib yet.
      await track?.applyConstraints({ advanced: [{ zoom: next }] } as unknown as MediaTrackConstraints);
    } catch {
      // Advertised zoom and then refused it: fall back to cropping.
      setHardwareZoom(null);
    }
  }, [hardwareZoom, ultraWideId, lens, open]);

  const send = async (blob: Blob) => {
    // Brief "got it" thumbnail; the next prompt is already on screen.
    setFlash(URL.createObjectURL(blob));
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 900);
    await onCapture(blob);
  };

  const shoot = async () => {
    if (!videoRef.current || working || saving) return;
    setWorking(true);
    try {
      // Hardware zoom and the ultra-wide are already in the frame: no crop.
      const crop = hardwareZoom || lens === 'ultra' ? 1 : zoom;
      const blob = await captureFromVideo(videoRef.current, crop);
      await send(blob);
    } catch {
      /* ignore: let them try again */
    } finally {
      setWorking(false);
    }
  };

  const fromFile = async (file?: File) => {
    if (!file) return;
    setWorking(true);
    try {
      await send(await compressFile(file));
    } finally {
      setWorking(false);
      // Opening the phone's camera can kill the live stream on iPhone.
      const track = streamRef.current?.getVideoTracks()[0];
      if (!denied && (!track || track.readyState !== 'live')) void open(lens, ultraWideId);
    }
  };

  const busy = working || saving;
  // Phone held sideways: header shrinks and floats, controls move to the side,
  // so the viewfinder keeps the whole screen height. Height cap keeps tablets
  // and desktops on the normal layout.
  const nativeInput = (
    <input type="file" accept="image/*" capture="environment" className="hidden"
      onChange={e => { void fromFile(e.target.files?.[0]); e.target.value = ''; }} />
  );

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black [@media(orientation:landscape)_and_(max-height:560px)]:flex-row">
      {/* Prompt: the whole point, they always know what to shoot */}
      <div className="shrink-0 px-5 pt-[max(14px,env(safe-area-inset-top))] pb-3 [@media(orientation:landscape)_and_(max-height:560px)]:absolute [@media(orientation:landscape)_and_(max-height:560px)]:inset-x-0 [@media(orientation:landscape)_and_(max-height:560px)]:top-0 [@media(orientation:landscape)_and_(max-height:560px)]:z-20 [@media(orientation:landscape)_and_(max-height:560px)]:pr-32 [@media(orientation:landscape)_and_(max-height:560px)]:pt-2 [@media(orientation:landscape)_and_(max-height:560px)]:pb-6 [@media(orientation:landscape)_and_(max-height:560px)]:pl-[max(16px,env(safe-area-inset-left))]"
        style={{ background: 'linear-gradient(180deg, rgba(0,0,0,0.85), rgba(0,0,0,0.0))' }}>
        <div className="flex items-start gap-3">
          {onBack && (
            <button onClick={onBack} className="mt-0.5 shrink-0 text-white/70" aria-label="Back">
              <X className="w-5 h-5" />
            </button>
          )}
          <div className="min-w-0">
            {subtitle && (
              <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#45C2C8]">{subtitle}</p>
            )}
            <p className="text-white text-[19px] font-extrabold leading-snug mt-0.5 [@media(orientation:landscape)_and_(max-height:560px)]:text-[15px] [@media(orientation:landscape)_and_(max-height:560px)]:leading-tight">{prompt}</p>
          </div>
        </div>
      </div>

      {/* Viewfinder */}
      <div className="relative flex-1 min-h-0 min-w-0 overflow-hidden bg-black">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className="absolute inset-0 h-full w-full object-contain"
          style={{
            display: denied ? 'none' : 'block',
            // Only scale the preview when we are cropping on capture. Hardware
            // zoom and the ultra-wide are already in the frame.
            transform: hardwareZoom || lens === 'ultra' ? undefined : `scale(${zoom})`,
            transformOrigin: 'center',
          }}
        />

        {/* "Got it": the last shot, shrinking into the corner. */}
        {flash && (
          <div className="pointer-events-none absolute bottom-16 right-3 z-20 overflow-hidden rounded-xl border-2 border-white shadow-lg">
            <img src={flash} alt="" className="h-20 w-16 object-cover" />
            <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 bg-[#45C2C8] py-0.5 text-[10px] font-extrabold text-black">
              <Check className="h-3 w-3" /> Saved
            </span>
          </div>
        )}

        {!denied && ready && stops.length > 1 && (
          <div className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 flex items-center gap-1 rounded-full bg-black/60 p-1 backdrop-blur">
            {stops.map((z) => (
              <button
                key={z}
                onClick={() => void applyZoom(z)}
                className={`min-w-[44px] rounded-full px-3 py-1.5 text-xs font-extrabold transition ${
                  zoom === z ? 'bg-white text-black' : 'text-white/80'
                }`}
                aria-label={`Zoom ${z} times`}
                aria-pressed={zoom === z}
              >
                {z === 0.5 ? '.5x' : `${z}x`}
              </button>
            ))}
          </div>
        )}

        {reference && reference.photos.length > 0 && (
          refOpen ? (
            <div className="absolute inset-x-3 top-3 z-10 rounded-2xl bg-black/85 p-3 backdrop-blur">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-extrabold uppercase tracking-[0.12em] text-[#45C2C8]">How it should look</p>
                  <p className="mt-0.5 text-sm font-bold text-white">{reference.roomTitle}</p>
                </div>
                <button onClick={() => setRefOpen(false)} className="shrink-0 rounded-full p-1 text-white/70" aria-label="Close reference">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="mt-2 flex gap-2 overflow-x-auto">
                {reference.photos.map(p => (
                  <img key={p.id} src={p.url} alt={p.caption || reference.roomTitle}
                    className="h-24 w-32 shrink-0 rounded-lg object-cover" />
                ))}
              </div>
              {reference.photos.find(p => p.caption)?.caption && (
                <p className="mt-2 text-xs text-white/80">{reference.photos.find(p => p.caption)?.caption}</p>
              )}
              {reference.onViewAll && (
                <button onClick={reference.onViewAll}
                  className="mt-3 h-10 w-full rounded-xl border border-white/25 text-sm font-bold text-white">
                  See bigger
                </button>
              )}
            </div>
          ) : (
            <button onClick={() => setRefOpen(true)}
              className="absolute left-3 top-3 z-10 flex [@media(orientation:landscape)_and_(max-height:560px)]:top-auto [@media(orientation:landscape)_and_(max-height:560px)]:bottom-3 items-center gap-2 rounded-xl bg-black/70 p-1 pr-3"
              aria-label="Show how this room should look">
              <img src={reference.photos[0].url} alt="" className="h-11 w-11 rounded-lg object-cover" />
              <span className="text-xs font-bold text-[#45C2C8]">How it should look</span>
            </button>
          )
        )}

        {!ready && !denied && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Loader2 className="w-7 h-7 animate-spin text-white/70" />
          </div>
        )}

        {denied && (
          <div className="absolute inset-0 flex flex-col items-center justify-center px-8 text-center">
            <ImageOff className="w-10 h-10 text-white/50 mb-4" />
            <p className="text-white font-bold text-base">Camera not available</p>
            <p className="text-white/60 text-sm mt-1.5 leading-relaxed">
              Allow camera access for the fast flow, or take this photo with your normal camera.
            </p>
            <button onClick={start}
              className="mt-5 rounded-xl bg-[#45C2C8] px-5 py-3 text-sm font-extrabold text-black">
              Enable camera
            </button>
            <label className="mt-3 text-sm font-bold text-white/80 underline">
              Use my normal camera instead
              {nativeInput}
            </label>
          </div>
        )}

      </div>

      {/* Controls: under the viewfinder, or down the side when held sideways */}
      <div className="shrink-0 px-5 pb-[max(18px,env(safe-area-inset-bottom))] pt-4 [@media(orientation:landscape)_and_(max-height:560px)]:w-32 [@media(orientation:landscape)_and_(max-height:560px)]:px-2 [@media(orientation:landscape)_and_(max-height:560px)]:py-3 [@media(orientation:landscape)_and_(max-height:560px)]:pr-[max(8px,env(safe-area-inset-right))] [@media(orientation:landscape)_and_(max-height:560px)]:flex [@media(orientation:landscape)_and_(max-height:560px)]:items-center"
        style={{ background: 'rgba(0,0,0,0.9)' }}>
        <div className="flex w-full items-center justify-between gap-4 [@media(orientation:landscape)_and_(max-height:560px)]:h-full [@media(orientation:landscape)_and_(max-height:560px)]:flex-col [@media(orientation:landscape)_and_(max-height:560px)]:justify-between [@media(orientation:landscape)_and_(max-height:560px)]:gap-2">
          <div className="w-24 [@media(orientation:landscape)_and_(max-height:560px)]:w-full [@media(orientation:landscape)_and_(max-height:560px)]:text-center">
            {canRemove && onNotPresent && (
              <button onClick={onNotPresent} disabled={busy}
                className="text-left text-xs font-bold leading-tight text-white/70 underline [@media(orientation:landscape)_and_(max-height:560px)]:text-center">
                Not in this property
              </button>
            )}
          </div>
          <button onClick={shoot} disabled={!ready || busy} aria-label="Take photo"
            className="flex h-[74px] w-[74px] shrink-0 items-center justify-center rounded-full bg-white active:scale-95 disabled:opacity-40">
            {busy
              ? <Loader2 className="w-7 h-7 animate-spin text-black" />
              : <Camera className="w-8 h-8 text-black" />}
          </button>
          <div className="flex w-24 justify-end [@media(orientation:landscape)_and_(max-height:560px)]:w-full [@media(orientation:landscape)_and_(max-height:560px)]:justify-center">
            {!denied && (
              <label className="flex cursor-pointer flex-col items-center gap-0.5 text-[11px] font-bold leading-tight text-white/70">
                <Smartphone className="h-5 w-5" />
                Phone camera
                {nativeInput}
              </label>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
