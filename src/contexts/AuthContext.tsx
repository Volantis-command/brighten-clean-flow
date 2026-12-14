import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Session, User } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';

type AppRole = 'admin' | 'head_cleaner' | 'cleaner' | 'client';

interface AuthContextType {
  session: Session | null;
  user: User | null;
  profile: { full_name: string; email: string; avatar_url: string | null } | null;
  role: AppRole | null | undefined;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<{ error: any; role: AppRole | null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<AuthContextType['profile']>(null);
  const [role, setRole] = useState<AppRole | null | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  // Who is signed in right now, readable inside the auth listener.
  const userIdRef = useRef<string | null>(null);

  const fetchProfileAndRole = async (userId: string) => {
    try {
      const timeoutMs = 5000;
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), timeoutMs);

      const [profileRes, roleRes] = await Promise.all([
        supabase.from('profiles').select('full_name, email, avatar_url').eq('id', userId).maybeSingle(),
        supabase.rpc('get_user_role', { _user_id: userId }),
      ]);

      window.clearTimeout(timer);

      const resolvedRole = (roleRes.data as AppRole | null) ?? null;
      setProfile(profileRes.data ?? null);
      setRole(resolvedRole);
      return resolvedRole;
    } catch (err) {
      console.error('Failed to fetch profile/role:', err);
      setProfile(null);
      setRole(null);
      return null;
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let initialised = false;

    // Use INITIAL_SESSION event — fires immediately from localStorage, no network wait.
    // The old approach raced getSession() against a 3-second timeout; on mobile that
    // timeout could fire before a legitimate token refresh completed, bouncing logged-in
    // users back to /login. INITIAL_SESSION resolves from storage synchronously so
    // there is nothing to race.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      setSession(nextSession);
      const nextUser = nextSession?.user ?? null;

      // Same person, just a refreshed login. Supabase fires this every time the
      // app comes back to the front (switch to Messages and back, unlock the
      // phone). It used to wipe the role and show the loading screen, which
      // unmounted the page underneath: the open job closed and a half-filled
      // Add Job form was lost (BJ, 14 Dec 2026). Keep everything as it is.
      if (nextUser && nextUser.id === userIdRef.current) {
        if (event === 'USER_UPDATED') setUser(nextUser);
        if (event === 'INITIAL_SESSION') initialised = true;
        return;
      }

      userIdRef.current = nextUser?.id ?? null;
      setUser(nextUser);
      if (nextUser) {
        // role will be fetched by the user effect below
        setRole(undefined);
      } else {
        setProfile(null);
        setRole(null);
        setLoading(false);
      }
      if (event === 'INITIAL_SESSION') {
        initialised = true;
      }
    });

    // Safety net: if INITIAL_SESSION never fires (shouldn't happen with v2+),
    // stop the loading spinner after 8 seconds so the app doesn't hang.
    const safety = window.setTimeout(() => {
      if (!initialised) {
        console.warn('Auth INITIAL_SESSION never fired — releasing loading state');
        setLoading(false);
      }
    }, 8000);

    return () => {
      subscription.unsubscribe();
      window.clearTimeout(safety);
    };
  }, []);

  // Fetch profile & role whenever user changes
  // Keyed on the id, not the user object, so a refreshed login for the same
  // person does not refetch the role and flash the loading screen.
  const userId = user?.id ?? null;
  useEffect(() => {
    if (!userId) return;
    setLoading(true);
    fetchProfileAndRole(userId);
  }, [userId]);

  const signIn = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });

    if (error || !data.user) {
      return { error, role: null };
    }

    setLoading(true);
    const resolvedRole = await fetchProfileAndRole(data.user.id);
    return { error: null, role: resolvedRole };
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    userIdRef.current = null;
    setSession(null);
    setUser(null);
    setProfile(null);
    setRole(null);
  };

  return (
    <AuthContext.Provider value={{ session, user, profile, role, loading, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
