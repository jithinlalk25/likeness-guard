import Link from "next/link";
import { ArrowDown, Ban, CircleCheck, Clock, Cpu, Eye, Hand, ShieldCheck, Siren, Sparkles, type LucideIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AgentIcon, KindTag } from "@/components/agent";
import { PageHeader } from "@/components/page-header";
import { KindLegend } from "@/components/pipeline-strip";
import { AGENTS } from "@/lib/agents";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";

export const metadata = { title: "How it works · Likeness Guard" };

// Every example on this page is made up to illustrate a step. No real links, accounts or names.

/** What the AI does in a step, and what keeps it in check. */
interface AiUse {
  model: string;
  kind: "ai" | "ml";
  job: string;
  guard: string;
}

interface Step {
  agent: Agent;
  /** Shown instead of the agent's own name (e.g. "Staged" for the last step). */
  title?: string;
  when?: string;
  what: string;
  ai?: AiUse;
  example: React.ReactNode;
}

const ITEM_BELT: Step[] = [
  {
    agent: "scout",
    when: "every 15 min",
    what: "Runs each search source when it is due (YouTube in 8 languages, Google web, images, videos and news, Google Lens, Dailymotion, news feeds and more), within each source's daily budget. Saves every new link as an item.",
    example: (
      <>
        A YouTube search for <Mono>{"{name}"} investment app</Mono> returns 20 videos. 3 are new, so 3 items are saved. Her real name
        is filled in only inside the server; the code and logs only ever see <Mono>{"{name}"}</Mono>.
      </>
    ),
  },
  {
    agent: "sifter",
    what: "Drops repeats and her own accounts (the allowlist). Reads the page text and checks it for her name.",
    example: (
      <>
        Of the 3 new videos, one is on her official channel, so it is dropped. The video{" "}
        <Q>Subject A&apos;s secret: earn ₹50,000 a day with this app</Q> names her in the title, so it moves on.
      </>
    ),
  },
  {
    agent: "verifier",
    what: "Downloads the picture into memory, turns it into numbers and throws it away. 16 images per run.",
    ai: {
      model: "YuNet · AuraFace · NudeNet",
      kind: "ml",
      job: "Image models on a Modal worker. YuNet finds the faces. AuraFace turns each face into 512 numbers and compares them with her public reference photos. NudeNet labels the image safe, suggestive or sexual. A PDQ fingerprint (plain code) spots copies.",
      guard: "In memory only: images are never stored, never shown and never sent to Claude.",
    },
    example: (
      <>
        Thumbnail: 1 face, similarity <Mono>0.71</Mono> to her reference photos, so the band is <B>certain</B> (0.60 or more). Safety
        label <Mono>safe</Mono>. Fingerprint saved. The image is gone.
      </>
    ),
  },
  {
    agent: "analyst",
    what: "Reads the page text and the scores and says what the item looks like.",
    ai: {
      model: "Claude Haiku 5.5",
      kind: "ai",
      job: "Classifies the item with structured output (a JSON schema): category, news / parody / minor-risk flags, a recommendation, a confidence and up to 3 reasons.",
      guard: "Never sees the image; her name is replaced with “Subject A”; page text is treated as untrusted data. Its verdict is one input to the gate, not the decision.",
    },
    example: (
      <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap">{`category: scam_ad
recommendation: approve · confidence: high
reasons:
 - Uses Subject A's face to sell a trading app
 - Promises guaranteed daily returns
 - Not one of her official accounts`}</pre>
    ),
  },
  {
    agent: "gatekeeper",
    what: "Plain code, the gate() function, decides one of four exits: auto, review, ignore or minor stop. The AI's verdict is only one input. It can hold an item back but can never make it automatic on its own.",
    example: (
      <>
        Rule <B>A3</B> “scam ad with certain face match” fires: the Analyst said scam ad <i>and</i> code saw a certain face match. Exit:{" "}
        <Exit route="auto" />
      </>
    ),
  },
  {
    agent: "clusterer",
    what: "Groups copies into one case: the same image (fingerprint match), the same account, or, for automatic intimate items on a website, the same site. Otherwise it opens a new case.",
    example: <>The thumbnail&apos;s fingerprint matches 2 other scam videos already found, so all 3 become one case: “Scam ad · 3 items”.</>,
  },
];

const CASE_BELT: Step[] = [
  {
    agent: "clerk",
    what: "Builds the evidence pack for each item: page headers, page text, the domain's registration record (RDAP) and SHA-256 hashes. All of it is sealed with one manifest hash, so later changes would show.",
    example: (
      <>
        3 evidence records per video, sealed as <Mono>manifest sha256 9f2c…e71a</Mono>.
      </>
    ),
  },
  {
    agent: "counsel",
    what: "Code picks the legal routes from a registry (IT Rules 2026, TAKE IT DOWN Act, platform forms) and builds each notice from a fixed template.",
    ai: {
      model: "Claude Sonnet 5.5",
      kind: "ai",
      job: "Writes only the facts of the notice: what the content is, why it is abusive and which evidence supports each point.",
      guard: "Never sees images, links or names. All legal wording is in the templates, and the Checker verifies every fact.",
    },
    example: (
      <>
        Routes: <B>IT Rules 2026 grievance</B> (scam ads, 7 days), <B>YouTube privacy complaint</B> and <B>Google legal removal</B>. Claude
        writes: <Q>The videos use Subject A&apos;s face, without consent, to promote an investment app with false promises of returns.</Q>
      </>
    ),
  },
  {
    agent: "checker",
    what: "Code checks that every link, email, date, hash and platform name in the notice appears in the evidence. Anything that doesn't match sends the case to the exception queue.",
    example: (
      <>
        All 3 links and 3 hashes are found in the evidence. <CircleCheck className="inline size-3.5 text-success" aria-hidden /> Passed. (If
        Claude had invented a date, the case would go to review.)
      </>
    ),
  },
  {
    agent: "system",
    title: "Staged",
    what: "The checked notice waits, ready to file. Filing is switched off until there is a signed mandate; in production a Filer agent sends it. “Send” only opens a preview.",
    example: <>3 notices ready, staged 15 minutes after the first video was found.</>,
  },
  {
    agent: "watcher",
    when: "every 6 h",
    what: "Re-checks staged links (up to 60 every 6 hours): still up, or taken down?",
    example: <>6 hours later: all 3 videos still online. The case shows the dates.</>,
  },
];

const SIDE: Step[] = [
  {
    agent: "human",
    what: "Resolves each held item: confirm (it's harm), false positive, whitelist (a genuine account, never flag it again) or leave alone.",
    example: <>The “uncertain” edited photo from the exception exit is confirmed, the item joins a confirmed case, and Belt 2 builds its notice.</>,
  },
  {
    agent: "investigator",
    what: "On request, researches a held item and recommends a decision, showing each step it took.",
    ai: {
      model: "Claude Sonnet 5.5 · tool-use agent",
      kind: "ai",
      job: "An agent loop: it chooses its own steps with 4 read-only tools (case facts, web search, page text, domain lookup) over up to 4 rounds, then writes a recommendation with reasons.",
      guard: "Read-only: it changes nothing. 3 searches per run, 10 runs a day.",
    },
    example: (
      <>
        Looks up the case → domain lookup: <Q>registered 9 days ago</Q> → reads the page: <Q>limited offer, pay to join</Q> → recommends{" "}
        <B>confirm</B>: a likely scam on a brand-new site.
      </>
    ),
  },
];

const EXITS: { route: string; title: string; what: string; example: string; tone: string }[] = [
  {
    route: "auto",
    title: "Acted on by code",
    what: "The evidence is clear-cut, so it goes straight to a confirmed case (Clerk → Counsel → Checker → staged) with no person needed.",
    example: "The scam-ad video above: scam ad + certain face match (rule A3).",
    tone: "border-success/40 bg-success/5",
  },
  {
    route: "review",
    title: "To the exception queue",
    what: "Something is uncertain. The item joins an unconfirmed case and a task appears in the Exception queue.",
    example: "An edited photo on an unknown website, but the face match is only “uncertain” (0.45). Rule R5, weak face.",
    tone: "border-ai/40 bg-ai/5",
  },
  {
    route: "ignore",
    title: "Left alone by code",
    what: "Nothing ties it to her, or there is no sign of harm. It stays on record with its reasons, and it can be sent back to the exception queue.",
    example: "A film review on a news site; the Analyst says legitimate news and the image is safe. Rule R2c.",
    tone: "border-border bg-muted/40",
  },
  {
    route: "minor_stop",
    title: "Hard safety stop",
    what: "A minor may be involved. Only the link and the route are kept, nothing else is processed or opened, and the page points to the proper hotlines.",
    example: "The page text suggests a school student is shown. Rule R1, which runs before every other rule.",
    tone: "border-warning/40 bg-warning/5",
  },
];

const AGENTIC: { icon: LucideIcon; title: string; text: string }[] = [
  { icon: Clock, title: "Always on", text: "Scheduled jobs run the belts every 2, 5 and 15 minutes and every 6 hours. No one presses a button." },
  { icon: Cpu, title: "Code decides, AI advises", text: "A pure, tested rules function makes every decision. The AI can hold an item back, or let it be left alone in three narrow, code-checked cases; it can never make an item automatic." },
  { icon: Hand, title: "Exceptions, not hand-offs", text: "Every case goes through on its own; uncertain ones go to an exception queue, where the Investigator does the research." },
  { icon: Ban, title: "Hard limits", text: "Nothing is ever sent, a possible minor stops everything, and Claude is capped at $5 a day in code." },
];

export default function HowItWorksPage() {
  return (
    <>
      <PageHeader
        title="How it works"
        description="Follow one link from the moment it is found to a ready-to-file takedown notice. Each step is an agent; the colour shows what kind of worker it is. All examples are made up for illustration."
      />
      <div className="space-y-8">
        <Card>
          <CardContent className="space-y-3">
            <p className="text-sm leading-relaxed">
              <span className="font-medium">In one line:</span> find the link → clean the list → turn the image into numbers → AI reads the text
              → code decides → group the copies → collect proof → AI drafts the notice → code checks it → ready to file → keep watching.
            </p>
            <p className="text-sm leading-relaxed">
              <Sparkles className="mr-1.5 inline size-4 align-[-3px] text-ai" aria-hidden />
              <span className="font-medium">AI is used in four places,</span>{" "}
              <span className="text-muted-foreground">
                each marked “AI used here”: image models in step 3 (Verifier), Claude in step 4 (Analyst), step 8 (Counsel) and the
                Investigator agent. Everything else is plain code.
              </span>
            </p>
            <KindLegend />
          </CardContent>
        </Card>

        <Belt id="item-belt" title="Belt 1 · Items" subtitle="One found link each. Runs every 2 minutes." steps={ITEM_BELT} start={1} />

        <section aria-labelledby="exits-heading" className="space-y-3">
          <div>
            <h2 id="exits-heading" className="text-base font-semibold">The four exits from the gate</h2>
            <p className="mt-1 text-sm text-muted-foreground">Every item leaves the Gatekeeper by exactly one of these, with the rules that fired saved next to it.</p>
          </div>
          <div className="grid grid-cols-4 gap-3">
            {EXITS.map((e) => (
              <div key={e.route} className={cn("flex flex-col gap-2 rounded-xl border p-3", e.tone)}>
                <Exit route={e.route} />
                <p className="text-sm font-medium">{e.title}</p>
                <p className="text-sm text-muted-foreground">{e.what}</p>
                <ExampleBox className="mt-auto">{e.example}</ExampleBox>
              </div>
            ))}
          </div>
        </section>

        <Belt
          id="case-belt"
          title="Belt 2 · Cases"
          subtitle="A group of copies that gets one evidence pack and a set of notices. Runs every 5 minutes."
          steps={CASE_BELT}
          start={ITEM_BELT.length + 1}
        />

        <Card>
          <CardHeader>
            <CardTitle>On the side: the exception queue</CardTitle>
            <CardDescription>Only items the gate held come here. The Investigator does the research.</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-5">
            {SIDE.map((s) => (
              <div key={s.agent} className="flex flex-col gap-2">
                <StepHead step={s} />
                <ExampleBox>{s.example}</ExampleBox>
              </div>
            ))}
          </CardContent>
        </Card>

        <section aria-labelledby="agentic-heading" className="space-y-3">
          <h2 id="agentic-heading" className="text-base font-semibold">What makes it agentic, and safe</h2>
          <div className="grid grid-cols-4 gap-3">
            {AGENTIC.map(({ icon: Icon, title, text }) => (
              <div key={title} className="rounded-lg border p-3">
                <p className="flex items-center gap-2 text-sm font-medium">
                  <Icon className="size-4 text-primary" aria-hidden /> {title}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">{text}</p>
              </div>
            ))}
          </div>
        </section>

        <p className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 p-3 text-sm font-medium text-primary">
          <Siren className="size-5 shrink-0" aria-hidden />
          Likeness Guard never sends anything. The last step, filing the notice, is switched off until there is a signed mandate; “Send” only opens a preview.{" "}
          <Link href="/about/" className="underline underline-offset-4">
            Safety rules
          </Link>
        </p>
      </div>
    </>
  );
}

function Belt({ id, title, subtitle, steps, start }: { id: string; title: string; subtitle: string; steps: Step[]; start: number }) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div>
        <h2 id={id} className="text-base font-semibold">{title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
      </div>
      <ol className="space-y-1">
        {steps.map((s, i) => (
          <li key={s.title ?? s.agent}>
            <Card size="sm" className={cn(s.ai && (s.ai.kind === "ai" ? "ring-ai/40" : "ring-ml/40"))}>
              <CardContent className="grid grid-cols-[minmax(0,5fr)_minmax(0,6fr)] gap-5">
                <StepHead step={s} n={start + i} />
                <ExampleBox>{s.example}</ExampleBox>
              </CardContent>
            </Card>
            {i < steps.length - 1 && <ArrowDown className="mx-auto my-1 size-4 text-muted-foreground/60" aria-hidden />}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Icon, number, name, kind tag, what the step does and, where AI is used, what it does and its limits. */
function StepHead({ step: s, n }: { step: Step; n?: number }) {
  return (
    <div className="flex gap-3">
      <AgentIcon agent={s.agent} />
      <div className="min-w-0 space-y-1.5">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          {n !== undefined && <span className="font-mono text-xs text-muted-foreground">{n}</span>}
          {s.title ?? AGENTS[s.agent].name}
          <KindTag agent={s.agent} />
          {s.when && <span className="text-xs text-muted-foreground">{s.when}</span>}
        </p>
        <p className="text-sm text-muted-foreground">{s.what}</p>
        {s.ai && <AiBox ai={s.ai} />}
      </div>
    </div>
  );
}

function AiBox({ ai }: { ai: AiUse }) {
  const tone = ai.kind === "ai" ? "border-ai/30 bg-ai/5 text-ai" : "border-ml/30 bg-ml/5 text-ml";
  return (
    <div className={cn("space-y-1 rounded-lg border p-2.5", tone)}>
      <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
        <Sparkles className="size-3.5" aria-hidden />
        AI used here · {ai.model}
      </p>
      <p className="text-sm text-foreground">{ai.job}</p>
      <p className="flex gap-1.5 text-sm text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        {ai.guard}
      </p>
    </div>
  );
}

function ExampleBox({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-lg bg-muted/60 p-3 text-sm", className)}>
      <p className="mb-1 flex items-center gap-1.5 text-[0.7rem] font-medium tracking-wide text-muted-foreground uppercase">
        <Eye className="size-3" aria-hidden /> Example
      </p>
      <div className="leading-relaxed">{children}</div>
    </div>
  );
}

const EXIT_CLASS: Record<string, string> = {
  auto: "bg-success/15 text-success",
  review: "bg-ai/15 text-ai",
  ignore: "bg-muted text-muted-foreground",
  minor_stop: "bg-warning/15 text-warning",
};

function Exit({ route }: { route: string }) {
  return <span className={cn("inline-block w-fit rounded-md px-1.5 py-px font-mono text-xs font-medium", EXIT_CLASS[route])}>{route}</span>;
}

function Mono({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-background px-1 py-px font-mono text-xs">{children}</code>;
}

function B({ children }: { children: React.ReactNode }) {
  return <span className="font-medium">{children}</span>;
}

function Q({ children }: { children: React.ReactNode }) {
  return <span className="italic">“{children}”</span>;
}
