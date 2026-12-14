/**
 * Copilot's `ui` part: a Worker of DevHub's UI part runner, listed to start
 * with DevHub (`startup`) so that it hears the server's first status; a
 * DevHub that starts it only when it is first used (its page, a command)
 * has it ask the server instead (`Copilot.probe`). Whether a file is
 * served is DevHub's, by the setting `enabled` (the manifest's
 * `enabledBy`). One `Copilot` for all of DevHub (its server is DevHub's, on this Mac), the
 * `:Copilot` commands and palette entries, and a dashboard per
 * Workspace that opens it, a pane of its own (DevHub's API 4).
 */
import type { ExtensionContext, PartModule } from "@devhub/api";
import { Copilot, type Scope } from "./copilot.js";
import { CopilotPage } from "./page.js";

/** The switches' scopes, as the commands name them after their id. */
const SCOPES: Readonly<Record<string, Scope>> = {
  "--language": "language",
  "--buffer": "buffer",
};

const part: PartModule = {
  activate(ctx: ExtensionContext) {
    const say = (text: string): void => {
      ctx.ui.notify("error", text);
    };
    const copilot = new Copilot({
      languages: ctx.languages,
      notify: (kind, text) => {
        ctx.ui.notify(kind, text);
      },
      ask: (question, answers) => ctx.ui.ask(question, answers),
      onDidChangeActive: (fn) => ctx.ui.onDidChangeActive(fn),
      copy: (text) => ctx.clipboard.write(text),
      setting: (name, at) => ctx.settings.get(name, at),
      setSetting: (name, value, at) => ctx.settings.set(name, value, at),
      onDidChangeSettings: (fn) => ctx.settings.onDidChange(fn),
      log: ctx.log,
    });
    void copilot.probe();

    // `:Copilot <id>` and the palette's entries, each bindable as
    // `ext:statiolake/copilot.devhub:<id>` (`:Copilot` alone opens the
    // dashboard too). A failure is the command's: DevHub says it, and the
    // dashboard keeps it as the last error.
    const kept = async (run: () => void | Promise<void>): Promise<void> => {
      try {
        await run();
      } catch (failure: unknown) {
        copilot.noteError(
          failure instanceof Error ? failure.message : String(failure),
        );
        throw failure;
      }
    };
    const command = (
      id: string,
      title: string,
      run: () => void | Promise<void>,
    ): void => {
      ctx.commands.register(
        id,
        (args) => {
          if (args.length > 0)
            throw new Error(
              `:Copilot ${id} takes no words, not ${args.join(" ")}`,
            );
          return kept(run);
        },
        { title },
      );
    };
    // The switches: everywhere, or `--language` / `--buffer` for the
    // file an Editor last showed.
    const switched = (
      id: string,
      title: string,
      to: boolean | "toggle",
    ): void => {
      ctx.commands.register(
        id,
        (args) => {
          const scope = args.length === 1 ? SCOPES[args[0]!] : undefined;
          if (args.length > 0 && scope === undefined)
            throw new Error(
              `:Copilot ${id} takes only --language or --buffer, not ${args.join(" ")}`,
            );
          return kept(() => copilot.setEnabled(to, scope ?? "everywhere"));
        },
        {
          title,
          complete: (before) =>
            before.length === 0 ? Object.keys(SCOPES) : [],
        },
      );
    };
    // The dashboard, in the Workspace of the last file an Editor showed
    // (the click on the status bar's word comes from that Editor): its
    // pane there, else a new one right of the focused pane.
    command("dashboard", "Show Copilot's dashboard", async () => {
      const workspace =
        copilot.workspace ?? (await ctx.ui.active())?.workspace.id;
      if (workspace === undefined)
        throw new Error(
          "no Editor has shown a file yet: open one, then :Copilot dashboard",
        );
      await ctx.pages.show(workspace);
    });
    command("signin", "Sign in to GitHub Copilot", () => copilot.signIn());
    command("signout", "Sign out of GitHub Copilot", () => copilot.signOut());
    switched(
      "enable",
      "Turn Copilot on (--language, --buffer: for this file's only)",
      true,
    );
    switched(
      "disable",
      "Turn Copilot off (--language, --buffer: for this file's only)",
      false,
    );
    switched(
      "toggle",
      "Turn Copilot on or off (--language, --buffer: for this file's only)",
      "toggle",
    );

    ctx.pages.onOpen((page) => {
      const shown = new CopilotPage(page, copilot, say);
      page.onDidClose(() => {
        shown.dispose();
      });
    });
  },
};

export const { activate } = part;
