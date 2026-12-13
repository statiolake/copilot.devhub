/**
 * Every message GitHub's Copilot language server (1.576.0, the pinned
 * one) sends a client, and what becomes of each here: enumerated from the
 * server's bundle (`dist/main.js`: its message types and the places that
 * send them) and its README. One table, so a message is never left to
 * chance (`docs/design.md`, "The server's messages"):
 *
 * - `devhub`: DevHub's client answers or hears it, as for any server.
 * - `here`: this part hears it (`copilot.ts`).
 * - `ignored`: sent to this client, and deliberately not heard, for the
 *   reason given; declared to DevHub (`languages.ignoreNotifications`), so
 *   it is no anomaly in the LSP trace and `:lsp info` says why.
 * - `notSent`: the server sends it only to a client that asks for it (a
 *   capability DevHub's `initialize` does not give, a request this part
 *   never makes). Not declared: if it ever came, the trace's anomaly would
 *   be right to say so.
 */

export type Fate = "devhub" | "here" | "ignored" | "notSent";

export interface ServerMessage {
  readonly method: string;
  readonly kind: "notification" | "request";
  readonly fate: Fate;
  /** What it is, and why it has this fate. */
  readonly why: string;
}

const CHAT = "Copilot Chat's and agent mode's, which this extension does not offer";

export const SERVER_MESSAGES: readonly ServerMessage[] = [
  // ---- notifications ----
  {
    method: "didChangeStatus",
    kind: "notification",
    fate: "here",
    why: "the README's status: the language item and the page (status.ts)",
  },
  {
    method: "statusNotification",
    kind: "notification",
    fate: "ignored",
    why: "the legacy form of didChangeStatus, sent beside it for the same change ({ busy, kind, status, message }, no command)",
  },
  {
    method: "didChangeStatus/v2",
    kind: "notification",
    fate: "ignored",
    why: "the same change again, per category (auth, cls, completion) and without the command; didChangeStatus, the README's, is the one read",
  },
  {
    method: "copilot/quotaChange",
    kind: "notification",
    fate: "here",
    why: "the usage changed: checkQuota is asked again",
  },
  {
    method: "copilot/quotaWarning",
    kind: "notification",
    fate: "here",
    why: "a quota threshold crossed: said as a notice",
  },
  {
    method: "featureFlagsNotification",
    kind: "notification",
    fate: "ignored",
    why: `the account's feature flags (chat, agent mode, MCP), sent with each Copilot token; ${CHAT}`,
  },
  {
    method: "conversation/preconditionsNotification",
    kind: "notification",
    fate: "ignored",
    why: `chat's preconditions, checked with each Copilot token; ${CHAT}`,
  },
  {
    method: "copilot/customAgent/didChange",
    kind: "notification",
    fate: "ignored",
    why: `custom agents' files changed; ${CHAT}`,
  },
  {
    method: "copilot/customSkill/didChange",
    kind: "notification",
    fate: "ignored",
    why: `custom skills' files changed; ${CHAT}`,
  },
  {
    method: "copilot/customPrompt/didChange",
    kind: "notification",
    fate: "ignored",
    why: `custom prompts' files changed; ${CHAT}`,
  },
  {
    method: "copilot/customInstruction/didChange",
    kind: "notification",
    fate: "ignored",
    why: `custom instructions' files changed; ${CHAT}`,
  },
  {
    method: "copilot/hook/didChange",
    kind: "notification",
    fate: "ignored",
    why: `agent hooks' files changed; ${CHAT}`,
  },
  {
    method: "copilot/plugins/didChange",
    kind: "notification",
    fate: "ignored",
    why: `chat plugins changed; ${CHAT}`,
  },
  {
    method: "copilot/mcpTools",
    kind: "notification",
    fate: "ignored",
    why: `the MCP servers' tools; ${CHAT}`,
  },
  {
    method: "copilot/mcpRuntimeLogs",
    kind: "notification",
    fate: "ignored",
    why: `the MCP servers' logs; ${CHAT}`,
  },
  {
    method: "copilot/ide/sessionStateChanged",
    kind: "notification",
    fate: "ignored",
    why: "the Copilot CLI's IDE bridge state, which DevHub does not offer",
  },
  {
    method: "window/logMessage",
    kind: "notification",
    fate: "devhub",
    why: "its log: the LSP trace",
  },
  {
    method: "window/showMessage",
    kind: "notification",
    fate: "devhub",
    why: "a message in the Editor",
  },
  {
    method: "$/progress",
    kind: "notification",
    fate: "devhub",
    why: "work done progress: a status item",
  },
  {
    method: "copilot/didChangeFeatureFlags",
    kind: "notification",
    fate: "notSent",
    why: "instead of featureFlagsNotification, to a client with copilotCapabilities.didChangeFeatureFlags",
  },
  {
    method: "copilot/didChangeManagedSettings",
    kind: "notification",
    fate: "notSent",
    why: "to a client with copilotCapabilities.didChangeManagedSettings",
  },
  {
    method: "copilot/didChangeManagedFeatureSettings",
    kind: "notification",
    fate: "notSent",
    why: "to a client with copilotCapabilities.didChangeManagedFeatureSettings",
  },
  {
    method: "copilot/ipCodeCitation",
    kind: "notification",
    fate: "notSent",
    why: "to a client with copilotCapabilities.ipCodeCitation",
  },
  {
    method: "$/copilot/rateLimitWarning",
    kind: "notification",
    fate: "notSent",
    why: "chat's rate limits, read from chat's responses",
  },
  {
    method: "$/copilot/compressionStarted",
    kind: "notification",
    fate: "notSent",
    why: "a chat conversation's compression",
  },
  {
    method: "$/copilot/compressionCompleted",
    kind: "notification",
    fate: "notSent",
    why: "a chat conversation's compression",
  },
  {
    method: "copilot/showPanelMessage",
    kind: "notification",
    fate: "notSent",
    why: "chat's panel",
  },
  {
    method: "PanelSolution",
    kind: "notification",
    fate: "notSent",
    why: "answers getPanelCompletions, never asked",
  },
  {
    method: "PanelSolutionsDone",
    kind: "notification",
    fate: "notSent",
    why: "answers getPanelCompletions, never asked",
  },
  {
    method: "signInWithDeviceFlowProgress",
    kind: "notification",
    fate: "notSent",
    why: "answers signInWithDeviceFlow; this part signs in with signIn",
  },
  {
    method: "conversation/inspectPrompt",
    kind: "notification",
    fate: "notSent",
    why: "chat's debugging",
  },
  {
    method: "conversation/inspectFetchResult",
    kind: "notification",
    fate: "notSent",
    why: "chat's debugging",
  },
  {
    method: "conversation/documentDiff",
    kind: "notification",
    fate: "notSent",
    why: "chat's edits",
  },
  {
    method: "backgroundAgent/sessionUpdate",
    kind: "notification",
    fate: "notSent",
    why: "a background agent's session, never started",
  },
  {
    method: "backgroundAgent/todosChanged",
    kind: "notification",
    fate: "notSent",
    why: "a background agent's session, never started",
  },
  {
    method: "backgroundAgent/localEnvironmentDidChange",
    kind: "notification",
    fate: "notSent",
    why: "a background agent's session, never started",
  },
  // ---- requests ----
  {
    method: "window/showMessageRequest",
    kind: "request",
    fate: "devhub",
    why: "a question in a quick pick (account and billing notices)",
  },
  {
    method: "window/showDocument",
    kind: "request",
    fate: "devhub",
    why: "GitHub's sign-in page, in the Workspace's browser",
  },
  {
    method: "workspace/configuration",
    kind: "request",
    fate: "devhub",
    why: "answered from the server's settings",
  },
  {
    method: "workspace/workspaceFolders",
    kind: "request",
    fate: "devhub",
    why: "the Workspaces' folders",
  },
  {
    method: "client/registerCapability",
    kind: "request",
    fate: "devhub",
    why: "dynamic registrations (didChangeConfiguration, watched files)",
  },
  {
    method: "client/unregisterCapability",
    kind: "request",
    fate: "devhub",
    why: "dynamic registrations",
  },
  {
    method: "window/workDoneProgress/create",
    kind: "request",
    fate: "devhub",
    why: "work done progress",
  },
  {
    method: "workspace/applyEdit",
    kind: "request",
    fate: "devhub",
    why: "the edit applier",
  },
  {
    method: "copilot/related",
    kind: "request",
    fate: "notSent",
    why: "a related files provider, to a client with copilotCapabilities.related (the server's own providers cover C, C++, C# and TypeScript; for others it logs \"[relatedFiles] unknown language\" once, which needs nothing of the client)",
  },
  {
    method: "copilot/watchedFiles",
    kind: "request",
    fate: "notSent",
    why: "to a client with copilotCapabilities.watchedFiles",
  },
  {
    method: "copilot/token",
    kind: "request",
    fate: "notSent",
    why: "to a client with copilotCapabilities.token: the server keeps its own sign-in",
  },
  {
    method: "copilot/fetch",
    kind: "request",
    fate: "notSent",
    why: "to a client with copilotCapabilities.fetch: the server makes its own requests",
  },
  {
    method: "copilot/fetchCancel",
    kind: "request",
    fate: "notSent",
    why: "to a client with copilotCapabilities.fetch",
  },
  {
    method: "copilot/fetchDisconnectAll",
    kind: "request",
    fate: "notSent",
    why: "to a client with copilotCapabilities.fetch",
  },
  {
    method: "copilot/mcpElicitation",
    kind: "request",
    fate: "notSent",
    why: "to a client with copilotCapabilities.mcpElicitation",
  },
  {
    method: "copilot/readMcpSamplingConfig",
    kind: "request",
    fate: "notSent",
    why: "to a client with copilotCapabilities.mcpSampling",
  },
  {
    method: "copilot/dynamicOAuth",
    kind: "request",
    fate: "notSent",
    why: "an MCP server's sign-in",
  },
  {
    method: "copilot/showPanelMessageRequest",
    kind: "request",
    fate: "notSent",
    why: "chat's panel",
  },
  {
    method: "context/update",
    kind: "request",
    fate: "notSent",
    why: "a context provider the client registered (context/registerProviders, never sent)",
  },
  ...[
    "conversation/context",
    "conversation/invokeClientTool",
    "conversation/invokeClientToolConfirmation",
    "agent/systemHook",
    "worktree/requestUserDecision",
    "copilot/codingAgentMessage",
    "workspace/readFile",
    "workspace/readDirectory",
    "workspace/findFiles",
    "workspace/findTextInFiles",
  ].map(
    (method): ServerMessage => ({
      method,
      kind: "request",
      fate: "notSent",
      why: `asked during a chat turn or an agent's run; ${CHAT}`,
    }),
  ),
  ...[
    "copilot/ide/openDiff",
    "copilot/ide/closeDiff",
    "copilot/ide/getDiagnostics",
    "copilot/ide/getSelection",
    "copilot/ide/updateSessionName",
  ].map(
    (method): ServerMessage => ({
      method,
      kind: "request",
      fate: "notSent",
      why: "the Copilot CLI's IDE bridge, which DevHub does not offer",
    }),
  ),
];

/** The notifications declared not heard, each with why (`languages.ignoreNotifications`). */
export const IGNORED: { readonly [method: string]: string } =
  Object.fromEntries(
    SERVER_MESSAGES.filter(
      (one) => one.kind === "notification" && one.fate === "ignored",
    ).map((one) => [one.method, one.why]),
  );

/** The notifications this part hears. */
export const HEARD: readonly string[] = SERVER_MESSAGES.filter(
  (one) => one.kind === "notification" && one.fate === "here",
).map((one) => one.method);
