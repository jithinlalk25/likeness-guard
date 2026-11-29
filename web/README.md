# Likeness Guard dashboard

Next.js static export (`output: "export"`) with Tailwind and shadcn/ui. No server code: it talks only to the
`login` and `api` Supabase Edge Functions (see the API contract types in `lib/types.ts`).

```bash
cp .env.example .env.local   # sets NEXT_PUBLIC_API_BASE
npm install
npm run dev                  # http://localhost:3000
npm run build                # static site in out/
```

- `app/(console)/`: signed-in screens (Overview, Live activity, Items, Cases, Case detail `/case/?id=…`, Exception queue,
  Settings, Evals, About, How it works). `app/login/`: sign-in.
- `lib/api.ts`: fetch wrapper. The session token is kept in `localStorage`; any 401 clears it and returns to `/login`.
- `lib/agents.ts`: each agent's icon, kind (code, ML, AI, person) and one-line role.
- Live data (overview, activity feed) refreshes every 15 s, only while the tab is visible.

Safety in the UI: no images of any kind, and links are shown as text (domain and a shortened path). "Open link" asks the
API for a short-lived signed redirect (`POST /api/link`) and opens it in a new tab, so the unredacted URL never appears
in the dashboard; image URLs can't be opened at all. Adult-content text is hidden, and "Send" only opens a preview.
There is no send button.
