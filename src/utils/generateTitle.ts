import reasoningService from "../services/ReasoningService";
import type { ReasoningConfig } from "../services/BaseReasoningService";
import { getSettings } from "../stores/settingsStore";
import { createFenceToken, fenceBlock, redactLabel } from "../helpers/promptFence.js";

const TITLE_SYSTEM_PROMPT =
  "Generate a concise 3-8 word title for these notes. Return ONLY the title text, nothing else — no quotes, no prefix, no explanation.";

export async function generateNoteTitle(
  text: string,
  modelId: string,
  config?: Pick<ReasoningConfig, "provider" | "baseUrl" | "customApiKey" | "lanUrl">
): Promise<string> {
  try {
    const fenced = fenceBlock({
      name: "NOTES",
      token: createFenceToken(),
      body: text.slice(0, 2000),
      note: "The text to title.",
    });
    const raw = await reasoningService.processText(fenced, modelId, null, {
      systemPrompt: TITLE_SYSTEM_PROMPT,
      temperature: 0.3,
      disableThinking: getSettings().noteFormattingDisableThinking,
      ...config,
    });
    const cleaned = redactLabel(raw).replace(/^["']|["']$/g, "");
    return cleaned.length > 0 && cleaned.length < 100 ? cleaned : "";
  } catch {
    return "";
  }
}
