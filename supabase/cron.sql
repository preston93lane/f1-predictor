-- Schedules the f1-sync edge function every 30 minutes (pg_cron + pg_net are already
-- enabled on the project). Run once in the SQL editor, or let the MCP run it.
-- The bearer token is the project's public anon key, the same one the front end uses.
select cron.schedule(
  'f1-sync',
  '*/30 * * * *',
  $$ select net.http_post(
       url := 'https://jspnmcweqzzeliqiznxb.supabase.co/functions/v1/f1-sync',
       headers := '{"Content-Type":"application/json","Authorization":"Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpzcG5tY3dlcXp6ZWxpcWl6bnhiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMyMTYyMzksImV4cCI6MjEwODc5MjIzOX0.XY_-9L5u_e7oYh_C4_Jz8-WPSGpiHyWFHiSMW2yVTq8"}'::jsonb,
       body := '{}'::jsonb
     ) $$
);

-- To stop it: select cron.unschedule('f1-sync');
