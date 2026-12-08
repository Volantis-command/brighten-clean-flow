import { useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useCleanersList } from '@/hooks/useCleanersList';
import { useAllCleanerAvailability } from '@/hooks/useCleanerConflicts';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TimeSelect } from '@/components/ui/time-select';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { CalendarIcon, Loader2 } from 'lucide-react';
import { format } from 'date-fns';
import { JOB_CLEAN_TYPES } from '@/lib/serviceTypes';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { syncJobAssignment, initialJobStatusForAssignment, emptyTeam, setTeamSlot, isTeamSlotVisible, teamSlotsPayload } from '@/lib/jobAssignment';
import { DURATIONS } from '@/lib/jobDurations';

// Was a local list that only ever lived in this file's UI: the value was
// collected and then left out of the insert below, so no clean has ever
// recorded its own type. Now shared with every other booking screen and
// actually saved.
const CLEAN_TYPES = JOB_CLEAN_TYPES;


interface ScheduleCleanModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientId: string;
  clientName: string;
  properties: Array<{ id: string; property_name: string; address?: string | null; default_price?: number | null; price_includes_gst?: boolean | null; price_turnover?: number | null }>;
}

export default function ScheduleCleanModal({ open, onOpenChange, clientId, clientName, properties }: ScheduleCleanModalProps) {
  const queryClient = useQueryClient();
  const { data: cleaners = [] } = useCleanersList();
  const [saving, setSaving] = useState(false);

  const [propertyId, setPropertyId] = useState('');
  const [cleanType, setCleanType] = useState('House Clean');
  const [date, setDate] = useState<Date | undefined>();
  const [time, setTime] = useState('09:00');
  const [duration, setDuration] = useState('120');
  // Up to four cleaners, in slot order ('' = empty).
  const [team, setTeam] = useState<string[]>(emptyTeam);
  const cleanerId = team[0];
  const hasCleaner = team.some(Boolean);
  const [priceExGst, setPriceExGst] = useState('');
  const [priceIncGst, setPriceIncGst] = useState('');
  const [gstMode, setGstMode] = useState<'ex' | 'inc'>('ex');
  const [notes, setNotes] = useState('');
  const [internalNotes, setInternalNotes] = useState('');
  const [frequency, setFrequency] = useState('one-off');
  const [availabilityOverride, setAvailabilityOverride] = useState(false);

  const { unavailableMap, unavailableReason } = useAllCleanerAvailability(date, cleaners.map((c: any) => c.id));
  const anyUnavailable = team.some((id) => id && unavailableMap[id]);

  // Helper to set both prices from one value
  const setPriceFromEx = (val: string) => {
    setPriceExGst(val);
    setPriceIncGst(val && parseFloat(val) > 0 ? (parseFloat(val) * 1.1).toFixed(2) : '');
  };
  const setPriceFromInc = (val: string) => {
    setPriceIncGst(val);
    setPriceExGst(val && parseFloat(val) > 0 ? (parseFloat(val) / 1.1).toFixed(2) : '');
  };

  // Pre-fill price from property — prefers price_turnover (ex-GST, used by
  // iCal/booking approvals) and falls back to default_price for older records.
  const prefillPriceFromProperty = (propId: string) => {
    const prop = properties.find(p => p.id === propId) as any;
    // price_turnover is always ex-GST
    if (prop?.price_turnover != null && parseFloat(prop.price_turnover) > 0) {
      setGstMode('ex');
      setPriceFromEx(String(prop.price_turnover));
      return;
    }
    if (prop?.default_price != null && parseFloat(prop.default_price) > 0) {
      const isInc = prop.price_includes_gst === true;
      setGstMode(isInc ? 'inc' : 'ex');
      if (isInc) {
        setPriceFromInc(String(prop.default_price));
      } else {
        setPriceFromEx(String(prop.default_price));
      }
    }
  };

  // Pre-select first property
  useEffect(() => {
    if (open && properties.length > 0 && !propertyId) {
      setPropertyId(properties[0].id);
      prefillPriceFromProperty(properties[0].id);
    }
  }, [open, properties, propertyId]);

  // Reset on close
  useEffect(() => {
    if (!open) {
      setPropertyId('');
      setCleanType('House Clean');
      setDate(undefined);
      setTime('09:00');
      setDuration('120');
      setTeam(emptyTeam());
      setPriceExGst('');
      setPriceIncGst('');
      setGstMode('ex');
      setNotes('');
      setInternalNotes('');
      setFrequency('one-off');
      setAvailabilityOverride(false);
    }
  }, [open]);

  const getCleanerLabel = (c: any) => {
    const name = c.full_name || c.email;
    if (unavailableMap[c.id]) return `❌ ${name} (${unavailableReason[c.id]?.kind === 'leave' ? 'on leave' : 'not available'})`;
    return name;
  };

  const handleSave = async () => {
    if (!propertyId) { toast.error('Please select a property.'); return; }
    if (!date) { toast.error('Please select a date.'); return; }
    if (anyUnavailable && !availabilityOverride) {
      toast.error('This cleaner is unavailable. Choose another cleaner or confirm the admin override.');
      return;
    }

    setSaving(true);
    try {
      const hasPrice = priceExGst && parseFloat(priceExGst) > 0;
      // If no price → awaiting_quote. If priced → state machine decides yellow (no cleaner)
      // or yellow (cleaner assigned, awaiting accept).
      const status = hasPrice
        ? initialJobStatusForAssignment(team)
        : 'awaiting_quote';

      const finalExGst = hasPrice ? parseFloat(priceExGst) : null;
      const finalIncGst = hasPrice ? parseFloat(priceIncGst) : null;

      const { data: jobData, error } = await supabase.from('jobs').insert({
        property_id: propertyId,
        scheduled_date: format(date, 'yyyy-MM-dd'),
        scheduled_time: time,
        estimated_duration: parseInt(duration),
        ...teamSlotsPayload(team),
        price_ex_gst: finalExGst,
        price_inc_gst: finalIncGst,
        notes: notes || null,
        price_notes: internalNotes || null,
        // Chosen in the form above, so not a guess. This is the line that was
        // missing: the dropdown has existed since the start and its value was
        // dropped on the floor every time.
        service_type: cleanType,
        service_type_inferred: false,
        status,
        source: 'manual',
        frequency,
        availability_override: Boolean(anyUnavailable && availabilityOverride),
        availability_override_reason: anyUnavailable && availabilityOverride
          ? 'Admin manually overrode cleaner availability from the client scheduling panel.'
          : null,
      } as any).select('id').single();

      if (error) throw error;

      // Auto-generate recurring jobs if frequency is not one-off
      if (jobData?.id && frequency !== 'one-off') {
        try {
          const { createRecurringJobSeries } = await import('@/lib/recurringJobHelper');
          await createRecurringJobSeries({
            parentJobId: jobData.id,
            frequency: frequency as any,
            startDate: format(date, 'yyyy-MM-dd'),
            scheduledTime: time,
            propertyId,
            priceExGst: finalExGst,
            priceIncGst: finalIncGst,
            notes: notes || null,
            // The recurring series carries Cleaner 1 only, as it always has.
            cleanerId: cleanerId || null,
            estimatedDuration: parseInt(duration),
            source: 'manual',
            availabilityOverride: Boolean(cleanerId && unavailableMap[cleanerId] && availabilityOverride),
            availabilityOverrideReason: 'Admin manually overrode cleaner availability for this recurring schedule.',
          });
        } catch (error: any) {
          toast.error(`The first clean was saved, but the recurring series could not be created: ${error.message}`);
        }
      }

      // Fire Google Calendar event (non-blocking)
      if (jobData?.id) {
        supabase.functions.invoke('create-calendar-event', { body: { job_id: jobData.id } }).catch(() => {});
      }

      if (hasPrice && jobData?.id) {
        // Client SMS now. No invoice here: the draft is raised when the clean
        // is completed. Cleaner notification + acceptance rows are handled by
        // syncJobAssignment below.
        await supabase.functions.invoke('send-client-booking-sms', { body: { job_id: jobData.id } }).catch(e => {
          toast.error(`⚠️ Client SMS failed: ${e.message}`);
        });

        // Run cleaner assignment sync (acceptance rows, alerts, SMS) if a cleaner was picked.
        if (hasCleaner) {
          await syncJobAssignment(jobData.id, { sendSms: true });
        }

        const recurringLabel = frequency !== 'one-off' ? ` + recurring ${frequency} series` : '';
        toast.success(`Job scheduled${recurringLabel}, client${hasCleaner ? ' + cleaner' : ''} notified ✓`);
      } else {
        toast.warning('No price set — job saved as Awaiting Quote. Set price to notify client and create invoice.');
      }

      queryClient.invalidateQueries({ queryKey: ['client-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-jobs'] });
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-primary">Schedule a Clean</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Client name read-only */}
          <div className="space-y-1">
            <Label className="text-sm font-semibold">Client</Label>
            <div className="bg-secondary rounded-xl px-3 py-2 text-sm font-medium">{clientName}</div>
          </div>

          {/* Property */}
          <div className="space-y-1">
            <Label className="text-sm font-semibold">Property *</Label>
            {properties.length === 1 ? (
              <div className="bg-secondary rounded-xl px-3 py-2 text-sm">{properties[0].property_name}</div>
            ) : (
              <Select value={propertyId} onValueChange={v => { setPropertyId(v); prefillPriceFromProperty(v); }}>
                <SelectTrigger className="rounded-xl"><SelectValue placeholder="Select property" /></SelectTrigger>
                <SelectContent>
                  {properties.map(p => (
                    <SelectItem key={p.id} value={p.id}>{p.property_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {/* Clean Type */}
          <div className="space-y-1">
            <Label className="text-sm font-semibold">Clean Type *</Label>
            <Select value={cleanType} onValueChange={setCleanType}>
              <SelectTrigger className="rounded-xl"><SelectValue /></SelectTrigger>
              <SelectContent>
                {CLEAN_TYPES.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {/* Date + Time */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-sm font-semibold">Date *</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" className={cn('w-full rounded-xl justify-start text-left font-normal', !date && 'text-muted-foreground')}>
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {date ? format(date, 'PPP') : 'Pick date'}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={date}
                    onSelect={setDate}
                    disabled={(d) => d < new Date(new Date().setHours(0, 0, 0, 0))}
                    initialFocus
                    className="p-3 pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
            </div>
            <div className="space-y-1">
              <Label className="text-sm font-semibold">Start Time *</Label>
              <TimeSelect value={time} onChange={setTime} className="rounded-xl" />
            </div>
          </div>

          {/* Frequency */}
          <div className="space-y-1">
            <Label className="text-sm font-semibold">Frequency</Label>
            <Select value={frequency} onValueChange={setFrequency}>
              <SelectTrigger className="rounded-xl"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="one-off">One-off</SelectItem>
                <SelectItem value="weekly">Weekly</SelectItem>
                <SelectItem value="fortnightly">Fortnightly</SelectItem>
                <SelectItem value="monthly">Monthly</SelectItem>
              </SelectContent>
            </Select>
            {frequency !== 'one-off' && (
              <p className="text-xs text-muted-foreground">
                {frequency === 'weekly' ? '8 future jobs' : frequency === 'fortnightly' ? '4 future jobs' : '2 future jobs'} will be auto-created
              </p>
            )}
          </div>

          {/* Duration */}
          <div className="space-y-1">
            <Label className="text-sm font-semibold">Duration</Label>
            <Select value={duration} onValueChange={setDuration}>
              <SelectTrigger className="rounded-xl"><SelectValue /></SelectTrigger>
              <SelectContent>
                {DURATIONS.map(d => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {/* Cleaner */}
          <div className="space-y-1">
            {team.map((id, i) => isTeamSlotVisible(team, i) && (
              <div key={i} className="space-y-1">
                <Label className="text-sm font-semibold">{i === 0 ? 'Assigned Cleaner' : `Cleaner ${i + 1} (optional)`}</Label>
                <Select value={id || '__none__'} onValueChange={v => { setTeam(t => setTeamSlot(t, i, v === '__none__' ? '' : v)); setAvailabilityOverride(false); }}>
                  <SelectTrigger className="rounded-xl"><SelectValue placeholder={i === 0 ? 'Select cleaner' : 'None'} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">None</SelectItem>
                    {cleaners.filter((c: any) => !team.some((other, j) => j !== i && other === c.id)).map((c: any) => (
                      <SelectItem key={c.id} value={c.id} className={unavailableMap[c.id] ? 'opacity-60' : ''}>
                        {getCleanerLabel(c)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
            {anyUnavailable && (
              <label className="mt-2 flex cursor-pointer items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-3">
                <input
                  type="checkbox"
                  checked={availabilityOverride}
                  onChange={(event) => setAvailabilityOverride(event.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-destructive"
                />
                <span className="text-xs leading-5 text-foreground">
                  <strong>Admin override:</strong> assign this cleaner even though their recorded availability says they are off.
                </span>
              </label>
            )}
          </div>

          {/* Price */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <Label className="text-sm font-semibold">Price ($)</Label>
              <button
                type="button"
                onClick={() => {
                  if (gstMode === 'ex') {
                    setGstMode('inc');
                    if (priceExGst && parseFloat(priceExGst) > 0) {
                      setPriceIncGst((parseFloat(priceExGst) * 1.1).toFixed(2));
                    }
                  } else {
                    setGstMode('ex');
                    if (priceIncGst && parseFloat(priceIncGst) > 0) {
                      setPriceExGst((parseFloat(priceIncGst) / 1.1).toFixed(2));
                    }
                  }
                }}
                className={cn(
                  'px-3 py-1 rounded-lg border text-xs font-bold transition-all',
                  gstMode === 'inc' ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'
                )}
              >
                {gstMode === 'ex' ? 'ex GST' : 'inc GST'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">Ex GST</span>
                <Input
                  type="number" step="0.01" min="0" value={priceExGst}
                  onChange={e => {
                    setPriceExGst(e.target.value);
                    if (e.target.value && parseFloat(e.target.value) > 0) {
                      setPriceIncGst((parseFloat(e.target.value) * 1.1).toFixed(2));
                    } else { setPriceIncGst(''); }
                  }}
                  className="rounded-xl" placeholder="0.00"
                />
              </div>
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">Inc GST</span>
                <Input
                  type="number" step="0.01" min="0" value={priceIncGst}
                  onChange={e => {
                    setPriceIncGst(e.target.value);
                    if (e.target.value && parseFloat(e.target.value) > 0) {
                      setPriceExGst((parseFloat(e.target.value) / 1.1).toFixed(2));
                    } else { setPriceExGst(''); }
                  }}
                  className="rounded-xl" placeholder="0.00"
                />
              </div>
            </div>
          </div>

          {/* Notes */}
          <div className="space-y-1">
            <Label className="text-sm font-semibold">Notes for Cleaner</Label>
            <Textarea value={notes} onChange={e => setNotes(e.target.value)} className="rounded-xl min-h-[60px]" placeholder="Instructions, linen, special notes…" />
          </div>

          <div className="space-y-1">
            <Label className="text-sm font-semibold">Internal Notes</Label>
            <Textarea value={internalNotes} onChange={e => setInternalNotes(e.target.value)} className="rounded-xl min-h-[60px]" placeholder="Admin-only notes (not sent to client)" />
          </div>

          <Button onClick={handleSave} disabled={saving} className="w-full rounded-xl">
            {saving ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Saving…</> : 'Save & Schedule'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
