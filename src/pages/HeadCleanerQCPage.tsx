import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useNavigate } from 'react-router-dom';
import { ClipboardCheck, Loader2, ChevronRight, MapPin, Calendar } from 'lucide-react';
import { format } from 'date-fns';
import { jobCleanerIds } from '@/lib/jobCleaners';

type CompletedJob = {
  id: string;
  scheduled_date: string | null;
  scheduled_time: string | null;
  status: string;
  cleaner_1_id: string | null;
  cleaner_2_id: string | null;
  cleaner_3_id: string | null;
  cleaner_4_id: string | null;
  properties?: { property_name: string | null; address: string | null } | null;
  qc_assignee_id?: string | null;
  qc_status?: 'pending' | 'audited';
  cleaner_names?: string[];
  checker_name?: string | null;
};

export default function HeadCleanerQCPage() {
  const navigate = useNavigate();

  const { data: jobs = [], isLoading } = useQuery({
    queryKey: ['head-cleaner-qc-jobs'],
    queryFn: async () => {
      // QC is opt-in (23 Dec 2026). This used to list the last 40 completed
      // cleans with no audit, so the list was every clean and meant nothing.
      // Now a clean is here only when an admin picked someone to QC it from the
      // job panel on the calendar.
      const { data: completed, error } = await supabase
        .from('jobs')
        .select(
          'id, scheduled_date, scheduled_time, status, qc_assignee_id, cleaner_1_id, cleaner_2_id, cleaner_3_id, cleaner_4_id, properties(property_name, address)'
        )
        .not('qc_assignee_id', 'is', null)
        .neq('status', 'cancelled')
        .order('scheduled_date', { ascending: true })
        .limit(200);
      if (error) throw error;

      const jobIds = (completed ?? []).map((j: any) => j.id);
      if (!jobIds.length) return [];

      // Find which jobs already have audits
      const { data: existingAudits } = await supabase
        .from('qc_audits')
        .select('job_id')
        .in('job_id', jobIds);

      const auditedSet = new Set((existingAudits ?? []).map((a: any) => a.job_id));

      // Fetch cleaner names
      const cleanerIds = new Set<string>();
      (completed ?? []).forEach((j: any) => {
        jobCleanerIds(j).forEach((id) => cleanerIds.add(id));
        if (j.qc_assignee_id) cleanerIds.add(j.qc_assignee_id);
      });

      const profileMap: Record<string, string> = {};
      if (cleanerIds.size > 0) {
        const { data: profiles } = await supabase
          .from('profiles')
          .select('id, full_name')
          .in('id', Array.from(cleanerIds));
        (profiles ?? []).forEach((p: any) => {
          profileMap[p.id] = p.full_name || 'Unknown';
        });
      }

      return (completed ?? []).map((j: any) => ({
        ...j,
        qc_status: auditedSet.has(j.id) ? 'audited' : 'pending',
        cleaner_names: jobCleanerIds(j)
          .map((id: string) => profileMap[id] || 'Unknown'),
        checker_name: j.qc_assignee_id ? profileMap[j.qc_assignee_id] || null : null,
      })) as CompletedJob[];
    },
  });

  const pending = jobs.filter((j) => j.qc_status === 'pending');
  const audited = jobs.filter((j) => j.qc_status === 'audited').reverse();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-2xl mx-auto pb-12">
      <div>
        <h1 className="text-2xl font-extrabold text-foreground flex items-center gap-2">
          <ClipboardCheck className="h-6 w-6 text-primary" /> Quality Control
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Cleans picked for a quality check. To add one, open the clean on the Schedule and choose who will QC it.
        </p>
      </div>

      <div>
        <h2 className="text-lg font-bold text-foreground mb-3">
          Awaiting QC ({pending.length})
        </h2>
        {pending.length === 0 ? (
          <div className="bg-card rounded-2xl border border-border p-6 text-center">
            <p className="text-3xl mb-2">✓</p>
            <p className="text-sm text-muted-foreground">Nothing to QC. Pick cleans from the Schedule.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {pending.map((j) => (
              <button
                key={j.id}
                onClick={() => navigate(`/qc/${j.id}`)}
                className="w-full text-left bg-card rounded-2xl border-2 border-accent/40 hover:border-accent p-4 transition-colors"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-foreground text-base truncate">
                      {j.properties?.property_name || 'Property'}
                    </p>
                    {j.properties?.address && (
                      <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5 truncate">
                        <MapPin className="h-3 w-3 shrink-0" /> {j.properties.address}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground flex items-center gap-1 mt-1">
                      <Calendar className="h-3 w-3" />{' '}
                      {j.scheduled_date
                        ? format(new Date(j.scheduled_date), 'EEE d MMM')
                        : '—'}{' '}
                      · {j.cleaner_names?.join(' & ') || 'Unassigned'}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      <span className="inline-block text-[10px] font-bold bg-accent text-accent-foreground px-2 py-0.5 rounded-full">
                        {j.status === 'completed' ? 'AUDIT NEEDED' : 'CLEAN NOT FINISHED YET'}
                      </span>
                      {j.checker_name && (
                        <span className="text-[10px] font-bold text-muted-foreground">QC: {j.checker_name}</span>
                      )}
                    </div>
                  </div>
                  <ChevronRight className="h-5 w-5 text-muted-foreground shrink-0" />
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
        <h2 className="text-lg font-bold text-foreground mb-3">
          Recently Audited ({audited.length})
        </h2>
        {audited.length === 0 ? (
          <div className="bg-card rounded-2xl border border-border p-6 text-center">
            <p className="text-sm text-muted-foreground">No completed audits yet.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {audited.slice(0, 10).map((j) => (
              <button
                key={j.id}
                onClick={() => navigate(`/qc/${j.id}`)}
                className="w-full text-left bg-card rounded-2xl border border-border hover:shadow-md p-4 transition-shadow"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-foreground text-sm truncate">
                      {j.properties?.property_name || 'Property'}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {j.scheduled_date ? format(new Date(j.scheduled_date), 'd MMM yyyy') : '—'} ·{' '}
                      {j.cleaner_names?.join(' & ') || 'Unassigned'}
                    </p>
                  </div>
                  <span className="text-[10px] font-bold bg-[rgba(74,222,128,0.15)] text-[#4ADE80] px-2 py-0.5 rounded-full shrink-0">
                    AUDITED
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
