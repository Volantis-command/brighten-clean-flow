// ============================================================================
// Reports.
//
// Every finished clean, newest first, with its report link one tap away.
// The link opens without a login and the photos tap to enlarge, so it is the
// thing to send a client instead of a PDF.
// ============================================================================

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { FileText, Loader2, Search } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { ReportLinkButtons } from '@/components/reports/ReportLinkButtons';

export default function ReportsPage() {
  useEffect(() => { window.scrollTo(0, 0); }, []);
  const [q, setQ] = useState('');

  const { data: jobs = [], isLoading, error } = useQuery({
    queryKey: ['clean-reports'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('jobs')
        .select('id, scheduled_date, report_token, client_name, properties(property_name, address)')
        .in('status', ['completed', 'complete'])
        .not('report_token', 'is', null)
        .order('scheduled_date', { ascending: false })
        .limit(1000);
      if (error) throw new Error(`Could not load reports: ${error.message}`);
      return (data as any[]) || [];
    },
  });

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return jobs;
    return jobs.filter((j) =>
      [j.properties?.property_name, j.properties?.address, j.client_name]
        .some((v) => (v || '').toLowerCase().includes(needle)),
    );
  }, [jobs, q]);

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-3xl font-extrabold text-primary">Reports</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Every finished clean. Copy the link and text or email it. It opens without a login and the photos enlarge.
        </p>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search property, address or client"
          className="w-full rounded-xl border border-border bg-card py-2.5 pl-9 pr-3 text-sm outline-none focus:border-primary"
        />
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : error ? (
        <p className="rounded-2xl border border-red-300 bg-red-50 px-5 py-4 text-sm text-red-700">{(error as Error).message}</p>
      ) : shown.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card px-5 py-14 text-center">
          <FileText className="mx-auto h-10 w-10 text-primary" />
          <p className="mt-3 text-lg font-extrabold text-foreground">{q ? 'No reports match' : 'No finished cleans yet'}</p>
        </div>
      ) : (
        <div className="rounded-2xl border border-border bg-card">
          <div className="border-b border-border px-5 py-3">
            <p className="text-sm font-bold text-foreground">{shown.length} {shown.length === 1 ? 'report' : 'reports'}</p>
          </div>
          <div className="divide-y divide-border">
            {shown.map((job) => (
              <div key={job.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-foreground">
                    {job.properties?.property_name || 'Unknown property'}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {job.scheduled_date ? format(parseISO(job.scheduled_date), 'EEE d MMM yyyy') : 'No date'}
                    {job.client_name ? ` · ${job.client_name}` : ''}
                  </p>
                </div>
                <ReportLinkButtons compact token={job.report_token} propertyName={job.properties?.property_name} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
