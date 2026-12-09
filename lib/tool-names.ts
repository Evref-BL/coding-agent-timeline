// How the page names a tool: by its own name, or an MCP server's tool as
// "server · tool". The build names tools so, and a filter reads a tool's
// name as the host writes it the same way. The page runs this too.

const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-/;

/** An MCP server's name where no plugin names it: a connector's id as
 * "connector", a plugin's server by the last part of its name. */
export function serverName(server: string): string {
  if (UUIDISH.test(server)) return "connector";
  if (server.startsWith("plugin_")) return server.split("_").at(-1)!;
  return server;
}

/** A tool's name as the page shows it: an MCP tool, mcp__server__tool, as
 * "server · tool", its server named by `named`; any other as it is. */
export function toolName(name: string, named: (server: string) => string = serverName): string {
  if (!name.startsWith("mcp__")) return name;
  const [, server = "", ...rest] = name.split("__");
  return rest.length ? `${named(server)} · ${rest.at(-1)}` : named(server);
}
