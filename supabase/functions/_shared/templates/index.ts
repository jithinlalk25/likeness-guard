// Picks the template for a route and renders the notice text and the Send preview.
import type { DraftInput, RenderedDraft } from "./common.ts";
import { renderItRules } from "./it_rules.ts";
import { renderPlatformForm } from "./platform_form.ts";
import { renderTakeItDown } from "./take_it_down.ts";

export * from "./common.ts";

export function renderDraft(input: DraftInput): RenderedDraft {
  switch (input.route.route) {
    case "it_rules":
      return renderItRules(input);
    case "take_it_down":
      return renderTakeItDown(input);
    case "platform_form":
      return renderPlatformForm(input);
  }
}
