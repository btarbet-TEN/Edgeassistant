import { getLogStore } from "@/lib/chat-log";
import { checkRateLimit, visitorKey } from "@/lib/rate-limit";
import { isSameOrigin } from "@/lib/request";

export async function POST(request: Request) {
  if (!isSameOrigin(request.headers)) return new Response(null, { status: 403 });
  try {
    if (!(await checkRateLimit("click:" + visitorKey(request.headers)))) {
      return new Response(null, { status: 429 });
    }
    await getLogStore().recordResourceClick();
    return new Response(null, { status: 204 });
  } catch {
    console.error("Could not record a resource click.");
    return new Response(null, { status: 503 });
  }
}
