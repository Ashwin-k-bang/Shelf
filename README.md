# My Library (synced)

## Deploy
1. Create a GitHub repo (e.g. `library`) and upload these files to its root.
2. Settings -> Pages -> Deploy from branch -> `main` / root.
3. Open `https://<user>.github.io/<repo>/`.
4. On each device tap **Set up sync**, or open `.../<repo>/#token=YOUR_TOKEN` once.
   Token: fine-grained, only this repo, Contents: Read and write.

`data/` is created automatically. Do not upload it yourself.

## Good to know
- A public repo means your imported pages and saved progress are public.
- Imported pages run inside the app and could read the token. Only import pages you trust.
- What syncs: page list, names, deletions, the pages, and each page's localStorage.
  IndexedDB or cookies used by a page do not sync.
- A page that is already open shows progress from another device after you reopen it.
- The same file imported separately on two devices appears twice. Delete one.
