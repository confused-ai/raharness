import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { requestModel } from "../model/client";
import type { Toolbox } from "../tools";
import { cutMiddle } from "../tools/output";
import { responseText, type Conversation, type HarnessConfig } from "../types";
import type { HistoryLimits } from "./budget";
import { MAX_SUMMARY, summaryRequest, withSummary } from "./history";
import type { Spending } from "./spending";

type SummarizeOptions = {
  tools: Toolbox;
  system: string;
  requestId: string;
  spending: Spending;
  limits: HistoryLimits;
  /** Set if the user asks for the summary: what should be kept, or "". */
  focus?: string;
  onNotice?: (notice: string) => void;
  signal?: AbortSignal;
};

/** Replaces the messages before `cutoff` with a summary. Returns undefined if that fails. */
export async function summarize(
  conversation: Conversation,
  cutoff: number,
  config: HarnessConfig,
  options: SummarizeOptions,
): Promise<Conversation | undefined> {
  const {
    system,
    tools,
    requestId,
    spending,
    limits,
    focus,
    onNotice,
    signal,
  } = options;
  onNotice?.("Summarizing the earlier conversation...");
  let failure: string;
  try {
    // A stop sequence could cut the summary off unnoticed.
    const modelSettings = { ...config.modelSettings, stopSequences: undefined };
    const response = await requestModel(
      { ...config, modelSettings },
      {
        // The same as in earlier requests, so that the cache is reused.
        system,
        messages: summaryRequest(conversation, cutoff, limits, focus),
        tools: tools.definitions,
        signal,
        requestId,
      },
    );
    spending.add(response.usage);
    const summary = responseText(response).trim();
    if (summary && response.stop_reason === "end_turn") {
      logEvent("info", "history.summarized", requestId, {
        messages_summarized: cutoff - conversation.summarizedCount,
        summary_chars: summary.length,
      });
      // Not every model keeps to the length that it is asked for.
      return withSummary(
        conversation,
        cutoff,
        cutMiddle(summary, Math.floor(limits.maxHistoryChars * MAX_SUMMARY)),
      );
    }
    failure = `unusable summary (${response.stop_reason})`;
  } catch (error) {
    if (signal?.aborted) throw error;
    failure = errorMessage(error);
  }
  logEvent("warn", "history.summary_failed", requestId, { error: failure });
  onNotice?.(
    focus === undefined
      ? "Could not summarize it; the oldest messages are left out for this turn."
      : `Could not summarize it, so the conversation stays as it is: ${failure}`,
  );
  return undefined;
}
