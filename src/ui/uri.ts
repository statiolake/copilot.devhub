/**
 * A file's URI exactly as DevHub's LSP client names it to the server
 * (`pathToUri`: Node's `pathToFileURL(path).href`), so `textDocument/didFocus`
 * names the document the server was given in `didOpen`. The part is a
 * Worker with no Node: the WHATWG `URL` does the same encoding once `%`,
 * `\`, newline, carriage return and tab are escaped first, as Node does.
 */
export function fileUri(path: string): string {
  if (!path.startsWith("/")) throw new Error(`${path} is not an absolute path`);
  const url = new URL("file:///");
  url.pathname = path
    .replaceAll("%", "%25")
    .replaceAll("\\", "%5C")
    .replaceAll("\n", "%0A")
    .replaceAll("\r", "%0D")
    .replaceAll("\t", "%09");
  return url.href;
}
