import { createClient } from "https://esm.sh/@supabase/supabase-js@2.99.2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const anonKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY")!;
    const anonClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user: caller } } = await anonClient.auth.getUser();
    if (!caller) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const { data: isAdmin } = await adminClient.rpc("has_role", {
      _user_id: caller.id,
      _role: "admin",
    });
    if (!isAdmin) {
      return new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { action, email, role, full_name, phone, user_id, password, hourly_rate } = await req.json();

    // Helper to ensure onboarding record exists for a user
    async function ensureOnboarding(userId: string, name?: string, userEmail?: string) {
      // The admin already typed the mobile into the invite, and it is on the
      // profile by this point. Not seeding it made a new cleaner retype their
      // own number on step 1, next to a name and email filled in for them.
      // Reading it here rather than taking a parameter covers all three
      // callers, including the ensure_onboarding action.
      let seedPhone: string | null = null;
      try {
        const { data: prof } = await adminClient
          .from("profiles").select("phone").eq("id", userId).maybeSingle();
        seedPhone = (prof as any)?.phone || null;
      } catch { /* seeding is a convenience, never block onboarding for it */ }

      const { data: existing, error: existingError } = await adminClient
        .from("staff_onboarding")
        .select("id, onboarding_token, submitted_at, token_expires_at")
        .eq("user_id", userId)
        .maybeSingle();
      if (existingError) throw existingError;

      if (!existing) {
        const { data: created, error: createError } = await adminClient
          .from("staff_onboarding")
          .insert({
            user_id: userId,
            full_name: name || null,
            email: userEmail || null,
            phone: seedPhone,
            status: "pending",
            onboarding_version: "B-ABNB-HR-002-v1.0",
            token_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          })
          .select("onboarding_token")
          .single();
        if (createError) throw createError;
        return created.onboarding_token;
      }

      const expired = !existing.submitted_at
        && existing.token_expires_at
        && new Date(existing.token_expires_at).getTime() <= Date.now();
      if (expired) {
        const token = crypto.randomUUID();
        const { error: refreshError } = await adminClient
          .from("staff_onboarding")
          .update({
            onboarding_token: token,
            token_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id);
        if (refreshError) throw refreshError;
        return token;
      }

      return existing.onboarding_token;
    }

    if (action === "create_user") {
      const STAFF_ROLES = ["admin", "cleaner", "head_cleaner"] as const;
      const normalizePhone = (value?: string | null) => (value || "").replace(/\D/g, "");

      if (phone) {
        const { data: phoneProfiles } = await adminClient
          .from("profiles")
          .select("id, phone")
          .not("phone", "is", null);

        for (const profile of phoneProfiles || []) {
          if (normalizePhone((profile as any).phone) !== normalizePhone(phone)) continue;
          const { data: roles } = await adminClient
            .from("user_roles")
            .select("role")
            .eq("user_id", profile.id);
          const roleSet = new Set((roles || []).map((r: any) => r.role));
          const hasStaffRole = STAFF_ROLES.some((r) => roleSet.has(r));
          const isCreatingStaff = role !== "client";

          if (isCreatingStaff && roleSet.has("client") && !hasStaffRole) {
            return new Response(
              JSON.stringify({ error: "This phone number already belongs to a client account. Use a different phone number — staff and clients must be kept separate." }),
              { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          if (!isCreatingStaff && hasStaffRole) {
            return new Response(
              JSON.stringify({ error: "This phone number already belongs to a staff account. Use a different phone number — clients and staff must be kept separate." }),
              { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          // Login is by text code, matched on the mobile number, so two staff
          // on one number means one of them can never sign in as themselves.
          if (isCreatingStaff && hasStaffRole) {
            const { data: owner } = await adminClient
              .from("profiles").select("full_name").eq("id", profile.id).maybeSingle();
            const who = (owner as any)?.full_name || "another staff member";
            return new Response(
              JSON.stringify({ error: `That mobile number is already on file for ${who}. Every staff member needs their own number to log in.` }),
              { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }
        }
      }

      const { data: createData, error: createError } =
        await adminClient.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: { full_name: full_name || "" },
        });

      let newUserId: string;
      let existingUser = false;

      if (createError) {
        if (createError.message.includes("already been registered")) {
          // listUsers() returns ONE PAGE, 50 users, newest first. It is not the
          // whole table, and this code treated it as though it were.
          //
          // BJ, 6 Nov 2026: adding a client with his own address showed
          // "User not found". His admin account is the 95th newest of 96, so it
          // was never on page one, and an account that plainly exists looked
          // missing. The real answer, which he should have seen, is two checks
          // further down: an admin account cannot be reassigned.
          //
          // The comparison was also case sensitive against an address the
          // database stores lowercased, so a capital letter missed too.
          const target = (email || "").trim().toLowerCase();
          let existing: { id: string } | undefined;
          for (let page = 1; page <= 50; page++) {
            const { data: pageData, error: listErr } =
              await adminClient.auth.admin.listUsers({ page, perPage: 200 });
            if (listErr) {
              return new Response(JSON.stringify({ error: listErr.message }), {
                status: 400,
                headers: { ...corsHeaders, "Content-Type": "application/json" },
              });
            }
            existing = pageData.users.find(
              (u) => (u.email || "").toLowerCase() === target
            );
            if (existing) break;
            if (pageData.users.length < 200) break; // last page
          }
          if (!existing) {
            // Supabase refused the address as taken and then we could not find
            // it. Say that, rather than "User not found", which reads as though
            // the admin were searching for somebody.
            return new Response(
              JSON.stringify({ error: `${email} is already registered but the existing account could not be opened. Try a different email address.` }),
              { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }
          newUserId = existing.id;
          existingUser = true;

          // Guard: never overwrite an admin's role
          const { data: isExistingAdmin } = await adminClient.rpc("has_role", {
            _user_id: newUserId,
            _role: "admin",
          });
          if (isExistingAdmin) {
            return new Response(
              JSON.stringify({ error: "This email belongs to an admin account and cannot be reassigned." }),
              { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }
        } else {
          return new Response(JSON.stringify({ error: createError.message }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      } else {
        newUserId = createData.user.id;
      }

      // STRICT SEPARATION: staff and clients must NEVER share a profile.
      // If an existing auth user has roles on the "other side" of the
      // staff/client divide, reject — the admin must use a different email.
      if (existingUser) {
        const { data: existingRoles } = await adminClient
          .from("user_roles")
          .select("role")
          .eq("user_id", newUserId);
        const roleSet = new Set((existingRoles || []).map((r: any) => r.role));
        const isCreatingStaff = role !== "client";
        const hasClientRole = roleSet.has("client");
        const hasStaffRole = STAFF_ROLES.some((r) => roleSet.has(r));

        if (isCreatingStaff && hasClientRole && !hasStaffRole) {
          return new Response(
            JSON.stringify({ error: "This email already belongs to a client account. Use a different email — staff and clients must be kept separate." }),
            { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
        if (!isCreatingStaff && hasStaffRole) {
          return new Response(
            JSON.stringify({ error: "This email already belongs to a staff account. Use a different email — clients and staff must be kept separate." }),
            { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        // ADDING A CLIENT MUST NEVER TAKE OVER AN EXISTING ONE.
        //
        // BJ, 6 Nov 2026: added "Nathan Spowart" against an address that
        // already belonged to a client. It did not create anybody. It renamed
        // the existing account, overwrote their phone number, and handed the
        // new client the old one's property and six completed cleans.
        //
        // The function guarded admin accounts and it guarded the staff/client
        // divide, but client over client was wide open, and that is the one an
        // admin hits by accident: a familiar address typed from memory.
        //
        // Reuse is still correct for the "find_or_create_client" action, which
        // is how a quote attaches to somebody who already exists. It is never
        // correct here. This action is the Add Client button and it means new.
        if (!isCreatingStaff && hasClientRole) {
          const { data: owner } = await adminClient
            .from("profiles").select("full_name").eq("id", newUserId).maybeSingle();
          const who = (owner as any)?.full_name;
          return new Response(
            JSON.stringify({
              error: who
                ? `${email} is already the login for ${who}. Open that client to add a property, or use a different email address.`
                : `${email} already belongs to a client. Open that client to add a property, or use a different email address.`,
            }),
            { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        // ADDING STAFF MUST NEVER TAKE OVER AN EXISTING STAFF MEMBER EITHER.
        //
        // BJ, 23 Dec 2026: added Juan Arrieta with the placeholder email
        // unsure@unsure.com, then added Blanco Lenta with the same placeholder.
        // No second person was created. Juan's account was renamed "Blanco
        // Lenta", given her number, and Blanco's login link went out against
        // Juan's account. When Juan submitted his form it renamed the account
        // back, and Blanco vanished from the Staff page.
        //
        // The client-over-client hole above was closed on 6 Nov; staff over
        // staff was the same hole on the other side. Create Account means a
        // new person. Changing an existing person's role is done in Edit.
        if (isCreatingStaff && hasStaffRole) {
          const { data: owner } = await adminClient
            .from("profiles").select("full_name").eq("id", newUserId).maybeSingle();
          const who = (owner as any)?.full_name;
          return new Response(
            JSON.stringify({
              error: who
                ? `${email} is already the login for ${who}. Every staff member needs their own email address.`
                : `${email} already belongs to a staff member. Every staff member needs their own email address.`,
            }),
            { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        await adminClient
          .from("user_roles")
          .upsert({ user_id: newUserId, role }, { onConflict: "user_id,role" });
      } else {
        await adminClient.from("user_roles").insert({ user_id: newUserId, role });
      }

      // The Clients page splits people into Active clients and Leads using
      // profiles.lead_stage: active means lead_stage 'active', or they already
      // have a clean booked. A hand-added client has neither, so every client
      // created from an "Add Client" button landed in the LEADS tab and had to
      // be moved across by hand. Somebody an admin typed in deliberately is a
      // client, so say so at creation.
      const updates: Record<string, string | number> = {};
      if (phone) updates.phone = phone;
      if (full_name) updates.full_name = full_name;
      if (role === "client") updates.lead_stage = "active";
      // Set the pay rate at creation for staff. profiles.hourly_rate is the one
      // figure Timesheets and Payroll pay from; leaving it blank is how a new
      // cleaner ended up showing a rate nobody chose.
      const rate = Number(hourly_rate);
      if (role !== "client" && Number.isFinite(rate) && rate > 0 && rate <= 500) {
        updates.hourly_rate = Math.round(rate * 100) / 100;
      }
      if (Object.keys(updates).length > 0) {
        await adminClient.from("profiles").update(updates).eq("id", newUserId);
      }

      // Create onboarding record
      if (role !== 'client') {
        await ensureOnboarding(newUserId, full_name, email);
      }

      return new Response(
        JSON.stringify({ success: true, user_id: newUserId }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (action === "invite") {
      const { data: inviteData, error: inviteError } =
        await adminClient.auth.admin.inviteUserByEmail(email, {
          data: { full_name: full_name || "" },
        });
      if (inviteError) {
        return new Response(JSON.stringify({ error: inviteError.message }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const newUserId = inviteData.user.id;

      await adminClient
        .from("user_roles")
        .upsert({ user_id: newUserId, role }, { onConflict: "user_id,role" });

      if (phone) {
        await adminClient
          .from("profiles")
          .update({ phone, full_name })
          .eq("id", newUserId);
      }

      // Create onboarding record
      if (role !== 'client') {
        await ensureOnboarding(newUserId, full_name, email);
      }

      return new Response(
        JSON.stringify({ success: true, user_id: newUserId }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (action === "update_role") {
      await adminClient.from("user_roles").delete().eq("user_id", user_id);
      await adminClient.from("user_roles").insert({ user_id, role });

      const updates: Record<string, string> = {};
      if (full_name !== undefined) updates.full_name = full_name;
      if (phone !== undefined) updates.phone = phone;
      if (Object.keys(updates).length > 0) {
        await adminClient.from("profiles").update(updates).eq("id", user_id);
      }

      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ---- Lock out / restore access -------------------------------------
    // Locking keeps every record (jobs, hours, pay). It only stops the person
    // getting in: auth ban (blocks login codes and token refresh), every
    // session signed out, roster link revoked, any unused login link burned.
    // A mistaken second login on the same email (Lucy, 16 Dec) is locked too.
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });

    const upcomingJobCount = async (uid: string) => {
      const today = new Date().toISOString().slice(0, 10);
      const { count } = await adminClient
        .from("jobs")
        .select("id", { count: "exact", head: true })
        .or(`cleaner_1_id.eq.${uid},cleaner_2_id.eq.${uid},cleaner_3_id.eq.${uid},cleaner_4_id.eq.${uid}`)
        .gte("scheduled_date", today)
        .not("status", "in", "(cancelled,completed)");
      return count ?? 0;
    };

    if (action === "access_status") {
      if (!user_id) return json({ error: "user_id required" }, 400);
      const { data: got, error: gErr } = await adminClient.auth.admin.getUserById(user_id);
      if (gErr || !got?.user) return json({ error: gErr?.message ?? "User not found" }, 404);
      const bannedUntil = (got.user as { banned_until?: string | null }).banned_until ?? null;
      const locked = !!bannedUntil && new Date(bannedUntil) > new Date();
      return json({ locked, upcoming_jobs: locked ? await upcomingJobCount(user_id) : 0 });
    }

    if (action === "lock_access") {
      if (!user_id) return json({ error: "user_id required" }, 400);
      if (user_id === caller.id) return json({ error: "You can't lock yourself out." }, 400);

      const { data: targetIsAdmin } = await adminClient.rpc("has_role", { _user_id: user_id, _role: "admin" });
      if (targetIsAdmin) return json({ error: "Admins can't be locked out from here." }, 400);

      // The person's main login, plus any other login made on the same email.
      const ids = new Set<string>([user_id]);
      const { data: prof } = await adminClient.from("profiles").select("email").eq("id", user_id).maybeSingle();
      const profEmail = (prof?.email ?? "").trim();
      if (profEmail.includes("@")) {
        const { data: twins } = await adminClient.from("profiles").select("id").ilike("email", profEmail.replace(/[\\%_]/g, (c: string) => `\\${c}`));
        for (const t of twins ?? []) {
          const { data: twinIsAdmin } = await adminClient.rpc("has_role", { _user_id: t.id, _role: "admin" });
          if (!twinIsAdmin && t.id !== caller.id) ids.add(t.id);
        }
      }

      const failures: string[] = [];
      for (const id of ids) {
        const { error: banErr } = await adminClient.auth.admin.updateUserById(id, { ban_duration: "876000h" });
        if (banErr) {
          // A twin profile with no auth user is fine to skip; the main one is not.
          if (id === user_id) failures.push(banErr.message);
          continue;
        }
        const { error: sErr } = await adminClient.rpc("admin_revoke_user_sessions", { _user_id: id });
        if (sErr) failures.push(`sign-out: ${sErr.message}`);
      }
      const idList = [...ids];
      const now = new Date().toISOString();
      const { error: rErr } = await adminClient.from("cleaner_roster_tokens")
        .update({ revoked_at: now }).in("cleaner_id", idList).is("revoked_at", null);
      if (rErr) failures.push(`roster link: ${rErr.message}`);
      const { error: mErr } = await adminClient.from("staff_magic_tokens")
        .update({ used: true }).in("staff_id", idList).or("used.is.null,used.eq.false");
      if (mErr) failures.push(`login links: ${mErr.message}`);

      if (failures.length) return json({ error: `Lock-out incomplete: ${failures.join("; ")}` }, 500);
      return json({ success: true, locked: true, accounts: idList.length, upcoming_jobs: await upcomingJobCount(user_id) });
    }

    if (action === "restore_access") {
      if (!user_id) return json({ error: "user_id required" }, 400);
      // Only the main login comes back. A stray second login stays locked, and
      // the old roster link stays dead; send a fresh one if they need it.
      const { error: unErr } = await adminClient.auth.admin.updateUserById(user_id, { ban_duration: "none" });
      if (unErr) return json({ error: unErr.message }, 400);
      return json({ success: true, locked: false });
    }

    if (action === "remove") {
      await adminClient.from("user_roles").delete().eq("user_id", user_id);
      await adminClient.auth.admin.deleteUser(user_id);

      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "reset_password") {
      // Send password reset email
      const { error: resetErr } = await adminClient.auth.admin.generateLink({
        type: "recovery",
        email,
      });
      if (resetErr) {
        return new Response(JSON.stringify({ error: resetErr.message }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "set_password") {
      // Admin sets a new temporary password
      const { error: pwErr } = await adminClient.auth.admin.updateUserById(user_id, {
        password,
      });
      if (pwErr) {
        return new Response(JSON.stringify({ error: pwErr.message }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "mark_reviewed") {
      await adminClient
        .from("staff_onboarding")
        .update({
          admin_reviewed_at: new Date().toISOString(),
          admin_reviewed_by: caller.id,
          status: "reviewed",
          deployment_status: "reviewed",
        })
        .eq("user_id", user_id);

      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "ensure_onboarding") {
      // Only create staff_onboarding for staff roles, not clients
      const { data: userRoles } = await adminClient
        .from("user_roles")
        .select("role")
        .eq("user_id", user_id);
      const staffRoles = ['cleaner', 'head_cleaner', 'admin'];
      const isStaff = userRoles?.some((r: any) => staffRoles.includes(r.role));

      if (!isStaff) {
        return new Response(
          JSON.stringify({ success: false, error: "User is not a staff member" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const onboardingToken = await ensureOnboarding(user_id, full_name, email);
      return new Response(
        JSON.stringify({ success: true, token: onboardingToken }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (action === "find_or_create_client") {
      // STRICT SEPARATION: only reuse an existing profile if it ALREADY has
      // the client role. A profile with any staff role (admin/cleaner/
      // head_cleaner) must never be silently re-purposed as a client — that's
      // how staff names/contact details get overwritten by client data.
      let existingId: string | null = null;

      const findExistingClient = async (column: "email" | "phone", value: string) => {
        const { data: profile } = await adminClient
          .from("profiles")
          .select("id")
          .eq(column, value)
          .maybeSingle();
        if (!profile) return null;
        const { data: roles } = await adminClient
          .from("user_roles")
          .select("role")
          .eq("user_id", profile.id);
        const roleSet = new Set((roles || []).map((r: any) => r.role));
        const hasStaffRole = ["admin", "cleaner", "head_cleaner"].some((r) => roleSet.has(r));
        if (hasStaffRole) return null; // do NOT reuse staff profiles
        return profile.id as string;
      };

      if (email) existingId = await findExistingClient("email", email);
      if (!existingId && phone) existingId = await findExistingClient("phone", phone);

      if (existingId) {
        // Ensure they have the client role
        const { data: hasClientRole } = await adminClient
          .from("user_roles")
          .select("id")
          .eq("user_id", existingId)
          .eq("role", "client")
          .maybeSingle();
        if (!hasClientRole) {
          await adminClient.from("user_roles").insert({ user_id: existingId, role: "client" });
        }
        // Update profile fields if provided
        const updates: Record<string, string> = {};
        if (full_name) updates.full_name = full_name;
        if (phone) updates.phone = phone;
        if (Object.keys(updates).length > 0) {
          await adminClient.from("profiles").update(updates).eq("id", existingId);
        }
        return new Response(
          JSON.stringify({ success: true, user_id: existingId, existing: true }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      // Create new auth user with random password
      const randomPwd = crypto.randomUUID().slice(0, 16) + "Aa1!";
      const { data: newUser, error: createErr } =
        await adminClient.auth.admin.createUser({
          email: email || `client_${crypto.randomUUID().slice(0, 8)}@placeholder.local`,
          password: randomPwd,
          email_confirm: true,
          user_metadata: { full_name: full_name || "" },
        });

      if (createErr) {
        return new Response(JSON.stringify({ error: createErr.message }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const newId = newUser.user.id;
      await adminClient.from("user_roles").insert({ user_id: newId, role: "client" });

      const profileUpdates: Record<string, string> = {};
      if (full_name) profileUpdates.full_name = full_name;
      if (phone) profileUpdates.phone = phone;
      if (email) profileUpdates.email = email;
      // Same reason as the create_user path above: created against a property,
      // so they are a client, not a lead. An EXISTING profile is deliberately
      // left alone here, so this never reclassifies someone already triaged.
      profileUpdates.lead_stage = "active";
      await adminClient.from("profiles").update(profileUpdates).eq("id", newId);

      return new Response(
        JSON.stringify({ success: true, user_id: newId, existing: false }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(JSON.stringify({ error: "Invalid action" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
