-- Manual operation, not a migration. Apply as the database administrator.
-- pg_cron records every scheduled run in cron.job_run_details and never purges
-- it. The pilot recovery worker runs every 10 seconds (about 8,600 log rows,
-- roughly 13 MB, per day), which filled the free-plan 500 MB database by
-- December 2026. This keeps two days of run history for debugging.
--
-- It deletes only scheduler run history. It does not touch application data,
-- messages, jobs, deduplication records, net._http_response or the schedules.
-- Applied to the development project on 2026-12-03.

-- One-off cleanup. Run each statement on its own; VACUUM cannot run in a
-- transaction block and briefly locks the log table while it rewrites it.
--   delete from cron.job_run_details where start_time < now() - interval '2 days';
--   vacuum full cron.job_run_details;

-- Daily retention (03:17 UTC). Re-running updates the job of the same name.
select cron.schedule(
  'purge-cron-run-history',
  '17 3 * * *',
  $job$delete from cron.job_run_details where start_time < now() - interval '2 days'$job$
);

-- Check: select jobname, schedule, active from cron.job order by jobid;
-- Size: select pg_size_pretty(pg_total_relation_size('cron.job_run_details'));
-- To stop retention: select cron.unschedule('purge-cron-run-history');
