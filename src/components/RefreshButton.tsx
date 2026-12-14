import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';

/**
 * Refresh, on every page (BJ, 14 Dec 2026: "i need a refresh button on the
 * app at all times"). A home-screen app has no browser reload button.
 *
 * It reloads the data in place, so an open job or a half-filled form stays
 * put. If a newer version of the app has been deployed since this one
 * loaded, it reloads the whole app instead; the page, the open job and the
 * Add Job form all come back, because they are kept in the address and in
 * storage.
 */
function currentBuild(): string | null {
  const el = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
  return el?.getAttribute('src') ?? null;
}

async function newerBuildIsLive(): Promise<boolean> {
  const mine = currentBuild();
  if (!mine) return false;
  try {
    const res = await fetch('/index.html', { cache: 'no-store' });
    if (!res.ok) return false;
    const html = await res.text();
    const live = html.match(/\/assets\/index-[^"']+\.js/)?.[0];
    return !!live && live !== mine;
  } catch {
    return false;
  }
}

export function RefreshButton() {
  const queryClient = useQueryClient();
  const [spinning, setSpinning] = useState(false);

  const refresh = async () => {
    if (spinning) return;
    setSpinning(true);
    try {
      if (await newerBuildIsLive()) {
        window.location.reload();
        return;
      }
      await queryClient.invalidateQueries();
    } finally {
      setSpinning(false);
    }
  };

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={refresh}
      disabled={spinning}
      aria-label="Refresh"
      title="Refresh"
      className="h-9 w-9"
    >
      <RefreshCw className={`h-5 w-5 ${spinning ? 'animate-spin' : ''}`} />
    </Button>
  );
}
