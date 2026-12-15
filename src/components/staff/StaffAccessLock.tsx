import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Loader2, Lock, Unlock } from 'lucide-react';
import { toast } from 'sonner';
import { edgeErrorMessage } from '@/lib/edgeError';

type AccessStatus = { locked: boolean; upcoming_jobs: number };

async function callAccess(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('invite-staff', { body });
  if (error) throw new Error(await edgeErrorMessage(error));
  if (data?.error) throw new Error(data.error);
  return data;
}

/**
 * Lock a staff member out of the app in one tap, or let them back in.
 * Keeps every record. Admin only (the edge function checks too).
 */
export function StaffAccessLock({ staffId, staffName }: { staffId: string; staffName: string }) {
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState<'lock' | 'restore' | null>(null);

  const { data: status, isLoading } = useQuery({
    queryKey: ['staff-access-status', staffId],
    queryFn: () => callAccess({ action: 'access_status', user_id: staffId }) as Promise<AccessStatus>,
  });

  const mutation = useMutation({
    mutationFn: (kind: 'lock' | 'restore') =>
      callAccess({ action: kind === 'lock' ? 'lock_access' : 'restore_access', user_id: staffId }),
    onSuccess: (data: any, kind) => {
      if (kind === 'lock') {
        const jobs = Number(data?.upcoming_jobs) || 0;
        toast.success(
          jobs > 0
            ? `${staffName} is locked out. They are still on ${jobs} upcoming job${jobs === 1 ? '' : 's'}, reassign them.`
            : `${staffName} is locked out.`,
          { duration: 12000 },
        );
      } else {
        toast.success(`${staffName} can log in again.`);
      }
      setConfirm(null);
      queryClient.invalidateQueries({ queryKey: ['staff-access-status', staffId] });
    },
    onError: (e: Error) => toast.error(e.message, { duration: 12000 }),
  });

  const locked = !!status?.locked;

  return (
    <>
      {isLoading ? (
        <Button size="sm" variant="outline" className="gap-1 rounded-xl" disabled>
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Access
        </Button>
      ) : locked ? (
        <>
          <Badge className="bg-destructive text-destructive-foreground self-center">Locked out</Badge>
          <Button size="sm" variant="outline" className="gap-1 rounded-xl"
            disabled={mutation.isPending} onClick={() => setConfirm('restore')}>
            <Unlock className="w-3.5 h-3.5" /> Restore Access
          </Button>
        </>
      ) : (
        <Button size="sm" variant="destructive" className="gap-1 rounded-xl"
          disabled={mutation.isPending} onClick={() => setConfirm('lock')}>
          <Lock className="w-3.5 h-3.5" /> Lock Out
        </Button>
      )}

      {locked && (status?.upcoming_jobs ?? 0) > 0 && (
        <p className="w-full text-xs text-destructive">
          Still on {status!.upcoming_jobs} upcoming job{status!.upcoming_jobs === 1 ? '' : 's'}. Reassign them.
        </p>
      )}

      <AlertDialog open={!!confirm} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === 'lock' ? `Lock out ${staffName}?` : `Restore access for ${staffName}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === 'lock'
                ? 'They are signed out on every device straight away and cannot log back in. Their roster link stops working. Their jobs, hours and pay records are all kept. You can restore access later.'
                : 'They will be able to log in again with a login code. Their old roster link stays off, so send them a new one if they need it.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={confirm === 'lock' ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : undefined}
              disabled={mutation.isPending}
              onClick={(e) => { e.preventDefault(); if (confirm) mutation.mutate(confirm); }}
            >
              {mutation.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
              {confirm === 'lock' ? 'Lock Out' : 'Restore Access'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
