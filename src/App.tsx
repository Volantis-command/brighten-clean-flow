import { Component, lazy, Suspense, useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useParams } from "react-router-dom";
import { BrowserRouter, Route, Routes, Navigate, useNavigate } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { readLastRoute } from "@/lib/lastRoute";
import { ActiveClockBanner } from "./components/ActiveClockBanner";
import { Logo } from '@/components/Logo';

const LoginPage = lazy(() => import('./pages/LoginPage'));
const PhoneLoginPage = lazy(() => import('./pages/PhoneLoginPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'));
const AppLayout = lazy(() => import('./components/AppLayout'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const ActionsPage = lazy(() => import('./pages/ActionsPage'));
const SchedulePage = lazy(() => import('./pages/SchedulePage'));
const AddJobPage = lazy(() => import('./pages/AddJobPage'));
const JobChecklistPage = lazy(() => import('./pages/JobChecklistPage'));
const JobDetailPage = lazy(() => import('./pages/JobDetailPage'));
const EditJobPage = lazy(() => import('./pages/EditJobPage'));
const PropertyProfilePage = lazy(() => import('./pages/PropertyProfilePage'));
const PropertyFormPage = lazy(() => import('./pages/PropertyFormPage'));
const AIAssistantPage = lazy(() => import('./pages/AIAssistantPage'));
const AirbnbQuotePage = lazy(() => import('./pages/AirbnbQuotePage'));
const PricingPage = lazy(() => import('./pages/PricingPage'));
const StaffPage = lazy(() => import('./pages/StaffPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const ClientsPage = lazy(() => import('./pages/ClientsPage'));
const LeadPipelinePage = lazy(() => import('./pages/LeadPipelinePage'));
const QCAuditPage = lazy(() => import('./pages/QCAuditPage'));
const FormDetailPage = lazy(() => import('./pages/FormDetailPage'));
const ClientDetailPage = lazy(() => import('./pages/ClientDetailPage'));
const MagicLinkPortalPage = lazy(() => import('./pages/MagicLinkPortalPage'));
const MagicLinkPropertyPage = lazy(() => import('./pages/MagicLinkPropertyPage'));
const FeedbackPage = lazy(() => import('./pages/FeedbackPage'));
const LinenPortalLoginPage = lazy(() => import('./pages/LinenPortalLoginPage'));
const LinenPortalDashboardPage = lazy(() => import('./pages/LinenPortalDashboardPage'));
const LinenAdminPage = lazy(() => import('./pages/LinenAdminPage'));
const BookingRequestsPage = lazy(() => import('./pages/BookingRequestsPage'));
const BookingSuggestionsPage = lazy(() => import('./pages/BookingSuggestionsPage'));
const QuoteFollowupsPage = lazy(() => import('./pages/QuoteFollowupsPage'));
const CleanerProfilePage = lazy(() => import('./pages/CleanerProfilePage'));
const QuoteViewPage = lazy(() => import('./pages/QuoteViewPage'));
const TimesheetsPage = lazy(() => import('./pages/TimesheetsPage'));
const StaffOnboardingPage = lazy(() => import('./pages/StaffOnboardingPage'));
const CleanerOnboardingPage = lazy(() => import('./pages/CleanerOnboardingPage'));
const CleanerAvailabilityPage = lazy(() => import('./pages/CleanerAvailabilityPage'));
const AvailabilityPage = lazy(() => import('./pages/AvailabilityPage'));
const MyBrightlyScorePage = lazy(() => import('./pages/MyBrightlyScorePage'));
const MyPaySummaryPage = lazy(() => import('./pages/MyPaySummaryPage'));
const HeadCleanerQCPage = lazy(() => import('./pages/HeadCleanerQCPage'));
const HeadCleanerQCAuditPage = lazy(() => import('./pages/HeadCleanerQCAuditPage'));
const ClientSchedulePage = lazy(() => import('./pages/ClientSchedulePage'));
const ClientRebookPage = lazy(() => import('./pages/ClientRebookPage'));
const CleanerPortalPage = lazy(() => import('./pages/CleanerPortalPage'));
const CleanReportPage = lazy(() => import('./pages/CleanReportPage'));
const RosterPage = lazy(() => import('./pages/RosterPage'));
const BookingPage = lazy(() => import('./pages/BookingPage'));
const QuoteIntakePage = lazy(() => import('./pages/QuoteIntakePage'));
const MyJobsPage = lazy(() => import('./pages/MyJobsPage'));
const CleanWorkflowPage = lazy(() => import('./pages/CleanWorkflowPage'));
const CompletionFormPage = lazy(() => import('./pages/CompletionFormPage'));
const GuidedCompletionPage = lazy(() => import('./pages/GuidedCompletionPage'));
const JobCompleteDonePage = lazy(() => import('./pages/JobCompleteDonePage'));
const JobAuditPage = lazy(() => import('./pages/JobAuditPage'));
const PendingInvoicesPage = lazy(() => import('./pages/PendingInvoicesPage'));
const FinancialsPage = lazy(() => import('./pages/FinancialsPage'));
const CloseOffPage = lazy(() => import('./pages/CloseOffPage'));
const ReportsPage = lazy(() => import('./pages/ReportsPage'));
const PendingTimeEditsPage = lazy(() => import('./pages/PendingTimeEditsPage'));
const LiveTrackerPage = lazy(() => import('./pages/LiveTrackerPage'));
const MapPage = lazy(() => import('./pages/MapPage'));
const GuestReadyReportPage = lazy(() => import('./pages/GuestReadyReportPage'));
const PropertyPassportPage = lazy(() => import('./pages/PropertyPassportPage'));
const NotFound = lazy(() => import('./pages/NotFound'));
const SmokeTestPage = lazy(() => import('./pages/SmokeTestPage'));
const ClientPortalVerifyPage = lazy(() => import('./pages/ClientPortalVerifyPage'));
const ClientPortalLoginPage = lazy(() => import('./pages/ClientPortalLoginPage'));
const ClientPortalDashboardPage = lazy(() => import('./pages/ClientPortalDashboardPage'));
const ClientPortalPropertyPage = lazy(() => import('./pages/ClientPortalPropertyPage'));
const InstantQuotePage = lazy(() => import('./pages/InstantQuotePage'));

const queryClient = new QueryClient();

class AppErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  state = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-background px-10 py-12 text-destructive">
          <h2 className="text-2xl font-bold">App crashed</h2>
          <pre className="mt-4 whitespace-pre-wrap text-sm">{String(this.state.error)}</pre>
        </div>
      );
    }

    return this.props.children;
  }
}

function BrandedLoading() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-primary">
      <Logo variant="cream" className="h-14 w-auto" />
      <p className="text-primary-foreground/60 text-sm mt-3 animate-pulse">Loading…</p>
    </div>
  );
}

function ProtectedRoute({ children, allowedRoles }: { children: React.ReactNode; allowedRoles?: string[] }) {
  const { user, role, loading } = useAuth();

  if (loading || (user && role === undefined)) {
    return <BrandedLoading />;
  }

  if (!user) return <Navigate to="/login" replace />;
  if (role === 'client') return <Navigate to="/client-portal" replace />;
  if (allowedRoles && role && !allowedRoles.includes(role)) return <Navigate to="/dashboard" replace />;

  return <>{children}</>;
}

function SpaRedirectHandler() {
  const navigate = useNavigate();
  useEffect(() => {
    const redirect = sessionStorage.getItem('spa-redirect');
    if (redirect) {
      sessionStorage.removeItem('spa-redirect');
      navigate(redirect, { replace: true });
    }
  }, [navigate]);
  return null;
}

function RootRedirect() {
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const redirect = sessionStorage.getItem('spa-redirect');

  useEffect(() => {
    if (redirect) {
      sessionStorage.removeItem('spa-redirect');
      navigate(redirect, { replace: true });
    }
  }, [redirect, navigate]);

  if (redirect || loading) {
    return <BrandedLoading />;
  }
  // Logged in and the app was closed in the middle of something: go back to it.
  const resume = user ? readLastRoute(user.id) : null;
  if (resume) return <Navigate to={resume} replace />;
  // Logged in → go straight to dashboard; not logged in → login page.
  return <Navigate to={user ? '/dashboard' : '/login'} replace />;
}

function QuoteAcceptRedirect() {
  const { token } = useParams();
  return <Navigate to={`/quote-view/${token}`} replace />;
}

function AuthenticatedArea({ children }: { children: React.ReactNode }) {
  return (
    <AppErrorBoundary>
      <AuthProvider>{children}</AuthProvider>
    </AppErrorBoundary>
  );
}

function AppRoutes() {
  return (
    <Routes>
      {/* Phone OTP is the canonical login for everyone. /login-emergency
          is the legacy email+password page kept as a backdoor in case
          the OTP flow breaks (Twilio outage, dashboard misconfig, etc).
          Don't link to it from anywhere — admin uses it via direct URL. */}
      <Route path="/login" element={<AuthenticatedArea><PhoneLoginPage /></AuthenticatedArea>} />
      <Route path="/login-emergency" element={<LoginPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />

      {/* Old auth surfaces redirect to the unified phone login. */}
      <Route path="/auth/staff" element={<Navigate to="/login" replace />} />
      <Route path="/client-login" element={<Navigate to="/login" replace />} />

      <Route path="/" element={<AuthenticatedArea><RootRedirect /></AuthenticatedArea>} />

      {/* Public token routes */}
      <Route path="/client/:token" element={<MagicLinkPortalPage />} />
      <Route path="/client/:token/property/:id" element={<MagicLinkPropertyPage />} />
      <Route path="/feedback/:token" element={<FeedbackPage />} />
      <Route path="/quote/:token" element={<QuoteIntakePage />} />
      <Route path="/quote/:token/accept" element={<QuoteAcceptRedirect />} />
      <Route path="/quote-view/:token" element={<QuoteViewPage />} />
      <Route path="/staff-onboarding/:token" element={<StaffOnboardingPage />} />
      <Route path="/client/:token/schedule" element={<ClientSchedulePage />} />
      <Route path="/client/:token/rebook" element={<ClientRebookPage />} />
      <Route path="/client/:token/property/:id/rebook" element={<ClientRebookPage />} />
      <Route path="/cleaner/:token" element={<CleanerPortalPage />} />
      <Route path="/report/:token" element={<CleanReportPage />} />
      <Route path="/roster/:token" element={<RosterPage />} />
      <Route path="/book" element={<BookingPage />} />
      <Route path="/quote" element={<QuoteIntakePage />} />
      {/* Public instant-quote calculator — the marketing site's "Get Instant Quote" CTA. */}
      <Route path="/instant-quote" element={<InstantQuotePage />} />
      <Route path="/onboard" element={<Navigate to="/instant-quote" replace />} />
      <Route path="/contact" element={<Navigate to="/instant-quote" replace />} />
      <Route path="/get-quote" element={<Navigate to="/instant-quote" replace />} />
      {/* Legacy redirects — the marketing SMS + Airbnb rebook button send clients to
          these paths. Do not delete without also updating send-quote-link-sms edge
          function and GuestReadyReportPage. The /onboard path is the main marketing
          site's "Get a Quote" CTA (brightly.cleaning). */}
      <Route path="/residential-quote" element={<Navigate to="/quote" replace />} />
      <Route path="/airbnb" element={<Navigate to="/quote" replace />} />
      <Route path="/onboard" element={<Navigate to="/quote" replace />} />
      <Route path="/contact" element={<Navigate to="/quote" replace />} />
      <Route path="/get-quote" element={<Navigate to="/quote" replace />} />
      <Route path="/track/:jobId" element={<LiveTrackerPage />} />
      <Route path="/guest-report/:jobId" element={<GuestReadyReportPage />} />
      <Route path="/cleaner-onboarding" element={<AuthenticatedArea><CleanerOnboardingPage /></AuthenticatedArea>} />
      <Route path="/passport/:propertyId" element={<PropertyPassportPage />} />

      {/* Linen company portal (phone OTP, no Supabase session) */}
      <Route path="/linen-portal" element={<LinenPortalLoginPage />} />
      <Route path="/linen-portal/dashboard" element={<LinenPortalDashboardPage />} />

      {/* Client portal (SMS magic link session) */}
      {/* Clients sign in with phone OTP — a real session, same as staff. */}
      <Route path="/client-portal" element={<ClientPortalLoginPage />} />
      <Route path="/client-portal/verify" element={<ClientPortalVerifyPage />} />
      <Route path="/client-portal/dashboard" element={<ClientPortalDashboardPage />} />
      <Route path="/client-portal/property/:id" element={<ClientPortalPropertyPage />} />

      {/* Protected staff routes */}
      <Route element={<AuthenticatedArea><><ActiveClockBanner /><ProtectedRoute><AppLayout /></ProtectedRoute></></AuthenticatedArea>}>
        <Route path="/actions" element={<ProtectedRoute allowedRoles={['admin', 'head_cleaner']}><ActionsPage /></ProtectedRoute>} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/schedule" element={<SchedulePage />} />
        <Route path="/map" element={<ProtectedRoute allowedRoles={['admin', 'head_cleaner']}><MapPage /></ProtectedRoute>} />
        <Route path="/schedule/new" element={<ProtectedRoute allowedRoles={['admin', 'head_cleaner']}><AddJobPage /></ProtectedRoute>} />
        <Route path="/properties/new" element={<ProtectedRoute allowedRoles={['admin']}><PropertyFormPage /></ProtectedRoute>} />
        <Route path="/properties/:id" element={<ProtectedRoute allowedRoles={['admin', 'head_cleaner']}><PropertyProfilePage /></ProtectedRoute>} />
        <Route path="/properties/:id/edit" element={<ProtectedRoute allowedRoles={['admin']}><PropertyFormPage /></ProtectedRoute>} />
        <Route path="/forms/:formId" element={<FormDetailPage />} />
        <Route path="/jobs/:jobId" element={<JobDetailPage />} />
        <Route path="/jobs/:jobId/edit" element={<ProtectedRoute allowedRoles={['admin', 'head_cleaner']}><EditJobPage /></ProtectedRoute>} />
        <Route path="/jobs/:jobId/checklist" element={<JobChecklistPage />} />
        <Route path="/ai-assistant" element={<AIAssistantPage />} />
        {/* Quotes merged into the Clients hub (Stage 2). Old links land there. */}
        <Route path="/quoting" element={<Navigate to="/clients" replace />} />
        <Route path="/airbnb-quote" element={<ProtectedRoute allowedRoles={['admin']}><AirbnbQuotePage /></ProtectedRoute>} />
        <Route path="/pricing" element={<ProtectedRoute allowedRoles={['admin']}><PricingPage /></ProtectedRoute>} />
        <Route path="/staff" element={<ProtectedRoute allowedRoles={['admin']}><StaffPage /></ProtectedRoute>} />
        <Route path="/leads" element={<LeadPipelinePage />} />
        <Route path="/clients" element={<ProtectedRoute allowedRoles={['admin']}><ClientsPage /></ProtectedRoute>} />
        <Route path="/clients/:id" element={<ProtectedRoute allowedRoles={['admin']}><ClientDetailPage /></ProtectedRoute>} />
        <Route path="/settings" element={<ProtectedRoute allowedRoles={['admin']}><SettingsPage /></ProtectedRoute>} />
        <Route path="/requests" element={<ProtectedRoute allowedRoles={['admin']}><BookingRequestsPage /></ProtectedRoute>} />
        <Route path="/qc-audit" element={<ProtectedRoute allowedRoles={['admin', 'head_cleaner']}><QCAuditPage /></ProtectedRoute>} />
        <Route path="/bookings/suggestions" element={<ProtectedRoute allowedRoles={['admin']}><BookingSuggestionsPage /></ProtectedRoute>} />
        <Route path="/quotes/followups-pending" element={<ProtectedRoute allowedRoles={['admin']}><QuoteFollowupsPage /></ProtectedRoute>} />
        <Route path="/linen" element={<ProtectedRoute allowedRoles={['admin']}><LinenAdminPage /></ProtectedRoute>} />
        <Route path="/timesheets" element={<ProtectedRoute allowedRoles={['admin']}><TimesheetsPage /></ProtectedRoute>} />
        <Route path="/invoices/pending" element={<ProtectedRoute allowedRoles={['admin']}><PendingInvoicesPage /></ProtectedRoute>} />
        <Route path="/financials" element={<ProtectedRoute allowedRoles={['admin']}><FinancialsPage /></ProtectedRoute>} />
        <Route path="/close-off" element={<ProtectedRoute allowedRoles={['admin']}><CloseOffPage /></ProtectedRoute>} />
        <Route path="/reports" element={<ProtectedRoute allowedRoles={['admin', 'head_cleaner']}><ReportsPage /></ProtectedRoute>} />
        <Route path="/timesheets/pending-edits" element={<ProtectedRoute allowedRoles={['admin']}><PendingTimeEditsPage /></ProtectedRoute>} />
        <Route path="/profile" element={<CleanerProfilePage />} />
        <Route path="/my-cleans" element={<Navigate to="/my-jobs" replace />} />
        <Route path="/my-jobs" element={<MyJobsPage />} />
        <Route path="/clean/:jobId" element={<CleanWorkflowPage />} />
        {/* /clean/:jobId/complete is what the "Report Damage / Issue" button in
            CleanWorkflowPage opens. It is NOT the completion flow: cleans are
            finished by PhotoReportingWizard inside CleanWorkflowPage. Repointing
            this at the guided checklist broke damage reporting for cleaners on
            30 Jul, so it is back to the form it has always opened. The guided
            flow stays on its own route until it is properly integrated. */}
        <Route path="/clean/:jobId/complete" element={<CompletionFormPage />} />
        <Route path="/clean/:jobId/guided" element={<GuidedCompletionPage />} />
        <Route path="/clean/:jobId/done" element={<JobCompleteDonePage />} />
        <Route path="/jobs/:jobId/audit" element={<ProtectedRoute allowedRoles={['admin', 'head_cleaner']}><JobAuditPage /></ProtectedRoute>} />
        {/* cleaner-onboarding moved to public routes for token access */}
        <Route path="/availability" element={<AvailabilityPage />} />
        <Route path="/availability-old" element={<CleanerAvailabilityPage />} />
        <Route path="/my-score" element={<MyBrightlyScorePage />} />
        <Route path="/my-pay" element={<MyPaySummaryPage />} />
        <Route path="/qc" element={<ProtectedRoute allowedRoles={['admin', 'head_cleaner']}><HeadCleanerQCPage /></ProtectedRoute>} />
        <Route path="/qc/:jobId" element={<ProtectedRoute allowedRoles={['admin', 'head_cleaner']}><HeadCleanerQCAuditPage /></ProtectedRoute>} />
        <Route path="/smoke-test" element={<ProtectedRoute allowedRoles={['admin']}><SmokeTestPage /></ProtectedRoute>} />


      </Route>

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

const App = () => (
  <AppErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <SpaRedirectHandler />
          <Suspense fallback={<BrandedLoading />}>
            <AppRoutes />
          </Suspense>
        </BrowserRouter>
      </TooltipProvider>
    </QueryClientProvider>
  </AppErrorBoundary>
);

export default App;
