import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * Per client: email the clean report link the moment a clean is completed.
 * The email-clean-report function reads these two fields. Off by default.
 */
export function ReportEmailSetting({ profile, onSaved }: { profile: any; onSaved?: () => void }) {
  const [on, setOn] = useState<boolean>(!!profile?.email_clean_reports);
  const [address, setAddress] = useState<string>(profile?.report_email || '');
  const [saving, setSaving] = useState(false);
  const [lastSend, setLastSend] = useState<{ status: string; created_at: string; error: string | null } | null>(null);

  useEffect(() => {
    setOn(!!profile?.email_clean_reports);
    setAddress(profile?.report_email || '');
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!profile?.id) return;
    (supabase.from('clean_report_emails' as any) as any)
      .select('status, created_at, error')
      .eq('client_id', profile.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .then(({ data }: any) => setLastSend(data?.[0] ?? null));
  }, [profile?.id]);

  const fallback = profile?.email || '';
  const goesTo = address.trim() || fallback;

  const save = async (patch: Record<string, unknown>, msg: string) => {
    setSaving(true);
    const { error } = await supabase.from('profiles').update(patch as any).eq('id', profile.id);
    setSaving(false);
    if (error) { toast.error(`Could not save: ${error.message}`); return false; }
    toast.success(msg);
    onSaved?.();
    return true;
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-foreground">Email clean reports</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            The report link is emailed to this client as soon as each clean is completed.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          disabled={saving}
          onClick={async () => {
            const next = !on;
            if (next && !goesTo) { toast.error('Add an email address first'); return; }
            setOn(next);
            const ok = await save({ email_clean_reports: next }, next ? `Reports will email to ${goesTo}` : 'Report emails off');
            if (!ok) setOn(!next);
          }}
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none ${on ? 'bg-primary' : 'bg-muted'}`}
        >
          <span className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-lg transition-transform ${on ? 'translate-x-5' : 'translate-x-0'}`} />
        </button>
      </div>
      {on && (
        <div className="space-y-1">
          <div className="flex gap-2">
            <Input
              type="email"
              value={address}
              placeholder={fallback || 'client@example.com'}
              onChange={(e) => setAddress(e.target.value)}
              className="h-10"
            />
            <Button
              variant="outline"
              disabled={saving || (address.trim() || null) === (profile?.report_email || null)}
              onClick={async () => {
                const v = address.trim();
                if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { toast.error('That email address does not look right'); return; }
                if (!v && !fallback) { toast.error('Add an email address'); return; }
                await save({ report_email: v || null }, `Reports go to ${v || fallback}`);
              }}
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Save'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {address.trim() ? 'Sends to this address.' : fallback ? `Blank sends to their account email (${fallback}).` : 'No email on file. Add one.'}
          </p>
          {lastSend && (
            <p className={`text-xs ${lastSend.status === 'sent' ? 'text-muted-foreground' : 'text-amber-600'}`}>
              Last report email: {lastSend.status === 'sent' ? 'sent' : `not sent (${lastSend.error || 'error'})`}, {new Date(lastSend.created_at).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
