/**
 * Remember where someone was, so reopening the app puts them back there.
 *
 * On a phone the home-screen app can be shut down by iOS while it sits in the
 * background (checking a text, looking at the calendar). When it is opened
 * again it starts at "/" and used to land on the dashboard, so BJ had to find
 * the job again and start over (14 Dec 2026). The current page, including its
 * ?date=&view=&job= query, is saved on every move and restored on launch.
 */

const KEY = 'brightly:last-route';
// Long enough to cover "went to check something", short enough that opening
// the app the next morning starts fresh.
const MAX_AGE_MS = 6 * 60 * 60 * 1000;

// Pages that should never be reopened on launch.
const SKIP = ['/', '/login', '/login-emergency', '/dashboard'];

// Only the first landing after the app opens resumes. A later in-app link to
// "/" (a Back to dashboard button) means the dashboard, not the last page.
// Once any app page has been shown, the launch is over.
let launchOver = false;

export function saveLastRoute(path: string, userId: string | null | undefined) {
  if (!userId) return;
  launchOver = true;
  const bare = path.split('?')[0];
  if (SKIP.includes(bare)) {
    try { localStorage.removeItem(KEY); } catch { /* storage blocked */ }
    return;
  }
  try {
    localStorage.setItem(KEY, JSON.stringify({ path, userId, at: Date.now() }));
  } catch {
    // Private mode or full storage: nothing to restore later, nothing breaks.
  }
}

/** The saved page for this person, if it is recent and the app has just opened. */
export function readLastRoute(userId: string | null | undefined): string | null {
  if (!userId || launchOver) return null;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { path?: string; userId?: string; at?: number };
    if (!saved.path || saved.userId !== userId) return null;
    if (!saved.at || Date.now() - saved.at > MAX_AGE_MS) return null;
    if (!saved.path.startsWith('/') || saved.path.startsWith('//')) return null;
    return saved.path;
  } catch {
    return null;
  }
}
