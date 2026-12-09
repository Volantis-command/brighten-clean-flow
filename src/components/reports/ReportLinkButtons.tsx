import { Copy, ExternalLink, Share2 } from 'lucide-react';
import { toast } from 'sonner';

// Every job has a report_token from the moment it is created, and /report/:token
// opens without a login (photos tap to enlarge). This gives admins a one-tap way
// to hand that link to a client. Always the live domain, even from a preview build.
const REPORT_ORIGIN = 'https://app.brightly.cleaning';

export function reportUrl(token: string): string {
  return `${REPORT_ORIGIN}/report/${token}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function ReportLinkButtons({ token, propertyName, compact = false }: { token: string | null | undefined; propertyName?: string | null; compact?: boolean }) {
  if (!token) return null;
  const url = reportUrl(token);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleCopy = async () => {
    if (await copyText(url)) toast.success('Report link copied');
    else window.prompt('Copy this link', url);
  };

  const handleShare = async () => {
    try {
      await navigator.share({ title: propertyName ? `${propertyName} clean report` : 'Clean report', url });
    } catch {
      // Closing the share sheet throws; nothing to do.
    }
  };

  const btn = compact
    ? 'flex items-center justify-center gap-1.5 rounded-lg border border-border bg-muted/40 px-3 py-1.5 text-xs font-bold text-foreground transition-colors hover:bg-muted'
    : 'flex flex-1 items-center justify-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm font-bold text-foreground transition-colors hover:bg-muted';

  const buttons = (
    <>
      <button type="button" onClick={handleCopy} className={btn}>
        <Copy className="h-4 w-4 shrink-0" />
        Copy link
      </button>
      {canShare && (
        <button type="button" onClick={handleShare} className={btn}>
          <Share2 className="h-4 w-4 shrink-0" />
          Share
        </button>
      )}
      <a href={url} target="_blank" rel="noreferrer" className={btn}>
        <ExternalLink className="h-4 w-4 shrink-0" />
        Open
      </a>
    </>
  );

  if (compact) return <div className="flex shrink-0 gap-2">{buttons}</div>;

  return (
    <div className="space-y-2">
      <label className="text-xs font-bold text-muted-foreground uppercase">Clean report</label>
      <div className="flex gap-2">{buttons}
      </div>
    </div>
  );
}
