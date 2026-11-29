import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const { pathname } = request.nextUrl;
  // API calls (real data) get the full server check against Supabase Auth. Admin PAGES are only client shells whose
  // data comes from those APIs, so they read the session from the cookie (no network round trip) — the page opens
  // without waiting on Supabase; a bad/expired session still can't load any data.
  const isDataApi = pathname.startsWith("/api/admin") || pathname.startsWith("/api/email");
  const user = isDataApi
    ? (await supabase.auth.getUser()).data.user
    : (await supabase.auth.getSession()).data.session?.user ?? null;

  // Admin routes that don't require auth
  const publicAdminPaths = ["/admin/login", "/admin/join", "/admin/access"];
  const isPublicAdmin = publicAdminPaths.some((p) => pathname.startsWith(p));

  // Protect /api/admin/* (service-role routes). Exempt the pre-login auth
  // flows and the cron cleanup route (it self-authenticates via CRON_SECRET,
  // and Vercel Cron requests carry no Supabase session cookie).
  // /api/email/* (threads, compose, reply, drafts) is the admin mailbox → same protection; the inbound
  // webhook (Resend → /api/email/inbound) must stay public.
  const publicApiAdminPaths = [
    "/api/admin/auth/",
    "/api/admin/verify/cleanup",
    "/api/email/inbound",
  ];
  if (
    isDataApi &&
    !publicApiAdminPaths.some((p) => pathname.startsWith(p)) &&
    !user
  ) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // Protect /admin routes
  if (pathname.startsWith("/admin") && !isPublicAdmin) {
    if (!user) {
      const url = request.nextUrl.clone();
      url.pathname = "/admin/login";
      url.search = "";
      // Claude connector sign-in: come back to the "Allow Claude?" screen after logging in
      if (pathname.startsWith("/admin/connect")) url.searchParams.set("next", pathname + request.nextUrl.search);
      return NextResponse.redirect(url);
    }
  }

  // Redirect logged-in users away from login
  if (pathname === "/admin/login" && user) {
    const url = request.nextUrl.clone();
    const next = url.searchParams.get("next") || "";
    if (next.startsWith("/admin/connect")) return NextResponse.redirect(new URL(next, request.url));
    url.search = "";
    url.pathname = "/admin";
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}
