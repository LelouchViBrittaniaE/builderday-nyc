import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Split or Steal: NYC",
  description: "Who does the dishes? Get paired, split or steal, live with it.",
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
