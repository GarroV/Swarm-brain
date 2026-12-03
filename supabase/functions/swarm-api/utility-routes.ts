import { handleShortLinkRoutes } from "./short-links.ts";
import { handleUsefulLinkRoutes } from "./useful-links.ts";
import { embed } from "../_shared/meta-extract.ts";
import { openAIKeyHandle } from "../_shared/workspace-keys.ts";

export async function handleUtilityRoutes(
  ctx: Parameters<typeof handleShortLinkRoutes>[0],
  req: Request,
  path: string,
): Promise<Response | null> {
  if (path === "/useful-links" || path.startsWith("/useful-links/")) {
    return await handleUsefulLinkRoutes(
      {
        ...ctx,
        embed: async (text) => embed(text, await openAIKeyHandle(ctx.supabase, ctx.groupId)),
      },
      req,
      path,
    );
  }
  return await handleShortLinkRoutes(ctx, req, path);
}
