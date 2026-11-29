import type { Metadata, Viewport } from "next";

// Standalone "Nexa Drive" installable web app. It lives under /admin so it is
// gated by the same Supabase login and reuses the existing /api/admin/nexadrive
// API, but it ships its OWN manifest + name + icon so Chrome installs it to the
// home screen as a separate app ("Nexa Drive"), not as the Admin portal.
// The service worker (scope /admin/) is registered by the parent admin layout.
export const metadata: Metadata = {
  title: "Nexa Drive",
  robots: { index: false, follow: false },
  manifest: "/drive/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Nexa Drive",
  },
  icons: {
    icon: "/drive/icon-192.png",
    apple: "/drive/icon-192.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#040812",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

export default function DriveAppLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
