-- Moderation roles. 'user' is everyone; 'mod' can use moderation tools; 'admin' can also
-- do canvas-wide actions (reset, resize) and promote/demote mods.
-- Promote someone by hand for now:
--   update public.profiles set role = 'admin' where email = 'someone@example.edu';
alter table public.profiles
  add column if not exists role text not null default 'user'
  check (role in ('user', 'mod', 'admin'));
