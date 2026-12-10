import { isAdmin } from "@/lib/admin-auth";
import { CONVERSATION_ID, getLogStore, REVIEW_FLAGS, type ReviewFlag } from "@/lib/chat-log";
import { isSameOrigin } from "@/lib/request";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(request.headers) || !(await isAdmin())) {
    return new Response("Forbidden", { status: 403 });
  }

  const { id } = await params;
  if (!CONVERSATION_ID.test(id)) return new Response("Not found", { status: 404 });
  const form = await request.formData().catch(() => null);
  const store = getLogStore();
  if (form?.get("action") === "delete" && form.get("confirm") === "yes") {
    await store.deleteConversation(id);
    return new Response(null, { status: 303, headers: { Location: "/admin" } });
  }
  if (form?.get("action") === "flags") {
    const selected = form.getAll("flags");
    const flags = (Object.keys(REVIEW_FLAGS) as ReviewFlag[]).filter((flag) => selected.includes(flag));
    await store.setReviewFlags(id, flags);
    return new Response(null, { status: 303, headers: { Location: `/admin/c/${id}` } });
  }
  return new Response("Invalid request", { status: 400 });
}
