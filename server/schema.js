// Tables for the meeting polls. Every statement is idempotent so this can run
// on each cold start (see ensureSchema() in db.js). A change to an existing
// table needs an `alter table ... add column if not exists` here, not an edit
// of the `create table` — databases that already exist never re-run it.

module.exports = `
-- Two cold starts on an empty database would otherwise race to create the same
-- tables, and one of them would fail. The lock is held until this batch ends
-- (it runs as one implicit transaction) and is released automatically.
select pg_advisory_xact_lock(7262201);

create table if not exists polls (
  id uuid primary key default gen_random_uuid(),
  token text not null unique,
  title text not null,
  description text not null default '',
  location text not null default '',
  duration_minutes integer not null check (duration_minutes between 5 and 1440),
  timezone text not null default 'Europe/Rome',
  deadline timestamptz,
  hide_responses boolean not null default false,
  status text not null default 'open' check (status in ('open', 'closed', 'scheduled')),
  final_slot_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists poll_slots (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references polls(id) on delete cascade,
  starts_at timestamptz not null,
  unique (poll_id, starts_at)
);

create table if not exists poll_responses (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references polls(id) on delete cascade,
  name text not null,
  email text not null,
  edit_token text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists poll_responses_email
  on poll_responses (poll_id, lower(email));

-- Names too, so the answers table never shows two people under one name.
-- Names are stored with their whitespace collapsed (see cleanName in polls.js).
create unique index if not exists poll_responses_name
  on poll_responses (poll_id, lower(name));

-- value: 2 = yes, 1 = if needed, 0 = no
create table if not exists poll_votes (
  response_id uuid not null references poll_responses(id) on delete cascade,
  slot_id uuid not null references poll_slots(id) on delete cascade,
  value smallint not null check (value in (0, 1, 2)),
  primary key (response_id, slot_id)
);

-- Failed admin logins, for rate limiting. Old rows are pruned on each login.
create table if not exists login_attempts (
  ip text not null,
  attempted_at timestamptz not null default now()
);

create index if not exists login_attempts_ip on login_attempts (ip, attempted_at);

-- People who can sign in to /app/. 'discord' users are created on their first
-- Discord login; the single 'admin' user is the shared-password login.
create table if not exists app_users (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('admin', 'discord')),
  discord_id text unique,
  name text not null,
  avatar_url text,
  email text,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

create unique index if not exists app_users_one_admin on app_users (kind) where kind = 'admin';

insert into app_users (kind, name)
  select 'admin', 'Admin' where not exists (select 1 from app_users where kind = 'admin');

-- Every poll belongs to the user who created it. Polls from before accounts
-- existed go to the admin.
alter table polls add column if not exists owner_id uuid references app_users(id) on delete cascade;
create index if not exists polls_owner on polls (owner_id, created_at);
update polls set owner_id = (select id from app_users where kind = 'admin') where owner_id is null;

-- Site-wide settings edited from the admin's Settings page, e.g. 'smtp'.
create table if not exists app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- How each user wants to hear about their polls.
alter table app_users add column if not exists notify_channel text not null default 'email'
  check (notify_channel in ('email', 'discord', 'both', 'none'));
alter table app_users add column if not exists notify_email text;

-- Per poll: tell the owner about new answers (on by default), and whether
-- only invited people may answer.
alter table polls add column if not exists notify boolean not null default true;
alter table polls add column if not exists invite_only boolean not null default false;
alter table polls add column if not exists all_answered_at timestamptz;

-- Sharing a poll, as a form's answers are shared: the Discord roles
-- ([{ id, name }]) and the people by name ([{ discordId, name }]) who see it
-- and its answers (not the voters' emails, and changing nothing), and each
-- one's own choice about hearing of new answers ({ discordId: true|false }).
alter table polls add column if not exists share_roles jsonb not null default '[]';
alter table polls add column if not exists share_people jsonb not null default '[]';
alter table polls add column if not exists notify_choices jsonb not null default '{}';

-- Guests of an invite-only poll. Each gets a personal link carrying the token;
-- their answer is linked here once given.
create table if not exists poll_invites (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references polls(id) on delete cascade,
  email text not null,
  token text not null unique,
  response_id uuid references poll_responses(id) on delete set null,
  sent_at timestamptz,
  send_error text,
  created_at timestamptz not null default now()
);

create unique index if not exists poll_invites_email on poll_invites (poll_id, lower(email));

-- Who was emailed the calendar invite for the chosen time, so a change of
-- time can send them the cancellation; and the event's revision number.
alter table polls add column if not exists invited_to_meeting text[];
alter table polls add column if not exists meeting_sequence integer not null default 0;

-- A recurring meeting: { freq, interval, until, count } (see recurrence.js),
-- or null for a one-off.
alter table polls add column if not exists recurrence jsonb;

-- ── Content tool (/app/content/, server/content.js) ──────────────────────────

-- The Discord role ids a member held at their last sign-in (or last check
-- before publishing), which decide what they may publish.
alter table app_users add column if not exists roles text[] not null default '{}';

-- Which Discord role may do what with the site's content. permissions holds
-- keys from PERMISSIONS in server/permissions.js. Edited from the dashboard.
create table if not exists content_role_permissions (
  role_id text primary key,
  role_name text not null,
  permissions text[] not null default '{}',
  updated_at timestamptz not null default now()
);

-- Keys given to one person by name, on top of their roles' (server/permissions.js).
create table if not exists user_permissions (
  user_id uuid primary key references app_users(id) on delete cascade,
  permissions text[] not null default '{}',
  updated_at timestamptz not null default now()
);

-- Seminars and events published from the dashboard. entry is shaped like an
-- entry of data/events.yaml, so the site's templates read both the same way;
-- slug is its anchor on the page. Deleting only flags it, so it can be undone.
create table if not exists content_items (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('seminar', 'event')),
  slug text not null unique,
  day date not null,
  entry jsonb not null,
  deleted boolean not null default false,
  created_by uuid references app_users(id) on delete set null,
  updated_by uuid references app_users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists content_items_day on content_items (day);

-- Every save, delete and restore, with the entry as it was after it: the
-- history shown in the dashboard, and what "restore this version" goes back to.
create table if not exists content_versions (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references content_items(id) on delete cascade,
  action text not null check (action in ('create', 'update', 'delete', 'restore', 'import')),
  entry jsonb not null,
  user_id uuid references app_users(id) on delete set null,
  user_name text not null,
  created_at timestamptz not null default now()
);

create index if not exists content_versions_item on content_versions (item_id, created_at);

-- ── CRM board (/app/crm/, server/crm/) ───────────────────────────────────────

-- When the Discord roles above were last read from Discord: at sign-in, and
-- again before writes and, if older than a few minutes, before reads.
alter table app_users add column if not exists roles_checked_at timestamptz;

-- Raised to end every session of a user (server/auth.js): on sign-out, and
-- when they are no longer in the Discord server.
alter table app_users add column if not exists session_version integer not null default 0;

-- Who looked at or changed which CRM record. Append-only on purpose: the
-- triggers refuse any update, delete or truncate, so no bug or stray query
-- can rewrite the history. No foreign key to app_users for the same reason (a
-- cascade would be an update); user_name keeps the name as it was.
-- subject_key is the opaque person key (see server/crm/crypto.js), never an
-- email.
create table if not exists crm_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id uuid,
  user_name text not null,
  action text not null,
  subject_key text,
  detail jsonb
);

create index if not exists crm_audit_subject on crm_audit (subject_key, at);
create index if not exists crm_audit_user on crm_audit (user_id, at);

create or replace function crm_audit_append_only() returns trigger as $$
begin
  raise exception 'crm_audit is append-only';
end;
$$ language plpgsql;

drop trigger if exists crm_audit_no_change on crm_audit;
create trigger crm_audit_no_change before update or delete on crm_audit
  for each row execute function crm_audit_append_only();

drop trigger if exists crm_audit_no_truncate on crm_audit;
create trigger crm_audit_no_truncate before truncate on crm_audit
  for each statement execute function crm_audit_append_only();

-- The mentorship board's own records. A person is named only by their opaque
-- key (server/crm/crypto.js); who they are lives in the sheets.

-- Where each mentor or mentee is in the selection, when the team has moved
-- them; without a row the board works it out from the sheets.
create table if not exists crm_people_state (
  person_key text not null,
  kind text not null check (kind in ('mentor', 'mentee')),
  status text not null,
  track text check (track in ('projects', 'orientation', 'both')),
  owner_id uuid references app_users(id) on delete set null,
  updated_by uuid references app_users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (person_key, kind)
);

-- The team's notes, encrypted (AES-256-GCM, bound to the person key).
create table if not exists crm_notes (
  id uuid primary key default gen_random_uuid(),
  person_key text not null,
  body_encrypted text not null,
  author_id uuid references app_users(id) on delete set null,
  author_name text not null,
  created_at timestamptz not null default now()
);

create index if not exists crm_notes_person on crm_notes (person_key, created_at);

-- A mentor's draft for the public site: bio, a 400x400 JPEG, consent and the
-- entry being written, encrypted together.
create table if not exists crm_site_profiles (
  person_key text primary key,
  data_encrypted text not null,
  updated_by uuid references app_users(id) on delete set null,
  updated_by_name text,
  updated_at timestamptz not null default now()
);

-- The Discord account the team linked to a person of the board, for /mentee/
-- when their Discord email is not the one on the board. One person per account.
create table if not exists crm_discord_links (
  person_key text primary key,
  discord_id text not null unique,
  name_encrypted text not null,
  updated_by uuid references app_users(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- A mentor's entry as published on /mentorship/ from the board: public data,
-- so in clear. id is the entry's id there; a hidden row takes the
-- data/mentors.yaml entry of that id off the site. photo is the JPEG in
-- base64, kept only with the mentor's consent.
create table if not exists mentor_site_entries (
  id text primary key,
  person_key text,
  entry jsonb not null,
  photo text,
  photo_hash text,
  hidden boolean not null default false,
  published_by uuid references app_users(id) on delete set null,
  published_by_name text,
  published_at timestamptz not null default now()
);

-- Mentor and mentee pairs. Ending one keeps the row (status 'ended').
create table if not exists crm_matches (
  id uuid primary key default gen_random_uuid(),
  mentor_key text not null,
  mentee_key text not null,
  track text not null check (track in ('projects', 'orientation')),
  status text not null default 'active' check (status in ('active', 'ended')),
  created_by uuid references app_users(id) on delete set null,
  created_at timestamptz not null default now(),
  ended_at timestamptz
);

-- A mentee has at most one active mentor; a pair is active at most once.
create unique index if not exists crm_matches_one_per_mentee
  on crm_matches (mentee_key) where status = 'active';
create unique index if not exists crm_matches_pair
  on crm_matches (mentor_key, mentee_key) where status = 'active';
-- A project with co-mentors is one pair: the mentee with the project's first
-- mentor (mentor_key) and the others here, all of them its mentors.
alter table crm_matches add column if not exists co_mentors text[] not null default '{}';

-- ── Forms (/app/forms/, server/forms/) ──────────────────────────────────────

-- A form: who owns it, whether it takes answers, and its settings. The
-- questions are in form_versions; current_version is what the public sees.
create table if not exists forms (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  status text not null default 'draft' check (status in ('draft', 'open', 'closed')),
  opens_at timestamptz,
  closes_at timestamptz,
  settings jsonb not null default '{}',
  access_roles text[] not null default '{}',
  owner_id uuid references app_users(id) on delete set null,
  current_version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The questions, per version: an answer keeps the version it was given to, so
-- changing a form never breaks the answers it already has.
create table if not exists form_versions (
  form_id uuid not null references forms(id) on delete cascade,
  version integer not null,
  schema jsonb not null,
  created_at timestamptz not null default now(),
  primary key (form_id, version)
);

-- The answers, encrypted (AES-256-GCM, bound to the form and the response).
-- respondent_key is the opaque key of the email given, when there is one.
create table if not exists form_responses (
  id uuid primary key default gen_random_uuid(),
  form_id uuid not null references forms(id) on delete cascade,
  version integer not null,
  submitted_at timestamptz not null default now(),
  answers_encrypted text not null,
  respondent_key text,
  status text not null default 'new',
  assignee_id uuid references app_users(id) on delete set null,
  sheet_synced_at timestamptz,
  sheet_error text,
  deleted_at timestamptz
);

create index if not exists form_responses_form on form_responses (form_id, submitted_at);
create index if not exists form_responses_respondent on form_responses (form_id, respondent_key);

-- Each reviewer's scores for a response, and their note (encrypted).
create table if not exists form_reviews (
  response_id uuid not null references form_responses(id) on delete cascade,
  reviewer_key text not null,
  reviewer_name text not null,
  scores jsonb not null default '{}',
  note_encrypted text,
  updated_at timestamptz not null default now(),
  primary key (response_id, reviewer_key)
);

-- Public submissions, to limit them per address. The address is kept only as
-- an HMAC, and rows older than a day are deleted on every submission.
create table if not exists form_submit_attempts (
  ip_hash text not null,
  form_id uuid not null,
  at timestamptz not null default now()
);

create index if not exists form_submit_attempts_ip on form_submit_attempts (ip_hash, form_id, at);

-- ── Member applications (/app/members/, server/members.js) ───────────────────

-- One row per submission of the registration form. answers holds what the
-- form asked, as [{ label, value }], so the board shows any form as it is.
-- On approval the person gets join_token by email: following it links their
-- Discord account (discord_id) and adds them to the server with roles.
create table if not exists member_applications (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  requested_role text check (requested_role in ('participant', 'organizer')),
  answers jsonb not null default '[]',
  source text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  role text check (role in ('participant', 'organizer')),
  note text not null default '',
  decided_by uuid references app_users(id) on delete set null,
  decided_at timestamptz,
  join_token text unique,
  join_expires_at timestamptz,
  invite_sent_at timestamptz,
  invite_error text,
  discord_id text,
  discord_name text,
  joined_at timestamptz,
  join_error text,
  created_at timestamptz not null default now()
);

create index if not exists member_applications_created on member_applications (created_at);

-- Who applied, kept encrypted like the form answers (server/crm/crypto.js):
-- details_encrypted holds { name, email, answers }, bound to the row's id.
-- email_key, an opaque HMAC of the email, finds someone who applied twice.
-- The plain name, email and answers columns stay empty.
alter table member_applications add column if not exists details_encrypted text;
alter table member_applications add column if not exists email_key text;
alter table member_applications alter column name drop not null;
alter table member_applications alter column email drop not null;
create index if not exists member_applications_email_key on member_applications (email_key);

-- join_token holds the SHA-256 of the link's token, never the token itself:
-- the database alone cannot let anyone in. join_email_match: whether the
-- Discord account that used the link has the application's email (null when
-- Discord did not say).
alter table member_applications add column if not exists join_email_match boolean;

-- join_started_at: a click on the join link is being handled, until then. It
-- is a short lease, not the joined mark: a join cut short (Discord silent, the
-- function stopped) frees the link again once it runs out. joined_at is set
-- only once they are in, with discord_id.
alter table member_applications add column if not exists join_started_at timestamptz;

-- The people on the mentorship board (server/crm/records.js): one row per
-- answer, in the shape server/crm/sources.js gives a sheet's row, encrypted
-- and bound to the row's id. origin: 'import' (copied once from a Google
-- sheet), 'form' (an answer to a form linked to the board: it goes when the
-- answer goes) or 'board' (added by hand). person_key joins the lists.
create table if not exists crm_records (
  id uuid primary key,
  source text not null,
  person_key text,
  origin text not null check (origin in ('import', 'form', 'board')),
  response_id uuid references form_responses(id) on delete cascade,
  data_encrypted text not null,
  created_by uuid references app_users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists crm_records_source on crm_records (source, origin);
-- One person's records (opening them, changing their stage).
create index if not exists crm_records_person on crm_records (person_key);

-- What a member follows (server/follows.js): told about it, counted on their
-- home page. Topics: 'members' (the member applications board).
create table if not exists app_follows (
  user_id uuid not null references app_users(id) on delete cascade,
  topic text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, topic)
);

-- The community (server/community.js): the working groups, each with its
-- Discord role, which are tags on people and never permissions here; the
-- members (approved on the board, or imported once from the old sheet), their
-- details encrypted like an application's; and which group each is in, with
-- the level they take part at. The site's directory and its working groups
-- are built from these (/api/community), once switched on.
create table if not exists work_groups (
  id text primary key,
  title_en text not null,
  title_it text not null,
  description_en text not null default '',
  description_it text not null default '',
  discord_role_id text not null,
  sheet_column text,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into work_groups (id, title_en, title_it, description_en, description_it, discord_role_id, sheet_column, position) values
  ('mentorship', 'Mentorship', 'Mentorship', 'Runs the mentorship program: matches newcomers with experienced members and supports each cohort.', 'Gestisce il programma di mentorship: abbina chi inizia a membri esperti e segue ogni gruppo.', '1566885628547960922', 'Programma di mentorship', 1),
  ('governance-and-funding', 'Governance & funding', 'Governance e fundraising', 'Legal structure, finances, grants and relationships with funders.', 'Struttura legale, finanze, bandi e rapporti con i finanziatori.', '1566885774173933578', 'Governance, fundraising e finanze', 2),
  ('seminars', 'Seminars', 'Seminari', 'The research seminar series: speakers, schedule and streaming.', 'Il ciclo di seminari di ricerca: relatori, calendario e streaming.', '1566885852347633766', 'Seminari', 3),
  ('technical', 'Technical infrastructure', 'Infrastruttura tecnica', 'The website, internal tools and the Discord server.', 'Il sito, gli strumenti interni e il server Discord.', '1566885921062658079', 'Infrastruttura tecnica', 4),
  ('education', 'Education & outreach', 'Didattica e divulgazione', 'Courses, reading groups and learning materials on AI safety.', 'Corsi, gruppi di lettura e materiali didattici sull''AI safety.', '1566886054810615918', 'Didattica e divulgazione', 5),
  ('communications', 'Communications', 'Comunicazione', 'Newsletter, social media, press and the public voice of the organisation.', 'Newsletter, social, stampa e la voce pubblica dell''associazione.', '1566886132887724132', 'Comunicazione', 6),
  ('community', 'Community & networking', 'Comunità e networking', 'Welcomes new members and keeps the community connected, online and in the city groups.', 'Accoglie i nuovi membri e tiene unita la community, online e nei gruppi cittadini.', '1566887710659051550', 'Comunità e networking', 7),
  ('events', 'Events', 'Eventi', 'Organises meetups and events across Italy.', 'Organizza meetup ed eventi in tutta Italia.', '1566887735308845169', 'Eventi', 8)
on conflict (id) do nothing;

create table if not exists community_members (
  id uuid primary key,
  person_key text unique,
  discord_id text unique,
  role text not null default 'participant' check (role in ('participant', 'organizer')),
  publish boolean not null default false,
  details_encrypted text not null,
  source text not null check (source in ('sheet', 'application', 'board')),
  joined_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists member_groups (
  member_id uuid not null references community_members(id) on delete cascade,
  group_id text not null references work_groups(id) on delete cascade,
  level text not null check (level in ('coordination', 'stable')),
  primary key (member_id, group_id)
);

-- On an application: the tags chosen for the person ([{ group, level }]), and
-- whether it asks to join or, from a participant, to become an organizer.
alter table member_applications add column if not exists tags jsonb not null default '[]';
alter table member_applications add column if not exists kind text not null default 'join';
-- A join link taken before join_started_at existed, by someone who never got
-- in: free again (see join_started_at above).
update member_applications set joined_at = null
  where kind = 'join' and joined_at is not null and discord_id is null;

-- The form answer an application came from, so the board's decision shows
-- as the answer's tag (Approved, Rejected).
alter table member_applications add column if not exists response_id uuid;

-- Contacted: someone on the board asked the person for more details (by an
-- email sent from the board, or marked by hand when it went some other way)
-- before deciding. Still pending, but waiting on them rather than on us.
-- contact_emails counts the board's emails; what they said is not kept.
alter table member_applications add column if not exists contacted_at timestamptz;
alter table member_applications add column if not exists contacted_by uuid
  references app_users(id) on delete set null;
alter table member_applications add column if not exists contact_emails integer not null default 0;

-- ── The mentee selection (/app/review/, server/crm/review.js) ──────────────

-- Who may score the mentees: people picked by the panel's admins (holders of
-- review_admin). A reviewer sees only the anonymous applications and their
-- own scores, never the others' nor the summary.
create table if not exists review_reviewers (
  user_id uuid primary key references app_users(id) on delete cascade,
  added_by_name text not null,
  added_at timestamptz not null default now()
);

-- One reviewer's scores of one mentee, on the CV or on the answers: the grid's
-- criterion -> 1..5. conflict: they know the person and step aside. The
-- comment is encrypted, bound to the person, the part and the reviewer.
create table if not exists review_scores (
  person_key text not null,
  part text not null check (part in ('cv', 'answers')),
  reviewer_id uuid not null references app_users(id) on delete cascade,
  reviewer_name text not null,
  scores jsonb not null default '{}',
  conflict boolean not null default false,
  comment_encrypted text,
  updated_at timestamptz not null default now(),
  primary key (person_key, part, reviewer_id)
);

-- The sections of the selection are the admins' to name (review_settings):
-- a score's part is any section's key, no longer only cv or answers.
alter table review_scores drop constraint if exists review_scores_part_check;

-- The reasons a reviewer excluded the person for (a section's own list, say
-- "no ties with Italy"): their keys, kept apart from the scores.
alter table review_scores add column if not exists flags jsonb not null default '[]';

-- The pre-screening, before the sections: one decision per applicant, taken
-- by any reviewer it is given to (say "no ties with Italy"). Someone excluded
-- here is shown in no section; the admins can bring them back.
create table if not exists review_prescreen (
  person_key text primary key,
  decision text not null check (decision in ('pass', 'exclude')),
  reasons jsonb not null default '[]',
  reviewer_id uuid references app_users(id) on delete set null,
  reviewer_name text not null,
  decided_at timestamptz not null default now()
);

-- When the selection first saw each application (a form's answer: when it was
-- sent), to tell the reviewers what came in since their last visit while the
-- applications are still open.
create table if not exists review_arrivals (
  person_key text primary key,
  arrived_at timestamptz not null default now()
);

-- Each reviewer's visits: since is where "new since your last visit" counts
-- from, moved to the last visit once they have been away a while.
create table if not exists review_visits (
  reviewer_id uuid primary key references app_users(id) on delete cascade,
  last_at timestamptz not null default now(),
  since timestamptz not null default now()
);

-- The reminders to the reviewers before the deadline, each sent once.
create table if not exists review_reminders_sent (
  deadline timestamptz not null,
  lead_minutes int not null,
  reviewer_id uuid not null references app_users(id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (deadline, lead_minutes, reviewer_id)
);

-- The community's members and working groups got a permission of their own
-- (community), apart from the applications (members). Once, on each
-- database: whoever held members then keeps both. Later changes are the
-- Permissions page's.
do $$
begin
  if not exists (select 1 from app_settings where key = 'migration_community_key') then
    update content_role_permissions set permissions = array_append(permissions, 'community')
      where 'members' = any(permissions) and not ('community' = any(permissions));
    update user_permissions set permissions = array_append(permissions, 'community')
      where 'members' = any(permissions) and not ('community' = any(permissions));
    insert into app_settings (key, value) values ('migration_community_key', 'true');
  end if;
end $$;

-- Linking the members to their Discord accounts (server/community.js): who
-- they are there (username, display name) and a note, encrypted; and
-- whether someone checked they are not on Discord at all.
alter table community_members add column if not exists discord_info_encrypted text;
alter table community_members add column if not exists discord_absent boolean not null default false;

-- A difference between a member's tags and their roles on Discord that the
-- team looked at and left as it is: a role without the tag (extra), or a tag
-- without the role (missing). The check no longer lists it.
create table if not exists member_role_ok (
  member_id uuid not null references community_members(id) on delete cascade,
  group_id text not null references work_groups(id) on delete cascade,
  kind text not null check (kind in ('missing', 'extra')),
  primary key (member_id, group_id, kind)
);

-- The association's role (Partecipante, Organizzatore) on Discord against
-- the member's role here, a difference the team left as it is: missing (no
-- such role there) or differs (the other one there). Not listed again.
create table if not exists member_main_role_ok (
  member_id uuid not null references community_members(id) on delete cascade,
  kind text not null check (kind in ('missing', 'differs')),
  primary key (member_id, kind)
);

-- Someone on the Discord server with neither role and not on the board, whom
-- the team looked at and left as they are (a bot's owner, a guest): not
-- listed again.
create table if not exists discord_no_role_ok (
  discord_id text primary key,
  created_at timestamptz not null default now()
);

-- Who coordinates a working group is chosen on Working groups only. Once, on
-- each database: the coordination people declared on the forms and the old
-- sheet becomes taking part, so the coordinators are set from there.
do $$
begin
  if not exists (select 1 from app_settings where key = 'migration_coordinators') then
    update member_groups set level = 'stable' where level = 'coordination';
    insert into app_settings (key, value) values ('migration_coordinators', 'true');
  end if;
end $$;

-- Where each of a member's fields last came from ({ field: { source, at } },
-- server/member-merge.js): an import or an application fills gaps and newer
-- answers, never what the board set.
alter table community_members add column if not exists field_sources jsonb not null default '{}';

-- What a member came from, kept as it was: the old sheet's rows, encrypted and
-- bound to theirs. Keyed by the row's hash: the same sheet again adds nothing.
-- (Applications are read from member_applications, not copied.)
create table if not exists member_sources (
  id uuid primary key,
  member_id uuid not null references community_members(id) on delete cascade,
  kind text not null check (kind in ('sheet')),
  ref text not null,
  answers_encrypted text not null,
  received_at timestamptz,
  created_at timestamptz not null default now(),
  unique (member_id, kind, ref)
);

-- A role the board took away from a member (out of a group, made a
-- participant): to take off on Discord when the team applies the changes.
-- Gone once taken off, or when the tag is back.
create table if not exists discord_removals (
  member_id uuid not null references community_members(id) on delete cascade,
  role_id text not null,
  created_at timestamptz not null default now(),
  primary key (member_id, role_id)
);

-- The Discord role of a working group removed, or given another role: whoever
-- still holds it there is listed, to take it off.
create table if not exists discord_retired_roles (
  role_id text primary key,
  group_id text not null,
  title text not null,
  retired_at timestamptz not null default now()
);

-- A member who left the association (offboarded): kept as a record, off the
-- website, every role of theirs on Discord listed to take off. Restored, they
-- are a member again. archive_note says why, encrypted with their details.
alter table community_members add column if not exists archived_at timestamptz;
alter table community_members add column if not exists archive_note_encrypted text;

-- The members merged into this one (two records of the same person): their
-- history stays theirs on the audit trail, so it is read under these ids too.
alter table community_members add column if not exists merged_ids text[] not null default '{}';

-- Two members of the same name the team said are not the same person: not
-- offered for merging again. a < b.
create table if not exists member_not_duplicates (
  a uuid not null references community_members(id) on delete cascade,
  b uuid not null references community_members(id) on delete cascade,
  primary key (a, b)
);

-- The team's notes about a member, for the team only: encrypted, bound to the
-- note. Only their author removes them; they go with the member.
create table if not exists member_notes (
  id uuid primary key,
  member_id uuid not null references community_members(id) on delete cascade,
  author_id uuid,
  author_name text not null,
  body_encrypted text not null,
  created_at timestamptz not null default now()
);
create index if not exists member_notes_member on member_notes (member_id, created_at);

-- The local groups (server/local-groups.js): one per city, on their own board
-- (local_groups). Who leads each, their contacts, the WhatsApp link and the
-- notes are encrypted, bound to the row (details_encrypted, null until set).
-- What the community page's map shows of each is apart and public: shown or
-- not, its pin (x/y in the map's 0 0 420 560 viewBox) and its link, set from
-- Site content → Local groups (local_groups_site) and published from there.
create table if not exists local_groups (
  id uuid primary key,
  city text not null,
  status text not null default 'starting' check (status in ('starting', 'active', 'paused')),
  details_encrypted text,
  site_show boolean not null default false,
  site_link text not null default '',
  map_x real,
  map_y real,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by_name text
);

create unique index if not exists local_groups_city on local_groups (lower(city));

-- Once, on each database: the cities of data/community.yaml start the board,
-- on the map where they are, so publishing first changes nothing on the site.
do $$
begin
  if not exists (select 1 from app_settings where key = 'migration_local_groups_seed') then
    insert into local_groups (id, city, status, site_show, map_x, map_y) values
      (gen_random_uuid(), 'Genova', 'active', true, 90.6, 175.2),
      (gen_random_uuid(), 'Milano', 'active', true, 98.7, 125.8),
      (gen_random_uuid(), 'Padova', 'active', true, 187.5, 128.5),
      (gen_random_uuid(), 'Torino', 'active', true, 49.0, 144.3),
      (gen_random_uuid(), 'Trento', 'active', true, 162.5, 97.2),
      (gen_random_uuid(), 'Trieste', 'active', true, 250.3, 117.0),
      (gen_random_uuid(), 'Udine', 'active', true, 232.4, 97.0)
    on conflict do nothing;
    insert into app_settings (key, value) values ('migration_local_groups_seed', 'true');
  end if;
end $$;

-- ── Calendar (/app/calendar/, server/calendars.js) ───────────────────────────

-- The sub-calendars. Each has three levels of access, each given to every
-- member (<level>_all), to Discord roles ([{ id, name }]) and to people by
-- name ([{ discordId, name }]): view sees the events, edit also creates and
-- changes every event, manage also changes the calendar itself and who has
-- access. A public calendar is also seen by anyone, signed in or not, on
-- /calendar/ and through its fixed .ics link. announce: the Discord channels
-- its events are announced in by default ([{ channelId, name, minutes: [] }]).
-- system_key marks the two the site's content feeds (seminars, events).
create table if not exists calendars (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  description text not null default '',
  color text not null default '#00703a',
  timezone text not null default 'Europe/Rome',
  is_public boolean not null default false,
  view_all boolean not null default false,
  view_roles jsonb not null default '[]',
  view_people jsonb not null default '[]',
  edit_all boolean not null default false,
  edit_roles jsonb not null default '[]',
  edit_people jsonb not null default '[]',
  manage_all boolean not null default false,
  manage_roles jsonb not null default '[]',
  manage_people jsonb not null default '[]',
  announce jsonb not null default '[]',
  owner_id uuid references app_users(id) on delete set null,
  system_key text unique,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The events. Times are instants; an all-day event runs from the midnight
-- (UTC) of its first day to the one after its last, read as dates. A
-- repeating event has its rule (recurrence.js) and the starts it skips
-- (exdates, ISO strings); an occurrence changed on its own is a row of its
-- own, pointing at its series (series_id) and at the start it replaces
-- (recurrence_id). reminders: [{ minutes, channels: ['discord', 'email'] }],
-- chosen by whoever writes the event; announce: the Discord channels it is
-- announced in, null for its calendar's. An event copied from a seminar or
-- event of the site, or from a poll's chosen time, says so in source and
-- source_id, and is changed there only.
create table if not exists calendar_events (
  id uuid primary key default gen_random_uuid(),
  calendar_id uuid not null references calendars(id) on delete cascade,
  title text not null,
  description text not null default '',
  location text not null default '',
  video_kind text check (video_kind in ('link', 'discord')),
  video_url text not null default '',
  discord_channel_id text,
  discord_channel_name text,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  all_day boolean not null default false,
  timezone text not null default 'Europe/Rome',
  recurrence jsonb,
  exdates jsonb not null default '[]',
  series_id uuid references calendar_events(id) on delete cascade,
  recurrence_id timestamptz,
  reminders jsonb not null default '[]',
  announce jsonb,
  source text check (source in ('content', 'poll')),
  source_id text,
  sequence integer not null default 0,
  created_by uuid references app_users(id) on delete set null,
  updated_by uuid references app_users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists calendar_events_calendar on calendar_events (calendar_id, starts_at);
create index if not exists calendar_events_series on calendar_events (series_id);
create unique index if not exists calendar_events_source on calendar_events (source, source_id);

-- Who comes to an occurrence of an event: going, maybe or no.
create table if not exists calendar_rsvps (
  event_id uuid not null references calendar_events(id) on delete cascade,
  occurrence_start timestamptz not null,
  user_id uuid not null references app_users(id) on delete cascade,
  answer text not null check (answer in ('yes', 'maybe', 'no')),
  updated_at timestamptz not null default now(),
  primary key (event_id, occurrence_start, user_id)
);

-- Each member's choices: which calendars show on the dashboard, go into their
-- personal .ics link (feed_token) and send them reminders. selection:
-- { calendarId: { dashboard, ics, notify } }; a calendar not in it follows
-- the defaults (calendars.js, defaultChoice). advanced: one switch per calendar
-- and column; else the dashboard and the link go together and notify
-- applies to the same calendars.
create table if not exists calendar_prefs (
  user_id uuid primary key references app_users(id) on delete cascade,
  feed_token text not null unique,
  advanced boolean not null default false,
  notify boolean not null default false,
  selection jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

-- The reminders and announcements sent, so none goes twice: to a person
-- (user_id) or in a Discord channel (channel_id).
create table if not exists calendar_reminders_sent (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references calendar_events(id) on delete cascade,
  occurrence_start timestamptz not null,
  minutes integer not null,
  user_id uuid references app_users(id) on delete cascade,
  channel_id text,
  sent_at timestamptz not null default now()
);

create unique index if not exists calendar_reminders_once on calendar_reminders_sent
  (event_id, occurrence_start, minutes, coalesce(user_id::text, ''), coalesce(channel_id, ''));

-- One-off announcements of an occurrence in a Discord channel, apart from
-- the lead times (server/calendar-announce.js): "Announce now", or at a day
-- and time chosen. event_id is the series (or the single event);
-- outcome is null until the job (or the button) handles it.
create table if not exists calendar_announcements (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references calendar_events(id) on delete cascade,
  occurrence_start timestamptz not null,
  channel_id text not null,
  channel_name text not null,
  send_at timestamptz not null,
  outcome text check (outcome in ('sent', 'failed', 'skipped')),
  handled_at timestamptz,
  created_by uuid references app_users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists calendar_announcements_due on calendar_announcements (send_at)
  where outcome is null;
create index if not exists calendar_announcements_event on calendar_announcements
  (event_id, occurrence_start);

-- Which calendar a seminar or event of the site lands in: null for the
-- default one of its type, 'none' for none, else a calendar's id.
alter table content_items add column if not exists calendar_choice text;

-- ── People in the calendar: personal calendars, invitations, answers ────────

-- Each member's own calendar ("My calendar"): seen by them alone, not even
-- by calendar_admin. Their targeted events go there, and a poll's meeting
-- that names no other calendar.
alter table calendars add column if not exists personal_of uuid references app_users(id) on delete cascade;
create unique index if not exists calendars_personal on calendars (personal_of) where personal_of is not null;

-- Who sees who comes to an event of a calendar, by name: 'members' (whoever
-- sees the calendar), 'editors' (whoever changes it; the others the
-- numbers only) or 'counts' (the numbers only, for everyone but its editors).
-- The people invited to an event see each other whatever this says.
alter table calendars add column if not exists attendees_visible text not null default 'members';

-- The people invited to an event by name: a member (user_id) or an address
-- of anyone (email). Its answer is for the whole event (a link in the email,
-- the invite page); a member's answer to one occurrence (calendar_rsvps)
-- comes first for that occurrence. sent_at: when the invite was emailed.
create table if not exists calendar_invites (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references calendar_events(id) on delete cascade,
  user_id uuid references app_users(id) on delete cascade,
  email text,
  name text,
  answer text check (answer in ('yes', 'maybe', 'no')),
  answered_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  check (user_id is not null or email is not null)
);
create unique index if not exists calendar_invites_member on calendar_invites (event_id, user_id)
  where user_id is not null;
create unique index if not exists calendar_invites_address on calendar_invites (event_id, lower(email))
  where user_id is null;
create index if not exists calendar_invites_user on calendar_invites (user_id);
-- Who emailed it: invites to addresses are limited per member and day.
alter table calendar_invites add column if not exists sent_by uuid references app_users(id) on delete set null;

-- A member's own choices for one event: its organiser's reminders
-- ('calendar': as for its calendar, 'on', 'off') and their own reminders
-- (null: their calendar's, [] none, else [{ minutes, channels }]).
create table if not exists calendar_event_prefs (
  user_id uuid not null references app_users(id) on delete cascade,
  event_id uuid not null references calendar_events(id) on delete cascade,
  event_reminders text not null default 'calendar',
  own jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, event_id)
);

-- Left from when a poll's meeting went to Google Calendar: the meeting is the
-- app's own now (its emailed invite, its copy in a calendar of the app).
alter table polls drop column if exists calendar_event_id;
alter table polls drop column if exists calendar_event_link;
alter table polls drop column if exists meet_link;

-- The calendar a poll's chosen time lands in, if any.
alter table polls add column if not exists calendar_id uuid references calendars(id) on delete set null;

-- Once, on each database: the two calendars the site's seminars and events
-- feed, public, managed by whoever holds calendar_admin.
do $$
begin
  if not exists (select 1 from app_settings where key = 'migration_calendar_defaults') then
    insert into calendars (slug, name, description, color, is_public, view_all, system_key) values
      ('seminars', 'Seminars', 'The seminars of AI Safety for Italy.', '#00703a', true, true, 'seminars'),
      ('events', 'Events', 'The events of AI Safety for Italy.', '#2563eb', true, true, 'events')
    on conflict do nothing;
    insert into app_settings (key, value) values ('migration_calendar_defaults', 'true');
  end if;
end $$;
-- ── The interviews of the mentee selection (/app/review/interviews/,
-- server/crm/interviews.js) ──────────────────────────────────────────────────
-- New tables only: nothing above is changed. Who is interviewed is the
-- matching's shortlist of a project (app_settings matching_shortlists), read,
-- never written here.

-- Who may interview: people picked by the panel's admins (review_admin), a
-- list apart from the reviewers'.
create table if not exists interview_interviewers (
  user_id uuid primary key references app_users(id) on delete cascade,
  added_by_name text not null,
  added_at timestamptz not null default now()
);

-- A project's shortlist given to an interviewer: every mentee on it, or only
-- those listed (person keys), to split a shortlist between interviewers.
create table if not exists interview_assignments (
  id uuid primary key default gen_random_uuid(),
  project text not null,
  interviewer_id uuid not null references app_users(id) on delete cascade,
  mentee_keys jsonb,
  created_by_name text not null,
  created_at timestamptz not null default now(),
  unique (project, interviewer_id)
);

-- An interviewer's own order of the questions for a project, and their own
-- questions: what each of their interviews of it starts from. Not about any
-- mentee, so plain.
create table if not exists interview_plans (
  interviewer_id uuid not null references app_users(id) on delete cascade,
  project text not null,
  plan jsonb not null default '[]',
  own jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  primary key (interviewer_id, project)
);

-- One interview: a mentee, for a project, by an interviewer. The grid's
-- scores (criterion -> 1..5) and the order of the questions are plain (plan
-- null: not changed yet, the interviewer's plan for the project holds); the
-- timer is elapsed_seconds plus, while it runs, the time since running_since; the
-- notes, the transcript, the notes under each question and the comment are
-- encrypted, bound to the person, the project and the interviewer.
create table if not exists interview_sessions (
  person_key text not null,
  project text not null,
  interviewer_id uuid not null references app_users(id) on delete cascade,
  interviewer_name text not null,
  scores jsonb not null default '{}',
  plan jsonb,
  conflict boolean not null default false,
  done boolean not null default false,
  elapsed_seconds int not null default 0,
  running_since timestamptz,
  notes_encrypted text,
  transcript_encrypted text,
  answers_encrypted text,
  comment_encrypted text,
  held_on date,
  updated_at timestamptz not null default now(),
  primary key (person_key, project, interviewer_id)
);

-- The planned length of the interviews, in minutes, an interviewer may set
-- for a project (their plan) and for one interview; null: the admins' one.
alter table interview_plans add column if not exists duration int;
alter table interview_sessions add column if not exists duration int;

-- ── Mentee resources (/mentee/ and /app/resources/, server/resources.js) ────

-- Who signed in on /mentee/ with Discord (server/mentee-auth.js). Apart from
-- app_users on purpose: a mentee or mentor signing in there gets no account
-- of /app/, and a session of one table never names a row of the other.
create table if not exists resource_users (
  id uuid primary key default gen_random_uuid(),
  discord_id text not null unique,
  name text not null,
  avatar_url text,
  email text,
  roles text[] not null default '{}',
  roles_checked_at timestamptz,
  session_version integer not null default 0,
  last_login_at timestamptz,
  created_at timestamptz not null default now()
);
-- A test session of the direttivo, on dev only (mentee-auth.startTest): it
-- stands for that person of the board, as their mentee or as their mentor.
alter table resource_users add column if not exists test_key text;
alter table resource_users add column if not exists test_side text;

-- A project's budget. A project is the pairs of the projects track with the
-- same lead mentor (crm_matches.mentor_key, its key here), its mentees sharing
-- it. Without a row, or a null cap, the project has the default cap
-- (server/resources.js, DEFAULT_CAP_CENTS); a mentor's approval locks the row.
create table if not exists resource_caps (
  project_key text primary key,
  cap_cents integer check (cap_cents >= 0),
  updated_by uuid,
  updated_by_name text,
  updated_at timestamptz not null default now()
);

-- The Compute Cluster guide as the direttivo edits it on /app/resources/
-- (server/cluster-guide.js, server/resources.js). Empty: the guide is the
-- Markdown files of data/cluster-guide/; the first edit copies them here.
create table if not exists cluster_guide_pages (
  slug text primary key,
  position integer not null default 0,
  body text not null,
  updated_by uuid,
  updated_by_name text,
  updated_at timestamptz not null default now()
);

-- What a mentee asks for, and who decided what. status:
--   mentor     waiting for one of the project's mentors
--   board      approved by the mentor, waiting for the direttivo
--   approved   to buy or reimburse
--   paid       bought or reimbursed
--   rejected   by a mentor (mentor_*) or by the direttivo (board_*)
--   withdrawn  by the mentee, before it was approved
create table if not exists resource_requests (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references crm_matches(id) on delete cascade,
  requested_by uuid not null references resource_users(id) on delete cascade,
  requester_key text not null,
  title text not null,
  category text not null,
  amount_cents integer not null check (amount_cents > 0),
  reason text not null default '',
  link text,
  status text not null default 'mentor'
    check (status in ('mentor', 'board', 'approved', 'paid', 'rejected', 'withdrawn')),
  mentor_by uuid,
  mentor_name text,
  mentor_at timestamptz,
  mentor_note text,
  board_by uuid,
  board_name text,
  board_at timestamptz,
  board_note text,
  paid_by uuid,
  paid_name text,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists resource_requests_match on resource_requests (match_id, created_at);
create index if not exists resource_requests_by on resource_requests (requested_by, created_at);
-- A project's GPU budget on the Compute Cluster given by the direttivo
-- straight from the GPU pool (server/resources.js, setGpu): on top of what
-- its approved GPU requests add. Not part of the cap.
alter table resource_caps add column if not exists gpu_cents integer check (gpu_cents >= 0);

-- The project it counts against (resource_caps); match_id stays the pair of
-- the mentee who asked.
alter table resource_requests add column if not exists project_key text;
update resource_requests r set project_key = m.mentor_key
  from crm_matches m where r.project_key is null and m.id = r.match_id;
create index if not exists resource_requests_project
  on resource_requests (project_key, created_at);

-- The services the association offers every mentee and mentor (Zoom,
-- Claude…), shown on /mentee/ and kept by the direttivo. With \`access\`, the
-- card has a "Request access" button (resource_access); without, it only says
-- how to use it. Never a password: how to get one, at most. Hidden rather
-- than deleted, so the two below never come back once taken off.
create table if not exists resource_services (
  id uuid primary key default gen_random_uuid(),
  key text unique,
  name text not null,
  description text not null default '',
  how text not null default '',
  link text,
  access boolean not null default false,
  hidden boolean not null default false,
  position integer not null default 0,
  updated_by uuid,
  updated_by_name text,
  updated_at timestamptz not null default now()
);
insert into resource_services (key, name, description, how, access, position) values
  ('zoom', 'Zoom', 'The association''s Zoom, for your project''s calls.',
   'Write to us privately at info@ais4i.it with the day and time of your call: we send you the details.', false, 1),
  ('claude', 'Claude', 'Claude for your research and writing.',
   'Request access with the email you want it on. If you already have a Claude account on that email, you keep it: the association''s space appears beside your own, and you switch between them from the menu at the bottom left. When you accept the invitation, choose to keep both: moving your chats into our space cannot be undone. Otherwise give another email and start a new account.', true, 2)
on conflict (key) do nothing;
-- The first texts, placeholders, where nobody has changed them since.
update resource_services set how = 'Write to us privately at info@ais4i.it with the day and time of your call: we send you the details.'
  where key = 'zoom' and how = 'Ask the direttivo how to book it.';
update resource_services set how = 'Request access with the email you want it on. If you already have a Claude account on that email, you keep it: the association''s space appears beside your own, and you switch between them from the menu at the bottom left. When you accept the invitation, choose to keep both: moving your chats into our space cannot be undone. Otherwise give another email and start a new account.'
  where key = 'claude' and how = 'Request access: the direttivo adds you.';

-- Asking for a service: to the direttivo (for some, the mentor first). status: pending,
-- done (access given), declined.
create table if not exists resource_access (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references resource_services(id) on delete cascade,
  requested_by uuid not null references resource_users(id) on delete cascade,
  note text not null default '',
  status text not null default 'pending' check (status in ('pending', 'done', 'declined')),
  decided_by uuid,
  decided_name text,
  decided_at timestamptz,
  decided_note text,
  created_at timestamptz not null default now()
);
create unique index if not exists resource_access_one_pending
  on resource_access (service_id, requested_by) where status = 'pending';
-- A service that asks, with the request, the email of the account to add
-- (Claude's: the one they want it on). Claude asks unless the direttivo has
-- saved it since.
alter table resource_services add column if not exists ask_email boolean not null default false;
update resource_services set ask_email = true
  where key = 'claude' and not ask_email and updated_by is null;
alter table resource_access add column if not exists email text;
-- A service for mentees only (Claude's, unless the direttivo has saved it
-- since): mentors do not see it, and the mentee's request goes to one of
-- their mentors first. The request keeps the project (match_id) whose mentor
-- answers; approved, mentor_at is set and it reaches the direttivo, declined,
-- it is declined. Without match_id, straight to the direttivo.
alter table resource_services add column if not exists mentees_only boolean not null default false;
update resource_services set mentees_only = true
  where key = 'claude' and not mentees_only and updated_by is null;
alter table resource_access add column if not exists match_id uuid;
alter table resource_access add column if not exists mentor_by uuid;
alter table resource_access add column if not exists mentor_name text;
alter table resource_access add column if not exists mentor_at timestamptz;

-- ── ORFEO GPU hours (server/orfeo.js) ───────────────────────────────────────

-- The association's email address a mentee writes to ORFEO from, to ask for
-- their account: a service with "Request access", given by the direttivo
-- (resource_access, decided_note: the address). Shown in the ORFEO guide of
-- /mentee/, not among the tools.
insert into resource_services (key, name, description, how, access, mentees_only, position)
values
  ('ais4i_email', 'AI Safety for Italy email',
   'An address of the association. ORFEO gives accounts to people writing from an institution: write to them from this one.',
   'Request it: we create it and write you the address and how to sign in.', true, true, 3)
on conflict (key) do nothing;

-- A request for ORFEO GPU hours (category 'orfeo'): which GPU and how many
-- hours; its amount is hours × the GPU's price, fixed when asked.
alter table resource_requests add column if not exists gpu_type text;
alter table resource_requests add column if not exists gpu_hours numeric(10, 2);

-- The ORFEO usernames the monitor watches, each one mentee's on one project.
-- A mentee adds theirs on /mentee/ (pending); the direttivo confirms it
-- (active) before the monitor reads its jobs, or removes it. token_hash: the
-- sha256 of the token the mentee's checker (ais4i-orfeo) reads its hours with.
create table if not exists orfeo_accounts (
  username text primary key,
  resource_user_id uuid not null references resource_users(id) on delete cascade,
  person_key text not null,
  project_key text not null,
  status text not null default 'pending' check (status in ('pending', 'active', 'removed')),
  token_hash text,
  decided_name text,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists orfeo_accounts_one_per_person
  on orfeo_accounts (resource_user_id) where status <> 'removed';
create unique index if not exists orfeo_accounts_token on orfeo_accounts (token_hash);

-- The jobs of those usernames, as the monitor on ORFEO last saw them (sacct):
-- never their names, paths or command lines. project_key: the project the
-- username was on when the job first came in.
create table if not exists orfeo_jobs (
  job_id text primary key,
  username text not null,
  project_key text not null,
  partition text,
  gpu_type text,
  gpus integer not null default 0,
  cpus integer not null default 0,
  state text not null,
  qos text,
  submit_at timestamptz,
  start_at timestamptz,
  end_at timestamptz,
  elapsed_s integer not null default 0,
  timelimit_s integer,
  updated_at timestamptz not null default now()
);
create index if not exists orfeo_jobs_project on orfeo_jobs (project_key, gpu_type);

-- The pings sent, once each: a project's GPU type reaching a level (warn,
-- risk, over, unapproved) for the hours approved at the time (mark), or a
-- ping the direttivo sent by hand (kind 'manual').
create table if not exists orfeo_alerts (
  id uuid primary key default gen_random_uuid(),
  project_key text not null,
  gpu_type text not null default '',
  kind text not null,
  mark text not null default '',
  detail jsonb,
  sent_to integer not null default 0,
  created_by_name text,
  created_at timestamptz not null default now()
);
-- The checker's token of each mentee: made on /mentee/, it stands for that
-- mentee on that project. Installing the checker on ORFEO tells us their ORFEO
-- username with it (orfeo_accounts): nobody has to type it.
create table if not exists orfeo_tokens (
  resource_user_id uuid primary key references resource_users(id) on delete cascade,
  project_key text not null,
  person_key text not null,
  token_hash text not null unique,
  created_at timestamptz not null default now()
);
alter table orfeo_accounts add column if not exists installed_at timestamptz;
alter table orfeo_accounts add column if not exists last_seen_at timestamptz;
alter table orfeo_accounts add column if not exists checker_version text;

-- The jobs the mentee's checker (ais4i-orfeo sbatch) submitted and declared:
-- a GPU job the monitor sees without one went round the checker.
create table if not exists orfeo_declared (
  job_id text primary key,
  username text not null,
  gpu_type text,
  gpus integer not null default 0,
  minutes integer not null default 0,
  created_at timestamptz not null default now()
);

-- The CPU cores the checker declared (null: an older checker).
alter table orfeo_declared add column if not exists cpus integer;

create unique index if not exists orfeo_alerts_once
  on orfeo_alerts (project_key, gpu_type, kind, mark) where kind <> 'manual';
`;
