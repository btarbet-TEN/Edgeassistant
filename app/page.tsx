import { getAllowedParentOrigins } from "@/lib/config";
import Chat from "./Chat";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ placement?: string }> }) {
  const { placement } = await searchParams;
  return <Chat allowedParentOrigins={getAllowedParentOrigins()} widget={placement === "widget"} />;
}
