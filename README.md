# Shelf — import book HTML, read, annotate, sync everywhere

Import your book `.html` files (like *The $100 Startup*) → they live in your private cloud library →
open on any device → pencil/highlight → notes and reading position sync live.

## Setup (≈5 min, free)

1. **Supabase**: create a free project at supabase.com.
2. **SQL Editor → New query** → paste `supabase/schema.sql` → Run.
3. **Authentication → Providers → Email**: turn **off** "Confirm email" (simplest; otherwise you must click an email link once).
4. **Project Settings → API**: copy *Project URL* and *anon public key* into `config.js`.
5. **Host it** (any static host):
   - GitHub Pages: push this folder to a repo → Settings → Pages → deploy from `main` / root.
   - or Netlify/Cloudflare Pages: drag-drop the folder.
6. Open the URL on every device, create an account once, sign in everywhere.
   On iPad: Share → Add to Home Screen.

## Use
- **+ Import book** → pick one or more book `.html` files (uploaded page-by-page; progress bar shown).
- Tap a book to open; it resumes at your last page.
- Apple Pencil/mouse draws, finger scrolls. Toolbar: pencil, colours, highlighter, thin/thick, eraser, undo, clear page, zoom, page jump.
- Top-right shows ✓ Saved / Saving… / ⚠ retrying. Offline edits are kept locally and pushed when you're back online.
- Edits on one device appear live on others.

## Notes
- Books are stored in a **private** bucket; only your account can read them (row-level security).
- Free tier = 1 GB storage ≈ 30 books of this size.
- Marks you already made inside the original book file (browser localStorage) can't be imported; new marks start fresh.
- Supported book format: the self-contained viewer HTML with a `const PAGES=[...]` array of base64 page images.
