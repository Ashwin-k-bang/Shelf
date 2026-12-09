-- Run once in Supabase → SQL Editor → New query → Run

create table if not exists public.books (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  page_count int not null,
  ratio real not null default 0.7731,
  ext text not null default 'webp',
  last_page int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.annotations (
  book_id uuid not null references public.books(id) on delete cascade,
  page int not null,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  strokes jsonb not null default '[]',
  device text,
  updated_at timestamptz not null default now(),
  primary key (book_id, page)
);

alter table public.books enable row level security;
alter table public.annotations enable row level security;

drop policy if exists "own books" on public.books;
create policy "own books" on public.books for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "own annotations" on public.annotations;
create policy "own annotations" on public.annotations for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- live sync between devices
alter publication supabase_realtime add table public.annotations;

-- private storage bucket for page images
insert into storage.buckets (id, name, public) values ('books', 'books', false)
on conflict (id) do nothing;

drop policy if exists "books read" on storage.objects;
drop policy if exists "books insert" on storage.objects;
drop policy if exists "books update" on storage.objects;
drop policy if exists "books delete" on storage.objects;
create policy "books read" on storage.objects for select to authenticated
  using (bucket_id = 'books' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "books insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'books' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "books update" on storage.objects for update to authenticated
  using (bucket_id = 'books' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "books delete" on storage.objects for delete to authenticated
  using (bucket_id = 'books' and (storage.foldername(name))[1] = auth.uid()::text);
