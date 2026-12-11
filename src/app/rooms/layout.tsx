import type { Metadata } from "next";

const title = "Join a game";
const description =
  "You are invited. Chip in or bail. The loser does the chore.";

export const metadata: Metadata = {
  title,
  description,
  // Next shallow-merges openGraph/twitter objects, so repeat the shared fields.
  openGraph: {
    type: "website",
    siteName: "Split or Steal",
    title,
    description,
    url: "/rooms",
  },
  twitter: { card: "summary_large_image", title, description },
};

export default function RoomsLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return children;
}
