import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useCleanersList } from '@/hooks/useCleanersList';
import { useAllCleanerLeave, useAllCleanerAvailability } from '@/hooks/useCleanerConflicts';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TimeSelect } from '@/components/ui/time-select';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ArrowLeft, CalendarIcon } from 'lucide-react';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { syncToDrive } from '@/lib/driveSync';
import { RecurringJobSection, defaultRecurringConfig, RecurringConfig, getIntervalWeeks } from '@/components/schedule/RecurringJobSection';
import { generateRecurringDates } from '@/lib/recurringJobs';
import { CleanerConflictWarning } from '@/components/schedule/CleanerConflictWarning';
import { loadAddJobDraft, saveAddJobDraft, clearAddJobDraft } from '@/lib/addJobDraft';
import { syncJobAssignment, initialJobStatusForAssignment, emptyTeam, setTeamSlot, isTeamSlotVisible, teamSlotsPayload } from '@/lib/jobAssignment';
import { useAuth } from '@/contexts/AuthContext';
import { DURATIONS } from '@/lib/jobDurations';
import { JOB_CLEAN_TYPES, defaultCleanType } from '@/lib/serviceTypes';
import { parseSlotDate, parseSlotTime } from '@/lib/scheduleSlot';
import { findClashes, describeJob, DEFAULT_JOB_MINUTES } from '@/lib/cleanerClash';


const SOFA_OPTIONS = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
  { value: 'na', label: 'N/A' },
];

export default function AddJobPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { role } = useAuth();

  // The calendar hands us the slot that was clicked, as
  // /schedule/new?date=2026-11-16&time=08:00. Every calendar view has sent
  // this for a long time and this page used to throw it away and open on today
  // at 9am, so clicking Thursday 11am still meant setting Thursday 11am by
  // hand. Parsing lives in lib/scheduleSlot.ts so it can be tested.
  //
  // Lazily initialised, because these are only the starting values. Once the
  // form is open the user owns the fields, and re-reading the URL would stamp
  // on whatever they had just chosen.
  const [slotDate] = useState<Date>(() => parseSlotDate(searchParams.get('date')));
  // A half-filled form for this same slot, if the app was closed mid-booking.
  const [draft] = useState(() => loadAddJobDraft(searchParams.toString()));
  const [slotTime] = useState<string>(() => parseSlotTime(searchParams.get('time')));

  const queryClient = useQueryClient();
  const { data: cleaners = [] } = useCleanersList();
  const [saving, setSaving] = useState(false);
  const [conflictAcknowledged, setConflictAcknowledged] = useState(false);

  const [propertyId, setPropertyId] = useState(draft?.propertyId ?? '');
  const [date, setDate] = useState<Date | undefined>(draft ? (draft.date ? new Date(draft.date) : undefined) : slotDate);
  const [time, setTime] = useState(draft?.time ?? slotTime);
  const [duration, setDuration] = useState(draft?.duration ?? '120');
  // What kind of clean. Had no field here at all, so every job booked from this
  // page recorded nothing, and the Financials breakdown had to guess.
  const [cleanType, setCleanType] = useState<string>(draft?.cleanType ?? 'House Clean');
  // Once, when the property is first chosen: an Airbnb is a turnover, a house
  // is a house clean. Reselecting the property re-suggests; typing over it
  // afterwards is respected.
  const [cleanTypeTouched, setCleanTypeTouched] = useState(draft?.cleanTypeTouched ?? false);
  // Up to four cleaners, in slot order ('' = empty). Slot 1 is required.
  const [team, setTeam] = useState<string[]>(draft?.team ?? emptyTeam);
  const cleaner1 = team[0];
  const cleaner2 = team[1];
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [sofaBed, setSofaBed] = useState(draft?.sofaBed ?? 'na');
  const [specialInstructions, setSpecialInstructions] = useState(draft?.specialInstructions ?? '');
  const [propertySearch, setPropertySearch] = useState(draft?.propertySearch ?? '');
  const [recurring, setRecurring] = useState<RecurringConfig>(() => draft?.recurring
    ? { ...draft.recurring, endDate: draft.recurring.endDate ? new Date(draft.recurring.endDate) : undefined }
    : defaultRecurringConfig);
  const [priceExGst, setPriceExGst] = useState<number | null>(draft?.priceExGst ?? null);
  const [priceIncGst, setPriceIncGst] = useState<number | null>(draft?.priceIncGst ?? null);

  // Save the form as it is typed, so leaving the app to check a text and
  // coming back does not mean starting again (BJ, 14 Dec 2026).
  useEffect(() => {
    saveAddJobDraft(searchParams.toString(), {
      propertyId, date: date ? date.toISOString() : null, time, duration, cleanType, cleanTypeTouched,
      team, notes, sofaBed, specialInstructions, propertySearch,
      recurring: { ...recurring, endDate: recurring.endDate ? recurring.endDate.toISOString() : null },
      priceExGst, priceIncGst,
    });
  }, [searchParams, propertyId, date, time, duration, cleanType, cleanTypeTouched, team, notes, sofaBed,
      specialInstructions, propertySearch, recurring, priceExGst, priceIncGst]);

  const { leaveMap, conflictMap } = useAllCleanerLeave(date);
  const { unavailableMap, unavailableReason, dayName } = useAllCleanerAvailability(date, cleaners.map((c: any) => c.id));

  const { data: properties = [] } = useQuery({
    queryKey: ['properties-all'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('properties')
        .select('id, property_name, address, suburb, price_turnover, client_name, default_price, price_includes_gst, client_type')
        .in('status', ['active', 'onboarding'])
        .order('client_name', { ascending: true, nullsFirst: false });
      if (error) throw error;
      return data || [];
    },
  });

  const filteredProperties = properties.filter((p) =>
    p.property_name.toLowerCase().includes(propertySearch.toLowerCase()) ||
    (p.address || '').toLowerCase().includes(propertySearch.toLowerCase()) ||
    ((p as any).client_name || '').toLowerCase().includes(propertySearch.toLowerCase())
  );

  const selectedProperty = properties.find((p) => p.id === propertyId);

  // Suggest the clean type from the property once it is picked. An Airbnb is a
  // turnover, everything else is a house clean. Only until somebody chooses for
  // themselves, after which their choice stands.
  useEffect(() => {
    if (!selectedProperty || cleanTypeTouched) return;
    setCleanType(defaultCleanType((selectedProperty as any).client_type));
  }, [selectedProperty, cleanTypeTouched]);

  const handlePropertySelect = (p: any) => {
    setPropertyId(p.id);
    if (p.default_price != null && parseFloat(p.default_price) > 0) {
      const dp = parseFloat(p.default_price);
      if (p.price_includes_gst) {
        setPriceIncGst(dp);
        setPriceExGst(parseFloat((dp / 1.1).toFixed(2)));
      } else {
        setPriceExGst(dp);
        setPriceIncGst(parseFloat((dp * 1.1).toFixed(2)));
      }
    } else if (p.price_turnover) {
      setPriceExGst(Number(p.price_turnover));
      setPriceIncGst(parseFloat((Number(p.price_turnover) * 1.1).toFixed(2)));
    } else {
      setPriceExGst(null);
      setPriceIncGst(null);
    }
  };

  // How long the clean we are booking runs for, so a clash is an overlap in
  // time rather than merely the same day. A cleaner doing three turnovers in a
  // day is normal; two at once is not.
  const jobMinutes = Number(duration) || DEFAULT_JOB_MINUTES;

  // Conflict state for each selected cleaner, one entry per slot.
  const slotChecks = team.map((id) => {
    const onLeave = id ? !!leaveMap[id] : false;
    const unavailable = id ? !!unavailableMap[id] : false;
    const conflicts = id ? (conflictMap[id] || []) : [];
    const clashes = findClashes(conflicts, time, jobMinutes);
    const hasIssue = !!id && (unavailable || onLeave || conflicts.length > 0);
    const name = cleaners.find((c: any) => c.id === id)?.full_name || 'Cleaner';
    return { id, onLeave, unavailable, conflicts, clashes, hasIssue, name };
  });

  const hasUnavailableCleaner = slotChecks.some((s) => s.id && s.unavailable);

  // Being booked elsewhere at the same time is a hard block, same as leave.
  // BJ, 5 Nov 2026: "when jess is rostered on a clean, it shouldnt let me
  // roster her on for another one at the same time."
  const hasClashingCleaner = slotChecks.some((s) => s.clashes.length > 0);
  const canOverrideAvailability = role === 'admin';
  const blocked = hasUnavailableCleaner || hasClashingCleaner;
  const availabilityOverride = blocked && canOverrideAvailability && conflictAcknowledged;
  const hasHardBlock = blocked && !availabilityOverride;

  // Reset conflict acknowledged when cleaner or date changes
  const handleCleanerChange = (index: number, v: string) => {
    setTeam((t) => setTeamSlot(t, index, v === '__none__' ? '' : v));
    setConflictAcknowledged(false);
  };
  const handleDateChange = (d: Date | undefined) => { setDate(d); setConflictAcknowledged(false); };
  // Moving the clean can remove the clash entirely, or create a new one, so an
  // acknowledgement of the old overlap must not carry over to a different one.
  const handleTimeChange = (v: string) => { setTime(v); setConflictAcknowledged(false); };
  const handleDurationChange = (v: string) => { setDuration(v); setConflictAcknowledged(false); };

  const getCleanerLabel = (c: any) => {
    const name = c.full_name || c.email;
    const isUnavail = !!unavailableMap[c.id];
    const onLeave = !!leaveMap[c.id];
    const jobsThatDay = conflictMap[c.id] || [];
    const clash = findClashes(jobsThatDay, time, jobMinutes)[0];
    // Leave is now a hard block, so say so here rather than the softer wording.
    if (isUnavail) return `❌ ${name} (${unavailableReason[c.id]?.kind === 'leave' ? 'on leave' : 'not available'})`;
    // Named, because "unavailable" is not actionable and "already on Rumble at
    // 11:00" tells you straight away what to move.
    if (clash) return `❌ ${name} (already on ${describeJob(clash)})`;
    if (onLeave) return `⚠️ ${name} (on leave)`;
    if (jobsThatDay.length > 0) return `${name} (${jobsThatDay.length} other job${jobsThatDay.length > 1 ? 's' : ''} that day)`;
    return `✅ ${name}`;
  };

  const isCleanerDisabled = (id: string) => {
    if (canOverrideAvailability) return false;
    return !!unavailableMap[id] || findClashes(conflictMap[id] || [], time, jobMinutes).length > 0;
  };

  const handleSave = async () => {
    if (!propertyId) { toast.error('Please select a property.'); return; }
    if (!date) { toast.error('Please select a date.'); return; }
    if (!cleaner1) { toast.error('Please assign at least one cleaner.'); return; }
    if (hasHardBlock) {
      const clash = slotChecks.flatMap((s) => s.clashes)[0];
      toast.error(
        clash
          ? `Cannot save. That cleaner is already on ${describeJob(clash)}.`
          : 'Cannot save — a cleaner is not available on this day.'
      );
      return;
    }
    const hasAnyConflict = slotChecks.some((s) => s.hasIssue);
    if (hasAnyConflict && !conflictAcknowledged) { toast.error('Please acknowledge the conflict warning before saving.'); return; }

    setSaving(true);

    const combinedNotes = [
      notes,
      sofaBed !== 'na' ? `Sofa bed: ${sofaBed === 'yes' ? 'Yes — needs to be made' : 'No'}` : '',
      specialInstructions ? `Special instructions: ${specialInstructions}` : '',
    ].filter(Boolean).join('\n\n');

    const finalExGst = priceExGst;
    const finalIncGst = priceIncGst;

    let seriesId: string | null = null;

    if (recurring.enabled) {
      const { data: seriesData, error: seriesError } = await supabase.from('job_series').insert({
        frequency: recurring.frequency,
        interval_weeks: getIntervalWeeks(recurring),
        start_date: format(date, 'yyyy-MM-dd'),
        end_date: recurring.endType === 'until' && recurring.endDate ? format(recurring.endDate, 'yyyy-MM-dd') : null,
        property_id: propertyId,
        // job_series only has two cleaner columns; the jobs carry all four.
        cleaner_1_id: cleaner1,
        cleaner_2_id: cleaner2 || null,
        notes: combinedNotes || null,
        price_ex_gst: priceExGst,
      } as any).select('id').single();

      if (seriesError) {
        toast.error('Failed to create series: ' + seriesError.message);
        setSaving(false);
        return;
      }
      seriesId = (seriesData as any)?.id || null;
    }

    const { data: jobData, error } = await supabase.from('jobs').insert({
      property_id: propertyId,
      scheduled_date: format(date, 'yyyy-MM-dd'),
      scheduled_time: time,
      estimated_duration: parseInt(duration),
      service_type: cleanType,
      service_type_inferred: false,
      ...teamSlotsPayload(team),
      notes: combinedNotes || null,
      // Born in 'awaiting_cleaner_acceptance' (yellow) — cleaners must accept before it goes green.
      status: initialJobStatusForAssignment(team),
      price_ex_gst: priceExGst,
      price_inc_gst: priceIncGst,
      series_id: seriesId,
      availability_override: availabilityOverride,
      availability_override_reason: availabilityOverride ? 'Admin manually overrode cleaner availability during scheduling.' : null,
    } as any).select('id').single();

    if (error) {
      toast.error(error.message);
      setSaving(false);
      return;
    }

    if (recurring.enabled && seriesId) {
      const futureDates = generateRecurringDates(date, recurring);
      if (futureDates.length > 0) {
        const futureJobs = futureDates.map((d) => ({
          property_id: propertyId,
          scheduled_date: d,
          scheduled_time: time,
          estimated_duration: parseInt(duration),
          ...teamSlotsPayload(team),
          notes: combinedNotes || null,
          // Each recurring child needs its own acceptance flow; born yellow.
          status: initialJobStatusForAssignment(team),
          price_ex_gst: priceExGst,
          price_inc_gst: priceIncGst,
          series_id: seriesId,
          availability_override: availabilityOverride,
          availability_override_reason: availabilityOverride ? 'Admin manually overrode cleaner availability for this recurring schedule.' : null,
        }));
        const insertedChildIds: string[] = [];
        for (let i = 0; i < futureJobs.length; i += 50) {
          const { data: chunkInserted, error: chunkError } = await supabase
            .from('jobs')
            .insert(futureJobs.slice(i, i + 50) as any)
            .select('id');
          if (chunkError) {
            toast.error(`The first clean was saved, but the recurring dates could not all be created: ${chunkError.message}`);
            setSaving(false);
            return;
          }
          (chunkInserted || []).forEach((r: any) => insertedChildIds.push(r.id));
        }
        // Sync acceptance rows + notifications for each recurring child job.
        // SMS is skipped for recurring children to avoid spamming — only the parent gets an SMS;
        // cleaners will see the whole recurring offer grouped in /my-jobs.
        for (const childId of insertedChildIds) {
          await syncJobAssignment(childId, { sendSms: false });
        }
      }
    }

    if (jobData?.id) {
      await supabase.from('job_forms').insert({
        job_id: jobData.id,
        property_id: propertyId,
        cleaner_id: cleaner1,
        second_cleaner_id: cleaner2 || null,
        form_data: {},
      });
    }

    if (jobData?.id) {
      syncToDrive("sync_job_folder", { job_id: jobData.id });
    }

    // Single point of truth: syncJobAssignment handles job_acceptances rows,
    // in-app alerts to cleaners, and the cleaner-assignment SMS.
    if (jobData?.id) {
      try {
        await syncJobAssignment(jobData.id, { sendSms: true });
      } catch (err: any) {
        toast.error(`⚠️ Job saved but cleaner notification failed: ${err.message}`);
      }
    }

    // Send client booking confirmation SMS
    if (jobData?.id) {
      try {
        const clientRes = await supabase.functions.invoke('send-client-booking-sms', {
          body: { job_id: jobData.id },
        });
        const clientData = clientRes.data as any;
        if (clientData?.error) {
          toast.error(`⚠️ Client SMS failed: ${clientData.error}`);
        }
      } catch (err: any) {
        toast.error(`⚠️ Client booking SMS failed: ${err.message}`);
      }
    }

    const jobCount = recurring.enabled ? generateRecurringDates(date, recurring).length + 1 : 1;
    toast.success(recurring.enabled ? `${jobCount} recurring jobs scheduled!` : 'Job scheduled!');
    queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-jobs'] });
    clearAddJobDraft();
    navigate('/schedule');
    setSaving(false);
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={() => { clearAddJobDraft(); navigate('/schedule'); }} className="gap-1">
          <ArrowLeft className="h-4 w-4" /> Back
        </Button>
      </div>

      <h1 className="text-2xl md:text-3xl font-extrabold text-primary">Schedule Job</h1>

      <div className="space-y-6">
        {/* Property */}
        <Section title="Property">
          <FormField label="Property *">
            {!propertyId ? (
              <div className="space-y-2">
                <Input
                  placeholder="Search properties…"
                  value={propertySearch}
                  onChange={(e) => setPropertySearch(e.target.value)}
                  className="h-14 rounded-2xl"
                />
                {propertySearch && (
                  <div className="bg-card border border-border rounded-2xl max-h-48 overflow-y-auto">
                    {filteredProperties.length === 0 ? (
                      <p className="p-4 text-sm text-muted-foreground">No properties found.</p>
                    ) : (
                      (() => {
                        const grouped: Record<string, typeof filteredProperties> = {};
                        filteredProperties.forEach(p => {
                          const client = (p as any).client_name || 'Unassigned';
                          if (!grouped[client]) grouped[client] = [];
                          grouped[client].push(p);
                        });
                        return Object.entries(grouped).map(([client, props]) => (
                          <div key={client}>
                            <p className="px-4 py-1.5 text-xs font-bold text-muted-foreground bg-muted/50 sticky top-0">{client}</p>
                            {props.map((p) => (
                              <button
                                key={p.id}
                                onClick={() => { handlePropertySelect(p); setPropertySearch(''); }}
                                className="w-full text-left px-4 py-3 hover:bg-muted transition-colors border-b border-border last:border-b-0"
                              >
                                <p className="font-bold text-foreground text-sm">{p.property_name}</p>
                                <p className="text-xs text-muted-foreground">{[p.address, p.suburb].filter(Boolean).join(', ')}</p>
                              </button>
                            ))}
                          </div>
                        ));
                      })()
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-3 bg-secondary rounded-2xl px-4 py-3">
                <div className="flex-1">
                  <p className="font-bold text-foreground text-sm">{selectedProperty?.property_name}</p>
                  <p className="text-xs text-muted-foreground">{[selectedProperty?.address, selectedProperty?.suburb].filter(Boolean).join(', ')}</p>
                  {(selectedProperty as any)?.client_name && (
                    <p className="text-xs text-primary font-semibold mt-0.5">Client: {(selectedProperty as any).client_name}</p>
                  )}
                </div>
                <button onClick={() => setPropertyId('')} className="text-sm font-bold text-primary hover:underline">Change</button>
              </div>
            )}
          </FormField>
        </Section>

        {/* Date & Time */}
        <Section title="Date & Time">
          <FormField label="Date *">
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className={cn('w-full h-14 rounded-2xl justify-start text-left font-semibold', !date && 'text-muted-foreground')}>
                  <CalendarIcon className="mr-2 h-5 w-5" />
                  {date ? format(date, 'PPP') : 'Pick a date'}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar mode="single" selected={date} onSelect={handleDateChange} initialFocus className="p-3 pointer-events-auto" />
              </PopoverContent>
            </Popover>
          </FormField>

          <div className="grid grid-cols-2 gap-3">
            <FormField label="Start Time *">
              <TimeSelect value={time} onChange={handleTimeChange} className="h-14 rounded-2xl" />
            </FormField>
            <FormField label="Estimated Duration">
              <Select value={duration} onValueChange={handleDurationChange}>
                <SelectTrigger className="h-14 rounded-2xl"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {DURATIONS.map((d) => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </FormField>
          </div>

          <FormField label="Clean Type">
            <Select
              value={cleanType}
              onValueChange={(v) => { setCleanType(v); setCleanTypeTouched(true); }}
            >
              <SelectTrigger className="h-14 rounded-2xl"><SelectValue /></SelectTrigger>
              <SelectContent>
                {JOB_CLEAN_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Drives the revenue breakdown on Financials. Suggested from the property, change it if this one is different.
            </p>
          </FormField>
        </Section>

        {/* Cleaners */}
        <Section title="Assigned Cleaners">
          {slotChecks.map((s, i) => isTeamSlotVisible(team, i) && (
            <div key={i} className="space-y-4">
              <FormField label={i === 0 ? 'Cleaner 1 *' : `Cleaner ${i + 1} (optional)`}>
                <Select value={i === 0 ? s.id : (s.id || '__none__')} onValueChange={(v) => handleCleanerChange(i, v)}>
                  <SelectTrigger className="h-14 rounded-2xl"><SelectValue placeholder="Select cleaner" /></SelectTrigger>
                  <SelectContent>
                    {i > 0 && <SelectItem value="__none__">None</SelectItem>}
                    {cleaners.filter((c: any) => !team.some((id, j) => j !== i && id === c.id)).map((c: any) => (
                      <SelectItem key={c.id} value={c.id} disabled={isCleanerDisabled(c.id)} className={cn(unavailableMap[c.id] ? 'opacity-40 line-through' : leaveMap[c.id] ? 'opacity-60' : '')}>
                        {getCleanerLabel(c)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>

              {/* Conflict warning for this cleaner */}
              {s.hasIssue && !conflictAcknowledged && (
                <CleanerConflictWarning
                  cleanerName={s.name}
                  conflicts={s.conflicts}
                  clashes={s.clashes}
                  isOnLeave={s.onLeave}
                  isUnavailable={s.unavailable}
                  unavailableReason={s.id ? unavailableReason[s.id] : undefined}
                  dayName={dayName}
                  canOverrideAvailability={canOverrideAvailability}
                  onConfirm={() => setConflictAcknowledged(true)}
                  onCancel={() => handleCleanerChange(i, '')}
                />
              )}
            </div>
          ))}
        </Section>

        {/* Recurring */}
        <RecurringJobSection config={recurring} onChange={setRecurring} />

        {/* Job Details */}
        <Section title="Job Details">
          <FormField label="Notes for Cleaners">
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="rounded-2xl min-h-[100px]"
              placeholder="General instructions, linen count, special notes…"
            />
          </FormField>

          <FormField label="Does sofa bed need to be made?">
            <div className="flex gap-2">
              {SOFA_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  onClick={() => setSofaBed(opt.value)}
                  className={cn(
                    'flex-1 h-14 rounded-2xl font-bold text-sm transition-colors',
                    sofaBed === opt.value ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/80'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </FormField>

          <FormField label="Special Instructions">
            <Textarea
              value={specialInstructions}
              onChange={(e) => setSpecialInstructions(e.target.value)}
              className="rounded-2xl min-h-[80px]"
              placeholder="Any one-off instructions for this specific job…"
            />
          </FormField>
        </Section>

        <Button variant="accent" size="lg" onClick={handleSave} disabled={saving} className="w-full">
          {saving ? 'Scheduling…' : recurring.enabled ? 'Schedule Recurring Jobs' : 'Schedule Job'}
        </Button>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-card rounded-2xl shadow-md p-5 space-y-4">
      <h2 className="text-lg font-bold text-primary">{title}</h2>
      {children}
    </div>
  );
}

function FormField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-sm font-semibold text-foreground">{label}</Label>
      {children}
    </div>
  );
}
