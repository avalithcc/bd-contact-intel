-- Supabase pg_cron + pg_net job for the LinkedIn post poll (/api/hiring/post-poll). Same shape as scripts/tender-portal-cron.sql:
-- a plain SQL script, NOT a Drizzle migration, because it reads the bearer token from Supabase Vault. NOT in vercel.json: Hobby
-- allows only daily crons. Run in the Supabase SQL Editor after owner approval.
--
-- WHY EVERY 30 MINUTES
-- One invocation handles what fits in POST_POLL_BUDGET_MS (140s): about 20-25 people at ~5-6s a Monid run. The first full pass over
-- the ~5546 leaders therefore needs ~240 invocations; at 48 a day that is about 5 days, i.e. ~$3.30 a day instead of ~$16.64 at once.
-- After that only ~185 people a day fall due (the 30-day refresh window, not this schedule, sets the steady-state spend of ~$16.64
-- a month), which is ~8 busy invocations a day; the other ~40 find nothing due and cost one usage read. A faster schedule would only
-- compress the first pass; the monthly spend cap is the backstop, never the pacer.
--
-- Slots are 30 minutes apart and a run ends well under 5 minutes, so invocations never overlap (and signal_linkedin_post_unique
-- makes an overlap harmless anyway).
--
-- Secret: the Vault entry NAMED `gmail_sync_cron_secret` (name only; the value, the app's CRON_SECRET, is never in this file).
-- Idempotent (safe to re-run). Revert:  select cron.unschedule('hiring-post-poll-30min');

select cron.unschedule('hiring-post-poll-30min')
where exists (select 1 from cron.job where jobname = 'hiring-post-poll-30min');

select cron.schedule(
  'hiring-post-poll-30min',
  '*/30 * * * *',
  $$
  select net.http_get(
    url := 'https://bd-contact-intel.vercel.app/api/hiring/post-poll',
    headers := jsonb_build_object(
      'Authorization',
      'Bearer ' || (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'gmail_sync_cron_secret'
      )
    ),
    timeout_milliseconds := 300000
  );
  $$
);

-- Verify it's scheduled:
--   select jobid, jobname, schedule, active from cron.job where jobname = 'hiring-post-poll-30min';
-- What each invocation did: read the Vercel logs, NOT net._http_response -- pg_net purges that within hours while a person
-- stays stamped for 30 days. Each run writes `post-poll summary {json}` (attempted / signalsNew / pending / failed /
-- stoppedEarly / haltReason / leftForNextRun, or refused + reason) and one `post-poll lead {json}` per discovery lead.
-- net._http_response is still useful for the HTTP status alone, for a few hours:
--   select status_code, created from net._http_response order by created desc limit 10;
-- Persons whose last poll failed or whose paid run is still unread:
--   select poll_error, count(*) from person_post_poll group by 1 order by 2 desc;
