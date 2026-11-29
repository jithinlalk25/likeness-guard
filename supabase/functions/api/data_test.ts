// Checks the test-event filter against Postgres itself, on literal rows (no table is
// read or written). Skipped when SUPABASE_DB_URL is not set.
import { assertEquals } from "jsr:@std/assert@1.0.13";
import postgres from "npm:postgres@3.4.5";
import { hiddenSql, loadClocks, realEvent, reviewRiskSql, stampConfirmedDrafts } from "./data.ts";
import { contentHidden } from "./logic.ts";

Deno.test({
  name: "realEvent hides only rows marked test: true",
  ignore: !Deno.env.get("SUPABASE_DB_URL"),
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });
    try {
      const rows = await sql<{ id: number }[]>`
        select id from (values
          (1, null::jsonb), (2, '{}'::jsonb), (3, '{"test": false}'::jsonb), (4, '{"n": 2}'::jsonb),
          (5, '{"test": true}'::jsonb), (6, '{"n": 1, "test": true}'::jsonb)
        ) as event (id, data)
        where ${realEvent(sql)}
        order by id`;
      assertEquals(rows.map((r) => r.id), [1, 2, 3, 4]);
    } finally {
      await sql.end();
    }
  },
});

Deno.test({
  name: "hiddenSql agrees with contentHidden() on every combination",
  ignore: !Deno.env.get("SUPABASE_DB_URL"),
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });
    const classes = [null, "adult", "news"], labels = [null, "safe", "suggestive", "sexual"];
    const cats = [null, "news", "morph", "ncii", "synthetic_ncii", "impersonation"];
    const rows = classes.flatMap((c) => labels.flatMap((l) => cats.map((k) => ({ c, l, k }))));
    try {
      for (const r of rows) {
        const verdict = r.k ? JSON.stringify({ category: r.k }) : null;
        const [{ hidden }] = await sql<{ hidden: boolean }[]>`
          select ${hiddenSql(sql)} as hidden
            from (select ${r.c}::text as domain_class, ${r.l}::text as nsfw_label, ${verdict}::text::jsonb as llm_verdict) t`;
        const expected = contentHidden({ domain_class: r.c as never, nsfw_label: r.l as never, llm_verdict: r.k ? { category: r.k } : null });
        assertEquals(hidden, expected, JSON.stringify(r));
      }
    } finally {
      await sql.end();
    }
  },
});

Deno.test({
  name: "clocks use the draft's own staged_at; confirm never stamps a needs-contact draft",
  ignore: !Deno.env.get("SUPABASE_DB_URL"),
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });
    const ROLLBACK = new Error("rollback");
    try {
      await sql.begin(async (tx) => {
        const db = tx as unknown as postgres.Sql;
        const [c] = await db<{ id: string }[]>`
          insert into cases (category, stage, staged_at) values ('impersonation', 'staged', now()) returning id`;
        const [ok, needs, waiting] = await db<{ id: string }[]>`
          insert into draft (case_id, route, due_hours, staged_at, check_report) values
            (${c.id}, 'it_rules', 168, now(), '{"ok": true, "failures": []}'),
            (${c.id}, 'take_it_down', 48, null, '{"ok": false, "failures": [], "needs_contact": true}'),
            (${c.id}, 'platform_form', 24, null, '{"ok": true, "failures": []}')
          returning id`;
        // Before confirm: only the draft with its own staged_at has a clock (no fallback to the case).
        assertEquals((await loadClocks(db, [c.id])).map((k) => k.draft_id), [ok.id]);
        await stampConfirmedDrafts(db, c.id);
        const rows = await db<{ id: string; staged: boolean }[]>`
          select id, staged_at is not null as staged from draft where case_id = ${c.id}`;
        const staged = Object.fromEntries(rows.map((r) => [r.id, r.staged]));
        assertEquals([staged[ok.id], staged[needs.id], staged[waiting.id]], [true, false, true]);
        assertEquals((await loadClocks(db, [c.id])).map((k) => k.draft_id).sort(), [ok.id, waiting.id].sort());
        throw ROLLBACK; // leave nothing behind
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await sql.end();
    }
  },
});

Deno.test({
  name: "reviewRiskSql ranks signals in order and scores plain items 0 (low bucket)",
  ignore: !Deno.env.get("SUPABASE_DB_URL"),
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });
    try {
      const rows = await sql<{ name: string; risk: number }[]>`
        select x.name, ${reviewRiskSql(sql)} as risk
          from (values
            ('plain',    'item', '{"category": "news"}'::jsonb, 'safe',   null::uuid, '{}'::text[], null::text, 'weak'),
            ('nulls',    'item', null, null, null, null, null, null),
            ('face',     'item', null, null, null, null, null, 'confident'),
            ('adult',    'item', null, null, null, null, 'adult', 'certain'),
            ('model',    'item', null, null, null, '{voice_model}', null, null),
            ('pdq',      'item', null, null, gen_random_uuid(), null, 'adult', 'certain'),
            ('sexual',   'item', null, 'sexual', null, '{likeness_model}', 'adult', 'certain'),
            ('scam',     'item', '{"category": "scam_ad"}', null, null, null, null, null),
            ('case',     'case', null, null, null, null, null, null)
          ) as x (name, kind, llm_verdict, nsfw_label, pdq_match_item_id, tags, domain_class, face_band)
          cross join lateral (select x.kind) t (kind)
          cross join lateral (select x.llm_verdict, x.nsfw_label, x.pdq_match_item_id, x.tags, x.domain_class, x.face_band)
            i (llm_verdict, nsfw_label, pdq_match_item_id, tags, domain_class, face_band)
         order by risk desc, x.name`;
      assertEquals(rows.map((r) => r.name), ["case", "scam", "sexual", "pdq", "model", "adult", "face", "nulls", "plain"]);
      assertEquals(rows.filter((r) => r.risk === 0).map((r) => r.name), ["nulls", "plain"]);
    } finally {
      await sql.end();
    }
  },
});
