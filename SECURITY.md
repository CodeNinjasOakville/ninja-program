# Security: what you get, and the honest limits

**What protects the data.** Everything is stored in Supabase. Every table has Row Level Security that only allows
*signed-in team members* (`supabase/schema.sql`); someone who is not signed in gets nothing, even with the site's public key.
Sign-ups are switched off, so only people you add can get an account. Connections use HTTPS. Hard deletes are not
allowed from the app (rows are marked deleted), so a mistake or a rogue login can't erase the history of changes at the database level
(you can still lose data through edits; keep downloaded copies).

**Things to know**
- **Not end-to-end encrypted.** Supabase (the company) and anyone with access to your Supabase account can read the data. Use a strong password and 2-step login on your Supabase and GitHub accounts.
- **Admins and regular accounts.** Every login can read everything and do the everyday work. Only admins can delete leads, take Ninjas off the roster, delete Ninja/family records, change Settings and Drive folders, replace all data, see the activity log and manage the team. These rules are enforced by the shared database (`guard_admin_only`, `guard_roster` in `supabase/schema.sql`), not just by hiding buttons. A regular account can still edit records and delete other rows (belt-ups, rewards, notes, a Ninja's extra classes); every such change is in the activity log with who did it, and admins can restore deleted rows from it. "Download a copy (.db)" is hidden from regular accounts, but every login can read all the data, so give logins only to people you trust to see it.
- **Locking.** An admin can lock a login on the Admin page: from the next request it reads and changes nothing (row level security), and the app stops within ~15 seconds. To remove a login for good, delete it in Supabase → Authentication → Users.
- **Activity log.** Written by database triggers (`log_activity`), readable by admins only, and nobody can edit or delete it from the app. Someone with your Supabase dashboard login could.
- **The code and the public key are public.** That's normal for this design: the `anon` key only identifies the project; the logins protect the data. Never put the `service_role` key anywhere in the repo.
- **Passwords:** Supabase enforces its own rules; the app asks for 12+ characters. Supabase rate-limits sign-in attempts.
- **Shared/public computers:** don't tick "Keep me signed in". The app signs out after inactivity (default 1 hour). Anyone at an unlocked, signed-in device sees everything. Malware or malicious browser extensions can read the screen.
- **Local copy:** while signed in, the working copy of the data is in the browser's memory only (not saved to disk by the app); signing out clears it.
- **Conflicts:** if two people edit the very same row at the same moment, the last save wins for that row.
- **Availability/backups:** free-plan projects pause after inactivity and have no automatic backups. Download copies regularly. The downloaded `.db` is unencrypted: protect or delete it.
- **Certificate template and logo are in the public repo.**
- GitHub Pages can't send security headers, so protections are a `<meta>` Content-Security-Policy (the page may only talk to itself and `*.supabase.co`) and a frame-buster.
- Tested with automated tests and a headless browser against a **simulated** Supabase; not an outside audit, and not yet run against your real project when this was written — do the smoke test in SETUP step 5.
