import type { Metadata, Viewport } from "next";
import "./globals.css";

const description = "A game of Split or Steal to decide who does the chores.";

export const metadata: Metadata = {
  metadataBase: new URL("https://builderday-nyc.vercel.app"),
  title: {
    default: "Split or Steal: NYC",
    template: "%s · Split or Steal",
  },
  description,
  openGraph: {
    type: "website",
    siteName: "Split or Steal",
    title: "Split or Steal: NYC",
    description,
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: "Split or Steal: NYC",
    description,
  },
  appleWebApp: {
    capable: true,
    title: "Split or Steal",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: "#090a0b",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
