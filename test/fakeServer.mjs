#!/usr/bin/env node
// A fake of GitHub's Copilot language server for the tests: the messages
// its README documents (and the real server, probed at 1.576.0, sends),
// over stdio with LSP's framing. No network, no token.
//
// - `initialize` answers the real server's capabilities (inline
//   completions, `executeCommandProvider` with `finishDeviceFlow`); after
//   `initialized` it says `didChangeStatus` `Error` "You are not signed
//   into GitHub.", as the real one does unprompted.
// - `textDocument/inlineCompletion` fails with code 1000 "Not
//   authenticated: NotSignedIn" until signed in (the real server's error),
//   then answers one item whose `command` is `didAcceptCompletionItem`,
//   saying `didChangeStatus` with `busy` true while it works and false
//   once done (the real server's `trackCompletionJob`).
// - `checkQuota` answers the real server's shape (1.576.0's
//   `handleCheckQuotaChecked`, a Copilot Free account) while signed in, and
//   fails "Not signed in" (InternalError) while signed out; `fake/quota`
//   sets the answer it gives next (a malformed one, for the tests).
// - `signIn` answers `{ userCode, command: finishDeviceFlow }`;
//   `workspace/executeCommand` of it asks the client `window/showDocument`
//   of GitHub's device page, then is signed in: `didChangeStatus` `Normal`.
//   `signOut` signs out again. `checkStatus` answers `{ status }`
//   (`NotSignedIn`, or `OK` signed in), as the real one does.
// - Each status change is said three times, as the real one's
//   `NotificationStatusReporter` does: `statusNotification` (`status` is
//   `InProgress` while busy), `didChangeStatus`, and `didChangeStatus/v2`
//   (`{ statuses: [{ category, ... }] }`, the changed category alone).
// - After `initialized`, `featureFlagsNotification` and
//   `conversation/preconditionsNotification`, which the real one sends with
//   each Copilot token; signed in, each completion is followed by
//   `copilot/quotaChange` (the real one's, from the response's quota
//   headers); `fake/quotaWarning` makes it send `copilot/quotaWarning`.
// - Every message the client sent is kept; the request `fake/received`
//   answers them (the tests' window into the server).
import process from "node:process";

const received = [];
let signedIn = false;
let busy = false;
const FREE_QUOTA = {
  chat: { percentRemaining: 90, unlimited: false, overagePermitted: false },
  completions: { percentRemaining: 75, unlimited: false, overagePermitted: false },
  premiumInteractions: { percentRemaining: 0, unlimited: false, overagePermitted: false },
  resetDate: "2027-01-01",
  copilotPlan: "free",
  tokenBasedBillingEnabled: false,
  canUpgradePlan: true,
};
let quota = FREE_QUOTA;
let nextId = 1;
const waiting = new Map();
let buffer = Buffer.alloc(0);

function write(message) {
  const text = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write(
    `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
  );
}
const notify = (method, params) => write({ method, params });
const request = (method, params) =>
  new Promise((resolve, reject) => {
    const id = `fake-${nextId++}`;
    waiting.set(id, { resolve, reject });
    write({ id, method, params });
  });
const status = () =>
  signedIn
    ? { busy, kind: "Normal", message: "" }
    : { busy, kind: "Error", message: "You are not signed into GitHub." };
/** A status change, said as the real server says each: three times. `category` is v2's. */
function said(category) {
  const one = status();
  notify("statusNotification", {
    busy: one.busy,
    kind: one.kind,
    status: one.busy && one.kind !== "Error" ? "InProgress" : one.kind,
    message: one.message,
  });
  notify("didChangeStatus", one);
  notify("didChangeStatus/v2", {
    statuses: [
      category === "completion"
        ? { category, busy: one.busy }
        : {
            category: "auth",
            kind: one.kind,
            message: one.message,
            askToReSignin: false,
            result: { status: signedIn ? "OK" : "NotSignedIn" },
          },
    ],
  });
}

const DEVICE_FLOW = {
  title: "Sign in",
  command: "github.copilot.finishDeviceFlow",
  arguments: [],
};

async function answer(method, params) {
  switch (method) {
    case "initialize":
      return {
        capabilities: {
          textDocumentSync: { openClose: true, change: 2 },
          workspace: {
            workspaceFolders: { supported: true, changeNotifications: true },
          },
          executeCommandProvider: {
            commands: [
              "github.copilot.finishDeviceFlow",
              "github.copilot.didAcceptCompletionItem",
            ],
          },
          inlineCompletionProvider: {},
        },
        serverInfo: { name: "Fake Copilot Language Server", version: "0.0.0" },
      };
    case "shutdown":
      return null;
    case "fake/received":
      return received;
    case "fake/quota":
      quota = params ?? FREE_QUOTA;
      return null;
    case "fake/quotaWarning":
      notify("copilot/quotaWarning", {
        title: "Copilot Quota Usage Alert",
        severity: "warning",
        ...params,
      });
      return null;
    case "checkQuota":
      if (!signedIn) throw { code: -32603, message: "Not signed in" };
      return quota;
    case "checkStatus":
      return signedIn ? { status: "OK", user: "octocat" } : { status: "NotSignedIn" };
    case "signIn":
      return signedIn
        ? { status: "AlreadySignedIn", user: "octocat" }
        : { userCode: "ABCD-EFGH", command: DEVICE_FLOW };
    case "signOut":
      signedIn = false;
      said("auth");
      return { status: "NotSignedIn" };
    case "workspace/executeCommand": {
      if (params?.command === "github.copilot.didAcceptCompletionItem")
        return null;
      if (params?.command !== "github.copilot.finishDeviceFlow")
        throw { code: -32602, message: `no command ${params?.command}` };
      const shown = await request("window/showDocument", {
        uri: "https://github.com/login/device",
        external: true,
        takeFocus: true,
      });
      if (shown?.success !== true)
        throw { code: 1001, message: "the sign-in page could not be shown" };
      signedIn = true;
      said("auth");
      return { status: "OK", user: "octocat" };
    }
    case "textDocument/inlineCompletion": {
      if (!signedIn)
        throw { code: 1000, message: "Not authenticated: NotSignedIn" };
      busy = true;
      said("completion");
      await new Promise((resolve) => setTimeout(resolve, 20));
      busy = false;
      said("completion");
      notify("copilot/quotaChange", {
        completions: { percent_remaining: 74, unlimited: false },
        copilotPlan: "free",
      });
      const { line, character } = params.position;
      return {
        items: [
          {
            insertText: "return a + b",
            range: {
              start: { line, character },
              end: { line, character },
            },
            command: {
              title: "Completion accepted",
              command: "github.copilot.didAcceptCompletionItem",
              arguments: ["item-1"],
            },
          },
        ],
      };
    }
    default:
      throw { code: -32601, message: `the fake does not answer ${method}` };
  }
}

function handle(message) {
  if (message.method === undefined) {
    const one = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error !== undefined) one?.reject(message.error);
    else one?.resolve(message.result);
    return;
  }
  received.push({ method: message.method, params: message.params ?? null });
  if (message.id === undefined) {
    if (message.method === "initialized") {
      said("auth");
      notify("featureFlagsNotification", { rt: false, sn: false, chat: true, ic: true, pc: false, ae: {}, byok: false });
      notify("conversation/preconditionsNotification", { results: [], status: "ok" });
    }
    if (message.method === "exit") process.exit(0);
    return;
  }
  answer(message.method, message.params).then(
    (result) => write({ id: message.id, result }),
    (error) =>
      write({
        id: message.id,
        error: {
          code: typeof error?.code === "number" ? error.code : -32603,
          message: error?.message ?? String(error),
        },
      }),
  );
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const head = buffer.indexOf("\r\n\r\n");
    if (head < 0) return;
    const length = Number(
      /Content-Length: (\d+)/i.exec(buffer.subarray(0, head).toString())?.[1],
    );
    if (buffer.length < head + 4 + length) return;
    const body = buffer.subarray(head + 4, head + 4 + length).toString();
    buffer = buffer.subarray(head + 4 + length);
    handle(JSON.parse(body));
  }
});
process.stdin.on("end", () => process.exit(0));
