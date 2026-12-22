// How long personal data is kept. Run once a day by
// .github/workflows/retention.yml through /api/cron/cleanup.
//
// 12 months (MONTHS) for everyone who was not selected:
//   - answers to forms: deleted 12 months after they were sent;
//   - member applications never approved (rejected, or left pending):
//     deleted 12 months after they were sent;
//   - the board's own copies of people (imported from the sheets, or added by
//     hand) who are not selected for the program: deleted 12 months after they
//     were created. Those that came from a form go with their answer;
//   - what the team wrote about a person on the board (notes, status, pairs)
//     goes when their last record does.
//   - a mentor's draft for the site (photo and bio) goes with their last
//     record on the board;
//   - the scores of the mentee selection go with the application they score.
// Longer, only what a purpose needs:
//   - approved applications stay as the record of who is a member and how
//     they joined, but after 12 months the answers to the sign-up questions
//     are dropped: name and email remain; the same for the old sheet's rows
//     kept on a member (member_sources), dropped 12 months after they were
//     answered;
//   - the board's copies of people selected for the program (selected or
//     paired) stay 24 months (MONTHS_PARTICIPANTS): reports, certificates, the
//     final event.
//   - the accounts of /app/ (Discord name, id, avatar and email), kept while
//     they are used: deleted 24 months (MONTHS_ACCOUNTS) after the last
//     sign-in. Not while they still own a poll, a form or a calendar, hold
//     permissions given by name, or scored in the mentee selection: deleting
//     would take those with them, so a person hands them over first.
//
// Each run leaves one line on the audit trail with the counts, never who.

const db = require('./db');
const audit = require('./crm/audit');
const members = require('./members');

const MONTHS = 12;
const MONTHS_PARTICIPANTS = 24;
const MONTHS_ACCOUNTS = 24;

async function cleanup() {
  const answers = await db.query(
    // The answer of someone selected for the program stays up to
    // MONTHS_PARTICIPANTS, with their board record (which goes with it).
    `delete from form_responses f
     where f.submitted_at < now() - make_interval(months => $1)
       and (
         f.submitted_at < now() - make_interval(months => $2)
         or not exists (
           select 1 from crm_records r
           join crm_people_state s on s.person_key = r.person_key
           where r.response_id = f.id and s.status in ('selected', 'matched')
         )
       )
     returning f.id`,
    [MONTHS, MONTHS_PARTICIPANTS]
  );
  const applications = await db.query(
    `delete from member_applications
     where status in ('rejected', 'pending') and created_at < now() - make_interval(months => $1)
     returning id`,
    [MONTHS]
  );
  const trimmed = await members.dropOldAnswers(MONTHS);
  const sheetRows = await db.query(
    `delete from member_sources
     where coalesce(received_at, created_at) < now() - make_interval(months => $1)
     returning id`,
    [MONTHS]
  );
  // A person is selected while the team has them as selected or paired: until
  // MONTHS_PARTICIPANTS their copies stay, the others go at MONTHS.
  const boardRecords = await db.query(
    `delete from crm_records r
     where r.origin in ('import', 'board')
       and (
         r.created_at < now() - make_interval(months => $2)
         or (
           r.created_at < now() - make_interval(months => $1)
           and not exists (
             select 1 from crm_people_state s
             where s.person_key = r.person_key and s.status in ('selected', 'matched')
           )
         )
       )
     returning r.id`,
    [MONTHS, MONTHS_PARTICIPANTS]
  );
  const forgotten = await forgetUnlisted();
  // A mentor's draft for the site (photo and bio) goes with their last record.
  // Not while the board is empty (before the first import): nothing to match.
  const { rows: any } = await db.query('select 1 from crm_records limit 1');
  const siteDrafts = any.length
    ? await db.query(
        `delete from crm_site_profiles p
         where not exists (select 1 from crm_records r where r.person_key = p.person_key)
         returning p.person_key`
      )
    : { rows: [] };
  // The mentee selection's scores go with the application they score: on the
  // board, or an answer to a form (the selection may read one directly; an
  // answer without an email is scored under its own id).
  const reviewScores = await db.query(
    `delete from review_scores s
     where not exists (select 1 from crm_records r
                       where r.person_key = s.person_key and r.source = 'mentees_applications')
       and not exists (select 1 from form_responses f
                       where f.deleted_at is null
                         and (f.respondent_key = s.person_key or 'response-' || f.id::text = s.person_key))
     returning s.person_key`
  );
  const accounts = await db.query(
    `delete from app_users u
     where u.kind = 'discord'
       and coalesce(u.last_login_at, u.created_at) < now() - make_interval(months => $1)
       and not exists (select 1 from polls p where p.owner_id = u.id)
       and not exists (select 1 from forms f where f.owner_id = u.id)
       and not exists (select 1 from calendars c
                       where c.owner_id = u.id and c.personal_of is null)
       and not exists (select 1 from user_permissions x
                       where x.user_id = u.id and cardinality(x.permissions) > 0)
       and not exists (select 1 from review_scores s where s.reviewer_id = u.id)
       and not exists (select 1 from interview_sessions i where i.interviewer_id = u.id)
     returning u.id`,
    [MONTHS_ACCOUNTS]
  );
  // The pre-screening and when an application came in, likewise.
  const gone = (table) =>
    db.query(
      `delete from ${table} s
       where not exists (select 1 from crm_records r
                         where r.person_key = s.person_key and r.source = 'mentees_applications')
         and not exists (select 1 from form_responses f
                         where f.deleted_at is null
                           and (f.respondent_key = s.person_key or 'response-' || f.id::text = s.person_key))
       returning s.person_key`
    );
  const prescreen = await gone('review_prescreen');
  await gone('review_arrivals');
  // The interviews go with the application, as the scores do.
  const interviewSessions = await gone('interview_sessions');
  const counts = {
    answers: answers.rows.length,
    applications: applications.rows.length,
    approvedTrimmed: trimmed,
    memberSheetRows: sheetRows.rows.length,
    boardRecords: boardRecords.rows.length,
    boardNotes: forgotten,
    siteDrafts: siteDrafts.rows.length,
    reviewScores: reviewScores.rows.length,
    accounts: accounts.rows.length,
    reviewPrescreen: prescreen.rows.length,
    interviews: interviewSessions.rows.length,
  };
  await audit.record({ id: null, name: 'retention job' }, 'retention-cleanup', null, {
    months: MONTHS,
    ...counts,
  });
  return counts;
}

/**
 * Drops what the team wrote about people who are no longer on the board: their
 * notes, their status and their ended pairings. Pairings still running stay.
 * Does nothing while the board has no records at all (before the first
 * import), so a board not filled yet loses nothing. Returns the notes dropped.
 */
async function forgetUnlisted() {
  const { rows } = await db.query('select 1 from crm_records limit 1');
  if (!rows.length) return 0;
  const listed = `exists (select 1 from crm_records r where r.person_key = %KEY%)`;
  const notes = await db.query(
    `delete from crm_notes n where not ${listed.replace('%KEY%', 'n.person_key')} returning n.id`
  );
  await db.query(
    `delete from crm_matches m
     where m.status = 'ended'
       and (not ${listed.replace('%KEY%', 'm.mentor_key')}
         or not ${listed.replace('%KEY%', 'm.mentee_key')})`
  );
  await db.query(
    `delete from crm_discord_links l
     where not ${listed.replace('%KEY%', 'l.person_key')}
       and not exists (
         select 1 from crm_matches m
         where m.status = 'active'
           and (l.person_key in (m.mentor_key, m.mentee_key) or l.person_key = any(m.co_mentors))
       )`
  );
  await db.query(
    `delete from crm_people_state s
     where not ${listed.replace('%KEY%', 's.person_key')}
       and not exists (
         select 1 from crm_matches m
         where m.status = 'active' and s.person_key in (m.mentor_key, m.mentee_key)
       )`
  );
  return notes.rows.length;
}

module.exports = { MONTHS, MONTHS_PARTICIPANTS, MONTHS_ACCOUNTS, cleanup };
