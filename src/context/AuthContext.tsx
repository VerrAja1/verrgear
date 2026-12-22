import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";
import type { Profile } from "../lib/format";
import { humanizeError } from "../lib/errors";

type AuthContextValue = {
  session: Session | null;
  profile: Profile | null;
  /** True while the persisted session is being restored on startup. */
  initializing: boolean;
  profileLoading: boolean;
  profileError: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (
    email: string,
    password: string,
    username: string,
  ) => Promise<{ needsEmailConfirmation: boolean }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<Profile | null>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * `supabase.auth.getSession()` reads from storage, but if the client is mid
 * refresh against an unreachable Auth endpoint the promise simply never settles.
 * That used to leave `initializing` true forever, so the shell rendered a splash
 * and every page that needs `profile.id` (Studio Overlay, Optimizer, Admin) sat
 * blank. A restore that has not answered in this many ms is treated as "no
 * session" — the popup can still sign in, and `onAuthStateChange` replaces it the
 * moment a real session lands.
 */
const SESSION_RESTORE_TIMEOUT_MS = 6000;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    void promise
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

async function fetchProfileWithRetry(attempts = 3): Promise<Profile> {
  let lastError: unknown = null;
  for (let i = 0; i < attempts; i += 1) {
    const { data, error } = await supabase.rpc("get_my_profile");
    if (!error && data) return data;
    lastError = error;
    // The signup trigger creates the profile in the same transaction as the user,
    // so a miss here is transient (or a real data problem) — retry briefly.
    if (error && !error.message.includes("PROFILE_NOT_FOUND")) break;
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw lastError ?? new Error("PROFILE_NOT_FOUND");
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    /** Set by `onAuthStateChange`; a late `getSession()` must not overwrite it. */
    let liveSessionSeen = false;

    void withTimeout(
      supabase.auth.getSession().then(({ data }) => data.session),
      SESSION_RESTORE_TIMEOUT_MS,
      null,
    ).then((restored) => {
      if (!active) return;
      // `onAuthStateChange` fires with SIGNED_IN / TOKEN_REFRESHED for a session
      // that is newer than whatever the restore read. Restoring afterwards would
      // clobber it (the classic "session becomes null on refresh" bug), so the
      // live value wins.
      if (!liveSessionSeen) setSession(restored);
      setInitializing(false);
    });

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      liveSessionSeen = true;
      setSession(nextSession);
      setInitializing(false);
    });

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, []);

  const userId = session?.user.id ?? null;

  useEffect(() => {
    if (!userId) {
      setProfile(null);
      setProfileError(null);
      setProfileLoading(false);
      return;
    }

    let cancelled = false;
    setProfileLoading(true);
    setProfileError(null);

    void fetchProfileWithRetry()
      .then((nextProfile) => {
        if (!cancelled) setProfile(nextProfile);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setProfile(null);
        setProfileError(humanizeError(error));
      })
      .finally(() => {
        if (!cancelled) setProfileLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Keep tier/license state fresh: a revoke (from any session) or lazy expiry changes the
  // row server-side. Pull quietly on focus and once a minute; failures keep the last profile.
  useEffect(() => {
    if (!userId) return;

    const sync = () => {
      if (document.visibilityState === "hidden") return;
      void fetchProfileWithRetry(1)
        .then((nextProfile) => {
          setProfile(nextProfile);
          setProfileError(null);
        })
        .catch(() => undefined);
    };

    window.addEventListener("focus", sync);
    const interval = window.setInterval(sync, 60_000);
    return () => {
      window.removeEventListener("focus", sync);
      window.clearInterval(interval);
    };
  }, [userId]);

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw new Error(humanizeError(error));
  }, []);

  const signUp = useCallback(async (email: string, password: string, username: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { username } },
    });
    if (error) throw new Error(humanizeError(error));
    return { needsEmailConfirmation: !data.session };
  }, []);

  const signOut = useCallback(async () => {
    const { error } = await supabase.auth.signOut();
    if (error) throw new Error(humanizeError(error));
    setProfile(null);
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!userId) return null;
    try {
      const nextProfile = await fetchProfileWithRetry();
      setProfile(nextProfile);
      setProfileError(null);
      return nextProfile;
    } catch (error) {
      setProfileError(humanizeError(error));
      throw new Error(humanizeError(error));
    }
  }, [userId]);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      profile,
      initializing,
      profileLoading,
      profileError,
      signIn,
      signUp,
      signOut,
      refreshProfile,
    }),
    [session, profile, initializing, profileLoading, profileError, signIn, signUp, signOut, refreshProfile],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth harus dipakai di dalam <AuthProvider>.");
  return context;
}
