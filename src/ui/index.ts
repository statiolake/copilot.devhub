/**
 * Copilot's `ui` part: a Worker of DevHub's UI part runner, started with
 * DevHub (`startup`) so that it hears the server's first status. One
 * `Copilot` for all of DevHub (its server is DevHub's, on this Mac), the
 * `:Copilot` command and palette entries, and a page per Editor that opens
 * it.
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

    // `:Copilot status|signin|signout` and the palette's entries (`:Copilot`
    // alone opens the page). A failure is the command's: DevHub says it.
    ctx.commands.register("status", () => {
      ctx.ui.notify("info", copilot.describe());
    });
    ctx.commands.register("signin", () => copilot.signIn());
    ctx.commands.register("signout", () => copilot.signOut());

    ctx.pages.onOpen((page) => {
      const shown = new CopilotPage(page, copilot, say);
      page.onDidClose(() => {
        shown.dispose();
      });
    });
  },
};

export const { activate } = part;
