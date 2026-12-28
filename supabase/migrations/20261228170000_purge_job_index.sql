-- Spec 0009, AC-25: the sweep asks once per club, every minute, whether
-- today's purge job is already there. Without an index each ask read the
-- whole jobs table, which only grows, so the sweep slowed with every club
-- and every day. The keys match the check in app.notice_sweep.
create index jobs_purge_day_idx
  on public.jobs ((payload ->> 'club_id'), (payload ->> 'local_date'))
  where kind = 'purge_notices';
