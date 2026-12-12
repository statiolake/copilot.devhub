/**
 * Copilot's `ui` part: a Worker of DevHub's UI part runner, listed to start
 * with DevHub (`startup`) so that it hears the server's first status; a
 * DevHub that starts it only when it is first used (its page, a command)
 * has it ask the server instead (`Copilot.probe`); started with DevHub, it
 * also withholds the server from its start when Copilot is off. One
 * `Copilot` for all of DevHub (its server is DevHub's, on this Mac), the
 * `:Copilot` commands and palette entries, and a page per Editor that
 * opens it.
 */
import type { ExtensionContext, PartModule } from "@devhub/api";
import { Copilot } from "./copilot.js";
import { CopilotPage } from "./page.js";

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
      setting: (name) => ctx.settings.get(name),
      onDidChangeSettings: (fn) => ctx.settings.onDidChange(fn),
      log: ctx.log,
    });
    void copilot.probe();

    // `:Copilot <id>` and the palette's entries, each bindable as
    // `ext:statiolake/copilot.devhub:<id>` (`:Copilot` alone opens the
    // page). None takes words. A failure is the command's: DevHub says it.
    const command = (id: string, run: () => void | Promise<void>): void => {
      ctx.commands.register(id, (args) => {
        if (args.length > 0)
          throw new Error(`:Copilot ${id} takes no words, not ${args.join(" ")}`);
        return run();
      });
    };
    command("status", () => {
      ctx.ui.notify("info", copilot.describe());
    });
    command("signin", () => copilot.signIn());
    command("signout", () => copilot.signOut());
    command("enable", () => {
      copilot.setOn(true);
    });
    command("disable", () => {
      copilot.setOn(false);
    });
    command("toggle", () => {
      copilot.setOn(!copilot.on.on);
    });
    command("usage", () => copilot.usage());

    ctx.pages.onOpen((page) => {
      const shown = new CopilotPage(page, copilot, say);
      page.onDidClose(() => {
        shown.dispose();
      });
    });
  },
};

export const { activate } = part;
