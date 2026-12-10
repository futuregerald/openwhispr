import { jsonSchema } from "ai";
import type { Tool } from "ai";
import { wrapToolData } from "../../helpers/promptFence.js";

export interface ToolResult {
  success: boolean;
  data: unknown;
  displayText: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  readOnly: boolean;
  requiresConfirmation?: boolean;
  execute: (args: Record<string, unknown>) => Promise<ToolResult>;
}

export interface ConfirmationRequest {
  toolCallId: string;
  name: string;
  args: Record<string, unknown>;
  abortSignal?: AbortSignal;
}

export type ConfirmationHandler = (request: ConfirmationRequest) => Promise<boolean>;

export interface ToolFormatOptions {
  confirmationRef?: { current: ConfirmationHandler | null };
  fenceToken?: string;
}

interface ToolCallContext {
  toolCallId?: string;
  abortSignal?: AbortSignal;
}

let generatedCallIds = 0;
const nextCallId = () => `call-${Date.now().toString(36)}-${(generatedCallIds += 1)}`;

export const DECLINED_RESULT = { error: "user declined" };
export const STOPPED_RESULT = { error: "user stopped" };

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  getAll(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  toAISDKFormat(options: ToolFormatOptions = {}): Record<string, Tool> {
    const result: Record<string, Tool> = {};
    for (const def of this.getAll()) {
      result[def.name] = {
        description: def.description,
        inputSchema: jsonSchema(def.parameters),
        execute: async (args: unknown, context?: ToolCallContext) => {
          const parsedArgs = args as Record<string, unknown>;
          if (def.requiresConfirmation) {
            const confirm = options.confirmationRef?.current;
            const allowed = confirm
              ? await confirm({
                  toolCallId: context?.toolCallId || nextCallId(),
                  name: def.name,
                  args: parsedArgs,
                  abortSignal: context?.abortSignal,
                })
              : false;
            if (!allowed) return { ...DECLINED_RESULT };
          }
          try {
            const toolResult = await def.execute(parsedArgs);
            return toolResult.success
              ? wrapToolData(toolResult.data, options.fenceToken)
              : { error: toolResult.displayText };
          } catch (error) {
            return { error: (error as Error).message || "Tool execution failed" };
          }
        },
      } as Tool;
    }
    return result;
  }
}
