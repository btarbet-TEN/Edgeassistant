import { redirect } from "next/navigation";
import { adminConfigured, isAdmin } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

const errors: Record<string, string> = {
  access: "This Google account doesn’t have admin access. Sign in with an approved account.",
  signin: "Google sign-in couldn’t be completed. Please try again.",
  limit: "Too many sign-in attempts. Try again in an hour.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await isAdmin()) redirect("/admin");
  const { error } = await searchParams;
  return (
    <main className="login">
      <h1>Assistant Admin</h1>
      {adminConfigured() ? (
        <>
          <a href="/admin/oauth" className="btn primary">Sign in with Google</a>
          {error && Object.hasOwn(errors, error) && <p className="form-error" role="alert">{errors[error]}</p>}
        </>
      ) : (
        <p className="note">Google sign-in is pending configuration.</p>
      )}
    </main>
  );
}
