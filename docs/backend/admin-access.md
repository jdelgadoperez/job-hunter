# Operator (admin) access to the hosted backend

The hosted feed's Supabase project has an **admin role** for its operator: a signed-in user on an
allowlist can read the internal tables and add companies for the worker to crawl. It exists so a
separate, private admin app can manage the shared crawl without the service-role key. That app is not
part of this repo. Nothing here grants new access to the anon key that ships in every client.

Schema: [`supabase/migrations/20261130190000_admin_access.sql`](../../supabase/migrations/20261130190000_admin_access.sql).

## What an admin can do

| Table | anon (feed clients) | authenticated, not an admin | authenticated admin |
| --- | --- | --- | --- |
| `postings`, `companies` | read | nothing | read |
| `scans`, `admin_company_overview` (view) | nothing | nothing | read |
| `submitted_companies` | nothing | nothing | read, add, update, delete |
| `admin_users` | nothing | own row only (none) | own row only |

The worker connects with the service role, which bypasses RLS, and is unaffected.

## Submitted companies

`submitted_companies` holds careers pages added by an admin. On each run the worker reads the
`active` rows as one more lead source (`src/backend/submitted-companies-source.ts`), after the shared
directory sources. They go through the same ATS resolution, SSRF guard and unscrapable-host skip as
any other lead, and their postings land in the public feed. An optional `website` column holds the
company's own site, which the admin app uses for the logo (display only; the worker never reads it).
Set `status = 'paused'` to stop crawling one without deleting it. A new row is picked up on the next
worker run (scheduled, or by hand from **Actions → scan-worker → Run workflow**).

## Setup (once, in the Supabase dashboard)

1. **Enable a sign-in provider.** Authentication → Sign In / Providers → GitHub (or email). Add the
   admin app's URL under Authentication → URL Configuration → Redirect URLs.
2. **Sign in once** from the admin app so Supabase creates your `auth.users` row.
3. **Allowlist yourself** in the SQL editor:

   ```sql
   insert into admin_users (user_id, note)
   select id, 'operator' from auth.users where email = '<your email>';
   ```

   The allowlist lives only in the database, never in this repo. Remove a row to revoke access.
4. **Consider disabling open sign-ups** (Authentication → Sign In / Providers → "Allow new users to
   sign up") after your account exists. A stranger who signs up gets no data either way, since every
   policy checks `admin_users`, but it keeps `auth.users` clean.

The admin app only needs the project URL and the **anon (publishable) key**, the same values a feed
client uses. Admin rights come from the signed-in session plus the allowlist, never from a secret in
the app.
