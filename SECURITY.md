# Security: what you get, and the honest limits

**What protects the data.** Everything is stored in Supabase. Every table has Row Level Security that only allows
*signed-in team members* (`supabase/schema.sql`); someone who is not signed in gets nothing, even with the site's public key.
Sign-ups are switched off, so only people you add can get an account. Connections use HTTPS. Hard deletes are not
allowed from the app (rows are marked deleted), so a mistake or a rogue login can't erase the history of changes at the database level
(you can still lose data through edits; keep downloaded copies).

**Things to know**
- **Not end-to-end encrypted.** Supabase (the company) and anyone with access to your Supabase account can read the data. Use a strong password and 2-step login on your Supabase and GitHub accounts.
- **Admins and regular accounts.** Admins can see and change everything. A regular account sees the schedule, belts, rewards, 3D prints, JR notes, Drive folders and upcoming GBS. The shared database enforces this (`supabase/schema.sql`), not just hidden buttons: regular accounts are never sent past or undated leads, new inquiries or families' messages; can't change leads, the schedule (except a Ninja's belt, through a belt-up), parent details, Settings or Drive folders; and can't see the activity log, manage the team or replace all data. They can still add, edit and delete belt-ups, rewards, notes and 3D prints; every such change is in the activity log with who did it, and admins can restore deleted rows from it.
- **Parent codes (the parent page).** `parent.html` is the one thing visitors who are not signed in can use. It can only call `parent_view` with a code; a right code returns that one Ninja's first name, belt, JR notes and checklist statuses (and the skills list), a wrong one returns nothing. Codes are 12 random characters (about 10^18 possibilities, made with the database's secure random numbers), so guessing one is not realistic; Supabase also rate-limits requests. The `parent_codes` table itself can't be read from the website by anyone; only admins can make, replace or turn off a code, and that is in the activity log. The limits: anyone who has a code (a forwarded email, a shared device with "Remember" ticked) sees that Ninja's notes, so notes should be written for parents to read; replace the code if it gets out.
- **What is only hidden on screen.** Parents' email addresses: the app doesn't show them to regular accounts, but they are part of the family records (and of upcoming GBS) that every login's browser loads, so someone technical could find them. Give logins only to people you trust with that.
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
