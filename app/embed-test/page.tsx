import { notFound } from "next/navigation";
import Script from "next/script";
import { isReviewPreview } from "@/lib/config";

export const dynamic = "force-dynamic";

export default function EmbedTest() {
  if (process.env.EMBED_TEST_PAGE !== "1") notFound();

  return (
    <main style={{ maxWidth: 850, height: "100dvh", padding: "16px 16px 84px", margin: "auto", display: "grid", gridTemplateRows: "auto auto minmax(0, 1fr)" }}>
      <h1>{isReviewPreview() ? "Assistant AI review" : "Assistant placement test"}</h1>
      <p>{isReviewPreview() ? (process.env.AIRTABLE_TOKEN ? "Questions use the Airtable catalog and Gemini." : "This review uses Gemini and an Airtable catalog snapshot.") : "Test the inline chat below and the floating avatar in the lower-right corner."}</p>
      <iframe
        src="/"
        title="Elementary Music EDGE® Assistant inline"
        style={{ width: "100%", height: "100%", maxHeight: 680, border: 0, borderRadius: 12 }}
      />
      <Script src="/widget.js" strategy="afterInteractive" />
    </main>
  );
}
