import { useState, useRef, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import ReasoningService, { type AgentStreamChunk } from "../../services/ReasoningService";
import { isEnterpriseProvider } from "../../models/ModelRegistry";
import { getSettings } from "../../stores/settingsStore";
import { getAgentSystemPrompt, type ChatNoteContext } from "../../config/prompts";
import { createFenceToken } from "../../helpers/promptFence.js";
import {
  fitUserContextBlock,
  budgetTokensForContext,
  estimateContextTokens,
  CHARS_PER_TOKEN,
} from "../../helpers/userContextBlock.js";
import { createToolRegistry } from "../../services/tools";
import {
  DECLINED_RESULT,
  STOPPED_RESULT,
  type ToolRegistry,
  type ConfirmationHandler,
} from "../../services/tools/ToolRegistry";
import { toolConfirmations, settleStoppedSearches } from "../../helpers/toolConfirmation.js";
import type { Message, AgentState, ToolCallInfo } from "./types";

const RAG_NOTE_LIMIT = 5;
const RAG_NOTE_SNIPPET_LENGTH = 500;

const LOCAL_TOOL_MIN_PARAMS_B = 4;

function estimateModelSizeB(modelId: string): number {
  const match = modelId.match(/-([\d.]+)[bB]/);
  return match ? parseFloat(match[1]) : 0;
}

async function buildRAGContext(userText: string): Promise<ChatNoteContext["rag"]> {
  if (!window.electronAPI?.semanticSearchNotes) return [];
  try {
    const results = await window.electronAPI.semanticSearchNotes(userText, RAG_NOTE_LIMIT);
    if (!results || results.length === 0) return [];

    const snippets = await Promise.all(
      results.map(async (r: { id: number; title: string; score?: number }) => {
        const note = await window.electronAPI.getNote(r.id);
        if (!note) return null;
        return {
          id: note.id,
          title: note.title,
          content: (note.content || "").slice(0, RAG_NOTE_SNIPPET_LENGTH),
        };
      })
    );

    return snippets.filter((snippet): snippet is NonNullable<typeof snippet> => snippet !== null);
  } catch {
    return [];
  }
}

interface UseChatStreamingOptions {
  messages: Message[];
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  /** Optional note context to prepend to the system prompt (used by embedded note chat). */
  noteContext?: ChatNoteContext["note"];
  onStreamComplete?: (assistantId: string, content: string, toolCalls?: ToolCallInfo[]) => void;
}

export interface ChatStreaming {
  agentState: AgentState;
  toolStatus: string;
  activeToolName: string;
  sendToAI: (userText: string, allMessages: Message[]) => Promise<void>;
  cancelStream: () => void;
}

export function useChatStreaming({
  messages,
  setMessages,
  noteContext: externalNoteContext,
  onStreamComplete,
}: UseChatStreamingOptions): ChatStreaming {
  const { t } = useTranslation();
  const [agentState, setAgentState] = useState<AgentState>("idle");
  const [toolStatus, setToolStatus] = useState("");
  const [activeToolName, setActiveToolName] = useState("");
  const mountedRef = useRef(true);
  const messagesRef = useRef<Message[]>([]);
  const noteContextRef = useRef(externalNoteContext);
  noteContextRef.current = externalNoteContext;
  const toolRegistryRef = useRef<{ key: string; registry: ToolRegistry } | null>(null);
  const confirmationRef = useRef<ConfirmationHandler | null>((request) =>
    toolConfirmations.request(request.toolCallId, request.abortSignal)
  );

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      ReasoningService.cancelActiveStream();
    };
  }, []);

  const cancelStream = useCallback(() => {
    const awaitingIds = toolConfirmations.getPendingIds();
    ReasoningService.cancelActiveStream();
    setMessages((prev) =>
      prev.map((m) =>
        m.toolCalls
          ? {
              ...m,
              toolCalls: settleStoppedSearches(m.toolCalls, {
                declined: DECLINED_RESULT.error,
                stopped: STOPPED_RESULT.error,
                awaitingIds,
              }),
            }
          : m
      )
    );
    setAgentState("idle");
    setToolStatus("");
    setActiveToolName("");
  }, [setMessages]);

  const sendToAI = useCallback(
    async (userText: string, allMessages: Message[]) => {
      setAgentState("thinking");

      const settings = getSettings();
      const chatAgentMode = settings.chatAgentMode;
      const isLanAgent = chatAgentMode === "self-hosted" && !!settings.chatAgentRemoteUrl;
      const isCustomAgent =
        chatAgentMode === "providers" && settings.chatAgentProvider === "custom";
      const isLocalProvider =
        !isEnterpriseProvider(settings.chatAgentProvider) &&
        ![
          "openai",
          "groq",
          "custom",
          "anthropic",
          "gemini",
          "tinfoil",
          "openrouter",
          "corti",
        ].includes(settings.chatAgentProvider);
      const localModelCanUseTool =
        isLocalProvider && estimateModelSizeB(settings.chatAgentModel) >= LOCAL_TOOL_MIN_PARAMS_B;
      const supportsTools = !isLocalProvider || localModelCanUseTool;

      let registry: ToolRegistry | null = null;
      if (supportsTools) {
        const webSearchEnabled = !!settings.braveApiKey;
        const cacheKey = `${webSearchEnabled}-${settings.gcalConnected}`;
        if (toolRegistryRef.current?.key === cacheKey) {
          registry = toolRegistryRef.current.registry;
        } else {
          registry = createToolRegistry({
            webSearchEnabled,
            gcalConnected: settings.gcalConnected,
          });
          toolRegistryRef.current = { key: cacheKey, registry };
        }
      }

      const ragContext = await buildRAGContext(userText);
      const fenceToken = createFenceToken();
      const combinedContext: ChatNoteContext = { note: noteContextRef.current, rag: ragContext };
      const toolNames = registry?.getAll().map((t) => t.name);
      const promptWithoutContext = getAgentSystemPrompt(
        toolNames,
        combinedContext,
        undefined,
        fenceToken
      );
      const historyChars = allMessages.slice(-20).reduce((total, m) => total + m.content.length, 0);
      let budgetTokens = Infinity;
      if (isLocalProvider) {
        const resolved = await window.electronAPI?.resolveModelContext?.(settings.chatAgentModel);
        budgetTokens = budgetTokensForContext(resolved?.contextSize);
      } else if (isLanAgent || isCustomAgent) {
        budgetTokens = NaN;
      }
      const userContextBlock = fitUserContextBlock(settings.generalContext, "general", {
        budgetTokens,
        reservedTokens:
          estimateContextTokens(promptWithoutContext) +
          estimateContextTokens(
            JSON.stringify(registry?.toAISDKFormat({ confirmationRef, fenceToken }) ?? {})
          ) +
          Math.ceil(historyChars / CHARS_PER_TOKEN),
      });
      const systemPrompt = getAgentSystemPrompt(
        toolNames,
        combinedContext,
        userContextBlock,
        fenceToken
      );

      const llmMessages = [
        { role: "system", content: systemPrompt },
        ...allMessages.slice(-20).map((m) => ({ role: m.role, content: m.content })),
      ];

      const assistantId = crypto.randomUUID();
      setMessages((prev) => [
        ...prev,
        { id: assistantId, role: "assistant", content: "", isStreaming: true },
      ]);
      setAgentState("streaming");

      try {
        let fullContent = "";
        const aiTools = registry?.toAISDKFormat({ confirmationRef, fenceToken });
        const stream: AsyncGenerator<AgentStreamChunk> = ReasoningService.processTextStreamingAI(
          llmMessages,
          settings.chatAgentModel,
          settings.chatAgentProvider,
          {
            systemPrompt,
            lanUrl: isLanAgent ? settings.chatAgentRemoteUrl : undefined,
            baseUrl: isCustomAgent ? settings.chatAgentCloudBaseUrl || undefined : undefined,
            customApiKey:
              isCustomAgent || isLanAgent ? settings.chatAgentCustomApiKey || undefined : undefined,
            disableThinking: settings.chatAgentDisableThinking,
          },
          aiTools
        );

        for await (const chunk of stream) {
          if (!mountedRef.current) {
            ReasoningService.cancelActiveStream();
            break;
          }
          if (chunk.type === "content") {
            fullContent += chunk.text;
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: fullContent } : m))
            );
          } else if (chunk.type === "tool_calls") {
            for (const call of chunk.calls) {
              setAgentState("tool-executing");
              setActiveToolName(call.name);
              setToolStatus(
                t(`agentMode.tools.${call.name}Status`, { defaultValue: `Using ${call.name}...` })
              );
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? {
                        ...m,
                        toolCalls: [
                          ...(m.toolCalls || []),
                          {
                            id: call.id,
                            name: call.name,
                            arguments: call.arguments,
                            status: "executing" as const,
                          },
                        ],
                      }
                    : m
                )
              );
            }
          } else if (chunk.type === "tool_result") {
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantId || !m.toolCalls) return m;
                const target = m.toolCalls.findIndex(
                  (tc) => tc.id === chunk.callId && tc.status === "executing"
                );
                if (target === -1) return m;
                return {
                  ...m,
                  toolCalls: m.toolCalls.map((tc, index) =>
                    index === target
                      ? {
                          ...tc,
                          status: "completed" as const,
                          result: chunk.displayText,
                          ...(chunk.metadata ? { metadata: chunk.metadata } : {}),
                        }
                      : tc
                  ),
                };
              })
            );
            setAgentState("streaming");
            setToolStatus("");
            setActiveToolName("");
          }
        }

        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, isStreaming: false } : m))
        );

        const finalMsg = messagesRef.current.find((m) => m.id === assistantId);
        onStreamComplete?.(assistantId, fullContent, finalMsg?.toolCalls);
      } catch (error) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content: `${t("agentMode.chat.errorPrefix")}: ${(error as Error).message}`,
                  isStreaming: false,
                }
              : m
          )
        );
      }

      setAgentState("idle");
      setToolStatus("");
      setActiveToolName("");
    },
    [t, setMessages, onStreamComplete]
  );

  return {
    agentState,
    toolStatus,
    activeToolName,
    sendToAI,
    cancelStream,
  };
}
