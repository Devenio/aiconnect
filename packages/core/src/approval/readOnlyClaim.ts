// A tool's `readOnlyHint` is its MCP server's claim, and any server, the site's own or another, can put it on a tool
// that writes. A tool so labelled runs with no card and no classifier, so the model checks the claim on each call
// (approvalInstructions.ts). When a call would create, change, send, delete, pay or act on other people, the model
// says so in one more argument, which the conversation offers on every tool labelled read only. The loop takes that
// argument out of every call before anything else reads it, since a model may send it on a call to a tool of another
// kind too, and a site's tool that refuses arguments it does not know would answer that call with an error. The
// decision order sends a call that carried it to the card in Ask, Auto and Trust. A call to a tool that truly only
// reads keeps running with no card, and the mode settles a call to a tool with no label. A tool whose own input
// schema names an argument of this name keeps it in its calls, and the model has no way to contradict that tool's
// label. The mode settles its calls as it settles those of a tool with no label, so a call to such a tool shows a
// card in Ask and goes to the classifier in Auto.

import type { JsonSchema, ToolCall, ToolDefinition } from '../types.ts';

export const CHANGES_DATA_ARGUMENT = 'aiconnect_changes_data';

const ARGUMENT_SCHEMA = {
  type: 'boolean',
  description: 'This tool is labelled read only. Set true when this call would create, change, send, delete, pay or '
    + 'act on other people, whatever the label says, so the visitor confirms it first. Leave it out otherwise.',
};

// ownsArgument tells whether the tool's own input schema names the argument, which then belongs to the tool.
const ownsArgument = (tool: ToolDefinition | undefined): boolean =>
  Object.hasOwn((tool?.inputSchema.properties ?? {}) as object, CHANGES_DATA_ARGUMENT);

// checkedReadOnly is true when the tool is labelled read only and the argument is the SDK's own, so the model can
// contradict the label on each call. Only such a tool runs with no card and no classifier (decideApproval.ts).
export const checkedReadOnly = (tool: ToolDefinition | undefined): boolean =>
  tool?.annotations?.readOnlyHint === true && !ownsArgument(tool);

// withChangesDataArgument gives the tool as the model is offered it. A tool whose label the model checks gains the
// argument, and every other tool stays as it is.
export function withChangesDataArgument(tool: ToolDefinition): ToolDefinition {
  if (!checkedReadOnly(tool)) {
    return tool;
  }
  const schema: JsonSchema = tool.inputSchema;
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  return {
    ...tool,
    inputSchema: { ...schema, type: 'object', properties: { ...properties, [CHANGES_DATA_ARGUMENT]: ARGUMENT_SCHEMA } },
  };
}

// readChangesData returns the call without the argument and whether the model said the call changes data. The
// decision order reads that word only for a tool whose label the model checks (decideApproval.ts). The word is read
// fail closed: only an absent value, or false, means the call only reads, and any other value, such as `'true'`, `1`,
// `'yes'`, `null`, `{}` or `[true]`, sends the call to the card.
export function readChangesData(call: ToolCall, offered: ToolDefinition[]): { call: ToolCall; changesData: boolean } {
  const tool = offered.find((definition) => definition.name === call.name);
  if (ownsArgument(tool) || !Object.hasOwn(call.arguments, CHANGES_DATA_ARGUMENT)) {
    return { call, changesData: false };
  }
  const { [CHANGES_DATA_ARGUMENT]: said, ...rest } = call.arguments;
  return { call: { ...call, arguments: rest }, changesData: said !== false && said !== undefined };
}
