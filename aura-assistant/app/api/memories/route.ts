import { listMemories } from "@/lib/server/store";

/** GET /api/memories → 저장된 기억 목록 (화면의 "기억" 목록용) */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ memories: await listMemories() });
}
