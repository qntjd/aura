import { deleteMemory } from "@/lib/server/store";

/** DELETE /api/memories/{id} → 기억 하나 지우기 */
export const runtime = "nodejs";

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const removed = await deleteMemory(id);
  return removed ? Response.json({ ok: true }) : Response.json({ error: "not_found" }, { status: 404 });
}
