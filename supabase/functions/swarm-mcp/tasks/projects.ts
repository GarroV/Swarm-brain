import { deleteProject, ProjectAccessError } from "../../_shared/tasks/projects.ts";
import { projectTexts } from "./project-texts.ts";
import { toolGetProjects } from "./tools.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PROJECT_TOOLS: ReadonlySet<string> = new Set(["get_projects", "delete_project"]);

export async function projectTool(
  name: string,
  args: Record<string, unknown>,
  groupId: string | null,
  headers: Headers,
): Promise<string> {
  if (name === "get_projects") return await toolGetProjects(args as { requesting_user_id: number });
  if (name !== "delete_project") throw new Error("Unknown project tool");
  return await toolDeleteProject(
    args as { id: string; requesting_user_id: number },
    groupId,
    headers.get("accept-language"),
  );
}

/** Called only after the common MCP identity and destructive-confirmation guards. */
export async function toolDeleteProject(
  args: { id: string; requesting_user_id: number },
  groupId: string | null,
  language: string | null,
): Promise<string> {
  const text = projectTexts(language);
  if (typeof args.id !== "string" || !UUID.test(args.id)) throw new Error(text.invalidId);
  if (!groupId) throw new Error(text.notFound);
  let archived: boolean;
  try {
    archived = await deleteProject(args.id, groupId, { viewerId: args.requesting_user_id });
  } catch (error) {
    if (error instanceof ProjectAccessError) throw new Error(text.privateChildren);
    console.error("MCP project archival failed", error instanceof Error ? error.message : String(error));
    throw new Error(text.failed);
  }
  if (!archived) throw new Error(text.notFound);
  return text.archived;
}
