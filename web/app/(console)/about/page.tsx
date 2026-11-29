import { Ban, EyeOff, ImageOff, Scale, ShieldCheck, Siren, UserRoundX, type LucideIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AgentIcon, KindTag } from "@/components/agent";
import { PageHeader } from "@/components/page-header";
import { AGENTS, PIPELINE } from "@/lib/agents";
import type { Agent } from "@/lib/types";

export const metadata = { title: "About · Likeness Guard" };

const RULES: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: Ban,
    title: "Nothing is ever sent",
    text: "There are no email, SMTP or form credentials anywhere, and the database refuses to mark a notice as sent. “Send” opens a preview of exactly what would be filed.",
  },
  {
    icon: ImageOff,
    title: "No images are stored or shown",
    text: "The image worker downloads a picture into memory, computes numbers (a hash, a fingerprint, a face match, a safety label) and throws the picture away. Images are never fetched from adult sites. This app shows links as text only.",
  },
  {
    icon: EyeOff,
    title: "The AI never sees images",
    text: "Claude reads page text and numeric scores only. It also never sees Subject A's name or her relatives' names: text is redacted before any prompt.",
  },
  {
    icon: Scale,
    title: "Code decides, not the AI",
    text: "A fixed, tested rules function decides every route. Only plain code can make an item automatic. The AI's verdict can lead to “ignore” in only three code-checked cases: it finds the item unrelated and the face match is weak; it finds legitimate news or fan content and no other signal disagrees; or the face match is weak, the image is not sexual and it sees no harm. Those items stay on record and a person can send them back to review.",
  },
  {
    icon: Siren,
    title: "A possible minor stops everything",
    text: "If anything suggests a minor, only the link is kept, nothing else is processed, and the page points to the NCMEC CyberTipline and India's cybercrime portal.",
  },
  {
    icon: UserRoundX,
    title: "Subject A stays anonymous",
    text: "Her name lives only in a server secret. Queries use a placeholder, and every API response replaces her name with “Subject A”.",
  },
];

/** Fuller roles than the one-line tooltips in lib/agents.ts, where this page has room for them. */
const ROLE_DETAIL: Partial<Record<Agent, string>> = {
  scout:
    "Searches on a schedule and records each new result: YouTube in 8 languages, Google web, images, videos and news, Google Lens with Subject A's public reference photos, Google Short videos (via Bright Data), Dailymotion, WordPress, Hugging Face, and news feeds (RSS).",
  clusterer:
    "Groups copies into one case: the same image (PDQ match), the same account, or, for intimate content on a website, one case per site, so each site gets one notice.",
};

export default function AboutPage() {
  return (
    <>
      <PageHeader
        title="About Likeness Guard"
        description="Always-on agents that find likeness abuse of one public figure, called Subject A (impersonation accounts, scam ads using her face, and real or AI-generated intimate images shared without consent), and stage a checked takedown notice. Nothing is ever sent."
      />
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>What it does</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm leading-relaxed">
            <p>
              Agents search the open web on a schedule. Each result&apos;s image is checked in memory with face matching and an image
              fingerprint (images on adult sites are never fetched), an AI analyst reads the page text, and fixed rules sort the result.
              Copies of the same thing are grouped into one case. For each case the agents build an evidence pack, pick the legal route
              (India&apos;s IT Rules 2026 two-hour window for intimate or morphed images, the US TAKE IT DOWN Act, or the platform&apos;s
              own form), draft the notice and keep checking whether the content is still online.
            </p>
            <p>
              Every case goes through on its own. Anything uncertain, such as news coverage, parody or a weak face match, goes to the
              exception queue, where the Investigator agent researches it.
            </p>
            <p className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 p-3 font-medium text-primary">
              <ShieldCheck className="size-5 shrink-0" aria-hidden />
              Likeness Guard never sends anything. The last step, filing the notice, is switched off until there is a signed mandate; “Send” shows a preview.
            </p>
          </CardContent>
        </Card>

        <div>
          <h2 className="mb-3 text-base font-semibold">Safety rules, built in</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {RULES.map(({ icon: Icon, title, text }) => (
              <Card key={title} size="sm">
                <CardContent className="space-y-1.5">
                  <p className="flex items-center gap-2 font-medium">
                    <Icon className="size-4 text-primary" aria-hidden /> {title}
                  </p>
                  <p className="text-sm text-muted-foreground">{text}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>The agents</CardTitle>
            <CardDescription>In pipeline order. Most steps are plain code; Claude is used only where judgement is needed.</CardDescription>
          </CardHeader>
          <CardContent>
            <ol className="grid gap-3 sm:grid-cols-2">
              {[...PIPELINE, "investigator" as const, "human" as const].map((a, i) => (
                <li key={a} className="flex gap-3">
                  <AgentIcon agent={a} />
                  <div>
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {i < PIPELINE.length && <span className="font-mono text-xs text-muted-foreground">{i + 1}</span>}
                      {AGENTS[a].name}
                      <KindTag agent={a} />
                    </p>
                    <p className="text-sm text-muted-foreground">{ROLE_DETAIL[a] ?? AGENTS[a].role}</p>
                  </div>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>What it won&apos;t do</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              <li>Send any notice, report, email or form to anyone.</li>
              <li>Store, display or forward any image.</li>
              <li>Log in to platforms, use fake accounts, or scrape Instagram, Facebook or X directly.</li>
              <li>Search for anyone other than Subject A, or build a face index of other people.</li>
              <li>Send a suspect image to any outside service. Only Subject A&apos;s public reference photos are used for reverse-image search.</li>
            </ul>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
